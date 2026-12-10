import {
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as WorkerModelFallback from "@t3tools/provider-core/server/WorkerModelFallback";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  autoTurnsToday,
  clearAutoCooldowns,
  isAutoCoolingDown,
  markAutoCooldown,
} from "./AutoCooldown.ts";
import {
  layer,
  layerBridge,
  makeNext,
  WorkerModelFallbackBridge,
  type WorkerFallbackSources,
} from "./WorkerModelFallbackService.ts";

const now = Date.parse("2026-12-10T12:00:00.000Z");
const instanceId = ProviderInstanceId.make("opencode");
const projectId = ProjectId.make("project:test");
const parentId = ThreadId.make("thread:parent");
const childId = ThreadId.make("thread:child");
const runId = RunId.make(`run:${childId}:ordinal:1`);

const provider = (overrides: Partial<ServerProvider> = {}): ServerProvider =>
  ({
    instanceId,
    driver: "opencode",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    dataCollection: "deny",
    models: [
      { slug: "opencode/hy4-flash-free" },
      { slug: "opencode/mimo-v2.6-flash-free" },
      { slug: "openrouter/recursive/flint-v1.1:free" },
      { slug: "openrouter/scaledown/toolcall:free" },
    ] as unknown as ServerProvider["models"],
    ...overrides,
  }) as unknown as ServerProvider;

const shell = (id: ThreadId, overrides: Record<string, unknown> = {}): OrchestrationV2ThreadShell =>
  ({
    id,
    projectId,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "opencode/hy4-flash-free" },
    lineage: { rootThreadId: parentId, parentThreadId: parentId, relationshipToParent: "subagent" },
    delegatedFrom: null,
    activeRunId: runId,
    latestRunId: runId,
    status: "running",
    creationSource: "agent",
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    ...overrides,
  }) as unknown as OrchestrationV2ThreadShell;

const autoParent = (overrides: Record<string, unknown> = {}) =>
  shell(parentId, {
    lineage: { rootThreadId: parentId, parentThreadId: null, relationshipToParent: null },
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAuto"),
      model: "auto-medium",
      options: [{ id: "auto", value: "medium" }],
    },
    ...overrides,
  });

const failure = (
  overrides: Partial<OrchestrationV2ProviderFailure> = {},
): OrchestrationV2ProviderFailure => ({
  class: "usage_limit",
  message: "Rate limit exceeded",
  code: "api_error_429",
  retryable: null,
  ...overrides,
});

const input = (
  overrides: Partial<WorkerModelFallback.WorkerModelFallbackInput> = {},
): WorkerModelFallback.WorkerModelFallbackInput => ({
  instanceId,
  threadId: childId,
  runId,
  failedModel: "opencode/hy4-flash-free",
  failure: failure(),
  ...overrides,
});

const sources = (
  child: OrchestrationV2ThreadShell | null,
  parent: OrchestrationV2ThreadShell | null,
  overrides: Partial<WorkerFallbackSources> = {},
): WorkerFallbackSources => ({
  getThreadShell: (threadId) =>
    Effect.succeed(threadId === childId ? child : threadId === parentId ? parent : null),
  getProviders: Effect.succeed([provider()]),
  isEnabledForProject: () => Effect.succeed(true),
  nowMs: Effect.succeed(now),
  ...overrides,
});

const next = (
  request: WorkerModelFallback.WorkerModelFallbackInput,
  from: WorkerFallbackSources = sources(shell(childId), autoParent()),
) =>
  Effect.gen(function* () {
    const handler = yield* makeNext(from);
    return yield* handler(request);
  }).pipe(Effect.provide(layerBridge));

describe("WorkerModelFallback", () => {
  it.effect("continues a delegated Auto worker on another free model of its instance", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const handler = yield* makeNext(sources(shell(childId), autoParent()));
      const model = yield* handler(input());
      expect(model).not.toBeNull();
      expect(model).not.toBe("opencode/hy4-flash-free");
      expect(isAutoCoolingDown(instanceId, "opencode/hy4-flash-free", now)).toBe(true);
      expect(autoTurnsToday(instanceId, model!, now)).toBe(1);
      // The adapter owns the turn, and a duplicate event must not bench or charge again.
      expect(yield* handler(input())).toBeNull();
      expect(autoTurnsToday(instanceId, model!, now)).toBe(1);
      // The failover worker reads this once to bench the replacement, not the original again.
      const bridge = yield* WorkerModelFallbackBridge;
      expect((yield* bridge.take(runId))?.replacementModel).toBe(model);
      expect(yield* bridge.take(runId)).toBeUndefined();
    }).pipe(Effect.provide(layerBridge)),
  );

  it.effect("leaves a top-level thread alone", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const topLevel = shell(childId, {
        lineage: { rootThreadId: childId, parentThreadId: null, relationshipToParent: null },
      });
      expect(yield* next(input(), sources(topLevel, null))).toBeNull();
    }),
  );

  it.effect("leaves a child of a non-Auto parent alone", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const parent = autoParent({
        modelSelection: { instanceId, model: "opencode/hy4-flash-free" },
      });
      expect(yield* next(input(), sources(shell(childId), parent))).toBeNull();
    }),
  );

  it.effect("leaves a remotely delegated child alone", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const remote = shell(childId, {
        delegatedFrom: { environmentId: "env:other", threadId: parentId, title: "parent" },
      });
      expect(yield* next(input(), sources(remote, autoParent()))).toBeNull();
    }),
  );

  it.effect("leaves a non-limit failure alone", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      expect(
        yield* next(
          input({ failure: failure({ class: "provider_error", code: "api_error_404" }) }),
        ),
      ).toBeNull();
    }),
  );

  it.effect("respects the project switch and an existing instance cooldown", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      expect(
        yield* next(
          input(),
          sources(shell(childId), autoParent(), {
            isEnabledForProject: () => Effect.succeed(false),
          }),
        ),
      ).toBeNull();
      markAutoCooldown(instanceId, now + 60_000);
      expect(yield* next(input())).toBeNull();
    }),
  );

  it.effect("leaves a disabled instance alone", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      expect(
        yield* next(
          input(),
          sources(shell(childId), autoParent(), {
            getProviders: Effect.succeed([provider({ enabled: false })]),
          }),
        ),
      ).toBeNull();
    }),
  );

  it.effect("does not retry on a sibling that shares the failed quota pool", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const onlyOpenRouter = provider({
        models: [
          { slug: "openrouter/recursive/flint-v1.1:free" },
          { slug: "openrouter/scaledown/toolcall:free" },
        ] as unknown as ServerProvider["models"],
      });
      const model = yield* next(
        input({
          failedModel: "openrouter/recursive/flint-v1.1:free",
          failure: failure({ message: "Rate limit exceeded: free-models-per-day" }),
        }),
        sources(shell(childId), autoParent(), {
          getProviders: Effect.succeed([onlyOpenRouter]),
        }),
      );
      expect(model).toBeNull();
    }),
  );

  it.effect("benches only the refused model for a country refusal", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const failedModel = "opencode/hy4-flash-free";
      const model = yield* next(
        input({
          failedModel,
          failure: failure({
            class: "provider_error",
            code: "provider.auth",
            message: "This model is not available in your country",
          }),
        }),
      );
      expect(model).not.toBeNull();
      expect(model).not.toBe(failedModel);
      expect(isAutoCoolingDown(instanceId, failedModel, now)).toBe(true);
      expect(isAutoCoolingDown(instanceId, "openrouter", now)).toBe(false);
    }),
  );

  it.effect("benches the model for five minutes on no capacity", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const failedModel = "opencode/hy4-flash-free";
      expect(
        yield* next(
          input({
            failedModel,
            failure: failure({ class: "provider_error", code: "UNAVAILABLE", message: "busy" }),
          }),
        ),
      ).not.toBeNull();
      expect(isAutoCoolingDown(instanceId, failedModel, now + 4 * 60_000)).toBe(true);
      expect(isAutoCoolingDown(instanceId, failedModel, now + 5 * 60_000)).toBe(false);
    }),
  );

  it.effect("serves the installed handler through the provider tag", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const handler = yield* makeNext(sources(shell(childId), autoParent()));
      const bridge = yield* WorkerModelFallbackBridge;
      yield* bridge.install(handler);
      const tag = yield* WorkerModelFallback.WorkerModelFallback;
      expect(yield* tag.next(input())).not.toBeNull();
    }).pipe(Effect.provide(layer), Effect.provide(layerBridge)),
  );
});
