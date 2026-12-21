/**
 * His reply on a thread card from the moment he sends it (QA round 2 of 2026-12-20: after Send on an old
 * answered card nothing showed; his rule: after Send he sees his reply). The card's field draws his words
 * at once in one quiet line marked "Sending", "Sent" once the send is taken, until the card's thread holds
 * a message of his with those words that was not there at his send (the stored one, or the list's own
 * stand-in for it: thread-drawn-now.ts heardOn); then that message is drawn as any of his, and the line
 * goes. A send that fails takes the line away at once: the field has his words back with its "Not sent"
 * line (thread-card-answer.tsx FollowUp), so they are never lost and never said twice.
 * Guard: tests/e2e/browser/thread-card-round2.spec.ts (6).
 */
import { useEffect, useState } from 'react';

/** What a card's thread holds of his messages, as this reads them. */
export interface SentMessage { id: string; text: string }

interface Sending { text: string; taken: boolean; before: ReadonlySet<string> }

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The send on its way from one field, and whether the thread holds it yet. `messages`: the card's thread's messages; none: no line. */
export function useSending(messages: readonly SentMessage[] | undefined) {
  const [s, set] = useState<Sending | null>(null);
  const stored = !!s && !!messages?.some((m) => !s.before.has(m.id) && flat(m.text) === flat(s.text));
  useEffect(() => { if (stored) set(null); }, [stored]);
  return {
    shown: stored ? null : s,
    begin: (text: string) => { if (messages && text.trim()) set({ text: text.trim(), taken: false, before: new Set(messages.map((m) => m.id)) }); },
    taken: () => set((x) => (x ? { ...x, taken: true } : x)),
    failed: () => set(null),
  };
}

/** The one quiet line: his words, then where the send is. */
export function SendingLine({ text, taken }: { text: string; taken: boolean }) {
  return (
    <p className="org-thread-sending" data-testid="org-thread-sending" aria-live="polite">
      <span className="org-thread-sending-words">{text}</span>
      {' \u00b7 '}
      <span className="org-thread-sending-mark" data-testid="org-thread-sending-mark">{taken ? 'Sent' : 'Sending'}</span>
    </p>
  );
}
