import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as OpenCode2Adapter from "./adapter.ts";
import * as OpenCode2Server from "./OpenCode2Server.ts";

const INSTANCE = ProviderInstanceId.make("opencode-local-mode-test");

const baseLayer = Layer.mergeAll(
  NodeCrypto.layer,
  NodeServices.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
  McpProviderSessions.layer,
  TestProviderHost.layer({ cwd: "/workspace" }).pipe(Layer.provide(NodeServices.layer)),
);

function makeStubServer(perProject: boolean) {
  return OpenCode2Server.OpenCode2Server.of({
    withConnection: (use) => use({ client: {} as never, forget: Effect.void } as never),
    forget: Effect.void,
    closeIdle: Effect.void,
    isRunning: Effect.succeed(true),
    connections: Stream.empty,
    perProject,
  });
}

function selection(
  modelId: string,
  options?: Array<{ id: string; value: boolean }>,
): ModelSelection {
  return {
    instanceId: INSTANCE,
    model: modelId,
    ...(options === undefined ? {} : { options }),
  };
}

const runTransition = (current: ModelSelection, target: ModelSelection) =>
  OpenCode2Adapter.make(INSTANCE).pipe(
    Effect.provideService(OpenCode2Server.OpenCode2Server, makeStubServer(true)),
    Effect.provide(baseLayer),
    Effect.flatMap((adapter) =>
      adapter.planSelectionTransition({ current, target, sessionCapabilities: {} as never }),
    ),
  );

describe("planSelectionTransition local mode", () => {
  it.effect("restarts session when heretic toggles", () =>
    Effect.gen(function* () {
      const result = yield* runTransition(
        selection("local/model", [
          { id: "localHeretic", value: false },
          { id: "localOnline", value: false },
        ]),
        selection("local/model", [
          { id: "localHeretic", value: true },
          { id: "localOnline", value: false },
        ]),
      );
      assert.equal(result.type, "restart_session");
    }),
  );

  it.effect("restarts session when online toggles", () =>
    Effect.gen(function* () {
      const result = yield* runTransition(
        selection("local/model", [
          { id: "localHeretic", value: false },
          { id: "localOnline", value: false },
        ]),
        selection("local/model", [
          { id: "localHeretic", value: false },
          { id: "localOnline", value: true },
        ]),
      );
      assert.equal(result.type, "restart_session");
    }),
  );

  it.effect("applies on next turn when local mode is unchanged and model slug changes", () =>
    Effect.gen(function* () {
      const result = yield* runTransition(
        selection("local/model-a", [
          { id: "localHeretic", value: true },
          { id: "localOnline", value: true },
        ]),
        selection("local/model-b", [
          { id: "localHeretic", value: true },
          { id: "localOnline", value: true },
        ]),
      );
      assert.equal(result.type, "apply_on_next_turn");
    }),
  );

  it.effect("applies on next turn when a non-launcher toggles heretic", () =>
    Effect.gen(function* () {
      const result = yield* OpenCode2Adapter.make(INSTANCE).pipe(
        Effect.provideService(OpenCode2Server.OpenCode2Server, makeStubServer(false)),
        Effect.provide(baseLayer),
        Effect.flatMap((adapter) =>
          adapter.planSelectionTransition({
            current: selection("local/model", [
              { id: "localHeretic", value: false },
              { id: "localOnline", value: false },
            ]),
            target: selection("local/model", [
              { id: "localHeretic", value: true },
              { id: "localOnline", value: false },
            ]),
            sessionCapabilities: {} as never,
          }),
        ),
      );
      assert.equal(result.type, "apply_on_next_turn");
    }),
  );
});
