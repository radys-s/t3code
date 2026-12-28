import { NodeId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  DELEGATED_COMPLETION_BATCH_TIMEOUT_MS,
  shouldHoldDelegatedCompletionBatch,
} from "./Orchestrator.ts";

const parentRunId = RunId.make("run:parent-1");
const otherRunId = RunId.make("run:parent-2");

const autoSelection = {
  instanceId: ProviderInstanceId.make("claudeAuto"),
  model: "claude-opus-5-6",
  options: [{ id: "auto", value: "medium" }],
};

const manualSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "medium" }],
};

const subagent = (
  id: string,
  status: "pending" | "running" | "waiting" | "completed" | "failed" | "interrupted",
  overrides?: {
    readonly runId?: RunId | null;
    readonly origin?: "app_owned" | "provider_native";
    readonly disposed?: boolean;
  },
) => ({
  id: NodeId.make(id),
  origin: overrides?.origin ?? ("app_owned" as const),
  runId: overrides?.runId === undefined ? parentRunId : overrides.runId,
  status,
  completionDelivery: overrides?.disposed
    ? { state: "disposed" as const, observedByRunId: null }
    : undefined,
});

describe("shouldHoldDelegatedCompletionBatch", () => {
  it("uses a 90s straggler timeout", () => {
    expect(DELEGATED_COMPLETION_BATCH_TIMEOUT_MS).toBe(90_000);
  });

  it("never holds wakes for non-Auto threads", () => {
    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: manualSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1")],
        subagents: [subagent("task-1", "completed"), subagent("task-2", "running")],
      }),
    ).toBe(false);
  });

  it("holds Auto wakes while another sibling in the same parent run is pending or running", () => {
    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: autoSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1")],
        subagents: [
          subagent("task-1", "completed"),
          subagent("task-2", "running"),
          subagent("task-3", "pending"),
        ],
      }),
    ).toBe(true);
  });

  it("releases immediately once all siblings in the same parent run have finished", () => {
    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: autoSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1"), NodeId.make("task-2")],
        subagents: [
          subagent("task-1", "completed"),
          subagent("task-2", "completed"),
          subagent("task-other-run", "running", { runId: otherRunId }),
          subagent("task-disposed", "running", { disposed: true }),
          subagent("task-native", "running", { origin: "provider_native" }),
        ],
      }),
    ).toBe(false);
  });

  it("releases immediately when any delivered task in the batch failed or was interrupted", () => {
    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: autoSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1"), NodeId.make("task-2")],
        subagents: [
          subagent("task-1", "completed"),
          subagent("task-2", "failed"),
          subagent("task-3", "running"),
        ],
      }),
    ).toBe(false);

    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: autoSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1")],
        subagents: [subagent("task-1", "interrupted"), subagent("task-2", "running")],
      }),
    ).toBe(false);
  });

  it("releases immediately when a sibling is waiting on a question or approval", () => {
    expect(
      shouldHoldDelegatedCompletionBatch({
        modelSelection: autoSelection,
        parentRunId,
        deliveryTaskIds: [NodeId.make("task-1")],
        subagents: [subagent("task-1", "completed"), subagent("task-2", "waiting")],
      }),
    ).toBe(false);
  });
});
