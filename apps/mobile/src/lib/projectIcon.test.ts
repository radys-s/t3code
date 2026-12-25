import type { ProjectIconOverride } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectAutoColor, resolveProjectChipIcon } from "./projectIcon";

const project = (title: string, projectIcon?: ProjectIconOverride) => ({
  title,
  workspaceRoot: `/work/${title}`,
  projectIcon,
});

describe("resolveProjectChipIcon", () => {
  const favicon = () => "https://env.example/favicon.png";
  const noFavicon = () => null;

  it("shows the chat bubble for unknown threads and the no-project folder", () => {
    expect(resolveProjectChipIcon(null, "/scratch", favicon)).toBeNull();
    expect(resolveProjectChipIcon(project("scratch"), "/work/scratch", favicon)).toBeNull();
  });

  it("prefers a custom icon over the favicon", () => {
    expect(
      resolveProjectChipIcon(
        project("t3code", { kind: "monogram", text: "Q7", color: "violet" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "monogram", text: "Q7", color: "violet" });
    expect(
      resolveProjectChipIcon(project("t3code", { kind: "emoji", emoji: "🚀" }), null, favicon),
    ).toEqual({ kind: "emoji", emoji: "🚀" });
    expect(
      resolveProjectChipIcon(
        project("lucide proj", { kind: "lucide", name: "rocket", color: "emerald" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "folder", color: "emerald" });
  });

  it("uses the favicon, then a folder in the title's color", () => {
    expect(resolveProjectChipIcon(project("t3code"), null, favicon)).toEqual({
      kind: "favicon",
      uri: "https://env.example/favicon.png",
    });
    expect(resolveProjectChipIcon(project("Auto Monogram"), null, noFavicon)).toEqual({
      kind: "folder",
      color: "lime",
    });
    expect(
      resolveProjectChipIcon(
        project("t3code"),
        null,
        () => "https://env.example/api/assets/project-favicon-missing",
      ),
    ).toEqual({ kind: "folder", color: "teal" });
  });
});

describe("projectAutoColor", () => {
  it("matches desktop's deriveProjectIdentity", () => {
    const desktop = [
      ["t3code", "teal"],
      ["Auto Monogram", "lime"],
      ["blitzdiff", "pink"],
      ["uoalbumdotclub", "gray"],
      ["  Tagium  ", "lime"],
      ["Café Ünïcode", "fuchsia"],
      ["web2 app", "emerald"],
      ["健康顾问", "yellow"],
    ] as const;
    for (const [title, color] of desktop) {
      expect(projectAutoColor(title)).toBe(color);
    }
  });
});
