import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineStatus } from "@t3tools/contracts/machineStatus";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { machineCapacity, type MachineCapacity } from "@t3tools/shared/machineCapacity";
import type { LimitAccount } from "@t3tools/shared/usageLimits";

import type { MachineEnvironment } from "../../state/machineStatus";
import { claudeAccountLetter } from "../chat/autoRoute";

// Three missed polls: the server is connected but no longer answering.
const STALE_AFTER_MS = 90_000;

export interface MachineChip {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  /** The host name, or the environment's label while nothing is known. */
  readonly name: string;
  readonly status: MachineStatus | null;
  readonly capacity: MachineCapacity | null;
  /** No status yet because the first answer is on its way, not because the machine is off. */
  readonly loading: boolean;
}

/** One chip per machine: environments that reach the same host share the first one's chip. */
export function machineChips(
  environments: ReadonlyArray<MachineEnvironment>,
  now: number,
): MachineChip[] {
  const chips: MachineChip[] = [];
  const hosts = new Set<string>();
  for (const { environmentId, label, status: reported, receivedAt, loading } of environments) {
    const status = reported !== null && now - receivedAt <= STALE_AFTER_MS ? reported : null;
    const key = status === null ? `environment:${environmentId}` : status.hostname.toLowerCase();
    if (hosts.has(key)) continue;
    hosts.add(key);
    chips.push({
      key,
      environmentId,
      environmentLabel: label,
      name: status?.hostname ?? label,
      status,
      capacity: status === null ? null : machineCapacity(status),
      loading: status === null && loading,
    });
  }
  return chips;
}

const GEMINI_CHIP = "G";

export interface AccountUsage {
  readonly key: string;
  /** Short chip label: the Claude account letter, or "G" for Gemini on Antigravity. */
  readonly label: string;
  /** Spoken name, such as "Claude W" or "Antigravity". */
  readonly name: string;
  /** Used percent of the 5-hour window. */
  readonly session: number | null;
  /** Used percent of the weekly window that covers every model. */
  readonly weekly: number | null;
}

/** The subscriptions with a 5-hour and a weekly window: Claude accounts by letter, then Antigravity. */
export function subscriptionUsage(accounts: ReadonlyArray<LimitAccount>): AccountUsage[] {
  return accounts
    .filter((account) => account.driver === "claudeAgent" || account.driver === "antigravity")
    .map((account) => {
      const antigravity = account.driver === "antigravity";
      const used = (kind: "session" | "weekly") =>
        account.limits.windows.find(
          (window) =>
            window.kind === kind &&
            (window.modelIds?.length ?? 0) === 0 &&
            // Claude's one-model weekly allowances are named `seven_day_<model>`.
            !window.id.startsWith("seven_day_") &&
            // Antigravity meters the Claude and GPT models it resells in `3p-` windows.
            (!antigravity || window.id.startsWith("gemini-")),
        )?.usedPercent ?? null;
      const letter = claudeAccountLetter(account.displayName ?? "");
      const provider = PROVIDER_DISPLAY_NAMES[account.driver] ?? account.driver;
      return {
        key: account.key,
        label: antigravity ? (letter === "A" ? GEMINI_CHIP : `${GEMINI_CHIP} ${letter}`) : letter,
        name: antigravity && letter === "A" ? provider : `${provider} ${letter}`,
        antigravity,
        session: used("session"),
        weekly: used("weekly"),
      };
    })
    .toSorted(
      (left, right) =>
        Number(left.antigravity) - Number(right.antigravity) ||
        left.label.localeCompare(right.label),
    )
    .map(({ antigravity: _antigravity, ...usage }) => usage);
}
