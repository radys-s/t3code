import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  type OrchestrationV2ProviderFailureClass,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  AUTO_WORKER_DRIVERS,
  ZEN_FREE_POOL,
  autoBenchPool,
  autoWorkerBenchPool,
} from "@t3tools/shared/autoModel";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

/** Failures that mean "this account has no room right now", besides the usage_limit class. */
export const CAPACITY_CODES: ReadonlySet<string> = new Set([
  "UNAVAILABLE",
  "RESOURCE_EXHAUSTED",
  "api_error_529",
  "overloaded_error",
  // OpenCode's code for any HTTP 429; without the usage_limit class the service is overloaded.
  "provider.rate-limit",
]);
/** A cancelled or unpaid Claude plan: its token still looks valid, but every turn fails. */
const LAPSED_PLAN_ERROR = /can.t use your Claude subscription/i;
/** The provider cannot serve the model at all: removed, or refused by the account's data policy. */
const UNROUTABLE_MODEL_ERROR =
  /\b0 endpoints out of\b|\bNo endpoints\b|\bModel (?:(?:is )?unavailable|is not available in your country)\b/i;
/** Neither heals within minutes, and each retry costs the orchestrator a failed worker. */
const UNROUTABLE_COOLDOWN_MS = 6 * 60 * 60_000;
/** A limit without a reported reset benches the instance this long. */
const LIMIT_COOLDOWN_MS = 30 * 60_000;
/** Zen's free allowance is daily and its limit error names no reset. */
const ZEN_FREE_COOLDOWN_MS = 6 * 60 * 60_000;
/** No capacity is usually short-lived. */
const CAPACITY_COOLDOWN_MS = 5 * 60_000;
/** A reported reset further out than this is treated as this. */
const MAX_COOLDOWN_MS = 7 * 24 * 60 * 60_000;

export interface WorkerFailureFacts {
  readonly errorClass?: OrchestrationV2ProviderFailureClass | null | undefined;
  readonly errorCode?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly resetAt?: string | null | undefined;
}

/**
 * Which pool of a worker that just failed stays benched, and until when. Null when the failure
 * is not about room: another attempt would fail the same way or is not worth a cooldown.
 */
export function workerBench(input: {
  readonly provider: ServerProvider;
  readonly model: string;
  readonly nowMs: number;
  readonly failure: WorkerFailureFacts;
}): { readonly untilMs: number; readonly pool: string } | null {
  const { provider, model, nowMs, failure } = input;
  if (!AUTO_WORKER_DRIVERS.has(provider.driver)) return null;
  const error = failure.error ?? "";
  const limited = failure.errorClass === "usage_limit" || LAPSED_PLAN_ERROR.test(error);
  if (!limited && !CAPACITY_CODES.has(failure.errorCode ?? "")) {
    return failure.errorCode === "provider.no-route" || UNROUTABLE_MODEL_ERROR.test(error)
      ? { untilMs: nowMs + UNROUTABLE_COOLDOWN_MS, pool: model }
      : null;
  }
  // No capacity stays with the model; a Claude limit can cover the whole login, orchestrators too.
  if (!limited) {
    return {
      untilMs: nowMs + CAPACITY_COOLDOWN_MS,
      pool: autoWorkerBenchPool(provider.driver, model, error),
    };
  }
  const resetMs = failure.resetAt ? Date.parse(failure.resetAt) : Number.NaN;
  // Without a spent window this is a rate limit, which is no reason to move the orchestrators.
  const pool =
    failure.errorClass !== "usage_limit" || exhaustedUsageWindow(provider, nowMs, model)
      ? autoBenchPool(provider, model, nowMs, Number.isFinite(resetMs) ? resetMs : undefined, error)
      : autoWorkerBenchPool(provider.driver, model, error);
  return {
    untilMs:
      Number.isFinite(resetMs) && resetMs > nowMs
        ? Math.min(resetMs, nowMs + MAX_COOLDOWN_MS)
        : nowMs + (pool === ZEN_FREE_POOL ? ZEN_FREE_COOLDOWN_MS : LIMIT_COOLDOWN_MS),
    pool,
  };
}

/**
 * Which pool of a delegated worker that just hit a limit stays benched, and until when, so the
 * next delegate_task from an Auto thread picks another worker. Null for other threads and other
 * failures.
 */
export function autoWorkerBench(input: {
  readonly shell: OrchestrationV2ThreadShell;
  readonly runId: RunId;
  readonly provider: ServerProvider | undefined;
  readonly model: string;
  readonly nowMs: number;
}): { readonly untilMs: number; readonly pool: string } | null {
  const { shell, provider, model, nowMs } = input;
  if (shell.latestRunId !== input.runId || !isDelegatedAppThread(shell) || provider === undefined) {
    return null;
  }
  return workerBench({
    provider,
    model,
    nowMs,
    failure: {
      errorClass: shell.lastErrorClass,
      errorCode: shell.lastErrorCode,
      error: shell.lastError,
      resetAt: shell.usageLimitResetAt,
    },
  });
}
