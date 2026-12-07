import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";

describe("resolveOpenCodeServerPassword", () => {
  it("uses the settings password when local settings and environment differ", () => {
    expect(
      OpenCodeRuntime.resolveOpenCodeServerPassword(
        {
          external: false,
          serverPassword: "settings-password",
          environment: { OPENCODE_SERVER_PASSWORD: "environment-password" },
        },
        {},
      ),
    ).toBe("settings-password");
  });

  it("does not send an inherited local password to an external server", () => {
    expect(
      OpenCodeRuntime.resolveOpenCodeServerPassword(
        { external: true, environment: { OPENCODE_SERVER_PASSWORD: "local-secret" } },
        { OPENCODE_SERVER_PASSWORD: "inherited-secret" },
      ),
    ).toBeUndefined();
  });
});

const NO_DATA_COLLECTION = {
  provider: { openrouter: { options: { extraBody: { provider: { data_collection: "deny" } } } } },
};

const resolveContent = (instance?: string, inherited?: string) =>
  OpenCodeRuntime.resolveOpenCodeConfigContent(
    instance === undefined ? {} : { OPENCODE_CONFIG_CONTENT: instance },
    inherited === undefined ? {} : { OPENCODE_CONFIG_CONTENT: inherited },
  );

describe("openRouterDataCollection", () => {
  it("is denied unless the instance's config allows it", () => {
    const dataCollection = (instance: string) =>
      OpenCodeRuntime.openRouterDataCollection({ OPENCODE_CONFIG_CONTENT: instance }, {});
    expect(dataCollection("{}")).toBe("deny");
    expect(
      dataCollection(
        JSON.stringify({
          provider: {
            openrouter: { options: { extraBody: { provider: { data_collection: "allow" } } } },
          },
        }),
      ),
    ).toBe("allow");
    // Content T3 cannot read may let OpenRouter keep requests, so it never counts as denied.
    expect(dataCollection("{ // jsonc\n}")).toBe("allow");
  });
});

describe("resolveOpenCodeConfigContent", () => {
  it("asks OpenRouter not to store or train on requests by default", () => {
    expect(JSON.parse(resolveContent())).toEqual(NO_DATA_COLLECTION);
  });

  it("merges the default under the instance's content, which wins over the inherited one", () => {
    expect(
      JSON.parse(
        resolveContent(
          '{"model":"x","provider":{"openrouter":{"options":{"apiKey":"k"}}}}',
          '{"model":"inherited"}',
        ),
      ),
    ).toEqual({
      model: "x",
      provider: {
        openrouter: {
          options: { apiKey: "k", extraBody: { provider: { data_collection: "deny" } } },
        },
      },
    });
    expect(JSON.parse(resolveContent(undefined, '{"model":"inherited"}'))).toEqual({
      ...NO_DATA_COLLECTION,
      model: "inherited",
    });
  });

  it("keeps a data_collection the instance sets", () => {
    const allow =
      '{"provider":{"openrouter":{"options":{"extraBody":{"provider":{"data_collection":"allow"}}}}}}';
    expect(JSON.parse(resolveContent(allow))).toEqual(JSON.parse(allow));
  });

  it("passes content that is not a JSON object through unchanged", () => {
    expect(resolveContent("{ // jsonc\n}")).toBe("{ // jsonc\n}");
    expect(resolveContent("[]")).toBe("[]");
  });
});

/** Starts a fake `opencode` that records one environment variable, and returns what it got. */
const startRecordingServer = (
  variable: string,
  environment: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-opencode-env-" });
    const binaryPath = path.join(tempDir, "opencode");
    const receivedPath = path.join(tempDir, "received");
    yield* fs.writeFileString(
      binaryPath,
      [
        "#!/bin/sh",
        `printf %s "$${variable}" > "${receivedPath}"`,
        'echo "opencode server listening on http://127.0.0.1:4096"',
        "",
      ].join("\n"),
    );
    yield* fs.chmod(binaryPath, 0o755);

    const server = yield* OpenCodeRuntime.OpenCodeRuntime.pipe(
      Effect.flatMap((runtime) =>
        runtime.startOpenCodeServerProcess({
          binaryPath,
          directory: tempDir,
          port: 4096,
          environment: { PATH: process.env.PATH, ...environment },
          verify: () => Effect.succeed("1.0.0"),
        }),
      ),
      Effect.provide(
        OpenCodeRuntime.layer.pipe(
          Layer.provide(
            Layer.succeed(
              OpenCodeServerLedger.OpenCodeServerLedger,
              OpenCodeServerLedger.OpenCodeServerLedger.of({
                track: () => Effect.succeed(Effect.void),
              }),
            ),
          ),
        ),
      ),
    );
    return { server, received: yield* fs.readFileString(receivedPath) };
  });

describe("startOpenCodeServerProcess", () => {
  it.effect("gives a server started without a configured password a generated one", () =>
    Effect.gen(function* () {
      const { server, received } = yield* startRecordingServer("OPENCODE_SERVER_PASSWORD", {
        OPENCODE_SERVER_PASSWORD: "",
      });

      expect(server.serverPassword).toMatch(/^[\w-]{43}$/);
      expect(received).toBe(server.serverPassword);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("starts the server with OpenRouter's data collection denied", () =>
    Effect.gen(function* () {
      const { received } = yield* startRecordingServer("OPENCODE_CONFIG_CONTENT", {});

      // The runner may inherit an OpenCode config of its own; the deny must still reach the server.
      expect(JSON.parse(received)).toMatchObject(NO_DATA_COLLECTION);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
