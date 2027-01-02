/**
 * The stored reply a card in the chat is, and what the server says of it (asked by chat-thread-card-model.ts partStandingOf).
 * The turn's end writes down, with the words it files, which replies they are (core/org/turn-write-mark.ts TurnWrite.replies),
 * and the row brings their ids: the card finds its reply by them alone, never by its words, and says what the server says of
 * it, read as the Threads page reads it (org/conversation-status.ts replyStatusOf). The thread's boxes are no judge of it: a
 * message has one old mark for all its answers, and a reply a newer one replaced is in no box. Pure.
 */
import type { ReplyThread } from '../../../../src/core/org/reply-thread';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { hisOwnAct, replyBox, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { MessageStatus5 } from '../../../../src/core/org/thread-status5';
import type { CardTag } from '../../../../src/lib/card-tag';
import type { OrgThread } from '@/api/org-threads';
import { replyStatusOf, type ServedStatus5 } from '@/components/org/conversation-status';
import { endedOf, endedWord, type Ended } from '@/components/org/decision-ended';
import type { DrawnKey, ReplyRef } from '@/components/org/drawn-keys';

/** A card's quiet word where nothing in it was for him. */
export const NOTHING_WORD = 'No action needed';

/** The reply row a part is in: its time, whether it is still written, and what the row's entry for this thread says its turn filed there, and when. */
export interface PartRow extends Pick<ReplyThread, 'turnAt' | 'replies' | 'beside'> {
  at: string; streaming: boolean;
  /** Its own id: a reply says which row wrote it (ThreadReply.write). */
  id?: string | undefined;
  /** The part's own card line: a Request it names is where its words were filed. */
  of?: Pick<CardTag, 'continues' | 'replaces'> | undefined;
  /** What the cards of the thread below it say (saidKeysOf). */
  below?: readonly string[] | undefined;
}

/** A reply of a thread: its name for a press, the time it was filed at, and the number of his Request it stands under. */
interface KeptReply { r: ThreadReply; key: DrawnKey; ms: number; req: number }
interface Kept { all: readonly KeptReply[]; byId: ReadonlyMap<string, KeptReply> }
const keptReplies = new WeakMap<OrgThread, Kept>();

/** The replies `t` keeps, under his messages or its first post, by their ids and by those of the ones they took the place of: read once for a thread as it stands. */
function keptOf(t: OrgThread): Kept {
  const known = keptReplies.get(t);
  if (known) return known;
  type Holds = { id?: string; req?: number; reqNode?: string; replies?: ThreadReply[] };
  const all = [t.opener as Holds | undefined, ...(t.messages as readonly Holds[])].flatMap((m): KeptReply[] => {
    const req = m?.req;
    if (!m || req === undefined) return [];
    // The first post is one message with its copy here, and a press names it as the post.
    return (m.replies ?? []).filter((r) => r.id).map((r) => (
      { r, key: isOpenerCopy(r) ? { id: 'opener', at: r.at } : { id: replyBox({ req, ...(m.reqNode ? { node: m.reqNode } : {}), name: r.name }), at: r.at, words: r.text }, ms: Date.parse(r.at), req }));
  });
  const kept: Kept = { all, byId: new Map([...all.flatMap((x) => (x.r.tookIds ?? []).map((id) => [id, x] as const)), ...all.map((x) => [x.r.id!, x] as const)]) };
  keptReplies.set(t, kept);
  return kept;
}

/** Whether `t` keeps a reply with one of these ids: a split takes a reply to another thread, and its id with it. Pure. */
export const keepsReply = (t: OrgThread, ids: readonly string[] | undefined): boolean => !!ids?.some((id) => keptOf(t).byId.has(id));

/**
 * The replies the part of `row` is: of those its turn filed there, the ones under the Request its line names, else its own
 * words' (`beside` holds the turn's other answers). Where the row says none, or only another row's (a thread another task holds,
 * a mark newer turns pushed out), the replies that name the row are its own, and else the one filed at the very time its turn
 * filed it, where there is just one. None: nothing says which it is. Pure.
 */
export function repliesOf(t: OrgThread, said: PartRow): readonly KeptReply[] {
  const { all, byId } = keptOf(t), of = (ids: readonly string[] | undefined) => [...new Set((ids ?? []).flatMap((id) => byId.get(id) ?? []))];
  const wrote = said.id ? all.flatMap((x) => (x.r.write === said.id ? [x.r.id!] : [])) : [], told = [...(said.replies ?? []), ...(said.beside ?? [])];
  const { replies: _told, beside: _others, ...bare } = said, row: PartRow = !wrote.length || wrote.some((id) => told.includes(id)) ? said : { ...bare, ...(wrote.length === 1 ? { replies: wrote } : { beside: wrote }) };
  const reqs = new Set([...(row.of?.continues ?? []), ...(row.of?.replaces ? [row.of.replaces.req] : [])]);
  const named = (xs: readonly KeptReply[]) => xs.filter((x) => reqs.has(x.req) || x.r.for?.some((n) => reqs.has(n)));
  if (!row.replies && !row.beside) {
    const at = Date.parse(row.turnAt ?? row.at), then = all.filter((x) => x.ms === at);
    return then.length === 1 ? then : [];
  }
  const own = of(row.replies), beside = of(row.beside), its = named([...own, ...beside]);
  if (its.length) return its;
  const gone = [...(row.replies ?? []), ...(row.beside ?? [])].some((id) => !byId.has(id));
  if (!own.length) return !gone && beside.length === 1 ? beside : [];
  // Its Request holds none of the turn's several answers now: only the turn's last card is surely its own words.
  const last = !row.below?.some((k) => k.startsWith(`${Date.parse(row.turnAt ?? row.at)}|`));
  return !reqs.size || (!gone && (!beside.length || last)) ? own : [];
}

/** What a card says, as the cards above it in the chat hear it: each reply it is, and the turn that said it. Pure. */
export const saidKeysOf = (t: OrgThread, row: PartRow): string[] => { const turn = Date.parse(row.turnAt ?? row.at); return repliesOf(t, row).map((x) => `${turn}|${x.r.id}`); };

/** Where he stands with a kept reply: THE reading of the served statuses, the Threads page's own (org/conversation-status.ts). */
const statusOf = (t: OrgThread, r: ThreadReply): MessageStatus5 => replyStatusOf(t as Parameters<typeof replyStatusOf>[0], r, false);
/** He wrote back or chose, as the Threads page says it of the message ("Replied"); any other act of his reads "Acknowledged" there. */
const wroteBack = (r: ThreadReply): boolean => r.acted?.how === 'reply' || r.acted?.how === 'reaction' || (r.kind === 'ask' && r.acted?.how === 'choice');

/** Whether he answered, on the card or in words of his own, the question the part of `row` asked. Pure. */
export const answeredItsAsk = (t: OrgThread, row: PartRow): boolean => repliesOf(t, row).some(({ r }) => r.kind === 'ask' && wroteBack(r));

/** How a reply that asks him nothing any more ended: `how`, and its word where no act of his says it. */
export interface CardEnd { how: 'acknowledged' | 'replied' | 'read'; word?: string }

/**
 * How `r`, which the server says is over, ended. "Acknowledged" is his own recorded act on that very reply alone, never a question
 * its task asked anew. THE place such an end gets its word on a chat card: a mark that names the newer question goes in
 * decision-ended.ts endedOf, which every page reads. Pure.
 */
function endOf(t: OrgThread, r: ThreadReply, ended: Ended | undefined, above: boolean): CardEnd {
  if (ended?.how === 'putBack') return { how: 'read', word: endedWord(ended) };
  if (hisOwnAct(r.acted?.how)) return { how: wroteBack(r) && !above ? 'replied' : 'acknowledged' };
  if (ended) return ended.how === 'replied' ? { how: 'replied' } : { how: 'read', word: endedWord(ended) };
  return { how: 'read', ...(!r.acted || r.acted.how === 'told' || r.acted.how === 'done' ? { word: NOTHING_WORD } : {}) };
}

/** The stored reply of a card. */
export interface CardReply {
  id: string;
  at: string;
  /** It is the thread's first post. */
  opener: boolean;
  /** What the server says of it. */
  said: { status: MessageStatus5; until?: string; ended?: Ended };
  /** He is through with it, and how; absent: it is still his. */
  end?: CardEnd | undefined;
  /** More of it stands on a card of the same turn below. */
  above: boolean;
  /** Its name for a press and its own id; none where the card names no reply (`above`), nor for a question. */
  named?: { key: DrawnKey; ref: ReplyRef } | undefined;
  /** What his Acknowledge here reads: itself first, then what else its turn filed as these words. */
  acks: DrawnKey[];
}

/** What asks him most, first. */
const ASKS: readonly MessageStatus5[] = ['decide', 'read', 'wait'];

/**
 * The stored reply the part of `row` is, whether or not a box of its card still draws it, and where he stands with it. One
 * reply of several parts is its LAST card's (`row.below`): he has read down to it. A card above it names none, as there is
 * more of the reply below, but it is read once the reply is. Undefined: nothing says which it is, or the thread
 * keeps it no more. Pure.
 */
export function cardReplyOf(t: OrgThread, row: PartRow): CardReply | undefined {
  const its = repliesOf(t, row).map((x) => ({ x, status: statusOf(t, x.r) }));
  if (!its.length) return undefined;
  const open = its.filter((y) => y.status !== 'acknowledged'), words = its.filter((y) => y.x.r.kind !== 'ask');
  const { x: { r, key } } = open.find((y) => words.includes(y)) ?? open[0] ?? words.at(-1) ?? its.at(-1)!;
  const above = saidKeysOf(t, row).some((k) => row.below?.includes(k)), through = !open.length;
  const status = ASKS.find((s) => open.some((y) => y.status === s)) ?? 'acknowledged', until = status === 'wait' ? r.snoozed?.until : undefined;
  const ended = through ? endedOf(t as OrgThread & ServedStatus5, r.id, r) : undefined;
  return {
    id: r.id!, at: r.at, opener: isOpenerCopy(r), above, said: { status, ...(until ? { until } : {}), ...(ended ? { ended } : {}) },
    ...(through ? { end: endOf(t, r, ended, above) } : {}),
    ...(above || r.kind === 'ask' ? { acks: [] } : { named: { key, ref: { id: r.id!, at: r.at } }, acks: open.filter((y) => words.includes(y)).map((y) => y.x.key) }),
  };
}
