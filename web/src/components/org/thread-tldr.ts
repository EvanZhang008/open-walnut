/**
 * The one line under a card's title that says what the thread is about (experiment
 * threads_conversation_status, amendment 1 of 2026-12-15; the user: "I don't even know what thread
 * this belongs to ... the thread name needs to be carefully maintained, also the description or
 * TLDR"). Its thread's `ask` one-liner when set, else the first sentence of its summary; none when
 * the thread has neither. The card cuts it to one line with an ellipsis, the whole on hover. Who keeps
 * the title and this line current is the server's (a later slice). Pure.
 */
import { firstSentence } from '../../../../src/core/org/ask-card-context';
import { descriptionOf, type Described } from '../../../../src/core/org/thread-reply-view';

/** The words of the line: one line, Markdown's leading marks off, its emphasis marks off. */
const plain = (s: string): string => firstSentence(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

/** A thread's TLDR: its ask (its first line), else its summary's first sentence; null with neither. */
export function tldrOf(t: Described & { ask?: string }, ask?: string): string | null {
  const own = (ask ?? t.ask)?.trim();
  if (own) {
    const line = own.split('\n').find((l) => l.trim()) ?? '';
    const words = line.replace(/^[#>*\-\s]+/, '').replace(/\*\*|__|`/g, '').trim();
    if (words) return words;
  }
  const summary = descriptionOf(t)?.trim();
  return summary ? plain(summary) || null : null;
}
