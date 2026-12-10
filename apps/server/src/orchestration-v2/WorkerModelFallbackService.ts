import {
  isProviderNativeSubagentThread,
  resolveProjectProviderInstanceEnabled,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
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
    readonly take: (runId: RunId) => Effect.Effect<WorkerFallbackReplacement | undefined>;
  }
>()("t3/orchestration-v2/WorkerModelFallbackService/WorkerModelFallbackBridge") {}

const CLAIM_TTL_MS = 6 * 60 * 60_000;
const MAX_ENTRIES = 256;

function prune<A>(entries: Map<RunId, { readonly at: number; readonly value: A }>, nowMs: number) {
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
    const replacementsRef = yield* Ref.make(
      new Map<RunId, { readonly at: number; readonly value: WorkerFallbackReplacement }>(),
    );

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
        entries.set(runId, { at: nowMs, value: replacement });
        return entries;
      });
    });

    const take = Effect.fn("WorkerModelFallbackBridge.take")(function* (runId: RunId) {
      const replacement = yield* Ref.modify(replacementsRef, (entries) => {
        const entry = entries.get(runId);
        if (entry !== undefined) entries.delete(runId);
        return [entry?.value, entries] as const;
      });
      if (replacement !== undefined) {
        yield* Ref.update(claimsRef, (claims) => {
          claims.delete(runId);
          return claims;
        });
      }
      return replacement;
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
      take,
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
  return Effect.fn("WorkerModelFallback.next")(function* (
    input: WorkerModelFallback.WorkerModelFallbackInput,
  ) {
    const nowMs = yield* sources.nowMs;
    // The adapter owns the turn, but a duplicate event must not bench or charge twice.
    if (!(yield* bridge.claim(input.runId, nowMs))) return null;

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
    if (provider === undefined || provider.driver !== "opencode" || !provider.enabled) return null;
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
    const pick = pickLocalWorker({
      pool,
      driver: provider.driver,
      requested: { instanceId: provider.instanceId },
      swarm: isSwarmAutoSelection(parent.modelSelection),
      superParent: isSuperAutoSelection(parent.modelSelection),
      untargeted: true,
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
