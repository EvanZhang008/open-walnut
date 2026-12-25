/**
 * THE ONE RULE for when two messages of the node on one Request are one said twice (2026-12-25), told by the words, the
 * times and what he did alone, never by which door or session wrote them. His own messages are never compared. Pure.
 *
 * Words: those of `copy` stand whole in `stay`, `stay` is the same text or came later, and nothing of his, no message and
 * no press, stands between them. Asked only of threads stored before (thread-one-shape-once.ts): a write files words as
 * they come, for a second copy costs him one press and a wrong join an answer he never sees.
 * A question: the same one is put again before he acted on it or wrote. A write asks this too (thread-requests-replies.ts):
 * a question takes over only one that still waits, so nothing he has to read goes with it. A snooze is no act here: the
 * question he put off is still that one, and stays put off until his time.
 */
import { hisOwnAct } from './thread-requests.js';
import { says, standsIn } from './thread-text-stands.js';

interface Text { text: string; at: string }
/** `duplicate`: one said twice. The other two: his words or his press came between, or the short one came after the longer one, so it may be news. */
export type SaidTwice = 'duplicate' | 'his_between' | 'short_after_long';

/** What `copy` is to `stay`; null when its words do not stand whole there. `his`: hisTimes of the thread. */
export function saidTwice(copy: Text, stay: Text, his: readonly string[]): SaidTwice | null {
  const same = says(copy.text, stay.text) || says(stay.text, copy.text);
  if (!same && !standsIn(copy.text, stay.text)) return null;
  if (!same && stay.at < copy.at) return 'short_after_long';
  const [from, to] = copy.at < stay.at ? [copy.at, stay.at] : [stay.at, copy.at];
  return his.some((at) => at > from && at < to) ? 'his_between' : 'duplicate';
}

interface Question { text: string; ask?: string }
/** `was` and `now` put the same question: the same text, or the same line to decide with one text whole in the other. No line to decide of `was` is lost. */
export function sameQuestion(was: Question, now: Question): boolean {
  const either = (a: string, b: string): boolean => says(a, b) || says(b, a);
  if (!either(was.text, now.text) && !(!!was.ask && !!now.ask && either(was.ask, now.ask) && (standsIn(was.text, now.text) || standsIn(now.text, was.text)))) return false;
  return !was.ask || standsIn(was.ask, now.ask ?? '') || standsIn(was.ask, now.text);
}

const isStr = (x: unknown): x is string => typeof x === 'string';
/** When he wrote on the thread, and when he pressed on a message of the node there. `messages`: his; `replies`: all of the node's. */
export const hisTimes = (messages: readonly unknown[], replies: readonly unknown[]): string[] => [
  ...messages.map((m) => (m as { at?: unknown } | null)?.at),
  ...replies.map((r) => { const a = (r as { acted?: { at?: unknown; how?: unknown } } | null)?.acted; return isStr(a?.how) && hisOwnAct(a.how) ? a.at : undefined; }),
].filter(isStr);
