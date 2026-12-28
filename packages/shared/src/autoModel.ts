import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { exhaustedUsageWindow, usageWindowLimitsModel } from "./usageLimits.ts";

/**
 * "Auto" is a custom model (slug `auto`) on any provider instance. Picking it never reaches
 * a provider: the server replaces it with a concrete model chosen here, from the providers'
 * live usage limits. The level (`low` | `medium` | `high`) rides in the `effort` option.
 */
const AUTO_MODEL_SLUG = "auto";
/** Stamped on the model Auto picks, holding the level, so the thread stays on Auto. */
const AUTO_OPTION_ID = "auto";
const ADAPTIVE_MODEL_SLUG = "auto-adaptive";
const ADAPTIVE_OPTION_ID = "autoAdaptive";
/** Swarm, stamped next to the level: the work goes to many free workers at once. */
const AUTO_SWARM_OPTION_ID = "autoSwarm";
/** Super, stamped at High only: workers may be strong models, not only free and light ones. */
const AUTO_SUPER_OPTION_ID = "autoSuper";
const AUTO_LEVELS = ["low", "medium", "high"] as const;
type AutoLevel = (typeof AUTO_LEVELS)[number];
const DEFAULT_LEVEL: AutoLevel = "medium";
/** At this peak usage an account counts as nearly out: a sticky model gives way and routing
 * moves to an account with room. */
const STICKY_MAX_USED_PERCENT = 90;
const CLAUDE_WORKER_MAX_SESSION_PERCENT = 50;

interface AutoCandidate {
  readonly driver: string;
  readonly model: string;
  /** The candidate's own reasoning effort for this level. */
  readonly effort: string;
  /** Runs only on accounts whose plan gives the model its own weekly allowance (see `fable`). */
  readonly ownAllowance?: true;
}

const claude = (model: string, effort: string): AutoCandidate => ({
  driver: "claudeAgent",
  model,
  effort,
});
/** Opus and Sonnet run as 5.6 only, in orchestrators and workers alike: no older version stands in. */
const OPUS_MODEL = "claude-opus-5-6";
const SONNET_MODEL = "claude-sonnet-5-6";
/** Fable counts against the plan only on Max and Team premium seats (its own weekly allowance);
 * Pro bills it as usage credits, so Auto never routes it there. */
const FABLE_MODEL = "claude-fable-5-2";
const fable = (effort: string): AutoCandidate => ({
  ...claude(FABLE_MODEL, effort),
  ownAllowance: true,
});
const codex = (model: string, effort: string): AutoCandidate => ({
  driver: "codex",
  model,
  effort,
});
/**
 * The top Codex slot: the newest `gpt-<version>-astra` the Codex catalog lists, never older than
 * this floor, so a new Astra takes over the day the subscription offers it.
 */
const ASTRA_FLOOR = "gpt-6.2-astra";

function astraVersion(model: string): ReadonlyArray<number> | undefined {
  const match = /^gpt-(\d+(?:\.\d+)*)-astra$/.exec(model);
  return match?.[1]?.split(".").map(Number);
}

function compareVersions(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** True for the floor Astra and every newer one. */
function isCurrentAstra(model: string): boolean {
  const version = astraVersion(model);
  return version !== undefined && compareVersions(version, astraVersion(ASTRA_FLOOR)!) >= 0;
}

function newestCodexAstra(providers: ReadonlyArray<ServerProvider>): string {
  let best = ASTRA_FLOOR;
  for (const provider of providers) {
    if (provider.driver !== "codex") continue;
    for (const { slug, isCustom } of provider.models) {
      if (isCustom) continue;
      if (isCurrentAstra(slug) && compareVersions(astraVersion(slug)!, astraVersion(best)!) > 0) {
        best = slug;
      }
    }
  }
  return best;
}

/**
 * Antigravity orchestrates only as Gemini: the Claude models it sells are older than 5.6. Neon needs
 * a paid Google AI plan and spends the shared Gemini quota faster, so Hydrogen follows it where both
 * fit (a login without Neon lists only Hydrogen) and stays the light choice at Low.
 */
const gemini = (model: "neon" | "hydrogen", effort: string): AutoCandidate => ({
  driver: "antigravity",
  model: `gemini-4-${model}`,
  effort,
});

/**
 * Orchestrators only: free or weak models (OpenCode, Grok free, Haiku, Flash, GPT-OSS) serve as
 * delegate_task workers, never as a thread's model. Inside a level, the first tier with a usable
 * model wins, and in it the subscription furthest under budget.
 */
const AUTO_TIERS: Readonly<Record<AutoLevel, ReadonlyArray<ReadonlyArray<AutoCandidate>>>> = {
  high: [
    // Its own tier, so a thread on Opus returns to Fable once an account has Fable room.
    [fable("high")],
    [claude(OPUS_MODEL, "max")],
    [
      codex(ASTRA_FLOOR, "high"),
      codex("gpt-6-astra", "high"),
      gemini("neon", "high"),
      gemini("hydrogen", "xhigh"),
    ],
    [claude(SONNET_MODEL, "high")],
    [codex("gpt-6-luna", "high")],
  ],
  medium: [
    [
      claude(OPUS_MODEL, "medium"),
      codex(ASTRA_FLOOR, "medium"),
      gemini("neon", "medium"),
      gemini("hydrogen", "high"),
    ],
    [fable("medium"), claude(SONNET_MODEL, "medium"), codex("gpt-6-astra", "medium")],
    [codex("gpt-6-luna", "medium")],
  ],
  low: [
    [claude(SONNET_MODEL, "low"), codex("gpt-6-luna", "low")],
    [codex("gpt-6.1-terra", "low")],
    [gemini("hydrogen", "low")],
  ],
};

/**
 * Antigravity has two quota pools per account: Gemini (Neon, Hydrogen and the rest) and
 * third-party (Claude, GPT-OSS). Other providers meter the whole account: "*".
 */
export function autoQuotaPool(driver: string, model: string): string {
  // Claude has one-model weekly windows (`seven_day_<model>`); a "*" bench still covers the account.
  if (driver === "claudeAgent") return model;
  if (driver === "opencode") {
    if (isOpenRouterFreeModel(model)) return "openrouter";
    return isOpencodeFreeModel(model) || model === SCHOOL_WORKER_MODEL ? model : "*";
  }
  if (driver !== "antigravity") return "*";
  // Measured 2026-11-28: Hydrogen and Flash fail together with "Individual quota reached";
  // GPT-OSS and the Claude 4.6 models together with "Third-party quota reached".
  if (/^gemini-/.test(model)) return "gemini";
  if (/^claude-.*-4-6/.test(model) || /^gpt-oss/.test(model)) return "third-party";
  return "*";
}

/**
 * What a usage-limit failure benches: on Claude only the failed model when the exhausted window
 * is that model's weekly allowance (Opus out leaves Fable and Sonnet usable), or when the limit
 * resets after every window the account reports, a separate meter such as Pro's paid Fable
 * credits. Otherwise the account.
 */
export function autoBenchPool(
  provider: ServerProvider,
  model: string,
  now: number,
  limitResetsAt?: number,
  error = "",
): string {
  if (provider.driver !== "claudeAgent") return autoWorkerBenchPool(provider.driver, model, error);
  if (exhaustedUsageWindow(provider, now, model)?.id.startsWith("seven_day_")) return model;
  const windowResets = (provider.usageLimits?.windows ?? [])
    .map((window) => Date.parse(window.resetsAt ?? ""))
    .filter(Number.isFinite);
  return limitResetsAt !== undefined &&
    windowResets.length > 0 &&
    limitResetsAt > Math.max(...windowResets)
    ? model
    : "*";
}

/**
 * Which pool a failed worker's bench lands on. OpenRouter's free models share one daily allowance,
 * but each is limited by its own upstream; only the account's limit ("free-models-per-day") takes
 * them all.
 */
export function autoWorkerBenchPool(driver: string, model: string, error: string): string {
  if (driver === "opencode" && isZenFreeModel(model) && ZEN_FREE_LIMIT_ERROR.test(error)) {
    return ZEN_FREE_POOL;
  }
  return isOpenRouterFreeModel(model) && !/free-models-per-/.test(error)
    ? model
    : autoQuotaPool(driver, model);
}

/** Windows the server derives from Auto's own state for display; routing skips them. */
export const AUTO_WINDOW_ID_PREFIX = "auto-";

function withoutAutoWindows(provider: ServerProvider): ServerProvider {
  const windows = provider.usageLimits?.windows;
  if (!windows?.some((w) => w.id.startsWith(AUTO_WINDOW_ID_PREFIX))) return provider;
  return {
    ...provider,
    usageLimits: {
      ...provider.usageLimits!,
      windows: windows.filter((w) => !w.id.startsWith(AUTO_WINDOW_ID_PREFIX)),
    },
  };
}

/**
 * Turns per Antigravity account per day before Auto prefers other subscriptions, for a login whose
 * weekly usage T3 cannot read (see `providerDailyCap`). It keeps one session from emptying a weekly
 * pool. Past the cap the account is still used when nothing else is left.
 */
export const AUTO_DAILY_TURN_CAPS: Readonly<Record<string, number>> = {
  gemini: 10,
  "third-party": 6,
  // A funded OpenRouter account gets 1000 free requests a day. A turn makes at least one, so Auto
  // never stops first: the account's own daily-limit error benches the pool until its reset.
  openrouter: 1000,
};

/**
 * OpenCode's free models publish no limits; this soft daily budget per model spreads worker
 * jobs across them, and a real limit error benches the model until it resets.
 */
const OPENCODE_FREE_DAILY_TURNS = 100;

/** OpenRouter's router: it serves a request from one of its free models. */
const OPENROUTER_FREE_ROUTER = "openrouter/openrouter/free";

function isOpenRouterFreeModel(model: string): boolean {
  return /^openrouter\/.*:free$/.test(model) || model === OPENROUTER_FREE_ROUTER;
}

/**
 * The free models a normal Auto thread's workers use: none trains on what it is sent. Zen states
 * each free model's data policy. T3 starts OpenCode with OpenRouter's data collection denied, and
 * these are OpenRouter's free models that still serve under it (checked 2026-12-07).
 */
export const NO_TRAINING_FREE_MODELS: ReadonlySet<string> = new Set([
  "opencode/deepseek-v4.1-flash-free",
  "opencode/hy4-flash-free",
  "opencode/mimo-v2.6-flash-free",
  "opencode/subq-savant-1.4-free",
  "opencode/tinsel-alpha-free",
  OPENROUTER_FREE_ROUTER,
  "openrouter/recursive/flint-v1.1:free",
  "openrouter/scaledown/toolcall:free",
]);

/**
 * Tomáš's school GPU server (LiteLLM over an SSH tunnel, declared in the opencode instance's
 * OPENCODE_CONFIG_CONTENT). Auto keeps it as the overflow after OpenRouter's free models. Its
 * LiteLLM key allows 4 parallel requests; a 429 benches only this model.
 */
export const SCHOOL_WORKER_MODEL = "school/Qwen3.8-27B";
const SCHOOL_WORKER_PARALLEL = 4;
/** OpenRouter's free models share one per-minute rate limit, so more running workers overflow. */
const OPENROUTER_WORKER_PARALLEL = 3;

/** Zen's "Free usage limit reached" covers every Zen free model on the account at once. */
export const ZEN_FREE_POOL = "zen-free";
const ZEN_FREE_LIMIT_ERROR = /Free usage limit reached/i;

function isZenFreeModel(model: string): boolean {
  // OpenCode Zen also sells paid models under `opencode/`; free ones end in -free, plus Big Pickle.
  return /^opencode\/.*-free$/.test(model) || model === "opencode/big-pickle";
}

/** Which upstream an OpenCode worker loads: Auto spreads a parent's running workers over these. */
export function autoWorkerGroup(model: string): string {
  if (model === SCHOOL_WORKER_MODEL) return "school";
  if (isOpenRouterFreeModel(model)) return "openrouter";
  return isZenFreeModel(model) ? "zen" : model;
}

function isOpencodeFreeModel(model: string): boolean {
  return isZenFreeModel(model) || isOpenRouterFreeModel(model);
}

// Hosted OpenCode providers that bill per token. Self-hosted providers (school/, folder-config ones) cost nothing.
const BILLED_OPENCODE_PROVIDERS = new Set([
  "openrouter",
  "opencode",
  "anthropic",
  "openai",
  "google",
  "xai",
  "deepseek",
  "mistral",
  "groq",
  "together",
  "fireworks",
]);

/** Whether this OpenCode model bills tokens: agents never start one. */
export function isPaidOpencodeModel(model: string): boolean {
  const provider = model.split("/", 1)[0] ?? "";
  return BILLED_OPENCODE_PROVIDERS.has(provider) && !isOpencodeFreeModel(model);
}

/** The option IDs each driver uses for reasoning effort (first matching descriptor wins). */
const EFFORT_OPTION_IDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  claudeAgent: ["effort"],
  codex: ["reasoningEffort"],
  grok: ["reasoningEffort"],
  opencode: ["variant"],
  antigravity: ["thought_level", "thinking_level"],
};

/**
 * `auto` takes its level from the `effort` option; `auto-low`, `auto-medium` and `auto-high`
 * fix it in the slug, so a picker can list one row per level.
 */
export function isAutoModelSlug(slug: string | null | undefined): boolean {
  return (
    slug === AUTO_MODEL_SLUG ||
    slug === ADAPTIVE_MODEL_SLUG ||
    AUTO_LEVELS.some((level) => slug === `${AUTO_MODEL_SLUG}-${level}`)
  );
}

/** The switches an Auto row offers in pickers: Swarm on every row, Super on Auto High only. */
export function autoModelOptionDescriptors(slug: string) {
  const level = AUTO_LEVELS.find((entry) => slug === `${AUTO_MODEL_SLUG}-${entry}`);
  return [
    {
      id: AUTO_SWARM_OPTION_ID,
      label: "Swarm",
      description: `${level ? `Up to ${autoWorkerLimit(level, true)}` : "Many"} free workers at once. The lead still plans and reviews.`,
      type: "boolean" as const,
    },
    ...(slug === `${AUTO_MODEL_SLUG}-high`
      ? [
          {
            id: AUTO_SUPER_OPTION_ID,
            label: "Super",
            description: "Workers may be strong models (Sonnet, Opus, GPT). Uses more quota.",
            type: "boolean" as const,
          },
        ]
      : []),
  ];
}

/** The Auto rows appended to provider catalogs. */
export const AUTO_LEVEL_MODELS = [
  ...AUTO_LEVELS.map((level) => ({
    slug: `${AUTO_MODEL_SLUG}-${level}`,
    name: `Auto ${level[0]!.toUpperCase()}${level.slice(1)}`,
  })),
  { slug: ADAPTIVE_MODEL_SLUG, name: "Auto Adaptive" },
];

export function isAdaptiveAutoSelection(selection: ModelSelection): boolean {
  return (
    selection.model === ADAPTIVE_MODEL_SLUG ||
    (stampedLevel(selection) !== undefined &&
      selection.options?.some(({ id, value }) => id === ADAPTIVE_OPTION_ID && value === true) ===
        true)
  );
}

function stampedLevel(selection: ModelSelection | null | undefined): AutoLevel | undefined {
  const value = selection?.options?.find((option) => option.id === AUTO_OPTION_ID)?.value;
  return AUTO_LEVELS.find((level) => level === value);
}

/** Whether a selection asks for the swarm: true or false when it says so, else undefined. */
function swarmOption(selection: ModelSelection | null | undefined): boolean | undefined {
  const value = selection?.options?.find((option) => option.id === AUTO_SWARM_OPTION_ID)?.value;
  return typeof value === "boolean" ? value : undefined;
}

/** The switches an Auto row's options turn on, as words for the picker's label. */
export function autoSwitchNames(options: ModelSelection["options"]): ReadonlyArray<string> {
  const on = (optionId: string) =>
    options?.some(({ id, value }) => id === optionId && value === true) === true;
  return [
    ...(on(AUTO_SWARM_OPTION_ID) ? ["Swarm"] : []),
    ...(on(AUTO_SUPER_OPTION_ID) ? ["Super"] : []),
  ];
}

function superOption(selection: ModelSelection | null | undefined): boolean | undefined {
  const value = selection?.options?.find((option) => option.id === AUTO_SUPER_OPTION_ID)?.value;
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Whether a thread already runs with every switch an Auto pick names. A switch the pick leaves
 * out keeps the thread's value, and off is the same as unset.
 */
export function autoSwitchesApplied(pick: ModelSelection, thread: ModelSelection): boolean {
  return [swarmOption, superOption].every((read) => {
    const wanted = read(pick);
    return wanted === undefined || wanted === (read(thread) === true);
  });
}

/** Whether a routed Auto thread may use strong workers. Only Auto High can. */
export function isSuperAutoSelection(selection: ModelSelection | null | undefined): boolean {
  return stampedLevel(selection) === "high" && superOption(selection) === true;
}

/** Whether a routed Auto thread runs as a swarm. */
export function isSwarmAutoSelection(selection: ModelSelection | null | undefined): boolean {
  return stampedLevel(selection) !== undefined && swarmOption(selection) === true;
}

/** A swarm fills every free slot at any level; the free pools' own limits bench the rest. */
const SWARM_WORKER_LIMIT = 16;

/** Workers an Auto orchestrator may run at once; a swarm runs many more. */
function autoWorkerLimit(level: AutoLevel, swarm = false): number {
  return swarm ? SWARM_WORKER_LIMIT : { low: 2, medium: 5, high: 6 }[level];
}

const AUTO_LEAD_KEEPS =
  "Keep planning, decisions and the final checks yourself, read every worker diff before you accept it, and do a piece yourself only when briefing it would take longer than doing it.";

const FREE_WORKER_BRIEF =
  "Delegate independent work whenever it is ready without asking. Give every worker a goal, scope and check. Fill available slots and refill them as jobs finish. Never duplicate work.";

/** What a swarm changes for the orchestrator, for both Auto turn notes. */
function autoSwarmNote(level: AutoLevel): string {
  return `Auto workers: swarm. Split the work into small independent briefs and hand every specified piece to a free worker with delegate_task, whatever its size, instead of the usual line thresholds. Workers are free models, and in a swarm T3 may pick ones that train on inputs; the auto skill says which code each may get. Start as many workers as there are independent pieces, up to ${autoWorkerLimit(level, true)} at once, and keep every slot full until the work runs out or T3 says every worker is out; T3 runs each at its model's highest effort. ${FREE_WORKER_BRIEF} ${AUTO_LEAD_KEEPS}`;
}

/** The default where a project leaves free workers on: their daily allowance is spent first. */
function autoFreeFirstNote(level: AutoLevel): string {
  return `Free workers first: hand every specified piece to a free worker with delegate_task, whatever its size, instead of the usual line thresholds. Reading too: files you only need a summary of go to a read-only brief; read yourself only what you must judge, because everything you read is paid for again on each of your later turns. Leave target out and T3 picks a free model that does not train on inputs; what is left of their daily allowance is lost each night. Run up to ${autoWorkerLimit(level)} workers at once. ${FREE_WORKER_BRIEF} ${AUTO_LEAD_KEEPS}`;
}

/** A chat on a model picked by hand spends free workers first too, at Auto Medium's cap. */
export const MANUAL_FREE_WORKERS_NOTE = autoFreeFirstNote("medium");

/** A Swarm switch left on has no free workers to run here, so the note says why it is ignored. */
function autoFreeWorkersOffNote(swarmSwitch: boolean): string {
  return `Free workers are switched off in this project${swarmSwitch ? ", so the Swarm switch does nothing here" : ""}: never target opencode here.`;
}

/** Strong workers a Super thread may run at once; free workers fill the rest of the level's cap. */
export const AUTO_SUPER_WORKER_LIMIT = 2;

const AUTO_SUPER_NOTE = `Auto workers: super. Jobs that need a strong model (a specified change across files, tests for tricky behavior, an understood but hard fix) may go to a strong worker: set target.driverKind and target.model to claudeAgent ${SONNET_MODEL}, codex gpt-6.2-astra (or a newer gpt-<version>-astra in its catalog) or gpt-6-luna, or claudeAgent ${OPUS_MODEL}. Mechanical edits, sweeps and docs stay on free workers. Run at most ${AUTO_SUPER_WORKER_LIMIT} strong workers at once. Fable is never a worker. When no account has quota to spare, T3 runs the job on a normal worker instead: the task result names the model that ran.`;

/** How every Auto orchestrator replies; it rides each task turn, next to the user's message. */
export const AUTO_REPLY_NOTE =
  "Reply format: anything you need from the user (a decision, a yes, an action only they can do) goes through your question tool as a card, never only in text; with no question tool, put it right under the Skills: line, starting **You:**. The final text is at most 5 short lines: the result in one sentence, then up to 3 bullets. No section headings, logs, file lists or commit hashes unless the user asks for details.";

/**
 * A Claude orchestrator's Auto level and switches for one task turn. Claude Code freezes its system
 * prompt at session start and at each compaction, so what can change mid-thread rides on the turn.
 */
export function autoStateNote(
  selection: ModelSelection | null | undefined,
  /** Whether the thread's project leaves a free worker instance on. */
  freeWorkers: boolean,
): string | undefined {
  const level = stampedLevel(selection);
  if (level === undefined) return undefined;
  const swarm = freeWorkers && isSwarmAutoSelection(selection);
  const switches = [
    ...(swarm ? [autoSwarmNote(level)] : []),
    ...(isSuperAutoSelection(selection) ? [AUTO_SUPER_NOTE] : []),
  ];
  return [
    `Auto level: ${level}.`,
    ...(switches.length > 0 ? switches : ["Auto workers: normal. Swarm and Super are off."]),
    ...(swarm
      ? []
      : [
          freeWorkers
            ? autoFreeFirstNote(level)
            : autoFreeWorkersOffNote(isSwarmAutoSelection(selection)),
        ]),
    "These Auto lines replace any earlier ones, including those in your system prompt.",
    AUTO_REPLY_NOTE,
  ].join("\n\n");
}

/**
 * The options a pick of an Auto row starts with in a thread already on Auto. Swarm and Super
 * belong to the thread, so a row's remembered "off" must not end what the thread runs with.
 * Super exists only at High: below it the thread says nothing, and the row's memory stays.
 */
export function autoPickOptions(
  pickModel: string,
  thread: ModelSelection | null | undefined,
  remembered: ModelSelection["options"],
): ModelSelection["options"] {
  const level = stampedLevel(thread);
  if (!isAutoModelSlug(pickModel) || level === undefined) return remembered;
  const takesSuper = level === "high" && pickModel === `${AUTO_MODEL_SLUG}-high`;
  const keepsRemembered = pickModel === `${AUTO_MODEL_SLUG}-high` && !takesSuper;
  return [
    ...(remembered ?? []).filter((option) => keepsRemembered && option.id === AUTO_SUPER_OPTION_ID),
    { id: AUTO_SWARM_OPTION_ID, value: swarmOption(thread) === true },
    ...(takesSuper ? [{ id: AUTO_SUPER_OPTION_ID, value: superOption(thread) === true }] : []),
  ];
}

export function isAutoModelSelection(selection: ModelSelection | null | undefined): boolean {
  return isAutoModelSlug(selection?.model) || stampedLevel(selection) !== undefined;
}

/**
 * Per-turn orchestrator brief for an Auto thread on a provider that cannot load the Auto prompt
 * file at launch (every driver except Claude). Kept short: it rides on every task turn.
 */
export function autoOrchestratorNote(
  level: AutoLevel,
  input: { readonly swarm: boolean; readonly strong: boolean; readonly freeWorkers: boolean },
): string {
  const swarm = input.freeWorkers && input.swarm;
  const workers = autoWorkerLimit(level, swarm);
  return [
    `Auto level: ${level}. You are the orchestrator of this Auto thread.`,
    "Keep the thinking: understand the goal, pick skills, plan, decide, review the diffs, run the final checks, commit and report.",
    "Own design, planning, decisions, and final verification. Use delegate_task for scoped tests, sweeps, repeated edits, and independent verification.",
    swarm
      ? autoSwarmNote(level)
      : input.freeWorkers
        ? autoFreeFirstNote(level)
        : autoFreeWorkersOffNote(input.swarm),
    `Run independent pieces in parallel, at most ${workers} at once. ${input.freeWorkers ? "Use target.driverKind opencode for free workers unless the user explicitly requests another provider" : "Set target.driverKind to antigravity for Hydrogen"}; Auto picks an eligible model and account. Never use native subagent tools for worker jobs.`,
    input.strong && level === "high"
      ? AUTO_SUPER_NOTE
      : "Codex and Claude models are never workers: when no free worker has room, do the piece yourself.",
    'For large or risky diffs (~100+ lines, auth/concurrency/data-loss, pre-PR), delegate_task with role "review" and target omitted picks a cross-family reviewer when quota allows (diff and touched files only).',
    "If an `auto` skill is installed, follow it; without one, keep private code off free models.",
    AUTO_REPLY_NOTE,
  ].join(" ");
}

/** The Auto level a routed thread runs at, or undefined for a thread not on Auto. */
export function routedAutoLevel(selection: ModelSelection | null | undefined) {
  return stampedLevel(selection);
}

/** True for a routed thread on a model its level no longer offers, so Auto has to pick again. */
export function isRetiredAutoSelection(selection: ModelSelection): boolean {
  const level = stampedLevel(selection);
  return (
    level !== undefined &&
    !isCurrentAstra(selection.model) &&
    !AUTO_TIERS[level].flat().some(({ model }) => model === selection.model)
  );
}

/** A routed thread's model as the Auto level it came from, for pickers; others unchanged. */
export function autoLevelSelection<T extends ModelSelection | null | undefined>(
  selection: T,
): T | ModelSelection {
  const level = stampedLevel(selection);
  const swarm = swarmOption(selection);
  const strong = superOption(selection);
  return selection && level
    ? {
        instanceId: selection.instanceId,
        model: isAdaptiveAutoSelection(selection)
          ? ADAPTIVE_MODEL_SLUG
          : `${AUTO_MODEL_SLUG}-${level}`,
        // The switches ride along so the picker shows what the thread runs at.
        ...(swarm === undefined && strong === undefined
          ? {}
          : {
              options: [
                ...(swarm === undefined ? [] : [{ id: AUTO_SWARM_OPTION_ID, value: swarm }]),
                ...(strong === undefined ? [] : [{ id: AUTO_SUPER_OPTION_ID, value: strong }]),
              ],
            }),
      }
    : selection;
}

function autoLevelOf(selection: ModelSelection): AutoLevel {
  const stamped = stampedLevel(selection);
  if (stamped) return stamped;
  const fixed = AUTO_LEVELS.find((level) => selection.model === `${AUTO_MODEL_SLUG}-${level}`);
  if (fixed) return fixed;
  const value = selection.options?.find((option) => option.id === "effort")?.value;
  return AUTO_LEVELS.find((level) => level === value) ?? DEFAULT_LEVEL;
}

interface AutoTask {
  readonly text: string;
  readonly hasAttachments?: boolean;
}

const APPROVAL_WORD =
  "(?:yes|yep|sure|ok(?:ay)?|go(?: ahead)?|do it|ship it|continue|proceed|keep going|ano|jo|jasně|dobře|souhlas|pokračuj|udělej to|dělej|makej)";
const APPROVAL = new RegExp(`^${APPROVAL_WORD}(?:[\\s,.!]+${APPROVAL_WORD})*[\\s,.!]*$`, "iu");

// A level or switch is a command only where a line starts or ends with it ("auto swarm: fix
// the tests", "fix the tests, auto high"). Mid-sentence it is a mention and changes nothing.
const autoCommand = (words: string) =>
  new RegExp(
    `(?:^|\\n)[ \\t]*auto[ -]${words}(?![\\p{L}-])|(?<![\\p{L}-])auto[ -]${words}[ \\t.!]*(?:\\r?\\n|$)`,
    "iu",
  );
const LEVEL_WORD = "(?:low|medium|high|max)";
const SWITCH_WORD = "(?:swarm|super|normal)";
const EXPLICIT_LEVEL = autoCommand(`(?:${SWITCH_WORD}[ -])?(${LEVEL_WORD})(?:[ -]${SWITCH_WORD})?`);
/** "auto swarm" and "auto super" (also next to a level) turn that switch on; "auto normal" turns both off. */
const EXPLICIT_SWITCH = autoCommand(`(?:${LEVEL_WORD}[ -])?(${SWITCH_WORD})(?:[ -]${LEVEL_WORD})?`);
const namedIn = (pattern: RegExp, text: string) =>
  pattern
    .exec(text)
    ?.slice(1)
    .find((value) => value !== undefined)
    ?.toLowerCase();

/** A switch named in the message wins, then one set on the selection, then the thread's current one. */
function autoSwarm(
  task: AutoTask | undefined,
  selection: ModelSelection,
  current: ModelSelection | null | undefined,
): boolean {
  const named = task && namedIn(EXPLICIT_SWITCH, task.text);
  if (named === "swarm") return true;
  if (named === "normal") return false;
  return swarmOption(selection) ?? swarmOption(current) ?? false;
}

/** Super follows the same order as the swarm, and exists only at High. */
function autoSuper(
  level: AutoLevel,
  task: AutoTask | undefined,
  selection: ModelSelection,
  current: ModelSelection | null | undefined,
): boolean {
  if (level !== "high") return false;
  const named = task && namedIn(EXPLICIT_SWITCH, task.text);
  if (named === "super") return true;
  if (named === "normal") return false;
  return superOption(selection) ?? superOption(current) ?? false;
}

function adaptiveLevel(task: AutoTask, previous: AutoLevel | undefined): AutoLevel {
  const text = task.text.trim();
  // A named level ("auto high", "auto max" = high) beats the estimate, from the user or the agent.
  const named = namedIn(EXPLICIT_LEVEL, text);
  if (named) return AUTO_LEVELS.find((level) => level === named) ?? "high";
  // A short approval ("ano, pokračuj", "yes, go ahead") carries on at the level that planned it.
  if (!task.hasAttachments && text.length <= 40 && !text.includes("?") && APPROVAL.test(text)) {
    return previous ?? DEFAULT_LEVEL;
  }
  if (
    /\b(?:architect(?:ure)?|redesign|migrat(?:e|ion)|race[- ]condition|deadlock|data loss|auth(?:entication|orization)?|security|permissions?|production|rollback|breaking change|cross[- ](?:service|platform)|orchestrat\w*|root cause)\b|architektur|migrac|oprávněn|bezpečnost|produkc|produkční|autentiz|autoriz|souběh|ztrát\p{L}* (?:\p{L}+ )?dat/iu.test(
      text,
    )
  ) {
    return "high";
  }
  if (
    !task.hasAttachments &&
    text.length <= 160 &&
    !/[\n;]|\b(?:and|then|also|why|best|design|bug|error|fail\w*|crash\w*)\b|(?<![\p{L}])(?:pak|také|proč)(?![\p{L}])|chyb|pád|padá|padl|nefunguj|navrh|nejlep|špatně/iu.test(
      text,
    ) &&
    /^(?:what (?:is|does) |where (?:is|are) |define |translate |fix (?:a |the )?typo\b|list (?:the )?files\b|co (?:je|znamená) |kde (?:je|jsou) |přelož )/iu.test(
      text,
    )
  ) {
    return "low";
  }
  return DEFAULT_LEVEL;
}

/** Accounts whose 5-hour use differs by less than this many points count as equally far along. */
const SESSION_BAND_PERCENT = 10;
/** Weekly paces within this share of each other count as equal. */
const PACE_BAND = 0.15;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Used % of each window that limits `model` and has not reset yet. */
function roomPercents(provider: ServerProvider, model: string, now: number, kind?: string) {
  return (provider.usageLimits?.windows ?? []).flatMap((w) =>
    usageWindowLimitsModel(provider, w, model) &&
    (kind === undefined || w.kind === kind) &&
    !(w.resetsAt && Date.parse(w.resetsAt) <= now)
      ? [w.usedPercent]
      : [],
  );
}

function sessionUsedPercent(provider: ServerProvider, model: string, now: number) {
  const percents = roomPercents(provider, model, now, "session");
  return percents.length > 0 ? Math.max(...percents) : undefined;
}

/**
 * Weekly windows that limit `model` (a one-model window counts only for it) and when each
 * resets. A window with no reported reset, such as one that has not started, counts as a full
 * window from now.
 */
function weeklyWindows(provider: ServerProvider, model: string, now: number) {
  return (provider.usageLimits?.windows ?? []).flatMap((w) => {
    if (w.kind !== "weekly" || !usageWindowLimitsModel(provider, w, model)) return [];
    const resetsAt =
      w.resetsAt === undefined
        ? now + (w.windowDurationMins ?? Number.NaN) * MINUTE
        : Date.parse(w.resetsAt);
    return Number.isFinite(resetsAt) ? [{ usedPercent: w.usedPercent, resetsAt }] : [];
  });
}

/**
 * Weekly % left per hour until that window resets: the burn rate that spends the quota exactly
 * at its reset, when whatever is left is lost. The tightest window decides; undefined without
 * weekly data.
 */
function weeklyPace(provider: ServerProvider, model: string, now: number): number | undefined {
  const paces = weeklyWindows(provider, model, now).map(
    (w) => (100 - w.usedPercent) / (Math.max(w.resetsAt - now, MINUTE) / HOUR),
  );
  return paces.length > 0 ? Math.min(...paces) : undefined;
}

/** Weekly pace in base-plan units: 1% of a Max 5x plan holds five times 1% of a Pro plan. */
function absoluteWeeklyPace(provider: ServerProvider, model: string, now: number) {
  const pace = weeklyPace(provider, model, now);
  return pace === undefined ? undefined : pace * (provider.usageLimits?.planScale ?? 1);
}

/** When the soonest weekly window resets; unused weekly quota is lost then. */
function weeklyResetAt(provider: ServerProvider, model: string, now: number): number {
  return Math.min(...weeklyWindows(provider, model, now).map((w) => w.resetsAt));
}

/** The higher pace first; paces within 15% tie, and an account without weekly data goes last. */
function comparePace(a: number | undefined, b: number | undefined): number {
  if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
  return Math.abs(a - b) > PACE_BAND * Math.max(a, b) ? b - a : 0;
}

/** The further along session first; sessions within 10 points tie, and an account without a session window goes last. */
function compareSession(a: number | undefined, b: number | undefined): number {
  if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
  return Math.abs(b - a) >= SESSION_BAND_PERCENT ? b - a : 0;
}

function roomRank(provider: ServerProvider, model: string, now: number): number {
  const peak = peakUsedPercent(provider, model, now);
  if (peak === undefined) return 1;
  return peak < STICKY_MAX_USED_PERCENT ? 0 : 2;
}

/**
 * Auto-aware first, then room under 90% everywhere; unknown usage ranks after known accounts with room.
 * Higher weekly pace in base-plan units first, then further-along session (no session window goes
 * last), then sooner weekly reset.
 * Past 90% everywhere, the most left.
 */
function compareInstances(a: ServerProvider, b: ServerProvider, model: string, now: number) {
  const aware = Number(isAutoAware(b)) - Number(isAutoAware(a));
  if (aware !== 0) return aware;
  const room = roomRank(a, model, now) - roomRank(b, model, now);
  if (room !== 0) return room;
  if (roomRank(a, model, now) === 2) {
    return (peakUsedPercent(a, model, now) ?? 0) - (peakUsedPercent(b, model, now) ?? 0);
  }
  const pace = comparePace(absoluteWeeklyPace(a, model, now), absoluteWeeklyPace(b, model, now));
  if (pace !== 0) return pace;
  const sessionA = sessionUsedPercent(a, model, now);
  const sessionB = sessionUsedPercent(b, model, now);
  const session = compareSession(sessionA, sessionB);
  if (session !== 0) return session;
  const weekly = weeklyResetAt(a, model, now) - weeklyResetAt(b, model, now);
  if (Number.isFinite(weekly) && weekly !== 0) return weekly;
  const rawSession = sessionA !== undefined && sessionB !== undefined ? sessionB - sessionA : 0;
  return (
    rawSession || (peakUsedPercent(a, model, now) ?? 0) - (peakUsedPercent(b, model, now) ?? 0)
  );
}

/** Undefined when no window that limits `model` reports usage: unknown, not empty. */
function peakUsedPercent(provider: ServerProvider, model: string, now: number) {
  const percents = roomPercents(provider, model, now);
  return percents.length > 0 ? Math.max(...percents) : undefined;
}

/**
 * Instances named "Auto…" carry the Auto-mode prompt (their launch args), so they win ties. Every
 * Claude provider lists the Auto levels, so listing them says nothing about the prompt.
 */
function isAutoAware(provider: ServerProvider): boolean {
  return /^auto\b/i.test(provider.displayName ?? "");
}

/** Whether the plan gives `model` its own weekly allowance: Claude reports it as `seven_day_<model>`. */
function hasOwnAllowance(provider: ServerProvider, model: string): boolean {
  return (provider.usageLimits?.windows ?? []).some(
    (window) =>
      window.kind === "weekly" &&
      window.id.startsWith("seven_day_") &&
      usageWindowLimitsModel(provider, window, model),
  );
}

/**
 * Codex lists what the ChatGPT plan includes. A model that is there only because the user added it
 * by hand may be one the plan refuses, so it stays a manual pick.
 */
function offersModel(provider: ServerProvider, model: string): boolean {
  return provider.models.some(
    (entry) => entry.slug === model && !(provider.driver === "codex" && entry.isCustom),
  );
}

function usable(provider: ServerProvider, model: string, now: number): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    isProviderAvailable(provider) &&
    // The server refuses every session on a runtime the manifest rates broken.
    provider.compatibilityAdvisory?.status !== "broken" &&
    offersModel(provider, model) &&
    exhaustedUsageWindow(provider, now, model) === undefined
  );
}

const EFFORT_LADDER = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** The next effort up the ladder that the model offers, else `effort` itself. */
function oneStepUp(effort: string, offered: ReadonlyArray<string>): string {
  const from = EFFORT_LADDER.indexOf(effort);
  if (from === -1) return effort;
  return EFFORT_LADDER.slice(from + 1).find((step) => offered.includes(step)) ?? effort;
}

/** A swarm worker runs at the highest effort its model offers. */
export function maxEffortOptions(provider: ServerProvider | undefined, model: string) {
  const descriptors =
    provider?.models.find((entry) => entry.slug === model)?.capabilities?.optionDescriptors ?? [];
  for (const id of EFFORT_OPTION_IDS[provider?.driver ?? ""] ?? []) {
    const descriptor = descriptors.find((entry) => entry.id === id);
    if (descriptor?.type !== "select") continue;
    const offered = descriptor.options.map((choice) => choice.id);
    const value = EFFORT_LADDER.findLast((step) => offered.includes(step));
    if (value !== undefined) return [{ id, value }];
  }
  return undefined;
}

/** Drivers whose adapters apply per-turn effort changes without restarting the native session. */
const LIVE_EFFORT_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex", "antigravity"]);

/**
 * Downshifts reasoning effort for an Auto thread's delegated-completion wakeup turn without
 * mutating the thread's saved Auto level or forcing a session restart.
 */
export function downshiftAutoWakeupSelection(input: {
  readonly selection: ModelSelection;
  readonly driver: string;
  readonly provider?: ServerProvider | undefined;
  readonly hasActiveSiblings: boolean;
}): ModelSelection {
  const level = routedAutoLevel(input.selection);
  if (level === undefined || level === "low") return input.selection;
  if (!LIVE_EFFORT_DRIVERS.has(input.driver)) return input.selection;
  const effortIds = EFFORT_OPTION_IDS[input.driver] ?? [];
  if (effortIds.length === 0) return input.selection;

  const targetEffort = level === "high" && !input.hasActiveSiblings ? "medium" : "low";
  const descriptors =
    input.provider?.models.find((entry) => entry.slug === input.selection.model)?.capabilities
      ?.optionDescriptors ?? [];
  const options = input.selection.options ?? [];

  for (const id of effortIds) {
    const descriptor = descriptors.find((entry) => entry.id === id);
    const offered =
      descriptor?.type === "select" ? descriptor.options.map((choice) => choice.id) : undefined;
    const existingIndex = options.findIndex((option) => option.id === id);
    if (existingIndex === -1 && offered === undefined) continue;
    const chosen =
      offered === undefined
        ? targetEffort
        : offered.includes(targetEffort)
          ? targetEffort
          : EFFORT_LADDER.slice(Math.max(0, EFFORT_LADDER.indexOf(targetEffort))).find((step) =>
              offered.includes(step),
            );
    if (chosen === undefined) continue;
    const currentValue = existingIndex === -1 ? undefined : options[existingIndex]?.value;
    if (currentValue === chosen) return input.selection;
    const nextOptions =
      existingIndex === -1
        ? [...options, { id, value: chosen }]
        : options.map((option, index) =>
            index === existingIndex ? { ...option, value: chosen } : option,
          );
    return { ...input.selection, options: nextOptions };
  }
  return input.selection;
}

function effortOptions(provider: ServerProvider, candidate: AutoCandidate, planning: boolean) {
  const ids = EFFORT_OPTION_IDS[candidate.driver] ?? [];
  const descriptors =
    provider.models.find((entry) => entry.slug === candidate.model)?.capabilities
      ?.optionDescriptors ?? [];
  for (const id of ids) {
    const descriptor = descriptors.find((entry) => entry.id === id);
    if (
      descriptor?.type === "select" &&
      descriptor.options.some((choice) => choice.id === candidate.effort)
    ) {
      const value = planning
        ? oneStepUp(
            candidate.effort,
            descriptor.options.map((choice) => choice.id),
          )
        : candidate.effort;
      return [{ id, value }];
    }
  }
  return undefined;
}

function toSelection(
  provider: ServerProvider,
  candidate: AutoCandidate,
  level: AutoLevel,
  adaptive: boolean,
  swarm: boolean,
  strong: boolean,
  planning: boolean,
): ModelSelection {
  return {
    instanceId: provider.instanceId,
    model: candidate.model,
    options: [
      ...(effortOptions(provider, candidate, planning) ?? []),
      { id: AUTO_OPTION_ID, value: level },
      ...(adaptive ? [{ id: ADAPTIVE_OPTION_ID, value: true }] : []),
      ...(swarm ? [{ id: AUTO_SWARM_OPTION_ID, value: true }] : []),
      ...(strong ? [{ id: AUTO_SUPER_OPTION_ID, value: true }] : []),
    ],
  };
}

interface AutoResolution {
  readonly selection: ModelSelection;
  readonly level: AutoLevel;
  /** True when the thread's current model was kept. */
  readonly sticky: boolean;
  /** The quota pool the turn draws from, for cooldowns and the daily ledger. */
  readonly pool: string;
}

/** Weekly quota spent at an even pace: 100% over 168 hours. */
const NEUTRAL_WEEKLY_PACE = 100 / 168;
/** Budget ratios fall into buckets this many times apart; within a bucket, tier order decides. */
const RATIO_BUCKET = 1.15;

export interface AutoBudgetInput {
  /** Auto turns this instance spent on quota `pool` (see `autoQuotaPool`) since local midnight. */
  readonly turnsToday?: (instanceId: string, pool: string) => number;
}

function turnsOf(provider: ServerProvider, model: string, budget: AutoBudgetInput): number {
  return budget.turnsToday?.(provider.instanceId, autoQuotaPool(provider.driver, model)) ?? 0;
}

/** Start of the local calendar day containing `now`: daily budgets reset at local midnight. */
export function localDayStartMs(now: number): number {
  return Option.match(DateTime.makeZoned(now, { timeZone: DateTime.zoneMakeLocal() }), {
    onNone: () => now - (now % (24 * HOUR)),
    onSome: (zoned) => DateTime.toEpochMillis(DateTime.startOf(zoned, "day")),
  });
}

function hoursLeftToday(now: number): number {
  return Math.max((localDayStartMs(now) + 24 * HOUR - now) / HOUR, 1);
}

/** `autoDailyCap`, unless an Antigravity login reports the weekly usage the cap stands in for. */
export function providerDailyCap(provider: ServerProvider, model: string): number | undefined {
  const reported =
    provider.driver === "antigravity" &&
    (provider.usageLimits?.windows ?? []).some(
      (w) =>
        w.kind === "weekly" &&
        !w.id.startsWith(AUTO_WINDOW_ID_PREFIX) &&
        usageWindowLimitsModel(provider, w, model),
    );
  return reported ? undefined : autoDailyCap(provider.driver, model);
}

/** Auto's own daily turn budget for a model, or undefined when its usage report suffices. */
export function autoDailyCap(driver: string, model: string): number | undefined {
  const pool = autoQuotaPool(driver, model);
  if (driver === "opencode" && pool === model) return OPENCODE_FREE_DAILY_TURNS;
  return AUTO_DAILY_TURN_CAPS[pool];
}

/** Drivers whose models do Auto's delegated work; Codex only orchestrates. */
export const AUTO_WORKER_DRIVERS: ReadonlySet<string> = new Set([
  "opencode",
  "antigravity",
  "claudeAgent",
]);

/** The model Auto uses for private-code workers. */
const PRIVATE_WORKER_MODEL = "gemini-4-hydrogen";

/** The model that reviews a Claude or GPT orchestrator's work: a second family, strong enough. */
export const REVIEW_WORKER_MODEL = "gemini-4-neon";

/** The one Claude model for ordinary delegated work; Opus and Fable stay orchestrators. */
export function isAutoClaudeWorkerModel(model: string): boolean {
  return model === SONNET_MODEL;
}

/** The strong workers a Super thread may use. Sonnet is one too: Super frees it from spare quota. */
const SUPER_LUNA_MODEL = "gpt-6-luna";
/** A strong worker runs only on an account with this much of every window still left. */
const SUPER_MAX_USED_PERCENT = 70;

export function isAutoStrongWorker(driver: string | undefined, model: string): boolean {
  return (
    (driver === "codex" && (isCurrentAstra(model) || model === SUPER_LUNA_MODEL)) ||
    (driver === "claudeAgent" && (model === OPUS_MODEL || model === SONNET_MODEL))
  );
}

/**
 * A delegate target Auto keeps for orchestration: Codex, every Claude login, and Claude models on
 * any other provider. Super opens the strong workers. Fable stays closed: workers would drain the
 * allowance the orchestrator runs on.
 */
export function isAutoOrchestratorOnlyTarget(
  driver: string | undefined,
  model: string,
  superMode = false,
): boolean {
  if (/fable/i.test(model)) return true;
  if (superMode && isAutoStrongWorker(driver, model)) return false;
  return driver === "codex" || driver === "claudeAgent" || /claude|opus/i.test(model);
}

/**
 * Whether an account can take a strong worker without starving the orchestrators: a plain login
 * (never an "Auto…" instance, whose prompt a worker must not get) with room in every window, and
 * for Opus also ahead of its weekly pace.
 */
export function superWorkerHasRoom(provider: ServerProvider, model: string, now: number): boolean {
  if (!usable(provider, model, now) || isAutoAware(provider)) return false;
  const peak = peakUsedPercent(provider, model, now);
  if (peak !== undefined && peak > SUPER_MAX_USED_PERCENT) return false;
  if (model !== OPUS_MODEL) return true;
  const pace = weeklyPace(provider, model, now);
  return pace !== undefined && pace > NEUTRAL_WEEKLY_PACE;
}

/**
 * The account a Super thread's strong worker runs on: one with room, an account without a Fable
 * allowance first (the orchestrator runs on the one that has it), then the least used. Null when
 * none qualifies, and the job goes to a normal worker.
 */
export function pickSuperWorker(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly driver: string;
  readonly model: string;
  readonly now: number;
  readonly blocked: (instanceId: string, pool: string) => boolean;
}): AutoWorkerPick | null {
  if (!isAutoStrongWorker(input.driver, input.model)) return null;
  const pool = autoQuotaPool(input.driver, input.model);
  const [best] = input.providers
    .filter(
      (provider) =>
        provider.driver === input.driver &&
        provider.models.some((model) => model.slug === input.model) &&
        superWorkerHasRoom(provider, input.model, input.now) &&
        !input.blocked(provider.instanceId, pool),
    )
    .map((provider) => ({
      provider,
      held: hasOwnAllowance(provider, FABLE_MODEL) ? 1 : 0,
      used: peakUsedPercent(provider, input.model, input.now) ?? 0,
    }))
    .sort((a, b) => a.held - b.held || a.used - b.used);
  return best ? { instanceId: best.provider.instanceId, model: input.model } : null;
}

/** Max concurrent cross-family strong review workers per Auto parent thread. */
export const AUTO_CROSS_REVIEW_LIMIT = 1;

const CROSS_FAMILY_REVIEW_CANDIDATES: ReadonlyArray<AutoCandidate> = [
  claude(SONNET_MODEL, "medium"),
  codex(SUPER_LUNA_MODEL, "medium"),
  codex("gpt-6.2-sol", "medium"),
  { driver: "antigravity", model: "gemini-4-neon", effort: "medium" },
  { driver: "antigravity", model: PRIVATE_WORKER_MODEL, effort: "medium" },
];

export function isCrossFamilyReviewModel(driver: string | undefined, model: string): boolean {
  return CROSS_FAMILY_REVIEW_CANDIDATES.some(
    (candidate) => candidate.driver === driver && candidate.model === model,
  );
}

/**
 * Picks a strong reviewer from a different driver family than the Auto parent (Claude <-> Codex
 * <-> Antigravity) at medium effort, gated by the same spare-quota floor as Super workers.
 * Returns null when no cross-family account has room so the caller falls back to free workers.
 */
export function pickCrossFamilyReviewer(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly parentDriver: string | undefined;
  readonly now: number;
  readonly blocked: (instanceId: string, pool: string) => boolean;
}):
  | (AutoWorkerPick & {
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: string }>;
    })
  | null {
  if (input.parentDriver === undefined) return null;
  for (const candidate of CROSS_FAMILY_REVIEW_CANDIDATES) {
    if (candidate.driver === input.parentDriver) continue;
    const pool = autoQuotaPool(candidate.driver, candidate.model);
    const [best] = input.providers
      .filter(
        (provider) =>
          provider.driver === candidate.driver &&
          provider.models.some((model) => model.slug === candidate.model) &&
          superWorkerHasRoom(provider, candidate.model, input.now) &&
          !input.blocked(provider.instanceId, pool),
      )
      .map((provider) => ({
        provider,
        held: hasOwnAllowance(provider, FABLE_MODEL) ? 1 : 0,
        used: peakUsedPercent(provider, candidate.model, input.now) ?? 0,
      }))
      .sort((a, b) => a.held - b.held || a.used - b.used);
    if (!best) continue;
    const options = effortOptions(best.provider, candidate, false);
    return {
      instanceId: best.provider.instanceId,
      model: candidate.model,
      ...(options === undefined ? {} : { options }),
    };
  }
  return null;
}

/** Whether an Auto thread's worker may run `model`: on OpenCode only the free models its mode allows. */
export function isAutoWorkerModelAllowed(
  driver: string | undefined,
  model: string,
  swarm: boolean,
): boolean {
  return (
    driver !== "opencode" ||
    NO_TRAINING_FREE_MODELS.has(model) ||
    model === SCHOOL_WORKER_MODEL ||
    (swarm && isOpencodeFreeModel(model))
  );
}

function isWorkerModel(
  provider: ServerProvider,
  slug: string,
  wantedModel: string | undefined,
  swarm: boolean,
): boolean {
  if (provider.driver === "opencode") {
    if (slug === SCHOOL_WORKER_MODEL) return true;
    // An instance that lets OpenRouter keep requests, or does not say, serves only a swarm.
    if (provider.dataCollection !== "deny") return swarm && isOpencodeFreeModel(slug);
    // A swarm adds Zen's free models that train on inputs; OpenRouter's have no endpoint here.
    return (
      NO_TRAINING_FREE_MODELS.has(slug) ||
      (swarm && isOpencodeFreeModel(slug) && !isOpenRouterFreeModel(slug))
    );
  }
  if (provider.driver === "claudeAgent") return isAutoClaudeWorkerModel(slug);
  return slug === (wantedModel ?? PRIVATE_WORKER_MODEL);
}

/**
 * The share of its budget a worker pool has left today. A Claude login has room only while it runs
 * ahead of an even weekly pace, is not an Auto login, and has used under half of the session its
 * orchestrator shares.
 */
function workerRoom(
  provider: ServerProvider,
  model: string,
  now: number,
  turnsToday: (instanceId: string, pool: string) => number,
): number {
  if (provider.driver === "claudeAgent") {
    const pace = weeklyPace(provider, model, now);
    const session = sessionUsedPercent(provider, model, now) ?? 0;
    if (
      isAutoAware(provider) ||
      pace === undefined ||
      roomRank(provider, model, now) !== 0 ||
      session >= CLAUDE_WORKER_MAX_SESSION_PERCENT
    ) {
      return 0;
    }
    return pace / NEUTRAL_WEEKLY_PACE - 1;
  }
  const cap = providerDailyCap(provider, model);
  if (cap === undefined) {
    return roomRank(provider, model, now) === 2
      ? 0
      : 1 - (peakUsedPercent(provider, model, now) ?? 0) / 100;
  }
  return (cap - turnsToday(provider.instanceId, autoQuotaPool(provider.driver, model))) / cap;
}

export interface AutoWorkerPick {
  readonly instanceId: string;
  readonly model: string;
}

/** Prefer the requested worker while its quota and privacy settings allow it. */
export function pickAutoWorker(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The worker driver to pick from; defaults to the requested instance's, else Antigravity. */
  readonly driver?: string;
  readonly requested?: { readonly instanceId?: string; readonly model?: string };
  /** A swarm thread's workers may also use free models that train on inputs. */
  readonly swarm?: boolean;
  readonly now: number;
  readonly turnsToday: (instanceId: string, pool: string) => number;
  readonly blocked: (instanceId: string, pool: string) => boolean;
  /** A retry never runs the model that just failed. */
  readonly excludeModel?: string;
  /** A retry stays on the instance that ran the failed task. */
  readonly onlyInstanceId?: string;
  /** Workers of this parent still running per `autoWorkerGroup`, so full upstreams overflow. */
  readonly running?: (group: string) => number;
}): AutoWorkerPick | null {
  const requestedProvider = input.providers.find(
    (provider) => provider.instanceId === (input.onlyInstanceId ?? input.requested?.instanceId),
  );
  const driver = input.driver ?? requestedProvider?.driver ?? "antigravity";
  if (!AUTO_WORKER_DRIVERS.has(driver)) return null;
  const wantedModel =
    input.requested?.model ??
    (driver === "antigravity"
      ? PRIVATE_WORKER_MODEL
      : driver === "claudeAgent"
        ? SONNET_MODEL
        : undefined);
  const candidates = input.providers
    .filter(
      (provider) =>
        provider.driver === driver &&
        (input.onlyInstanceId === undefined || provider.instanceId === input.onlyInstanceId),
    )
    .flatMap((provider) =>
      provider.models
        .map((model) => model.slug)
        .filter(
          (slug) =>
            slug !== input.excludeModel &&
            isWorkerModel(provider, slug, wantedModel, input.swarm === true) &&
            usable(provider, slug, input.now),
        )
        .map((model) => {
          const pool = autoQuotaPool(driver, model);
          const left = workerRoom(provider, model, input.now, input.turnsToday);
          const openRouter = isOpenRouterFreeModel(model);
          // OpenRouter shares a daily cap but each upstream has its own rate limit.
          const used = driver === "opencode" ? input.turnsToday(provider.instanceId, model) : 0;
          const school = model === SCHOOL_WORKER_MODEL;
          const busy = input.running?.(autoWorkerGroup(model)) ?? 0;
          const slotsFree = !school || busy < SCHOOL_WORKER_PARALLEL;
          // OpenRouter free first, school next, Zen last; a full OpenRouter drops behind Zen.
          const rank = openRouter ? (busy < OPENROUTER_WORKER_PARALLEL ? 0 : 3) : school ? 1 : 2;
          return {
            instanceId: provider.instanceId,
            model,
            pool,
            left,
            rank,
            used,
            busy,
            slotsFree,
            zen: isZenFreeModel(model),
          };
        }),
    )
    .filter(
      (c) =>
        c.left > 0 &&
        c.slotsFree &&
        !input.blocked(c.instanceId, c.pool) &&
        !input.blocked(c.instanceId, c.model) &&
        !(c.zen && input.blocked(c.instanceId, ZEN_FREE_POOL)),
    )
    .sort((a, b) => a.rank - b.rank || a.busy - b.busy || a.used - b.used || b.left - a.left);
  const preferred = candidates.find(
    (c) =>
      (wantedModel === undefined || c.model === wantedModel) &&
      (input.requested?.instanceId === undefined || c.instanceId === input.requested.instanceId),
  );
  const best = preferred ?? candidates[0];
  return best ? { instanceId: best.instanceId, model: best.model } : null;
}

/**
 * The reviewer for an orchestrator's own work, from another model family so it does not share the
 * author's blind spots. Null when the lead is Gemini itself, Neon has no room, or one of this lead's
 * reviews already runs on it (a split review would drain the weekly quota): a normal worker reviews.
 */
export function pickReviewWorker(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly leadModel: string;
  readonly now: number;
  readonly turnsToday: (instanceId: string, pool: string) => number;
  readonly blocked: (instanceId: string, pool: string) => boolean;
  /** Workers of this lead still running on the review model. */
  readonly running: number;
}): AutoWorkerPick | null {
  if (input.leadModel.startsWith("gemini-") || input.running > 0) return null;
  return pickAutoWorker({
    providers: input.providers,
    driver: "antigravity",
    requested: { model: REVIEW_WORKER_MODEL },
    now: input.now,
    turnsToday: input.turnsToday,
    blocked: input.blocked,
  });
}

function overDailyCap(provider: ServerProvider, model: string, budget: AutoBudgetInput): boolean {
  const cap = providerDailyCap(provider, model);
  return cap !== undefined && turnsOf(provider, model, budget) >= cap;
}

/**
 * How far under its budget an account is, 1 = exactly on schedule. A weekly window compares
 * what is left per hour until the reset with an even pace (quota left at the reset is lost); a
 * pool on a daily cap compares its unused daily turns with the share of the day still ahead. Unknown
 * usage counts as on schedule.
 */
function budgetRatio(
  provider: ServerProvider,
  model: string,
  now: number,
  budget: AutoBudgetInput,
): number {
  const pace = weeklyPace(provider, model, now);
  if (pace !== undefined) return pace / NEUTRAL_WEEKLY_PACE;
  const cap = providerDailyCap(provider, model);
  if (cap !== undefined) {
    const used = turnsOf(provider, model, budget);
    return Math.max(0, 1 - used / cap) / Math.max(hoursLeftToday(now) / 24, 1 / 24);
  }
  return 1;
}

/** 0 = room (under 90%, or a pool under its daily cap), 1 = unknown, 2 = nearly out. */
function budgetRank(provider: ServerProvider, model: string, now: number): number {
  if (
    providerDailyCap(provider, model) !== undefined &&
    peakUsedPercent(provider, model, now) === undefined
  ) {
    return 0;
  }
  return roomRank(provider, model, now);
}

interface AutoOption {
  readonly provider: ServerProvider;
  readonly candidate: AutoCandidate;
  /** Position in its tier: the earlier, the more preferred when budgets tie. */
  readonly order: number;
}

/** Instances of one model (Claude A and B, Antigravity A and B): the account rules decide, with the
 * daily budget first between two pools it stands in for a usage report on. Turns left today and a
 * reported week do not compare, so a login that reports its usage wins while it has room. */
function compareSameModel(a: AutoOption, b: AutoOption, now: number, budget: AutoBudgetInput) {
  if (
    providerDailyCap(a.provider, a.candidate.model) !== undefined &&
    providerDailyCap(b.provider, b.candidate.model) !== undefined
  ) {
    const ra = budgetRatio(a.provider, a.candidate.model, now, budget);
    const rb = budgetRatio(b.provider, b.candidate.model, now, budget);
    if (ra !== rb) return rb - ra;
  }
  return compareInstances(a.provider, b.provider, a.candidate.model, now);
}

/** A total order across models: room rank, then budget bucket (higher first), then tier order. */
function optionKey(option: AutoOption, now: number, budget: AutoBudgetInput) {
  const ratio = budgetRatio(option.provider, option.candidate.model, now, budget);
  const bucket = ratio > 0 ? Math.floor(Math.log(ratio) / Math.log(RATIO_BUCKET)) : -Infinity;
  return [budgetRank(option.provider, option.candidate.model, now), -bucket, option.order];
}

function lexicallyBefore(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  const i = a.findIndex((value, j) => value !== b[j]);
  return i !== -1 && a[i]! < b[i]!;
}

/** The best account per model first, then the best model, so provider order cannot matter. */
function bestOption(
  options: ReadonlyArray<AutoOption>,
  now: number,
  budget: AutoBudgetInput,
): AutoOption | undefined {
  const perModel = new Map<AutoCandidate, AutoOption>();
  for (const option of options) {
    const held = perModel.get(option.candidate);
    if (!held || compareSameModel(option, held, now, budget) < 0) {
      perModel.set(option.candidate, option);
    }
  }
  let best: { option: AutoOption; key: ReadonlyArray<number> } | undefined;
  for (const option of perModel.values()) {
    const key = optionKey(option, now, budget);
    if (!best || lexicallyBefore(key, best.key)) best = { option, key };
  }
  return best?.option;
}

/**
 * Keeps the thread's model while it is usable, has room, and no tier above it has a usable
 * model (no account hop, no lost prompt cache). Otherwise the first tier with a usable model,
 * and in it the account furthest under budget (see `bestOption`). Antigravity pools past
 * their daily cap are used only when nothing else is left. Null when nothing is usable.
 */
export function resolveAutoModelSelection(
  input: {
    readonly selection: ModelSelection;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly now: number;
    readonly current?: ModelSelection | null;
    readonly task?: AutoTask;
    /**
     * Instances (and models) that just failed with a usage limit or no capacity, which the usage
     * report may not show yet. Auto skips them, the thread's current model included.
     */
    readonly blocked?: (instanceId: string, model: string, pool: string) => boolean;
    /** A plan-mode turn: the orchestrator writes the plan one effort step above its level. */
    readonly planning?: boolean;
  } & AutoBudgetInput,
): AutoResolution | null {
  const adaptive = isAdaptiveAutoSelection(input.selection);
  const planning = input.planning === true;
  const previous = stampedLevel(input.current) ?? stampedLevel(input.selection);
  const level = adaptive
    ? input.task
      ? adaptiveLevel(input.task, previous)
      : (previous ?? DEFAULT_LEVEL)
    : autoLevelOf(input.selection);
  const swarm = autoSwarm(input.task, input.selection, input.current);
  const strong = autoSuper(level, input.task, input.selection, input.current);
  const astra = newestCodexAstra(input.providers);
  // Display-only windows come from Auto's own state, which `blocked` and `turnsToday` carry.
  const providers = input.providers.map(withoutAutoWindows);
  const open = (provider: ServerProvider, candidate: AutoCandidate) =>
    usable(provider, candidate.model, input.now) &&
    (!candidate.ownAllowance || hasOwnAllowance(provider, candidate.model)) &&
    !input.blocked?.(
      provider.instanceId,
      candidate.model,
      autoQuotaPool(provider.driver, candidate.model),
    );
  const tiers = AUTO_TIERS[level].map((tier) =>
    tier.map((candidate) =>
      candidate.driver === "codex" && candidate.model === ASTRA_FLOOR
        ? { ...candidate, model: astra }
        : candidate,
    ),
  );
  const optionsIn = (tier: ReadonlyArray<AutoCandidate>, allowOverCap: boolean) =>
    tier.flatMap((candidate, order) =>
      providers
        .filter(
          (provider) =>
            provider.driver === (candidate.driver as ProviderDriverKind) &&
            open(provider, candidate) &&
            (allowOverCap || !overDailyCap(provider, candidate.model, input)),
        )
        .map((provider) => ({ provider, candidate, order })),
    );

  // Below High, a Claude account with Fable room is held back for High: its other models spend
  // the weekly quota Fable runs on. It takes such work only when nothing else has room. Once Fable
  // is spent until its reset, nothing is left to hold the account's quota for.
  const heldForFable = (option: AutoOption) =>
    level !== "high" &&
    option.provider.driver === "claudeAgent" &&
    !option.candidate.ownAllowance &&
    open(option.provider, fable("high"));
  const hasRoom = (option: AutoOption) =>
    budgetRank(option.provider, option.candidate.model, input.now) < 2;
  const bestIn = (options: ReadonlyArray<AutoOption>) =>
    bestOption(
      options.filter((option) => !heldForFable(option) && hasRoom(option)),
      input.now,
      input,
    ) ?? bestOption(options, input.now, input);

  const current = input.current;
  if (current && !isAutoModelSlug(current.model)) {
    const provider = providers.find((entry) => entry.instanceId === current.instanceId);
    const tierIndex = tiers.findIndex((tier) =>
      tier.some((entry) => entry.driver === provider?.driver && entry.model === current.model),
    );
    const candidate = tiers[tierIndex]?.find(
      (entry) => entry.driver === provider?.driver && entry.model === current.model,
    );
    // A thread that fell back to a weaker tier returns once a better one has room again.
    const betterHasRoom = tiers
      .slice(0, Math.max(tierIndex, 0))
      .some((tier) =>
        optionsIn(tier, false).some(
          (o) => budgetRank(o.provider, o.candidate.model, input.now) === 0,
        ),
      );
    if (
      provider &&
      candidate &&
      open(provider, candidate) &&
      !overDailyCap(provider, candidate.model, input) &&
      budgetRank(provider, candidate.model, input.now) < 2 &&
      !betterHasRoom &&
      // A thread parked on the held-back account leaves once another one has room.
      !(
        heldForFable({ provider, candidate, order: 0 }) &&
        optionsIn(tiers[tierIndex] ?? [], false).some(
          (option) => !heldForFable(option) && hasRoom(option),
        )
      )
    ) {
      return {
        selection: toSelection(provider, candidate, level, adaptive, swarm, strong, planning),
        level,
        sticky: true,
        pool: autoQuotaPool(provider.driver, candidate.model),
      };
    }
  }

  for (const allowOverCap of [false, true]) {
    for (const tier of tiers) {
      const best = bestIn(optionsIn(tier, allowOverCap));
      if (best) {
        return {
          selection: toSelection(
            best.provider,
            best.candidate,
            level,
            adaptive,
            swarm,
            strong,
            planning,
          ),
          level,
          sticky: false,
          pool: autoQuotaPool(best.provider.driver, best.candidate.model),
        };
      }
    }
  }
  return null;
}
