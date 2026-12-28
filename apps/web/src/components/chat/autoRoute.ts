import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId, type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  AUTO_DAILY_TURN_CAPS,
  AUTO_WINDOW_ID_PREFIX,
  autoQuotaPool,
  isAdaptiveAutoSelection,
  providerDailyCap,
  resolveAutoModelSelection,
} from "@t3tools/shared/autoModel";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { getTriggerDisplayModelName } from "./providerIconUtils";

/** What the `auto` model would run as right now, for labels such as "Auto · Opus 5.6 (B)". */
export interface AutoRoute {
  readonly driverKind: ProviderDriverKind;
  /** The concrete model and its account, such as "Opus 5.6 (B)". */
  readonly label: string;
}

/** Claude instances are named "Auto" (account A), "Auto B" or "ClaudeW": the trailing capital names the account. */
export function claudeAccountLetter(displayName: string): string {
  return /(?:\s|[a-z])([B-Z])$/.exec(displayName)?.[1] ?? "A";
}

/**
 * Estimates a route from client-visible usage. The server decides per message, using
 * additional state such as Antigravity quota-pool cooldowns and daily turn budgets.
 */
export function describeAutoRoute(input: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  /** `auto`, or a fixed-level `auto-low` / `auto-medium` / `auto-high`. */
  readonly model?: string;
  readonly options?: ModelSelection["options"];
  readonly now: number;
}): AutoRoute | null {
  const selection = {
    instanceId: ProviderInstanceId.make("auto"),
    model: input.model ?? "auto",
    ...(input.options ? { options: input.options } : {}),
  };
  if (isAdaptiveAutoSelection(selection)) return null;
  const budgets = new Map<string, number>();
  const blocked = new Set<string>();
  for (const entry of input.entries) {
    if (entry.driverKind !== "antigravity") continue;
    for (const window of entry.snapshot.usageLimits?.windows ?? []) {
      if (window.resetsAt && Date.parse(window.resetsAt) <= input.now) continue;
      for (const [pool, cap] of Object.entries(AUTO_DAILY_TURN_CAPS)) {
        const key = `${entry.instanceId}:${pool}`;
        if (window.id === `${AUTO_WINDOW_ID_PREFIX}quota-${pool}`) blocked.add(key);
        if (window.id === `${AUTO_WINDOW_ID_PREFIX}budget-${pool}`) {
          budgets.set(key, Math.round((window.usedPercent * cap) / 100));
        }
      }
    }
  }
  const resolution = resolveAutoModelSelection({
    selection,
    providers: input.entries.map((entry) => entry.snapshot),
    now: input.now,
    turnsToday: (id, pool) => budgets.get(`${id}:${pool}`) ?? 0,
    blocked: (id, _model, pool) => blocked.has(`${id}:${pool}`),
  });
  if (!resolution) return null;
  const entry = input.entries.find(
    (candidate) => candidate.instanceId === resolution.selection.instanceId,
  );
  const model = entry?.models.find((candidate) => candidate.slug === resolution.selection.model);
  if (!entry || !model) return null;
  // A login on a daily turn budget is only predictable once the server has sent that budget.
  if (
    entry.driverKind === "antigravity" &&
    providerDailyCap(entry.snapshot, model.slug) !== undefined &&
    !budgets.has(`${entry.instanceId}:${autoQuotaPool(entry.driverKind, model.slug)}`)
  )
    return null;
  const account =
    entry.driverKind === "claudeAgent" ? claudeAccountLetter(entry.displayName) : entry.displayName;
  return {
    driverKind: entry.driverKind,
    label: `${getTriggerDisplayModelName(model, entry.driverKind)} (${account})`,
  };
}
