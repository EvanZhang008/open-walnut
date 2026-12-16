/**
 * The one line under a card's title that says what the thread is about (experiment
 * threads_conversation_status, amendment 1 of 2026-12-15; the user: "I don't even know what thread
 * this belongs to ... the thread name needs to be carefully maintained, also the description or
 * TLDR"). Its thread's `ask` one-liner while the thread waits on him (state needs; an answered
 * decision leaves its `ask` behind, a stale question), or the held ask the card passes; else the first
 * sentence of its summary (`reply`); none when the thread has neither. The card cuts it to one line with an ellipsis, the whole on hover. Who keeps
 * the title and this line current is the server's (a later slice). Pure.
 */
import { firstSentence } from '../../../../src/core/org/ask-card-context';
import { descriptionOf, type Described } from '../../../../src/core/org/thread-reply-view';

/** The words of the line: one line, Markdown's leading marks off, its emphasis marks off. */
const plain = (s: string): string => firstSentence(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

/** An ask's line: its first line, Markdown's leading marks and emphasis marks off. */
const askLine = (s: string): string => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s]+/, '').replace(/\*\*|__|`/g, '').trim();

/** A thread's TLDR: its open ask (its first line), else its summary's first sentence; null with neither. */
export function tldrOf(t: Described & { ask?: string; state?: string }, ask?: string): string | null {
  const own = (ask ?? (t.state === 'needs' ? t.ask : undefined))?.trim();
  if (own) {
    const words = askLine(own);
    if (words) return words;
  }
  const summary = descriptionOf(t)?.trim();
  return summary ? plain(summary) || null : null;
}

/**
 * The card draws words whole right under its head (its summary, or its question row) whose own TLDR
 * line this is (their first sentence, or an ask's first line): the TLDR would say them a second time,
 * so the card leaves it out (the title stays). Pure.
 */
export function tldrSaid(tldr: string, whole: string | null | undefined): boolean {
  const w = whole?.trim();
  return !!w && (plain(w) === tldr || askLine(w) === tldr);
}
