/**
 * What a card line says of its reply : the kind
 * the agent gave it and the requests it names, so the requests layer (thread-requests-replies.ts
 * fileReplies) takes the agent's word: words are for the user to read in every state, unless the line says needs="nothing"
 * (onlyTold, the one judge of it). A write that says nothing of its words is for the user to read too, however short:
 * a reply not marked read counts as unread, so its length never decides whether it is shown.
 *
 * Plain wip or snoozed is news too, not words that only tell: bare steps go in the thread's one line, so the words
 * written in such a reply usually carry something to read (a loss, a cause found, a decision) and must not be hidden.
 *
 * Built once per line when a turn's lines are read (reply-card.ts, reply-card-decision.ts) and passed
 * with every write the line makes, through each door's own options (threads-store.ts WriteOpts.said:
 * setThreadAnswers, writeOwnThreads, patchThread), so a door that does not pass it files by today's
 * rule, never by a stale word (tests/core/org/reply-said-doors-guard.test.ts). The store reads it only
 * while this is in force; a write that carries none (a status question's line) files exactly
 * as before. A thread_update op, and a status question's line, say it by their state the same way (saidOfPatch).
 *
 * A line's state="update" (news for him, the work goes on) is read as working by the parser itself
 * (lib/card-tag.ts, CardTag `update`), so every older consumer of a line (the status lines, the held
 * cards of the Stop check, the interim parts) treats it as holding words; only its kind here, and the
 * part's description (reply-part.ts partWords: never bare), read the word.
 *
 * The places (`reqs` from continues, `replaces`) are checked by the server at each write against the
 * thread as it is (thread-requests-said.ts validateSaid) and applied there. A place it refuses goes
 * to the caller's own list, handed beside the words (WriteOpts.saidOut), once the write is down: the
 * turn's end gathers its doors' lists, and the Stop check's (reply-card-held.ts), and tells them to
 * the session once (reply-card.ts, reply-card-told.ts).
 */
import type { CardTag } from '../../lib/card-tag.js';
import { TELLS } from './threads-model-facts.js';
import { TOLD, type ReplySays } from './thread-requests.js';

/** A message of a thread by the request it is under and its name there, which no write changes (ThreadReply.name). */
export interface StoredAt { key: string; name: string }
/** One line's word on its reply. */
export interface SaidLine extends ReplySays {
  thread: string;
  /** The requests it continues (continues="#56 #57"), as written. */
  reqs?: number[];
  /** The request whose answer it corrects, and the reply named there (replaces="#57 A2"). */
  replaces?: { req: number; name?: string };
  /** The line named no Request itself (CardTag `kept`): `reqs` is where Walnut keeps its words. */
  kept?: true;
  /**
   * The turn answered no message of his on this thread (reply-part.ts hisInTurn), set at the turn's
   * end for its line's state write (reply-card.ts): with no place named, its words may be the node's
   * answer there said again (thread-requests-replies.ts restatedAnswer). Unset: today's place.
   */
  answeredNone?: true;
  /** All the turn read of his there is choices he pressed (reply-part.ts pressesInTurn): words that name no question answer none that waits (unnamed-answer.ts). */
  onPress?: true;
  /** Finished with nothing new for him (state done): its reply is stored acknowledged (thread-requests.ts REPLY_ACTS `done`). */
  done?: true;
  /** The words of a thread_update, which names no message of his (unnamed-answer.ts). */
  op?: true;
  /** The words of a thread_update whose request names a Request (request-call.ts replyPlace): `reqs` is where they stand, and they answer no message but that. */
  placed?: true;
  /** What he asked still waits (owed="yes"): the words are his to read, and answer no message. */
  owed?: true;
  /** The write gives no kind of its own: the rule's stands (thread-requests-replies.ts kindSaid). */
  ruled?: true;
  /** What was read of his messages before the turn whose end writes this line began (thread-question.ts ReplyTurn `after`), when known. */
  readTo?: string;
  /** These words stand on the card already, filed as the turn's end found it, for he wrote there since (thread-requests-also.ts writeAlso): this write files them no more. The message: its request and its name there. */
  stored?: StoredAt;
  /** A decision's: the turn's answers beside it (CardTag `also`) are replies of their own, never the words it came with. */
  alone?: true;
  /** What a merge leaves open (thread-merge-left.ts), Walnut's own write: news for him whatever the switch, never words that only tell. */
  left?: true;
}

/** THE judge of whether a line's words only tell how the work goes, so he is not asked to read them: a wip or snoozed line that says needs="nothing". Pure. */
export const onlyTold = (c: Pick<CardTag, 'state' | 'nothing' | 'update'>): boolean => atWork(c) && !!c.nothing && !c.update;
const atWork = (c: Pick<CardTag, 'state'>): boolean => c.state === 'working' || c.state === 'waiting';
/** A line's words are news while the work goes on. Pure. */
export const newsAtWork = (c: Pick<CardTag, 'state' | 'nothing' | 'update'>): boolean => atWork(c) && !onlyTold(c);

/** What each state says: news while the work goes on, the result, a decision. */
const NEWS: ReplySays = { kind: 'update' };
const SAYS_OF_STATE: Readonly<Record<string, ReplySays>> = { working: NEWS, waiting: NEWS, answered: { kind: 'answer' }, done: { kind: 'answer' }, needs: { kind: 'ask' } };

/** A line's word on its reply, or null for a line that says no state (a merge alone). Pure. */
export function saidOfLine(c: CardTag): SaidLine | null {
  const says: ReplySays | undefined = onlyTold(c) ? TOLD : c.state ? SAYS_OF_STATE[c.state] : undefined;
  if (!says || c.merge) return null;
  return { thread: c.thread, ...(c.elsewhere && says.kind === 'answer' ? NEWS : says), ...(c.state === 'done' ? { done: true as const } : {}), ...(c.continues?.length ? { reqs: [...c.continues] } : {}), ...(c.kept ? { kept: true as const } : {}), ...(c.owed ? { owed: true as const } : {}), ...(c.state === 'needs' && c.also?.length ? { alone: true as const } : {}), ...(c.replaces ? { replaces: { ...c.replaces } } : {}) };
}

/** The lines' words, one per thread (the last line naming one wins). Pure. */
export function saidOfLines(cards: readonly CardTag[]): SaidLine[] {
  const by = new Map<string, SaidLine>();
  for (const c of cards) { const s = saidOfLine(c); if (s) by.set(s.thread, s); }
  return [...by.values()];
}

export { TELLS };

/**
 * What a thread_update says of the words it writes, in the line's own terms, so both doors read one way:
 * done is finished with nothing new for him; working, or pending (someone else has it), is news when the op says
 * so (`news`) and else only tells: Walnut's own writes and a status question's line move a state, and ask him
 * nothing. A question says it is one, so that his words it passes over are told of. Any other state says nothing here, and the kind is the rule's.
 * `names`: the numbers of his the call's request names for its reply, none of them where it names several Requests. Pure.
 */
export function saidOfPatch(thread: string, p: { state?: string; ask?: string; done?: true; news?: true }, names?: readonly number[]): SaidLine[] | undefined {
  const says = saidOfState(thread, p);
  return names ? [{ ...(says?.[0] ?? { thread, kind: 'answer', ruled: true }), op: true, placed: true, ...(names.length ? { reqs: [...names] } : {}) }] : says;
}
function saidOfState(thread: string, p: { state?: string; ask?: string; done?: true; news?: true }): SaidLine[] | undefined {
  if (p.done) return [{ thread, kind: 'answer', done: true, op: true }];
  if (p.state === 'needs' || p.ask?.trim()) return [{ thread, kind: 'ask', op: true }];
  if (p.state === undefined || !TELLS.has(p.state)) return undefined;
  return [{ thread, ...(p.news ? { ...NEWS, op: true } : TOLD) }];
}

/** The word one thread's line gave, of the words a write carries. Pure. */
export function saidFor(said: readonly SaidLine[] | null | undefined, thread: string): SaidLine | null {
  return said?.find((s) => s.thread === thread) ?? null;
}

/** The lines' words, each marked `stored` where they stand already (`on`: those threads, each with the message). Pure. */
export const withStored = (said: SaidLine[] | undefined, on: ReadonlyMap<string, StoredAt>): SaidLine[] | undefined => (on.size ? said?.map((s) => { const stored = on.get(s.thread); return stored ? { ...s, stored } : s; }) : said);

/** The lines' words, each marked `answeredNone` where the turn answered no message of his on its thread, and `onPress` where it answered only choices he pressed. Pure. */
export function withAnswered(said: readonly SaidLine[] | undefined, { noneOfHis, onPress }: { noneOfHis: readonly string[]; onPress: readonly string[] }): SaidLine[] | undefined {
  return said?.map((s) => (noneOfHis.includes(s.thread) ? { ...s, answeredNone: true as const } : onPress.includes(s.thread) ? { ...s, onPress: true as const } : s));
}
