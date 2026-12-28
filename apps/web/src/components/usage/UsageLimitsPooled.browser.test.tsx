import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
} from "~/providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "session",
              label: "Session",
              kind: "session",
              usedPercent: 0,
              resetsAt: "2026-10-25T20:00:00.000Z",
            },
            { id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt },
          ],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Later", 40, "2026-10-25T18:10:00.000Z"),
              account("Personal", 60, "2026-10-25T18:01:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    // The fork's "Next reset" stat reads "+<points> <time>"; the chart's refill labels have no time.
    await expect.element(screen.getByText(/^\+60% /)).toBeVisible();
    await expect.element(screen.getByText(/^\+20% /)).not.toBeInTheDocument();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:10:00Z")} />,
    );
    await expect.element(screen.getByText(/^\+\d+% /)).not.toBeInTheDocument();
  });
});

function claude(instanceId: string, displayName: string, weeklyUsed: number, resetsAt: string) {
  return {
    ...managedChatGpt(instanceId, displayName),
    driver: ProviderDriverKind.make("claudeAgent"),
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "seven_day",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent: weeklyUsed,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  } satisfies ServerProvider;
}

describe("UsageLimitsPooled pooled quota", () => {
  it("adds the accounts into one pool and projects when it runs out", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              claude("claude_a", "Auto", 68, "2026-10-27T12:00:00.000Z"),
              claude("claude_b", "Auto B", 27, "2026-10-31T13:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByText("105%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("of 200%")).toBeVisible();
    await expect.element(screen.getByText("Pool empty")).toBeVisible();
    await expect.element(screen.getByText("Burn, window avg")).toBeVisible();
    await expect
      .element(
        screen.getByRole("img", { name: "Weekly: pooled quota left, recorded and projected" }),
      )
      .toBeVisible();
  });
});

it("charts Auto budgets as pools and keeps per-model budgets collapsed", async () => {
  const autoWindow = (id: string, label: string, usedPercent: number, modelIds?: string[]) => ({
    id,
    kind: "other" as const,
    label,
    usedPercent,
    ...(modelIds ? { modelIds } : {}),
  });
  const windows = [
    [
      { id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 35 },
      autoWindow("auto-budget-gemini", "Gemini · Auto budget today (2/10 turns)", 20),
    ],
    [autoWindow("auto-quota-gemini", "Gemini · out of quota", 100)],
    [
      autoWindow("auto-budget-third-party", "Free models · Auto budget today", 40),
      autoWindow("auto-budget-school/Qwen", "school/Qwen", 60, ["opencode/school/Qwen"]),
    ],
  ];
  const providers = ["Antigravity A", "Antigravity B", "OpenCode"].map((name, index) => ({
    ...managedChatGpt(`account_${index}`, name),
    driver: ProviderDriverKind.make(index === 2 ? "opencode" : "antigravity"),
    auth: { status: "authenticated" as const, email: `${index}@example.com` },
    usageLimits: { checkedAt, windows: windows[index]! },
  }));
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  const overview = screen
    .getByRole("heading", { name: "Subscriptions" })
    .element()
    .closest("section")!;
  for (const label of [
    "Antigravity A",
    "Antigravity B",
    "OpenCode",
    "Weekly",
    "Gemini · out of quota",
    "Free models · Auto budget today",
  ]) {
    expect(overview.textContent?.split(label)).toHaveLength(2);
  }
  expect(overview.textContent).not.toContain("school/Qwen");
  const perModel = screen
    .getByRole("heading", { name: "Auto budget per model" })
    .element()
    .closest("section")!;
  expect(perModel.textContent).toContain("school/Qwen");
  expect(perModel.querySelector("details")?.open).toBe(false);
  // The quota window joins the budget window's pool instead of opening its own card.
  const geminiCards = [...document.querySelectorAll("span")].filter(
    (span) => !overview.contains(span) && /^Gemini · /.test(span.textContent ?? ""),
  );
  expect(geminiCards).toHaveLength(1);
});

it("charts only Gemini quota for Antigravity and puts a free ChatGPT plan last", async () => {
  const window = (id: string, kind: "session" | "weekly", label: string) => ({
    id,
    kind,
    label,
    usedPercent: 10,
  });
  const providers: ServerProvider[] = [
    {
      ...managedChatGpt("codex", "Codex"),
      auth: { status: "authenticated", label: "ChatGPT Free Subscription" },
      usageLimits: { checkedAt, windows: [window("primary", "weekly", "Weekly")] },
    },
    {
      ...managedChatGpt("antigravity", "Antigravity A"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [
          window("gemini-5h", "session", "Session"),
          window("gemini-weekly", "weekly", "Weekly"),
          window("3p-5h", "session", "Claude and GPT session"),
          window("3p-weekly", "weekly", "Claude and GPT weekly"),
          {
            id: "auto-budget-gemini",
            kind: "other",
            label: "Gemini · Auto budget",
            usedPercent: 0,
          },
        ],
      },
    },
  ];
  const presentations = new Map([
    [
      EnvironmentId.make("desk"),
      { entry: { target: { label: "Desk" } }, serverConfig: { providers } },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
  );
  const charts = screen.getByRole("img", { name: /pooled quota left/ });
  await expect.element(charts.first()).toBeVisible();
  // Antigravity's Session and Weekly, then Codex's Weekly.
  expect(charts.elements()).toHaveLength(3);
  const headings = screen
    .getByRole("heading", { level: 2 })
    .elements()
    .map((heading) => heading.textContent);
  expect(headings).toEqual(["Subscriptions", "Antigravity", "Codex"]);
  // The hidden quotas stay readable in the Subscriptions row.
  await expect.element(screen.getByText("Claude and GPT weekly")).toBeVisible();
});

const now = Date.parse("2026-01-01T00:00:00.000Z");

function claudeAccount(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          resetsAt,
          windowDurationMins: 7 * 24 * 60,
        },
      ],
    },
  };
}

it.each([
  ["default account resets first", "2026-01-03T00:00:00.000Z", "2026-01-07T00:00:00.000Z"],
  ["second account resets first", "2026-01-07T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
])("popover badges match the model picker when the %s", async (_, defaultReset, secondReset) => {
  const providers = [
    claudeAccount("claudeAgent", 88, defaultReset),
    claudeAccount("claudeAgent_2", 0, secondReset),
  ];
  const entries = deriveProviderInstanceEntries(providers);
  const [defaultBadge, secondBadge] = entries.map((entry) =>
    resolveProviderInstanceInitials(entry, entries),
  );
  expect(defaultBadge).not.toBe(secondBadge);

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        now={now}
        presentations={
          new Map([
            [
              EnvironmentId.make("primary"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers } },
            ],
          ])
        }
      />
    </RegistryContext.Provider>,
  );

  const popoverBadge = async (segment: RegExp, left: string) => {
    await screen.getByRole("button", { name: segment }).first().hover();
    // The outgoing segment's panel stays mounted while the shared popover moves.
    const panel = () => page.getByRole("dialog").query()?.querySelector("[data-current]");
    await expect.poll(() => panel()?.textContent).toContain(left);
    return panel()?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  };
  expect({
    default: await popoverBadge(/12% left/, "12%"),
    second: await popoverBadge(/100% left/, "100%"),
  }).toEqual({ default: defaultBadge, second: secondBadge });
});
