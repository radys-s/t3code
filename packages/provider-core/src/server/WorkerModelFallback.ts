import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface WorkerModelFallbackInput {
  readonly instanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly failedModel: string;
  readonly failure: OrchestrationV2ProviderFailure;
}

/** What became of the model a fallback decision named. */
export interface WorkerModelFallbackReport {
  readonly runId: RunId;
  /** True only once the adapter switched the session and sent the retry prompt. */
  readonly started: boolean;
}

/**
 * Lets the server decide whether a failed worker turn continues on another model.
 * `next` returns the model to switch to in the same native session, or null to fail as before.
 * `report` says whether that switch and prompt happened, so a replacement that never ran
 * is never benched. Adapters read the service optionally.
 */
export class WorkerModelFallback extends Context.Service<
  WorkerModelFallback,
  {
    readonly next: (input: WorkerModelFallbackInput) => Effect.Effect<string | null>;
    readonly report?: (input: WorkerModelFallbackReport) => Effect.Effect<void>;
  }
>()("@t3tools/provider-core/server/WorkerModelFallback") {}
