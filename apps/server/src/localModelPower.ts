import type { LocalModelPowerInput } from "@t3tools/contracts";
import { LocalModelPowerError, LocalModelPowerResult } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { serveCommandArgv } from "@t3tools/provider-opencode/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProcessRunner from "./processRunner.ts";

import * as ServerSettingsService from "./serverSettings.ts";

const isPowerState = Schema.is(LocalModelPowerResult.fields.state);

const STATUS_TIMEOUT_MS = 10_000;
const POWER_TIMEOUT_MS = 90_000;

export class LocalModelPower extends Context.Service<
  LocalModelPower,
  {
    readonly run: (
      input: LocalModelPowerInput,
    ) => Effect.Effect<LocalModelPowerResult, LocalModelPowerError>;
  }
>()("t3/localModelPower") {}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const processRunner = yield* ProcessRunner.ProcessRunner;

  const run = Effect.fn("LocalModelPower.run")(function* (input: LocalModelPowerInput) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.catchTags({
        ServerSettingsError: (e) =>
          Effect.fail(
            new LocalModelPowerError({ message: `Failed to read server settings: ${e.message}` }),
          ),
      }),
    );
    const instance = settings.providerInstances?.[input.instanceId];
    const raw = (instance?.config as { serveCommand?: unknown } | null | undefined)?.serveCommand;
    const serveCommand = typeof raw === "string" ? raw.trim() : "";
    if (serveCommand.length === 0) {
      return yield* new LocalModelPowerError({
        message: "This model is not a local model (no serve command configured).",
      });
    }
    const [command, ...baseArgs] = serveCommandArgv(serveCommand);
    if (command === undefined) {
      return yield* new LocalModelPowerError({ message: "The serve command is empty." });
    }
    const args = [...baseArgs, "--server", input.action];
    const timeoutMs = input.action === "status" ? STATUS_TIMEOUT_MS : POWER_TIMEOUT_MS;
    const output = yield* processRunner
      .run({ command, args, timeout: timeoutMs, timeoutBehavior: "timedOutResult" })
      .pipe(
        Effect.mapError(
          (e) => new LocalModelPowerError({ message: `Failed to run local model: ${e.message}` }),
        ),
      );
    if (output.timedOut || output.code !== 0) {
      const stderr = output.stderr.trim();
      return yield* new LocalModelPowerError({
        message: stderr
          ? `Local model ${input.action} failed: ${stderr}`
          : `Local model ${input.action} failed.`,
      });
    }
    const state = output.stdout.trim();
    if (isPowerState(state)) {
      return { state };
    }
    return yield* new LocalModelPowerError({
      message: `Unknown local model output: ${state}`,
    });
  });

  return LocalModelPower.of({ run });
});

export const layer = Layer.effect(LocalModelPower, make);
