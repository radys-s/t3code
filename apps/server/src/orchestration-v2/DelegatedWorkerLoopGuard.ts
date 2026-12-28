import { CommandId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** Failed repeats of one command after which a delegated worker counts as stuck. */
export const WORKER_LOOP_LIMIT = 5;

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;
type CommandAttempt = Pick<CommandItem, "ordinal" | "status" | "input" | "output">;

/**
 * How many commands at the end of `items` failed the same way as the last one: the same
 * command, or the same error output. Weak models retry one broken command without end.
 */
export function trailingRepeatedFailures(items: ReadonlyArray<CommandAttempt>): number {
  const sorted = items.toSorted((left, right) => left.ordinal - right.ordinal);
  const last = sorted.at(-1);
  if (last === undefined || last.status !== "failed") return 0;
  const lastOutput = last.output?.trim();
  let count = 0;
  for (const item of sorted.toReversed()) {
    const sameOutput =
      lastOutput !== undefined && lastOutput !== "" && item.output?.trim() === lastOutput;
    if (item.status !== "failed" || (item.input !== last.input && !sameOutput)) break;
    count += 1;
  }
  return count;
}

export function workerLoopReason(last: CommandAttempt, count: number): string {
  const error = (last.output ?? "").trim().split("\n").slice(-3).join("\n").slice(0, 400);
  return `T3 stopped this worker: it ran the same failing command ${count} times in a row without progress.${error === "" ? "" : ` Last error:\n${error}`}\nDo the piece yourself or brief it again with this error.`;
}

export class DelegatedWorkerLoopGuard extends Context.Service<
  DelegatedWorkerLoopGuard,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/DelegatedWorkerLoopGuard") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const handle: DelegatedWorkerLoopGuard["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (
        event.type !== "turn-item.updated" ||
        event.payload.type !== "command_execution" ||
        event.payload.status !== "failed" ||
        event.payload.runId === null
      ) {
        return;
      }
      const runId = event.payload.runId;
      const child = yield* projections.getThreadRecords(event.threadId, ["runs", "turnItems"], {
        runIds: [runId],
        turnItemRunIds: [runId],
        turnItemTypes: ["command_execution"],
      });
      const run = child.runs.find((candidate) => candidate.id === runId);
      if (run?.delegatedTaskId === undefined || run.status !== "running") return;
      const commands = child.turnItems.filter(
        (item): item is CommandItem => item.type === "command_execution",
      );
      const count = trailingRepeatedFailures(commands);
      if (count < WORKER_LOOP_LIMIT) return;
      yield* engine.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`server:worker-loop-guard:${runId}`),
        threadId: event.threadId,
        runId,
        reason: workerLoopReason(event.payload, count),
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("stopping a looping delegated worker failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: DelegatedWorkerLoopGuard["Service"]["start"] = Effect.fn(
    "DelegatedWorkerLoopGuard.start",
  )(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, handle).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated worker loop guard event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies DelegatedWorkerLoopGuard["Service"];
});

export const layer = Layer.effect(DelegatedWorkerLoopGuard, make);
