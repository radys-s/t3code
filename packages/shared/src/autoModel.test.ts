import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  downshiftAutoWakeupSelection,
  isAutoOrchestratorOnlyTarget,
  isCrossFamilyReviewModel,
  pickCrossFamilyReviewer,
  isAutoStrongWorker,
  autoModelOptionDescriptors,
  maxEffortOptions,
  autoStateNote,
  AUTO_REPLY_NOTE,
  autoPickOptions,
  isSuperAutoSelection,
  pickSuperWorker,
  AUTO_DAILY_TURN_CAPS,
  AUTO_LEVEL_MODELS,
  autoDailyCap,
  providerDailyCap,
  autoLevelSelection,
  autoOrchestratorNote,
  isSwarmAutoSelection,
  MANUAL_FREE_WORKERS_NOTE,
  autoBenchPool,
  autoWorkerBenchPool,
  autoQuotaPool,
  isAutoModelSelection,
  isAutoModelSlug,
  isAutoWorkerModelAllowed,
  pickAutoWorker,
  pickReviewWorker,
  SCHOOL_WORKER_MODEL,
  autoWorkerGroup,
  ZEN_FREE_POOL,
  resolveAutoModelSelection,
} from "./autoModel.ts";

const now = Date.parse("2026-11-12T12:00:00.000Z");
const resetsAt = "2026-11-12T15:00:00.000Z";
const inHours = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(now + hours * 3_600_000));

const effortCapabilities = {
  optionDescriptors: [
    {
      id: "effort",
      label: "Effort",
      type: "select" as const,
      options: ["low", "medium", "high", "xhigh", "max"].map((id) => ({ id, label: id })),
    },
  ],
};

function claude(id: string, usedPercent: number, autoAware = true): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    ...(autoAware ? { displayName: id.endsWith("B") ? "Auto B" : "Auto" } : {}),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-12T11:00:00.000Z",
    models: [
      ...["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6"].map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: effortCapabilities,
      })),
      // Every Claude provider lists the Auto levels; only "Auto" instances carry the Auto prompt.
      ...AUTO_LEVEL_MODELS.map((model) => ({ ...model, isCustom: false, capabilities: {} })),
    ],
    slashCommands: [],
    skills: [],
    usageLimits: {
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent, resetsAt }],
    },
  } as unknown as ServerProvider;
}

function withWeekly(
  provider: ServerProvider,
  usedPercent: number,
  weeklyResetsAt: string,
  id = "seven_day",
) {
  return {
    ...provider,
    usageLimits: {
      windows: [
        ...(provider.usageLimits?.windows ?? []),
        { id, kind: "weekly", label: "Weekly", usedPercent, resetsAt: weeklyResetsAt },
      ],
    },
  } as unknown as ServerProvider;
}

function withWindow(provider: ServerProvider, window: Record<string, unknown>) {
  return {
    ...provider,
    usageLimits: {
      windows: [...(provider.usageLimits?.windows ?? []), window],
    },
  } as unknown as ServerProvider;
}

const auto = (level?: string): ModelSelection => ({
  instanceId: ProviderInstanceId.make("claudeAuto"),
  model: "auto",
  ...(level ? { options: [{ id: "effort", value: level }] } : {}),
});

const routeTo = (providers: ReadonlyArray<ServerProvider>) =>
  resolveAutoModelSelection({ selection: auto(), providers, now })?.selection.instanceId;

describe("resolveAutoModelSelection", () => {
  it.each([
    ["low", "sonnet"],
    ["medium", "opus"],
    ["high", "opus"],
  ])("runs %s on %s 5.6 only, also on a thread that ran 5.5", (level, family) => {
    const account = claude("claudeAuto", 0);
    const old = `claude-${family}-5-5`;
    const listing = (slugs: ReadonlyArray<string>): ServerProvider => ({
      ...account,
      models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    });
    const route = (provider: ServerProvider) =>
      resolveAutoModelSelection({
        selection: auto(level),
        providers: [provider],
        now,
        current: { instanceId: account.instanceId, model: old },
      })?.selection.model;
    expect(route(listing([old, `claude-${family}-5-6`]))).toBe(`claude-${family}-5-6`);
    expect(route(listing(["claude-opus-5-5", "claude-sonnet-5-5"]))).toBeUndefined();
  });

  it.each([
    ["Fix the typo in README.md", false, "low"],
    ["Co je inode?", false, "low"],
    ["Translate this", true, "medium"],
    ["Fix the typo and update the examples", false, "medium"],
    ["Implement pagination", false, "medium"],
    ["Design an architecture for background jobs", false, "high"],
    ["Navrhni migraci databáze", false, "high"],
    ["Opravit to na produkci", false, "high"],
    ["Přidej autorizaci k API", false, "high"],
    ["Co je špatně v tomhle kódu, proč to padá?", false, "medium"],
    ["kde je chyba v synchronizaci", false, "medium"],
    ["Co je proč", false, "medium"],
    ["what is a mutex", false, "low"],
    ["Fix a typo in README.md", false, "low"],
    ["Hrozí ztrátě dat?", false, "high"],
    ["Hrozí ztrátě citlivých dat?", false, "high"],
    ["What is a race-condition?", false, "high"],
    ["Co je příčina pádu?", false, "medium"],
    ["what is the best way to design the sync layer?", false, "medium"],
    ["auto high: what is a mutex", false, "high"],
    ["Navrhni migraci databáze, auto low", false, "low"],
    ["makej, auto max", false, "high"],
    ["Fix the typo in auto-highlight.ts", false, "low"],
  ] as const)("routes adaptive task %s to %s effort", (text, hasAttachments, expected) => {
    const selection = { ...auto(), model: "auto-adaptive" };
    const route = resolveAutoModelSelection({
      selection,
      providers: [claude("claudeAuto", 10)],
      now,
      task: { text, hasAttachments },
    });
    expect(route?.level).toBe(expected);
    expect(autoLevelSelection(route?.selection)).toEqual(selection);
  });

  it("keeps effort for continuations and retries and reclassifies new work", () => {
    const selection = { ...auto(), model: "auto-adaptive" };
    const input = { providers: [claude("claudeAuto", 10)], now };
    const high = resolveAutoModelSelection({
      ...input,
      selection,
      task: { text: "Resolve the race condition" },
    })?.selection;
    expect(high).toBeDefined();
    expect(resolveAutoModelSelection({ ...input, selection: high! })?.level).toBe("high");
    const followup = { ...input, selection, current: high! };
    expect(resolveAutoModelSelection({ ...followup, task: { text: "Continue." } })?.level).toBe(
      "high",
    );
    for (const text of [
      "ano, pokračuj",
      "Yes, go ahead",
      "udělej to",
      "ok do it",
      "yep, yep",
      "jo, souhlas",
    ]) {
      expect(resolveAutoModelSelection({ ...followup, task: { text } })?.level).toBe("high");
    }
    const lowFollowup = {
      ...followup,
      current: { ...high!, options: [{ id: "auto", value: "low" }] },
    };
    expect(
      resolveAutoModelSelection({ ...lowFollowup, task: { text: "ok, deploy to production" } })
        ?.level,
    ).toBe("high");
    expect(
      resolveAutoModelSelection({ ...lowFollowup, task: { text: "ok, now add pagination" } })
        ?.level,
    ).toBe("medium");
    expect(
      resolveAutoModelSelection({ ...followup, task: { text: "Where is the README?" } })?.level,
    ).toBe("low");
    expect(
      resolveAutoModelSelection({
        ...followup,
        selection: { ...selection, model: "auto-low" },
        task: { text: "Resolve the race condition" },
      })?.level,
    ).toBe("low");
  });

  it("keeps an Adaptive thread on its account when the effort level changes", () => {
    const selection = { ...auto(), model: "auto-adaptive" };
    const weeklyReset = inHours(100);
    // A ranks first on a fresh route; the thread already runs on B.
    const providers = [
      withWeekly(claude("claudeAuto", 0), 10, weeklyReset),
      withWeekly(claude("claudeAutoB", 30), 10, weeklyReset),
    ];
    const fresh = resolveAutoModelSelection({
      selection,
      providers,
      now,
      task: { text: "Resolve the race condition" },
    });
    const onB = resolveAutoModelSelection({
      selection,
      providers,
      now,
      current: { ...fresh!.selection, instanceId: ProviderInstanceId.make("claudeAutoB") },
      task: { text: "Implement pagination" },
    });
    expect(onB).toMatchObject({ level: "medium", sticky: true });
    expect(onB?.selection.instanceId).toBe("claudeAutoB");
  });

  it("maps each level to its orchestrator model and effort, medium by default", () => {
    const providers = [claude("claudeAuto", 10)];
    expect(
      resolveAutoModelSelection({ selection: auto("high"), providers, now })?.selection,
    ).toEqual({
      instanceId: "claudeAuto",
      model: "claude-opus-5-6",
      options: [
        { id: "effort", value: "max" },
        { id: "auto", value: "high" },
      ],
    });
    expect(resolveAutoModelSelection({ selection: auto(), providers, now })?.selection.model).toBe(
      "claude-opus-5-6",
    );
    expect(
      resolveAutoModelSelection({ selection: auto("low"), providers, now })?.selection,
    ).toEqual({
      instanceId: "claudeAuto",
      model: "claude-sonnet-5-6",
      options: [
        { id: "effort", value: "low" },
        { id: "auto", value: "low" },
      ],
    });
  });

  it("prefers Auto-aware instances", () => {
    const providers = [claude("claudeAgent", 0, false), claude("claudeAutoB", 20)];
    expect(
      resolveAutoModelSelection({ selection: auto("medium"), providers, now })?.selection
        .instanceId,
    ).toBe("claudeAutoB");
    // Same account, so same usage: the plain instance comes first in the registry.
    const sameAccount = [claude("claudeAgent", 20, false), claude("claudeAuto", 20)];
    expect(
      resolveAutoModelSelection({ selection: auto("medium"), providers: sameAccount, now })
        ?.selection.instanceId,
    ).toBe("claudeAuto");
  });

  it("keeps the thread's current model until it passes 90% used", () => {
    const current = { instanceId: ProviderInstanceId.make("claudeAuto"), model: "claude-opus-5-6" };
    const calm = [claude("claudeAuto", 60), claude("claudeAutoB", 5)];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: calm, now, current }),
    ).toMatchObject({ sticky: true, selection: { instanceId: "claudeAuto" } });

    const busy = [claude("claudeAuto", 95), claude("claudeAutoB", 5)];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: busy, now, current }),
    ).toMatchObject({ sticky: false, selection: { instanceId: "claudeAutoB" } });

    // A higher weekly pace elsewhere does not move a thread whose account still has room.
    const onB = { instanceId: ProviderInstanceId.make("claudeAutoB"), model: "claude-opus-5-6" };
    const urgentA = [
      withWeekly(claude("claudeAuto", 10), 68, inHours(52.8)),
      withWeekly(claude("claudeAutoB", 45), 40, inHours(149.8)),
    ];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: urgentA, now, current: onB }),
    ).toMatchObject({ sticky: true, selection: { instanceId: "claudeAutoB" } });
  });

  it("steps down to other subscriptions when both Claude accounts are exhausted", () => {
    const luna = {
      ...claude("codex", 0, false),
      driver: ProviderDriverKind.make("codex"),
      models: [{ slug: "gpt-6-luna", name: "GPT-6 Luna", isCustom: false, capabilities: null }],
      usageLimits: undefined,
    } as unknown as ServerProvider;
    const providers = [claude("claudeAuto", 100), claude("claudeAutoB", 100), luna];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers, now })?.selection,
    ).toMatchObject({
      instanceId: "codex",
      model: "gpt-6-luna",
    });
  });

  it("drains the account whose 5-hour window is already running, so the windows stagger", () => {
    // A's window is half spent; B stays untouched and its window starts only when A is nearly
    // out, so A refreshes while B is in use.
    const providers = [
      withWeekly(claude("claudeAutoB", 0), 20, "2026-11-18T12:00:00.000Z"),
      withWeekly(claude("claudeAuto", 50), 20, "2026-11-18T12:00:00.000Z"),
    ];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers, now })?.selection.instanceId,
    ).toBe("claudeAuto");
    // Weekly paces within 15% count as equal: B's 0.54%/h does not beat A's 0.5%/h.
    const closePaces = [
      withWeekly(claude("claudeAutoB", 10), 46, inHours(100)),
      withWeekly(claude("claudeAuto", 50), 50, inHours(100)),
    ];
    expect(routeTo(closePaces)).toBe("claudeAuto");
  });

  it("spends first the account whose weekly quota would be lost at its reset", () => {
    // 2026-11-19 07:15 CET: A has 32% left for 52.8 h (0.61%/h), B 60% for 149.8 h (0.40%/h).
    // B's 5-hour window is further along, but A's quota is gone in two days.
    const route = (aWeeklyUsed: number) =>
      routeTo([
        withWeekly(claude("claudeAutoB", 45), 40, inHours(149.8)),
        withWeekly(claude("claudeAuto", 10), aWeeklyUsed, inHours(52.8)),
      ]);
    expect(route(68)).toBe("claudeAuto");
    // With 15% left (0.28%/h), A has less to lose and waits; at 97% it has no room at all.
    expect(route(85)).toBe("claudeAutoB");
    expect(route(97)).toBe("claudeAutoB");
  });

  it("weighs each account's weekly pace by its plan size", () => {
    // 2026-12-07: Pro B has 60% left for 65 h (0.92%/h) and the further-along 5-hour window. Max 5x
    // W has 32% left for 52 h (0.62%/h of its own plan), which is 3.1%/h of a Pro plan.
    const providers = (wPlanScale?: number) => {
      const w = withWeekly(claude("claudeAutoW", 5), 68, inHours(52));
      return [
        withWeekly(claude("claudeAutoB", 60), 40, inHours(65)),
        wPlanScale === undefined
          ? w
          : ({ ...w, usageLimits: { ...w.usageLimits, planScale: wPlanScale } } as ServerProvider),
      ];
    };
    expect(routeTo(providers())).toBe("claudeAutoB");
    expect(routeTo(providers(5))).toBe("claudeAutoW");
  });

  it("ranks an account without weekly data after one with it", () => {
    // A's 5-hour window is further along, but A's weekly use is unknown, not 0%.
    const providers = [
      claude("claudeAuto", 50),
      withWeekly(claude("claudeAutoB", 10), 40, inHours(100)),
    ];
    expect(routeTo(providers)).toBe("claudeAutoB");

    // A weekly window that has not started reports no reset; it runs a full week from now
    // (0.6%/h), so the fresh account beats A's 0.47%/h.
    const unstarted = {
      ...claude("claudeAutoB", 0),
      usageLimits: {
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 0,
            windowDurationMins: 10_080,
          },
        ],
      },
    } as unknown as ServerProvider;
    expect(routeTo([withWeekly(claude("claudeAuto", 50), 30, inHours(150)), unstarted])).toBe(
      "claudeAutoB",
    );
  });

  describe("Fable", () => {
    // Shapes probed 2026-12-03: Pro reports no Fable allowance; the Team premium seat (W) does.
    const fableWindow = (usedPercent: number) => ({
      id: "seven_day_fable",
      kind: "weekly",
      label: "Weekly · Fable",
      usedPercent,
      resetsAt: inHours(124),
    });
    const proB = withWeekly(claude("claudeAutoB", 0), 14, inHours(137));
    const maxW = withWindow(withWeekly(claude("claudeAutoW", 0), 2, inHours(124)), fableWindow(3));
    const high = (providers: ReadonlyArray<ServerProvider>, current?: ModelSelection) =>
      resolveAutoModelSelection({
        selection: auto("high"),
        providers,
        now,
        ...(current ? { current } : {}),
      });

    it("runs Auto High on the account whose plan includes Fable", () => {
      expect(high([proB, maxW])?.selection).toEqual({
        instanceId: "claudeAutoW",
        model: "claude-fable-5-2",
        options: [
          { id: "effort", value: "high" },
          { id: "auto", value: "high" },
        ],
      });
    });

    it("keeps the Fable account for High: Medium takes Opus from the other plans", () => {
      const medium = (providers: ReadonlyArray<ServerProvider>, current?: ModelSelection) =>
        resolveAutoModelSelection({
          selection: auto("medium"),
          providers,
          now,
          ...(current ? { current } : {}),
        });
      const proA = withWeekly(claude("claudeAuto", 0), 40, inHours(100));
      // W is the furthest under its weekly pace, which used to win Medium's Opus.
      const picked = medium([proA, proB, maxW])?.selection;
      expect(picked?.model).toBe("claude-opus-5-6");
      expect(picked?.instanceId).not.toBe("claudeAutoW");
      const spent = (provider: ServerProvider) => withWeekly(provider, 97, inHours(100));
      expect(medium([spent(proA), spent(proB), maxW])?.selection).toMatchObject({
        instanceId: "claudeAutoW",
        model: "claude-opus-5-6",
      });
      // A Medium thread parked on W moves back once a Pro account has room.
      const onW = medium([spent(proA), spent(proB), maxW])!.selection;
      expect(medium([proA, spent(proB), maxW], onW)).toMatchObject({
        sticky: false,
        selection: { instanceId: "claudeAuto" },
      });
      // High's own fallback may still use W's Opus when its Fable allowance is spent.
      expect(high([spent(proB), withWindow(maxW, fableWindow(100))])?.selection).toMatchObject({
        instanceId: "claudeAutoW",
        model: "claude-opus-5-6",
      });
    });

    it("frees the Fable account for Medium once Fable is spent until its reset", () => {
      const proA = withWeekly(claude("claudeAuto", 0), 40, inHours(100));
      const medium = (
        providers: ReadonlyArray<ServerProvider>,
        blocked?: (instanceId: string, model: string, pool: string) => boolean,
      ) =>
        resolveAutoModelSelection({
          selection: auto("medium"),
          providers,
          now,
          ...(blocked ? { blocked } : {}),
        })?.selection;
      // W is the furthest under its weekly pace, and nothing is left to hold it for.
      expect(medium([proA, proB, withWindow(maxW, fableWindow(100))])).toMatchObject({
        instanceId: "claudeAutoW",
        model: "claude-opus-5-6",
      });
      // A bench after a Fable limit failure counts too: the usage report may not show it yet.
      const fableBenched = (instanceId: string, model: string) =>
        instanceId === "claudeAutoW" && model === "claude-fable-5-2";
      expect(medium([proA, proB, maxW], fableBenched)).toMatchObject({
        instanceId: "claudeAutoW",
        model: "claude-opus-5-6",
      });
    });

    it("never routes Fable to a Pro account, which would bill it as credits", () => {
      const fableSpent = withWindow(maxW, fableWindow(100));
      for (const providers of [[proB], [proB, fableSpent]]) {
        expect(high(providers)?.selection).toMatchObject({
          model: "claude-opus-5-6",
          options: [
            { id: "effort", value: "max" },
            { id: "auto", value: "high" },
          ],
        });
      }
      const onProFable = {
        instanceId: ProviderInstanceId.make("claudeAutoB"),
        model: "claude-fable-5-2",
      };
      expect(high([proB], onProFable)).toMatchObject({
        sticky: false,
        selection: { model: "claude-opus-5-6" },
      });
    });

    it("moves a thread from Opus to Fable when its level becomes High", () => {
      // The screenshot case: a thread on the plain ClaudeW login running Opus at medium.
      const plainW = { ...maxW, instanceId: ProviderInstanceId.make("claudeAgent_claudew") };
      const { displayName: _name, ...unaware } = plainW;
      const onOpus = {
        instanceId: ProviderInstanceId.make("claudeAgent_claudew"),
        model: "claude-opus-5-6",
        options: [
          { id: "effort", value: "medium" },
          { id: "auto", value: "medium" },
        ],
      };
      expect(high([proB, unaware as ServerProvider, maxW], onOpus)).toMatchObject({
        sticky: false,
        selection: { instanceId: "claudeAutoW", model: "claude-fable-5-2" },
      });
    });
  });

  it("counts a one-model weekly window only for that model", () => {
    // A's nearly spent Opus allowance resets late, so A has little Opus quota to lose. B's nearly
    // spent allowance is Sonnet's, which does not slow B's Opus pace.
    const providers = [
      withWeekly(
        withWeekly(claude("claudeAuto", 50), 20, inHours(30)),
        85,
        inHours(140),
        "seven_day_opus",
      ),
      withWeekly(
        withWeekly(claude("claudeAutoB", 10), 50, inHours(100)),
        85,
        inHours(140),
        "seven_day_sonnet",
      ),
    ];
    expect(routeTo(providers)).toBe("claudeAutoB");
  });

  it("checks room only against windows that limit the candidate model", () => {
    const weeklyReset = inHours(48);
    const a = withWindow(withWeekly(claude("claudeAuto", 50), 20, weeklyReset), {
      id: "seven_day_sonnet",
      kind: "weekly",
      label: "Weekly · Sonnet",
      usedPercent: 95,
      resetsAt: weeklyReset,
    });
    const b = withWeekly(claude("claudeAutoB", 10), 20, weeklyReset);
    expect(routeTo([a, b])).toBe("claudeAuto");

    const grok = {
      ...claude("grok", 10, false),
      driver: ProviderDriverKind.make("grok"),
      models: [{ slug: "grok-4.7", name: "Grok 4.7", isCustom: false, capabilities: null }],
    } as unknown as ServerProvider;
    const current = { instanceId: ProviderInstanceId.make("grok"), model: "grok-4.7" };
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: [grok, a], now, current }),
    ).toMatchObject({ sticky: false, selection: { instanceId: "claudeAuto" } });
  });

  it("does not count Claude's extra-usage spend window for room", () => {
    const a = withWindow(withWeekly(claude("claudeAuto", 50), 20, inHours(48)), {
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: 95,
    });
    const b = withWeekly(claude("claudeAutoB", 10), 20, inHours(48));
    expect(routeTo([a, b])).toBe("claudeAuto");
    const spentPastPlan = withWindow(claude("claudeAuto", 92), {
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: 99,
    });
    expect(routeTo([claude("claudeAutoB", 95), spentPastPlan])).toBe("claudeAuto");
    const spendCapped = withWindow(claude("claudeAuto", 20), {
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: 100,
    });
    expect(routeTo([spendCapped])).toBe("claudeAuto");
  });

  it("ignores a window whose reset has already passed when checking room", () => {
    const a = {
      ...claude("claudeAuto", 0),
      usageLimits: {
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 95,
            resetsAt: inHours(-1),
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 0,
            resetsAt: inHours(168),
          },
        ],
      },
    } as unknown as ServerProvider;
    const b = withWeekly(claude("claudeAutoB", 10), 40, inHours(168));
    expect(routeTo([a, b])).toBe("claudeAuto");
  });

  it("ranks unknown usage after an account with known room", () => {
    const known = withWeekly(claude("claudeAuto", 0), 30, inHours(100));
    // Only a Fable allowance is reported, so nothing says how much Opus room is left.
    const unknown = {
      ...claude("claudeAutoB", 0),
      usageLimits: {
        windows: [
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Weekly · Fable",
            usedPercent: 10,
            resetsAt: inHours(100),
          },
        ],
      },
    } as unknown as ServerProvider;
    expect(routeTo([known, unknown])).toBe("claudeAuto");
    expect(routeTo([unknown, known])).toBe("claudeAuto");

    const noReport = {
      ...claude("claudeAutoB", 0),
      usageLimits: undefined,
    } as unknown as ServerProvider;
    expect(routeTo([known, noReport])).toBe("claudeAuto");
    expect(routeTo([noReport, known])).toBe("claudeAuto");
    expect(routeTo([noReport, claude("claudeAuto", 95)])).toBe("claudeAutoB");
    expect(routeTo([unknown, claude("claudeAuto", 95)])).toBe("claudeAutoB");
    expect(routeTo([noReport])).toBe("claudeAutoB");
  });

  it("ranks an account with no session window after one with a known session", () => {
    const noSession = {
      ...claude("claudeAutoB", 0),
      usageLimits: {
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 30,
            resetsAt: inHours(100),
          },
        ],
      },
    } as unknown as ServerProvider;
    const known = withWeekly(claude("claudeAuto", 0), 30, inHours(100));
    expect(routeTo([noSession, known])).toBe("claudeAuto");
  });

  it("does not let unknown usage pull a sticky thread off a known account", () => {
    const gpt = {
      ...claude("codex", 10, false),
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "gpt-6.2-astra", name: "GPT-6.2 Astra", isCustom: false, capabilities: null },
      ],
    } as unknown as ServerProvider;
    const agy = {
      ...claude("agy", 0, false),
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-hydrogen",
          name: "Gemini 4 Hydrogen",
          isCustom: false,
          capabilities: null,
        },
      ],
      usageLimits: undefined,
    } as unknown as ServerProvider;
    const current = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-astra" };
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: [agy, gpt], now, current }),
    ).toMatchObject({ sticky: true, selection: { instanceId: "codex" } });
  });

  it("switches to the other account once a 5-hour or weekly window is 90% used", () => {
    const sessionFull = [claude("claudeAuto", 92), claude("claudeAutoB", 0)];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: sessionFull, now })?.selection
        .instanceId,
    ).toBe("claudeAutoB");
    const weeklyFull = [
      withWeekly(claude("claudeAuto", 50), 95, "2026-11-18T12:00:00.000Z"),
      withWeekly(claude("claudeAutoB", 0), 20, "2026-11-18T12:00:00.000Z"),
    ];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: weeklyFull, now })?.selection
        .instanceId,
    ).toBe("claudeAutoB");
  });

  it("when every account is past 90%, uses the one with the most left", () => {
    const providers = [claude("claudeAuto", 92), claude("claudeAutoB", 97)];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers, now })?.selection.instanceId,
    ).toBe("claudeAuto");
    // Fable's allowance does not limit Opus, so A's highest relevant window is its 92% session.
    const fableFull = withWindow(claude("claudeAuto", 92), {
      id: "seven_day_fable",
      kind: "weekly",
      label: "Weekly · Fable",
      usedPercent: 98,
      resetsAt: inHours(48),
    });
    expect(routeTo([fableFull, claude("claudeAutoB", 97)])).toBe("claudeAuto");
  });

  it("with similar weekly pace and 5-hour use, spends the account whose weekly limit resets first", () => {
    // Both paces are 0.42%/h and B's window is slightly further along, but A resets a day sooner.
    const providers = [
      withWeekly(claude("claudeAutoB", 30), 40, "2026-11-18T12:00:00.000Z"),
      withWeekly(claude("claudeAuto", 25), 50, "2026-11-17T12:00:00.000Z"),
    ];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers, now })?.selection.instanceId,
    ).toBe("claudeAuto");
  });

  it("falls back to Antigravity, but not on a runtime the manifest rates broken", () => {
    const antigravity = {
      ...claude("antigravity", 0, false),
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-hydrogen",
          name: "Gemini 4 Hydrogen",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "thinking_level",
                label: "Thinking",
                type: "select" as const,
                options: ["low", "medium", "high"].map((id) => ({ id, label: id })),
              },
            ],
          },
        },
      ],
    } as unknown as ServerProvider;
    const providers = [claude("claudeAuto", 100), claude("claudeAutoB", 100), antigravity];
    expect(
      resolveAutoModelSelection({ selection: auto(), providers, now })?.selection,
    ).toMatchObject({
      instanceId: "antigravity",
      model: "gemini-4-hydrogen",
      options: [
        { id: "thinking_level", value: "high" },
        { id: "auto", value: "medium" },
      ],
    });
    // The server refuses every session on a runtime the manifest rates broken (agy 1.4.5).
    const broken = {
      ...antigravity,
      version: "1.4.5",
      compatibilityAdvisory: {
        status: "broken",
        message: "This provider version is known to be incompatible with this T3 Code release.",
        recommendedVersion: null,
        recommendedRange: ">=1.5.12 <2",
      },
    } as unknown as ServerProvider;
    expect(
      resolveAutoModelSelection({
        selection: auto(),
        providers: [claude("claudeAuto", 100), claude("claudeAutoB", 100), broken],
        now,
      }),
    ).toBeNull();
  });

  it("routes ChatGPT models by tier against Antigravity and moves threads off worker models", () => {
    const other = (
      id: string,
      driver: string,
      slugs: string | ReadonlyArray<string>,
      optionId: string,
    ) =>
      ({
        ...claude(id, 0, false),
        driver: ProviderDriverKind.make(driver),
        models: [slugs].flat().map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: optionId,
                label: "Effort",
                type: "select" as const,
                options: ["low", "medium", "high"].map((value) => ({ id: value, label: value })),
              },
            ],
          },
        })),
        usageLimits: undefined,
      }) as unknown as ServerProvider;
    const claudeOut = [claude("claudeAuto", 100), claude("claudeAutoB", 100)];
    // The models reported by the Plus account.
    const plus = [
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "gpt-6.1-terra",
      "gpt-6.1-sol",
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6-luna",
    ];
    const without = (...dropped: string[]) => plus.filter((slug) => !dropped.includes(slug));
    const agy = other("agy", "antigravity", "gemini-4-hydrogen", "thinking_level");
    const pick = (level: string, slugs: ReadonlyArray<string>, extra: ServerProvider[] = []) =>
      resolveAutoModelSelection({
        selection: auto(level),
        providers: [...claudeOut, ...extra, other("codex", "codex", slugs, "reasoningEffort")],
        now,
      })?.selection;

    // Each level has its own ChatGPT models at its own effort; unlisted ones are skipped.
    expect(pick("high", plus)).toMatchObject({
      instanceId: "codex",
      model: "gpt-6.2-astra",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "auto", value: "high" },
      ],
    });
    expect(pick("high", without("gpt-6.2-astra"))?.model).toBe("gpt-6-astra");
    // Without Astra, High drops to Luna: Sol is not an orchestrator.
    expect(pick("high", without("gpt-6.2-astra", "gpt-6-astra"))?.model).toBe("gpt-6-luna");
    expect(pick("medium", plus)).toMatchObject({
      instanceId: "codex",
      model: "gpt-6.2-astra",
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "auto", value: "medium" },
      ],
    });
    expect(pick("medium", without("gpt-6.2-astra"))?.model).toBe("gpt-6-astra");
    // A newer Astra in the Codex catalog takes the top slot, and a thread on the old one moves.
    const withNewer = [...plus, "gpt-6.3-astra"];
    expect(pick("medium", withNewer)?.model).toBe("gpt-6.3-astra");
    expect(pick("high", withNewer)?.model).toBe("gpt-6.3-astra");
    expect(
      resolveAutoModelSelection({
        selection: auto("medium"),
        providers: [...claudeOut, other("codex", "codex", withNewer, "reasoningEffort")],
        now,
        current: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-astra" },
      }),
    ).toMatchObject({ sticky: false, selection: { model: "gpt-6.3-astra" } });
    // A hand-added Astra says nothing about the plan: a lapsed one lists only Luna, and every turn
    // on the custom entry failed.
    const listed = other("codex", "codex", ["gpt-6-luna"], "reasoningEffort");
    const lapsed: ServerProvider = {
      ...listed,
      models: [
        ...listed.models,
        ...["gpt-6.2-astra", "gpt-6.3-astra"].map((slug) => ({
          ...listed.models[0]!,
          slug,
          name: slug,
          isCustom: true,
        })),
      ],
    };
    for (const level of ["high", "medium"]) {
      expect(
        resolveAutoModelSelection({
          selection: auto(level),
          providers: [...claudeOut, lapsed],
          now,
          current: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
        }),
      ).toMatchObject({ sticky: false, selection: { model: "gpt-6-luna" } });
    }
    expect(isAutoStrongWorker("codex", "gpt-6.3-astra")).toBe(true);
    expect(isAutoStrongWorker("codex", "gpt-6-astra")).toBe(false);
    const sols = ["gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-sol"];
    for (const level of ["high", "medium", "low"]) {
      expect(pick(level, sols)).toBeUndefined();
    }
    // A thread Auto parked on Sol earlier moves to Astra on its next message.
    expect(
      resolveAutoModelSelection({
        selection: auto("medium"),
        providers: [...claudeOut, other("codex", "codex", plus, "reasoningEffort")],
        now,
        current: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
      }),
    ).toMatchObject({ sticky: false, selection: { model: "gpt-6.2-astra" } });
    // Low starts with Luna (Claude is out here).
    expect(pick("low", plus)).toMatchObject({
      instanceId: "codex",
      model: "gpt-6-luna",
      options: [
        { id: "reasoningEffort", value: "low" },
        { id: "auto", value: "low" },
      ],
    });
    expect(pick("low", without("gpt-6-luna"))?.model).toBe("gpt-6.1-terra");
    // Hydrogen goes before Luna at high and medium, and after every Codex model at low.
    expect(pick("high", ["gpt-6-luna"], [agy])?.instanceId).toBe("agy");
    expect(pick("medium", ["gpt-6-luna"], [agy])?.instanceId).toBe("agy");
    expect(pick("low", ["gpt-6.1-terra"], [agy])?.instanceId).toBe("codex");
    expect(pick("low", sols, [agy])?.instanceId).toBe("agy");

    for (const level of ["high", "medium", "low"]) {
      expect(
        resolveAutoModelSelection({
          selection: auto(level),
          providers: [other("codex", "codex", plus, "reasoningEffort"), claude("claudeAuto", 0)],
          now,
        })?.selection.instanceId,
      ).toBe("claudeAuto");
    }

    const codex = other("codex", "codex", "gpt-6-luna", "reasoningEffort");
    const free = other("free", "opencode", "opencode/hy4-flash-free", "variant");
    const codexWithRoom = { ...codex, usageLimits: claude("fixture", 15).usageLimits };
    expect(
      resolveAutoModelSelection({
        selection: auto("medium"),
        providers: [free, codexWithRoom],
        current: { instanceId: free.instanceId, model: "opencode/hy4-flash-free" },
        now,
      })?.selection.instanceId,
    ).toBe("codex");
    const grok = other("grok", "grok", "grok-4.7", "reasoningEffort");
    const gemini = other("antigravity", "antigravity", "gemini-3.8-flash", "thinking_level");
    const route = (providers: ServerProvider[]) =>
      resolveAutoModelSelection({ selection: auto("high"), providers, now })?.selection;

    // Workers never orchestrate: with Claude out, high falls to Luna, not Flash or Grok.
    expect(route([...claudeOut, gemini, grok, codex])?.instanceId).toBe("codex");
  });

  it("never puts a thread on a worker-only model", () => {
    const worker = (id: string, driver: string, slug: string) =>
      ({
        ...claude(id, 0, false),
        driver: ProviderDriverKind.make(driver),
        models: [{ slug, name: slug, isCustom: false, capabilities: null }],
        usageLimits: undefined,
      }) as unknown as ServerProvider;
    const workers = [
      worker("free", "opencode", "opencode/mimo-v2.6-flash-free"),
      worker("deepseek", "opencode", "opencode/deepseek-v4.1-flash-free"),
      worker("grok", "grok", "grok-4.7"),
      worker("agyFlash", "antigravity", "gemini-3.8-flash"),
      worker("agyOss", "antigravity", "gpt-oss-120b-medium"),
      {
        ...claude("haiku", 0),
        models: [{ slug: "claude-haiku-5-5", name: "Haiku", isCustom: false, capabilities: null }],
      } as unknown as ServerProvider,
    ];
    for (const level of ["high", "medium", "low"]) {
      expect(
        resolveAutoModelSelection({ selection: auto(level), providers: workers, now }),
      ).toBeNull();
    }
  });

  it("runs Hydrogen, never Antigravity's Claude or DeepSeek, at every Auto level", () => {
    const agyModel = (
      slug: string,
      optionId: string,
      values: ReadonlyArray<string> = ["low", "medium", "high"],
    ) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: optionId,
            label: "Thought",
            type: "select" as const,
            options: values.map((id) => ({ id, label: id })),
          },
        ],
      },
    });
    const agy = (geminiUsed: number) =>
      ({
        ...claude("antigravity", 0, false),
        driver: ProviderDriverKind.make("antigravity"),
        models: [
          agyModel("gemini-4-hydrogen", "thought_level", ["low", "medium", "high", "xhigh"]),
          agyModel("claude-opus-4-6-thinking", "thought_level"),
          agyModel("claude-sonnet-4-6", "thought_level"),
          agyModel("gemini-3.8-flash", "thought_level"),
        ],
        usageLimits: {
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini",
              usedPercent: geminiUsed,
              resetsAt,
              modelIds: ["gemini-4-hydrogen", "gemini-3.8-flash"],
            },
            {
              id: "claude-5h",
              kind: "session",
              label: "Claude",
              usedPercent: 0,
              resetsAt,
              modelIds: ["claude-opus-4-6-thinking", "claude-sonnet-4-6"],
            },
          ],
        },
      }) as unknown as ServerProvider;
    const openCode = {
      ...claude("opencode", 0, false),
      driver: ProviderDriverKind.make("opencode"),
      models: [
        {
          slug: "opencode/deepseek-v4.1-flash-free",
          name: "DeepSeek V4.1 Flash Free",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "variant",
                label: "Variant",
                type: "select" as const,
                options: ["low", "high", "max"].map((id) => ({ id, label: id })),
              },
            ],
          },
        },
      ],
      usageLimits: undefined,
    } as unknown as ServerProvider;
    const claudeOut = [claude("claudeAuto", 100), claude("claudeAutoB", 100)];

    // Hydrogen goes first at high (xhigh) and medium (high) once Claude is out.
    for (const [level, effort] of [
      ["high", "xhigh"],
      ["medium", "high"],
    ] as const) {
      expect(
        resolveAutoModelSelection({
          selection: auto(level),
          providers: [...claudeOut, agy(10), openCode],
          now,
        })?.selection,
      ).toMatchObject({
        instanceId: "antigravity",
        model: "gemini-4-hydrogen",
        options: [
          { id: "thought_level", value: effort },
          { id: "auto", value: level },
        ],
      });
    }
    expect(
      resolveAutoModelSelection({
        selection: auto("low"),
        providers: [...claudeOut, agy(10)],
        now,
      })?.selection,
    ).toMatchObject({
      instanceId: "antigravity",
      model: "gemini-4-hydrogen",
      options: [
        { id: "thought_level", value: "low" },
        { id: "auto", value: "low" },
      ],
    });

    // With Hydrogen out nothing runs the thread: Antigravity's Claude has room but is too old, and
    // free DeepSeek is reserved for delegated workers.
    for (const level of ["high", "medium", "low"] as const) {
      expect(
        resolveAutoModelSelection({
          selection: auto(level),
          providers: [...claudeOut, agy(100), openCode],
          now,
        }),
      ).toBeNull();
    }
  });

  it("reads the level from auto-low / auto-medium / auto-high", () => {
    const providers = [claude("claudeAuto", 10)];
    const pick = (model: string) =>
      resolveAutoModelSelection({
        selection: { instanceId: ProviderInstanceId.make("claudeAuto"), model },
        providers,
        now,
      })?.selection.model;
    expect(pick("auto-high")).toBe("claude-opus-5-6");
    expect(pick("auto-medium")).toBe("claude-opus-5-6");
    expect(pick("auto-low")).toBe("claude-sonnet-5-6");
    expect(isAutoModelSlug("auto-low")).toBe(true);
    expect(isAutoModelSlug("auto-max")).toBe(false);

    // The routed model keeps its level, so the thread stays on Auto and clients show it.
    const routed = resolveAutoModelSelection({
      selection: auto("low"),
      providers,
      now,
    })!.selection;
    expect(isAutoModelSelection(routed)).toBe(true);
    expect(autoLevelSelection(routed)).toEqual({ instanceId: "claudeAuto", model: "auto-low" });
    expect(
      resolveAutoModelSelection({ selection: routed, providers, now, current: routed }),
    ).toMatchObject({ sticky: true, level: "low", selection: routed });
    const plain = { instanceId: ProviderInstanceId.make("claudeAuto"), model: "claude-opus-5-6" };
    expect(autoLevelSelection(plain)).toBe(plain);
  });

  it("skips blocked instances, the thread's current one included", () => {
    const current = { instanceId: ProviderInstanceId.make("claudeAuto"), model: "claude-opus-5-6" };
    const calm = [claude("claudeAuto", 20), claude("claudeAutoB", 5)];
    const blocked = (instanceId: string) => instanceId === "claudeAuto";
    expect(
      resolveAutoModelSelection({ selection: auto(), providers: calm, now, current, blocked }),
    ).toMatchObject({ sticky: false, selection: { instanceId: "claudeAutoB" } });
    expect(
      resolveAutoModelSelection({
        selection: auto(),
        providers: calm,
        now,
        current,
        blocked: () => true,
      }),
    ).toBeNull();
  });

  it("returns from a weaker fallback once a better model has room again", () => {
    const luna = {
      ...claude("codex", 0, false),
      driver: ProviderDriverKind.make("codex"),
      models: [{ slug: "gpt-6-luna", name: "GPT-6 Luna", isCustom: false, capabilities: null }],
      usageLimits: undefined,
    } as unknown as ServerProvider;
    const current = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" };
    const resolve = (claudeUsed: number) =>
      resolveAutoModelSelection({
        selection: auto(),
        providers: [claude("claudeAuto", claudeUsed), luna],
        now,
        current,
      });
    // Claude is back: the thread leaves Luna.
    expect(resolve(10)).toMatchObject({ sticky: false, selection: { instanceId: "claudeAuto" } });
    // Claude is nearly out or exhausted: no hop back that would fail again at once.
    expect(resolve(95)).toMatchObject({ sticky: true, selection: { instanceId: "codex" } });
    expect(resolve(100)).toMatchObject({ sticky: true, selection: { instanceId: "codex" } });
  });

  it("returns null when nothing is usable", () => {
    const providers = [claude("claudeAuto", 100), claude("claudeAutoB", 100)];
    expect(resolveAutoModelSelection({ selection: auto(), providers, now })).toBeNull();
  });

  describe("Antigravity on a paid Google AI plan", () => {
    const thought = (slug: string) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "thought_level",
            label: "Thought",
            type: "select" as const,
            options: ["low", "medium", "high", "xhigh"].map((id) => ({ id, label: id })),
          },
        ],
      },
    });
    /** The windows `agy usage` reports: Gemini and Claude/GPT ("3p") metered apart. */
    const paid = (used: { gemini?: number; thirdParty?: number } = {}) =>
      ({
        ...claude("agy", 0, false),
        driver: ProviderDriverKind.make("antigravity"),
        models: [thought("gemini-4-neon"), thought("gemini-4-hydrogen")],
        usageLimits: {
          checkedAt: inHours(0),
          windows: [
            ["gemini-weekly", used.gemini ?? 0],
            ["3p-weekly", used.thirdParty ?? 0],
          ].map(([id, usedPercent]) => ({
            id,
            kind: "weekly",
            label: id,
            usedPercent,
            resetsAt: inHours(168),
            windowDurationMins: 7 * 24 * 60,
          })),
        },
      }) as unknown as ServerProvider;
    const claudeOut = claude("claudeAuto", 100);
    const route = (level: string, agy: ServerProvider, turns = 0) =>
      resolveAutoModelSelection({
        selection: auto(level),
        providers: [claudeOut, agy],
        now,
        turnsToday: () => turns,
      })?.selection;

    it.each([
      ["high", "gemini-4-neon", "high"],
      ["medium", "gemini-4-neon", "medium"],
      ["low", "gemini-4-hydrogen", "low"],
    ])("runs %s on %s at %s", (level, model, effort) => {
      const selection = route(level, paid());
      expect(selection?.model).toBe(model);
      expect(selection?.options).toContainEqual({ id: "thought_level", value: effort });
    });

    it("follows the reported weekly usage instead of the daily turn cap", () => {
      const luna = {
        ...claude("codex", 0, false),
        driver: ProviderDriverKind.make("codex"),
        models: [thought("gpt-6-luna")],
      } as unknown as ServerProvider;
      const pick = (agy: ServerProvider) =>
        resolveAutoModelSelection({
          selection: auto("medium"),
          providers: [claudeOut, agy, luna],
          now,
          turnsToday: () => 50,
        })?.selection.model;
      expect(pick(paid())).toBe("gemini-4-neon");
      expect(pick(paid({ gemini: 100 }))).toBe("gpt-6-luna");
      expect(providerDailyCap(paid(), "gemini-4-neon")).toBeUndefined();
    });

    it("keeps Gemini's budget when the separate Claude and GPT quota is spent", () => {
      const fresh = claude("claudeAuto", 0);
      const pick = (thirdParty: number) =>
        resolveAutoModelSelection({
          selection: auto("medium"),
          // Opus is far behind its weekly pace, so Neon wins on budget alone.
          providers: [withWeekly(fresh, 80, inHours(168)), paid({ thirdParty })],
          now,
        })?.selection.model;
      expect(pick(0)).toBe("gemini-4-neon");
      expect(pick(100)).toBe("gemini-4-neon");
    });

    it("hands Hydrogen work out while the weekly quota lasts, whatever the turn count", () => {
      const pick = (agy: ServerProvider) =>
        pickAutoWorker({
          providers: [agy],
          now,
          turnsToday: () => 50,
          blocked: () => false,
        });
      expect(pick(paid())).toEqual({ instanceId: "agy", model: "gemini-4-hydrogen" });
      expect(pick(paid({ gemini: 95 }))).toBeNull();
    });

    it.each([
      ["high", "gemini-4-neon"],
      ["medium", "gemini-4-neon"],
      ["low", "gemini-4-hydrogen"],
    ])("prefers the paid login over a free one at %s in either order", (level, model) => {
      // The free login's daily cap beat the paid one's report only when it was listed second.
      const free = {
        ...paid(),
        instanceId: ProviderInstanceId.make("agyFree"),
        models: [thought("gemini-4-hydrogen")],
        usageLimits: undefined,
      } as unknown as ServerProvider;
      const pick = (providers: ReadonlyArray<ServerProvider>) => {
        const selection = resolveAutoModelSelection({
          selection: auto(level),
          providers,
          now,
          turnsToday: () => 0,
        })?.selection;
        return [selection?.instanceId, selection?.model];
      };
      expect(pick([paid({ gemini: 10 }), free])).toEqual(["agy", model]);
      expect(pick([free, paid({ gemini: 10 })])).toEqual(["agy", model]);
    });

    it("reviews a Claude or GPT lead's work on Neon, one review at a time", () => {
      const review = (leadModel: string, agy = paid(), running = 0, benched = false) =>
        pickReviewWorker({
          providers: [agy],
          leadModel,
          now,
          turnsToday: () => 0,
          blocked: () => benched,
          running,
        });
      const neon = { instanceId: "agy", model: "gemini-4-neon" };
      expect(review("claude-opus-5-6")).toEqual(neon);
      expect(review("gpt-6-luna")).toEqual(neon);
      // Neon must not review its own family's work.
      expect(review("gemini-4-neon")).toBeNull();
      expect(review("gemini-4-hydrogen")).toBeNull();
      expect(review("claude-opus-5-6", paid(), 1)).toBeNull();
      expect(review("claude-opus-5-6", paid({ gemini: 95 }))).toBeNull();
      expect(review("claude-opus-5-6", paid(), 0, true)).toBeNull();
      const withoutNeon = { ...paid(), models: [thought("gemini-4-hydrogen")] };
      expect(review("claude-opus-5-6", withoutNeon as unknown as ServerProvider)).toBeNull();
    });
  });

  describe("two Antigravity accounts without usage reports", () => {
    const thought = (slug: string) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "thought_level",
            label: "Thought",
            type: "select" as const,
            options: ["low", "medium", "high", "xhigh"].map((id) => ({ id, label: id })),
          },
        ],
      },
    });
    const account = (id: string) =>
      ({
        ...claude(id, 0, false),
        driver: ProviderDriverKind.make("antigravity"),
        models: [thought("gemini-4-hydrogen")],
        usageLimits: undefined,
      }) as unknown as ServerProvider;
    const claudeOut = [claude("claudeAuto", 100), claude("claudeAutoB", 100)];
    const providers = [...claudeOut, account("agyA"), account("agyB")];
    const cap = AUTO_DAILY_TURN_CAPS["gemini"]!;
    const route = (
      turns: Record<string, number>,
      from: ReadonlyArray<ServerProvider> = providers,
    ) =>
      resolveAutoModelSelection({
        selection: auto("medium"),
        providers: from,
        now,
        turnsToday: (id, pool) => turns[`${id}|${pool}`] ?? 0,
      })?.selection;

    it("sends the turn to the account that spent less of its Hydrogen today", () => {
      expect(route({ "agyA|gemini": 5, "agyB|gemini": 1 })?.instanceId).toBe("agyB");
      expect(route({ "agyA|gemini": 1, "agyB|gemini": 5 })?.instanceId).toBe("agyA");
    });

    it("moves to the next tier when both accounts reach the daily Hydrogen cap", () => {
      const luna = {
        ...claude("codex", 0, false),
        driver: ProviderDriverKind.make("codex"),
        models: [thought("gpt-6-luna")],
      } as unknown as ServerProvider;
      expect(route({ "agyA|gemini": cap, "agyB|gemini": cap }, [...providers, luna])?.model).toBe(
        "gpt-6-luna",
      );
    });

    it("still uses an account past its cap when nothing else is left", () => {
      expect(route({ "agyA|gemini": cap, "agyB|gemini": cap })?.model).toBe("gemini-4-hydrogen");
    });

    it("picks the same route whatever order the providers are listed in", () => {
      const turns = { "agyA|gemini": 3, "agyB|gemini": 2 };
      const forward = route(turns);
      const reversed = resolveAutoModelSelection({
        selection: auto("medium"),
        providers: [...providers].reverse(),
        now,
        turnsToday: (id, pool) => turns[`${id}|${pool}` as keyof typeof turns] ?? 0,
      })?.selection;
      expect(reversed).toEqual(forward);
    });

    it("ignores the display-only Auto windows when it routes", () => {
      // The server adds an "auto-budget" window at 100% once the cap is reached; routing must
      // still use the pool as the last resort instead of treating it as exhausted.
      const full = (p: ServerProvider) =>
        ({
          ...p,
          usageLimits: {
            checkedAt: inHours(0),
            windows: [
              {
                id: "auto-budget-gemini",
                kind: "other",
                label: "Hydrogen",
                usedPercent: 100,
                modelIds: ["gemini-4-hydrogen"],
              },
            ],
          },
        }) as unknown as ServerProvider;
      const capped = {
        "agyA|gemini": cap,
        "agyB|gemini": cap,
      };
      expect(
        resolveAutoModelSelection({
          selection: auto("medium"),
          providers: [...claudeOut, full(account("agyA")), full(account("agyB"))],
          now,
          turnsToday: (id, pool) => capped[`${id}|${pool}` as keyof typeof capped] ?? 0,
        })?.selection.model,
      ).toBe("gemini-4-hydrogen");
    });
  });

  it("benches only the Claude model whose weekly allowance ran out", () => {
    const weeklyReset = inHours(48);
    const opusOut = withWindow(withWeekly(claude("claudeAuto", 40), 60, weeklyReset), {
      id: "seven_day_opus",
      kind: "weekly",
      label: "Weekly · Opus",
      usedPercent: 100,
      resetsAt: weeklyReset,
    });
    expect(autoBenchPool(opusOut, "claude-opus-5-6", now)).toBe("claude-opus-5-6");
    // The 5-hour window covers the whole account.
    expect(autoBenchPool(claude("claudeAuto", 100), "claude-opus-5-6", now)).toBe("*");
    expect(autoQuotaPool("claudeAgent", "claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
    // The account keeps its other models: Medium drops from Opus to Sonnet on it.
    expect(
      resolveAutoModelSelection({
        selection: auto("medium"),
        providers: [claude("claudeAuto", 10)],
        now,
        blocked: (_id, _model, pool) => pool === "claude-opus-5-6",
      })?.selection,
    ).toMatchObject({ instanceId: "claudeAuto", model: "claude-sonnet-5-6" });
  });

  it("benches only the model when its limit resets after every window the account reports", () => {
    // Pro bills Fable from paid credits that reset at the month's end; the account has room.
    const pro = withWeekly(claude("claudeAgent_2", 79), 24, inHours(121));
    const monthEnd = Date.parse(inHours(27 * 24));
    expect(autoBenchPool(pro, "claude-fable-5-2", now, monthEnd)).toBe("claude-fable-5-2");
    expect(autoBenchPool(pro, "claude-fable-5-2", now, Date.parse(inHours(121)))).toBe("*");
    expect(autoBenchPool(pro, "claude-fable-5-2", now)).toBe("*");
  });

  it("maps Antigravity models to their quota pools and other providers to the whole account", () => {
    // Hydrogen and Flash share one quota; Claude 4.6 and GPT-OSS share the third-party one.
    expect(autoQuotaPool("antigravity", "gemini-4-hydrogen")).toBe("gemini");
    expect(autoQuotaPool("antigravity", "gemini-3.8-flash")).toBe("gemini");
    expect(autoQuotaPool("antigravity", "claude-opus-4-6-thinking")).toBe("third-party");
    expect(autoQuotaPool("antigravity", "claude-sonnet-4-6")).toBe("third-party");
    expect(autoQuotaPool("antigravity", "gpt-oss-120b-medium")).toBe("third-party");
    expect(autoQuotaPool("codex", "gpt-6.2-sol")).toBe("*");
  });
});

describe("pickAutoWorker", () => {
  describe("on Claude", () => {
    // Weekly use and resets as probed 2026-12-03: A spent, B a little ahead, W far ahead.
    const plainA = withWeekly(claude("claudeAgent", 0, false), 100, inHours(40));
    const plainB = withWeekly(claude("claudeAgent_2", 0, false), 14, inHours(137));
    const plainW = withWeekly(claude("claudeAgent_claudew", 0, false), 2, inHours(124));
    const autoW = withWeekly(claude("claudeAutoW", 0), 2, inHours(124));
    const pick = (providers: ReadonlyArray<ServerProvider>) =>
      pickAutoWorker({
        providers,
        driver: "claudeAgent",
        now,
        turnsToday: () => 0,
        blocked: () => false,
      });

    it("runs Sonnet on the plain login furthest ahead of its weekly pace", () => {
      expect(pick([plainA, plainB, autoW, plainW])).toEqual({
        instanceId: "claudeAgent_claudew",
        model: "claude-sonnet-5-6",
      });
    });

    it("takes no older Claude model from a login that lacks Sonnet 5.6", () => {
      const older = {
        ...plainW,
        models: ["claude-sonnet-5-5", "claude-haiku-5-5"].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
        })),
      } as unknown as ServerProvider;
      expect(pick([older])).toBeNull();
    });

    it("leaves the second half of a login's session to the orchestrator on it", () => {
      // W's Sonnet workers once spent its session to 91% while its Fable orchestrator ran there.
      const busyW = withWeekly(claude("claudeAgent_claudew", 60, false), 2, inHours(124));
      expect(pick([plainA, plainB, busyW])).toEqual({
        instanceId: "claudeAgent_2",
        model: "claude-sonnet-5-6",
      });
    });

    it("spends no quota that is behind an even pace, unknown, or on an Auto login", () => {
      const behind = withWeekly(claude("claudeAgent_2", 0, false), 80, inHours(100));
      const unknown = claude("claudeAgent", 0, false);
      expect(pick([behind, unknown, autoW])).toBeNull();
    });
  });

  const workModel = (slug: string) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
  });
  const opencodeProvider = (
    id: string,
    slugs: ReadonlyArray<string>,
    dataCollection: "deny" | "allow" = "deny",
  ): ServerProvider =>
    ({
      ...claude(id, 0, false),
      driver: ProviderDriverKind.make("opencode"),
      models: slugs.map(workModel),
      usageLimits: undefined,
      dataCollection,
    }) as unknown as ServerProvider;
  const antigravityProvider = (
    id: string,
    slugs: ReadonlyArray<string> = ["gemini-4-hydrogen"],
  ): ServerProvider =>
    ({
      ...claude(id, 0, false),
      driver: ProviderDriverKind.make("antigravity"),
      models: slugs.map(workModel),
      usageLimits: undefined,
    }) as unknown as ServerProvider;
  const turnsFrom =
    (turns: Record<string, number>) =>
    (instanceId: string, pool: string): number =>
      turns[`${instanceId}|${pool}`] ?? 0;
  const never = () => false;

  it("takes OpenRouter's free models first and the school server once they are benched", () => {
    const router = "openrouter/recursive/flint-v1.1:free";
    const providers = [
      opencodeProvider("free", ["opencode/hy4-flash-free", SCHOOL_WORKER_MODEL, router]),
    ];
    const pick = (blocked: (instanceId: string, pool: string) => boolean) =>
      pickAutoWorker({ providers, driver: "opencode", now, turnsToday: () => 0, blocked });
    expect(pick(never)).toEqual({ instanceId: "free", model: router });
    expect(pick((_, pool) => pool === router)?.model).toBe(SCHOOL_WORKER_MODEL);
    // Its own pool: a school 429 benches only the school model, not the whole instance.
    expect(autoQuotaPool("opencode", SCHOOL_WORKER_MODEL)).toBe(SCHOOL_WORKER_MODEL);
    expect(isAutoWorkerModelAllowed("opencode", SCHOOL_WORKER_MODEL, false)).toBe(true);
  });

  it("never picks a paid OpenRouter model", () => {
    const providers = [
      opencodeProvider("free", ["openrouter/anthropic/claude-sonnet-5.5", SCHOOL_WORKER_MODEL]),
    ];
    expect(
      pickAutoWorker({ providers, driver: "opencode", now, turnsToday: () => 0, blocked: never })
        ?.model,
    ).toBe(SCHOOL_WORKER_MODEL);
  });

  it("fills OpenRouter up to 3 running workers, then school, then Zen", () => {
    const router = "openrouter/recursive/flint-v1.1:free";
    const zen = "opencode/mimo-v2.6-flash-free";
    const providers = [opencodeProvider("free", [zen, router, SCHOOL_WORKER_MODEL])];
    const running: Record<string, number> = {};
    const picks: string[] = [];
    for (let i = 0; i < 9; i++) {
      const pick = pickAutoWorker({
        providers,
        driver: "opencode",
        now,
        turnsToday: () => 0,
        blocked: never,
        running: (group) => running[group] ?? 0,
      });
      picks.push(pick!.model);
      running[autoWorkerGroup(pick!.model)] = (running[autoWorkerGroup(pick!.model)] ?? 0) + 1;
    }
    expect(picks).toEqual([
      router,
      router,
      router,
      SCHOOL_WORKER_MODEL,
      SCHOOL_WORKER_MODEL,
      SCHOOL_WORKER_MODEL,
      SCHOOL_WORKER_MODEL,
      zen,
      zen,
    ]);
  });

  it("benches every Zen free model when Zen's free usage limit is reached", () => {
    const error = "Free usage limit reached. Connect a provider or subscribe to OpenCode Go.";
    const pool = autoWorkerBenchPool("opencode", "opencode/deepseek-v4.1-flash-free", error);
    expect(pool).toBe(ZEN_FREE_POOL);
    const providers = [
      opencodeProvider("free", [
        "opencode/deepseek-v4.1-flash-free",
        "opencode/hy4-flash-free",
        "openrouter/recursive/flint-v1.1:free",
      ]),
    ];
    expect(
      pickAutoWorker({
        providers,
        driver: "opencode",
        now,
        turnsToday: () => 0,
        blocked: (_, benched) => benched === pool,
        excludeModel: "opencode/deepseek-v4.1-flash-free",
      })?.model,
    ).toBe("openrouter/recursive/flint-v1.1:free");
  });

  it("returns a named opencode model that still has budget", () => {
    const providers = [
      opencodeProvider("free", [
        "opencode/mimo-v2.6-flash-free",
        "opencode/deepseek-v4.1-flash-free",
      ]),
    ];
    // The other model is less used, but the named one has room, so the pick stays as named.
    expect(
      pickAutoWorker({
        providers,
        requested: { instanceId: "free", model: "opencode/mimo-v2.6-flash-free" },
        now,
        turnsToday: turnsFrom({
          "free|opencode/mimo-v2.6-flash-free": 20,
          "free|opencode/deepseek-v4.1-flash-free": 0,
        }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "free", model: "opencode/mimo-v2.6-flash-free" });
  });

  it("moves a named opencode model at its daily cap to the model with the most budget left", () => {
    const providers = [
      opencodeProvider("free", [
        "opencode/mimo-v2.6-flash-free",
        "opencode/deepseek-v4.1-flash-free",
        "opencode/hy4-flash-free",
      ]),
    ];
    expect(
      pickAutoWorker({
        providers,
        requested: { instanceId: "free", model: "opencode/mimo-v2.6-flash-free" },
        now,
        turnsToday: turnsFrom({
          "free|opencode/mimo-v2.6-flash-free": 100,
          "free|opencode/deepseek-v4.1-flash-free": 40,
          "free|opencode/hy4-flash-free": 10,
        }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "free", model: "opencode/hy4-flash-free" });
  });

  it("moves off a named opencode model that is blocked", () => {
    const providers = [
      opencodeProvider("free", ["opencode/hy4-flash-free", "opencode/deepseek-v4.1-flash-free"]),
    ];
    expect(
      pickAutoWorker({
        providers,
        requested: { instanceId: "free", model: "opencode/hy4-flash-free" },
        now,
        turnsToday: turnsFrom({}),
        blocked: (instanceId, pool) => instanceId === "free" && pool === "opencode/hy4-flash-free",
      }),
    ).toEqual({ instanceId: "free", model: "opencode/deepseek-v4.1-flash-free" });
  });

  it("keeps a retry on its instance and off the model that failed", () => {
    const failed = "opencode/deepseek-v4.1-flash-free";
    const other = "opencode/hy4-flash-free";
    const providers = [
      opencodeProvider("first", [failed, other]),
      opencodeProvider("second", [other]),
    ];
    const input = {
      providers,
      requested: { instanceId: "first", model: failed },
      now,
      blocked: never,
    };
    // As named, the failed model runs on its own instance.
    expect(pickAutoWorker({ ...input, turnsToday: turnsFrom({}) })).toEqual({
      instanceId: "first",
      model: failed,
    });
    // A retry skips it, takes the other model there, and never moves to the second instance.
    expect(
      pickAutoWorker({
        ...input,
        excludeModel: failed,
        onlyInstanceId: "first",
        turnsToday: turnsFrom({}),
      }),
    ).toEqual({ instanceId: "first", model: other });
    // With that instance out of budget the retry stops instead of spilling over.
    expect(
      pickAutoWorker({
        ...input,
        excludeModel: failed,
        onlyInstanceId: "first",
        turnsToday: turnsFrom({ "first|opencode/hy4-flash-free": 100 }),
      }),
    ).toBeNull();
  });

  it("picks the Antigravity account with the most Hydrogen budget left when no target is named", () => {
    const providers = [antigravityProvider("agyA"), antigravityProvider("agyB")];
    expect(
      pickAutoWorker({
        providers,
        now,
        turnsToday: turnsFrom({ "agyA|gemini": 5, "agyB|gemini": 2 }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "agyB", model: "gemini-4-hydrogen" });
  });

  it("balances a model-only target across instances running that model", () => {
    const model = "opencode/deepseek-v4.1-flash-free";
    expect(
      pickAutoWorker({
        providers: [
          opencodeProvider("first", [model, "opencode/hy4-flash-free"]),
          opencodeProvider("second", [model]),
        ],
        driver: "opencode",
        requested: { model },
        now,
        turnsToday: turnsFrom({
          "first|opencode/deepseek-v4.1-flash-free": 90,
          "second|opencode/deepseek-v4.1-flash-free": 20,
        }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "second", model });
  });

  it("uses the best eligible model on a requested instance when no model is named", () => {
    expect(
      pickAutoWorker({
        providers: [
          opencodeProvider("first", [
            "opencode/deepseek-v4.1-flash-free",
            "opencode/hy4-flash-free",
          ]),
          opencodeProvider("second", ["opencode/deepseek-v4.1-flash-free"]),
        ],
        requested: { instanceId: "first" },
        now,
        turnsToday: turnsFrom({
          "first|opencode/deepseek-v4.1-flash-free": 90,
          "first|opencode/hy4-flash-free": 20,
        }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "first", model: "opencode/hy4-flash-free" });
  });

  it("returns null for a requested orchestrator instance", () => {
    const providers = [
      claude("claudeAuto", 10),
      opencodeProvider("free", ["opencode/hy4-flash-free"]),
    ];
    expect(
      pickAutoWorker({
        providers,
        requested: { instanceId: "claudeAuto", model: "claude-opus-5-6" },
        now,
        turnsToday: turnsFrom({}),
        blocked: never,
      }),
    ).toBeNull();
  });

  it("returns null when every candidate is out of budget", () => {
    const providers = [
      opencodeProvider("free", ["opencode/hy4-flash-free", "opencode/deepseek-v4.1-flash-free"]),
    ];
    expect(
      pickAutoWorker({
        providers,
        requested: { instanceId: "free", model: "opencode/hy4-flash-free" },
        now,
        turnsToday: turnsFrom({
          "free|opencode/hy4-flash-free": 100,
          "free|opencode/deepseek-v4.1-flash-free": 100,
        }),
        blocked: never,
      }),
    ).toBeNull();
  });

  it("uses a named OpenRouter free worker until the shared pool reaches its cap", () => {
    const model = "openrouter/recursive/flint-v1.1:free";
    const fallback = "opencode/deepseek-v4.1-flash-free";
    const input = {
      providers: [
        opencodeProvider("free", [model, "openrouter/scaledown/toolcall:free", fallback]),
      ],
      requested: { instanceId: "free", model },
      now,
      blocked: never,
    };
    expect(pickAutoWorker({ ...input, turnsToday: turnsFrom({ "free|openrouter": 999 }) })).toEqual(
      {
        instanceId: "free",
        model,
      },
    );
    expect(
      pickAutoWorker({ ...input, turnsToday: turnsFrom({ "free|openrouter": 1000 }) }),
    ).toEqual({
      instanceId: "free",
      model: fallback,
    });
  });

  it("prioritizes OpenRouter free over Zen free when no model is requested", () => {
    const openrouter = "openrouter/recursive/flint-v1.1:free";
    expect(
      pickAutoWorker({
        providers: [opencodeProvider("free", ["opencode/deepseek-v4.1-flash-free", openrouter])],
        driver: "opencode",
        now,
        turnsToday: turnsFrom({
          "free|opencode/deepseek-v4.1-flash-free": 0,
          "free|openrouter": 10,
        }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "free", model: openrouter });
  });

  it("spreads a no-model OpenRouter pick to the model with fewer turns today, catalog order on a tie", () => {
    const first = "openrouter/recursive/flint-v1.1:free";
    const second = "openrouter/scaledown/toolcall:free";
    const pick = (turns: Record<string, number>) =>
      pickAutoWorker({
        providers: [opencodeProvider("free", [first, second])],
        driver: "opencode",
        now,
        // The same shared "openrouter" pool count for both; only the per-model counts differ.
        turnsToday: turnsFrom({ "free|openrouter": 5, ...turns }),
        blocked: never,
      });
    // The first model has more turns under its own key today, so the second goes first.
    expect(pick({ [`free|${first}`]: 4, [`free|${second}`]: 1 })).toEqual({
      instanceId: "free",
      model: second,
    });
    // Equal per-model counts keep catalog order.
    expect(pick({ [`free|${first}`]: 2, [`free|${second}`]: 2 })).toEqual({
      instanceId: "free",
      model: first,
    });
  });

  it("falls back to Zen free after OpenRouter allowance is exhausted when no model is requested", () => {
    const openrouter = "openrouter/recursive/flint-v1.1:free";
    expect(
      pickAutoWorker({
        providers: [opencodeProvider("free", ["opencode/deepseek-v4.1-flash-free", openrouter])],
        driver: "opencode",
        now,
        turnsToday: turnsFrom({ "free|openrouter": 1000 }),
        blocked: never,
      }),
    ).toEqual({ instanceId: "free", model: "opencode/deepseek-v4.1-flash-free" });
  });

  it("for an unavailable explicit OpenRouter model, prefers another OpenRouter worker over Zen", () => {
    const requested = "openrouter/recursive/flint-v1.1:free";
    const otherOpenRouter = "openrouter/scaledown/toolcall:free";
    expect(
      pickAutoWorker({
        providers: [
          opencodeProvider("a", [requested, "opencode/deepseek-v4.1-flash-free"]),
          opencodeProvider("b", [otherOpenRouter]),
        ],
        requested: { instanceId: "a", model: requested },
        now,
        turnsToday: turnsFrom({}),
        blocked: (instanceId, pool) => instanceId === "a" && pool === "openrouter",
      }),
    ).toEqual({ instanceId: "b", model: otherOpenRouter });
  });

  it("moves a job from a benched Zen model to OpenRouter before another Zen model", () => {
    const openrouter = "openrouter/recursive/flint-v1.1:free";
    expect(
      pickAutoWorker({
        providers: [
          opencodeProvider("free", [
            "opencode/deepseek-v4.1-flash-free",
            "opencode/hy4-flash-free",
            openrouter,
          ]),
        ],
        requested: { instanceId: "free", model: "opencode/deepseek-v4.1-flash-free" },
        now,
        turnsToday: turnsFrom({}),
        blocked: (_instanceId, pool) => pool === "opencode/deepseek-v4.1-flash-free",
      }),
    ).toEqual({ instanceId: "free", model: openrouter });
  });

  it("skips an OpenRouter free model that is benched on its own", () => {
    const first = "openrouter/recursive/flint-v1.1:free";
    const second = "openrouter/scaledown/toolcall:free";
    expect(
      pickAutoWorker({
        providers: [opencodeProvider("free", [first, second])],
        driver: "opencode",
        now,
        turnsToday: turnsFrom({}),
        blocked: (_instanceId, pool) => pool === first,
      }),
    ).toEqual({ instanceId: "free", model: second });
  });

  it("benches one OpenRouter free model for its upstream's limit and the pool for the account's", () => {
    const model = "openrouter/recursive/flint-v1.1:free";
    const provider = opencodeProvider("free", [model]);
    expect(autoBenchPool(provider, model, now, undefined, "Provider returned error")).toBe(model);
    expect(
      autoBenchPool(provider, model, now, undefined, "Rate limit exceeded: free-models-per-day"),
    ).toBe("openrouter");
    expect(autoBenchPool(provider, "opencode/hy4-flash-free", now)).toBe("opencode/hy4-flash-free");
  });

  it("maps each driver and model to its daily turn cap", () => {
    expect(autoDailyCap("opencode", "opencode/gpt-5")).toBeUndefined();
    expect(autoDailyCap("opencode", "openrouter/anthropic/claude-sonnet-4")).toBeUndefined();
    expect(autoDailyCap("opencode", "opencode/hy4-flash-free")).toBe(100);
    expect(autoDailyCap("opencode", "openrouter/x:free")).toBe(1000);
    expect(autoDailyCap("antigravity", "gemini-4-hydrogen")).toBe(10);
    expect(autoDailyCap("codex", "gpt-6-luna")).toBeUndefined();
  });

  it("keeps a normal thread's workers on free models that do not train on inputs", () => {
    const providers = [
      opencodeProvider("free", [
        "opencode/big-pickle",
        "opencode/flint-40b-free",
        "openrouter/nvidia/nemotron-3.5-lightning:free",
        "opencode/deepseek-v4.1-flash-free",
      ]),
    ];
    const input = (requested?: { model: string }) => ({
      providers,
      driver: "opencode",
      ...(requested ? { requested } : {}),
      now,
      turnsToday: turnsFrom({}),
      blocked: never,
    });
    expect(pickAutoWorker(input())).toEqual({
      instanceId: "free",
      model: "opencode/deepseek-v4.1-flash-free",
    });
    expect(pickAutoWorker(input({ model: "opencode/big-pickle" }))).toEqual({
      instanceId: "free",
      model: "opencode/deepseek-v4.1-flash-free",
    });
  });

  it("gives a swarm thread's workers Zen's other free models too, but no OpenRouter model outside the list", () => {
    const providers = [
      opencodeProvider("free", [
        "opencode/big-pickle",
        "opencode/flint-40b-free",
        "openrouter/nvidia/nemotron-3.5-lightning:free",
        "opencode/deepseek-v4.1-flash-free",
        "openrouter/recursive/flint-v1.1:free",
      ]),
    ];
    const input = (requested?: { model: string }) => ({
      providers,
      driver: "opencode",
      swarm: true,
      ...(requested ? { requested } : {}),
      now,
      turnsToday: turnsFrom({}),
      blocked: never,
    });
    expect(pickAutoWorker(input({ model: "opencode/big-pickle" }))).toEqual({
      instanceId: "free",
      model: "opencode/big-pickle",
    });
    expect(
      pickAutoWorker(input({ model: "openrouter/nvidia/nemotron-3.5-lightning:free" })),
    ).toEqual({ instanceId: "free", model: "openrouter/recursive/flint-v1.1:free" });
  });

  it("counts OpenRouter's free router against the shared OpenRouter pool", () => {
    expect(autoQuotaPool("opencode", "openrouter/openrouter/free")).toBe("openrouter");
    expect(autoDailyCap("opencode", "openrouter/openrouter/free")).toBe(1000);
  });

  it("gives an OpenCode instance that lets OpenRouter keep requests only to a swarm", () => {
    const nemotron = "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free";
    const deepseek = "opencode/deepseek-v4.1-flash-free";
    const open = opencodeProvider("open", [nemotron, deepseek], "allow");
    const pick = (providers: ReadonlyArray<ServerProvider>, swarm: boolean) =>
      pickAutoWorker({
        providers,
        requested: { instanceId: "open", model: nemotron },
        swarm,
        now,
        turnsToday: turnsFrom({}),
        blocked: never,
      });
    const providers = [opencodeProvider("private", [deepseek]), open];
    expect(pick(providers, false)).toEqual({ instanceId: "private", model: deepseek });
    expect(pick(providers, true)).toEqual({ instanceId: "open", model: nemotron });
    // An instance that does not say how OpenRouter treats its requests counts as one that keeps them.
    const { dataCollection: _dataCollection, ...unknown } = open;
    expect(pick([unknown], false)).toBeNull();
    expect(pick([unknown], true)).toEqual({ instanceId: "open", model: nemotron });
  });

  it("lets a swarm name any free OpenCode model on another machine, and a normal thread the list", () => {
    const nemotron = "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free";
    expect(isAutoWorkerModelAllowed("opencode", nemotron, false)).toBe(false);
    expect(isAutoWorkerModelAllowed("opencode", nemotron, true)).toBe(true);
    expect(isAutoWorkerModelAllowed("opencode", "opencode/deepseek-v4.1-flash-free", false)).toBe(
      true,
    );
    expect(isAutoWorkerModelAllowed("opencode", "opencode/gpt-5", true)).toBe(false);
  });
});

describe("Auto switches", () => {
  const providers = [withWeekly(claude("claudeAuto", 10), 10, inHours(100))];
  const route = (level: string, text?: string, current?: ModelSelection) =>
    resolveAutoModelSelection({
      selection: { instanceId: ProviderInstanceId.make("claudeAuto"), model: `auto-${level}` },
      providers,
      now,
      ...(text === undefined ? {} : { task: { text } }),
      ...(current === undefined ? {} : { current }),
    })!.selection;
  const effort = (selection: ModelSelection) =>
    selection.options?.find((option) => option.id === "effort")?.value;

  it("writes a plan-mode turn one effort step up, on the same model", () => {
    const plan = (level: string, current?: ModelSelection) =>
      resolveAutoModelSelection({
        selection: { instanceId: ProviderInstanceId.make("claudeAuto"), model: `auto-${level}` },
        providers,
        now,
        planning: true,
        ...(current === undefined ? {} : { current }),
      })!.selection;
    for (const level of ["low", "medium", "high"]) {
      const base = route(level);
      const planned = plan(level);
      expect(planned.model).toBe(base.model);
      expect(effort(planned)).toBe(
        { low: "medium", medium: "high", xhigh: "max", max: "max" }[String(effort(base))],
      );
    }
    // Leaving plan mode re-routes the sticky model back to its base effort.
    const medium = plan("medium");
    expect(effort(route("medium", undefined, medium))).toBe("medium");
  });

  it("turns Super on at High only, by keyword or switch, until auto normal", () => {
    const strong = route("high", "auto super: build the importer");
    expect(isSuperAutoSelection(strong)).toBe(true);
    // Super is its own switch: it neither changes the effort nor turns the swarm on.
    expect([effort(strong), isSwarmAutoSelection(strong)]).toEqual(["max", false]);
    expect(isSuperAutoSelection(route("high", "continue", strong))).toBe(true);
    expect(autoLevelSelection(strong)).toMatchObject({
      model: "auto-high",
      options: [{ id: "autoSuper", value: true }],
    });
    expect(isSuperAutoSelection(route("high", "auto normal", strong))).toBe(false);
    expect(isSuperAutoSelection(route("medium", "auto super"))).toBe(false);
    expect(isSuperAutoSelection(route("high", "why is auto super so slow?"))).toBe(false);

    const both = route("high", "auto swarm", strong);
    expect([isSwarmAutoSelection(both), isSuperAutoSelection(both)]).toEqual([true, true]);
    expect(autoStateNote(both, true)).toContain("Auto workers: swarm.");
    expect(autoStateNote(both, true)).toContain("Auto workers: super.");
    expect(autoStateNote(route("high", "fix it"), true)).toBe(
      "Auto level: high.\n\nAuto workers: normal. Swarm and Super are off.\n\n" +
        "Free workers first: hand every specified piece to a free worker with delegate_task, whatever its size, instead of the usual line thresholds. Reading too: files you only need a summary of go to a read-only brief; read yourself only what you must judge, because everything you read is paid for again on each of your later turns. Leave target out and T3 picks a free model that does not train on inputs; what is left of their daily allowance is lost each night. Run up to 6 workers at once. Delegate independent work whenever it is ready without asking. Give every worker a goal, scope and check. Fill available slots and refill them as jobs finish. Never duplicate work. Keep planning, decisions and the final checks yourself, read every worker diff before you accept it, and do a piece yourself only when briefing it would take longer than doing it.\n\n" +
        "These Auto lines replace any earlier ones, including those in your system prompt.\n\n" +
        AUTO_REPLY_NOTE,
    );
    expect(
      autoStateNote(
        {
          instanceId: ProviderInstanceId.make("claudeAuto"),
          model: "claude-opus-5-6",
        },
        true,
      ),
    ).toBeUndefined();
    expect(
      autoOrchestratorNote("high", { swarm: false, strong: true, freeWorkers: true }),
    ).toContain("Auto workers: super.");
    expect(
      autoOrchestratorNote("medium", { swarm: false, strong: true, freeWorkers: true }),
    ).not.toContain("Auto workers: super.");

    const switched = resolveAutoModelSelection({
      selection: {
        instanceId: ProviderInstanceId.make("claudeAuto"),
        model: "auto-high",
        options: [{ id: "autoSuper", value: true }],
      },
      providers,
      now,
    })!.selection;
    expect(isSuperAutoSelection(switched)).toBe(true);
    expect(autoModelOptionDescriptors("auto-high").map((option) => option.id)).toEqual([
      "autoSwarm",
      "autoSuper",
    ]);
    expect(autoModelOptionDescriptors("auto-medium").map((option) => option.id)).toEqual([
      "autoSwarm",
    ]);
    // The switch says how many workers that level's swarm runs.
    expect(
      ["auto-low", "auto-medium", "auto-high", "auto-adaptive"].map(
        (slug) => autoModelOptionDescriptors(slug)[0]?.description,
      ),
    ).toEqual([
      "Up to 16 free workers at once. The lead still plans and reviews.",
      "Up to 16 free workers at once. The lead still plans and reviews.",
      "Up to 16 free workers at once. The lead still plans and reviews.",
      "Many free workers at once. The lead still plans and reviews.",
    ]);
  });

  it("gives a Super thread strong workers only on accounts with quota to spare", () => {
    expect(isAutoOrchestratorOnlyTarget("codex", "gpt-6.2-astra", true)).toBe(false);
    expect(isAutoOrchestratorOnlyTarget("codex", "gpt-6.2-sol", true)).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-opus-5-6", true)).toBe(false);
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-sonnet-5-6", true)).toBe(false);
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-fable-5-2", true)).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("antigravity", "claude-opus-4-6-thinking", true)).toBe(
      true,
    );
    expect(isAutoOrchestratorOnlyTarget("antigravity", "claude-sonnet-4-6", true)).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("codex", "gpt-6-astra", true)).toBe(true);
    // Launches that named Opus or a free model ran on Sonnet 5.5 (2026-12-23): no 5.5 is a worker.
    for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
      expect(isAutoOrchestratorOnlyTarget("claudeAgent", model, true)).toBe(true);
    }

    const login = (id: string, fiveHourUsed: number, weeklyUsed: number, name = id) => ({
      ...withWeekly(claude(id, fiveHourUsed), weeklyUsed, inHours(84)),
      displayName: name,
    });
    const pick = (logins: ReadonlyArray<ServerProvider>, model: string) =>
      pickSuperWorker({
        providers: logins,
        driver: "claudeAgent",
        model,
        now,
        blocked: () => false,
      })?.instanceId;
    const sonnet = "claude-sonnet-5-6";
    // The login with a Fable allowance carries the orchestrator, so another one goes first.
    const w = withWindow(login("w", 5, 5), {
      id: "seven_day_fable",
      kind: "weekly",
      label: "Weekly · Fable",
      usedPercent: 3,
      resetsAt: inHours(84),
    });
    expect(pick([w, login("a", 40, 30)], sonnet)).toBe("a");
    expect(pick([w, login("a", 80, 30)], sonnet)).toBe("w");
    // An "Auto…" instance carries the orchestrator prompt and never runs a worker.
    expect(pick([login("auto", 5, 5, "Auto W")], sonnet)).toBeUndefined();
    // Half the week is left: 30% used is ahead of pace, 60% is behind and has no Opus to spare.
    expect(pick([login("a", 10, 30)], "claude-opus-5-6")).toBe("a");
    expect(pick([login("a", 10, 60)], "claude-opus-5-6")).toBeUndefined();
    expect(pick([login("a", 10, 60)], sonnet)).toBe("a");
    // Only a login that lists the model can run it.
    const without = (provider: ServerProvider): ServerProvider => ({
      ...provider,
      models: provider.models.filter((model) => model.slug !== "claude-opus-5-6"),
    });
    expect(pick([without(login("a", 5, 20)), login("b", 10, 30)], "claude-opus-5-6")).toBe("b");
  });

  it("turns the swarm on when the message says auto swarm, at the level's own effort", () => {
    expect(effort(route("high", "fix the tests"))).toBe("max");
    for (const text of [
      "auto swarm: fix the tests",
      "Auto high swarm",
      "auto-swarm-high please",
      // A message pasted with Windows line endings.
      "refactor it\r\nand make it auto swarm\r\nthanks",
    ]) {
      const swarm = route("high", text);
      // The lead keeps its effort: its review is the quality gate for many weak workers.
      expect([text, effort(swarm), isSwarmAutoSelection(swarm)]).toEqual([text, "max", true]);
    }
    expect(effort(route("medium", "auto swarm"))).toBe(effort(route("medium", "fix it")));
    expect(isSwarmAutoSelection(route("low", "auto swarm"))).toBe(true);
  });

  it("is not switched on by words that only contain it", () => {
    for (const text of [
      "use a swarm",
      "auto swarming",
      "semi-auto swarm",
      // A mention inside a sentence is not a command.
      "why did auto swarm switch on by itself?",
      "the auto high swarm keyword needs a test",
      "autoswarm",
      // The switch's old name is no longer a command.
      "auto fast",
    ]) {
      expect([text, isSwarmAutoSelection(route("high", text))]).toEqual([text, false]);
    }
  });

  it("stays on for the thread until auto normal, and a selection can set it either way", () => {
    const swarm = route("high", "auto swarm");
    expect(isSwarmAutoSelection(route("high", "continue", swarm))).toBe(true);
    expect(isSwarmAutoSelection(route("high", undefined, swarm))).toBe(true);
    // The picker reads the switch back from the routed thread.
    expect(autoLevelSelection(swarm)).toMatchObject({
      model: "auto-high",
      options: [{ id: "autoSwarm", value: true }],
    });
    expect(isSwarmAutoSelection(route("high", "auto normal", swarm))).toBe(false);
    const picked = (value: boolean, current?: ModelSelection) =>
      resolveAutoModelSelection({
        selection: {
          instanceId: ProviderInstanceId.make("claudeAuto"),
          model: "auto-high",
          options: [{ id: "autoSwarm", value }],
        },
        providers,
        now,
        ...(current === undefined ? {} : { current }),
      })!.selection;
    expect(isSwarmAutoSelection(picked(true))).toBe(true);
    expect(isSwarmAutoSelection(picked(false, swarm))).toBe(false);
  });

  it("names the level next to the switch on Adaptive", () => {
    const adaptive = resolveAutoModelSelection({
      selection: { instanceId: ProviderInstanceId.make("claudeAuto"), model: "auto-adaptive" },
      providers,
      now,
      task: { text: "auto swarm high: rename the helper" },
    });
    expect([adaptive?.level, isSwarmAutoSelection(adaptive?.selection)]).toEqual(["high", true]);
  });

  it("tells a swarm's orchestrator to hand everything to many free workers", () => {
    const workers = (level: "low" | "medium" | "high", swarm: boolean) =>
      /at most (\d+) at once/.exec(
        autoOrchestratorNote(level, { swarm, strong: false, freeWorkers: true }),
      )?.[1];
    expect([workers("low", false), workers("medium", false), workers("high", false)]).toEqual([
      "2",
      "5",
      "6",
    ]);
    expect([workers("low", true), workers("medium", true), workers("high", true)]).toEqual([
      "16",
      "16",
      "16",
    ]);
    const note = autoOrchestratorNote("medium", {
      swarm: true,
      strong: false,
      freeWorkers: true,
    });
    expect(note).toContain("Auto workers: swarm. Split the work into small independent briefs");
    expect(note).toContain("up to 16 at once, and keep every slot full");
    expect(note).toContain("Give every worker a goal, scope and check");
    expect(note).toContain("read every worker diff before you accept it");
    expect(note).not.toContain("over about 15 lines");
    expect(
      autoOrchestratorNote("medium", { swarm: false, strong: false, freeWorkers: true }),
    ).toContain("Free workers first:");
  });

  it("puts free workers first in the state note only where they are on, and drops a swarm where they are off", () => {
    const routed = (...on: ReadonlyArray<string>): ModelSelection => ({
      instanceId: ProviderInstanceId.make("claudeAuto"),
      model: "claude-fable-5-2",
      options: [{ id: "auto", value: "high" }, ...on.map((id) => ({ id, value: true }))],
    });
    expect(autoStateNote(routed(), true)).toContain(
      "Auto workers: normal. Swarm and Super are off.",
    );
    expect(autoStateNote(routed(), true)).toContain("Free workers first:");
    expect(autoStateNote(routed(), true)).toContain("Run up to 6 workers at once");
    // A chat on a hand-picked model spends free workers first at Auto Medium's cap, with the same brief.
    expect(MANUAL_FREE_WORKERS_NOTE).toContain("Run up to 5 workers at once");
    expect(MANUAL_FREE_WORKERS_NOTE).toContain("Give every worker a goal, scope and check");
    expect(autoStateNote(routed("autoSwarm"), true)).toContain(
      "Give every worker a goal, scope and check",
    );
    expect(autoStateNote(routed(), false)).toContain(
      "Free workers are switched off in this project",
    );
    expect(autoStateNote(routed(), false)).not.toContain("Free workers first:");
    expect(autoStateNote(routed("autoSwarm"), true)).toContain("Auto workers: swarm.");
    expect(autoStateNote(routed("autoSwarm"), true)).not.toContain("Free workers first:");
    expect(autoStateNote(routed("autoSwarm"), false)).not.toContain("Auto workers: swarm.");
    expect(autoStateNote(routed("autoSwarm"), false)).toContain(
      "so the Swarm switch does nothing here",
    );
    expect(autoStateNote(routed(), false)).not.toContain("Swarm switch does nothing");
    expect(autoStateNote(routed("autoSwarm"), false)).toContain(
      "Free workers are switched off in this project",
    );
    expect(autoStateNote(routed("autoSuper"), true)).toContain("Auto workers: super.");
    expect(autoStateNote(routed("autoSuper"), true)).toContain("Free workers first:");
  });

  it("puts free workers first in the orchestrator note only where they are on, and caps it by a swarm only where they are on", () => {
    const note = (swarm: boolean, freeWorkers: boolean) =>
      autoOrchestratorNote("medium", { swarm, strong: false, freeWorkers });
    expect(note(false, true)).toContain("Free workers first:");
    expect(note(false, true)).toContain("Run up to 5 workers at once");
    expect(note(false, true)).toContain("at most 5 at once");
    expect(note(false, true)).toContain("Give every worker a goal, scope and check");
    expect(note(false, false)).toContain("Free workers are switched off in this project");
    expect(note(false, false)).not.toContain("target.driverKind to opencode");
    expect(note(true, false)).not.toContain("Auto workers: swarm.");
    expect(note(true, false)).toContain("so the Swarm switch does nothing here");
    expect(note(false, false)).not.toContain("Swarm switch does nothing");
    expect(note(true, false)).toContain("at most 5 at once");
    expect(note(true, true)).toContain("Auto workers: swarm.");
    expect(note(true, true)).toContain("at most 16 at once");
    expect(note(true, true)).toContain("Give every worker a goal, scope and check");
  });

  it("tells every Auto orchestrator, on every turn, how to reply to the user", () => {
    // A 585-word report buried its two asks (2026-12-05): asks go to a card, the text stays short.
    expect(AUTO_REPLY_NOTE).toContain("question tool");
    expect(AUTO_REPLY_NOTE).toContain("at most 5 short lines");
    for (const level of ["low", "medium", "high"] as const) {
      expect(autoStateNote(route(level, "fix it"), true)).toContain(AUTO_REPLY_NOTE);
      for (const swarm of [false, true]) {
        expect(
          autoOrchestratorNote(level, {
            swarm,
            strong: level === "high",
            freeWorkers: true,
          }),
        ).toContain(AUTO_REPLY_NOTE);
      }
    }
  });

  it("gives a pick of an Auto row the switches its thread runs with", () => {
    const thread = (level: string, ...on: ReadonlyArray<string>): ModelSelection => ({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.2-sol",
      options: [{ id: "auto", value: level }, ...on.map((id) => ({ id, value: true }))],
    });
    const off = [
      { id: "autoSwarm", value: false },
      { id: "autoSuper", value: false },
    ];
    // The High row remembered both switches off and ended a Medium thread's swarm (2026-12-04).
    expect(autoPickOptions("auto-high", thread("medium", "autoSwarm"), off)).toEqual([
      { id: "autoSuper", value: false },
      { id: "autoSwarm", value: true },
    ]);
    // Super exists only at High, so a thread below it says nothing about it: the row's memory stays.
    expect(
      autoPickOptions("auto-high", thread("medium"), [{ id: "autoSuper", value: true }]),
    ).toEqual([
      { id: "autoSuper", value: true },
      { id: "autoSwarm", value: false },
    ]);
    expect(autoPickOptions("auto-high", thread("high", "autoSwarm", "autoSuper"), off)).toEqual([
      { id: "autoSwarm", value: true },
      { id: "autoSuper", value: true },
    ]);
    expect(autoPickOptions("auto-medium", thread("high", "autoSwarm", "autoSuper"), off)).toEqual([
      { id: "autoSwarm", value: true },
    ]);
    // Any other pick, and a thread not on Auto, keep what the row remembered.
    expect(autoPickOptions("claude-opus-5-6", thread("high", "autoSwarm"), off)).toBe(off);
    const plain = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" };
    expect(autoPickOptions("auto-high", plain, off)).toBe(off);
    expect(autoPickOptions("auto-high", plain, undefined)).toBeUndefined();
  });

  it("keeps Codex and every Claude model for orchestration", () => {
    expect(isAutoOrchestratorOnlyTarget("codex", "gpt-6-luna")).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-opus-5-6")).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("antigravity", "claude-opus-4-6-thinking")).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("antigravity", "claude-sonnet-4-6")).toBe(true);
    expect(isAutoOrchestratorOnlyTarget(undefined, "claude-fable-5-2")).toBe(true);
    // Claude workers ran on Claude W without Super (2026-12-04): Super is the only way in.
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-sonnet-5-6")).toBe(true);
    expect(isAutoOrchestratorOnlyTarget("claudeAgent", "claude-haiku-5-5")).toBe(true);
    expect(
      autoOrchestratorNote("high", { swarm: false, strong: false, freeWorkers: true }),
    ).not.toMatch(/sonnet|haiku/i);
    expect(
      autoOrchestratorNote("high", { swarm: false, strong: true, freeWorkers: true }),
    ).toContain("claude-sonnet-5-6");
    expect(isAutoOrchestratorOnlyTarget("antigravity", "gemini-4-hydrogen")).toBe(false);
    expect(isAutoOrchestratorOnlyTarget("opencode", "opencode/hy4-flash-free")).toBe(false);
  });
});

describe("maxEffortOptions", () => {
  const opencode = (model: Record<string, unknown>): ServerProvider =>
    ({
      ...claude("opencode", 0, false),
      driver: ProviderDriverKind.make("opencode"),
      models: [model],
    }) as unknown as ServerProvider;

  const variantModel = (options: ReadonlyArray<string>) => ({
    slug: "opencode/test",
    name: "test",
    isCustom: false,
    capabilities: {
      optionDescriptors: [
        {
          id: "variant",
          label: "Variant",
          type: "select" as const,
          options: options.map((id) => ({ id, label: id })),
        },
      ],
    },
  });

  const plainModel = { slug: "opencode/plain", name: "plain", isCustom: false, capabilities: {} };

  it("returns the highest ladder effort the model's variant options offer", () => {
    // The option order does not matter: the last ladder step the model offers wins.
    expect(
      maxEffortOptions(opencode(variantModel(["max", "low", "high"])), "opencode/test"),
    ).toEqual([{ id: "variant", value: "max" }]);
    expect(maxEffortOptions(opencode(variantModel(["low", "medium"])), "opencode/test")).toEqual([
      { id: "variant", value: "medium" },
    ]);
  });

  it("returns undefined without a provider, model, effort descriptor or ladder value", () => {
    expect(maxEffortOptions(undefined, "opencode/test")).toBeUndefined();
    expect(maxEffortOptions(opencode(variantModel(["fast"])), "opencode/test")).toBeUndefined();
    expect(maxEffortOptions(opencode(variantModel(["fast"])), "opencode/missing")).toBeUndefined();
    expect(maxEffortOptions(opencode(plainModel), "opencode/plain")).toBeUndefined();
  });
});

describe("downshiftAutoWakeupSelection", () => {
  const selection = (
    instanceId: string,
    model: string,
    autoLevel: "low" | "medium" | "high",
    effortId: string,
    effortValue: string,
  ): ModelSelection => ({
    instanceId: ProviderInstanceId.make(instanceId),
    model,
    options: [
      { id: effortId, value: effortValue },
      { id: "auto", value: autoLevel },
    ],
  });

  it("downshifts Auto high final wakeups to medium and intermediate wakeups to low", () => {
    const high = selection("claudeAuto", "claude-opus-5-6", "high", "effort", "max");
    expect(
      downshiftAutoWakeupSelection({
        selection: high,
        driver: "claudeAgent",
        hasActiveSiblings: false,
      }).options,
    ).toEqual([
      { id: "effort", value: "medium" },
      { id: "auto", value: "high" },
    ]);
    expect(
      downshiftAutoWakeupSelection({
        selection: high,
        driver: "claudeAgent",
        hasActiveSiblings: true,
      }).options,
    ).toEqual([
      { id: "effort", value: "low" },
      { id: "auto", value: "high" },
    ]);
  });

  it("downshifts Auto medium wakeups to low across Claude, Codex, and Antigravity", () => {
    expect(
      downshiftAutoWakeupSelection({
        selection: selection("codex", "gpt-6.2-sol", "medium", "reasoningEffort", "medium"),
        driver: "codex",
        hasActiveSiblings: false,
      }).options,
    ).toEqual([
      { id: "reasoningEffort", value: "low" },
      { id: "auto", value: "medium" },
    ]);
    expect(
      downshiftAutoWakeupSelection({
        selection: selection("antigravity", "gemini-4-neon", "medium", "thought_level", "high"),
        driver: "antigravity",
        hasActiveSiblings: false,
      }).options,
    ).toEqual([
      { id: "thought_level", value: "low" },
      { id: "auto", value: "medium" },
    ]);
  });

  it("leaves non-Auto, Auto low, and non-live-effort drivers unchanged", () => {
    const manual: ModelSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-6",
      options: [{ id: "effort", value: "high" }],
    };
    expect(
      downshiftAutoWakeupSelection({
        selection: manual,
        driver: "claudeAgent",
        hasActiveSiblings: false,
      }),
    ).toBe(manual);

    const low = selection("claudeAuto", "claude-sonnet-5-6", "low", "effort", "low");
    expect(
      downshiftAutoWakeupSelection({
        selection: low,
        driver: "claudeAgent",
        hasActiveSiblings: false,
      }),
    ).toBe(low);

    const opencodeHigh = selection("opencode", "opencode/beam-free", "high", "variant", "high");
    expect(
      downshiftAutoWakeupSelection({
        selection: opencodeHigh,
        driver: "opencode",
        hasActiveSiblings: false,
      }),
    ).toBe(opencodeHigh);
  });

  it("clamps to the lowest offered effort when a model does not advertise low", () => {
    const provider = {
      ...claude("antigravity", 0, false),
      driver: ProviderDriverKind.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini Neon",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                label: "Thought level",
                type: "select" as const,
                options: [
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    } as unknown as ServerProvider;

    expect(
      downshiftAutoWakeupSelection({
        selection: selection("antigravity", "gemini-4-neon", "medium", "thought_level", "high"),
        driver: "antigravity",
        provider,
        hasActiveSiblings: false,
      }).options,
    ).toEqual([
      { id: "thought_level", value: "medium" },
      { id: "auto", value: "medium" },
    ]);
  });
});

describe("pickCrossFamilyReviewer", () => {
  const plainClaude = (id: string, usedPercent: number) =>
    ({
      ...claude(id, usedPercent, false),
      displayName: `Claude ${id}`,
    }) as unknown as ServerProvider;

  const plainCodex = (id: string, usedPercent: number) =>
    ({
      ...claude(id, usedPercent, false),
      driver: ProviderDriverKind.make("codex"),
      displayName: `Codex ${id}`,
      models: [
        {
          slug: "gpt-6-luna",
          name: "GPT-6 Luna",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Effort",
                type: "select" as const,
                options: [
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    }) as unknown as ServerProvider;

  it("picks a different driver family at medium effort when spare quota is available", () => {
    const pick = pickCrossFamilyReviewer({
      providers: [plainClaude("claudeA", 10), plainCodex("codexA", 20)],
      parentDriver: "claudeAgent",
      now,
      blocked: () => false,
    });
    expect(pick).toEqual({
      instanceId: "codexA",
      model: "gpt-6-luna",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });

    const reverse = pickCrossFamilyReviewer({
      providers: [plainClaude("claudeA", 10), plainCodex("codexA", 20)],
      parentDriver: "codex",
      now,
      blocked: () => false,
    });
    expect(reverse?.instanceId).toBe("claudeA");
    expect(reverse?.model).toBe("claude-sonnet-5-6");
  });

  it("returns null when cross-family accounts lack spare quota or are blocked", () => {
    expect(
      pickCrossFamilyReviewer({
        providers: [plainClaude("claudeA", 10), plainCodex("codexA", 85)],
        parentDriver: "claudeAgent",
        now,
        blocked: () => false,
      }),
    ).toBeNull();

    expect(
      pickCrossFamilyReviewer({
        providers: [plainClaude("claudeA", 10), plainCodex("codexA", 20)],
        parentDriver: "claudeAgent",
        now,
        blocked: (id) => id === "codexA",
      }),
    ).toBeNull();
  });

  it("never classifies Opus or Fable as cross-family review models", () => {
    expect(isCrossFamilyReviewModel("claudeAgent", "claude-opus-5-6")).toBe(false);
    expect(isCrossFamilyReviewModel("claudeAgent", "claude-fable-5-2")).toBe(false);
    expect(isCrossFamilyReviewModel("claudeAgent", "claude-sonnet-5-6")).toBe(true);
    expect(isCrossFamilyReviewModel("codex", "gpt-6-luna")).toBe(true);
  });
});
