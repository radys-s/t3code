import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { OpenCodeClient } from "@opencode/client/effect";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as WorkerModelFallback from "@t3tools/provider-core/server/WorkerModelFallback";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";

import * as OpenCode2Adapter from "./adapter.ts";
import * as OpenCode2Client from "./OpenCode2Client.ts";
import * as OpenCode2Server from "./OpenCode2Server.ts";

const SESSION = "ses_fallback";
const MODEL = "opencode/big-pickle";
const FALLBACK_MODEL = "opencode/fallback-model";
const INSTANCE = ProviderInstanceId.make("opencode-fallback-test");
const THREAD = ThreadId.make("thread-opencode-fallback");
const RUN = RunId.make("run-opencode-fallback");
const ATTEMPT = RunAttemptId.make("attempt-opencode-fallback");
const MESSAGE = MessageId.make("message-opencode-fallback");
const ROOT_NODE = NodeId.make("node-opencode-fallback");
const MODEL_SELECTION: ModelSelection = { instanceId: INSTANCE, model: MODEL };
const FIRST_PROMPT_ID = `msg_t3_turn_${SESSION}:${ATTEMPT}`;

const nativeModel = { providerID: "opencode", id: "big-pickle" };

const policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
};

const appThread = (now: DateTime.Utc) => ({
  id: THREAD,
  projectId: ProjectId.make("project-opencode-fallback"),
  title: "fallback",
  providerInstanceId: INSTANCE,
  modelSelection: MODEL_SELECTION,
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD },
  forkedFrom: null,
  createdBy: "user" as const,
  creationSource: "web" as const,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const started = { type: "session.execution.started", data: { sessionID: SESSION } };
const succeeded = { type: "session.execution.succeeded", data: { sessionID: SESSION } };
const failed = (message: string) => ({
  type: "session.execution.failed",
  data: {
    sessionID: SESSION,
    error: { type: "provider.unknown", message, status: 500 },
  },
});
const delivered = (inboxID: string) => ({
  type: "session.inbox.delivered",
  data: { sessionID: SESSION, inboxID },
});

type PromptCall = {
  readonly id: string;
  readonly text: string;
  readonly delivery?: string;
};
type SwitchCall = { readonly providerID: string; readonly id: string };
type HarnessOptions = {
  readonly fallback?: (
    input: WorkerModelFallback.WorkerModelFallbackInput,
  ) => Effect.Effect<string | null>;
};

const harness = Effect.fn("fallbackHarness")(function* (options: HarnessOptions = {}) {
  const nativeEvents = yield* Queue.unbounded<OpenCode2Client.OpenCode2StreamEvent>();
  const promptCalls = yield* Queue.unbounded<PromptCall>();
  const switchCalls = yield* Queue.unbounded<SwitchCall>();
  const prompts: Array<PromptCall> = [];
  const switches: Array<SwitchCall> = [];
  let cancels = 0;

  const client = {
    model: {
      list: () =>
        Effect.succeed({
          data: [
            {
              providerID: "opencode",
              id: "big-pickle",
              limit: { context: 128_000, input: 128_000 },
              variants: [],
            },
            {
              providerID: "opencode",
              id: "fallback-model",
              limit: { context: 128_000, input: 128_000 },
              variants: [],
            },
          ],
          cursor: {},
        }),
    },
    agent: { list: () => Effect.succeed({ data: [], cursor: {} }) },
    session: {
      create: () =>
        Effect.succeed({
          id: SESSION,
          model: nativeModel,
          agent: "build",
          title: undefined,
          permissions: [],
        }),
      get: () =>
        Effect.succeed({
          id: SESSION,
          model: nativeModel,
          agent: "build",
          title: undefined,
          permissions: [],
          location: { directory: "/workspace" },
        }),
      active: () => Effect.succeed({}),
      update: () => Effect.succeed(true),
      switchAgent: () => Effect.succeed(true),
      switchModel: ({ model }: { readonly model: typeof nativeModel }) =>
        Effect.sync(() => {
          const call = { providerID: model.providerID, id: model.id };
          switches.push(call);
          Queue.offerUnsafe(switchCalls, call);
          return true;
        }),
      instructions: { entry: { put: () => Effect.succeed(true) } },
      prompt: (input: PromptCall) =>
        Effect.sync(() => {
          prompts.push(input);
          Queue.offerUnsafe(promptCalls, input);
          return true;
        }),
      interrupt: () => Effect.succeed({ interrupted: true }),
      inbox: {
        cancel: () =>
          Effect.sync(() => {
            cancels += 1;
            return true;
          }),
      },
    },
    message: { list: () => Effect.succeed({ data: [], cursor: {} }) },
    permission: { list: () => Effect.succeed([]) },
  };

  const connection: OpenCode2Server.OpenCode2Connection = {
    client: client as unknown as OpenCodeClient,
    events: Effect.succeed(Stream.fromQueue(nativeEvents)),
    usageLimits: () => Effect.undefined,
    imageJobs: () => Effect.succeed([]),
    readImage: () => Effect.fail(new OpenCode2Client.OpenCode2ImageError({ cause: "unused" })),
    url: "http://test.invalid",
    version: "2.0.18",
    external: true,
  };
  const server = OpenCode2Server.OpenCode2Server.of({
    withConnection: (use) => use(connection),
    forget: Effect.void,
    connections: Stream.empty,
  });

  const hostLayer = TestProviderHost.layer({ cwd: "/workspace" }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const baseLayer = Layer.mergeAll(
    IdAllocator.layer,
    McpProviderSessions.layer,
    NodeServices.layer,
    NodeCrypto.layer,
    hostLayer,
  );

  const made = OpenCode2Adapter.make(INSTANCE).pipe(
    Effect.provideService(OpenCode2Server.OpenCode2Server, server),
    Effect.provide(baseLayer),
  );
  const fallbackService =
    options.fallback === undefined
      ? undefined
      : WorkerModelFallback.WorkerModelFallback.of({ next: options.fallback });
  const adapter = yield* fallbackService === undefined
    ? made
    : made.pipe(Effect.provideService(WorkerModelFallback.WorkerModelFallback, fallbackService));

  const runtime = yield* adapter.openSession({
    threadId: THREAD,
    providerSessionId: ProviderSessionId.make("provider-session-opencode-fallback"),
    modelSelection: MODEL_SELECTION,
    runtimePolicy: policy,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId: THREAD,
    modelSelection: MODEL_SELECTION,
    runtimePolicy: policy,
  });

  const collected = yield* Ref.make<Array<ProviderAdapter.ProviderAdapterV2Event>>([]);
  const terminal =
    yield* Deferred.make<
      Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>
    >();
  const turnStarted = yield* Deferred.make<ProviderTurnId>();
  yield* runtime.events.pipe(
    Stream.tap((event) =>
      Effect.gen(function* () {
        yield* Ref.update(collected, (events) => [...events, event]);
        if (event.type === "provider_turn.updated" && event.providerTurn.status === "running") {
          yield* Deferred.succeed(turnStarted, event.providerTurn.id);
        }
        if (event.type === "turn.terminal") yield* Deferred.succeed(terminal, event);
      }),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  const now = yield* DateTime.now;
  const startTurn = () =>
    runtime.startTurn({
      appThread: appThread(now),
      threadId: THREAD,
      runId: RUN,
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: ATTEMPT,
      rootNodeId: ROOT_NODE,
      providerThread,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MESSAGE,
        text: "hello",
        attachments: [],
      },
      modelSelection: MODEL_SELECTION,
      runtimePolicy: policy,
    });

  const emit = (event: object) =>
    Queue.offer(nativeEvents, event as OpenCode2Client.OpenCode2StreamEvent);

  const snapshot = () =>
    Effect.gen(function* () {
      return {
        prompts: [...prompts],
        switches: [...switches],
        cancels,
        events: yield* Ref.get(collected),
      };
    });

  return {
    emit,
    providerThread,
    runtime,
    snapshot,
    startTurn,
    terminal,
    turnStarted,
    promptCalls,
    switchCalls,
  };
});

const test = <A, E>(
  body: (h: Effect.Success<ReturnType<typeof harness>>) => Effect.Effect<A, E>,
  options: HarnessOptions = {},
) =>
  Effect.gen(function* () {
    const h = yield* harness(options);
    return yield* body(h);
  }).pipe(Effect.scoped);

const fallbackTo =
  (model: string | null, decisions?: Array<WorkerModelFallback.WorkerModelFallbackInput>) =>
  (input: WorkerModelFallback.WorkerModelFallbackInput) =>
    Effect.sync(() => {
      decisions?.push(input);
      return model;
    });

describe("OpenCode2Adapter worker model fallback", () => {
  it.effect("retries once on the model the server picks and keeps one terminal", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          assert.equal((yield* Queue.take(h.promptCalls)).id, FIRST_PROMPT_ID);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          const retry = yield* Queue.take(h.promptCalls);
          const switched = yield* Queue.take(h.switchCalls);
          assert.notEqual(retry.id, FIRST_PROMPT_ID);
          assert.isTrue(retry.id.startsWith(`msg_t3_turn_${SESSION}:fallback:`));
          // The session already holds the brief; the retry only asks to continue it.
          assert.notEqual(retry.text, "hello");
          assert.include(retry.text, "Do not redo steps that already finished");
          assert.deepEqual(switched, { providerID: "opencode", id: "fallback-model" });

          yield* h.emit(started);
          yield* h.emit(succeeded);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "completed");
          assert.equal(state.prompts.length, 2);
          assert.equal(state.switches.length, 1);
          assert.equal(state.events.filter((event) => event.type === "turn.terminal").length, 1);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("hands the server the failed turn's identity and failure", () => {
    const decisions: Array<WorkerModelFallback.WorkerModelFallbackInput> = [];
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          yield* Queue.take(h.switchCalls);
          assert.equal(decisions.length, 1);
          const decision = decisions[0]!;
          assert.equal(decision.instanceId, INSTANCE);
          assert.equal(decision.threadId, THREAD);
          assert.equal(decision.runId, RUN);
          assert.equal(decision.failedModel, MODEL);
          assert.equal(decision.failure.class, "provider_error");
          assert.equal(decision.failure.code, "provider.unknown");
          assert.include(decision.failure.message, "model unavailable");
        }),
      { fallback: fallbackTo(FALLBACK_MODEL, decisions) },
    );
  });

  it.effect("does not ask again when the fallback model also fails", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          yield* Queue.take(h.switchCalls);
          yield* h.emit(started);
          yield* h.emit(failed("fallback also failed"));
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "failed");
          assert.equal(state.prompts.length, 2);
          assert.equal(state.switches.length, 1);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("ignores duplicate failure events from the failed execution", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          yield* Queue.take(h.switchCalls);
          // A duplicate of the old end must not settle the retry that has not started yet.
          yield* h.emit(failed("model unavailable"));
          yield* h.emit(started);
          yield* h.emit(succeeded);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "completed");
          assert.equal(state.prompts.length, 2);
          assert.equal(state.switches.length, 1);
          assert.equal(state.events.filter((event) => event.type === "turn.terminal").length, 1);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("keeps the old failure path without the service", () =>
    test((h) =>
      Effect.gen(function* () {
        yield* h.startTurn();
        yield* Queue.take(h.promptCalls);
        yield* h.emit(started);
        yield* h.emit(failed("model unavailable"));
        const terminal = yield* Deferred.await(h.terminal);
        const state = yield* h.snapshot();
        assert.equal(terminal.status, "failed");
        assert.equal(state.prompts.length, 1);
        assert.equal(state.switches.length, 0);
      }),
    ),
  );

  it.effect("keeps the old failure path when the server declines", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "failed");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 0);
        }),
      { fallback: fallbackTo(null) },
    ),
  );

  it.effect("lets a Stop during the decision win", () => {
    const called = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<string | null>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Deferred.await(called);
          const turnId = yield* Deferred.await(h.turnStarted);
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: turnId,
          });
          yield* Deferred.succeed(gate, FALLBACK_MODEL);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "interrupted");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 0);
        }),
      {
        fallback: () =>
          Deferred.succeed(called, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      },
    );
  });

  it.effect("preserves a queued steer across the retry", () => {
    const called = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<string | null>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Deferred.await(called);
          const turnId = yield* Deferred.await(h.turnStarted);
          yield* h.runtime.steerTurn({
            threadId: THREAD,
            runId: RUN,
            providerThread: h.providerThread,
            providerTurnId: turnId,
            message: {
              messageId: MessageId.make("message-steer"),
              text: "keep going",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
            },
          });
          const steer = yield* Queue.take(h.promptCalls);
          assert.equal(steer.delivery, "steer");
          yield* Deferred.succeed(gate, FALLBACK_MODEL);
          const retry = yield* Queue.take(h.promptCalls);
          yield* Queue.take(h.switchCalls);
          assert.notEqual(retry.id, steer.id);
          // The steer was neither cancelled nor reordered behind the retry prompt.
          yield* h.emit(delivered(steer.id));
          yield* h.emit(started);
          yield* h.emit(succeeded);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "completed");
          assert.equal(state.cancels, 0);
        }),
      {
        fallback: () =>
          Deferred.succeed(called, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      },
    );
  });
});
