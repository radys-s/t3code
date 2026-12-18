import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { sentMessagesBannerItem, unansweredSentMessages } from "./ComposerSentMessages";

function messageEntry(id: string, role: ChatMessage["role"]): TimelineEntry {
  return {
    id,
    kind: "message",
    createdAt: "2026-01-01T00:00:00Z",
    message: { id, role } as ChatMessage,
  };
}

function sentMessageEntry(id: string): Extract<TimelineEntry, { kind: "sent-message" }> {
  return {
    id,
    kind: "sent-message",
    createdAt: "2026-01-01T00:00:00Z",
    runId: null,
    text: `text of ${id}`,
  };
}

function ids(entries: ReadonlyArray<TimelineEntry>): ReadonlyArray<string> {
  return entries.map((entry) => entry.id);
}

describe("unansweredSentMessages", () => {
  it("returns the sent messages after the last user message, oldest first", () => {
    const entries: ReadonlyArray<TimelineEntry> = [
      sentMessageEntry("sent-before"),
      messageEntry("user", "user"),
      sentMessageEntry("sent-first"),
      sentMessageEntry("sent-second"),
    ];

    expect(ids(unansweredSentMessages(entries, new Set()))).toEqual(["sent-first", "sent-second"]);
  });

  it("skips assistant messages while scanning back to the user message", () => {
    const entries: ReadonlyArray<TimelineEntry> = [
      messageEntry("user", "user"),
      sentMessageEntry("sent-first"),
      messageEntry("assistant", "assistant"),
      sentMessageEntry("sent-second"),
      messageEntry("system", "system"),
    ];

    expect(ids(unansweredSentMessages(entries, new Set()))).toEqual(["sent-first", "sent-second"]);
  });

  it("returns nothing when the last entry is a user message", () => {
    const entries: ReadonlyArray<TimelineEntry> = [
      sentMessageEntry("sent-first"),
      messageEntry("user", "user"),
    ];

    expect(ids(unansweredSentMessages(entries, new Set()))).toEqual([]);
  });

  it("hides a dismissed message and every older one, keeping newer ones", () => {
    const entries: ReadonlyArray<TimelineEntry> = [
      messageEntry("user", "user"),
      sentMessageEntry("sent-oldest"),
      sentMessageEntry("sent-middle"),
      sentMessageEntry("sent-newest"),
    ];

    expect(ids(unansweredSentMessages(entries, new Set(["sent-middle"])))).toEqual(["sent-newest"]);
  });
});

describe("sentMessagesBannerItem", () => {
  it("returns null without messages", () => {
    expect(
      sentMessagesBannerItem({ messages: [], cwd: undefined, threadRef: undefined }),
    ).toBeNull();
  });

  it("titles the banner with the number of messages", () => {
    const first = sentMessageEntry("sent-first");
    const second = sentMessageEntry("sent-second");
    const input = { cwd: undefined, threadRef: undefined };

    expect(sentMessagesBannerItem({ ...input, messages: [first] })?.title).toBe("Message for you");
    expect(sentMessagesBannerItem({ ...input, messages: [first, second] })?.title).toBe(
      "2 messages for you",
    );
  });
});
