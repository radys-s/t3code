import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { autoModelOptionDescriptors } from "@t3tools/shared/autoModel";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { PortalContainerContext } from "../ui/portal-container";
import { ComposerEffortColumn, describeComposerEffort } from "./ComposerModelEffort";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("devin"),
    models,
    model: "fusion",
    modelOptions,
    onModelOptionsChange,
  };
}

function Column() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <div data-model-picker-effort>
        <ComposerEffortColumn traits={traits} />
      </div>
      <p role="status">{describeComposerEffort(traits, "bars", "sm").suffix}</p>
    </>
  );
}

it("draws an agent's reasoning as bars and keeps its mode out of the levels", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  const status = screen.getByRole("status");
  expect(status.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();
  await expect.element(status).toHaveTextContent("");

  const levels = screen.getByRole("radiogroup", { name: "Thinking" });
  await expect.element(levels.getByRole("radio")).toHaveLength(3);
  await expect.element(screen.getByRole("radio", { name: "Plan" })).not.toBeInTheDocument();

  // Up and Down walk from the levels through the option rows without opening their menus.
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  const speed = screen.getByRole("button", { name: "Speed: Standard" });
  await expect.element(speed).toHaveFocus();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("menuitemradio", { name: "Standard" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(speed).toHaveFocus();

  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");

  await userEvent.click(screen.getByRole("button", { name: "Session Mode: Bypass Permissions" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Plan" }));
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
});

it("moves between effort and option rows with arrow keys in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <Column />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    { router: false },
  );

  const medium = popoutWindow.document.querySelector<HTMLButtonElement>(
    '[role="radio"][aria-checked="true"]',
  );
  if (medium === null) throw new Error("expected checked Medium radio");
  medium.focus();
  expect(popoutWindow.document.activeElement).toBe(medium);

  const press = (key: string) =>
    act(async () => {
      const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
      popoutWindow.document.activeElement?.dispatchEvent(
        new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("Session Mode");

  await press("ArrowUp");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");
});

it("offers Swarm as a switch on an Auto row and sends it both ways", async () => {
  const sent: Array<ReadonlyArray<ProviderOptionSelection> | undefined> = [];
  function AutoColumn() {
    const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
    return (
      <div data-model-picker-effort>
        <ComposerEffortColumn
          traits={{
            provider: ProviderDriverKind.make("claudeAgent"),
            instanceId: ProviderInstanceId.make("claudeAuto"),
            models: [
              {
                slug: "auto-high",
                name: "Auto High",
                isCustom: false,
                capabilities: createModelCapabilities({
                  optionDescriptors: autoModelOptionDescriptors("auto-high"),
                }),
              },
            ],
            model: "auto-high",
            modelOptions: options,
            onModelOptionsChange: (next) => {
              sent.push(next);
              setOptions(next ?? []);
            },
          }}
        />
      </div>
    );
  }
  await using screen = await render(<AutoColumn />, { router: false });
  // Auto High also offers Super: strong models as workers.
  await expect.element(screen.getByRole("switch", { name: "Super" })).toBeInTheDocument();
  // Each switch says what it does, so nobody has to know the keywords.
  await expect.element(screen.getByText(/Up to 10 free workers/)).toBeVisible();
  await expect.element(screen.getByText(/strong models/)).toBeVisible();
  const swarm = screen.getByRole("switch", { name: "Swarm" });
  await expect.element(swarm).toHaveAttribute("aria-checked", "false");

  await userEvent.click(screen.getByText("Swarm"));
  await expect.element(swarm).toHaveAttribute("aria-checked", "true");
  await userEvent.click(screen.getByText("Swarm"));
  await expect.element(swarm).toHaveAttribute("aria-checked", "false");
  // Off is sent as false, so it also ends a swarm the thread got from "auto swarm" in a message.
  const swarmSent = sent.map((options) => options?.find((option) => option.id === "autoSwarm"));
  expect(swarmSent).toEqual([
    { id: "autoSwarm", value: true },
    { id: "autoSwarm", value: false },
  ]);
});

it("keeps Swarm editable when Auto Medium runs on a Gemini-only account", async () => {
  const sent: Array<ReadonlyArray<ProviderOptionSelection> | undefined> = [];
  await using screen = await render(
    <ComposerEffortColumn
      traits={{
        provider: ProviderDriverKind.make("antigravity"),
        instanceId: ProviderInstanceId.make("antigravity_2"),
        models: [
          {
            slug: "gemini-4-hydrogen",
            name: "Gemini",
            isCustom: false,
            capabilities: createModelCapabilities({ optionDescriptors: [] }),
          },
        ],
        model: "auto-medium",
        modelOptions: [],
        onModelOptionsChange: (options) => sent.push(options),
      }}
    />,
    { router: false },
  );
  expect(screen.getByRole("switch", { name: "Super" }).query()).toBeNull();
  await userEvent.click(screen.getByText("Swarm"));
  expect(sent).toEqual([[{ id: "autoSwarm", value: true }]]);
});
