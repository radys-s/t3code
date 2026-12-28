// oxlint-disable effecttsgo/node-builtin-import -- Exercises the routing state file through a real temp directory.
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  autoTurnsToday,
  clearAutoCooldowns,
  configureAutoRoutingState,
  isAutoCoolingDown,
  liftResetCooldowns,
  markAutoCooldown,
  recordAutoTurn,
  recordAutoWorkerTurn,
  withAutoBudgetWindows,
} from "./AutoCooldown.ts";
import {
  admitFailover,
  autoFailoverPlan,
  autoReplacementBench,
  autoRunUpdateAction,
  autoWorkerBench,
  MAX_FAILOVERS_PER_HOUR,
} from "./AutoFailoverService.ts";

const now = Date.parse("2026-11-14T20:00:00.000Z");
const runId = RunId.make("run:thread:t1:ordinal:3");

function shell(overrides: Partial<Record<string, unknown>> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("t1"),
    providerInstanceId: ProviderInstanceId.make("claudeAuto"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAuto"),
      model: "claude-opus-5-5",
      options: [
        { id: "effort", value: "medium" },
        { id: "auto", value: "medium" },
      ],
    },
    latestRunId: runId,
    lineage: {
      rootThreadId: ThreadId.make("t1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    creationSource: "user",
    status: "failed",
    lastErrorClass: "usage_limit",
    lastErrorCode: "api_error_429",
    usageLimitResetAt: null,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

const plan = (s: OrchestrationV2ThreadShell) =>
  autoFailoverPlan({ shell: s, runId, failedInstanceId: "claudeAuto", nowMs: now });

describe("autoFailoverPlan", () => {
  it("sends a limited Auto thread back through Auto at its level", () => {
    const result = plan(shell());
    expect(result?.command).toMatchObject({
      type: "message.dispatch",
      threadId: "t1",
      modelSelection: { instanceId: "claudeAuto", model: "auto-medium" },
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
    expect(result?.command.commandId).toBe(`server:auto-failover:t1:${runId}`);
    // No reported reset: a 30 minute bench.
    expect(result?.cooldownUntilMs).toBe(now + 30 * 60_000);
  });

  it("benches the instance until the reported reset", () => {
    const resetAt = "2026-11-14T23:00:00.000Z";
    expect(plan(shell({ usageLimitResetAt: resetAt }))?.cooldownUntilMs).toBe(Date.parse(resetAt));
  });

  it.each(["UNAVAILABLE", "provider.rate-limit"])(
    "fails over on a no-capacity error (%s) for a short bench",
    (lastErrorCode) => {
      const result = plan(shell({ lastErrorClass: "provider_error", lastErrorCode }));
      expect(result?.cooldownUntilMs).toBe(now + 5 * 60_000);
    },
  );

  it("benches a lapsed Claude plan like a limit without a reset", () => {
    // A cancelled plan's token still says "pro", so Auto kept picking it and every turn failed.
    const lapsed = shell({
      lastErrorClass: "provider_error",
      lastErrorCode: "api_error_403",
      lastError:
        "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead",
    });
    expect(plan(lapsed)?.cooldownUntilMs).toBe(now + 30 * 60_000);
    // A lapsed plan covers the whole account, not one model's quota.
    expect(plan(lapsed)?.modelLimit).toBe(false);
  });

  it("moves a thread off a Codex login whose ChatGPT plan lost the model", () => {
    const lapsed = shell({
      lastErrorClass: "provider_error",
      lastErrorCode: "modelNotFound",
      lastError:
        "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.",
    });
    expect(plan(lapsed)?.cooldownUntilMs).toBe(now + 30 * 60_000);
    expect(plan(lapsed)?.modelLimit).toBe(false);
  });

  it("marks only a usage limit as a per-model limit", () => {
    expect(plan(shell())?.modelLimit).toBe(true);
    expect(
      plan(shell({ lastErrorClass: "provider_error", lastErrorCode: "UNAVAILABLE" }))?.modelLimit,
    ).toBe(false);
  });

  it("keeps Adaptive enabled and preserves its failed turn's effort", () => {
    const thread = shell();
    const modelSelection = {
      ...thread.modelSelection,
      options: [
        { id: "auto", value: "high" },
        { id: "autoAdaptive", value: true },
      ],
    };
    expect(plan({ ...thread, modelSelection })?.command.modelSelection).toEqual(modelSelection);
  });

  it("moves a hand-picked thread to Auto at the level its model implies", () => {
    const picked = (model: string) =>
      shell({ modelSelection: { instanceId: ProviderInstanceId.make("grok"), model } });
    expect(plan(picked("grok-4.7"))?.command.modelSelection).toEqual({
      instanceId: "grok",
      model: "auto-medium",
    });
    expect(plan(picked("gpt-6.1-sol"))?.command.modelSelection?.model).toBe("auto-medium");
    expect(plan(picked("gpt-6.2-sol"))?.command.modelSelection?.model).toBe("auto-medium");
    expect(plan(picked("gpt-6.2-astra"))?.command.modelSelection?.model).toBe("auto-high");
    expect(plan(picked("gpt-6.1-terra"))?.command.modelSelection?.model).toBe("auto-low");
    expect(plan(picked("claude-haiku-5-5"))?.command.modelSelection?.model).toBe("auto-low");
    // A delegated thread keeps the model its parent chose.
    const delegated = {
      rootThreadId: ThreadId.make("t0"),
      parentThreadId: ThreadId.make("t0"),
      relationshipToParent: "subagent",
    };
    expect(plan(shell({ ...picked("grok-4.7"), lineage: delegated }))).toBeNull();
  });

  it("leaves other failures, stale runs and workflow steps alone", () => {
    expect(
      plan(shell({ lastErrorClass: "provider_error", lastErrorCode: "api_error_404" })),
    ).toBeNull();
    expect(
      plan(
        shell({
          lastErrorClass: "provider_error",
          lastErrorCode: "api_error_403",
          lastError: "Request not allowed",
        }),
      ),
    ).toBeNull();
    expect(plan(shell({ latestRunId: RunId.make("run:newer") }))).toBeNull();
    expect(plan(shell({ status: "idle" }))).toBeNull();
    expect(plan(shell({ settledOverride: "settled" }))).toBeNull();
    // The workflow retries a step whose turn died.
    const step = {
      rootThreadId: ThreadId.make("t1"),
      parentThreadId: null,
      relationshipToParent: null,
      workflowStep: true,
    };
    expect(plan(shell({ lineage: step }))).toBeNull();
  });
});

describe("admitFailover", () => {
  it("leaves a provider's own subagent alone, which cannot receive messages", () => {
    const lineage = {
      rootThreadId: ThreadId.make("t0"),
      parentThreadId: ThreadId.make("t0"),
      relationshipToParent: "subagent",
    };
    expect(plan(shell({ lineage, creationSource: "provider" }))).toBeNull();
    // A delegate_task child takes messages like any thread.
    expect(plan(shell({ lineage, creationSource: "agent" }))).not.toBeNull();
  });

  it("caps failovers per thread per hour", () => {
    const history: Array<number> = [];
    for (let i = 0; i < MAX_FAILOVERS_PER_HOUR; i++)
      expect(admitFailover(history, now + i)).toBe(true);
    expect(admitFailover(history, now + 10)).toBe(false);
    expect(admitFailover(history, now + 61 * 60_000)).toBe(true);
  });
});

describe("AutoCooldown", () => {
  it("benches an instance until the time passes", () => {
    clearAutoCooldowns();
    markAutoCooldown("claudeAuto", now + 1000);
    markAutoCooldown("claudeAuto", now + 500);
    expect(isAutoCoolingDown("claudeAuto", "*", now + 999)).toBe(true);
    expect(isAutoCoolingDown("claudeAuto", "*", now + 1000)).toBe(false);
    expect(isAutoCoolingDown("claudeAutoB", "*", now)).toBe(false);
  });

  it("benches only the Antigravity quota pool that ran out", () => {
    clearAutoCooldowns();
    markAutoCooldown("antigravity_2", now + 60_000, "gemini-pro");
    expect(isAutoCoolingDown("antigravity_2", "gemini-pro", now)).toBe(true);
    expect(isAutoCoolingDown("antigravity_2", "claude-4-6", now)).toBe(false);
    expect(isAutoCoolingDown("antigravity_2", "gemini-flash", now)).toBe(false);
    expect(isAutoCoolingDown("antigravity", "gemini-pro", now)).toBe(false);
    // The whole-instance pool benches every pool of that instance.
    markAutoCooldown("antigravity", now + 60_000);
    expect(isAutoCoolingDown("antigravity", "gemini-flash", now)).toBe(true);
  });

  describe("an account reset before the announced time", () => {
    const resetsAt = now + 3 * 60 * 60_000;
    const report = (usedPercent: number, resets: number | undefined, id = "five_hour") =>
      [
        {
          instanceId: "claudeAutoB",
          driver: "claudeAgent",
          models: [],
          usageLimits: {
            windows: [
              {
                id,
                usedPercent,
                ...(resets === undefined
                  ? {}
                  : { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(resets)) }),
              },
            ],
          },
        },
      ] as unknown as Parameters<typeof liftResetCooldowns>[0];
    const benched = () => isAutoCoolingDown("claudeAutoB", "*", now);
    const bench = () => {
      clearAutoCooldowns();
      markAutoCooldown("claudeAutoB", resetsAt);
    };

    it("ends the bench once the full window reads empty", () => {
      bench();
      liftResetCooldowns(report(100, resetsAt));
      expect(benched()).toBe(true);
      liftResetCooldowns(report(0, resetsAt));
      expect(benched()).toBe(false);
    });

    it("ends the bench when the window moved on, even if no report showed it full", () => {
      bench();
      liftResetCooldowns(report(80, resetsAt));
      liftResetCooldowns(report(0, undefined));
      expect(benched()).toBe(false);
    });

    it("keeps the bench on a report that lags, or lacks the limited window", () => {
      bench();
      liftResetCooldowns(report(40, resetsAt));
      liftResetCooldowns(report(40, resetsAt));
      expect(benched()).toBe(true);
      bench();
      liftResetCooldowns(report(0, now + 5 * 24 * 60 * 60_000, "seven_day"));
      liftResetCooldowns(report(0, undefined, "seven_day"));
      expect(benched()).toBe(true);
    });

    it("still recognises the reset after a server restart", () => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-routing-"));
      const file = NodePath.join(dir, "auto-routing.json");
      try {
        clearAutoCooldowns();
        configureAutoRoutingState(file, now);
        markAutoCooldown("claudeAutoB", resetsAt);
        liftResetCooldowns(report(100, resetsAt));
        clearAutoCooldowns();
        configureAutoRoutingState(file, now);
        expect(benched()).toBe(true);
        liftResetCooldowns(report(0, resetsAt));
        expect(benched()).toBe(false);
      } finally {
        clearAutoCooldowns();
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it("counts today's turns per instance and pool", () => {
    clearAutoCooldowns();
    const yesterday = now - 24 * 60 * 60_000;
    recordAutoTurn("antigravity", "gemini-pro", yesterday);
    recordAutoTurn("antigravity", "gemini-pro", now);
    recordAutoTurn("antigravity", "gemini-pro", now);
    recordAutoTurn("antigravity", "claude-4-6", now);
    expect(autoTurnsToday("antigravity", "gemini-pro", now)).toBe(2);
    expect(autoTurnsToday("antigravity", "claude-4-6", now)).toBe(1);
    expect(autoTurnsToday("antigravity_2", "gemini-pro", now)).toBe(0);
  });

  it("counts an OpenRouter worker turn under the shared pool and under its model", () => {
    clearAutoCooldowns();
    const qwen = "openrouter/qwen/qwen3-coder:free";
    recordAutoWorkerTurn("opencode", "opencode", qwen, now);
    recordAutoWorkerTurn("opencode", "opencode", "openrouter/z-ai/glm-4.5-air:free", now);
    expect(autoTurnsToday("opencode", "openrouter", now)).toBe(2);
    expect(autoTurnsToday("opencode", qwen, now)).toBe(1);
    // Other workers count once, under their pool only.
    recordAutoWorkerTurn("antigravity", "antigravity", "gemini-4-hydrogen", now);
    expect(autoTurnsToday("antigravity", "gemini", now)).toBe(1);
    expect(autoTurnsToday("antigravity", "gemini-4-hydrogen", now)).toBe(0);
  });

  it("keeps cooldowns and turns across a server restart", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "auto-routing-"));
    const file = NodePath.join(dir, "auto-routing.json");
    try {
      clearAutoCooldowns();
      configureAutoRoutingState(file, now);
      markAutoCooldown("antigravity_2", now + 60_000, "gemini-pro");
      recordAutoTurn("antigravity", "gemini-pro", now);
      // A restart forgets memory; the file brings both back.
      clearAutoCooldowns();
      configureAutoRoutingState(file, now + 1000);
      expect(isAutoCoolingDown("antigravity_2", "gemini-pro", now + 1000)).toBe(true);
      expect(autoTurnsToday("antigravity", "gemini-pro", now + 1000)).toBe(1);
      // Loading the same file again does not count its turns twice.
      configureAutoRoutingState(file, now + 2000);
      expect(autoTurnsToday("antigravity", "gemini-pro", now + 2000)).toBe(1);
    } finally {
      clearAutoCooldowns();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows Antigravity quota state as Limits windows, and leaves other providers alone", () => {
    clearAutoCooldowns();
    const agy = (id: string) =>
      ({
        instanceId: id,
        driver: "antigravity",
        models: [{ slug: "gemini-4-hydrogen" }, { slug: "claude-opus-4-6-thinking" }],
        usageLimits: undefined,
      }) as unknown as Parameters<typeof withAutoBudgetWindows>[0][number];
    const claudeA = {
      instanceId: "claudeAuto",
      driver: "claudeAgent",
      models: [{ slug: "claude-opus-5-5" }],
    } as unknown as Parameters<typeof withAutoBudgetWindows>[0][number];
    markAutoCooldown("agyB", now + 3_600_000, "gemini");
    recordAutoTurn("agyA", "gemini", now);
    recordAutoTurn("agyA", "gemini", now);

    const [a, b, c] = withAutoBudgetWindows([agy("agyA"), agy("agyB"), claudeA], now);
    const byId = (p: typeof a) =>
      Object.fromEntries((p!.usageLimits?.windows ?? []).map((w) => [w.id, w]));
    expect(byId(a)["auto-budget-gemini"]).toMatchObject({
      usedPercent: 20,
      label: "Gemini · Auto budget today (2/10 turns)",
      modelIds: ["gemini-4-hydrogen"],
    });
    expect(byId(b)["auto-quota-gemini"]).toMatchObject({
      usedPercent: 100,
      label: "Gemini · out of quota",
      resetsAt: DateTime.formatIso(DateTime.makeUnsafe(now + 3_600_000)),
    });
    expect(byId(b)["auto-budget-third-party"]?.usedPercent).toBe(0);
    expect(c).toBe(claudeA);
    // Applying it twice replaces the Auto windows instead of stacking them.
    const again = withAutoBudgetWindows(withAutoBudgetWindows([agy("agyA")], now), now);
    expect(again[0]!.usageLimits?.windows).toHaveLength(2);
  });

  it("drops the turn budget of a pool whose weekly usage Antigravity reports", () => {
    clearAutoCooldowns();
    const reporting = {
      instanceId: "agy",
      driver: "antigravity",
      models: [{ slug: "gemini-4-neon" }],
      usageLimits: {
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
        windows: [{ id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 5 }],
      },
    } as unknown as Parameters<typeof withAutoBudgetWindows>[0][number];
    const ids = () =>
      withAutoBudgetWindows([reporting], now)[0]!.usageLimits?.windows.map((w) => w.id);
    recordAutoTurn("agy", "gemini", now);
    expect(ids()).toEqual(["gemini-weekly"]);
    // A bench is not usage: it still shows until it ends.
    markAutoCooldown("agy", now + 3_600_000, "gemini");
    expect(ids()).toEqual(["gemini-weekly", "auto-quota-gemini"]);
  });
});

describe("autoWorkerBench", () => {
  const delegated = {
    rootThreadId: ThreadId.make("parent"),
    parentThreadId: ThreadId.make("parent"),
    relationshipToParent: "subagent",
  };
  const worker = (overrides: Partial<Record<string, unknown>> = {}) =>
    shell({ lineage: delegated, creationSource: "agent", ...overrides });
  const provider = (driver: string, spentWindowIds: ReadonlyArray<string> = []) =>
    ({
      instanceId: "worker",
      driver,
      models: [],
      usageLimits: {
        windows: spentWindowIds.map((id) => ({
          id,
          kind: id === "five_hour" ? "session" : "weekly",
          usedPercent: 100,
          resetsAt: "2026-11-15T01:00:00.000Z",
        })),
      },
    }) as unknown as ServerProvider;
  const bench = (
    s: OrchestrationV2ThreadShell,
    p: ServerProvider | undefined,
    model = "claude-sonnet-5-5",
  ) => autoWorkerBench({ shell: s, runId, provider: p, model, nowMs: now });

  it("benches a delegated worker that hit a limit until its reset", () => {
    const resetAt = "2026-11-14T22:00:00.000Z";
    expect(
      bench(worker({ usageLimitResetAt: resetAt }), provider("opencode"), "big-pickle")?.untilMs,
    ).toBe(Date.parse(resetAt));
    const gemini = bench(worker(), provider("antigravity"), "gemini-4-hydrogen");
    expect(gemini?.untilMs).toBeGreaterThan(now);
    expect(gemini?.pool).toBe("gemini");
  });

  it("benches a Claude login only for a limit that covers it, and a model for no capacity", () => {
    expect(bench(worker(), provider("claudeAgent", ["five_hour"]))?.pool).toBe("*");
    expect(bench(worker(), provider("claudeAgent", ["seven_day_sonnet"]))?.pool).toBe(
      "claude-sonnet-5-5",
    );
    // A rate limit with no spent window, or a lapsed plan that takes the whole login with it.
    expect(bench(worker(), provider("claudeAgent"))?.pool).toBe("claude-sonnet-5-5");
    const lapsed = worker({
      lastErrorClass: "other",
      lastError: "You can't use your Claude subscription",
    });
    expect(bench(lapsed, provider("claudeAgent"))?.pool).toBe("*");
    // An overloaded Sonnet worker must not move the Opus or Fable orchestrators off the login.
    const overloaded = worker({ lastErrorClass: "other", lastErrorCode: "overloaded_error" });
    expect(bench(overloaded, provider("claudeAgent"))).toEqual({
      untilMs: now + 5 * 60_000,
      pool: "claude-sonnet-5-5",
    });
  });

  it("benches one OpenRouter free model for its upstream's limit and the pool for the account's", () => {
    const model = "openrouter/google/gemma-4-31b-it:free";
    const upstream = worker({ lastError: "Provider returned error" });
    expect(bench(upstream, provider("opencode"), model)?.pool).toBe(model);
    expect(bench(upstream, provider("opencode", ["five_hour"]), model)?.pool).toBe(model);
    const account = worker({ lastError: "Rate limit exceeded: free-models-per-day" });
    expect(bench(account, provider("opencode"), model)?.pool).toBe("openrouter");
  });

  it("benches only the OpenCode model refused in the worker's country", () => {
    const model = "opencode/tinsel-alpha-free";
    const refused = worker({
      lastErrorClass: "provider_error",
      lastErrorCode: "provider.auth",
      lastError: "This model is not available in your country",
    });
    expect(bench(refused, provider("opencode"), model)).toEqual({
      untilMs: now + 6 * 60 * 60_000,
      pool: model,
    });
  });

  it("benches a model its provider cannot serve", () => {
    const model = "openrouter/baidu/ernie-5.5-flash-preview:free";
    const refused = worker({
      lastErrorClass: "provider_error",
      lastErrorCode: "provider.invalid-request",
      lastError:
        "0 endpoints out of 1 requested are available matching your guardrail restrictions and data policy.",
    });
    expect(bench(refused, provider("opencode"), model)).toEqual({
      untilMs: now + 6 * 60 * 60_000,
      pool: model,
    });
    const gone = worker({
      lastErrorClass: "provider_error",
      lastErrorCode: "provider.no-route",
      lastError: "Model unavailable: opencode/beam-free",
    });
    expect(bench(gone, provider("opencode"), "opencode/beam-free")?.pool).toBe(
      "opencode/beam-free",
    );
    const busy = worker({
      lastErrorClass: "provider_error",
      lastErrorCode: "UNAVAILABLE",
      lastError: "The model is unavailable right now. Try again later.",
    });
    expect(bench(busy, provider("antigravity"), "gemini-4-hydrogen")).toEqual({
      untilMs: now + 5 * 60_000,
      pool: "gemini",
    });
  });

  it("leaves orchestrators, top-level threads and other failures alone", () => {
    expect(bench(worker(), provider("codex"), "gpt-6-astra")).toBeNull();
    expect(bench(worker(), undefined)).toBeNull();
    expect(bench(shell(), provider("opencode"))).toBeNull();
    expect(
      bench(worker({ lastErrorClass: "other", lastErrorCode: null }), provider("opencode")),
    ).toBeNull();
  });
});

describe("autoReplacementBench", () => {
  const opencode = {
    instanceId: ProviderInstanceId.make("opencode"),
    driver: "opencode",
    models: [],
  } as unknown as ServerProvider;
  const failure = {
    errorClass: "usage_limit" as const,
    errorCode: "api_error_429",
    error: "Rate limit exceeded",
    resetAt: null,
  };
  const replacement = {
    replacementModel: "openrouter/recursive/flint-v1.1:free",
    benchedPool: "opencode/hy4-flash-free",
    benchedUntilMs: 0,
  };

  it("does not bench a replacement that never started", () => {
    // A switch or prompt that failed never reports a replacement, so nothing is benched.
    expect(
      autoReplacementBench({ provider: opencode, replacement: undefined, failure, nowMs: now }),
    ).toBeNull();
    expect(
      autoReplacementBench({ provider: undefined, replacement, failure, nowMs: now }),
    ).toBeNull();
  });

  it("benches the replacement model, not the original, for the later failure", () => {
    expect(
      autoReplacementBench({ provider: opencode, replacement, failure, nowMs: now })?.pool,
    ).toBe(replacement.replacementModel);
    // The account-wide OpenRouter limit takes the shared pool.
    expect(
      autoReplacementBench({
        provider: opencode,
        replacement,
        failure: { ...failure, error: "Rate limit exceeded: free-models-per-day" },
        nowMs: now,
      })?.pool,
    ).toBe("openrouter");
  });
});

describe("autoRunUpdateAction", () => {
  it("releases fallback state when a run ends without a failure", () => {
    expect(autoRunUpdateAction("completed")).toBe("release");
    expect(autoRunUpdateAction("interrupted")).toBe("release");
    expect(autoRunUpdateAction("cancelled")).toBe("release");
    expect(autoRunUpdateAction("rolled_back")).toBe("release");
    expect(autoRunUpdateAction("failed")).toBe("failover");
    expect(autoRunUpdateAction("running")).toBe("wait");
    expect(autoRunUpdateAction("waiting")).toBe("wait");
  });

  it("shows every Zen free model out of quota once one of them hits Zen's shared limit", () => {
    clearAutoCooldowns();
    const opencode = {
      instanceId: "opencode",
      driver: "opencode",
      models: [
        { slug: "opencode/big-pickle" },
        { slug: "opencode/hy4-flash-free" },
        { slug: "school/Qwen3.8-27B" },
      ],
    } as unknown as Parameters<typeof withAutoBudgetWindows>[0][number];
    const windows = (at: number) =>
      withAutoBudgetWindows([opencode], at)[0]!.usageLimits?.windows.map((w) => [
        w.id,
        w.usedPercent,
      ]);
    markAutoCooldown("opencode", now + 3_600_000, "zen-free");
    expect(windows(now)).toEqual([
      ["auto-quota-opencode/big-pickle", 100],
      ["auto-quota-opencode/hy4-flash-free", 100],
      ["auto-budget-school/Qwen3.8-27B", 0],
    ]);
    expect(windows(now + 3_600_000)?.[0]).toEqual(["auto-budget-opencode/big-pickle", 0]);
    clearAutoCooldowns();
  });
});
