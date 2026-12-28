import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  AUTO_WORKER_DRIVERS,
  type AutoWorkerPick,
  pickAutoWorker,
} from "@t3tools/shared/autoModel";
import * as Effect from "effect/Effect";

/**
 * Why a provider cannot run a child task here: no V2 adapter, an unavailable driver, a disabled
 * instance, a missing executable, a bad status or no auth. Empty means it can.
 */
export function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/** Local providers an Auto thread may delegate to, split the way dispatch treats them. */
export interface LocalWorkerPool {
  /** Enabled for the project and passing every health check. */
  readonly healthy: ReadonlyArray<ServerProvider>;
  /** Enabled and healthy except that their model list was lost: dispatch re-probes before refusing. */
  readonly retained: ReadonlyArray<ServerProvider>;
  /** Worker drivers the project has enabled, so a refusal can name the real problem. */
  readonly enabledDrivers: ReadonlySet<string>;
}

/**
 * The local worker pool: each worker driver the project enables, then its health constraints.
 * The checks run in the same order as dispatch, so a refusal and a pick agree.
 */
export const loadLocalWorkerPool = Effect.fn("AutoWorkerSelection.loadLocalWorkerPool")(
  function* (input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly adapterIds: ReadonlySet<string>;
    readonly projectId: ProjectId;
    readonly isEnabledForProject: (input: {
      readonly projectId: ProjectId;
      readonly instanceId: ServerProvider["instanceId"];
    }) => Effect.Effect<boolean>;
  }) {
    const healthy: Array<ServerProvider> = [];
    const retained: Array<ServerProvider> = [];
    const enabledDrivers = new Set<string>();
    for (const provider of input.providers) {
      if (!AUTO_WORKER_DRIVERS.has(provider.driver)) continue;
      if (
        !(yield* input.isEnabledForProject({
          projectId: input.projectId,
          instanceId: provider.instanceId,
        }))
      ) {
        continue;
      }
      enabledDrivers.add(provider.driver);
      const hasAdapter = input.adapterIds.has(provider.instanceId);
      if (providerConstraints(provider, hasAdapter).length === 0) healthy.push(provider);
      else if (provider.modelsRetained === true && hasAdapter) retained.push(provider);
    }
    return { healthy, retained, enabledDrivers };
  },
);

export interface LocalWorkerPickInput {
  readonly pool: LocalWorkerPool;
  readonly driver: string;
  readonly requested: { readonly instanceId?: string; readonly model?: string };
  readonly swarm: boolean;
  readonly superParent: boolean;
  readonly now: number;
  readonly turnsToday: (instanceId: string, pool: string) => number;
  readonly blocked: (instanceId: string, pool: string) => boolean;
  /** A retry never runs the model that just failed. */
  readonly excludeModel?: string;
  /** A retry stays on the instance that ran the failed task. */
  readonly onlyInstanceId?: string;
  /** Workers of the parent still running per model. */
  readonly running?: (model: string) => number;
}

/**
 * The model a local worker runs: the selected driver,
 * Super's Claude stand-in, and finally an instance whose model list dispatch will re-probe.
 */
export function pickLocalWorker(input: LocalWorkerPickInput): AutoWorkerPick | null {
  const pickFrom = (
    candidates: ReadonlyArray<ServerProvider>,
    driver: string,
    requested: { readonly instanceId?: string; readonly model?: string },
  ) =>
    pickAutoWorker({
      providers: candidates,
      driver,
      requested,
      swarm: input.swarm,
      now: input.now,
      turnsToday: input.turnsToday,
      blocked: input.blocked,
      ...(input.excludeModel === undefined ? {} : { excludeModel: input.excludeModel }),
      ...(input.onlyInstanceId === undefined ? {} : { onlyInstanceId: input.onlyInstanceId }),
      ...(input.running === undefined ? {} : { running: input.running }),
    });
  return (
    pickFrom(input.pool.healthy, input.driver, input.requested) ??
    (input.driver === "claudeAgent" || !input.superParent
      ? null
      : pickFrom(input.pool.healthy, "claudeAgent", {})) ??
    pickFrom(input.pool.retained, input.driver, input.requested)
  );
}
