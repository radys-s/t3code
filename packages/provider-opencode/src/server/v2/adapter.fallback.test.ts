import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { OpenCodeClient } from "@opencode/client/effect";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { PROVIDER_RETRY_BUDGET_MS } from "@t3tools/provider-core/server/failure";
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
// The test clock starts at 0, and the prompt's ID ends with the time it was sent.
const FIRST_PROMPT_ID = `msg_t3_turn_${SESSION}:${ATTEMPT}:0`;

const nativeModel = { providerID: "opencode", id: "big-pickle" };

const policy: ProviderAdapter.ProviderAdapterRuntimePolicy =
  ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: "/workspace",
  });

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
const interrupted = { type: "session.execution.interrupted", data: { sessionID: SESSION } };
/** OpenCode will send the refused request again in 30 seconds. */
const retryScheduled = (message: string) => ({
  type: "session.retry.scheduled",
  created: 0,
  data: {
    sessionID: SESSION,
    assistantMessageID: "msg_retrying",
    attempt: 2,
    at: 30_000,
    error: { type: "provider.rate-limit", message, status: 429 },
  },
});
const delivered = (inboxID: string) => ({
  type: "session.inbox.delivered",
  data: { sessionID: SESSION, inboxID },
});
const stepStarted = (
  assistantMessageID: string,
  model: { readonly providerID: string; readonly id: string },
) => ({
  type: "session.step.started",
  data: { sessionID: SESSION, assistantMessageID, agent: "build", model, started: 1 },
});
const stepEnded = (
  assistantMessageID: string,
  tokens: {
    readonly input: number;
    readonly output: number;
    readonly reasoning: number;
    readonly cache: { readonly read: number; readonly write: number };
  },
) => ({
  type: "session.step.ended",
  data: { sessionID: SESSION, assistantMessageID, finish: "stop", cost: 0, tokens },
});

type PromptCall = {
  readonly id: string;
  readonly text: string;
  readonly delivery?: string;
};
type SwitchCall = { readonly providerID: string; readonly id: string };
type ErrorItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
type HarnessOptions = {
  readonly fallback?: (
    input: WorkerModelFallback.WorkerModelFallbackInput,
  ) => Effect.Effect<string | null>;
  readonly report?: (input: WorkerModelFallback.WorkerModelFallbackReport) => Effect.Effect<void>;
  /** The native session's answer to interrupt; a real idle session reports nothing interrupted. */
  readonly interrupt?: { readonly interrupted: boolean };
  /** Replaces the interrupt's answer, to fail it. */
  readonly interruptReply?: Effect.Effect<{ readonly interrupted: boolean }>;
  /** Replaces the model switch, to gate or fail it. */
  readonly switchModel?: (model: SwitchCall) => Effect.Effect<boolean>;
  /** Replaces the prompt's reply, to hold it while native already runs the prompt. */
  readonly prompt?: (input: PromptCall) => Effect.Effect<boolean>;
};

const harness = Effect.fn("fallbackHarness")(function* (options: HarnessOptions = {}) {
  const nativeEvents = yield* Queue.unbounded<OpenCode2Client.OpenCode2StreamEvent>();
  const promptCalls = yield* Queue.unbounded<PromptCall>();
  const switchCalls = yield* Queue.unbounded<SwitchCall>();
  const prompts: Array<PromptCall> = [];
  const switches: Array<SwitchCall> = [];
  const calls: Array<"prompt" | "interrupt" | "switch"> = [];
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
        Effect.suspend(() => {
          const call = { providerID: model.providerID, id: model.id };
          calls.push("switch");
          switches.push(call);
          Queue.offerUnsafe(switchCalls, call);
          return options.switchModel === undefined
            ? Effect.succeed(true)
            : options.switchModel(call);
        }),
      instructions: { entry: { put: () => Effect.succeed(true) } },
      prompt: (input: PromptCall) =>
        Effect.suspend(() => {
          calls.push("prompt");
          prompts.push(input);
          Queue.offerUnsafe(promptCalls, input);
          return options.prompt === undefined ? Effect.succeed(true) : options.prompt(input);
        }),
      interrupt: () =>
        Effect.suspend(() => {
          calls.push("interrupt");
          return (
            options.interruptReply ?? Effect.succeed(options.interrupt ?? { interrupted: true })
          );
        }),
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
    runningScripts: () => Effect.succeed({ data: [] }),
    cancelScript: () => Effect.void,
    url: "http://test.invalid",
    version: "2.0.18",
    external: true,
    environment: {},
  };
  const server = OpenCode2Server.OpenCode2Server.of({
    withConnection: (use) => use(connection),
    forget: Effect.void,
    closeIdle: Effect.void,
    isRunning: Effect.succeed(true),
    connections: Stream.empty,
    perProject: false,
  });

  const hostLayer = TestProviderHost.layer({ cwd: "/workspace" }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const idAllocatorLayer = IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer));
  const baseLayer = Layer.mergeAll(
    idAllocatorLayer,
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
      : WorkerModelFallback.WorkerModelFallback.of({
          next: options.fallback,
          ...(options.report === undefined ? {} : { report: options.report }),
        });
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

  const collected = yield* Ref.make<Array<ProviderAdapter.ProviderAdapterEvent>>([]);
  const terminal =
    yield* Deferred.make<
      Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }>
    >();
  const turnStarted = yield* Deferred.make<ProviderTurnId>();
  const errorItems = yield* Queue.unbounded<ErrorItem>();
  yield* runtime.events.pipe(
    Stream.tap((event) =>
      Effect.gen(function* () {
        yield* Ref.update(collected, (events) => [...events, event]);
        if (event.type === "provider_turn.updated" && event.providerTurn.status === "running") {
          yield* Deferred.succeed(turnStarted, event.providerTurn.id);
        }
        if (event.type === "turn_item.updated" && event.turnItem.type === "error") {
          yield* Queue.offer(errorItems, event.turnItem);
        }
        if (event.type === "turn.terminal") yield* Deferred.succeed(terminal, event);
      }),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  const now = yield* DateTime.now;
  const startTurn = (overrides: { readonly resume?: true } = {}) =>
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
      ...overrides,
    });

  let seq = 0;
  // OpenCode numbers its durable events; the adapter reads a successful end's ID and number.
  const emit = (event: object) =>
    Effect.suspend(() => {
      seq += 1;
      return Queue.offer(nativeEvents, {
        id: `evt_fallback${String(seq).padStart(4, "0")}`,
        created: seq,
        durable: { aggregateID: SESSION, seq, version: 1 },
        ...event,
      } as OpenCode2Client.OpenCode2StreamEvent);
    });

  const snapshot = () =>
    Effect.gen(function* () {
      return {
        prompts: [...prompts],
        switches: [...switches],
        calls: [...calls],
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
    errorItems,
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

  it.effect("reports the retry as started once its prompt went through", () => {
    const reported = Deferred.makeUnsafe<WorkerModelFallback.WorkerModelFallbackReport>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          assert.deepEqual(yield* Deferred.await(reported), { runId: RUN, started: true });
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL),
        report: (input) => Deferred.succeed(reported, input).pipe(Effect.asVoid),
      },
    );
  });

  it.effect("reports a retry whose switch failed as never started", () => {
    const reported = Deferred.makeUnsafe<WorkerModelFallback.WorkerModelFallbackReport>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          assert.deepEqual(yield* Deferred.await(reported), { runId: RUN, started: false });
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "failed");
          assert.equal((yield* h.snapshot()).prompts.length, 1);
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL),
        switchModel: () => Effect.die(new Error("switch unavailable")),
        report: (input) => Deferred.succeed(reported, input).pipe(Effect.asVoid),
      },
    );
  });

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

  it.effect("still retries when the failure repeats while the server decides", () => {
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
          yield* h.emit(failed("model unavailable"));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isFalse(yield* Deferred.isDone(h.terminal));
          yield* Deferred.succeed(gate, FALLBACK_MODEL);
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(succeeded);
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "completed");
          assert.equal((yield* h.snapshot()).prompts.length, 2);
        }),
      {
        fallback: () =>
          Deferred.succeed(called, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      },
    );
  });

  it.effect("ends the turn when the fallback model fails before its prompt call returns", () => {
    const gate = Deferred.makeUnsafe<boolean>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("fallback also failed"));
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "failed");
          yield* Deferred.succeed(gate, true);
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL),
        prompt: (input) =>
          input.id === FIRST_PROMPT_ID ? Effect.succeed(true) : Deferred.await(gate),
      },
    );
  });

  it.effect("lets a Stop during the decision win, even when native has nothing running", () => {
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
          // Let the stopped decision resume; it must neither switch nor prompt.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "interrupted");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 0);
        }),
      {
        fallback: () =>
          Deferred.succeed(called, undefined).pipe(Effect.andThen(Deferred.await(gate))),
        interrupt: { interrupted: false },
      },
    );
  });

  it.effect("lets a Stop during the model switch win, even when native has nothing running", () => {
    const gate = Deferred.makeUnsafe<boolean>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.switchCalls);
          const turnId = yield* Deferred.await(h.turnStarted);
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: turnId,
          });
          yield* Deferred.succeed(gate, true);
          // Let the stopped switch resume; it records the native model but never prompts.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "interrupted");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 1);
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL),
        interrupt: { interrupted: false },
        switchModel: () => Deferred.await(gate),
      },
    );
  });

  it.effect("keeps the failure path when the model switch fails", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.switchCalls);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "failed");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 1);
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL),
        switchModel: () => Effect.die(new Error("switch refused")),
      },
    ),
  );

  it.effect("does not fall back for a resume turn", () => {
    const decisions: Array<WorkerModelFallback.WorkerModelFallbackInput> = [];
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn({ resume: true });
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(failed("model unavailable"));
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "failed");
          assert.equal(state.prompts.length, 1);
          assert.equal(state.switches.length, 0);
          assert.equal(decisions.length, 0);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL, decisions) },
    );
  });

  it.effect("accounts the model and usage of both models' steps", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* h.startTurn();
          yield* Queue.take(h.promptCalls);
          yield* h.emit(started);
          yield* h.emit(stepStarted("msg_step_first", nativeModel));
          yield* h.emit(
            stepEnded("msg_step_first", {
              input: 10,
              output: 2,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            }),
          );
          yield* h.emit(failed("model unavailable"));
          yield* Queue.take(h.promptCalls);
          yield* Queue.take(h.switchCalls);
          yield* h.emit(started);
          yield* h.emit(
            stepStarted("msg_step_fallback", { providerID: "opencode", id: "fallback-model" }),
          );
          yield* h.emit(
            stepEnded("msg_step_fallback", {
              input: 20,
              output: 3,
              reasoning: 1,
              cache: { read: 5, write: 0 },
            }),
          );
          yield* h.emit(succeeded);
          yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          const settled = state.events.findLast(
            (event) =>
              event.type === "provider_turn.updated" && event.providerTurn.completedAt !== null,
          );
          assert.equal(settled?.type, "provider_turn.updated");
          if (settled?.type !== "provider_turn.updated") return;
          assert.deepEqual(settled.providerTurn.turnTokenUsage, {
            models: ["opencode/big-pickle", "opencode/fallback-model"],
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 35,
            cachedInputTokens: 5,
            cacheCreationTokens: 0,
            outputTokens: 6,
            reasoningTokens: 1,
            hasSubagents: false,
          });
          // Context usage is the last step, not the sum of both.
          assert.deepInclude(settled.providerTurn.tokenUsage, {
            inputTokens: 25,
            cachedInputTokens: 5,
            outputTokens: 3,
            reasoningOutputTokens: 1,
          });
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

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

describe("OpenCode2Adapter worker model fallback at the retry budget", () => {
  /** The next prompt, or a failure when the turn ends without one. */
  const nextPrompt = (h: Effect.Success<ReturnType<typeof harness>>) =>
    Effect.raceFirst(
      Queue.take(h.promptCalls),
      Deferred.await(h.terminal).pipe(
        Effect.flatMap((terminal) => Effect.die(new Error(`The turn ended ${terminal.status}.`))),
      ),
    );
  const startRetrying = Effect.fnUntraced(function* (
    h: Effect.Success<ReturnType<typeof harness>>,
    message: string,
  ) {
    yield* h.startTurn();
    yield* Queue.take(h.promptCalls);
    yield* h.emit(started);
    yield* h.emit(retryScheduled(message));
    return yield* Queue.take(h.errorItems);
  });

  it.effect("stops a model that keeps retrying and continues on the fallback", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* startRetrying(h, "Rate limit exceeded.");
          yield* TestClock.adjust(PROVIDER_RETRY_BUDGET_MS);
          yield* nextPrompt(h);
          // The stopped run's own end arrives late and must not end the fallback's turn.
          yield* h.emit(interrupted);
          yield* h.emit(started);
          yield* h.emit(succeeded);
          const terminal = yield* Deferred.await(h.terminal);
          const state = yield* h.snapshot();
          assert.equal(terminal.status, "completed");
          assert.deepEqual(state.calls, ["prompt", "interrupt", "switch", "prompt"]);
          assert.equal(state.events.filter((event) => event.type === "turn.terminal").length, 1);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("does not end the fallback model's run at the failed model's deadline", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* startRetrying(h, "Rate limit exceeded.");
          yield* TestClock.adjust("9 minutes");
          yield* h.emit(failed("model unavailable"));
          yield* nextPrompt(h);
          assert.equal((yield* Queue.take(h.errorItems)).status, "completed");
          yield* h.emit(started);
          // The fallback model thinks past the first model's ten minutes before its first output.
          yield* TestClock.adjust("2 minutes");
          yield* h.emit(succeeded);
          assert.equal((yield* Deferred.await(h.terminal)).status, "completed");
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("gives the fallback model a retry budget of its own", () =>
    test(
      (h) =>
        Effect.gen(function* () {
          yield* startRetrying(h, "first model busy");
          yield* TestClock.adjust("9 minutes");
          yield* h.emit(failed("model unavailable"));
          yield* nextPrompt(h);
          assert.equal((yield* Queue.take(h.errorItems)).status, "completed");
          yield* h.emit(started);
          yield* h.emit(retryScheduled("fallback model busy"));
          const retrying = yield* Queue.take(h.errorItems);
          assert.equal(DateTime.toEpochMillis(retrying.startedAt!), 9 * 60_000);
          yield* TestClock.adjust(PROVIDER_RETRY_BUDGET_MS);
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "failed");
          if (terminal.status !== "failed") return;
          assert.equal(terminal.failure.message, "fallback model busy");
          // One fallback per turn: the second model's budget ends it.
          assert.equal((yield* h.snapshot()).switches.length, 1);
        }),
      { fallback: fallbackTo(FALLBACK_MODEL) },
    ),
  );

  it.effect("fails at the budget when the server declines, and names when the limit resets", () => {
    const decisions: Array<WorkerModelFallback.WorkerModelFallbackInput> = [];
    return test(
      (h) =>
        Effect.gen(function* () {
          const retrying = yield* startRetrying(
            h,
            "Rate limit exceeded: free-models-per-day-high-balance.",
          );
          // On a running retry a reset would hold every launch of the account until then.
          assert.isUndefined(retrying.failure.resetAt);
          yield* TestClock.adjust(PROVIDER_RETRY_BUDGET_MS);
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "failed");
          assert.deepEqual((yield* h.snapshot()).calls, ["prompt", "interrupt"]);
          assert.equal(decisions[0]?.failure.resetAt, "1970-01-02T00:00:00.000Z");
        }),
      { fallback: fallbackTo(null, decisions) },
    );
  });

  it.effect("lets a Stop win while the server picks the next model", () => {
    const called = Deferred.makeUnsafe<void>();
    const gate = Deferred.makeUnsafe<string | null>();
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* startRetrying(h, "Rate limit exceeded.");
          yield* TestClock.adjust(PROVIDER_RETRY_BUDGET_MS);
          yield* Effect.raceFirst(Deferred.await(called), Deferred.await(h.terminal));
          yield* h.runtime.interruptTurn({
            providerThread: h.providerThread,
            providerTurnId: yield* Deferred.await(h.turnStarted),
          });
          yield* Deferred.succeed(gate, FALLBACK_MODEL);
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "interrupted");
          assert.deepEqual((yield* h.snapshot()).calls, ["prompt", "interrupt", "interrupt"]);
        }),
      {
        fallback: () =>
          Deferred.succeed(called, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      },
    );
  });

  it.effect("never prompts another model while the old run could not be stopped", () => {
    const decisions: Array<WorkerModelFallback.WorkerModelFallbackInput> = [];
    return test(
      (h) =>
        Effect.gen(function* () {
          yield* startRetrying(h, "Rate limit exceeded.");
          yield* TestClock.adjust(PROVIDER_RETRY_BUDGET_MS);
          const terminal = yield* Deferred.await(h.terminal);
          assert.equal(terminal.status, "failed");
          assert.deepEqual((yield* h.snapshot()).calls, ["prompt", "interrupt"]);
          assert.equal(decisions.length, 0);
        }),
      {
        fallback: fallbackTo(FALLBACK_MODEL, decisions),
        interruptReply: Effect.die(new Error("OpenCode is unreachable")),
      },
    );
  });
});
