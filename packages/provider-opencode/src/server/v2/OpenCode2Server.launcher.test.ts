import { it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { LocalMode } from "@t3tools/shared/localModel";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { describe, expect } from "vite-plus/test";

import { serveCommandArgv } from "../../settings.ts";
import * as OpenCodeRuntime from "../OpenCodeRuntime.ts";
import * as OpenCode2Client from "./OpenCode2ClientService.ts";
import * as OpenCode2Server from "./OpenCode2Server.ts";

type StartInput = Parameters<
  OpenCodeRuntime.OpenCodeRuntime["Service"]["startOpenCodeServerProcess"]
>[0];

const unused = () =>
  Effect.fail(
    new OpenCodeRuntime.OpenCodeRuntimeError({ operation: "unused", detail: "unused test method" }),
  );

const makeRuntime = Effect.gen(function* () {
  const starts = yield* Ref.make<ReadonlyArray<StartInput>>([]);
  const runtime: OpenCodeRuntime.OpenCodeRuntime["Service"] = {
    startOpenCodeServerProcess: (input) =>
      Effect.gen(function* () {
        const all = yield* Ref.updateAndGet(starts, (list) => [...list, input]);
        const url = `http://127.0.0.1:${4000 + all.length}`;
        yield* input.verify?.(url) ?? Effect.void;
        return {
          url,
          version: "2.5.1",
          isRunning: Effect.succeed(true),
          exitCode: Effect.never,
        };
      }),
    connectToOpenCodeServer: unused,
    runOpenCodeCommand: unused,
    createOpenCodeSdkClient: () => Effect.succeed({} as never),
    loadOpenCodeInventory: unused,
    loadOpenCodeSkills: unused,
  };
  return { runtime, starts };
});

const client = OpenCode2Client.OpenCode2Client.of({
  connect: () =>
    Effect.succeed({
      client: { server: { info: () => Effect.succeed({ version: "2.5.1" }) } },
    } as never),
});

const withLaunchedServer = <A, E>(
  use: (
    server: OpenCode2Server.OpenCode2Server["Service"],
    starts: Ref.Ref<ReadonlyArray<StartInput>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const { runtime, starts } = yield* makeRuntime;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* OpenCode2Server.make({
          binaryPath: "opencode",
          serverUrl: "",
          serverPassword: "",
          directory: "/host-cwd",
          environment: {},
          serveCommand: serveCommandArgv("lm"),
        });
        return yield* use(server, starts);
      }),
    ).pipe(
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, runtime),
      Effect.provideService(OpenCode2Client.OpenCode2Client, client),
      Effect.provide(NodeCrypto.layer),
    );
  });

describe("OpenCode2Server with a serve command", () => {
  it.effect("starts one server per project and shares it within a project", () =>
    withLaunchedServer((server, starts) =>
      Effect.gen(function* () {
        expect(server.perProject).toBe(true);
        const urlIn = (directory: string) =>
          server.withConnection((connection) => Effect.succeed(connection.url), {
            directory,
            mcpPort: 3773,
          });
        const first = yield* urlIn("/projects/a");
        const again = yield* urlIn("/projects/a");
        const other = yield* urlIn("/projects/b");
        expect(again).toBe(first);
        expect(other).not.toBe(first);
        const launched = yield* Ref.get(starts);
        expect(launched.map((start) => start.launcher)).toEqual([
          { argv: ["lm", "-m", "safe", "--offline"], projectDirectory: "/projects/a" },
          { argv: ["lm", "-m", "safe", "--offline"], projectDirectory: "/projects/b" },
        ]);
        expect(launched.map((start) => start.environment?.T3_MCP_PORT)).toEqual(["3773", "3773"]);
      }),
    ),
  );

  it.effect("passes the turn's Local mode to the launcher and keys servers by it", () =>
    withLaunchedServer((server, starts) =>
      Effect.gen(function* () {
        const urlIn = (localMode?: LocalMode) =>
          server.withConnection((connection) => Effect.succeed(connection.url), {
            directory: "/projects/a",
            ...(localMode === undefined ? {} : { localMode }),
          });
        const safeOffline = yield* urlIn();
        const hereticOnline = yield* urlIn({ heretic: true, online: true });
        expect(hereticOnline).not.toBe(safeOffline);
        const launched = yield* Ref.get(starts);
        expect(launched.map((start) => start.launcher?.argv)).toEqual([
          ["lm", "-m", "safe", "--offline"],
          ["lm", "-m", "heretic"],
        ]);
      }),
    ),
  );

  it.effect("counts as running only for a borrow that names no project", () =>
    withLaunchedServer((server, starts) =>
      Effect.gen(function* () {
        expect(yield* server.isRunning).toBe(false);
        yield* server.withConnection(() => Effect.void, { directory: "/projects/a" });
        expect(yield* server.isRunning).toBe(false);
        yield* server.withConnection(() => Effect.void);
        expect(yield* server.isRunning).toBe(true);
        expect((yield* Ref.get(starts)).length).toBe(2);
      }),
    ),
  );

  it.effect("starts a new server for a project once its old one is retired", () =>
    withLaunchedServer((server) =>
      Effect.gen(function* () {
        const target = { directory: "/projects/a" };
        const first = yield* server.withConnection(
          (connection) => Effect.as(connection.retire ?? Effect.void, connection.url),
          target,
        );
        const second = yield* server.withConnection(
          (connection) => Effect.succeed(connection.url),
          target,
        );
        expect(second).not.toBe(first);
      }),
    ),
  );

  it.effect("lets the launcher pick its default directory when none is given", () =>
    withLaunchedServer((server, starts) =>
      Effect.gen(function* () {
        yield* server.withConnection(() => Effect.void);
        const [start] = yield* Ref.get(starts);
        expect(start?.launcher).toEqual({ argv: ["lm", "-m", "safe", "--offline"] });
        expect(start?.environment?.T3_MCP_PORT).toBeUndefined();
      }),
    ),
  );
});

describe("openCodeServeCommand", () => {
  it("runs opencode serve without a launcher", () => {
    expect(
      OpenCodeRuntime.openCodeServeCommand({
        binaryPath: "/usr/bin/opencode",
        hostname: "127.0.0.1",
        port: 41234,
      }),
    ).toEqual({
      command: "/usr/bin/opencode",
      args: ["serve", "--hostname=127.0.0.1", "--port=41234"],
    });
  });

  it("appends --serve PORT and the project to the launcher argv", () => {
    expect(
      OpenCodeRuntime.openCodeServeCommand({
        binaryPath: "opencode",
        hostname: "127.0.0.1",
        port: 41234,
        launcher: { argv: ["lm", "-m", "heretic"], projectDirectory: "/projects/a" },
      }),
    ).toEqual({ command: "lm", args: ["-m", "heretic", "--serve", "41234", "/projects/a"] });
  });

  it("keeps the Local flags before --serve", () => {
    expect(
      OpenCodeRuntime.openCodeServeCommand({
        binaryPath: "opencode",
        hostname: "127.0.0.1",
        port: 41234,
        launcher: { argv: ["lm", "-m", "safe", "--offline"], projectDirectory: "/projects/a" },
      }),
    ).toEqual({
      command: "lm",
      args: ["-m", "safe", "--offline", "--serve", "41234", "/projects/a"],
    });
  });
});
