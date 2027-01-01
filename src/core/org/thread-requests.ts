/**
 * Requests and replies: the stored shape of a thread.
 * A thread starts with a REQUEST (the user's message, or the node's first post for an agent, a cron job,
 * a trigger or a mail), and every reply of the node hangs under one request. Each request has a
 * number on its node that never changes (#57), each reply a name that never changes (A1, A2; the
 * second round of the same thread B1, B2).
 *
 * Stored on the records that already move with every merge, split and move: a request's messages
 * carry its number (`req`), its first message (the head) its round and its replies; a request the
 * node opened is its opener. A thread holds a number of its own (`tno`) and NO status: each request
 * has one, derived by the one rule here (requestStatus) from what is stored. The thread's own word is
 * read from its messages (thread-status5.ts threadStatus), the same on server, web and phone (the phone
 * reads the server's).
 *
 * A thread written before the switch (no numbers yet) reads as requests derived from its exchanges
 * (thread-view.ts exchangesOf), each with its one answer as its reply: it reads as it did. The write
 * layer (thread-requests-write.ts) numbers it at its node's next write.
 *
 * Browser-safe and pure. Additive fields only: an older build spreads them through untouched.
 */
import { choicesAsked, storedChoices, storedPick, type AskChoice, type Picked } from './thread-ask-choices.js';
import type { ReadableVersion, ThreadWriter } from './thread-message-types.js';
import { actSettlesDecision, decisionSettled, waitsByMark } from './decision-mark.js';
import { askBrought, openedForAsk } from './held-marks.js';
import { exchangesOf, newsOpen, type ViewMessage, type ViewThread } from './thread-view.js';
import { descriptionOf } from './thread-reply-view.js';
import { standsIn } from './thread-text-stands.js';
import { REPLY_NAME } from './box-ref.js';
import { validWordings } from './ask-wordings.js';
import type { AskWording } from './thread-reply-fields.js';
import { isKnown, placedSinceAck, resultOver } from './thread-known.js';
import { validWriter, type ItemFields, type ItemThreadFields, type ReplyItemFields } from './thread-message-fields.js';
import type { UserKind } from './user-kind.js';

/** What a reply is: news while the work goes on, the result, or a decision for him. One that only tells how the work goes is an `update` marked `told`. */
export const REPLY_KINDS = ['update', 'answer', 'ask'] as const;
export type ReplyKind = typeof REPLY_KINDS[number];

/**
 * How he acted on a reply: the only thing that reads it (one rule for read). `legacy`: read by the rules before the switch.
 * `done`: no act of his. The node said it is finished with nothing new for him (what he picked, carried out), so it is
 * stored acknowledged: a choice the user made needs no second acknowledgement once it is carried out. It reads only
 * the reply it came with and settles no decision; an older build drops it and shows that reply unread.
 * `told`: no act of his either. The words only tell how the work goes (ThreadReply `told`), nothing for him to press.
 */
export const REPLY_ACTS = ['ack', 'reply', 'choice', 'reaction', 'close', 'legacy', 'done', 'told'] as const;
export type ReplyAct = typeof REPLY_ACTS[number];

/** Where a reply's words came from in the store: the slot the node's turn wrote. */
export const REPLY_SOURCES = ['answer', 'summary', 'ask', 'opener'] as const;
export type ReplySource = typeof REPLY_SOURCES[number];

/** What a reply marked unread was, given back exactly when the mark is taken back (thread-ack-undo.ts markBack). */
export interface UnreadWas {
  acted?: ThreadReply['acted'];
  told?: true;
  /** The words he had before him, as a digest (thread-said.ts replyKeyOf): other words now, and nothing was read of them. */
  words: string;
  /** The read mark its message held for the same words, and the entries of the card read at them. */
  readAt?: string;
  entries?: string[];
  /** The thread had ended: each field of its end, put back while nothing on it is his and nothing wrote on it since. */
  ended?: Record<string, unknown>;
}

/** Its number in its thread, id, author, reply-to, TL;DR and snooze: thread-message-fields.ts. */
export interface ThreadReply extends ReplyItemFields {
  /** Round letter and place: A1, A2, B1. Given once, never changed or reused. */
  name: string;
  /** The Request it is in, as on a message of his (RequestFields.in). */
  in?: string;
  /** When the node said it (the answer's chat time, the summary's or the decision's time). */
  at: string;
  /** When this server stored it. */
  filedAt: string;
  kind: ReplyKind;
  /**
   * An update that only tells how the work goes ("OK, on it"): Acknowledged from its own time (`acted` told), never
   * unread, no key. An act of his takes that mark's place. Stored as the kind `working` before 2026-12-24.
   */
  told?: true;
  /**
   * The card's summary made a message after the fact (thread-requests-replies.ts fileSummary): it stands under what he had
   * asked by then and answers none of it. No other field tells it: an update from a summary is often his answer (2026-12-26,
   * counted: read by `kind` and `from`, 67 messages of his would wait again). Said as an answer later, it is one, and this goes.
   * So are words that named none of his Requests while several waited (unnamed-answer.ts): his newest is where they are kept.
   */
  noAnswer?: true;
  /**
   * The title of the Request this message opens, for a matter he did not ask about, and the line about it: written as his message
   * keeps its own (RequestFields.asks). The later messages of it name this one in `replyTo`, which every merge, split and undo carries.
   */
  asks?: string;
  asksAbout?: string;
  /** When the agent was told that another Request of his still waited beside these words (unnamed-answer.ts): each is told of once, and these words said again on a line stand for what that line names, no more. */
  othersWaited?: string;
  /** Beside `othersWaited`: the line that said it named its Request, so the same words said for another are an answer of their own there. */
  byName?: true;
  /** Marked unread again by name or id (thread-ack-undo.ts unreadAgain), when and by whom: from then on nothing counts it as `told`; only an act on it reads it. */
  unread?: { at: string; by: ThreadWriter; was?: UnreadWas };
  /** The node's words, whole (capped like an answer). */
  text: string;
  from: ReplySource;
  /** A decision: what he decides, his choices, the decision's id (OrgThread.askId). One taken back keeps them as an `answer`: history of what it asked. */
  ask?: string;
  options?: string[];
  /** Those choices whole, with their detail and which is recommended: read through thread-ask-choices.ts choicesOf. */
  choices?: AskChoice[];
  askId?: string;
  /** Which of the user's own kinds the decision is (OrgThread.userKind), its own whatever the thread asks later. */
  userKind?: UserKind;
  /** Only on a reply served to a client, never stored: the decision still waits and is of a kind that leaves here (leaves-here-served.ts). */
  leavesHere?: true;
  /** The session and host whose words these are, when known; the chat message id of a whole reply. */
  sid?: string;
  host?: string;
  msgId?: string;
  /** He acted on this reply's card (Acknowledge, a reply in its box, a choice, his act on it, a close). */
  /**
   * `word`: not his press. An agent read it for him because he asked in the message quoted here (thread-keep-one.ts);
   * `how` stays `ack`, so a release that does not know the field still reads it as read and keeps it.
   * `by`: he pressed Acknowledge on it himself. Absent: a session read it (thread_update `ack_answer`), he read
   * many cards at once, or a release from before 2026-12-25 wrote it, and nobody can tell which any more
   * (sessions/settled-asks.ts takes only a marked one for his). An older release keeps the field unread.
   */
  acted?: { at: string; how: ReplyAct; /** With `choice`: which one he picked (thread-picked.ts writes it). Absent: an older release settled it, by a choice or by words of his. */ pick?: Picked; /** With `reply`, on a decision: his own words answered it (thread-picked.ts). Without it he only read its words by a reply, and it waits on. */ ended?: true; by?: 'human'; word?: { at: string; text: string }; /** With `done`: a later reply says it all again, the one of this time (thread-covered.ts). */ in?: string; /** On a decision: he answered it on that other card, of that task when it is another one (answered-there.ts). An older release keeps it unread. */ there?: { thread: string; task?: string; /** What he wrote there, when it says more than the choice he picked. */ words?: string } };
  /**
   * A decision that stands while its thread waits on nothing (askStands): his words on another request
   * moved the thread out of needs (the time of that write), but he never answered this one. Taken off by
   * the node's own word on where the thread stands (a state other than needs), which takes it back.
   */
  keptOpen?: string;
  /** The messages of his it stood under, the first one first, which a split or a merge took to another thread: an Undo puts it there again (undecided-write.ts). */
  askedUnder?: string[];
  /** Its words hold its question (`ask`): the key of the two (ask-in-words.ts), so a client is served no question beside them. Over by itself once either is another. */
  askSaid?: string;
  /**
   * A write of the agent would have ended this decision, which he had not made (undecided.ts): with `keptOpen` it stands past
   * later answers and another question of the thread, until he answers it, the agent says it is void, or asks another in its
   * place. An older release reads `keptOpen` alone.
   */
  undecided?: true;
  /** With `undecided`: its id was given by likeness of words (ask-id-words.ts), so it is no other card's question for certain (undecided-write.ts). */
  askIdAlike?: true;
  /** Why this question is over though nothing on this card says so: he answered it on another card (answered-there.ts whyThere), or the agent said it is void, on a card that stays open, and this is why, in its words: said beside the question for as long as it is kept (the card's own `outdated` line goes at the agent's next words). */
  voidWhy?: string;
  /**
   * One reply that answers several requests of his (lines he sent in a row the node answered at once, in
   * two requests): stored once, under the newest, naming the others (numbers of the same node). Each of
   * them reads it as its own reply too.
   */
  for?: number[];
  /**
   * A correction: the name of the reply of the same request this one replaces (the node rewrote the
   * answer slot that reply was filed from). Only a reply that names another this way folds it under
   * its Earlier on the retired request view; two answers that do not are both shown (round 3).
   */
  replaces?: string;
  /**
   * With `replaces`: the agent said so (replaces="#57 A2": that answer was wrong), so the page may put the wrong one
   * behind its updates. Absent: the store's own reading (a slot written again), and then both are answers that were given
   * and both stay on the page: the next question's answer may be written in the same slot, and must not hide the earlier one.
   */
  corrects?: true;
  /** A decision that ended because another one took its place: the card that asks it now (th-), or the question of this card that replaced it (ask-). Nothing else on this card changed with it. */
  replacedBy?: string;
  /**
   * Its kind is the agent's own word (the card line's state, reply-said.ts), not
   * the rule's guess (answerSays): a later write that only guesses never changes it between holding
   * words and news (thread-requests-replies.ts mergedSays).
   */
  said?: true;
  /**
   * The write its words came in: the chat message whose card line it was, else the op call. A second
   * door of that write adds to this reply, any other text is a reply of its own (thread-requests-replies.ts
   * sameWrite). Absent when no turn was known. An older build keeps the field unread.
   */
  write?: string;
  /**
   * Stored by place: under the message of his it answers. It answers that one and those of its number
   * before it. Absent (a reply stored before 2026-12-23, all under the first message): every message of
   * the number.
   */
  placed?: true;
  /**
   * The words of a card's summary, filed by the merge of this thread into another (thread-requests-replies.ts
   * fileMergedWords): that merge's Undo takes it off once the summary says them again. It stays while the merge stands.
   * The thread's own id: filed by an Undo that put another card's words here, or where a write took the message that said
   * them away (thread-requests-write.ts summariesSaid), so by no merge that can stand.
   */
  carried?: string;
  /** The thread whose merge into this one this message tells of (merge-message.ts): what the merge left open, or only that it came in. Added 2026-12-28. */
  mergeOf?: string;
  /** The one message that holds what the task's report says under this decision, left open while the card says other words (report-said.ts sayUnderOpen): the next report's words take its place. Added 2026-12-26. */
  explains?: string;
  /** Of a question left open: the end of its words is what its task's report of that time put there, so the next report takes that part's place (report-said.ts). It says nothing once the words no longer end with it. */
  reported?: { text: string; at: string };
  /** Of a question: what it said before, each with its time, the oldest first (ask-wordings.ts). Never served to a page. An older version keeps it unread. Added 2026-12-29. */
  wordings?: AskWording[];
  /** Of a question put with no words of its own onto a message said before it: its words are not said for that question, till others are (report-said.ts worded). Never served. Added 2026-12-30. */
  askedOver?: true;
  /** With `wordings`: when its words were last put otherwise. `at` stays the time it was asked. */
  wordedAt?: string;
  /** The decision these words of the task's report stood under till others took their place (report-said.ts keptBehind): behind Earlier, and a card he looks at does not draw them till it is drawn anew. Added 2026-12-27. */
  stoodUnder?: string;
  /** Only while a write runs: the words it puts on the card went into this message, which names it once it has its id (thread-message-numbers.ts). Never stored. */
  onCard?: true;
  /** Only while a write runs: the places outside a message where it puts these words too, his message's id, `opener` or `description`; each names this message once it has its id (which-message-name.ts). Never stored. */
  putOn?: string[];
}

/**
 * A reply that answered him, not news on the way to one: told by where its words came from (a turn's own reply to him),
 * never by the label the agent gave them: a full answer can carry a progress label, and trusting the label would take it
 * off the user's page. A decision the user acted on is what was said then. Pure.
 */
export const isAnswerToHim = (r: Pick<ThreadReply, 'kind' | 'from' | 'acted'>): boolean => (r.kind === 'ask' ? !!r.acted : r.kind === 'answer' || r.from === 'answer');

/** A decision that came with words to the user: one message, which carries the choices, so the two are never shown apart. Pure. */
export const carriesWords = (r: Pick<ThreadReply, 'kind' | 'from'>): boolean => r.kind === 'ask' && r.from === 'answer';

/** Added to ThreadMessage and ThreadOpener (a message's number and the rest: thread-message-numbers.ts). */
export interface RequestFields extends ItemFields {
  /** The number of the request this message belongs to (every message of it carries it). */
  req?: number;
  /** The Request this message is in: the id of its record on the thread (request-records.ts OrgThread `reqs`). Added 2026-12-30; an older release keeps it unread. */
  in?: string;
  /** The node that gave the number, when the thread came from another node (thread_move): numbers are per node. */
  reqNode?: string;
  /** His message is part of the question of this one of his (threads_request_response): the agent's word that it asks it again, or the box he typed it in (thread-requests-write.ts askedIn). Read by same-question.ts headsOf alone. */
  sameAs?: string;
  /** The first messages of the Requests the agent said this one asks again (same="#8"), kept apart from `sameAs`, which holds one place and the box he typed in too (same-question.ts saidAgain). Additive: an older release keeps it unread. */
  asksAgain?: string[];
  /** His message is a new question that builds on the answer to this one of his (threads_request_response): the agent's word. */
  followsTo?: string;
  /** He (or an agent for him) took it out of the question it was joined to: the message it pointed at, so it can go back (request-apart.ts). */
  apartFrom?: string;
  /** The title of the Request this message is in, in the agent's words (threads_request_response), on the message it stands on (request-groups.ts): with none on any message of it, it is no Request. His own words stay as typed. */
  asks?: string;
  /** With `asks`: that Request's description, what is wanted and why in a line. */
  asksAbout?: string;
  /** On the request's head only: its round letter in its thread (A, B, ...). */
  round?: string;
  /** On the request's head only: the node's replies to it, oldest first. */
  replies?: ThreadReply[];
  /** The highest place a reply of this request had whose message is gone (report-said.ts standAgain): a name is given once, so the next reply takes a later one (nextPlace). Absent: none went. */
  namedTo?: number;
  /**
   * A message of his that is no request: his act on a reply (`act`, as an older release filed his thanks), or his choice on a decision. It
   * names the request it acted on (its number, and the numbering node when another); it opens no round.
   */
  reactsTo?: { req: number; reqNode?: string };
  /**
   * The mark (answerMark: its time and words) of the answer slot on this message that is a reply already: it is never
   * filed again, wherever the message or its reply goes (a split, a merge). Other
   * words in the slot (a correction, a part replaced by its result, an older release's write) are filed
   * (review round 2: identity by a mark, never by words).
   */
  answerFiled?: string;
  /**
   * On a request's head only: a title and summary of his words a small model wrote until 2026-12-28.
   * None is made any more (the agent titles a request on its card line); a stored one still names a
   * sub-thread branched out of it (thread-branch-out.ts branchTitleOf).
   */
  readable?: ReadableVersion;
}

/** The mark an answer slot carries once it is a reply (RequestFields.answerFiled): answer-mark.ts. */
export { answerMark } from './answer-mark.js';

/** Added to OrgThread: its number on its node (T12); its messages' next number and artifacts (thread-message-numbers.ts). */
export interface RequestThreadFields extends ItemThreadFields { tno?: number }

/** One request's status. The ONE rule: requestStatus. */
export const REQUEST_STATUSES = ['needs', 'fyi', 'working', 'done'] as const;
export type RequestStatus = typeof REQUEST_STATUSES[number];


type ReqMessage = ViewMessage & RequestFields & { answers?: { ask_id: string }; re?: string; images?: string[] };
type ReqOpener = NonNullable<ViewThread['opener']> & RequestFields;
/** A thread as this module reads it. */
export type RequestThread = ViewThread<ReqMessage> & RequestThreadFields & {
  id?: string;
  opener?: ReqOpener;
  askId?: string;
  /** The card Walnut opened for the task's question, and that question's place here (thread-report-ask.ts). */
  askThread?: { id: string; at?: string };
  was?: readonly string[];
  reportAsk?: { id: string; ask?: string; options?: readonly string[] };
  /** That question read onto the card (withHeldAsk): `askId` is the item's id then. */
  heldAsk?: { id?: string };
  options?: ReadonlyArray<{ label: string }>;
  /** Which of the user's own kinds the decision it asks is (OrgThread.userKind). */
  userKind?: UserKind;
  needsAt?: string;
  closed?: { by: string; how?: string; at?: string };
  movedTo?: unknown;
  mergedInto?: unknown;
  /** Its decision is asked in a task (thread-task-ask.ts): he answers it there. */
  askedIn?: { answered?: boolean };
};

export interface ThreadRequestView {
  /** Its number; absent on a request of a thread not numbered yet (written before the switch). */
  no?: number;
  /** The node that numbered it, when another node did. */
  node?: string;
  round: string;
  /** Who asked: his message (`person`), or the source of the node's first post (mail, task, letter, trigger, node). */
  from: string;
  /** His messages that make it, in order (none for a first post). */
  messageIds: string[];
  at: string;
  replies: ThreadReply[];
  status: RequestStatus;
  /** Read from the thread as it was before numbers: derived on every read. */
  derived?: true;
  /** Replies stored under another request that answer this one too (ThreadReply.for): that request's number and the reply's name. */
  shared?: Array<{ no: number; name: string }>;
}

/** A, B, ..., Z, AA, AB, ...: the round letter of the `i`-th request of a thread (0-based). */
export function roundLetter(i: number): string {
  let n = Math.max(0, Math.floor(i));
  let out = '';
  do { out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return out;
}

/** The round of a thread's first request. */
export const FIRST_ROUND = roundLetter(0);

/** The place of a reply name (A2 -> 2), or 0. */
export function replyPlace(name: string): number {
  const m = /(\d+)$/.exec(name);
  return m ? Number(m[1]) : 0;
}

/** The place the next reply beside `replies` takes: after each of theirs, and after one gone since (RequestFields.namedTo, of the messages `heads` they stand under). Pure. */
export const nextPlace = (replies: ReadonlyArray<{ name?: unknown }>, ...heads: ReadonlyArray<{ namedTo?: unknown }>): number =>
  Math.max(0, ...replies.map((r) => (isStr(r.name) ? replyPlace(r.name) : 0)), ...heads.map((h) => (validNo(h.namedTo) ? h.namedTo : 0))) + 1;

/** A request's key in its thread: its number with the node that gave it (numbers are per node). */
export const requestKey = (req: number, node?: string): string => `${node ?? ''}#${req}`;
/**
 * One reply by name, as his Acknowledge by reply name names it in its Undo (thread-ack-undo.ts boxes)
 * and a skipped name is told: `#<req> <name>`, `<node>#<req> <name>` when another node numbered it.
 */
export const replyBox = (n: { req: number; node?: string; name: string }): string => `${requestKey(n.req, n.node)} ${n.name}`;
/** The reply a replyBox names; null for any other id of a box. */
export function replyOfBox(box: string): { req: number; node?: string; name: string } | null {
  const m = /^(.*)#(\d+) (\S+)$/.exec(box);
  return m ? { req: Number(m[2]), ...(m[1] ? { node: m[1] } : {}), name: m[3]! } : null;
}
/** The request a message of his is on: the one it is numbered in, or the one it acts on (reactsTo). Pure. */
export const requestOn = (m: { req?: number; reqNode?: string; reactsTo?: { req: number; reqNode?: string } }): { req: number; reqNode?: string } | undefined => (m.req !== undefined ? { req: m.req, ...(m.reqNode ? { reqNode: m.reqNode } : {}) } : m.reactsTo);
export function splitRequestKey(key: string): { node: string; req: number } {
  const k = key.lastIndexOf('#');
  return { node: key.slice(0, k), req: Number(key.slice(k + 1)) };
}

/** A thread record that holds no conversation (a merged or moved thread's pointer). */
export const isPointerThread = (t: { messages: readonly unknown[]; opener?: unknown }): boolean => !t.messages.length && !t.opener;

/** What ends a stored decision, and what keeps one open by its own mark: decision-mark.ts. */
export { actSettlesDecision, decisionSettled };

/** He answered it: a choice, or his own words. Pure. */
export const answeredByHim = (r: { acted?: { how?: string; ended?: true } }): boolean => r.acted?.how === 'choice' || !!r.acted?.ended;

/** An act he made himself: neither the old marks read as one, nor the node's done, nor words that only tell. */
export const hisOwnAct = (how: string | undefined): boolean => !!how && how !== 'legacy' && how !== 'done' && how !== 'told';

/** What a reply says, as one word: its kind, and whether it only tells how the work goes. */
export type ReplySays = Pick<ThreadReply, 'kind' | 'told'>;
/** Words that only tell how the work goes: they ask nothing of him and answer nothing. */
export const TOLD: ReplySays = { kind: 'update', told: true };
export const isTold = (r: { told?: boolean } | undefined): boolean => r?.told === true;
/** The act on a reply, his or the node's done: the mark of words that only tell is none, so an act may still come. */
export const actedOn = (r: Pick<ThreadReply, 'acted'>): ThreadReply['acted'] => (r.acted?.how === 'told' ? undefined : r.acted);

/** A reply that says `says` now: `told` and its mark come and go together, and an act on it stays. The same object when nothing changes. */
export function sayingNow<T extends Pick<ThreadReply, 'kind' | 'told' | 'at' | 'acted' | 'unread'>>(r: T, says: ReplySays): T {
  const told = isTold(says) && says.kind === 'update' && !r.unread;
  const act = actedOn(r);
  const acted = act ?? (told ? { at: r.at, how: 'told' as const } : undefined);
  if (r.kind === says.kind && isTold(r) === told && ('told' in r) === told && r.acted?.how === acted?.how && r.acted?.at === acted?.at) return r;
  const { told: _told, acted: _acted, ...rest } = r;
  return { ...rest, kind: says.kind, ...(told ? { told: true as const } : {}), ...(acted ? { acted } : {}) } as T;
}

/**
 * Something on the thread, as stored, is still his: a decision that stands, or news he has not acted on.
 * A done said over it is no done: it would fold the card, and a day later close it, with that unread
 * (2026-12-23). A thread whose replies were never stored says nothing here. Pure.
 */
export function stillHis(t: RequestThread): boolean {
  const heads = [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>;
  return heads.some((h) => {
    const rs = validReplies(h?.replies);
    return !!standingAsk(rs, t) || newsOpen(rs);
  });
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is string => isStr(v) && Number.isFinite(Date.parse(v));

/**
 * What a reply as kept says: THE one place an old one is read. A file, a session's host or a phone of before
 * 2026-12-24 calls words that only tell how the work goes `working`. Pure.
 */
export const saysAsKept = (r: { kind?: unknown; told?: unknown }): { kind?: unknown; told?: true } =>
  r.kind === 'working' ? TOLD : { kind: r.kind, ...(r.told === true && r.kind === 'update' ? { told: true as const } : {}) };

/** One stored reply as kept, or null (a hand edit, a bad sync): a malformed reply is dropped, never thrown on. */
function validReply(r: unknown): ThreadReply | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Partial<ThreadReply>;
  const says = saysAsKept(x);
  if (!isStr(x.name) || !isStr(x.text) || !isTime(x.at) || !isTime(x.filedAt)) return null;
  if (!(REPLY_KINDS as readonly string[]).includes(says.kind as string) || !(REPLY_SOURCES as readonly string[]).includes(x.from as string)) return null;
  let out = x as ThreadReply;
  if (x.acted !== undefined && !(x.acted && typeof x.acted === 'object' && isTime(x.acted.at) && (REPLY_ACTS as readonly string[]).includes(x.acted.how))) { const { acted: _bad, ...rest } = out; out = rest; }
  if (out.acted?.pick !== undefined && !storedPick(out.acted.pick)) { const { pick: _bad, ...acted } = out.acted; out = { ...out, acted }; }
  if (out.acted?.there !== undefined && !(isStr(out.acted.there?.thread) && (out.acted.there.task === undefined || isStr(out.acted.there.task)) && (out.acted.there.words === undefined || isStr(out.acted.there.words)))) { const { there: _bad, ...acted } = out.acted; out = { ...out, acted }; }
  if (x.for !== undefined && !(Array.isArray(x.for) && x.for.every((n) => Number.isSafeInteger(n) && n >= 1))) { const { for: _bad, ...rest } = out; out = rest; }
  if (x.options !== undefined && !(Array.isArray(x.options) && x.options.every(isStr))) { const { options: _bad, ...rest } = out; out = rest; }
  if (x.choices !== undefined && !storedChoices(x.choices)) { const { choices: _bad, ...rest } = out; out = rest; }
  if (x.userKind !== undefined && !isStr(x.userKind)) { const { userKind: _bad, ...rest } = out; out = rest; }
  if (x.undecided !== undefined && x.undecided !== true) { const { undecided: _bad, ...rest } = out; out = rest; }
  if (x.voidWhy !== undefined && !isStr(x.voidWhy)) { const { voidWhy: _bad, ...rest } = out; out = rest; }
  if (x.keptOpen !== undefined && !isTime(x.keptOpen)) { const { keptOpen: _bad, ...rest } = out; out = rest; }
  if (x.replaces !== undefined && (!isStr(x.replaces) || x.replaces === x.name)) { const { replaces: _bad, ...rest } = out; out = rest; }
  if (x.replacedBy !== undefined && !isStr(x.replacedBy)) { const { replacedBy: _bad, ...rest } = out; out = rest; }
  if (x.noAnswer !== undefined && x.noAnswer !== true) { const { noAnswer: _bad, ...rest } = out; out = rest; }
  if ((x.asks !== undefined && !isStr(x.asks)) || (x.asksAbout !== undefined && !isStr(x.asksAbout))) { const { asks: _bad, asksAbout: _about, ...rest } = out; out = rest; }
  if (x.byName !== undefined && x.byName !== true) { const { byName: _bad, ...rest } = out; out = rest; }
  if (x.othersWaited !== undefined && !isTime(x.othersWaited)) { const { othersWaited: _bad, ...rest } = out; out = rest; }
  if (x.placed !== undefined && x.placed !== true) { const { placed: _bad, ...rest } = out; out = rest; }
  if (x.carried !== undefined && !isStr(x.carried)) { const { carried: _bad, ...rest } = out; out = rest; }
  if (x.reported !== undefined && !(isStr((x.reported as { text?: unknown } | null)?.text) && isStr((x.reported as { at?: unknown }).at))) { const { reported: _bad, ...rest } = out; out = rest; }
  if (x.explains !== undefined && !isStr(x.explains)) { const { explains: _bad, ...rest } = out; out = rest; }
  if (x.stoodUnder !== undefined && !isStr(x.stoodUnder)) { const { stoodUnder: _bad, ...rest } = out; out = rest; }
  if (x.wordings !== undefined && !validWordings(x.wordings)) { const { wordings: _bad, ...rest } = out; out = rest; }
  if (x.write !== undefined && !isStr(x.write)) { const { write: _bad, ...rest } = out; out = rest; }
  if (x.said !== undefined && x.said !== true) { const { said: _bad, ...rest } = out; out = rest; }
  if (x.unread !== undefined && !(x.unread && isTime(x.unread.at) && validWriter(x.unread.by) && (x.unread.was === undefined || (!!x.unread.was && typeof x.unread.was === 'object')))) { const { unread: _bad, ...rest } = out; out = rest; }
  return sayingNow(out, says as ReplySays);
}

/** A head's replies as kept: the well-formed ones. Pure. */
export function validReplies(v: unknown): ThreadReply[] {
  if (!Array.isArray(v)) return [];
  const out: ThreadReply[] = [];
  for (const r of v) { const ok = validReply(r); if (ok) out.push(ok); }
  return out;
}

const validNo = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const validReqNode = (v: unknown): v is string => isStr(v) && v.length > 0 && v.length <= 128;
const validReactsTo = (v: RequestFields['reactsTo']): boolean => !!v && typeof v === 'object' && validNo(v.req) && (v.reqNode === undefined || isStr(v.reqNode));

/**
 * A message's or first post's number as normalizeRequestFields keeps it (its node too), and whether it
 * keeps a reaction, without reading its replies: what a scan of a whole node needs (the note's number,
 * thread-capture-said.ts), cheap on a long file. Pure.
 */
export function requestNumberOf(x: RequestFields): { req: number | undefined; reqNode: string | undefined; reacts: boolean } {
  return {
    req: validNo(x.req) ? x.req : undefined,
    reqNode: validReqNode(x.reqNode) ? x.reqNode : undefined,
    reacts: x.reactsTo !== undefined && validReactsTo(x.reactsTo),
  };
}

/**
 * The requests' fields of a message or first post as an older or another writer may have left them:
 * each kept only well-formed, else taken off (a number, its node, a round, replies, a reaction), so
 * no malformed field ever stops a write (review 2026-12-08, finding 7). In place on a fresh copy. Pure.
 */
export function normalizeRequestFields<T extends RequestFields>(x: T): T {
  if (x.req === undefined && x.reqNode === undefined && x.round === undefined && x.replies === undefined && x.reactsTo === undefined && x.answerFiled === undefined && x.readable === undefined) return x;
  const drop: Array<keyof RequestFields> = [];
  if (x.req !== undefined && !validNo(x.req)) drop.push('req');
  if (x.reqNode !== undefined && !validReqNode(x.reqNode)) drop.push('reqNode');
  if (x.round !== undefined && !(isStr(x.round) && /^[A-Z]{1,4}$/.test(x.round))) drop.push('round');
  if (x.answerFiled !== undefined && !(isStr(x.answerFiled) && x.answerFiled.length <= 64)) drop.push('answerFiled');
  if (x.readable !== undefined && !(x.readable && typeof x.readable === 'object' && (['title', 'summary', 'lang', 'at', 'of'] as const).every((k) => isStr(x.readable![k])))) drop.push('readable');
  if (x.reactsTo !== undefined && !validReactsTo(x.reactsTo)) drop.push('reactsTo');
  const replies = x.replies === undefined ? undefined : validReplies(x.replies);
  const repliesBad = x.replies !== undefined && !(Array.isArray(x.replies) && replies!.length === x.replies.length && replies!.every((r, i) => r === (x.replies as unknown[])[i]));
  if (!drop.length && !repliesBad) return x;
  const out = { ...x };
  for (const k of drop) delete out[k];
  if (repliesBad) { if (replies!.length) out.replies = replies; else delete out.replies; }
  return out;
}

/** A thread number as kept, else none. */
export const validTno = (v: unknown): v is number => validNo(v);

const KIND_RANK: Record<ReplyKind, number> = { update: 1, answer: 2, ask: 3 };
const rankOf = (s: ReplySays): number => (isTold(s) ? 0 : KIND_RANK[s.kind]);
export const higherSays = (a: ReplySays, b: ReplySays): ReplySays => (rankOf(b) > rankOf(a) ? b : a);

/**
 * A stored decision reply still waits on him: THE one rule, for the status (requestStatus) and for
 * the write that reads his words as a choice (thread-requests-write.ts openAsks). It stands until:
 * - he answers it (a choice, a close; actSettlesDecision), or the thread closes;
 * - the node replaces it: the thread asks another decision now (another decision id);
 * - the node takes it back: its own write moves the thread to a state other than needs.
 * His words on another request never end it: when they move the thread out of needs, the write
 * layer keeps the decision open on its reply (`keptOpen`), until the node says where the thread
 * stands. A reply with no mark (written before the mark, or by an older build) reads as it did:
 * standing while the thread waits on him. One left open though he never made it (`undecided`, undecided.ts) stands by that
 * mark: past the thread's next question and later answers too. Pure.
 */
export function askStands(r: ThreadReply, t: Pick<RequestThread, 'state' | 'askId' | 'closed'>): boolean {
  if (r.kind !== 'ask' || t.closed || decisionSettled(r)) return false;
  if (r.undecided && r.keptOpen) return waitsByMark(r);
  if (r.askId && t.askId && r.askId !== t.askId) return false;
  return t.state === 'needs' || !!r.keptOpen;
}

/** A request's decision that waits on him: its newest ask, when no later result settled it and it stands (askStands); else null. Pure. */
export function standingAsk(replies: readonly ThreadReply[], t: Pick<RequestThread, 'state' | 'askId' | 'closed'>): ThreadReply | null {
  let lastAsk = -1;
  let lastAnswer = -1;
  // Newest by when it was asked: an older question stored only as it is answered (fileHeldAsk) stands last in the list and hides none asked after it.
  // One question stored twice is the later copy, whatever its clock says.
  const older = (r: ThreadReply, than: ThreadReply | undefined): boolean => !!than && r.at < than.at && r.askId !== than.askId;
  replies.forEach((r, i) => { if (r.kind === 'ask' && !(r.undecided && r.keptOpen)) { if (!older(r, replies[lastAsk])) lastAsk = i; } else if (r.kind === 'answer') lastAnswer = i; });
  // An ask a later result settled is history; only the newest ask can wait on him, or one left open undecided (it never hides the card's own: a merge puts it after that one).
  if (lastAsk >= 0 && lastAsk > lastAnswer && askStands(replies[lastAsk]!, t)) return replies[lastAsk]!;
  return [...replies].reverse().find((r) => r.undecided && r.keptOpen && askStands(r, t)) ?? null;
}

/**
 * The ONE rule for a request's status, from what is stored:
 * - done: its thread is closed, or the last result (answer) is acted on and nothing else is open;
 * - needs: a decision on it waits on him (standingAsk: its newest ask reply, standing by askStands);
 * - fyi: words for him he has not acted on (an update or an answer);
 * - working: otherwise (no reply yet, holding words only, or he read the news and the result is still to come).
 * Holding words ("OK, understood") are never for him: they leave a request In progress. Pure.
 */
export function requestStatus(replies: readonly ThreadReply[], t: Pick<RequestThread, 'state' | 'askId' | 'closed'>): RequestStatus {
  if (t.closed) return 'done';
  const open = replies.filter((r) => !r.acted);
  const last = (k: ReplyKind) => { for (let i = replies.length - 1; i >= 0; i--) if (replies[i]!.kind === k) return i; return -1; };
  const lastAsk = last('ask');
  const lastAnswer = last('answer');
  if (standingAsk(replies, t)) return 'needs';
  if (newsOpen(open)) return 'fyi';
  if (lastAnswer >= 0 && replies[lastAnswer]!.acted && lastAnswer >= lastAsk) return 'done';
  return 'working';
}

/** The requests of a thread, in order (a first post first). Pure. */
export function requestsOf(t: RequestThread): ThreadRequestView[] {
  if (isPointerThread(t)) return [];
  const out: ThreadRequestView[] = [];
  const byNo = new Map<string, ThreadRequestView>();
  const keyOf = requestKey;
  const pushed = new Set<ThreadRequestView>();
  const legacy = derivedOf(t);
  if (t.opener) {
    const o = t.opener;
    if (o.req !== undefined) {
      const v: ThreadRequestView = { no: o.req, ...(o.reqNode ? { node: o.reqNode } : {}), round: o.round ?? FIRST_ROUND, from: o.from, messageIds: [], at: o.at, replies: mergedReplies(t, postReplies(t, validReplies(o.replies))), status: 'working' };
      byNo.set(keyOf(o.req, o.reqNode), v);
      out.push(v);
    } else {
      const d = legacy.opener;
      if (d) out.push(d);
    }
  }
  for (const m of t.messages) {
    // His reaction or choice: an act on a request, not one of its own.
    if (m.reactsTo) continue;
    if (m.req === undefined) {
      // A message filed while the switch was off: its exchange, as before.
      const d = legacy.byMessage.get(m.id);
      if (d && !pushed.has(d)) { out.push(d); pushed.add(d); }
      continue;
    }
    const key = keyOf(m.req, m.reqNode);
    let v = byNo.get(key);
    if (!v) {
      v = { no: m.req, ...(m.reqNode ? { node: m.reqNode } : {}), round: m.round ?? FIRST_ROUND, from: 'person', messageIds: [], at: m.at, replies: [], status: 'working' };
      byNo.set(key, v);
      out.push(v);
    }
    v.messageIds.push(m.id);
    if (m.round && v.round !== m.round && !v.replies.length) v.round = m.round;
    if (m.replies?.length) v.replies.push(...mergedReplies(t, validReplies(m.replies)));
  }
  const sharedIn = new Map<ThreadRequestView, ThreadReply[]>();
  for (const v of out) {
    if (v.derived) continue;
    v.replies.sort((a, b) => replyPlace(a.name) - replyPlace(b.name) || a.filedAt.localeCompare(b.filedAt));
    for (const r of v.replies) for (const no of r.for ?? []) {
      const other = byNo.get(keyOf(no, v.node));
      if (!other || other === v) continue;
      (other.shared ??= []).push({ no: v.no!, name: r.name });
      // A question put under another Request that he is through with is what answered this one: what comes of his choice is said there.
      (sharedIn.get(other) ?? sharedIn.set(other, []).get(other)!).push(r.kind === 'ask' && r.acted && !askStands(r, t) ? { ...r, kind: 'answer' } : r);
    }
  }
  out.forEach((v, i) => {
    const extra = sharedIn.get(v);
    const replies = extra ? [...v.replies, ...extra].sort((a, b) => a.at.localeCompare(b.at)) : v.replies;
    v.status = requestStatus(replies, t);
    // The newest request is the one the thread's state speaks for (openThreadStatus), unless an older one
    // holds the decision the thread waits on (then that one is its Needs you).
    if (i === out.length - 1) v.status = openThreadStatus(v.status, replies, t, out.some((x, j) => j < i && x.status === 'needs'));
  });
  return out;
}

/**
 * The status of an open thread's NEWEST request, by where the thread stands (the QA walk of
 * 2026-12-09 on a copy of real data): the request the thread's state speaks for. Older requests keep
 * their own status. The table, one row per old group, is in docs/reference/threads.md ("The old
 * groups on the retired request view"); tests/core/org/thread-request-old-groups.test.ts enumerates every old
 * group, reason and thread state from the source. In short, a result he read is Done only while
 * nobody else still has the thread:
 * - waits on someone else (`pending`: handed to a team or something outside, a quiet thread, or
 *   placed in Waiting or Working after his Acknowledge): In progress, never Done; the node's first
 *   post or a summary line there is no news for him (the old list's rule), so only unread words under
 *   his own message (a result, or interim words with news) keep it his to read (`fyi`). His Acknowledge itself (Acknowledged, the node deciding, or placed to close) is Done;
 * - the node says it works on it (`new`, `working`): In progress;
 * - the node says it waits on him (`needs` with no decision stored: a question in its words): Needs you,
 *   his to read (`fyi`) while words there are unread; when an older request holds the decision, that
 *   one is the thread's Needs you and this one keeps its own status;
 * - its decision is asked in a task (`askedIn`, not answered yet): In progress, the task has it;
 * - the result is in (`answered`) and he read it: Done.
 * A decision that stands is Needs you whatever the state (requestStatus). Pure.
 */
export function openThreadStatus(s: RequestStatus, replies: readonly ThreadReply[], t: RequestThread, olderNeeds = false): RequestStatus {
  if (t.closed || s === 'needs') return s;
  // The node says it waits on him: Needs you, or his to read (`fyi`) while his words there are unread
  // (an older request holding the decision is the thread's Needs you: this one keeps its own status).
  if (t.state === 'needs' && olderNeeds) return s;
  // A decision held on it (a task's held ask, or choices) is Needs you, words unread there or not: the held
  // ask is read onto the thread with no reply of its own (thread-report-ask.ts withHeldAsk), so no standing
  // ask says it (2026-12-18: the task asked again after his answered question, and the card read as his
  // to read only). Not `ask`: that is the thread's request line, set on most threads, plain words included.
  if (t.state === 'needs' && !(t.askedIn && !t.askedIn.answered)) return s === 'fyi' && !t.heldAsk && !t.options?.length ? s : 'needs';
  if (s === 'working') return s;
  if (t.askedIn && !t.askedIn.answered) return s === 'done' ? 'working' : s;
  if (t.state === 'new' || t.state === 'working') return s === 'done' ? 'working' : s;
  if (t.state !== 'pending') return s;
  if (isKnown(t as RequestThread & { state: string })) {
    const to = placedSinceAck(t)?.to;
    if (s === 'done' && (resultOver(t as Parameters<typeof resultOver>[0]) || (to !== 'waiting' && to !== 'working'))) return s;
  }
  // Only words under his own message keep it his to read there (the old list's hasUnreadReply:
  // each message of his shows its own reply, a result or interim words with news); the node's first
  // post and a summary line are no news on a thread someone else has.
  return s === 'fyi' && replies.some((r) => !r.acted && (r.kind === 'answer' || (r.kind === 'update' && r.from === 'answer'))) ? s : 'working';
}

/** The requests of a thread with no numbers yet, from its exchanges: each exchange one request, its answer its reply. */
function derivedOf(t: RequestThread): { opener?: ThreadRequestView; byMessage: Map<string, ThreadRequestView> } {
  const byMessage = new Map<string, ThreadRequestView>();
  const needsLegacy = (t.opener && t.opener.req === undefined) || t.messages.some((m) => m.req === undefined);
  if (!needsLegacy) return { byMessage };
  let opener: ThreadRequestView | undefined;
  let i = 0;
  const views: ThreadRequestView[] = [];
  for (const x of exchangesOf(t)) {
    const round = roundLetter(i++);
    if (x.opener) {
      opener = { round, from: x.opener.from, messageIds: [], at: x.opener.at, replies: postReplies(t, [openerReply(x.opener, round, x.known)]), status: 'working', derived: true };
      views.push(opener);
      continue;
    }
    const replies = x.answer ? [answerReply(x.answer, round, x.known, x.messages.find((m) => m.readAt)?.readAt)] : [];
    const v: ThreadRequestView = { round, from: 'person', messageIds: x.messages.map((m) => m.id), at: x.messages[0]!.at, replies, status: 'working', derived: true };
    for (const m of x.messages) byMessage.set(m.id, v);
    views.push(v);
  }
  // A decision the thread waits on, written before the switch: it hangs under the newest request.
  if (t.state === 'needs' && !t.closed && (t.ask || t.options?.length)) {
    const last = views[views.length - 1];
    if (last) last.replies.push({ name: `${last.round}${last.replies.length + 1}`, at: t.needsAt ?? t.replyAt ?? last.at, filedAt: t.needsAt ?? last.at, kind: 'ask', text: descriptionOf(t) ?? t.ask ?? '', from: 'ask', ...(t.ask ? { ask: t.ask } : {}), ...(t.options?.length ? { options: t.options.map((o) => o.label), choices: choicesAsked(t)!.choices } : {}), ...(t.askId ? { askId: t.askId } : {}), ...(t.userKind ? { userKind: t.userKind } : {}) });
  }
  return { opener, byMessage };
}

/** What an answer slot says of its words: the result, or news while the work goes on. Both are his to read: words that only tell are told by the write that says so (reply-said.ts), never by how long they are. */
export const answerSays = (a: { interim?: boolean }): ReplySays => ({ kind: a.interim ? 'update' : 'answer' });

/** The same for a slot stored before replies had numbers: no write said what its words were, so they stay what the rule of then made them (up to 120 characters only told), and nothing old changes. */
export const oldAnswerSays = (a: { interim?: boolean; text: string }): ReplySays => (a.interim && a.text.trim().length <= 120 ? TOLD : answerSays(a));

/** A reply made from a slot stored before numbers, as its request numbered now or read from there holds it. */
export function answerReply(a: { text: string; at: string; interim?: boolean; filedAt?: string; sid?: string; host?: string; msgId?: string }, round: string, read: boolean, readAt?: string, place = 1): ThreadReply {
  const says = oldAnswerSays(a);
  return sayingNow({
    name: `${round}${place}`, at: a.at, filedAt: a.filedAt ?? a.at, kind: says.kind, text: a.text, from: 'answer',
    ...(a.sid ? { sid: a.sid } : {}), ...(a.host ? { host: a.host } : {}), ...(a.msgId ? { msgId: a.msgId } : {}),
    ...(read ? { acted: { at: readAt ?? a.at, how: 'legacy' as const } } : {}),
  }, says);
}

/** The node's first post as the first reply of the request it opens: words for him until he acts on them. */
export function openerReply(o: { text: string; at: string; sid?: string; host?: string }, round: string, read: boolean): ThreadReply {
  return {
    name: `${round}1`, at: o.at, filedAt: o.at, kind: 'update', text: o.text, from: 'opener',
    ...(o.sid ? { sid: o.sid } : {}), ...(o.host ? { host: o.host } : {}),
    ...(read ? { acted: { at: o.at, how: 'legacy' as const } } : {}),
  };
}

/**
 * THE rule of a first post that puts a question: its words
 * and the decision are one message, told by how they were written, never by their words. A card opened in needs, a letter's
 * and a Board choice's hold it as one reply from their first write (thread-requests-replies.ts fileOne). The card Walnut
 * opens for a task's question (held-marks.ts openedForAsk) is opened for that very item, so its first post is that question: written so
 * now, and one stored as plain words before reads so here, for every reader of the requests and for the next write. Pure.
 */
export function postReplies(t: Pick<RequestThread, 'opener' | 'askId' | 'askThread' | 'reportAsk' | 'heldAsk' | 'was'>, replies: ThreadReply[]): ThreadReply[] {
  const id = openedForAsk(t);
  if (!id) return replies;
  const its = t.reportAsk?.id === id ? t.reportAsk : undefined;
  // Read onto the card, the question goes by its item's id, which may be another than the place's (standingAskId).
  const askId = its && t.heldAsk && t.askId ? t.askId : id;
  if (!replies.some((r) => r.from === 'opener' || (r.askId === id && askId !== id))) return replies;
  return replies.map((r) => {
    if (r.from !== 'opener') return r.askId === id ? { ...r, askId } : r;
    const { acted, told: _told, ...words } = r;
    return { ...words, kind: 'ask', from: 'ask', askId, ...(its?.ask ? { ask: its.ask } : {}), ...(its?.options?.length ? { options: [...its.options] } : {}), ...(acted && hisOwnAct(acted.how) ? { acted } : {}) };
  });
}

/**
 * The same rule for a first post a merge filed among the kept card's replies before 2026-12-25 (thread-message-numbers.ts
 * carryFirstPosts files it so now): an update from the summary, unread, beside the question it was one message with. Told by
 * where it was and when it was written: a question that came from the same thread, written at the same time, says how it
 * ended; the first post of the card Walnut opened for the task's question (the mark the merge brought, of the post's own
 * time) is that question. Any other first post is a message of its own, his to read. Pure.
 */
export function mergedReplies(t: Pick<RequestThread, 'opener' | 'askId' | 'askThread' | 'reportAsk' | 'heldAsk' | 'was'>, replies: ThreadReply[]): ThreadReply[] {
  const post = (r: ThreadReply) => r.from === 'summary' && r.kind === 'update' && !!r.was && !wasQuestion(r);
  if (!replies.some(post)) return replies;
  const mark = askBrought(t), its = mark && t.reportAsk?.id === mark.id ? t.reportAsk : undefined;
  return replies.map((r) => {
    if (!post(r)) return r;
    const q = replies.find((x) => x !== r && wasQuestion(x) && x.at === r.at && x.was?.thread === r.was!.thread);
    if (q) return { ...r, ...(q.ask ? { ask: q.ask } : {}), ...(q.askId ? { askId: q.askId } : {}), acted: r.acted ?? q.acted ?? { at: r.filedAt, how: 'legacy' } };
    if (!mark || mark.at !== r.at || replies.some((x) => x.askId === mark.id)) return r;
    return { ...r, kind: 'ask', askId: its && t.heldAsk && t.askId ? t.askId : mark.id, ...(its?.ask ? { ask: its.ask } : {}), ...(its?.options?.length ? { options: [...its.options] } : {}) };
  });
}

/** It put a question to him once, whatever it is now. */
export const wasQuestion = (r: Pick<ThreadReply, 'kind' | 'ask' | 'askId'>): boolean => r.kind === 'ask' || !!r.ask || !!r.askId;

/**
 * The question the first post is one message with, among the replies of its request: the first of them (a reply's name is
 * given once, so the one its opening write filed), or the one that write filed beside its words (stored before 2026-12-24).
 * A letter's words and its question are the letter, whose own time the post has: the first question there. Null for words
 * that ask nothing: those are a message of their own. Pure.
 */
export function postAsk(round: string, replies: readonly ThreadReply[], from?: string): ThreadReply | null {
  const first = replies.find((r) => r.name === `${round}1`);
  if (!first) return null;
  if (first.from !== 'opener') return wasQuestion(first) ? first : null;
  return replies.find((r) => r !== first && wasQuestion(r) && (from === 'letter' || r.at === first.at)) ?? null;
}

/** At most this many replies one Acknowledge names by name (`ack_replies`): more than any card holds (thread-answer-ack.ts ACK_ANSWERS_MAX). */
export const ACK_REPLIES_MAX = 1000;

/**
 * `ack_replies` as sent by the retired request view, or null when it is not one: 1 to ACK_REPLIES_MAX
 * items, each `{ req, name }` (a request's number, a reply's name such as A1) and `node` when another
 * node numbered it, `words` the reply as his card drew it. Pure.
 */
export function parseAckReplies(v: unknown): Array<{ req: number; node?: string; name: string; words?: string }> | null {
  if (!Array.isArray(v) || !v.length || v.length > ACK_REPLIES_MAX) return null;
  const out: Array<{ req: number; node?: string; name: string; words?: string }> = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') return null;
    const { req, node, name, words } = x as { req?: unknown; node?: unknown; name?: unknown; words?: unknown };
    if (!validNo(req) || !isStr(name) || !REPLY_NAME.test(name)) return null;
    if (node !== undefined && !(isStr(node) && node.length > 0 && node.length <= 128)) return null;
    if (words !== undefined && !isStr(words)) return null;
    out.push({ req, ...(node !== undefined ? { node } : {}), name, ...(words !== undefined ? { words } : {}) });
  }
  return out;
}

/** A numbered reply of `t`, read or not, holds `words`: they are on the card without the note that carries them. Pure. */
export function numberedHolds(t: RequestThread, words: string | undefined): boolean {
  return !!words?.trim() && requestsOf(t).some((v) => v.replies.some((r) => standsIn(words, r.text)));
}
