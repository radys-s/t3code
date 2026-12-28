import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Layer from "effect/Layer";

import * as LocalModelPower from "./localModelPower.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ServerSettingsService from "./serverSettings.ts";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const instanceId = ProviderInstanceId.make("local-lm");

const providerInstances = {
  [instanceId]: {
    driver: "opencode",
    config: {
      serveCommand: "lm --host 127.0.0.1",
    },
  },
} as const;

const runResult = (code: number, stdout = "", stderr = "") => ({
  stdout,
  stderr,
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const runWith = (
  run: (
    input: ProcessRunner.ProcessRunInput,
  ) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>,
) =>
  LocalModelPower.layer.pipe(
    Layer.provide(
      Layer.succeed(ProcessRunner.ProcessRunner, ProcessRunner.ProcessRunner.of({ run })),
    ),
    Layer.provide(
      ServerSettingsService.layerTest({
        providerInstances,
      }),
    ),
  );

it.effect("maps a running status", () => {
  let input: ProcessRunner.ProcessRunInput | undefined;
  const layer = runWith((i) => {
    input = i;
    return Effect.succeed(runResult(0, "running\n"));
  });
  return Effect.gen(function* () {
    const svc = yield* LocalModelPower.LocalModelPower;
    const out = yield* svc.run({ instanceId, action: "status" });
    assert.deepStrictEqual(out, { state: "running" });
    assert.strictEqual(input?.command, "lm");
    assert.deepStrictEqual(input?.args, ["--host", "127.0.0.1", "--server", "status"]);
    assert.strictEqual(input?.timeout, 10_000);
  }).pipe(Effect.provide(layer));
});

it.effect("passes --server on with the 90 second timeout", () => {
  let input: ProcessRunner.ProcessRunInput | undefined;
  const layer = runWith((i) => {
    input = i;
    return Effect.succeed(runResult(0, "running"));
  });
  return Effect.gen(function* () {
    const svc = yield* LocalModelPower.LocalModelPower;
    const out = yield* svc.run({ instanceId, action: "on" });
    assert.deepStrictEqual(out, { state: "running" });
    assert.deepStrictEqual(input?.args, ["--host", "127.0.0.1", "--server", "on"]);
    assert.strictEqual(input?.timeout, 90_000);
  }).pipe(Effect.provide(layer));
});

it.effect("fails for an instance without a serve command", () => {
  const layer = runWith(() => Effect.die("should not run"));
  return Effect.gen(function* () {
    const svc = yield* LocalModelPower.LocalModelPower;
    const error = yield* svc
      .run({ instanceId: ProviderInstanceId.make("other"), action: "status" })
      .pipe(
        Effect.match({
          onFailure: (e) => e,
          onSuccess: () => assert.fail("Expected the run to fail."),
        }),
      );
    assert.strictEqual(error._tag, "LocalModelPowerError");
  }).pipe(Effect.provide(layer));
});

it.effect("fails a failed start with stderr in the message", () => {
  const layer = runWith(() => Effect.succeed(runResult(1, "", "port in use")));
  return Effect.gen(function* () {
    const svc = yield* LocalModelPower.LocalModelPower;
    const error = yield* svc.run({ instanceId, action: "on" }).pipe(
      Effect.match({
        onFailure: (e) => e,
        onSuccess: () => assert.fail("Expected the run to fail."),
      }),
    );
    assert.strictEqual(error._tag, "LocalModelPowerError");
    assert.include(error.message, "port in use");
  }).pipe(Effect.provide(layer));
});

it.effect("fails on unknown output", () => {
  const layer = runWith(() => Effect.succeed(runResult(0, "something else")));
  return Effect.gen(function* () {
    const svc = yield* LocalModelPower.LocalModelPower;
    const error = yield* svc.run({ instanceId, action: "status" }).pipe(
      Effect.match({
        onFailure: (e) => e,
        onSuccess: () => assert.fail("Expected the run to fail."),
      }),
    );
    assert.strictEqual(error._tag, "LocalModelPowerError");
  }).pipe(Effect.provide(layer));
});
