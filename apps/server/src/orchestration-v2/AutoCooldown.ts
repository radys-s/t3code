// oxlint-disable effecttsgo/node-builtin-import -- Auto routing state is read and saved synchronously from plain functions called inside the router.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  AUTO_WINDOW_ID_PREFIX,
  ZEN_FREE_POOL,
  autoDailyCap,
  providerDailyCap,
  autoQuotaPool,
  autoWorkerGroup,
  localDayStartMs,
} from "@t3tools/shared/autoModel";
import * as DateTime from "effect/DateTime";

/**
 * What usage reports cannot tell Auto: pools that just hit a limit (cooldowns) and today's turns
 * per instance and pool (Antigravity balancing and daily budget). Saved to a JSON file so a
 * restart does not route straight back into an account that is out for the week.
 */
interface Cooldown {
  readonly until: number;
  /** The usage window whose reset this bench waits for, once a report has shown it. */
  readonly windowId?: string;
  /** A report showed that window full, so a later low reading means it was reset. */
  readonly seenFull?: boolean;
}
const cooldowns = new Map<string, Cooldown>();
/** Sorted by time; only turns since local midnight are kept, as only those are read. */
let turns: Array<{ readonly key: string; readonly at: number }> = [];
let statePath: string | undefined;

/** `instance|pool`; pool "*" is the whole account (see `autoQuotaPool`). */
function key(instanceId: string, pool: string): string {
  return `${instanceId}|${pool}`;
}

/** Every bench that covers `pool`: its own, the account's, and Zen's shared one for its free models. */
function benchKeys(instanceId: string, pool: string): ReadonlyArray<string> {
  const pools = autoWorkerGroup(pool) === "zen" ? [pool, "*", ZEN_FREE_POOL] : [pool, "*"];
  return pools.map((p) => key(instanceId, p));
}

function dropOldTurns(nowMs: number): void {
  const dayStart = localDayStartMs(nowMs);
  if (turns.length > 0 && turns[0]!.at < dayStart) turns = turns.filter((t) => t.at >= dayStart);
}

function save(): void {
  if (statePath === undefined) return;
  try {
    NodeFS.mkdirSync(NodePath.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.tmp`;
    NodeFS.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, cooldowns: Object.fromEntries(cooldowns), turns }),
    );
    NodeFS.renameSync(tmp, statePath);
  } catch {
    // Routing still works from memory; the file only carries state across restarts.
  }
}

/** Files written before benches tracked their window hold a bare end time. */
function savedCooldown(value: unknown): Cooldown | undefined {
  if (typeof value === "number") return { until: value };
  if (typeof value !== "object" || value === null) return undefined;
  const { until, windowId, seenFull } = value as Record<string, unknown>;
  if (typeof until !== "number") return undefined;
  return {
    until,
    ...(typeof windowId === "string" ? { windowId } : {}),
    ...(seenFull === true ? { seenFull } : {}),
  };
}

/** Merges saved state from `path` into memory and saves there from now on. */
export function configureAutoRoutingState(path: string, nowMs: number): void {
  if (statePath === path) return;
  statePath = path;
  try {
    const data = JSON.parse(NodeFS.readFileSync(path, "utf8")) as {
      cooldowns?: Record<string, unknown>;
      turns?: Array<{ key?: unknown; at?: unknown }>;
    };
    for (const [k, value] of Object.entries(data.cooldowns ?? {})) {
      const saved = savedCooldown(value);
      if (saved && saved.until > nowMs && saved.until > (cooldowns.get(k)?.until ?? 0)) {
        cooldowns.set(k, saved);
      }
    }
    const seen = new Set(turns.map((t) => `${t.key}@${t.at}`));
    for (const turn of data.turns ?? []) {
      if (typeof turn?.key !== "string" || typeof turn.at !== "number") continue;
      if (!seen.has(`${turn.key}@${turn.at}`)) turns.push({ key: turn.key, at: turn.at });
    }
    turns.sort((a, b) => a.at - b.at);
    dropOldTurns(nowMs);
  } catch {
    // No saved state yet.
  }
}

/** Benches `pool` of `instanceId` until `untilMs`; "*" benches the whole instance. */
export function markAutoCooldown(instanceId: string, untilMs: number, pool = "*"): void {
  const k = key(instanceId, pool);
  if (untilMs > (cooldowns.get(k)?.until ?? 0)) {
    cooldowns.set(k, { until: untilMs });
    save();
  }
}

export function isAutoCoolingDown(instanceId: string, pool: string, nowMs: number): boolean {
  let expired = false;
  let cooling = false;
  for (const k of new Set(benchKeys(instanceId, pool))) {
    const until = cooldowns.get(k)?.until;
    if (until === undefined) continue;
    if (until > nowMs) cooling = true;
    else {
      cooldowns.delete(k);
      expired = true;
    }
  }
  if (expired) save();
  return cooling;
}

/** Reports round reset times differently, so a bench and its window match within this. */
const SAME_RESET_MS = 5 * 60_000;
const FULL_PERCENT = 90;
const EMPTIED_PERCENT = 50;

/**
 * Ends a bench early when its account was reset before the announced time (a reset credit, or the
 * provider resetting everyone). Only the window the bench waits for counts, and only once a report
 * has shown it: a report that lags behind the limit, or lacks that window, proves nothing.
 */
export function liftResetCooldowns(providers: ReadonlyArray<ServerProvider>): void {
  let changed = false;
  for (const provider of providers) {
    const windows = provider.usageLimits?.windows ?? [];
    for (const [k, bench] of cooldowns) {
      if (!k.startsWith(key(provider.instanceId, ""))) continue;
      const waitsFor = (w: ServerProviderUsageWindow) =>
        w.resetsAt !== undefined && Math.abs(Date.parse(w.resetsAt) - bench.until) <= SAME_RESET_MS;
      const window =
        bench.windowId === undefined
          ? windows.find((w) => !w.id.startsWith(AUTO_WINDOW_ID_PREFIX) && waitsFor(w))
          : windows.find((w) => w.id === bench.windowId);
      if (window === undefined) continue;
      if (
        bench.windowId !== undefined &&
        window.usedPercent < EMPTIED_PERCENT &&
        (bench.seenFull === true || !waitsFor(window))
      ) {
        cooldowns.delete(k);
        changed = true;
        continue;
      }
      const seenFull = bench.seenFull === true || window.usedPercent >= FULL_PERCENT;
      if (bench.windowId === window.id && (bench.seenFull === true) === seenFull) continue;
      cooldowns.set(k, { until: bench.until, windowId: window.id, ...(seenFull && { seenFull }) });
      changed = true;
    }
  }
  if (changed) save();
}

/** Records one Auto turn sent to `pool` of `instanceId`. */
export function recordAutoTurn(instanceId: string, pool: string, nowMs: number): void {
  dropOldTurns(nowMs);
  turns.push({ key: key(instanceId, pool), at: nowMs });
  save();
}

/**
 * Records one Auto worker turn of `model` on `instanceId` under its quota pool. OpenRouter's models
 * share one pool, so its turns also count per model: `pickAutoWorker` spreads parallel jobs by them.
 */
export function recordAutoWorkerTurn(
  instanceId: string,
  driver: string,
  model: string,
  nowMs: number,
): void {
  const pool = autoQuotaPool(driver, model);
  recordAutoTurn(instanceId, pool, nowMs);
  if (pool === "openrouter") recordAutoTurn(instanceId, model, nowMs);
}

/** Auto turns sent to `pool` of `instanceId` since local midnight. */
export function autoTurnsToday(instanceId: string, pool: string, nowMs: number): number {
  const dayStart = localDayStartMs(nowMs);
  const k = key(instanceId, pool);
  let count = 0;
  for (const turn of turns) if (turn.key === k && turn.at >= dayStart) count += 1;
  return count;
}

const POOL_LABELS: Readonly<Record<string, string>> = {
  openrouter: "OpenRouter",
  gemini: "Gemini",
  "third-party": "Claude and GPT",
};

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** Until when `pool` of `instanceId` is benched, or undefined. */
function cooldownUntil(instanceId: string, pool: string, nowMs: number): number | undefined {
  const until = Math.max(...benchKeys(instanceId, pool).map((k) => cooldowns.get(k)?.until ?? 0));
  return until > nowMs ? until : undefined;
}

/**
 * OpenCode's free models and some Antigravity logins report no usage. These windows show what Auto
 * knows instead: a pool out of quota until its reset, or today's turns (orchestrator and worker)
 * against the daily budget, which a login that reports its weekly usage does not have.
 * Informational only: ids start with `AUTO_WINDOW_ID_PREFIX`, which routing skips.
 */
function autoBudgetWindows(provider: ServerProvider, nowMs: number): ServerProviderUsageWindow[] {
  const tomorrow = localDayStartMs(nowMs) + 24 * 60 * 60_000;
  const pools = new Map<string, number | undefined>();
  for (const { slug } of provider.models) {
    if (autoDailyCap(provider.driver, slug) === undefined) continue;
    pools.set(autoQuotaPool(provider.driver, slug), providerDailyCap(provider, slug));
  }
  return [...pools].flatMap(([pool, cap]) => {
    const modelIds = provider.models
      .map((model) => model.slug)
      .filter((slug) => autoQuotaPool(provider.driver, slug) === pool);
    const label = POOL_LABELS[pool] ?? pool;
    const out = cooldownUntil(provider.instanceId, pool, nowMs);
    if (out !== undefined) {
      return [
        {
          id: `${AUTO_WINDOW_ID_PREFIX}quota-${pool}`,
          kind: "other" as const,
          label: `${label} · out of quota`,
          modelIds,
          usedPercent: 100,
          resetsAt: iso(out),
        },
      ];
    }
    if (cap === undefined) return [];
    const turns = autoTurnsToday(provider.instanceId, pool, nowMs);
    return [
      {
        id: `${AUTO_WINDOW_ID_PREFIX}budget-${pool}`,
        kind: "other" as const,
        label: `${label} · Auto budget today (${turns}/${cap} turns)`,
        modelIds,
        usedPercent: Math.min(100, Math.round((turns / cap) * 100)),
        resetsAt: iso(tomorrow),
      },
    ];
  });
}

/** Adds the Auto windows to Antigravity and OpenCode providers for clients (the Limits tab). */
export function withAutoBudgetWindows(
  providers: ReadonlyArray<ServerProvider>,
  nowMs: number,
): ReadonlyArray<ServerProvider> {
  return providers.map((provider) => {
    if (provider.driver !== "antigravity" && provider.driver !== "opencode") return provider;
    const windows = autoBudgetWindows(provider, nowMs);
    if (windows.length === 0) return provider;
    const own = (provider.usageLimits?.windows ?? []).filter(
      (w) => !w.id.startsWith(AUTO_WINDOW_ID_PREFIX),
    );
    return {
      ...provider,
      usageLimits: {
        ...provider.usageLimits,
        checkedAt: provider.usageLimits?.checkedAt ?? iso(nowMs),
        windows: [...own, ...windows],
      },
    };
  });
}

/** Tests only. */
export function clearAutoCooldowns(): void {
  cooldowns.clear();
  turns = [];
  statePath = undefined;
}
