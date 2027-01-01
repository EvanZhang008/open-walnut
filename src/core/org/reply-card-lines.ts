/**
 * A reply's state lines read against the threads they name: what the status question's write takes of each, and why a
 * line writes nothing (reply-card.ts writeCards writes them). Pure.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { cutEnd } from '../text-cut.js';
import { closesNow, notOpenReason } from './reply-card-decision.js';
import type { StatusReport } from '../user-status.js';
import { wroteSinceAnswer, type StatusThreadLine, type ThreadLineState, type ThreadMark } from '../sessions/status-threads.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import type { LineUnwritten } from '../sessions/status-thread-line.js';
import { newsAtWork } from './reply-said.js';
import { hisInTurn, partWords, pressesInTurn, replyPartText, REPLY_PART_MAX, turnMessages, type PartWords } from './reply-part.js';
import { handedThisTurn } from './thread-handed-on.js';
import { sawMessage, seenUpTo, type ReplySaw } from './reply-card-saw.js';
import { closedByHim, opensForNews } from './thread-closed-by.js';
import { threadTitleOf } from './request-titles.js';
import { requestsOf, standingAsk } from './thread-requests.js';
import { THREAD_REPLY_MAX, THREAD_TITLE_MAX, type OrgThread, type ThreadsFile } from './threads-model.js';
import { eachMessageRead } from './reads-nothing.js';
import { opAskedThisTurn, opSummaryAsLatest, opWroteThisTurn, type StaysUp, saysWhatStands, type TurnBound } from './reply-card-op.js';
import type { ReplyTurn } from './thread-question.js';

const cut = (s: string, max: number) => s.slice(0, cutEnd(s, max));

type LineFields = Pick<StatusReport, 'threads' | 'thread_titles' | 'threads_seen'>;

/** The card waits on him: it is in needs, or his words on something else moved it on and its question stands open. Pure. */
const asksStill = (t: OrgThread): boolean => t.state === 'needs' || requestsOf(t as never).some((v) => !!standingAsk(v.replies, t as never));

/**
 * The state lines as the status question's own fields, each with what the reply saw of its thread.
 * A title goes on only where a line of the question may give one (an untitled thread, or a title
 * that still asks him what waits on him no more), a reaction only where he wrote since an answer:
 * planThreadWrites holds both. A thread that waits on him, like one the question lists with "no line
 * for it", gets none. `op`: the session and its last turn's end (reply-card-op.ts); `opWon`: the
 * threads whose line said what the turn's own thread_update left standing. A line that says another
 * state or summary there is not written either, and is refused (`yielded`), so the session hears
 * that its thread_update stands (review 2026-11-30: a result given only in the line sat on no card).
 * `newer`: the threads written after an end a newer one outran (turn-end-late.ts): refused (`newer`). Pure.
 */
export function cardLines(file: ThreadsFile, cards: readonly CardTag[], saw: ReplySaw, op?: TurnBound, turn?: ReplyTurn, newer?: ReadonlySet<string>): { fields: LineFields; spoke: Array<{ id: string; upTo: string }>; refused: LineRefusal[]; opWon: string[]; stays: StaysUp[]; unwritten: LineUnwritten[]; noneOfHis: string[]; onPress: string[] } {
  const threads: StatusThreadLine[] = [];
  const titles: ThreadMark[] = [];
  const seen: ThreadMark[] = [];
  const spoke: Array<{ id: string; upTo: string }> = [];
  const refused: LineRefusal[] = [];
  const opWon: string[] = [];
  const unwritten: LineUnwritten[] = [];
  const stays: StaysUp[] = [];
  const noneOfHis: string[] = []; // the threads whose line's turn answered no message of his there (reply-said.ts answeredNone)
  const onPress: string[] = []; // those whose line's turn read only choices he pressed there (reply-said.ts onPress)
  let hisAt = '';
  for (const t of file.threads) for (const m of t.messages) if (sawMessage(t, m, saw) && m.at > hisAt) hisAt = m.at;
  for (const c of cards) {
    // A close on his words is the store's own write (applyCloseCard), never a state line.
    if (!c.state || c.state === 'needs' || c.merge || closesNow(c)) continue;
    const why = notOpenReason(file, c.thread);
    const t = file.threads.find((x) => x.id === c.thread);
    // A thread he closed himself is told once, not every turn the line comes again (thread-closed-by.ts closedByHim).
    if (why || !t) { refused.push(refusal.gone(c, why ?? c.thread, !!t?.closed && !t.movedTo, !!t && closedByHim(t))); continue; }
    if (newer?.has(t.id)) { refused.push(refusal.newer(t.id)); continue; }
    // One Walnut or an agent closed (notOpenReason) is read as open: its line reopens it when it brings news (status-thread-line.ts lineOutcome).
    // A thread waiting on his decision takes a line too (2026-12-21: the node moves its card as it sees fit).
    const shut = opensForNews(t);
    const upTo = seenUpTo(t, saw);
    const mark = { id: t.id, upTo, hisAt };
    // The reply's part is the description, the summary or latest its latest line (reply-part.ts).
    const his = hisInTurn(t, turn, (m) => sawMessage(t, m, saw));
    if (!his) noneOfHis.push(t.id);
    else if (pressesInTurn(t, turn, (m) => sawMessage(t, m, saw))) onPress.push(t.id);
    // Such a one opens again only for words (status-thread-line.ts lineOutcome). A working or
    // waiting line whose part only says the work waits (bareHold) never opens it nor replaces the answer he
    // read: its words are the card's latest line, as on an open card, never stored nowhere (review r1 of 2026-12-11).
    const read = partWords(c, his, THREAD_REPLY_MAX);
    const hold = shut && !read.part && !read.progress && !read.latest ? replyPartText(c.part) : '';
    const words = hold ? { ...read, latest: hold } : read;
    // Words above a working or waiting line in the turn that handed his request on are the hand-off's row
    // under his message (reply-part-answers.ts), never the card's description, whatever their length:
    // the line writes its state and the latest line (thread-handed-on.ts handedThisTurn).
    const handedNow = !!words.part && (c.state === 'working' || c.state === 'waiting') && handedThisTurn(turnMessages(t, turn, (m) => sawMessage(t, m, saw)), turn) !== undefined;
    const part: PartWords = handedNow ? { latest: words.latest ?? replyPartText(c.part)! } : words;
    const progress = part.progress ?? '';
    // A summary over the store's cap is told what it lost.
    if (part.cut) refused.push(refusal.cut(t.id, part.cut, part.part ? REPLY_PART_MAX : THREAD_REPLY_MAX, t.id, part.part ? 'part' : 'summary'));
    // The turn's words for it joined across its messages were over the cap: the newest whole, the oldest cut (turn-words.ts joined).
    else if (part.part && c.turnTotal) refused.push(refusal.cut(t.id, c.turnTotal, REPLY_PART_MAX, t.id, 'turn'));
    // Its summary is the op's of this turn: the line takes no state and no words, and still speaks for it.
    // A line with the reply's part (review round 2, S5): the chat's words are the
    // description, and the op's summary is kept as the short line (latest), never a second description.
    const opWrote = opWroteThisTurn(t, op);
    const opLatest = opWrote && part.part ? opSummaryAsLatest(t) : undefined;
    // The decision this turn's op asked stays up: the line writes its latest alone. So does any other he has not answered, under a line with no
    // words: it says nothing he could read in the question's place. With threads_request_response the write itself leaves it open (undecided.ts).
    const askedNow = opAskedThisTurn(t, op), bare = !askedNow && !eachMessageRead() && !part.part && !progress && asksStill(t);
    if (askedNow || bare) { stays.push({ thread: t.id, ...(c.latest ? { latest: c.latest } : {}) }); refused.push(refusal.stands(t.id, askedNow)); }
    else if (opWrote && !part.part) {
      if (saysWhatStands(t, c.state!, progress)) opWon.push(t.id);
      else refused.push(refusal.yielded(c, !op?.since));
    } else {
      // The line's own latest wins; the op's first sentence stands in only when the line gives none (review round 3, S5).
      const latest = part.latest ?? opLatest;
      const state = (c.aside ? 'waiting' : c.state) as ThreadLineState;
      threads.push({ ...mark, title: t.title, state, ...(progress ? { progress } : {}), ...(part.part ? { part: true as const } : {}), ...(progress && newsAtWork(c) ? { update: true as const } : {}), ...(latest ? { latest } : {}), ...(c.emoji ? { emoji: true as const } : {}) });
    }
    // A line's title is written whenever it says another one (2026-12-21: no subject is kept from a rename).
    // A Request's title names an untitled thread too, and no other (request-titles.ts).
    const title = threadTitleOf(c, t);
    if (title && (title.trim() !== t.title.trim() || !t.titled)) titles.push({ ...mark, title: cut(title, THREAD_TITLE_MAX) });
    if (c.seen && wroteSinceAnswer(file, t)) seen.push(mark);
    spoke.push({ id: t.id, upTo });
  }
  return { fields: { ...(threads.length ? { threads } : {}), ...(titles.length ? { thread_titles: titles } : {}), ...(seen.length ? { threads_seen: seen } : {}) }, spoke, refused, opWon, unwritten, noneOfHis, onPress, stays };
}
