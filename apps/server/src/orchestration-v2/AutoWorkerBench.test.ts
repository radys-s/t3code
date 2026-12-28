import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ZEN_FREE_POOL } from "@t3tools/shared/autoModel";
import { describe, expect, it } from "vite-plus/test";

import { workerBench } from "./AutoWorkerBench.ts";

const opencode = {
  instanceId: "opencode",
  driver: ProviderDriverKind.make("opencode"),
  models: [],
  usageLimits: undefined,
} as unknown as ServerProvider;
const nowMs = Date.parse("2026-12-22T12:05:00.000Z");
const limit = (error: string) => ({ errorClass: "usage_limit" as const, error });

describe("workerBench", () => {
  it("benches Zen's free pool for six hours when its limit names no reset", () => {
    const bench = workerBench({
      provider: opencode,
      model: "opencode/deepseek-v4.1-flash-free",
      nowMs,
      failure: limit(
        "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
      ),
    });
    expect(bench).toEqual({ pool: ZEN_FREE_POOL, untilMs: nowMs + 6 * 60 * 60_000 });
  });

  it("keeps the half-hour bench for another free model's limit without a reset", () => {
    const model = "openrouter/recursive/flint-v1.1:free";
    const bench = workerBench({ provider: opencode, model, nowMs, failure: limit("Rate limited") });
    expect(bench).toEqual({ pool: model, untilMs: nowMs + 30 * 60_000 });
  });

  it("benches a model briefly when its service is overloaded", () => {
    const model = "openrouter/recursive/flint-v1.1:free";
    const bench = workerBench({
      provider: opencode,
      model,
      nowMs,
      // OpenCode types every HTTP 429 as a rate limit; the adapter tells an overload apart.
      failure: {
        errorClass: "provider_error",
        errorCode: "provider.rate-limit",
        error: "Provider returned error",
      },
    });
    expect(bench).toEqual({ pool: model, untilMs: nowMs + 5 * 60_000 });
  });

  it("follows a reported reset over the Zen default", () => {
    const resetAt = "2026-12-22T14:00:00.000Z";
    const bench = workerBench({
      provider: opencode,
      model: "opencode/deepseek-v4.1-flash-free",
      nowMs,
      failure: { ...limit("Free usage limit reached."), resetAt },
    });
    expect(bench?.untilMs).toBe(Date.parse(resetAt));
  });
});
