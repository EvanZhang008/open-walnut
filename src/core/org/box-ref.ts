/**
 * The box of a thread card a Follow up was typed in (threads_box_input; thread-box-follow-up.ts), as
 * a send names it and as every hop carries it to the leader that files it: the console's and the
 * phone's send (session-chat.ts, session-send-v1.ts), the companion's relay frame and its held send,
 * a delivery saved for the leader (sessions/sent-without-leader.ts), a replica's send to its leader.
 * On the wire and in a stored record it is two flat fields, `threadRe` and `threadReAt`, beside the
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
 * A Branch out (the new Threads screen; core/org/thread-branch-out.ts): the split door's `request`
 * (a request whole, with its follow-ups, a sub-thread or a 409, never a part of it), and BRANCH_OUT
 * in a card's box replies. A server that does not say it would split one message, or file a Reply:
 * the screen sends neither to it (web utils/server-sends.ts branchOutRefusal).
 */
export const THREAD_BRANCH_CAP = 'thread-branch-v1';

/**
 * What this server understands in a send beyond the oldest client's, said on both config reads
 * (`GET /api/config`, and `GET /api/v1/config` for the phone) so a client built for a newer or
 * older server asks before it sends one: THREAD_BOX_CAP, the box of a thread card a Follow up was
 * typed in (web/src/utils/server-sends.ts; ios-native ServerClientSettings.sendCapabilities).
 */
export const SEND_CAPABILITIES: readonly string[] = [THREAD_BOX_CAP];

/** What the console's config read says (`GET /api/config`): those, and THREAD_BRANCH_CAP (the phone has no Branch out). */
export const WEB_SEND_CAPABILITIES: readonly string[] = [...SEND_CAPABILITIES, THREAD_BRANCH_CAP];

/** Why a box send was not handed to a host whose daemon cannot carry the box (THREAD_BOX_CAP). */
export function boxHopRefusal(hostName: string): string {
  // Read as it is on the box's "Not sent" line (web thread-card-answer.tsx FollowUp): short, and his words stay in the box.
  return `Not sent: ${hostName} is updating Walnut. Try again in a minute.`;
}

/**
 * The box a send names, as it came: `re` its id, `at` the time its Acknowledge drew (none: it drew
 * none). `replies`: the replies of that box's request his words answer (a Reply from one card of the
 * new Threads screen, threads_request_view: ["A1"], or the names a fold holds): the box is kept
 * whatever threads_box_input says, and only those replies are read (threads-model.ts fileMessage,
 * thread-requests-write.ts boxReplies). On the wire one field, the names joined by commas. Additive:
 * a hop or a server that does not know it files the send as before.
 */
export interface BoxRef { re: string; at?: string; replies?: string[] }

/** The node's own boxes, named by kind (thread-card-boxes-model.ts: the opener's and the summary's ack id). */
export const BOX_NODE_RE: ReadonlySet<string> = new Set(['opener', 'description']);
const MESSAGE_ID = /^tm-[a-f0-9]{6,32}$/;
/** A reply's name in its request (thread-requests.ts): its round letter and its place, "A1". */
export const REPLY_NAME = /^[A-Z]{1,4}\d{1,4}$/;
/**
 * The reply name a Branch out from one card of the new Threads screen adds to the box's replies
 * (thread-branch-out.ts): Z0, which no reply holds (replies count from 1), beside the card's own name,
 * so the box passes every hop as a Reply's box does, and a server that does not know it files a Reply.
 */
export const BRANCH_OUT = 'Z0';
/** At most this many reply names one box send names (a fold holds a few; ACK_REPLIES_MAX bounds an Acknowledge). */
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
 * A send's box as sent (`threadRe`, `threadReAt`, `threadReplies`), or none: an id of his
 * message (tm-...) or a node box's kind; a time only as an ISO time, or "" for a node box drawn with
 * no time; replies only as reply names joined by commas (REPLY_NAME). Anything else is ignored, never
 * refused (the send still goes). Pure.
 */
export function boxRefOf(re: unknown, at: unknown, replies?: unknown): BoxRef | undefined {
  if (typeof re !== 'string' || !(MESSAGE_ID.test(re) || BOX_NODE_RE.has(re))) return undefined;
  const time = ISO(at) || (at === '' && BOX_NODE_RE.has(re)) ? { at: at as string } : {};
  const names = replyNamesOf(replies);
  return { re, ...time, ...(names ? { replies: names } : {}) };
}

/** A box as a frame or a record carries it. */
export interface BoxWire { threadRe?: string; threadReAt?: string; threadReplies?: string }

/** `b` as the wire's fields ({} for none). Pure. */
export function boxWire(b: BoxRef | undefined): BoxWire {
  return b ? { threadRe: b.re, ...(b.at !== undefined ? { threadReAt: b.at } : {}), ...(b.replies?.length ? { threadReplies: b.replies.join(',') } : {}) } : {};
}

/** What a frame or a record carries a box in. */
export type BoxWireIn = { threadRe?: unknown; threadReAt?: unknown; threadReplies?: unknown } | null | undefined;

/** The box a frame or a record carries, checked (boxRefOf). Pure. */
export function boxOfWire(x: BoxWireIn): BoxRef | undefined {
  return x ? boxRefOf(x.threadRe, x.threadReAt, x.threadReplies) : undefined;
}

/** The box a frame or a record carries as a send's option (hints/hint-send.ts threadBox), {} for none. Pure. */
export function threadBoxOf(x: BoxWireIn): { threadBox?: BoxRef } {
  const b = boxOfWire(x);
  return b ? { threadBox: b } : {};
}
