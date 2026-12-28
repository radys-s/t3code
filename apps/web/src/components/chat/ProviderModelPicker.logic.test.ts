import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { autoLevelsFirst, withPinnedAutoLevels } from "./ProviderModelPicker.logic";

const claude = ProviderDriverKind.make("claudeAgent");
const opus = { slug: "claude-opus-5-5", name: "Claude Opus 5.5", shortName: "Opus 5.5" };

describe("withPinnedAutoLevels", () => {
  const id = (value: string) => ProviderInstanceId.make(value);
  const autoRows = ["auto-low", "auto-medium", "auto-high", "auto-adaptive"].map((slug) => ({
    slug,
  }));
  const entries = [
    { instanceId: id("codex"), driverKind: ProviderDriverKind.make("codex") },
    { instanceId: id("claudeAgent"), driverKind: claude },
    { instanceId: id("claudeAgent_2"), driverKind: claude },
  ];
  const options = new Map([
    [id("codex"), [{ slug: "gpt-6-luna" }]],
    [id("claudeAgent"), [...autoRows, opus]],
    [id("claudeAgent_2"), [...autoRows, opus]],
  ]);
  const saved = [{ provider: id("codex"), model: "gpt-6-luna" }];
  const offered = () => true;

  it("pins the first Claude instance's Auto levels above saved favorites", () => {
    expect(withPinnedAutoLevels(saved, entries, options, offered)).toEqual([
      { provider: "claudeAgent", model: "auto-adaptive" },
      { provider: "claudeAgent", model: "auto-high" },
      { provider: "claudeAgent", model: "auto-medium" },
      { provider: "claudeAgent", model: "auto-low" },
      ...saved,
    ]);
  });

  it("keeps the user's own choice once any Auto level is starred", () => {
    const own = [{ provider: id("claudeAgent_2"), model: "auto-low" }, ...saved];
    expect(withPinnedAutoLevels(own, entries, options, offered)).toBe(own);
  });

  it("pins Adaptive for a Codex-only environment", () => {
    expect(
      withPinnedAutoLevels(
        saved,
        entries.slice(0, 1),
        new Map([[id("codex"), autoRows]]),
        offered,
      )[0],
    ).toEqual({ provider: "codex", model: "auto-adaptive" });
  });

  it("pins the Auto levels again when the starred ones sit on an instance the picker no longer offers", () => {
    const own = [
      { provider: id("claudeAgent"), model: "auto-high" },
      { provider: id("claudeAgent"), model: "auto-low" },
      ...saved,
    ];
    const everyoneListsAuto = new Map([...options, [id("codex"), autoRows]]);
    const pinned = withPinnedAutoLevels(
      own,
      entries,
      everyoneListsAuto,
      (entry) => entry.instanceId !== "claudeAgent",
    );
    expect(pinned.slice(0, 4)).toEqual([
      { provider: "claudeAgent_2", model: "auto-adaptive" },
      { provider: "claudeAgent_2", model: "auto-high" },
      { provider: "claudeAgent_2", model: "auto-medium" },
      { provider: "claudeAgent_2", model: "auto-low" },
    ]);
    expect(pinned.slice(4)).toEqual(own);
  });

  it("never pins from an instance the picker does not offer", () => {
    expect(
      withPinnedAutoLevels(
        saved,
        entries,
        options,
        (entry) => entry.instanceId !== "claudeAgent",
      )[0],
    ).toEqual({ provider: "claudeAgent_2", model: "auto-adaptive" });
    expect(withPinnedAutoLevels(saved, entries, options, () => false)).toBe(saved);
  });

  it("changes nothing when no provider lists the Auto levels", () => {
    expect(withPinnedAutoLevels(saved, entries.slice(0, 1), options, offered)).toBe(saved);
  });
});

describe("autoLevelsFirst", () => {
  it("puts Auto High, Medium and Low ahead of other favorites, keeping the rest in order", () => {
    const items = ["gpt-6-luna", "auto-low", "grok-4.7", "auto-high", "auto-medium"].map(
      (slug) => ({
        slug,
      }),
    );
    expect(autoLevelsFirst(items).map((item) => item.slug)).toEqual([
      "auto-high",
      "auto-medium",
      "auto-low",
      "gpt-6-luna",
      "grok-4.7",
    ]);
  });

  it("places Local rows after the Auto block and before plain models", () => {
    const items = [
      { slug: "gpt-6-luna" },
      { slug: "local-llama-3" },
      { slug: "auto-low" },
      { slug: "local-qwen-2.5" },
      { slug: "grok-4.7" },
      { slug: "auto-high" },
      { slug: "auto-medium" },
    ];
    const isLocal = (item: { slug: string }) => item.slug.startsWith("local-");
    expect(autoLevelsFirst(items, isLocal).map((item) => item.slug)).toEqual([
      "auto-high",
      "auto-medium",
      "auto-low",
      "local-llama-3",
      "local-qwen-2.5",
      "gpt-6-luna",
      "grok-4.7",
    ]);
  });

  it("puts Local rows first when no Auto models are present", () => {
    const items = [{ slug: "gpt-6-luna" }, { slug: "local-llama-3" }, { slug: "grok-4.7" }];
    const isLocal = (item: { slug: string }) => item.slug.startsWith("local-");
    expect(autoLevelsFirst(items, isLocal).map((item) => item.slug)).toEqual([
      "local-llama-3",
      "gpt-6-luna",
      "grok-4.7",
    ]);
  });

  it("keeps plain order when no isLocal predicate is given", () => {
    const items = [{ slug: "local-llama-3" }, { slug: "gpt-6-luna" }, { slug: "auto-low" }];
    expect(autoLevelsFirst(items).map((item) => item.slug)).toEqual([
      "auto-low",
      "local-llama-3",
      "gpt-6-luna",
    ]);
  });
});
