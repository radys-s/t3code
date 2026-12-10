import type {
  OrchestrationV2ProviderFailure,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface WorkerModelFallbackInput {
  readonly instanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly failedModel: string;
  readonly failure: OrchestrationV2ProviderFailure;
}

/**
 * Lets the server decide whether a failed worker turn continues on another model.
 * `next` returns the model to switch to in the same native session, or null to keep
 * today's failure path. Adapters read it optionally, so a deployment without it
 * behaves exactly as before.
 */
export class WorkerModelFallback extends Context.Service<
  WorkerModelFallback,
  {
    readonly next: (input: WorkerModelFallbackInput) => Effect.Effect<string | null>;
  }
>()("@t3tools/provider-core/server/WorkerModelFallback") {}
