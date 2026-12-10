import {
  CommandId,
  isDelegatedAppThread,
  isProviderNativeSubagentThread,
  MessageId,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import {
  AUTO_WORKER_DRIVERS,
  autoBenchPool,
  autoWorkerBenchPool,
  isAdaptiveAutoSelection,
  routedAutoLevel,
} from "@t3tools/shared/autoModel";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { configureAutoRoutingState, markAutoCooldown } from "./AutoCooldown.ts";
import * as Orchestrator from "./Orchestrator.ts";

/** Failures that mean "this account has no room right now", besides the usage_limit class. */
const CAPACITY_CODES: ReadonlySet<string> = new Set([
  "UNAVAILABLE",
  "RESOURCE_EXHAUSTED",
  "api_error_529",
  "overloaded_error",
]);
/** A cancelled or unpaid Claude plan: its token still looks valid, but every turn fails. */
const LAPSED_PLAN_ERROR = /can.t use your Claude subscription/i;
/** The provider cannot serve the model at all: removed, or refused by the account's data policy. */
const UNROUTABLE_MODEL_ERROR =
  /\b0 endpoints out of\b|\bNo endpoints\b|\bModel (?:(?:is )?unavailable|is not available in your country)\b/i;
/** Neither heals within minutes, and each retry costs the orchestrator a failed worker. */
const UNROUTABLE_COOLDOWN_MS = 6 * 60 * 60_000;
/** A limit without a reported reset benches the instance this long. */
const LIMIT_COOLDOWN_MS = 30 * 60_000;
/** No capacity is usually short-lived. */
const CAPACITY_COOLDOWN_MS = 5 * 60_000;
/** A reported reset further out than this is treated as this. */
const MAX_COOLDOWN_MS = 7 * 24 * 60 * 60_000;
/** At most this many failovers per thread per hour, so a misreported limit cannot loop. */
export const MAX_FAILOVERS_PER_HOUR = 6;
/** The run's error item lands around the same time as the run update; let the shell catch up. */
const SETTLE_DELAY_MS = 1_500;

const AUTO_FAILOVER_TEXT =
  "Auto moved this thread to another subscription because the last one hit its usage limit. Continue where you left off.";

export interface AutoFailoverPlan {
  readonly failedInstanceId: string;
  readonly cooldownUntilMs: number;
  /** A usage limit on one model's quota (not no capacity, not a lapsed plan). */
  readonly modelLimit: boolean;
  readonly command: Extract<
    Parameters<Orchestrator.OrchestratorV2Shape["dispatch"]>[0],
    { readonly type: "message.dispatch" }
  >;
}

/**
 * What to do when a run on an Auto thread fails: bench the instance that failed and send the
 * thread back through Auto, which then picks the next subscription in the chain. Null when the
 * run did not fail for lack of room, the thread is a delegated one not on Auto or a workflow's
 * step, or the run is no longer the thread's latest.
 */
export function autoFailoverPlan(input: {
  readonly shell: OrchestrationV2ThreadShell;
  readonly runId: RunId;
  readonly failedInstanceId: string;
  readonly nowMs: number;
}): AutoFailoverPlan | null {
  const { shell, runId, nowMs } = input;
  if (
    shell.latestRunId !== runId ||
    shell.status !== "failed" ||
    shell.archivedAt !== null ||
    shell.settledOverride === "settled" ||
    shell.pendingRuntimeRequest !== null ||
    // A provider's own subagent cannot receive messages; its parent sees the failure.
    isProviderNativeSubagentThread(shell) ||
    // A workflow retries a step whose turn died; a message here would do the step twice.
    shell.lineage.workflowStep === true
  )
    return null;
  // A thread not on Auto (an older thread, or one where a model was picked by hand) moves to
  // Auto at the level its model implies: a limit there means the picked model is out anyway.
  // Delegated threads keep the model their parent chose; their parent sees the failure.
  const routed = routedAutoLevel(shell.modelSelection);
  if (routed === undefined && isDelegatedAppThread(shell)) return null;
  const level = routed ?? impliedAutoLevel(shell.modelSelection.model);
  const limited =
    shell.lastErrorClass === "usage_limit" || LAPSED_PLAN_ERROR.test(shell.lastError ?? "");
  const noCapacity = !limited && CAPACITY_CODES.has(shell.lastErrorCode ?? "");
  if (!limited && !noCapacity) return null;
  const resetMs = shell.usageLimitResetAt ? Date.parse(shell.usageLimitResetAt) : Number.NaN;
  const cooldownUntilMs = noCapacity
    ? nowMs + CAPACITY_COOLDOWN_MS
    : Number.isFinite(resetMs) && resetMs > nowMs
      ? Math.min(resetMs, nowMs + MAX_COOLDOWN_MS)
      : nowMs + LIMIT_COOLDOWN_MS;
  return {
    failedInstanceId: input.failedInstanceId,
    cooldownUntilMs,
    modelLimit: shell.lastErrorClass === "usage_limit",
    command: {
      type: "message.dispatch",
      // One failover per failed run, even across duplicate events.
      commandId: CommandId.make(`server:auto-failover:${shell.id}:${runId}`),
      messageId: MessageId.make(`auto-failover:${shell.id}:${runId}`),
      threadId: shell.id,
      // The Auto level row; routing replaces it with the next usable subscription.
      modelSelection: isAdaptiveAutoSelection(shell.modelSelection)
        ? shell.modelSelection
        : { instanceId: shell.modelSelection.instanceId, model: `auto-${level}` },
      text: AUTO_FAILOVER_TEXT,
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
    },
  };
}

/**
 * Which pool of a delegated worker that just hit a limit stays benched, and until when, so the
 * next delegate_task from an Auto thread picks another worker. Null for other threads and other
 * failures.
 */
export function autoWorkerBench(input: {
  readonly shell: OrchestrationV2ThreadShell;
  readonly runId: RunId;
  readonly provider: ServerProvider | undefined;
  readonly model: string;
  readonly nowMs: number;
}): { readonly untilMs: number; readonly pool: string } | null {
  const { shell, provider, model, nowMs } = input;
  if (
    shell.latestRunId !== input.runId ||
    !isDelegatedAppThread(shell) ||
    provider === undefined ||
    !AUTO_WORKER_DRIVERS.has(provider.driver)
  )
    return null;
  const limited =
    shell.lastErrorClass === "usage_limit" || LAPSED_PLAN_ERROR.test(shell.lastError ?? "");
  const error = shell.lastError ?? "";
  if (!limited && !CAPACITY_CODES.has(shell.lastErrorCode ?? "")) {
    return shell.lastErrorCode === "provider.no-route" || UNROUTABLE_MODEL_ERROR.test(error)
      ? { untilMs: nowMs + UNROUTABLE_COOLDOWN_MS, pool: model }
      : null;
  }
  // No capacity stays with the model; a Claude limit can cover the whole login, orchestrators too.
  if (!limited) {
    return {
      untilMs: nowMs + CAPACITY_COOLDOWN_MS,
      pool: autoWorkerBenchPool(provider.driver, model, error),
    };
  }
  const resetMs = shell.usageLimitResetAt ? Date.parse(shell.usageLimitResetAt) : Number.NaN;
  return {
    untilMs:
      Number.isFinite(resetMs) && resetMs > nowMs
        ? Math.min(resetMs, nowMs + MAX_COOLDOWN_MS)
        : nowMs + LIMIT_COOLDOWN_MS,
    // Without a spent window this is a rate limit, which is no reason to move the orchestrators.
    pool:
      shell.lastErrorClass !== "usage_limit" || exhaustedUsageWindow(provider, nowMs, model)
        ? autoBenchPool(
            provider,
            model,
            nowMs,
            Number.isFinite(resetMs) ? resetMs : undefined,
            error,
          )
        : autoWorkerBenchPool(provider.driver, model, error),
  };
}

/** The Auto level whose orchestrator is closest to a hand-picked model. */
function impliedAutoLevel(model: string): "low" | "medium" | "high" {
  if (/astra/i.test(model)) return "high";
  if (/sonnet|haiku|flash|opencode\/|luna|terra/i.test(model)) return "low";
  return "medium";
}

/** Keeps the timestamps of recent failovers under the hourly cap; true when one more fits. */
export function admitFailover(history: Array<number>, nowMs: number): boolean {
  const recent = history.filter((at) => nowMs - at < 60 * 60_000);
  history.splice(0, history.length, ...recent);
  if (recent.length >= MAX_FAILOVERS_PER_HOUR) return false;
  history.push(nowMs);
  return true;
}

/**
 * Fork feature: when a run on an Auto thread fails because its subscription hit a usage limit
 * (or has no capacity), the thread moves on at once to the next subscription Auto picks, instead
 * of waiting hours for that account to reset.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const path = yield* Path.Path;
  configureAutoRoutingState(
    path.join(stateDir, "auto-routing.json"),
    DateTime.toEpochMillis(yield* DateTime.now),
  );
  const history = new Map<ThreadId, Array<number>>();

  const failOver = Effect.fn("AutoFailoverService.failOver")(
    function* (threadId: ThreadId, runId: RunId, failedInstanceId: string, failedModel: string) {
      yield* Effect.sleep(Duration.millis(SETTLE_DELAY_MS));
      const shell = yield* orchestrator.getThreadShell(threadId);
      if (shell === null) return;
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const plan = autoFailoverPlan({ shell, runId, failedInstanceId, nowMs });
      const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
      const failed = providers.find((p) => p.instanceId === failedInstanceId);
      if (plan === null) {
        const bench = autoWorkerBench({
          shell,
          runId,
          provider: failed,
          model: failedModel,
          nowMs,
        });
        if (bench !== null) markAutoCooldown(failedInstanceId, bench.untilMs, bench.pool);
        return;
      }
      // Bench the instance either way, so the next message the user sends routes around it.
      // A usage limit benches only the exhausted pool where the provider says which one
      // (see autoBenchPool); anything else benches the whole instance.
      const resetMs = shell.usageLimitResetAt ? Date.parse(shell.usageLimitResetAt) : Number.NaN;
      const pool =
        plan.modelLimit && failed
          ? autoBenchPool(
              failed,
              failedModel,
              nowMs,
              Number.isFinite(resetMs) ? resetMs : undefined,
              shell.lastError ?? "",
            )
          : "*";
      markAutoCooldown(plan.failedInstanceId, plan.cooldownUntilMs, pool);
      // The same switch as resuming at reset: off means T3 sends nothing on its own.
      if (!(yield* settings.getSettings).autoResumeLimitedThreads) return;
      const threadHistory = history.get(threadId) ?? [];
      history.set(threadId, threadHistory);
      if (!admitFailover(threadHistory, nowMs)) {
        yield* Effect.logWarning("auto failover skipped: hourly cap reached", { threadId });
        return;
      }
      yield* Effect.logInfo("auto failover", {
        threadId,
        runId,
        failedInstanceId,
        errorClass: shell.lastErrorClass,
        errorCode: shell.lastErrorCode,
        cooldownUntil: DateTime.formatIso(DateTime.makeUnsafe(plan.cooldownUntilMs)),
      });
      yield* orchestrator.dispatch(plan.command);
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          // No usable subscription left: the usage-limit recovery worker still resumes at reset.
          Effect.logWarning("auto failover did not dispatch", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("AutoFailoverService.start")(function* () {
    const pending = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "failed"
          ? FiberMap.run(
              pending,
              event.threadId,
              failOver(
                event.threadId,
                event.payload.id,
                event.payload.providerInstanceId,
                event.payload.modelSelection.model,
              ),
            )
          : Effect.void,
      ),
    );
  });
  return { start };
});
