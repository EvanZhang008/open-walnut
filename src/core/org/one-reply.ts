/**
 * One reply of the node filed under two of his messages, read as one (2026-12-19: a card drew its
 * newest reply twice, where it must show once). A reply that answered two of
 * his messages in one turn can be filed whole under one of them (the chat's read, thread-answers.ts)
 * and in part under the other (the line's part, reply-part-answers.ts), or as two parts of the same
 * turn's end (a window's joined words under one, the newest line's under the other: partByMessage).
 * The words of one are then a run of the other's paragraphs, and each was drawn in its own box.
 * thread-view.ts exchangesOf asks oneReplyOf of two answers it would otherwise keep apart: one reply
 * makes one exchange of his messages, its answer the words that hold the other's, so every surface
 * built on the exchanges (the card's boxes, the compact fold, the chat card, his Acknowledge) draws and
 * reads them once.
 *
 * Kept narrow, so that two replies stay two: the same holding state; the same session where both
 * say theirs; two parts dated by the same end, or the chat's whole reply and a part dated by that
 * turn's end (within SAME_END_MS of it); the reply written after every one of the messages it covers; and one's paragraphs a run
 * inside the other's (the same words again in a later turn, "Done." twice, are two replies). Pure, and
 * read by the web too (no node-only import).
 */

/** A text's paragraphs (parted by blank lines): where each starts and ends in it, and its words with their runs of white space as one space. */
export function paragraphsOf(text: string): Array<{ from: number; to: number; flat: string }> {
  const out: Array<{ from: number; to: number; flat: string }> = [];
  const gap = /\r?\n[ \t]*\r?\n/g;
  let from = 0;
  for (let m = gap.exec(text); ; m = gap.exec(text)) {
    const to = m ? m.index : text.length;
    const f = text.slice(from, to).replace(/\s+/g, ' ').trim();
    if (f) out.push({ from, to, flat: f });
    if (!m) break;
    from = m.index + m[0].length;
  }
  return out;
}

/** Where the paragraphs `want` stand as one run among `have`, or -1. */
export function runAt(have: ReadonlyArray<{ flat: string }>, want: readonly string[]): number {
  for (let i = 0; want.length && i + want.length <= have.length; i++) if (want.every((w, k) => have[i + k]!.flat === w)) return i;
  return -1;
}

/**
 * `text` holds every paragraph of `inner` as one run (the same words count); never for empty words.
 * `cut`: `inner` was cut short (ThreadAnswer.clipped: a part past REPLY_PART_MAX, reply-part-answers.ts,
 * or an answer past THREAD_ANSWER_MAX with its end mark), so its last paragraph may stop mid-way: it
 * matches a paragraph that starts with it.
 */
export function holdsWords(text: string, inner: string, cut = false): boolean {
  const want = paragraphsOf(inner).map((p) => p.flat);
  if (!want.length) return false;
  const have = paragraphsOf(text);
  if (!cut) return runAt(have, want) >= 0;
  const head = want[want.length - 1]!.replace(/\u2026$/, '').trimEnd();
  if (!head) return false;
  const lead = want.slice(0, -1);
  for (let i = 0; i + want.length <= have.length; i++) {
    if (lead.every((w, k) => have[i + k]!.flat === w) && have[i + lead.length]!.flat.startsWith(head)) return true;
  }
  return false;
}

/** The fields of an answer this reads. */
export interface ReplyWords {
  text: string;
  at: string;
  part?: boolean;
  interim?: boolean;
  sid?: string;
  from?: 'letter';
  handedTo?: string[];
  /** Cut short where it was filed (holdsWords `cut`). */
  clipped?: boolean;
}

/** Clocks of two hosts may differ by this much (thread-answer-write.ts ANSWER_CLOCK_SKEW_MS, not imported: that module reads this one's reader). */
export const SAME_END_MS = 60_000;
/** Two filings of the same words that close in time may be one reply (web request-one-answer.ts asks it of two boxes). */
export const sameEnd = (a: string, b: string): boolean => Math.abs(Date.parse(a) - Date.parse(b)) <= SAME_END_MS;
/** Which of `xs` was filed at `at`: the nearest, within one turn's end of it. A turn's end files one answer in two places a moment apart, each with its own time. */
export function filedAt<T extends { at?: string }>(xs: readonly T[], at: string): T | undefined {
  const off = (x: T): number => Math.abs(Date.parse(x.at ?? '') - Date.parse(at));
  return xs.filter((x) => off(x) <= SAME_END_MS).reduce<T | undefined>((a, x) => (a && off(a) <= off(x) ? a : x), undefined);
}

/** What a stored reply says of where its words came from (thread-requests.ts ThreadReply). */
export type FromWrite = { at: string; write?: string; msgId?: string };
/** The same chat message or op call. */
export function sameDoor(a: FromWrite, b: FromWrite): boolean {
  const ids = [a.write, a.msgId].filter(Boolean);
  return ids.includes(b.write ?? '') || ids.includes(b.msgId ?? '');
}
/** Two turns wrote them, each naming its own write: two messages, though they say the same short words a moment apart ("Done." to one question, "Done." to the next). */
export const twoTurns = (a: FromWrite, b: FromWrite): boolean =>
  a.at !== b.at && !sameDoor(a, b) && ((!!a.write && !!b.write) || (!!a.msgId && !!b.msgId));

/**
 * The one answer two answers are, when they are one reply of the node (see the header), else null.
 * `asked`: the time of the newest message of his the two would cover. The answer is the one whose words
 * hold the other's (the same words: the later one, the part on a tie), with the tasks either handed his
 * request to. Pure.
 */
export function oneReplyOf<A extends ReplyWords>(a: A | undefined, b: A | undefined, asked: string): A | null {
  if (!a || !b) return null;
  if (!!a.interim !== !!b.interim || a.from === 'letter' || b.from === 'letter') return null;
  if (a.sid && b.sid && a.sid !== b.sid) return null;
  const oneEnd = !!a.part && !!b.part && a.at === b.at;
  const [w, p] = a.part ? [b, a] : [a, b];
  // The chat's whole reply is the turn's last row, the part dated by that same turn's end, seconds later:
  // a part from minutes after it is a later turn's own reply (review r1 A1: a message queued while the
  // first turn ran was answered "Done." by the next turn, and read as the first turn's words, read already).
  const gap = Date.parse(p.at) - Date.parse(w.at);
  const wholeThenPart = !w.part && !!p.part && gap >= -SAME_END_MS && gap <= SAME_END_MS;
  if (!oneEnd && !wholeThenPart) return null;
  // Written after every message it covers: an answer from before his newer message is an older reply.
  const first = Math.min(Date.parse(a.at), Date.parse(b.at));
  if (!(Date.parse(asked) <= first + SAME_END_MS)) return null;
  const aHolds = holdsWords(a.text, b.text, !!b.clipped);
  const bHolds = holdsWords(b.text, a.text, !!a.clipped);
  if (!aHolds && !bHolds) return null;
  // The same words both ways: the later one (a part over the chat's whole reply), as the filing rule keeps it.
  const pick = aHolds && bHolds ? (b.at > a.at || (b.at === a.at && !!b.part) ? b : a) : aHolds ? a : b;
  const other = pick === a ? b : a;
  const handed = [...new Set([...(pick.handedTo ?? []), ...(other.handedTo ?? [])])];
  return handed.length > (pick.handedTo?.length ?? 0) ? { ...pick, handedTo: handed } : pick;
}
