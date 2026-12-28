import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { describeAutoRoute } from "./autoRoute";

const now = Date.parse("2026-11-13T12:00:00.000Z");

function provider(
  id: string,
  displayName: string,
  driver: string,
  models: ReadonlyArray<{ slug: string; name: string }>,
  usedPercent: number,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-13T11:00:00.000Z",
    models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
    usageLimits: {
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent,
          resetsAt: "2026-11-13T15:00:00.000Z",
        },
      ],
    },
  } as unknown as ServerProvider;
}

const claudeModels = [
  { slug: "claude-fable-5-2", name: "Claude Fable 5.2" },
  { slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
  { slug: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
  { slug: "auto", name: "Auto" },
];

describe("describeAutoRoute", () => {
  it("does not predict Hydrogen without the server's quota state", () => {
    const entries = deriveProviderInstanceEntries([
      provider(
        "antigravity",
        "Antigravity A",
        "antigravity",
        [{ slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
        0,
      ),
    ]);
    expect(describeAutoRoute({ entries, model: "auto-medium", now })).toBeNull();
  });

  it("names Neon on a login that reports its weekly usage", () => {
    const paid = {
      ...provider(
        "antigravity",
        "Antigravity A",
        "antigravity",
        [{ slug: "gemini-4-neon", name: "Gemini 4 Neon" }],
        0,
      ),
      usageLimits: {
        checkedAt: new Date(now).toISOString(),
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: 5,
            resetsAt: new Date(now + 6 * 24 * 3600000).toISOString(),
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    };
    const entries = deriveProviderInstanceEntries([paid]);
    expect(describeAutoRoute({ entries, model: "auto-medium", now })).toMatchObject({
      driverKind: "antigravity",
      label: expect.stringMatching(/Neon \(Antigravity A\)$/),
    });
  });

  it("shows Antigravity B when A is cooling down", () => {
    const accounts = ["A", "B"].map((letter) => ({
      ...provider(
        `agy${letter}`,
        `Antigravity ${letter}`,
        "antigravity",
        [{ slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" }],
        0,
      ),
      usageLimits: {
        checkedAt: new Date(now).toISOString(),
        windows: [
          {
            id: letter === "A" ? "auto-quota-gemini" : "auto-budget-gemini",
            kind: "other" as const,
            label: "Gemini",
            usedPercent: letter === "A" ? 100 : 10,
            resetsAt: new Date(now + 3600000).toISOString(),
          },
        ],
      },
    }));
    const entries = deriveProviderInstanceEntries(accounts);
    expect(describeAutoRoute({ entries, model: "auto-medium", now })?.label).toContain(
      "Antigravity B",
    );
  });

  it("names the Claude model and account Auto would use", () => {
    const entries = deriveProviderInstanceEntries([
      provider("claudeAuto", "Auto", "claudeAgent", claudeModels, 95),
      provider("claudeAutoB", "Auto B", "claudeAgent", claudeModels, 10),
    ]);
    const medium = describeAutoRoute({ entries, now });
    expect(medium?.driverKind).toBe("claudeAgent");
    expect(medium?.label).toMatch(/^.*Opus 5\.6 \(B\)$/);

    const low = describeAutoRoute({ entries, options: [{ id: "effort", value: "low" }], now });
    expect(low?.label).toMatch(/Sonnet 5\.6 \(B\)$/);
  });

  it("names another provider when both Claude accounts are used up", () => {
    const entries = deriveProviderInstanceEntries([
      provider("claudeAuto", "Auto", "claudeAgent", claudeModels, 100),
      provider("claudeAutoB", "Auto B", "claudeAgent", claudeModels, 100),
      provider("codex", "Codex", "codex", [{ slug: "gpt-6.2-astra", name: "GPT-6.2 Astra" }], 0),
    ]);
    expect(describeAutoRoute({ entries, now })).toMatchObject({
      driverKind: "codex",
      label: expect.stringMatching(/6\.2 Astra \(Codex\)$/),
    });
  });
});
