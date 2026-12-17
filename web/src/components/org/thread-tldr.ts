/**
 * The one line under a card's title that says what the thread is about (experiment
 * threads_conversation_status, amendment 1 of 2026-12-15; the user: "I don't even know what thread
 * this belongs to ... the thread name needs to be carefully maintained, also the description or
 * TLDR"). Its thread's `ask` one-liner while the thread waits on him (state needs; an answered
 * decision leaves its `ask` behind, a stale question), or the held ask the card passes; else the first
 * sentence of its summary (`reply`); none when the thread has neither. The card cuts it to one line with an ellipsis, the whole on hover. Who keeps
 * the title and this line current is the server's (a later slice). Pure.
 */
import { nothingLeft, withoutCredentials } from '../../../../src/core/credential-text';
import { firstSentence } from '../../../../src/core/org/ask-card-context';
import { descriptionOf, type Described } from '../../../../src/core/org/thread-reply-view';

/** The words of the line: one line, Markdown's leading marks off, its emphasis marks off. */
const plain = (s: string): string => firstSentence(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

/** An ask's line: its first line, Markdown's leading marks and emphasis marks off. */
const askLine = (s: string): string => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s]+/, '').replace(/\*\*|__|`/g, '').trim();

/** Words with letters or digits once a code or a password is out of them (src/core/credential-text.ts), else null. */
const said = (s: string): string | null => (s && !nothingLeft(s) ? s : null);

/**
 * A thread's TLDR: its open ask (its first line), else its summary's first sentence; null with neither.
 * A code or a password never reaches the line (the credential rule, before the cut): an ask that held
 * nothing else gives way to the summary.
 */
export function tldrOf(t: Described & { ask?: string; state?: string }, ask?: string): string | null {
  const own = withoutCredentials((ask ?? (t.state === 'needs' ? t.ask : undefined)) ?? '').trim();
  const words = own ? said(askLine(own)) : null;
  if (words) return words;
  const summary = withoutCredentials(descriptionOf(t) ?? '').trim();
  return summary ? said(plain(summary)) : null;
}

/**
 * The card draws words whole right under its head (its summary, or its question row) whose own TLDR
 * line this is (their first sentence, or an ask's first line): the TLDR would say them a second time,
 * so the card leaves it out (the title stays). Pure.
 */
export function tldrSaid(tldr: string, whole: string | null | undefined): boolean {
  // Read as the TLDR was cut: a credential masked the same way on both sides.
  const w = withoutCredentials(whole ?? '').trim();
  return !!w && (plain(w) === tldr || askLine(w) === tldr);
}
