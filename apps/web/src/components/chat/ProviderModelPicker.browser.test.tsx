import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

it("keeps the Auto rows in Favorites when the starred ones sit on a switched-off instance", async () => {
  const entries = deriveProviderInstanceEntries(
    ["claudeAuto", "claudeAutoW"].map((id) => ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: id !== "claudeAuto",
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "auto-high", name: "Auto High", isCustom: false, capabilities: {} },
        { slug: "auto-medium", name: "Auto Medium", isCustom: false, capabilities: {} },
        { slug: "auto-low", name: "Auto Low", isCustom: false, capabilities: {} },
        { slug: "auto-adaptive", name: "Auto Adaptive", isCustom: false, capabilities: {} },
      ],
      slashCommands: [],
      skills: [],
    })),
  );
  const [switchedOff, offered] = entries;
  const options = new Map(
    entries.map((entry) => [
      entry.instanceId,
      [
        { slug: "auto-high", name: "Auto High" },
        { slug: "auto-medium", name: "Auto Medium" },
        { slug: "auto-low", name: "Auto Low" },
        { slug: "auto-adaptive", name: "Auto Adaptive" },
      ],
    ]),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: ["auto-high", "auto-medium", "auto-low"].map((model) => ({
      provider: switchedOff!.instanceId,
      model,
    })),
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };

  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={offered!.instanceId}
      model="auto-high"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={options}
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /Auto High/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Auto Medium/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Auto Low/ })).toBeVisible();
});
