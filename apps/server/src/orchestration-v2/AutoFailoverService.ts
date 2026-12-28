import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { autoBenchPool, isAdaptiveAutoSelection, routedAutoLevel } from "@t3tools/shared/autoModel";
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
import { autoWorkerBench, type WorkerFailureFacts, workerBench } from "./AutoWorkerBench.ts";
import { configureAutoRoutingState, liftResetCooldowns, markAutoCooldown } from "./AutoCooldown.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as WorkerModelFallbackService from "./WorkerModelFallbackService.ts";

export { autoWorkerBench } from "./AutoWorkerBench.ts";

/** Failures that mean "this account has no room right now", besides the usage_limit class. */
const CAPACITY_CODES: ReadonlySet<string> = new Set([
  "UNAVAILABLE",
  "RESOURCE_EXHAUSTED",
  "api_error_529",
  "overloaded_error",
]);
/** A cancelled or unpaid plan: the login still looks valid, but turns on its paid models fail. */
const LAPSED_PLAN_ERROR =
  /can.t use your Claude subscription|model is not supported when using Codex with a ChatGPT account/i;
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
/** Any other status still lets the run fail over, or already settled it. */
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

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
 * The bench for a replacement model that failed after a retry: null when no replacement
 * actually ran, so a failed switch or prompt never benches the model it never used.
 */
export function autoReplacementBench(input: {
  readonly provider: ServerProvider | undefined;
  readonly replacement: WorkerModelFallbackService.WorkerFallbackReplacement | undefined;
  readonly failure: WorkerFailureFacts;
  readonly nowMs: number;
}): { readonly untilMs: number; readonly pool: string } | null {
  if (input.provider === undefined || input.replacement === undefined) return null;
  return workerBench({
    provider: input.provider,
    model: input.replacement.replacementModel,
    nowMs: input.nowMs,
    failure: input.failure,
  });
}

/** What a run update means for fallback state: act on a failure, drop it when the run ended. */
export function autoRunUpdateAction(status: string): "failover" | "release" | "wait" {
  if (status === "failed") return "failover";
  return TERMINAL_RUN_STATUSES.has(status) ? "release" : "wait";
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
  const fallbackBridge = yield* Effect.serviceOption(
    WorkerModelFallbackService.WorkerModelFallbackBridge,
  );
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
      const providers = Option.isSome(registry) ? yield* registry.value.getProviders : [];
      const failed = providers.find((p) => p.instanceId === failedInstanceId);
      // Read once whatever the plan says: a recorded replacement belongs to this run, and
      // leaving it would bench it later under another run's error.
      const replacement = Option.isSome(fallbackBridge)
        ? yield* fallbackBridge.value.take(runId)
        : undefined;
      if (replacement !== undefined) {
        // The adapter records a replacement only after its switch and prompt went through,
        // so this failure is the replacement's: bench it, not the original again.
        if (shell.latestRunId === runId) {
          const bench = autoReplacementBench({
            provider: failed,
            replacement,
            failure: {
              errorClass: shell.lastErrorClass,
              errorCode: shell.lastErrorCode,
              error: shell.lastError,
              resetAt: shell.usageLimitResetAt,
            },
            nowMs,
          });
          if (bench !== null) markAutoCooldown(failedInstanceId, bench.untilMs, bench.pool);
        }
        return;
      }
      const plan = autoFailoverPlan({ shell, runId, failedInstanceId, nowMs });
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
      liftResetCooldowns(providers);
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
    if (Option.isSome(registry)) {
      liftResetCooldowns(yield* registry.value.getProviders);
      yield* forkParked(
        Stream.runForEach(registry.value.streamChanges, (providers) =>
          Effect.sync(() => liftResetCooldowns(providers)),
        ),
      );
    }
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated") return Effect.void;
        const action = autoRunUpdateAction(event.payload.status);
        if (action === "failover") {
          return FiberMap.run(
            pending,
            event.threadId,
            failOver(
              event.threadId,
              event.payload.id,
              event.payload.providerInstanceId,
              event.payload.modelSelection.model,
            ),
          );
        }
        // A run that ended any other way keeps no claim or replacement: only a failure reads them.
        if (action === "wait") return Effect.void;
        return Option.isSome(fallbackBridge)
          ? fallbackBridge.value.release(event.payload.id)
          : Effect.void;
      }),
    );
  });
  return { start };
});
