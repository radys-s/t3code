import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as WorkerModelFallback from "@t3tools/provider-core/server/WorkerModelFallback";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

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
      yield* bridge.report(runId, true);
      expect((yield* bridge.take(runId))?.replacementModel).toBe(model);
      expect(yield* bridge.take(runId)).toBeUndefined();
    }).pipe(Effect.provide(layerBridge)),
  );

  it.effect("never benches a replacement the adapter did not start", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const handler = yield* makeNext(sources(shell(childId), autoParent()));
      expect(yield* handler(input())).not.toBeNull();
      const bridge = yield* WorkerModelFallbackBridge;
      // Still pending: the switch or prompt has not gone through yet.
      expect(yield* bridge.take(runId)).toBeUndefined();
      expect(yield* handler(input())).not.toBeNull();
      yield* bridge.report(runId, false);
      expect(yield* bridge.take(runId)).toBeUndefined();
      // Giving up releases the claim, so the run's next real failure can still retry.
      expect(yield* handler(input())).not.toBeNull();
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
    }).pipe(Effect.provide(Layer.provideMerge(layer, layerBridge))),
  );
});

describe("WorkerModelFallback retry scope", () => {
  it.effect("never retries a paid model", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const failedModel = "opencode/gpt-5.5";
      expect(
        yield* next(
          input({
            failedModel,
            failure: failure({
              class: "provider_error",
              code: "provider.no-route",
              message: "Model unavailable",
            }),
          }),
        ),
      ).toBeNull();
      expect(isAutoCoolingDown(instanceId, failedModel, now)).toBe(false);
    }),
  );

  it.effect("follows the instance's data policy for a normal thread", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const open = provider({ dataCollection: "allow" });
      expect(
        yield* next(
          input(),
          sources(shell(childId), autoParent(), { getProviders: Effect.succeed([open]) }),
        ),
      ).toBeNull();
    }),
  );

  it.effect("a normal thread never retries to a free model that trains on inputs", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const mixed = provider({
        models: [
          { slug: "openrouter/trainer/model:free" },
          { slug: "opencode/hy4-flash-free" },
        ] as unknown as ServerProvider["models"],
      });
      expect(
        yield* next(
          input({ failedModel: "opencode/mimo-v2.6-flash-free" }),
          sources(shell(childId), autoParent(), { getProviders: Effect.succeed([mixed]) }),
        ),
      ).toBe("opencode/hy4-flash-free");
    }),
  );

  it.effect("a swarm may use Zen's training free models but never OpenRouter's", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const only = provider({
        models: [
          { slug: "opencode/trainer-free" },
          { slug: "openrouter/trainer/model:free" },
        ] as unknown as ServerProvider["models"],
      });
      const swarmParent = autoParent({
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAuto"),
          model: "auto-medium",
          options: [
            { id: "auto", value: "medium" },
            { id: "autoSwarm", value: true },
          ],
        },
      });
      expect(
        yield* next(
          input({ failedModel: "opencode/hy4-flash-free" }),
          sources(shell(childId), swarmParent, { getProviders: Effect.succeed([only]) }),
        ),
      ).toBe("opencode/trainer-free");
    }),
  );

  it.effect("does not run a retained instance it cannot re-probe", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const retained = provider({ status: "error", modelsRetained: true, message: "down" });
      expect(
        yield* next(
          input(),
          sources(shell(childId), autoParent(), {
            getProviders: Effect.succeed([retained]),
          }),
        ),
      ).toBeNull();
    }),
  );

  it.effect("a declined retry releases its claim", () =>
    Effect.gen(function* () {
      clearAutoCooldowns();
      const handler = yield* makeNext(sources(shell(childId), autoParent()));
      expect(
        yield* handler(
          input({ failure: failure({ class: "provider_error", code: "api_error_404" }) }),
        ),
      ).toBeNull();
      // The same run may still fail for room; the first decline left nothing claimed.
      expect(yield* handler(input())).not.toBeNull();
    }).pipe(Effect.provide(layerBridge)),
  );
});

describe("WorkerModelFallbackBridge", () => {
  const replacement = {
    replacementModel: "opencode/mimo-v2.6-flash-free",
    benchedPool: "opencode/hy4-flash-free",
    benchedUntilMs: now + 60_000,
  };

  it.effect("a switch that never succeeded leaves no replacement to bench", () =>
    Effect.gen(function* () {
      const bridge = yield* WorkerModelFallbackBridge;
      yield* bridge.claim(runId, now);
      yield* bridge.record(runId, replacement, now);
      // The adapter gave up before prompting: the record is dropped, not benched.
      yield* bridge.report(runId, false);
      expect(yield* bridge.take(runId)).toBeUndefined();
      // Its claim went too, so the run is not stuck for six hours.
      expect(yield* bridge.claim(runId, now)).toBe(true);
    }).pipe(Effect.provide(layerBridge)),
  );

  it.effect("hands a started replacement over once", () =>
    Effect.gen(function* () {
      const bridge = yield* WorkerModelFallbackBridge;
      yield* bridge.claim(runId, now);
      yield* bridge.record(runId, replacement, now);
      yield* bridge.report(runId, true);
      expect(yield* bridge.take(runId)).toEqual(replacement);
      expect(yield* bridge.take(runId)).toBeUndefined();
    }).pipe(Effect.provide(layerBridge)),
  );

  it.effect("a terminal end releases the claim and the replacement", () =>
    Effect.gen(function* () {
      const bridge = yield* WorkerModelFallbackBridge;
      yield* bridge.claim(runId, now);
      yield* bridge.record(runId, replacement, now);
      yield* bridge.report(runId, true);
      yield* bridge.release(runId);
      expect(yield* bridge.take(runId)).toBeUndefined();
      expect(yield* bridge.claim(runId, now)).toBe(true);
    }).pipe(Effect.provide(layerBridge)),
  );
});
