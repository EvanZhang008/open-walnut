/**
 * An answer under a message of his that the node has since corrected in the requests layer
 * (thread-requests.ts ThreadReply `replaces`). The card that draws his
 * messages and their answers (thread-view.ts exchangesOf) reads
 * it as history, as it reads holding words a later result replaced (thread-answer-facts.ts
 * holdReplaced): the request view folds it under the newer reply's Earlier, and the card never draws
 * it beside that reply.
 *
 * QA 2026-12-10 (a real session): after a line with replaces="#2" the
 * store kept A1 under A2, but the card drew A1's answer box beside the corrected one, before and after
 * a reload. A run with replaces="#1" drew one only because he had read A1 before the correction.
 *
 * Read only while Threads are on (the web hands its own reader in, setAnswerReplacedRead:
 * reads-nothing-switch.ts).
 *
 * What is replaced is the reply THIS slot was filed as, never any reply that happens to hold the same
 * words (review r1, B1):
 *  - the slot is filed with the words it holds now (its `answerFiled` mark is the mark of its answer);
 *  - the reply it was filed as: the one carrying the slot's own time and words, else the one the
 *    write layer marked it held by (a reply holding its words whole: thread-requests-replies.ts, Held);
 *  - a reply names it in `replaces`, written AFTER the slot's words (a slot rewritten back to words a
 *    replaced reply holds is the node's current word again: the revert A, B, A);
 *  - and that correction is the node's word on this message's request (stored under it or naming it
 *    in `for`), or a line's correction (`from: 'summary'`: a said place or a restatement), which counts
 *    for every request the reply it replaces answers. A correction filed from an answer slot
 *    (`from: 'answer'`: one answer filed for two messages, the later slot rewritten, once or more) is
 *    that sibling's new answer, never this message's. Decided by where it came from, never by words:
 *    a sibling rewritten twice leaves no slot holding the middle words (review r2, M1-r2).
 *
 * A slot whose words were a decision's too, one message with its choices, is history as well once that decision was put again
 * with other words (2026-12-28: a letter's first draft stood in full above the second, the one he was asked to approve): the
 * asking it was filed as ended by no act of his, and a later asking of the same decision, by its id or its very question (ask-earlier.ts), stands on the thread.
 *
 * Read from the raw records (the replies on his messages and on the first post), so this file imports
 * nothing of the requests layer (thread-requests.ts imports thread-view.ts). Pure but for the reader.
 */
import { answerMark } from './answer-mark.js';
import { isReadOnlyThread, keptReadsSwitch } from './thread-kept.js';
import { threadsOnNow } from './keeps-threads.js';
import { sameQuestionText } from './thread-text-stands.js';
import { markedAnswer, answerTo } from './thread-said.js';

let inForce: () => boolean = threadsOnNow;
keptReadsSwitch(() => inForce());

/** Where the page reads it: its own flags. The server asks threadsOnNow. */
export function setAnswerReplacedRead(fn: () => boolean): void {
  inForce = fn;
}

/** Shorter words are held only when they are the same words, never inside another reply. */
const HOLDS_MIN = 40;

interface RawReply { name: string; text: string; at?: string; kind?: string; from?: string; replaces?: string; for?: number[]; ask?: string; askId?: string; acted?: { how?: string } }
interface RawReq { req?: number; reqNode?: string }
interface RawSlot extends RawReq { answer?: { text: string; at: string }; answerFiled?: string; reactsTo?: RawReq }
interface Holder { r: RawReply; rs: RawReply[]; head: RawReq }

/**
 * Words with their spaces folded, folded once per text. Every card asks this of each answer it draws,
 * against every reply of the thread, on every draw (2026-12-11, his data: 2 minutes of the Org page
 * under live traffic spent 3.2 s folding the same replies again). Bounded by the length it holds,
 * the words and their folded copies both.
 */
const FOLDED_MAX_CHARS = 2_000_000;
const folded = new Map<string, string>();
let foldedChars = 0;
const norm = (s: string): string => {
  let n = folded.get(s);
  if (n === undefined) {
    n = s.replace(/\s+/g, ' ').trim();
    if (foldedChars + s.length + n.length > FOLDED_MAX_CHARS) { folded.clear(); foldedChars = 0; }
    folded.set(s, n);
    foldedChars += s.length + n.length;
  }
  return n;
};

function rawReplies(x: object | undefined): RawReply[] {
  const v = (x as { replies?: unknown } | undefined)?.replies;
  if (!Array.isArray(v)) return [];
  return v.filter((r): r is RawReply => !!r && typeof r === 'object' && typeof (r as RawReply).name === 'string' && typeof (r as RawReply).text === 'string');
}

/** Words `x` hold words `w` (both normalized): the same words, or longer words holding them whole. */
const holdsWords = (x: string, w: string): boolean => x === w || (w.length >= HOLDS_MIN && x.includes(w));

/** The request a slot's message belongs to: its own number, or the one his reaction acts on. */
const requestOf = (m: RawSlot): RawReq | undefined => (m.req !== undefined ? m : m.reactsTo);
const sameReq = (a: RawReq, b: RawReq): boolean => a.req === b.req && (a.reqNode ?? '') === (b.reqNode ?? '');

/**
 * Each slot's verdict per thread object, across reads, for a thread handed out read only
 * (thread-kept.ts): pure on the thread with the switch in force. Every card, count and list asks it
 * of every answered message on every read (2026-12-14, Main's Threads read on his data: 860 asks a
 * read, 28 ms of 120, the same answers each time).
 */
const verdicts = new WeakMap<object, Map<object, boolean>>();
let verdictsWorked = 0;
/** How many verdicts were worked out, not taken from the kept ones (the work-per-read guard). */
export const answerReplacedWorked = (): number => verdictsWorked;

/**
 * The answer in slot `m` is the reply it was filed as, and the node corrected that reply since (see
 * the file's head). False while the reply is not the card, and on a thread no reply names.
 */
export function answerReplacedInRequests(t: { messages?: readonly object[]; opener?: object }, m: object | undefined): boolean {
  if (!inForce()) return false;
  if (!m || !isReadOnlyThread(t)) return replacedNow(t, m);
  let byMsg = verdicts.get(t);
  if (!byMsg) verdicts.set(t, byMsg = new Map());
  let v = byMsg.get(m);
  if (v === undefined) byMsg.set(m, v = replacedNow(t, m));
  return v;
}

function replacedNow(t: { messages?: readonly object[]; opener?: object }, m: object | undefined): boolean {
  verdictsWorked++;
  const slot = m as RawSlot | undefined;
  const a = slot && markedAnswer(slot);
  if (!a?.text?.trim() || typeof a.at !== 'string' || slot!.answerFiled !== answerMark(a)) return false;
  const own = requestOf(slot!);
  if (!own) return false;
  const msgs = (t.messages ?? []) as readonly RawSlot[];
  const w = norm(a.text);
  // Its own line first, which mostly answers it: with no correction there, those words are current, and the
  // whole thread is not walked for each of its answers (numbering a long thread took the square of its length).
  const mine = rawReplies(slot);
  if (!mine.some((r) => r.replaces) && mine.some((r) => r.kind !== 'ask' && holdsWords(norm(r.text), w)) && (slot === t.opener || msgs.includes(slot!))) return false;
  const holders: Holder[] = [];
  for (const head of [t.opener as RawSlot | undefined, ...msgs]) {
    const rs = rawReplies(head);
    if (head && rs.some((r) => r.replaces)) {
      for (const r of rs) if (r.kind !== 'ask' && holdsWords(norm(r.text), w)) holders.push({ r, rs, head });
    } else if (rs.some((r) => r.kind !== 'ask' && holdsWords(norm(r.text), w))) {
      return false; // a request with no correction holds these words: current
    }
  }
  if (!holders.length) return draftReplaced([t.opener, ...msgs].flatMap(rawReplies), w, a.at);
  const exact = holders.filter((h) => h.r.at === a.at);
  return (exact.length ? exact : holders).every((h) => h.rs.some((x) => x !== h.r && x.replaces === h.r.name
    && typeof x.at === 'string' && x.at > a.at
    && (answersRequest(x, h.head, own) || correctsEvery(x, own, msgs))));
}

/** The words `w`, said at `at`, are what a decision among `replies` said before it was put again (see the file's head). */
function draftReplaced(replies: readonly RawReply[], w: string, at: string): boolean {
  const asks = replies.filter((r) => r.kind === 'ask' && !!r.askId);
  const was = asks.filter((r) => holdsWords(norm(r.text), w));
  return was.length > 0 && was.every((r) => (r.acted?.how === 'legacy' ? asks.some((x) => x !== r && (x.askId === r.askId || sameQuestionText(r, x)) && typeof x.at === 'string' && x.at > at) : typeof r.at === 'string' && r.at > at));
}

/** Reply `x`, stored under `head`, is the node's word on request `own`: stored under it, or naming it in `for`. */
function answersRequest(x: RawReply, head: RawReq, own: RawReq): boolean {
  if (sameReq(head, own)) return true;
  return (head.reqNode ?? '') === (own.reqNode ?? '') && own.req !== undefined && !!x.for?.includes(own.req);
}

/**
 * Correction `x` counts for every request the reply it replaces answers: a line's correction does; a
 * slot rewrite counts only for its own request (answersRequest). A record with no source (none is
 * written today) is read by its words: held by another request's slot, it is that one's answer.
 */
function correctsEvery(x: RawReply, own: RawReq, msgs: readonly RawSlot[]): boolean {
  if (x.from === 'answer') return false;
  if (x.from) return true;
  const xw = norm(x.text);
  return !msgs.some((m) => {
    const r = requestOf(m);
    const said = answerTo(m)?.text;
    return !!said?.trim() && !!r && !sameReq(r, own) && holdsWords(xw, norm(said));
  });
}
