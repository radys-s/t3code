import type { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import {
  autoQuotaPool,
  isAutoModelSelection,
  isSuperAutoSelection,
  isSwarmAutoSelection,
} from "@t3tools/shared/autoModel";
import * as WorkerModelFallback from "@t3tools/provider-core/server/WorkerModelFallback";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { workerBench } from "./AutoWorkerBench.ts";
import {
  autoTurnsToday,
  isAutoCoolingDown,
  markAutoCooldown,
  recordAutoWorkerTurn,
} from "./AutoCooldown.ts";
import { loadLocalWorkerPool, pickLocalWorker } from "./AutoWorkerSelection.ts";
import * as Orchestrator from "./Orchestrator.ts";

/** The model a failed worker continued on, and what its failure benched. */
export interface WorkerFallbackReplacement {
  readonly replacementModel: string;
  readonly benchedPool: string;
  readonly benchedUntilMs: number;
}

export type WorkerFallbackHandler = (
  input: WorkerModelFallback.WorkerModelFallbackInput,
) => Effect.Effect<string | null>;

/** One fallback per run, and what it replaced, shared by the adapters and the failover worker. */
export class WorkerModelFallbackBridge extends Context.Service<
  WorkerModelFallbackBridge,
  {
    readonly install: (handler: WorkerFallbackHandler) => Effect.Effect<void>;
    readonly request: (
      input: WorkerModelFallback.WorkerModelFallbackInput,
    ) => Effect.Effect<string | null>;
    readonly claim: (runId: RunId, nowMs: number) => Effect.Effect<boolean>;
    readonly record: (
      runId: RunId,
      replacement: WorkerFallbackReplacement,
      nowMs: number,
    ) => Effect.Effect<void>;
    /** Marks the recorded replacement as started, or drops it when the adapter gave up. */
    readonly report: (runId: RunId, started: boolean) => Effect.Effect<void>;
    /** The replacement the adapter started, once; a pending or abandoned one reads as none. */
    readonly take: (runId: RunId) => Effect.Effect<WorkerFallbackReplacement | undefined>;
    /** Drops a run's claim and replacement when it ends without a failure to bench. */
    readonly release: (runId: RunId) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/WorkerModelFallbackService/WorkerModelFallbackBridge") {}

const CLAIM_TTL_MS = 6 * 60 * 60_000;
const MAX_ENTRIES = 256;

interface ReplacementEntry {
  readonly at: number;
  readonly value: WorkerFallbackReplacement;
  readonly started: boolean;
}

function prune<A extends { readonly at: number }>(entries: Map<RunId, A>, nowMs: number) {
  for (const [runId, entry] of entries) {
    if (nowMs - entry.at >= CLAIM_TTL_MS) entries.delete(runId);
  }
  while (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export const layerBridge = Layer.effect(
  WorkerModelFallbackBridge,
  Effect.gen(function* () {
    const handlerRef = yield* Ref.make<WorkerFallbackHandler | undefined>(undefined);
    const claimsRef = yield* Ref.make(new Map<RunId, number>());
    const replacementsRef = yield* Ref.make(new Map<RunId, ReplacementEntry>());

    const claim = Effect.fn("WorkerModelFallbackBridge.claim")(function* (
      runId: RunId,
      nowMs: number,
    ) {
      return yield* Ref.modify(claimsRef, (claims) => {
        for (const [id, at] of claims) {
          if (nowMs - at >= CLAIM_TTL_MS) claims.delete(id);
        }
        while (claims.size >= MAX_ENTRIES) {
          const oldest = claims.keys().next().value;
          if (oldest === undefined) break;
          claims.delete(oldest);
        }
        if (claims.has(runId)) return [false, claims] as const;
        claims.set(runId, nowMs);
        return [true, claims] as const;
      });
    });

    const record = Effect.fn("WorkerModelFallbackBridge.record")(function* (
      runId: RunId,
      replacement: WorkerFallbackReplacement,
      nowMs: number,
    ) {
      yield* Ref.update(replacementsRef, (entries) => {
        prune(entries, nowMs);
        // Pending until the adapter reports that the switch and prompt went through.
        entries.set(runId, { at: nowMs, value: replacement, started: false });
        return entries;
      });
    });

    const release = Effect.fn("WorkerModelFallbackBridge.release")(function* (runId: RunId) {
      yield* Ref.update(claimsRef, (claims) => {
        claims.delete(runId);
        return claims;
      });
      yield* Ref.update(replacementsRef, (entries) => {
        entries.delete(runId);
        return entries;
      });
    });

    const report = Effect.fn("WorkerModelFallbackBridge.report")(function* (
      runId: RunId,
      started: boolean,
    ) {
      if (!started) return yield* release(runId);
      yield* Ref.update(replacementsRef, (entries) => {
        const entry = entries.get(runId);
        if (entry !== undefined) entries.set(runId, { ...entry, started: true });
        return entries;
      });
    });

    const take = Effect.fn("WorkerModelFallbackBridge.take")(function* (runId: RunId) {
      const taken = yield* Ref.modify(replacementsRef, (entries) => {
        const entry = entries.get(runId);
        if (entry === undefined) return [undefined, entries] as const;
        entries.delete(runId);
        return [entry, entries] as const;
      });
      if (taken === undefined) return undefined;
      yield* Ref.update(claimsRef, (claims) => {
        claims.delete(runId);
        return claims;
      });
      return taken.started ? taken.value : undefined;
    });

    return WorkerModelFallbackBridge.of({
      install: Effect.fn("WorkerModelFallbackBridge.install")(function* (handler) {
        yield* Ref.set(handlerRef, handler);
      }),
      request: Effect.fn("WorkerModelFallbackBridge.request")(function* (input) {
        const handler = yield* Ref.get(handlerRef);
        if (handler === undefined) return null;
        return yield* handler(input).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("worker model fallback failed", {
                  runId: input.runId,
                  cause,
                }).pipe(Effect.as(null)),
          ),
        );
      }),
      claim,
      record,
      report,
      take,
      release,
    });
  }),
);

/** The tag adapters read; the real handler is installed once the server runtime exists. */
export const layer = Layer.effect(
  WorkerModelFallback.WorkerModelFallback,
  Effect.gen(function* () {
    // Tests and other hosts build adapters without the server's bridge: keep today's failure path.
    const bridge = yield* Effect.serviceOption(WorkerModelFallbackBridge);
    return WorkerModelFallback.WorkerModelFallback.of({
      next: Option.isSome(bridge) ? bridge.value.request : () => Effect.succeed(null),
      ...(Option.isSome(bridge)
        ? {
            report: (input: WorkerModelFallback.WorkerModelFallbackReport) =>
              bridge.value.report(input.runId, input.started),
          }
        : {}),
    });
  }),
);

export interface WorkerFallbackSources {
  readonly getThreadShell: (threadId: ThreadId) => Effect.Effect<OrchestrationV2ThreadShell | null>;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly isEnabledForProject: (input: {
    readonly projectId: ProjectId;
    readonly instanceId: ProviderInstanceId;
  }) => Effect.Effect<boolean>;
  readonly nowMs: Effect.Effect<number>;
}

const isLocalDelegatedThread = (shell: OrchestrationV2ThreadShell) =>
  shell.lineage.relationshipToParent === "subagent" &&
  shell.lineage.workflowStep !== true &&
  shell.delegatedFrom == null &&
  !isProviderNativeSubagentThread(shell);

/** Decides whether one active worker turn continues on another free model of its instance. */
export const makeNext = Effect.fn("WorkerModelFallback.makeNext")(function* (
  sources: WorkerFallbackSources,
) {
  const bridge = yield* WorkerModelFallbackBridge;
  /** Benches the failed model's pool and picks its replacement, or null when this turn gets none. */
  const replace = Effect.fn("WorkerModelFallback.replace")(function* (
    input: WorkerModelFallback.WorkerModelFallbackInput,
    nowMs: number,
  ) {
    const shell = yield* sources.getThreadShell(input.threadId);
    if (shell === null || shell.activeRunId !== input.runId || !isLocalDelegatedThread(shell)) {
      return null;
    }
    const parentThreadId = shell.lineage.parentThreadId;
    if (parentThreadId === null) return null;
    const parent = yield* sources.getThreadShell(parentThreadId);
    if (parent === null || !isAutoModelSelection(parent.modelSelection)) return null;

    const providers = yield* sources.getProviders;
    const provider = providers.find((candidate) => candidate.instanceId === input.instanceId);
    // Free workers exist only on OpenCode; another driver has no second free model to switch to.
    if (provider === undefined || provider.driver !== "opencode" || !provider.enabled) {
      return null;
    }
    // A paid model is not this retry's: only a free worker rotates between free pools.
    if (autoQuotaPool(provider.driver, input.failedModel) === "*") return null;
    if (
      !(yield* sources.isEnabledForProject({
        projectId: shell.projectId,
        instanceId: provider.instanceId,
      }))
    ) {
      return null;
    }

    const bench = workerBench({
      provider,
      model: input.failedModel,
      nowMs,
      failure: {
        errorClass: input.failure.class,
        errorCode: input.failure.code,
        error: input.failure.message,
        resetAt: input.failure.resetAt ?? null,
      },
    });
    if (bench === null) return null;

    const benchBlocks = (poolOrModel: string) =>
      bench.pool === "*" ||
      bench.pool === poolOrModel ||
      autoQuotaPool(provider.driver, poolOrModel) === bench.pool;
    const pool = yield* loadLocalWorkerPool({
      providers: [provider],
      // The adapter running this turn is registered for the instance by definition.
      adapterIds: new Set([provider.instanceId]),
      projectId: shell.projectId,
      // Checked above with the same project settings rule.
      isEnabledForProject: () => Effect.succeed(true),
    });
    // A retry runs inside the failed turn, so it cannot re-probe a retained instance's
    // models the way dispatch does: only an instance that is healthy right now may run it.
    if (!pool.healthy.some((candidate) => candidate.instanceId === input.instanceId)) {
      return null;
    }
    const pick = pickLocalWorker({
      pool,
      driver: provider.driver,
      requested: { instanceId: provider.instanceId },
      swarm: isSwarmAutoSelection(parent.modelSelection),
      superParent: isSuperAutoSelection(parent.modelSelection),
      // Targeted, so the parent's privacy policy and this instance decide the model.
      now: nowMs,
      turnsToday: (instanceId, turnPool) => autoTurnsToday(instanceId, turnPool, nowMs),
      blocked: (instanceId, turnPool) =>
        isAutoCoolingDown(instanceId, turnPool, nowMs) ||
        (instanceId === input.instanceId && benchBlocks(turnPool)),
      excludeModel: input.failedModel,
      onlyInstanceId: input.instanceId,
    });
    if (pick === null || pick.instanceId !== input.instanceId) return null;

    markAutoCooldown(input.instanceId, bench.untilMs, bench.pool);
    recordAutoWorkerTurn(input.instanceId, provider.driver, pick.model, nowMs);
    yield* bridge.record(
      input.runId,
      {
        replacementModel: pick.model,
        benchedPool: bench.pool,
        benchedUntilMs: bench.untilMs,
      },
      nowMs,
    );
    yield* Effect.logInfo("worker model fallback", {
      threadId: input.threadId,
      runId: input.runId,
      failedModel: input.failedModel,
      model: pick.model,
      benchedPool: bench.pool,
    });
    return pick.model;
  });
  return Effect.fn("WorkerModelFallback.next")(function* (
    input: WorkerModelFallback.WorkerModelFallbackInput,
  ) {
    const nowMs = yield* sources.nowMs;
    // The adapter owns the turn, but a duplicate event must not bench or charge twice.
    if (!(yield* bridge.claim(input.runId, nowMs))) return null;
    const model = yield* replace(input, nowMs);
    // A declined retry leaves nothing behind. A granted one keeps its claim until the run
    // ends, so a duplicate event cannot bench or charge twice.
    if (model === null) yield* bridge.release(input.runId);
    return model;
  });
});

/** Installs the real handler once the orchestrator and provider snapshots exist. */
export const make = Effect.gen(function* () {
  const bridge = yield* WorkerModelFallbackBridge;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const next = yield* makeNext({
    getThreadShell: (threadId) => orchestrator.getThreadShell(threadId).pipe(Effect.orDie),
    getProviders: registry.getProviders,
    isEnabledForProject: ({ projectId, instanceId }) =>
      settings.getSettings.pipe(
        Effect.orDie,
        Effect.map((current) =>
          resolveProjectProviderInstanceEnabled(current, projectId, instanceId),
        ),
      ),
    nowMs: DateTime.now.pipe(Effect.map(DateTime.toEpochMillis)),
  });
  yield* bridge.install(next);
});
