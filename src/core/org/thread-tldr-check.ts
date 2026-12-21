/**
 * threads_explicit_open: a thread's TL;DR (stored as `latest`) says what the thread is and where it
 * stands (2026-12-18, the user, on two cards: "is this a TL;DR?": one said its title again, one said
 * only "waiting for your screenshot"). The one check every door that writes a node's TL;DR asks:
 * thread_create (thread-explicit-open.ts openForChat), thread_update and a card line's latest=
 * (threads-model.ts updateThread), and the Stop check that sends a card line back in its turn
 * (reply-card-stop.ts). A status answer writes none (status-thread-line.ts stateOnlyLine).
 *
 * It reads words, not meaning, and refuses only the two shapes it can tell:
 *  - `title`: every word of it is the title's (a CJK pair counts as new only when one of its characters is
 *    not in the title, so a word dropped from the title is no new word): it says the title again;
 *  - `subject`: it opens on a step or a wait ("waiting for ...") and none of its words is the title's or the
 *    description's: it names a step, not the thread.
 * A TL;DR in other words than both passes; so does one that repeats the title and adds where it stands.
 * Pure but for the switch.
 */
import { explicitOpenNow } from './thread-agent-files-switch.js';

const STOP = new Set(('the a an and or of to in on at by for with from is are was were be been it its this that these those '
  + 'as but not no yes so too very just now then than into onto over under up out about after before again still '
  + 'you your yours i me my we our he his she her they their them there here what which who how why when where '
  + 'can will would should could may might must do does did done has have had am being').split(' '));
const CJK = /[㐀-鿿豈-﫿]/u;

/** The words a line is made of: Latin words (3+ letters, a plain stem), numbers, and each pair of CJK characters in a row. */
export function tldrTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const run of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(run)) {
      const chars = [...run].filter((ch) => CJK.test(ch));
      if (chars.length === 1) out.add(chars[0]!);
      for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
      const rest = run.replace(new RegExp(CJK.source, 'gu'), ' ').trim();
      for (const w of rest.split(/\s+/)) if (w.length >= 2 && !STOP.has(w)) out.add(stem(w));
      continue;
    }
    if (/^\p{N}+$/u.test(run) ? run.length >= 2 : run.length >= 3 && !STOP.has(run)) out.add(stem(run));
  }
  return out;
}
/**
 * The words of `said` (tldrTerms) that `known` does not have: a CJK pair counts as new only when one of
 * its characters is not in `known`, so a word dropped from it is no new word. The one novelty rule of
 * the TL;DR check and the label check (thread-label-check.ts). Pure.
 */
export function freshTerms(said: ReadonlySet<string>, known: string): string[] {
  const terms = tldrTerms(known);
  const chars = new Set([...known].filter((ch) => CJK.test(ch)));
  return [...said].filter((w) => !terms.has(w) && (!CJK.test(w) || [...w].some((ch) => !chars.has(ch))));
}
const stem = (w: string): string => w.replace(/(?:ing|ed|es|s)$/u, '') || w;

/** A line that opens on the step under way or a wait, as a status does: "I'm checking", "waiting for", "zheng zai", "zai deng". */
const PROGRESS = /^\s*(?:i['\u2019]?m\b|i am\b|we['\u2019]?re\b|we are\b|still waiting\b|waiting\b|working on\b|on it\b|checking\b|\u6211\u5728|\u6211\u6b63\u5728|\u6b63\u5728|\u5728\u7b49|\u7b49\u4f60|\u7a0d\u7b49)/iu;
/** Words that say where a thing stands: one the title does not have says something new (review r4: "Shed roof leak: done"). */
const STANDS = /(?<![\p{L}])(?:done|fixed|approved|merged|resolved|declined|rejected|blocked|shipped|landed|live|closed|cancell?ed|failed|passed|ready|pending|waiting|answered|decided|paused|dropped|no|not|yet|still)(?![\p{L}])|\u5df2|\u5b8c\u6210|\u901a\u8fc7|\u4fee\u597d|\u62d2\u7edd|\u4e0a\u7ebf|\u5408\u5165|\u6279\u51c6|\u963b\u585e|\u7b49\u5f85|\u53d6\u6d88/giu;
const standsIn = (text: string): Set<string> => new Set((text.toLowerCase().match(STANDS) ?? []));

export type TldrMiss = 'title' | 'subject';

/** Which shape `tldr` has that is no TL;DR of thread `t`, or null. Off with the switch, and for an empty line (it clears). */
export function tldrMissOf(t: { title?: string; description?: string }, tldr: string | undefined): TldrMiss | null {
  if (!explicitOpenNow() || !tldr?.trim()) return null;
  const said = tldrTerms(tldr);
  if (!said.size) return null;
  const title = tldrTerms(t.title ?? '');
  const fresh = freshTerms(said, t.title ?? '').length;
  const titleStands = standsIn(t.title ?? '');
  const saysWhere = [...standsIn(tldr)].some((w) => !titleStands.has(w));
  if (title.size && !saysWhere && fresh === 0) return 'title';
  // Only a status-shaped line with no word of the thread: a TL;DR in other words than its title is fine.
  const subject = new Set([...title, ...tldrTerms(t.description ?? '')]);
  if (subject.size && PROGRESS.test(tldr) && ![...said].some((w) => subject.has(w))) return 'subject';
  return null;
}

/** What the writer is told: the line is not written, and what one is. */
export function tldrMissWords(id: string, miss: TldrMiss): string {
  return miss === 'title'
    ? `The TL;DR of ${id} says its title again, so it is not written: one line of what it is and where it stands now (the answer, the decision, what it waits on), in words the title does not have.`
    : `The TL;DR of ${id} names nothing of what the thread is (no word of its title or description), so it is not written: say what it is and where it stands, not only the step under way.`;
}

/** The words for a node's TL;DR on `t` that is no TL;DR, or null. */
export const tldrRefusal = (t: { id: string; title?: string; description?: string }, tldr: string | undefined): string | null => {
  const miss = tldrMissOf(t, tldr);
  return miss ? tldrMissWords(t.id, miss) : null;
};

/** The check for a line's thread as `file` holds it (no thread there: no check). */
export function tldrRefusalOn(file: { threads: ReadonlyArray<{ id: string; title?: string; description?: string }> }, id: string, latest: string): string | null {
  const t = file.threads.find((x) => x.id === id);
  return t ? tldrRefusal(t, latest) : null;
}

/**
 * The turn's end: a card line's latest= that is no TL;DR of its thread comes off the line and is told,
 * keyed as the Stop check's (`tldr:<id>`), so the session hears it once whether that check ran or not
 * (review r4: no Stop check, a timeout or a second stop let it go unsaid). Pure but for `refuse`.
 */
export function tldrLinesNow<C extends { thread: string; latest?: string; merge?: string }>(file: { threads: ReadonlyArray<{ id: string; title?: string; description?: string }> }, cards: C[], refuse: (...rs: Array<{ kind: 'unread'; key: string; reason: string; thread?: string }>) => void): C[] {
  if (!explicitOpenNow()) return cards;
  return cards.map((c) => {
    const why = !c.merge && c.latest ? tldrRefusalOn(file, c.thread, c.latest) : null;
    if (!why) return c;
    refuse({ kind: 'unread', key: `tldr:${c.thread}`, reason: why, thread: c.thread });
    const { latest: _l, ...rest } = c;
    return rest as C;
  });
}
