import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { mSource, msg, part, plural } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import type { MessageResolver } from "../../i18n/messages";
import type { TimelineEntry } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

type SentMessageEntry = Extract<TimelineEntry, { kind: "sent-message" }>;

/**
 * What the agent sent with `send_to_user` since the user last wrote, oldest first. A dismissed
 * message hides itself and everything before it, so only newer messages bring the card back.
 */
export function unansweredSentMessages(
  entries: ReadonlyArray<TimelineEntry>,
  dismissed: ReadonlySet<string>,
): ReadonlyArray<SentMessageEntry> {
  const unanswered: SentMessageEntry[] = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === "message" && entry.message.role === "user") break;
    if (entry.kind !== "sent-message") continue;
    if (dismissed.has(entry.id)) break;
    unanswered.push(entry);
  }
  return unanswered.toReversed();
}

// A dismissal lasts the session, so reopening the thread cannot bring the message back. Each
// dismissal swaps in a new set, so the hook's snapshot changes and the card re-renders.
let sessionDismissedSentMessageIds: ReadonlySet<string> = new Set();
const dismissalListeners = new Set<() => void>();

function dismissSentMessageForSession(id: string): void {
  if (sessionDismissedSentMessageIds.has(id)) return;
  sessionDismissedSentMessageIds = new Set([...sessionDismissedSentMessageIds, id]);
  for (const listener of dismissalListeners) listener();
}

function subscribeToDismissals(listener: () => void) {
  dismissalListeners.add(listener);
  return () => dismissalListeners.delete(listener);
}

export function useDismissedSentMessages(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeToDismissals, () => sessionDismissedSentMessageIds);
}

/**
 * The agent's messages for the user, pinned above the composer until the user writes or
 * dismisses them. A long turn otherwise buries them under its work rows.
 */
export function sentMessagesBannerItem(
  input: {
    readonly messages: ReadonlyArray<SentMessageEntry>;
    readonly cwd: string | undefined;
    readonly threadRef: ScopedThreadRef | undefined;
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  const latest = input.messages.at(-1);
  if (!latest) return null;
  const count = input.messages.length;
  return {
    id: "sent-messages",
    variant: "info",
    icon: <MessageSquareTextIcon />,
    title: resolve(
      msg`${plural({ count }, { "=1": "Message for you", other: part`${{ count }} messages for you` })}`,
    ),
    children: (
      <ComposerBanner.Scroll>
        <ComposerBanner.Body className="grid gap-3 pt-0.5 pb-1.5 pe-2">
          {input.messages.map((message) => (
            <ChatMarkdown
              key={message.id}
              text={message.text}
              cwd={input.cwd}
              threadRef={input.threadRef}
            />
          ))}
        </ComposerBanner.Body>
      </ComposerBanner.Scroll>
    ),
    dismissLabel: resolve(msg("Dismiss message")),
    onDismiss: () => dismissSentMessageForSession(latest.id),
  };
}
