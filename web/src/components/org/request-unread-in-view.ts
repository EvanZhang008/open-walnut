/**
 * A card that asks him to read has the words in view, each with a key of its own (experiment threads_request_response;
 * 2026-12-24, the user, of a card that said "Need you to read" over "Load earlier" alone: "need me to read but no
 * message"; "at everything I see I should know what to do").
 *
 * The head goes by each reply (status5: one he never acted on is unread), and which boxes stand open by the old read
 * marks of his messages (thread-view.ts). The two differ on a reply that came after he read its message, or that no box
 * drew when he pressed: the head asked, and the words were behind the fold with nothing to press. Such a box stands
 * open in its place by time, and its Acknowledge names his message at the newest of those replies: the store reads the
 * replies by it (core/org/thread-press-replies.ts).
 *
 * His acts are the one truth for a key, as for the word and the head: a box whose words the thread keeps as replies has one
 * exactly while he has not acted on some of them, and only words no reply records go by the old marks. Each has its own: an
 * earlier summary a newer one replaced said nothing and had no key while its words stood there unread (2026-12-24, QA).
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { descriptionOf } from '../../../../src/core/org/thread-reply-view';
import { replyBox, replyOfBox, standingAsk, type RequestThread, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { MessageStatus5 } from '../../../../src/core/org/thread-status5';
import { unrecordedOf } from '../../../../src/core/org/thread-unrecorded';
import { hisOpener } from '../../../../src/core/org/thread-view';
import { replyStatusOf, type ThreadConversations } from './conversation-status';
import { asksInBox } from './decision-ended';
import { openerBoxOf } from './request-more-answers';
import { ownPart } from './request-runs';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Key = NonNullable<Box['ack']>;
type Holds = { replies?: ThreadReply[] } | undefined;

/** A message of the node on the thread: its words, where it is stored (his message's id, or the first post), and what the server says of it. */
interface Said { r: ThreadReply; words: string; under: string; status: MessageStatus5; /** His messages in its Request: a key that names one of them reads its replies up to a time. */ asked: readonly string[]; /** The key that reads it alone. */ name?: Key }
const OPENER = 'opener', SUMMARY = 'description';
/** Kept under a message it does not answer (request-unnamed.ts): held by the box that says it alone. */
const UNNAMED = 'unnamed';
const own = (text: string | undefined): string => flat(ownPart(text ?? ''));

/** Every message of the node on the thread, the first post like any other, by the served status (its act, where the server knows it by no id). */
function saidOn(t: OrgThread, held: ThreadConversations): Said[] {
  const opener = t.opener as (OrgThread['opener'] & { id?: string } & NonNullable<Holds>) | undefined;
  const under = new Map((t.messages as ReadonlyArray<{ id: string } & NonNullable<Holds>>).flatMap((m) => (m.replies ?? []).map((r) => [`${r.name} ${r.at}`, m.id] as const)));
  // Words kept with no reply of their own, unread as the thread knows it (thread-unrecorded.ts): named by the message they are kept on.
  const bare = unrecordedOf(t as unknown as RequestThread).filter((u) => !u.read).map((u): Said => ({
    r: { name: '', at: u.at, filedAt: u.at, kind: 'update', text: u.text, from: u.under === OPENER ? 'opener' : 'answer' }, words: own(u.text), under: u.under, status: 'read', asked: u.under === OPENER ? [] : [u.under], name: { id: u.under, at: u.at },
  }));
  return [...bare, ...held.requests.flatMap((v) => v.replies.flatMap((r): Said[] => {
    const copy = isOpenerCopy(r);
    if (copy && hisOpener(opener)) return [];
    return [{ r, words: own(copy ? opener?.text ?? r.text : r.text), asked: v.messageIds, under: r.noAnswer ? UNNAMED : (copy ? undefined : under.get(`${r.name} ${r.at}`)) ?? v.messageIds[v.messageIds.length - 1] ?? OPENER,
      ...(v.no !== undefined && !copy ? { name: { id: replyBox({ req: v.no, ...(v.node ? { node: v.node } : {}), name: r.name }), at: r.at, words: r.text } } : {}),
      status: replyStatusOf(held.of ?? t, r, standingAsk(v.replies, t) === r) }];
  }))];
}

/** `held`: the thread's conversations as its card holds them (ConversationStatus.tsx useConversations): through his stay, so his press takes no box away under his eyes. */
export function withUnreadInView(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, held: ThreadConversations | null): CardBoxes<OrgThreadMessage> {
  const served = t.closed ? undefined : held?.of?.status5;
  const all = held && served ? saidOn(t, held) : [];
  const post = openerBoxOf(boxes);
  // The first post itself is held by its own box alone; what was said under it stands in the box that shows it.
  const holds = (b: Box, x: Said): boolean => (x.under === OPENER ? b === post && (b.key === OPENER || !isOpenerCopy(x.r)) : b.messages.some((m) => m.id === x.under));
  // One he put aside is still his to acknowledge, on the box it is stored under. A decision is asked by its own box.
  const asksHim = (x: Said, b: Box): boolean => x.status === 'read' || (x.status === 'wait' && (!b.messages.length || holds(b, x)));
  /** The messages the box's words are, the older ones it draws over them too, under any message: the same words said twice stand in one box, and that one asks for them. None for words no reply records. */
  const wordsIn = (b: Box): string[] => [b.text, ...(b.more ?? []).map((m) => m.text)].map(own).filter(Boolean);
  const kept = (b: Box): Said[] => { const words = wordsIn(b); return all.filter((x) => words.includes(x.words)); };
  // A message another box says is that box's to ask for: one unread message has one key. What was said on the way to a
  // decision stands over it, in its box, each with its key (RequestCard.tsx MessagesOver).
  const saidBy = new Map<Said, Set<string>>();
  for (const b of [...(boxes.decision ? [{ ...boxes.decision, text: undefined }] : []), ...boxes.open, ...boxes.earlier]) for (const x of kept(b)) (saidBy.get(x) ?? saidBy.set(x, new Set()).get(x)!).add(b.key);
  // Said by the box of the message it is stored under, by itself or in longer words, it is that one's alone: the same short words of another question ask for nothing (2026-12-26: "Done." from hours before had the key of the new one).
  const drawnAll = [...boxes.open, ...boxes.earlier];
  for (const [x, at] of saidBy) if (x.under !== OPENER) { const home = drawnAll.filter((b) => b.messages.length > 0 && holds(b, x) && (at.has(b.key) || wordsIn(b).some((w) => saysNote(w, x.words)))); if (home.length) saidBy.set(x, new Set(home.map((b) => b.key))); }
  const here = (x: Said, b: Box): boolean => { const at = saidBy.get(x); return !at || at.has(b.key); };
  // The summary no reply records, unread: the server's word too (thread-status5.ts unreadUnrecorded).
  const summary = served?.boxes?.[SUMMARY] === 'read' ? own(descriptionOf(t as Parameters<typeof descriptionOf>[0])) : '';
  /** The key `k` reads message `x`, as the store does (core/org/thread-press-replies.ts). */
  const reads = (k: Key, x: Said): boolean => (replyOfBox(k.id) ? k.id === x.name?.id : k.id === SUMMARY ? x.r.from === 'summary' && x.r.at === k.at : k.id === x.under && k.at >= x.r.at);
  /** What the store reads with it as well: every reply of that message's Request up to its time. */
  const takes = (k: Key, x: Said): boolean => reads(k, x) || (x.asked.includes(k.id) && k.at >= x.r.at);
  // A key by the old marks, where it reads no message of the box the server says asks him: none.
  const byActs = (b: Box): Box => {
    if (!served || !(b.ack || b.unread) || b.kind === 'decision' || b.live || b.part) return b;
    if (!!summary && own(b.text) === summary) return b;
    const asking = [...new Set([...kept(b), ...all.filter((x) => holds(b, x))])].filter((x) => asksHim(x, b) && here(x, b));
    const [ack, ...also] = [...(b.ack ? [b.ack] : []), ...(b.also ?? [])].filter((k) => asking.some((x) => reads(k, x)));
    if (ack && ack === b.ack && also.length === (b.also?.length ?? 0)) return b;
    const { unread: _unread, also: _also, readBy: _readBy, ...rest } = b;
    return { ...rest, ack: ack ?? null, ...(ack ? { ackId: ack.id, unread: true as const } : {}), ...(also.length ? { also } : {}) };
  };
  const acted = { open: boxes.open.map(byActs), earlier: boxes.earlier.map(byActs) };
  /** The time a key on message `id` names for words said at `last`: its newest answer's where nothing after them asks him, as a key from before that answer reads as pressed on older words. */
  const upTo = (id: string, last: string): string => {
    const newest = t.messages.find((m) => m.id === id)?.answer?.at;
    return newest && newest > last && !all.some((x) => x.under === id && x.r.at > last && x.status === 'read') ? newest : last;
  };
  const one = (b: Box, was: Box): Box => {
    if (b.kind === 'decision' || b.live || b.part) return b;
    const unread = all.filter((x) => x.r.kind !== 'ask' && x.status === 'read');
    const its = unread.filter((x) => here(x, b) && (holds(was, x) || saidBy.get(x)?.has(b.key)));
    if (!its.length) return b;
    // The card's own keys, less one that would read what stands in another box: no press reads words he is not looking at.
    const beyond = (k: Key): boolean => unread.some((x) => !its.includes(x) && takes(k, x));
    // Drawn beside others of its message, the summary is named with them: one press reads every one of them.
    const readsHere = (k: Key, x: Said): boolean => reads(k, x) && !(k.id === SUMMARY && !!b.more?.length && holds(was, x));
    const had = [...(b.ack ? [b.ack] : []), ...(b.also ?? [])].filter((k) => !beyond(k));
    const rest = its.every((x) => x.name) ? its : its.filter((x) => !had.some((k) => readsHere(k, x)));
    // Each is named by itself, with its words as drawn, its own first: the server reads none that says others by then; a thread from before numbers names the message they are stored under.
    const last = [...rest].reverse().find((x) => x.words === own(b.text)) ?? rest[rest.length - 1];
    const named = rest.every((x) => x.name) ? [...(last ? [last] : []), ...rest.filter((x) => x !== last)].map((x) => x.name!)
      : [...new Set(rest.map((x) => x.under))].map((id): Key => ({ id, at: upTo(id, rest.filter((x) => x.under === id).map((x) => x.r.at).sort().pop()!) }));
    const [ack, ...also] = [...had, ...named];
    if (!ack || (!named.length && ack === b.ack && also.length === (b.also?.length ?? 0))) return b;
    const { readBy: _readBy, also: _also, ...bare } = b;
    return { ...bare, ack, ackId: ack.id, unread: true, ...(also.length ? { also } : {}) };
  };
  // The decision's own box says its words: with nothing else to ask or to show, a box of the same words is not drawn again. One
  // that asks him something open is no repeat, whatever its words: the card's stored `ask` can be a question it keeps beside that box (2026-12-27).
  const decided = boxes.decision ? [boxes.decision.text, (t as { ask?: string }).ask].map(own).filter(Boolean) : [];
  const again = (b: Box): boolean => !asksInBox(b) && !b.ack && !b.readBy && !b.live && !b.messages.length && !b.handedTo?.length && decided.includes(own(b.text));
  const earlier = acted.earlier.map((b, i) => one(b, boxes.earlier[i]!)).filter((b) => !again(b));
  // Unread words another box's Acknowledge reads (`readBy`) have no key, and stand in view as well.
  const out = (b: Box): boolean => !!b.ack || (!!b.readBy && !!b.unread);
  const back = earlier.filter(out);
  const open = acted.open.map((b, i) => one(b, boxes.open[i]!)).filter((b) => !again(b));
  // A message that asks him and stands in no box of the card gets one of its own.
  const drawn = [...boxes.open, ...boxes.earlier];
  for (const x of all) if (x.status === 'read' && x.r.kind !== 'ask' && x.words && !saidBy.has(x) && !drawn.some((b) => holds(b, x))) back.push({ key: x.under === OPENER && !drawn.some((b) => b.key === OPENER) ? OPENER : `${x.under}:${x.r.at}`, ackId: x.name?.id ?? x.under, kind: x.under === OPENER ? 'opener' : 'update', messages: [], text: ownPart(isOpenerCopy(x.r) ? t.opener?.text ?? x.r.text : x.r.text), at: x.r.at, ack: x.name ?? { id: x.under, at: x.r.at }, unread: true });
  if (!back.length && open.length === boxes.open.length && earlier.length === boxes.earlier.length && open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i])) return boxes;
  // In its place by time: the card's one field files under the newest box, and that stays the newest.
  for (const b of back) { const i = open.findIndex((x) => (x.asked ?? x.at) > (b.asked ?? b.at)); open.splice(i < 0 ? open.length : i, 0, b); }
  return { ...boxes, open, earlier: earlier.filter((b) => !out(b)) };
}
