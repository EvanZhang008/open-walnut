/**
 * What a press on a box reads: THE one judge of it, for every writer (him on the web and the phone, a session on his
 * word) and every name a press can carry (a message of his, `opener`, `description`, one reply by its id or its name).
 * A message has one read mark for its answer, and each reply under it its own `acted`: news that came after he read the
 * message, or that no box drew when he pressed, is unread by the second and read by the first (2026-12-24, the user:
 * "need me to read but no message"; 2026-12-25: a session's press on his word was refused as read already while the
 * message said Needs you to read, for only his own press asked the replies). So the box is judged by the replies that
 * stand in it, as the status rule places them (thread-status5.ts statusItemsOf): one unread there is read, and
 * `already_read` is said only when none is. The old marks (`answers`) read the answer itself while it is unread by them.
 * What he saw bounds it (`at`): a reply said since is not read (`thread_changed`). A decision is never read here. Pure, browser-safe.
 */
import { pressReader, type AckRefusal, type AckSeen } from './thread-answer-ack.js';
import type { ViewMessage, ViewThread } from './thread-view.js';
import { sameEnd, twoTurns } from './one-reply.js';
import { splitEarlier } from './thread-reply-view.js';
import { norm, standsIn } from './thread-text-stands.js';
import { statusItemsOf, type Status5Thread } from './thread-status5.js';
import { unrecordedOf } from './thread-unrecorded.js';
import { ACK_REPLIES_MAX, actedOn, answerReply, FIRST_ROUND, isTold, replyBox, replyOfBox, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';
import { answerTo } from './thread-said.js';

export interface PressedReply { req: number; node?: string; name: string }
/** Why a name of a press is not read: `too_many`, past what one press reads (the next press reads on); the last two for a session's alone (`barred`). */
export type PressRefusal = AckRefusal | 'too_many' | 'he_has_it' | 'not_reacted';
export interface Pressed {
  /** What the old marks still read. */
  answers: AckSeen[];
  /** The replies the rest of the press reads. */
  replies: PressedReply[];
  /** The names nothing is read by, why, when the reply it stopped at was said, and the old marks' own words for it when they say the same. */
  refused?: Array<{ id: string; code: PressRefusal; at?: string; message?: string }>;
}

/** The id of a reply (rp-...): a press may name it so, or by its name (`#4 A2`: thread-requests.ts replyBox). */
const REPLY_ID = /^rp-[\w-]{1,40}$/;
/** The name of one reply, not of a box that may hold several. */
export const namesReply = (id: string): boolean => REPLY_ID.test(id) || !!replyOfBox(id);

const ownWordsOf = (r: ThreadReply): string => norm(splitEarlier(r.text).head || r.text);
const unread = (r: ThreadReply): boolean => !actedOn(r) && r.kind !== 'ask';
const NODE_BOXES: ReadonlySet<string> = new Set(['opener', 'description']);

/** `barred`: why this writer may not read that reply (a session: no word of his since it, or his own to read); none for him. */
export function pressedReplies<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared?: ReadonlySet<string>, barred: (r: ThreadReply) => PressRefusal | undefined = () => undefined): Pressed {
  const answers: AckSeen[] = [];
  const replies: PressedReply[] = [];
  const refused: NonNullable<Pressed['refused']> = [];
  const requests = requestsOf(t as unknown as RequestThread);
  const items = statusItemsOf(t as unknown as Status5Thread).flatMap((x) => (x.reply?.req !== undefined ? [{ req: x.reply.req, node: x.reply.node, r: x.reply.r, id: x.key, boxes: x.boxes ?? [] }] : []));
  const nameOf = (x: (typeof items)[number]): PressedReply => ({ req: x.req, ...(x.node ? { node: x.node } : {}), name: x.r.name });
  // One reading of the thread for every name of the press, and each name finds its replies by itself.
  const reads = pressReader(t, shared);
  const named = new Map(items.map((x) => [replyKey(nameOf(x)), x] as const).reverse()), byId = new Map(items.map((x) => [x.id, x] as const).reverse());
  const inBox = new Map<string, typeof items>();
  for (const x of items) for (const b of new Set(x.boxes)) { const l = inBox.get(b); if (l) l.push(x); else inBox.set(b, [x]); }
  const summaries = items.filter((x) => x.r.from === 'summary');
  const added = new Set<string>();
  const add = (xs: typeof items): void => { for (const n of xs.map(nameOf)) if (!added.has(replyKey(n))) { added.add(replyKey(n)); replies.push(n); } };
  for (const s of seen) {
    const since = (r: ThreadReply): boolean => !!s.at && r.at > s.at;
    // One reply by its own name: that one alone, never what was written under that name since.
    if (namesReply(s.id)) {
      const name = replyOfBox(s.id);
      const one = name ? named.get(replyKey(name)) : byId.get(s.id);
      const code = !one ? 'no_message' : one.r.kind === 'ask' ? 'no_answer' : !unread(one.r) ? 'already_read' : since(one.r) ? 'thread_changed' : barred(one.r);
      if (code) refused.push({ id: s.id, code, ...(one ? { at: one.r.at } : {}) }); else add([one!]);
      continue;
    }
    const own = NODE_BOXES.has(s.id);
    const old = own ? reads.node(s) : reads.answer(s.id, s.at);
    // The summary's box draws one summary: the one of the time he saw, or the newest for a press that names no time.
    const box = (s.id === 'description' ? summaries : inBox.get(s.id) ?? []).filter((x) => unread(x.r));
    const newest = box.reduce((a, x) => (x.r.at > a ? x.r.at : a), '');
    const there = box.filter((x) => !since(x.r) && (s.id !== 'description' || x.r.at === (s.at || newest)));
    const his = t.messages.find((m) => m.id === s.id), slot = his && answerTo(his);
    const isSlot = (x: (typeof items)[number]): boolean => (own ? x.r.at === s.at : !!slot && (x.r.at === slot.at || standsIn(x.r.text, slot.text) || standsIn(slot.text, x.r.text)));
    // The answer itself is one of those replies: a writer who may not read it reads it by no mark either.
    const oldReads = ('read' in old ? Object.keys(old.read).length > 0 : old.ok) && !there.some((x) => isSlot(x) && barred(x.r));
    if (oldReads) answers.push(s);
    // The answer he saw, unread by both: its own rule reads it and nothing he was not shown (a press with no time reads the box).
    if (oldReads && (!there.length || (!!s.at && there.some(isSlot)))) continue;
    const may = there.filter((x) => !barred(x.r) && !(oldReads && isSlot(x)));
    add(may);
    // The box he pressed on held its words with no reply of their own too: read by their own time, as the rest of it is. They were left
    // unread and named by nobody, and stood on his card as one more message once the press filed them (thread-unrecorded-write.ts, 2026-12-27).
    const bare = may.length && s.at && !oldReads ? unrecordedOf(t as unknown as RequestThread).find((u) => u.under === s.id && !u.read && u.at < s.at!) : undefined;
    if (bare && !barred(answerReply(bare, FIRST_ROUND, false)) && (own ? Object.keys(reads.node({ id: s.id, at: bare.at }).read).length > 0 : reads.answer(s.id, bare.at).ok)) answers.push({ id: s.id, at: bare.at });
    if (oldReads || may.length) continue;
    const said = 'read' in old ? old.refused[0] : old.ok ? undefined : old;
    // Nothing unread there by either record, whatever time he names: read already, never changed since.
    const done = !box.length && !own && said?.code === 'thread_changed' && !reads.answer(s.id).ok;
    const code = there.length ? barred(there[0]!.r)! : box.some((x) => since(x.r)) ? 'thread_changed' : done ? 'already_read' : said?.code ?? 'already_read';
    refused.push({ id: s.id, code, ...(newest ? { at: newest } : {}), ...(said?.code === code ? { message: said.message } : {}) });
  }
  if (!replies.length) return { answers, replies, ...(refused.length ? { refused } : {}) };
  const marks = seen.filter((s) => !namesReply(s.id));
  // One reply kept under two of his messages is read once: the same words of the same turn's end, wherever they are.
  const has = (r: { no?: number; node?: string }, x: ThreadReply): boolean => r.no !== undefined && added.has(replyKey({ req: r.no, ...(r.node ? { node: r.node } : {}), name: x.name }));
  const read = requests.flatMap((r) => r.replies.filter((x) => has(r, x)));
  for (const r of requests) for (const x of r.replies) {
    if (r.no !== undefined && unread(x) && !has(r, x) && read.some((y) => sameEnd(y.at, x.at) && !twoTurns(y, x) && ownWordsOf(y) === ownWordsOf(x))) { const n = { req: r.no, ...(r.node ? { node: r.node } : {}), name: x.name }; added.add(replyKey(n)); replies.push(n); }
  }
  // One press reads so many: the rest is named back, unread, never dropped without a word, and the card does not end on it.
  for (const n of replies.splice(ACK_REPLIES_MAX)) refused.push({ id: replyBox(n), code: 'too_many' });
  const told = refused.length ? { refused } : {};
  // The last of what the thread has for him: his press names the boxes too, so it ends the card as any last Acknowledge does.
  // A message with no answer slot (its answer came by a card line) has nothing the old marks could read: named, it refuses the whole press.
  const slot = new Set(t.messages.flatMap((m) => (m.answer ? [m.id] : [])));
  return { answers: leavesUnread(t, replies, answers) || answers.length ? answers : marks.filter((s) => s.id === 'opener' || s.id === 'description' || slot.has(s.id)), replies, ...told };
}

const replyKey = (r: PressedReply): string => `${r.node ?? ''}#${r.req} ${r.name}`;

/** `t` keeps a reply for him that a press on `replies`, and on the old marks `seen`, does not read. Pure. */
export function leavesUnread(t: object, replies: readonly PressedReply[], seen: readonly AckSeen[] = []): boolean {
  return requestsOf(t as unknown as RequestThread).some((r) => r.replies.some((x) => unread(x) && !isTold(x)
    && !replies.some((y) => y.req === r.no && y.node === r.node && y.name === x.name)
    && !seen.some((s) => s.at === x.at && (r.messageIds.includes(s.id) || s.id === 'opener' || s.id === 'description'))));
}

/** `t` with those replies acted on at `at`, as the server will store them. Pure. */
export function withRepliesPressed<T extends { messages: readonly object[]; opener?: unknown }>(t: T, replies: readonly PressedReply[], at: string): T {
  type Holds = { req?: number; replies?: ThreadReply[] };
  const mark = <M extends Holds>(m: M): M => {
    const mine = (m.replies ?? []).some((r) => !actedOn(r) && replies.some((x) => x.req === m.req && x.name === r.name));
    return mine ? { ...m, replies: m.replies!.map((r) => (!actedOn(r) && replies.some((x) => x.req === m.req && x.name === r.name) ? { ...r, acted: { at, how: 'ack' as const, by: 'human' as const } } : r)) } : m;
  };
  return { ...t, messages: t.messages.map((m) => mark(m as Holds)), ...(t.opener ? { opener: mark(t.opener as Holds) } : {}) };
}
