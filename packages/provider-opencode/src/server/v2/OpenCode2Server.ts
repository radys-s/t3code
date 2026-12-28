import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
// One OpenCode 2 process serves all directories; share it across instance threads.
import type { OpenCodeClient } from "@opencode/client/effect";
import { localLauncherArgs, type LocalMode } from "@t3tools/shared/localModel";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClientError from "effect/http/HttpClientError";

import * as OpenCodeRuntime from "../OpenCodeRuntime.ts";
import * as OpenCodeServerOwner from "../OpenCodeServerOwner.ts";
import * as OpenCode2Client from "./OpenCode2ClientService.ts";

const INFO_TIMEOUT_MS = 5_000;

export interface OpenCode2Connection extends OpenCode2Client.OpenCode2Api {
  readonly url: string;
  readonly version: string;
  readonly external: boolean;
  /** What a server T3 started inherits. An external one has its own. */
  readonly environment: NodeJS.ProcessEnv;
  /** Only owned processes have an authoritative lifetime signal. */
  readonly processExit?: Effect.Effect<void>;
  /** Ends an owned process once its borrowers let go, and lends it to no one else. */
  readonly retire?: Effect.Effect<void>;
}

/** Only a launcher server cares: it serves one project and must be told T3's MCP port. */
export interface OpenCode2ConnectionTarget {
  readonly directory?: string;
  readonly mcpPort?: number;
  /** The Local switches the turn runs with; a launcher starts one server per mode. */
  readonly localMode?: LocalMode;
}

export class OpenCode2Server extends Context.Service<
  OpenCode2Server,
  {
    readonly withConnection: <A, E, R>(
      use: (connection: OpenCode2Connection) => Effect.Effect<A, E, R>,
      target?: OpenCode2ConnectionTarget,
    ) => Effect.Effect<A, E | OpenCodeRuntime.OpenCodeRuntimeError, R>;
    /** Drops a configured server's verified connection, so the next use reads its version again. */
    readonly forget: Effect.Effect<void>;
    /** Stops an owned server no one is borrowing; a configured server is not T3's to stop. */
    readonly closeIdle: Effect.Effect<void>;
    /** Whether a borrow would reuse a server instead of starting one. */
    readonly isRunning: Effect.Effect<boolean>;
    /** Each newly verified connection; borrowing a running server publishes nothing. */
    readonly connections: Stream.Stream<OpenCode2Connection>;
    /** True when each project directory gets its own server. */
    readonly perProject: boolean;
  }
>()("@t3tools/provider-opencode/server/v2/OpenCode2Server") {}

/**
 * OpenCode 2 always requires one and prints a generated one to stdout
 * otherwise, so T3 supplies its own and keeps it in memory.
 */
const generatePassword = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(32);
  return Redacted.make(Base64Url.encode(bytes), { label: "OPENCODE_PASSWORD" });
});

const decodeInlineConfig = Schema.decodeOption(fromLenientJson(Schema.Unknown));

/** OPENCODE_PASSWORD overrides OPENCODE_SERVER_PASSWORD; drop the inherited 1.x variable. */
const serverEnvironment = (
  environment: NodeJS.ProcessEnv,
  password: Redacted.Redacted,
  disableBackgroundCompaction: boolean,
): NodeJS.ProcessEnv => {
  const { OPENCODE_SERVER_PASSWORD: _inherited, ...rest } = environment;
  const env: NodeJS.ProcessEnv = { ...rest, OPENCODE_PASSWORD: Redacted.value(password) };
  // OpenCode 2.3.1+ precomputes by default. When enabled, leave its own config
  // (including explicit opt-outs) alone. Never replace unrecognized inline config.
  if (disableBackgroundCompaction) {
    const config = Option.getOrUndefined(decodeInlineConfig(env.OPENCODE_CONFIG_CONTENT ?? "{}"));
    if (
      P.isReadonlyObject(config) &&
      (config.compaction === undefined || P.isReadonlyObject(config.compaction))
    ) {
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        ...config,
        compaction: { ...config.compaction, background: false },
      });
    }
  }
  return env;
};

export const httpFailureOf = (cause: unknown): HttpClientError.HttpClientError | undefined => {
  if (HttpClientError.isHttpClientError(cause)) return cause;
  if (
    P.isTagged(cause, "ClientError") &&
    P.hasProperty(cause, "cause") &&
    HttpClientError.isHttpClientError(cause.cause)
  ) {
    return cause.cause;
  }
  return undefined;
};

// Empty 401s still reject passwords; undecodable 2xx may be 1.x HTML, not OpenCode 2.
const describeInfoFailure = (cause: unknown) => {
  const failure = httpFailureOf(cause);
  if (failure?.reason._tag === "TransportError") {
    return "Could not reach the OpenCode server.";
  }
  const status = failure?.response?.status;
  if (status === 401) return "The OpenCode server rejected the server password.";
  if (status !== undefined && (status < 200 || status >= 300)) {
    return `The OpenCode server returned HTTP ${status}.`;
  }
  return "The server is not an OpenCode 2 server.";
};

/** Only server info proves readiness; keep credential-bearing failure details out of client text. */
const verifyServer = (client: OpenCodeClient, environment?: NodeJS.ProcessEnv) =>
  client.server.info().pipe(
    Effect.timeoutOrElse({
      duration: resolveProviderProbeTimeoutMs("opencode", INFO_TIMEOUT_MS, environment),
      orElse: () =>
        Effect.fail(
          new OpenCodeRuntime.OpenCodeRuntimeError({
            operation: "server.info",
            detail: "Timed out waiting for the OpenCode server.",
          }),
        ),
    }),
    Effect.catchTags({
      UnauthorizedError: (cause) =>
        Effect.fail(
          new OpenCodeRuntime.OpenCodeRuntimeError({
            operation: "server.info",
            detail: "The OpenCode server rejected the server password.",
            cause,
          }),
        ),
    }),
    Effect.mapError((cause) =>
      OpenCodeRuntime.isOpenCodeRuntimeError(cause)
        ? cause
        : new OpenCodeRuntime.OpenCodeRuntimeError({
            operation: "server.info",
            detail: describeInfoFailure(cause),
            cause,
          }),
    ),
    Effect.map((info) => info.version),
  );

export const make = Effect.fn("OpenCode2Server.make")(function* (input: {
  readonly binaryPath: string;
  readonly serverUrl: string;
  readonly serverPassword: string;
  readonly directory: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly disableBackgroundCompaction?: Effect.Effect<boolean>;
  /** Argv of a command that runs `opencode serve` itself; empty spawns OpenCode directly. */
  readonly serveCommand?: ReadonlyArray<string>;
}) {
  const opencode = yield* OpenCode2Client.OpenCode2Client;
  const connectTo = Effect.fn("OpenCode2Server.connectTo")(function* (
    url: string,
    password: Redacted.Redacted,
    external: boolean,
  ) {
    const api = yield* opencode.connect({ baseUrl: url, password });
    const version = yield* verifyServer(api.client, input.environment);
    return {
      ...api,
      url,
      version,
      external,
      environment: input.environment,
    } satisfies OpenCode2Connection;
  });
  let latest: OpenCode2Connection | undefined;
  const verified = yield* Effect.acquireRelease(
    PubSub.unbounded<OpenCode2Connection>(),
    PubSub.shutdown,
  );
  const connections = Stream.fromPubSub(verified);
  const remember = (connection: OpenCode2Connection) =>
    Effect.suspend(() => {
      latest = connection;
      return PubSub.publish(verified, connection);
    }).pipe(Effect.as(connection.version));

  const serverUrl = input.serverUrl.trim();
  if (serverUrl.length > 0) {
    const connect = connectTo(serverUrl, Redacted.make(input.serverPassword), true).pipe(
      Effect.tap(remember),
    );
    return OpenCode2Server.of({
      withConnection: Effect.fn("OpenCode2Server.withConnection")(function (use) {
        return Effect.suspend(() => (latest === undefined ? connect : Effect.succeed(latest))).pipe(
          Effect.flatMap(use),
        );
      }),
      forget: Effect.sync(() => {
        latest = undefined;
      }),
      closeIdle: Effect.void,
      isRunning: Effect.succeed(true),
      connections,
      perProject: false,
    });
  }

  const password = yield* generatePassword;
  const spawnEnvironment = Effect.map(
    input.disableBackgroundCompaction ?? Effect.succeed(false),
    (disable) => serverEnvironment(input.environment, password, disable),
  );
  if (input.serveCommand !== undefined && input.serveCommand.length > 0) {
    const launched = new Map<string, OpenCode2Connection>();
    return yield* makeLaunched({
      argv: input.serveCommand,
      binaryPath: input.binaryPath,
      environment: spawnEnvironment,
      verify: (url) =>
        connectTo(url, password, false).pipe(
          Effect.tap((connection) => Effect.sync(() => launched.set(url, connection))),
          Effect.flatMap(remember),
        ),
      connected: (url) => launched.get(url),
      connections,
    });
  }
  const owner = yield* OpenCodeServerOwner.make({
    binaryPath: input.binaryPath,
    directory: input.directory,
    environment: spawnEnvironment,
    verify: (url) => connectTo(url, password, false).pipe(Effect.flatMap(remember)),
  });
  return OpenCode2Server.of({
    withConnection: Effect.fn("OpenCode2Server.withConnection")(function (use) {
      return owner.withServer((server) =>
        latest?.url === server.url
          ? use({
              ...latest,
              processExit: server.exitCode.pipe(Effect.asVoid),
              retire: owner.retire(server),
            })
          : Effect.die(new Error("OpenCode 2 server was lent before verification.")),
      );
    }),
    forget: Effect.void,
    closeIdle: owner.closeIdle,
    isRunning: owner.isRunning,
    connections,
    perProject: false,
  });
});

/**
 * One server per project directory and Local mode: a launcher such as a sandbox mounts only the
 * project it was started in, and its mode switches are fixed when it starts.
 */
const makeLaunched = Effect.fn("OpenCode2Server.makeLaunched")(function* (input: {
  readonly argv: ReadonlyArray<string>;
  readonly binaryPath: string;
  readonly environment: Effect.Effect<NodeJS.ProcessEnv>;
  readonly verify: (url: string) => Effect.Effect<string, OpenCodeRuntime.OpenCodeRuntimeError>;
  readonly connected: (url: string) => OpenCode2Connection | undefined;
  readonly connections: Stream.Stream<OpenCode2Connection>;
}) {
  const scope = yield* Effect.scope;
  const runtime = yield* OpenCodeRuntime.OpenCodeRuntime;
  const lock = yield* Semaphore.make(1);
  const owners = new Map<string, OpenCodeServerOwner.OpenCodeServerOwner["Service"]>();
  let mcpPort: number | undefined;
  const defaultMode: LocalMode = { heretic: false, online: false };
  const ownerKey = (directory: string | undefined, mode: LocalMode) =>
    `${directory ?? ""}\u0000${mode.heretic ? "heretic" : "safe"}\u0000${mode.online ? "online" : "offline"}`;
  const ownerFor = (directory: string | undefined, mode: LocalMode) =>
    lock.withPermit(
      Effect.suspend(() => {
        const key = ownerKey(directory, mode);
        const existing = owners.get(key);
        if (existing !== undefined) return Effect.succeed(existing);
        return OpenCodeServerOwner.make({
          binaryPath: input.binaryPath,
          directory: directory ?? "",
          environment: Effect.map(input.environment, (environment) =>
            mcpPort === undefined ? environment : { ...environment, T3_MCP_PORT: String(mcpPort) },
          ),
          verify: input.verify,
          launcher: {
            argv: [...input.argv, ...localLauncherArgs(mode)],
            ...(directory !== undefined ? { projectDirectory: directory } : {}),
          },
        }).pipe(
          Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, runtime),
          Scope.provide(scope),
          Effect.tap((owner) => Effect.sync(() => owners.set(key, owner))),
        );
      }),
    );
  return OpenCode2Server.of({
    withConnection: Effect.fn("OpenCode2Server.withConnection")(function* (use, target) {
      if (target?.mcpPort !== undefined) mcpPort = target.mcpPort;
      const owner = yield* ownerFor(target?.directory, target?.localMode ?? defaultMode);
      return yield* owner.withServer((server) => {
        const connection = input.connected(server.url);
        return connection === undefined
          ? Effect.die(new Error("OpenCode 2 server was lent before verification."))
          : use({
              ...connection,
              processExit: server.exitCode.pipe(Effect.asVoid),
              retire: owner.retire(server),
            });
      });
    }),
    forget: Effect.void,
    closeIdle: Effect.suspend(() =>
      Effect.forEach(owners.values(), (owner) => owner.closeIdle, { discard: true }),
    ),
    // The callers that ask borrow without a target, so a project's own server does not count.
    isRunning: Effect.suspend(
      () => owners.get(ownerKey(undefined, defaultMode))?.isRunning ?? Effect.succeed(false),
    ),
    connections: input.connections,
    perProject: true,
  });
});
