/**
 * The box of a thread card a Follow up was typed in (threads_box_input; thread-box-follow-up.ts), as
 * a send names it and as every hop carries it to the leader that files it: the console's and the
 * phone's send (session-chat.ts, session-send-v1.ts), the companion's relay frame and its held send,
 * a delivery saved for the leader (sessions/sent-without-leader.ts), a replica's send to its leader.
 * On the wire and in a stored record it is flat fields, `threadRe`, `threadReAt`, `threadReplies`, `threadReply` and `threadDrewTo`, beside the
 * `threadId` they belong to; an older hop drops them and the leader files the send as before.
 * No imports: every hop's module reads it.
 */

/**
 * What a daemon says (its bridge hello, its follower link's hello) when it carries a send's box on:
 * a hop that does not say it would drop the box, and the leader would then file the message as a
 * Follow up on the whole card. A box send is never handed to such a hop: it is refused as not sent,
 * his words staying in the box (cloud-session-send.ts, send-queue-sweep.ts, replica/write-port.ts).
 */
export const THREAD_BOX_CAP = 'thread-box-v1';

/**
 * His reply typed on a card of a task below (POST /tasks/:id/threads with `thread`) names its box too, in the
 * same two fields. A server that does not say it drops the box, and on a card waiting on his decision it
 * would take his words as the answer: the page sends it no box reply there (web PoppedThreadCard.tsx).
 */
export const THREAD_BOX_BELOW_CAP = 'thread-box-below-v1';

/**
 * A Branch out (core/org/thread-branch-out.ts): the split door's `request`
 * (a request whole, with its follow-ups, a sub-thread or a 409, never a part of it), and BRANCH_OUT
 * in a card's box replies. A server that does not say it would split one message, or file a Reply:
 * a client sends neither to it.
 */
export const THREAD_BRANCH_CAP = 'thread-branch-v1';

/**
 * His Acknowledge of a decision (core/org/decision-ack.ts) closes it with nothing chosen. A server that does not say it files
 * the press as words he typed: the question is over there too, but reads "Replied". The phone draws the key where this is said.
 */
export const DECISION_ACK_CAP = 'decision-ack-v1';

/**
 * What this server understands in a send beyond the oldest client's, said on both config reads
 * (`GET /api/config`, and `GET /api/v1/config` for the phone) so a client built for a newer or
 * older server asks before it sends one: THREAD_BOX_CAP, the box of a thread card a Follow up was
 * typed in (web/src/utils/server-sends.ts; ios-native ServerClientSettings.sendCapabilities).
 */
export const SEND_CAPABILITIES: readonly string[] = [THREAD_BOX_CAP, DECISION_ACK_CAP];

/** What the console's config read says (`GET /api/config`): those, and THREAD_BRANCH_CAP (the phone has no Branch out). */
export const WEB_SEND_CAPABILITIES: readonly string[] = [...SEND_CAPABILITIES, THREAD_BRANCH_CAP, THREAD_BOX_BELOW_CAP];

/** Why a box send was not handed to a host whose daemon cannot carry the box (THREAD_BOX_CAP). */
export function boxHopRefusal(hostName: string): string {
  // Read as it is on the box's "Not sent" line (web thread-card-answer.tsx FollowUp): short, and his words stay in the box.
  return `Not sent: ${hostName} is updating Walnut. Try again in a minute.`;
}

/**
 * The box a send names, as it came: `re` its id, `at` the time its Acknowledge drew (none: it drew
 * none). `replies`: the replies of that box's request his words answer (a Reply from one named reply
 * card: ["A1"], or the names a fold holds): the box is kept
 * whatever threads_box_input says, and only those replies are read (threads-model.ts fileMessage,
 * thread-requests-write.ts boxReplies). On the wire one field, the names joined by commas. Additive:
 * a hop or a server that does not know it files the send as before.
 * `reply`: the id (rp-...) of the one reply he pressed Reply on, checked against the thread as it is filed and stored as
 * the message's `replyTo` (2026-12-25): it goes before the names, the time and the box, so nothing is guessed. One the
 * thread does not hold is left out, never refused.
 * `drewTo`: how far the card before him went, as the time the server filed the newest message it drew (request-replied.ts
 * drawnTo): what was filed after it he has not seen, so his words read none of it, whatever the two clocks say. It also names
 * the messages up to there that had not been on his screen (drewLess): his act reads none of those either.
 */
export interface BoxRef { re: string; at?: string; replies?: string[]; reply?: string; drewTo?: string }

/** The node's own boxes, named by kind (thread-card-boxes-model.ts: the opener's and the summary's ack id). */
export const BOX_NODE_RE: ReadonlySet<string> = new Set(['opener', 'description']);
const MESSAGE_ID = /^tm-[a-f0-9]{6,32}$/;
/** A reply's id (thread-message-fields.ts REPLY_ID_RE, not imported: this module imports nothing). */
const REPLY_ID = /^rp-[\w-]{3,80}$/;
/** A reply's name in its request (thread-requests.ts): its round letter and its place, "A1". */
export const REPLY_NAME = /^[A-Z]{1,4}\d{1,4}$/;
/**
 * The reply name a Branch out from one card of the retired request view adds to the box's replies
 * (thread-branch-out.ts): Z0, which no reply holds (replies count from 1), beside the card's own name,
 * so the box passes every hop as a Reply's box does, and a server that does not know it files a Reply.
 */
export const BRANCH_OUT = 'Z0';
/**
 * The reply name of a Reply on words the thread does not hold (web box-reply-ref.ts boxUnread): A0, which no reply holds
 * (replies count from 1). A box named alone is read as it says now (thread-requests-write.ts boxReplies), and those are
 * words he did not reply to; a name nothing holds reads nothing, on a server from before too. The time beside it is the chat
 * card's he pressed Reply on, where he did it on one (ThreadMessage.fromCard).
 */
export const NO_REPLY = 'A0';
/**
 * The box of words he writes to the thread as a whole ("Reply to thread...", threads_light_card): the id of a message no thread
 * holds, so his words are about no box, read nothing on the card and are a message of their own. A Follow up that names no box at
 * all is his receipt for every answer the card shows (reads-nothing.ts typedOnItsCard). A server from before reads it the same way.
 */
export const WHOLE_THREAD = 'tm-000000000000';
/** At most this many reply names one box send names (a fold holds a few). */
const BOX_REPLIES_MAX = 50;

/**
 * The reply names a wire field holds ("A1,A2"), or none when it holds anything else. BRANCH_OUT is a
 * mark, not a reply: it takes no place of the BOX_REPLIES_MAX names (a fold's 50 names and the mark
 * pass whole). Pure.
 */
function replyNamesOf(v: unknown): string[] | undefined {
  if (typeof v !== 'string' || v.length > (BOX_REPLIES_MAX + 1) * 10) return undefined;
  const names = [...new Set(v.split(','))];
  const replies = names.filter((n) => n !== BRANCH_OUT).length;
  return replies <= BOX_REPLIES_MAX && names.every((n) => REPLY_NAME.test(n)) ? names : undefined;
}
const ISO = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/**
 * How far his act reads the card before him, one string: the time up to which it was drawn, then, where there are any, the ids of
 * the messages up to there that had not been on his screen: "<time> -rp-a,rp-b". One field, so every hop and every record that
 * carries the time carries them; one from before drops the whole field, as it drops any it does not know, and a release from
 * before that finds it stored compares the string as a time, with the same outcome. Read by `drewTime` and `drewNot`, never cut by hand.
 */
const LESS = ' -', LESS_MAX = 400;
export const drewTime = (drewTo: string): string => drewTo.split(LESS, 1)[0]!;
export function drewNot(drewTo: string | undefined): ReadonlySet<string> {
  const at = drewTo?.indexOf(LESS) ?? -1;
  return new Set(at < 0 ? [] : drewTo!.slice(at + LESS.length).split(','));
}
/** `drewTo` with `ids` as all that had not been on his screen, in place of any it names. Pure. */
export function drewLess<T extends string | undefined>(drewTo: T, ids: readonly string[]): T {
  return (drewTo && `${drewTime(drewTo)}${ids.length ? LESS + ids.slice(-LESS_MAX).join(',') : ''}`) as T;
}
/** The same as sent: a time and ids, or none. Pure. */
export function drewToOf(v: unknown): { drewTo?: string } {
  if (typeof v !== 'string') return {};
  const at = drewTime(v), ids = [...drewNot(v)];
  return ISO(at) && ids.every((id) => REPLY_ID.test(id)) ? { drewTo: drewLess(new Date(at).toISOString(), ids) } : {};
}

/**
 * A send's box as sent (`threadRe`, `threadReAt`, `threadReplies`, `threadReply`, `threadDrewTo`), or none: an id of his
 * message (tm-...) or a node box's kind; a time only as an ISO time, or "" for a node box drawn with
 * no time; replies only as reply names joined by commas (REPLY_NAME); the reply only as a reply's id. Anything else is ignored, never
 * refused (the send still goes). Pure.
 */
export function boxRefOf(re: unknown, at: unknown, replies?: unknown, reply?: unknown, drewTo?: unknown): BoxRef | undefined {
  if (typeof re !== 'string' || !(MESSAGE_ID.test(re) || BOX_NODE_RE.has(re))) return undefined;
  const time = ISO(at) || (at === '' && BOX_NODE_RE.has(re)) ? { at: at as string } : {};
  const names = replyNamesOf(replies);
  return { re, ...time, ...(names ? { replies: names } : {}), ...(typeof reply === 'string' && REPLY_ID.test(reply) ? { reply } : {}), ...drewToOf(drewTo) };
}

/** A box as a frame or a record carries it. */
export interface BoxWire { threadRe?: string; threadReAt?: string; threadReplies?: string; threadReply?: string; threadDrewTo?: string }

/** `b` as the wire's fields ({} for none). Pure. */
export function boxWire(b: BoxRef | undefined): BoxWire {
  return b ? { threadRe: b.re, ...(b.at !== undefined ? { threadReAt: b.at } : {}), ...(b.replies?.length ? { threadReplies: b.replies.join(',') } : {}), ...(b.reply ? { threadReply: b.reply } : {}), ...(b.drewTo ? { threadDrewTo: b.drewTo } : {}) } : {};
}

/** What a frame or a record carries a box in. */
export type BoxWireIn = { threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown; threadReply?: unknown; threadDrewTo?: unknown } | null | undefined;

/** The box a frame or a record carries, checked (boxRefOf). Pure. */
export function boxOfWire(x: BoxWireIn): BoxRef | undefined {
  return x ? boxRefOf(x.threadRe, x.threadReAt, x.threadReplies, x.threadReply, x.threadDrewTo) : undefined;
}

/**
 * What his press, or his words in a decision's own field, answer, as the page drew it: the question by its id, and the option he
 * pressed, whatever words he sent with it. The server credits that question alone (picked-question.ts; 2026-12-27: a page that
 * still drew the question before sent "Oak", and it was stored as his answer to the one that had taken its place). On the wire
 * `threadAsk` and `threadPick`, beside `threadId`; a hop that drops them leaves the words, read as an older page's are.
 * `drewTo` as a box's (BoxRef), in the same field of the wire.
 * `saw` (`threadSaw`), with his Acknowledge: the question as his card drew it (questionSaid). The node may ask it in other words
 * under the same id while the press waits or travels, and a question he never read is not his to close (held-send.ts
 * acksUnreadThere). A client that says none is judged by its own look before it sends, and by nothing here.
 * With no `threadId`, `threadAsk` names a thing a task's close left him, by the id of its box (sessions/hold-box.ts); every hop
 * carries it on (holdWire), and one that drops it leaves that thing waiting for him, answered or not.
 * With no `ask` it says `drewTo` alone: a decision may stand with no id (threads_pop_up off, and put up by another than its own
 * session), and his answer to it read what the card said he had not had, for nothing told the server so.
 */
export interface PressRef { ask?: string; pick?: string; drewTo?: string; saw?: string }
export interface PressWire { threadAsk?: string; threadPick?: string; threadDrewTo?: string; threadSaw?: string }
export type PressWireIn = { threadAsk?: unknown; threadPick?: unknown; threadDrewTo?: unknown; threadSaw?: unknown } | null | undefined;
const LABEL_MAX = 400, SAW_MAX = 2000;

/** A question and its choices as one text, to tell whether two are the same. Pure. */
export const questionSaid = (ask: string | undefined, options: readonly string[]): string => [ask ?? '', ...options].map((s) => s.replace(/\s+/g, ' ').trim()).join('\n').slice(0, SAW_MAX);

/** A press as sent, or none: an id with no space in it, and a label. Anything else is ignored, never refused. Pure. */
export function pressRefOf(ask: unknown, pick?: unknown, drewTo?: unknown, saw?: unknown): PressRef | undefined {
  if (typeof ask !== 'string' || !/^\S{1,200}$/.test(ask)) return undefined;
  return { ask, ...(typeof pick === 'string' && pick.trim() && pick.length <= LABEL_MAX ? { pick } : {}), ...drewToOf(drewTo), ...(typeof saw === 'string' && saw.trim() && saw.length <= SAW_MAX ? { saw } : {}) };
}
export const pressWire = (p: PressRef | undefined): PressWire => (p ? { ...(p.ask !== undefined ? { threadAsk: p.ask } : {}), ...(p.pick !== undefined ? { threadPick: p.pick } : {}), ...(p.drewTo ? { threadDrewTo: p.drewTo } : {}), ...(p.saw ? { threadSaw: p.saw } : {}) } : {});
export const pressOfWire = (x: PressWireIn): PressRef | undefined => (x ? pressRefOf(x.threadAsk, x.threadPick, x.threadDrewTo, x.threadSaw) : undefined);
/** The press of a send that names a thread: with no question named and in no box (whose own `drewTo` that is), how far the card went, alone. Pure. */
export function threadPressOf(x: BoxWireIn & PressWireIn): PressRef | undefined {
  const named = pressOfWire(x);
  if (named || !x || x.threadRe !== undefined || x.threadAsk !== undefined) return named;
  const alone = drewToOf(x.threadDrewTo);
  return alone.drewTo ? alone : undefined;
}
/** All a Follow up says beside its thread, box and press, from one frame or record onto the next. Pure. */
export const followUpWire = (x: BoxWireIn & PressWireIn): BoxWire & PressWire => ({ ...boxWire(boxOfWire(x)), ...pressWire(threadPressOf(x)) });
/** What a send that names no thread says: the thing a close left him whose box it was typed in, from one frame or record onto the next ({} for the chat). Pure. */
export const holdWire = (x: PressWireIn): PressWire => pressWire(pressOfWire(x));

/**
 * One entry his card drew at his press. No server reads such a list any more: his answer to a decision
 * reads that decision alone (choice-reads-seen.ts). This type and `seenWire` stay only while the page's
 * code still imports them (web/src/hooks/useSessionSend.ts); the page sends no list either.
 */
export interface SeenRef { id: string; at: string }

/** `seen` as the field `threadSeen` ({} for none), see SeenRef. Pure. */
export function seenWire(seen: readonly SeenRef[] | undefined): { threadSeen?: string } {
  return seen?.length ? { threadSeen: seen.map((s) => `${s.id}@${s.at}`).join(',') } : {};
}

/** The box and the press a frame or a record carries as a send's options (hints/hint-send.ts threadBox, threadPress), {} for none. Pure. */
export function threadBoxOf(x: BoxWireIn & PressWireIn): { threadBox?: BoxRef; threadPress?: PressRef } {
  const b = boxOfWire(x), p = threadPressOf(x);
  return { ...(b ? { threadBox: b } : {}), ...(p ? { threadPress: p } : {}) };
}

/** Of a send that names no question: how far the card before him went as he began it, {} where his client says nothing of it (request-replied.ts askedSince). Pure. */
export const drewToUnasked = (p: PressRef | undefined): { drewTo?: string } => (p?.drewTo && p.ask === undefined ? { drewTo: p.drewTo } : {});

/** What his page shows for a late answer to a question its card asks no more (held-press.ts), after "Not sent: ", as every refusal a card's box prints (thread-follow-up-send.ts SAYS_WHY). English UI text. */
export const QUESTION_CHANGED = 'Not sent: this asks you something else now. Walnut was away when you answered.';
/** The same for his Acknowledge of a question asked in other words since (held-send.ts acksUnreadThere). */
export const QUESTION_REWORDED = 'Not sent: this asks you something else now.';
/** The same for his Acknowledge of a question he has answered (ack-of-answered.ts): what he said there stands. */
export const QUESTION_ANSWERED = 'Not sent: you answered this already.';
const REFUSED: ReadonlySet<string | undefined> = new Set([QUESTION_CHANGED, QUESTION_REWORDED, QUESTION_ANSWERED]);
/** One of them: refused before it was sent, so nothing of it stands. Pure. */
export const asksElseNow = (said: string | undefined): said is string => REFUSED.has(said);

/**
 * What his send says he pressed. With no thread it names the question by its box in the chat (sessions/hold-box.ts), and an older
 * page names there no option he pressed: without one it says nothing of how he gave it, or a press would be told as typed. Pure.
 */
export const pressIn = (opts: { threadId?: string; threadPress?: PressRef; holdBox?: PressRef }): PressRef | undefined =>
  (opts.threadId ? opts.threadPress : opts.holdBox?.pick !== undefined ? opts.holdBox : undefined);
