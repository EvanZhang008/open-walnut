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
 * What this server understands in a send beyond the oldest client's, said on both config reads
 * (`GET /api/config`, and `GET /api/v1/config` for the phone) so a client built for a newer or
 * older server asks before it sends one: THREAD_BOX_CAP, the box of a thread card a Follow up was
 * typed in (web/src/utils/server-sends.ts; ios-native ServerClientSettings.sendCapabilities).
 */
export const SEND_CAPABILITIES: readonly string[] = [THREAD_BOX_CAP];

/** Why a box send was not handed to a host whose daemon cannot carry the box (THREAD_BOX_CAP). */
export function boxHopRefusal(hostName: string): string {
  // Read as it is on the box's "Not sent" line (web thread-card-answer.tsx FollowUp): short, and his words stay in the box.
  return `Not sent: ${hostName} is updating Walnut. Try again in a minute.`;
}

/** The box a send names, as it came: `re` its id, `at` the time its Acknowledge drew (none: it drew none). */
export interface BoxRef { re: string; at?: string }

/** The node's own boxes, named by kind (thread-card-boxes-model.ts: the opener's and the summary's ack id). */
export const BOX_NODE_RE: ReadonlySet<string> = new Set(['opener', 'description']);
const MESSAGE_ID = /^tm-[a-f0-9]{6,32}$/;
const ISO = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/**
 * A send's box as sent (`threadRe`, `threadReAt`), or none: an id of his message (tm-...) or a node
 * box's kind; a time only as an ISO time, or "" for a node box drawn with no time. Anything else is
 * ignored, never refused (the send still goes). Pure.
 */
export function boxRefOf(re: unknown, at: unknown): BoxRef | undefined {
  if (typeof re !== 'string' || !(MESSAGE_ID.test(re) || BOX_NODE_RE.has(re))) return undefined;
  const time = ISO(at) || (at === '' && BOX_NODE_RE.has(re)) ? { at: at as string } : {};
  return { re, ...time };
}

/** A box as a frame or a record carries it. */
export interface BoxWire { threadRe?: string; threadReAt?: string }

/** `b` as the wire's two fields ({} for none). Pure. */
export function boxWire(b: BoxRef | undefined): BoxWire {
  return b ? { threadRe: b.re, ...(b.at !== undefined ? { threadReAt: b.at } : {}) } : {};
}

/** The box a frame or a record carries, checked (boxRefOf). Pure. */
export function boxOfWire(x: { threadRe?: unknown; threadReAt?: unknown } | null | undefined): BoxRef | undefined {
  return x ? boxRefOf(x.threadRe, x.threadReAt) : undefined;
}

/** The box a frame or a record carries as a send's option (hints/hint-send.ts threadBox), {} for none. Pure. */
export function threadBoxOf(x: { threadRe?: unknown; threadReAt?: unknown } | null | undefined): { threadBox?: BoxRef } {
  const b = boxOfWire(x);
  return b ? { threadBox: b } : {};
}
