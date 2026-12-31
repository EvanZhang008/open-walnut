/**
 * Which answer of a thread a reply's part in the chat is (experiment threads_chat_cards,
 * chat-thread-card.tsx), his presses on it, and which reply rows draw cards. Pure but for the press store.
 *
 * The part is the stored reply its row names by id (chat-card-stored-reply.ts), and says what the server says of that
 * reply. The box of the thread's card (thread-card-boxes-model.ts boxesOfCard, the Threads list's own boxes) is only where
 * that reply is drawn there: the first post, the card's summary, or the answer filed at its time. A row whose reply is not
 * known has the one box filed at its own time or its turn's (`turnAt`), and none where there is no such box or several: then
 * the card says the thread's state and is not read. No words are compared, so an Acknowledge reads only what this card draws.
 * Its Acknowledge is that reply's, else that box's: none when it is read already, or replaced or
 * Walnut's own bookkeeping.
 */
import { HUMAN_BY, SEEN_UNDO_MS, boxReadByHim } from '../../../../src/core/org/card-seen';
import { cardView } from '@open-walnut/thread-view';
import type { ReplyThread } from '@open-walnut/reply-thread';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { drawnKeys, type ReplyRef } from '@/components/org/drawn-keys';
import { boxesOfCard, type BoxKind, type CardBox } from '@/components/org/thread-card-boxes-model';
import type { ChatPiece } from '../../../../src/lib/card-chat-pieces';
import { bareHold } from '../../../../src/core/org/thread-answer-facts';
import type { CardState, CardTag } from '@open-walnut/card-tag';
import type { WriteFailure } from '@/components/org/thread-write-failure';
import { groupBadge, type ThreadBadge } from '@/components/org/thread-badge';
import { sameWords } from '@/components/org/thread-tldr';
import type { onMessage, boxStatusOf } from '@/components/org/conversation-status';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { cardReplyOf, type CardReply, type PartRow } from './chat-card-stored-reply';

/** The answer a part is on its thread's card: what its Acknowledge sends (null: nothing to acknowledge), and its box. */
export interface PartAnswer { box: string; ack: { id: string; at: string; words?: string } | null; /** The same words under another message of his, read by the same press. */ also?: Array<{ id: string; at: string; words?: string }>; /** What a press names where replies record these words (org/drawn-keys.ts), read or not. */ names?: readonly string[]; /** The box's ack id where it is not its key (absent: the key), read or not: the server's Undo record of a press names it (OrgThread.ackUndo). */ ackId?: string; /** With threads_request_response: the replies these words are, by their own ids. */ replies?: readonly ReplyRef[] }

/**
 * Which kinds of box a reply's part can be found in (partAnswerOf), `true`, or why it can
 * never be a reply's part. Guard: tests/web/chat-thread-card-model.test.ts (a new kind fails until placed here).
 */
export const PART_BOX_KINDS: Record<BoxKind, true | string> = {
  answer: true, holding: true, update: true, opener: true,
  waiting: 'his messages with no answer yet: no words of the node on it, so never a reply\'s part',
  decision: 'the decision\'s question drawn with its choices: a chat card draws it under its words (chat-thread-card.tsx `decides`), so no words of a part stand for one',
};

/** A box of the card, and whether it is open. */
type Found = { b: CardBox; open: boolean };
/** When a box's words were filed: its answer's time (the later of `at` and `filedAt`), else the box's own; no time: never newer. */
function filedAt(b: CardBox): number {
  const a = b.exchange?.answer;
  const ms = a ? Math.max(...[a.at, a.filedAt].map((x) => (x ? Date.parse(x) : Number.NaN)).filter(Number.isFinite)) : Date.parse(b.at);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** The boxes of `t`'s card, open and behind Earlier, each with whether it is open. */
function foundBoxesOf(t: OrgThread, shared: ReadonlySet<string>, now: number): Found[] {
  const card = cardView(t, shared, { reply: true });
  const boxes = boxesOfCard(t, card, shared, false, now);
  return [...boxes.open.map((b) => ({ b, open: true })), ...boxes.earlier.map((b) => ({ b, open: false }))].filter(({ b }) => PART_BOX_KINDS[b.kind] === true);
}

/** The box a part is: the one its stored reply (`kept`) is drawn in, else the one filed at the row's very time or its turn's, where there is just one. */
function hitOf(t: OrgThread, all: Found[], row: PartRow, kept: CardReply | undefined): Found | undefined {
  const node = kept && (kept.opener ? 'opener' : t.last === kept.id ? 'description' : undefined), own = node && all.find(({ b }) => b.key === node);
  if (own) return own;
  // By their milliseconds, never as strings: two spellings of one instant are one time.
  const filed = (times: ReadonlyArray<string | undefined>): Found | undefined => {
    const ms = new Set(times.map((x) => Date.parse(x ?? '')).filter(Number.isFinite));
    const then = (at: (b: CardBox) => string | undefined) => all.filter(({ b }) => ms.has(Date.parse(at(b) ?? '')));
    const answers = then((b) => b.exchange?.answer?.at), found = answers.length ? answers : then((b) => (b.exchange ? undefined : b.at));
    return found.length === 1 ? found[0] : undefined;
  };
  // A message's box has its turn's time, its reply the moment it was stored: the turn's is that reply's box where the turn filed no other there.
  const alone = !row.beside && (row.replies?.length ?? 0) < 2;
  return (kept && filed([kept.at])) ?? (!kept || alone ? filed([row.at, row.turnAt]) : undefined);
}

/** The answer the part (its end line came: `closed`) of `row` is on `t`'s card, or null. Pure. */
export function partAnswerOf(t: OrgThread, shared: ReadonlySet<string>, now: number, row: PartRow, part: { closed: boolean }): PartAnswer | null {
  return partStandingOf(t, shared, now, row, part).answer;
}

/**
 * Where a part stands on its thread's card, what its foot says (chat-thread-card.tsx):
 *   ack      its box, unread: its Acknowledge. With threads_request_response, the stored reply it is, still his: in a box or
 *            in none (a newer answer took its place)
 *   read     it asks him nothing any more, as the server says of that reply, or as the store records of its box (an answer's
 *            known mark, the summary's read): greyed, "Acknowledged" where his Acknowledge read it (`how`), else its `word`, or "Read"
 *   kept     its box, open with nothing to press and no read of his recorded (a card closed another way, an
 *            answer still asked about), a reply with more of it on a card below, or a row nothing says the reply of
 *   updated  the same with no box, and the card has words filed after its turn filed its own (`turnAt`)
 * Every one draws a foot (PART_FOOTS): a finished card always has an action unless it is
 * acknowledged, then one greyed look, so no card is left without a next step.
 *   null     no foot yet: the row streams, the part's end line has not come, or the row has no time
 */
export type PartFoot = 'ack' | 'read' | 'kept' | 'updated';
/** `filedAt`: on an `ack` standing, when its box's words were filed (ms), so a mark of his before it reads the box seen (card-seen.ts replySeen). */
export interface PartStanding { answer: PartAnswer | null; foot: PartFoot | null; how?: 'acknowledged' | 'read' | 'replied'; /** Of a `read` one no act of his ended: how it did (chat-card-stored-reply.ts endOf). */ word?: string; /** The reply it is, by its id, and what the server says of it. */ of?: string; said?: NonNullable<ReturnType<typeof onMessage<NonNullable<ReturnType<typeof boxStatusOf>>>>>; filedAt?: number; /** Of an `ack` one: no open box of the card holds the reply it is. */ noBox?: true; /** With threads_request_response: the replies of the thread these words are, a box of its card holding them or not (a newer answer took its place): what his Reply here names (chat-card-reply-model.ts). */ replies?: readonly ReplyRef[] }

/** The words of the quiet foot lines (PART_FOOTS), written once. */
export const UPDATED_WORDS = 'Updated';
export const LATEST_WORDS = 'Latest reply';
/** The same way on, at the end of the lighter card's head. */
export const NEWER_WORDS = 'Newer reply';
export const OPEN_WORDS = 'Open thread';

/**
 * What a card's foot draws for each standing: the primary Acknowledge (`ack`); the stay's greyed label
 * with its Undo while it can be taken back (`read`); else one quiet line (`line`): its words (null:
 * the thread's state word as the card's head says it) and its link, `latest` scrolling the chat to the
 * newest card of the thread drawn in it (none drawn after this one: the thread opens where the title
 * opens it), `open` the title's own action. A line's card takes no box's Acknowledge: the store records
 * no read of words no box of the card holds any more (the carried earlier note has no read mark of its
 * own, its summary's Acknowledge reads the newer summary too; a part a newer write replaced is in no
 * box), and a press never reads words this card does not draw. While white, its line has the card's
 * own Acknowledge instead, the seen mark (chat-thread-card-grey.ts SEEN_BY), which reads no box. Guard:
 * tests/web/chat-thread-card-model.test.ts (a new standing fails until its foot is placed here).
 */
export type FootLook = { kind: 'ack' } | { kind: 'read' } | { kind: 'line'; words: string | null; link: 'latest' | 'open' | null };
export const PART_FOOTS: Record<PartFoot, FootLook> = {
  ack: { kind: 'ack' },
  read: { kind: 'read' },
  updated: { kind: 'line', words: UPDATED_WORDS, link: 'latest' },
  kept: { kind: 'line', words: null, link: null },
};

/**
 * Which end line states say the work goes on: a part ending so, in plain holding words only, is a light
 * card (lightPartOf). Every state is placed here, so a new state fails the type check until it is.
 */
export const LIGHT_STATES: Record<CardState, boolean> = { working: true, waiting: true, answered: false, done: false, needs: false };

/** What makes words markup for the chat's renderer anywhere in them (plainOneLine). */
const MARKUP_ANYWHERE = ['`', '*', '[', '<', '|', '://'] as const;
/** What makes words markup at their start: a heading, a quote, a list item. */
const MARKUP_START = /^(?:#|>|[-*+] |\d+\. )/u;

/**
 * Words a light card can print as they are: plain prose on one line. A light card draws its words as
 * text, never through the chat's renderer (chat-thread-card-light.tsx), so words that hold markup
 * (code, emphasis, a link or an image, an HTML tag, a table, a bare address, a heading, a quote, a
 * list) or a line break would show as raw markup there, a link not clickable (2026-12-13 review): they
 * stay a full card, drawn by the renderer. A path in prose (beds/south.txt) is plain text. Pure.
 */
export function plainOneLine(words: string): boolean {
  const said = words.trim();
  if (/[\r\n]/u.test(said)) return false;
  if (MARKUP_ANYWHERE.some((m) => said.includes(m))) return false;
  return !MARKUP_START.test(said);
}

/**
 * A part drawn as ONE compact line (chat-thread-card-light.tsx) instead of a full card: it only says the
 * work goes on, with nothing for him. A bare working line is one light line so the chat is quick to
 * scan; real explanation above a working line stays a full card with an Acknowledge. So:
 * finished (its own end line came), that line's state working or waiting (LIGHT_STATES), never an update
 * (CardTag `update`: news for him, read as working), its words bare holding words (bareHold, the store's
 * own cut) in plain prose on one line (plainOneLine), and that it asks nothing: its line says so (needs="nothing", CardTag
 * `nothing`), or the reply it is is over with no act of his (`stands`, once it is stored: an act of his only greys a card where it
 * stands, so one he acknowledged is never made smaller by his press), and never while the server says it is his. Decided at the part's own end line, never at the
 * end of the whole reply: its standing is not asked, so a part does not draw full until the row ends
 * and then collapse. The caller adds that the chat reads its thread here (a thread moved or gone keeps
 * its full card with its away foot). A light card asks nothing of him: no Acknowledge, whatever its
 * standing. The one rule; nothing else re-derives it. Pure.
 */
export function lightPartOf(part: { closed: boolean; tag?: CardTag | undefined }, words: string, stands?: Pick<PartStanding, 'said' | 'how'> | null): boolean {
  const tag = part.tag;
  if (!part.closed || !tag || tag.update || !tag.state || !LIGHT_STATES[tag.state]) return false;
  const asks = stands?.said && stands.said.status !== 'acknowledged';
  if (asks || !(tag.nothing || stands?.how === 'read')) return false;
  return bareHold(words) && plainOneLine(words);
}

/**
 * A light card's badge: its own part's state by its end line (working or waiting), in the word and dot
 * the thread's badge uses for that state (thread-badge.ts groupBadge), never the thread's state now
 * (2026-12-13: a light card on a thread answered before read as his to read beside words that
 * say the work goes on). Null for any other part: a full card keeps the thread's badge. Pure.
 */
export function lightBadgeOf(tag: Pick<CardTag, 'state'> | undefined): ThreadBadge | null {
  const state = tag?.state;
  return state === 'working' || state === 'waiting' ? groupBadge(state) : null;
}

/** The foot's words for a thread the chat does not read here: moved to another task, another task's own, or held by none any more. */
export const MOVED_WORDS = 'Moved';
export const HELD_WORDS = 'In another task';
/** Not in this chat's list, and the server has not said yet where it is. */
export const AWAY_WORDS = 'Finding this thread';
export const GONE_WORDS = 'Only this answer is left';
/** The head of a thread nothing names any more: what the card is, never that it was not kept. */
export const GONE_TITLE = 'Earlier thread';

/** The head's word while a thread that moved has no state read of it. A thread no task holds has none. Pure. */
export function elsewhereWord(at: { node?: string | undefined; held?: boolean | undefined; gone?: boolean | undefined }): string | null {
  return !at.gone && at.node && !at.held ? MOVED_WORDS : null;
}

/**
 * A finished card of a thread the chat does not read here still draws a foot (2026-12-13: three cards
 * of a thread merged away drew none): where it went or whose it is, with the title's own action, or
 * that only these words are left (nothing opens it). Guard: tests/web/chat-thread-card-model.test.ts.
 */
export type AwayFoot = 'moved' | 'held' | 'away' | 'gone';
export const AWAY_FOOTS: Record<AwayFoot, Extract<FootLook, { kind: 'line' }>> = {
  moved: { kind: 'line', words: MOVED_WORDS, link: 'open' },
  held: { kind: 'line', words: HELD_WORDS, link: 'open' },
  away: { kind: 'line', words: AWAY_WORDS, link: 'open' },
  gone: { kind: 'line', words: GONE_WORDS, link: null },
};

/**
 * Which away foot the card of `row` draws for the thread `at` (as threadNow found it) that is not read
 * here; null while the row streams, before the part's end line, or on a row with no time (as a
 * standing's foot), and for a thread this chat holds. Pure.
 */
export function awayFootOf(row: PartRow, part: { closed: boolean }, at: { node?: string | undefined; held?: boolean | undefined; away?: boolean | undefined; gone?: boolean | undefined }): AwayFoot | null {
  if (row.streaming || !part.closed || !row.at) return null;
  return at.gone ? 'gone' : at.node ? (at.held ? 'held' : 'moved') : at.away ? 'away' : null;
}

/** The stay's label on a box read another way than by his Acknowledge. */
export const READ_WORD = 'Read';

/** His Acknowledge read the box `ackId` filed at `at`: the one rule of every surface (src/core/org/card-seen.ts boxReadByHim). */
const ackRead = (t: OrgThread, ackId: string, at: number): boolean => boxReadByHim(t, ackId, at);

/** Where the part of `row` stands on `t`'s card (PartStanding). `byReply` (threads_request_response): its Acknowledge names the reply it draws, so none beside it is read. Pure. */
export function partStandingOf(t: OrgThread, shared: ReadonlySet<string>, now: number, row: PartRow, part: { closed: boolean }, byReply = false): PartStanding {
  if (!row.at || row.streaming || !part.closed) return { answer: null, foot: null };
  const all = foundBoxesOf(t, shared, now);
  const reply = cardReplyOf(t, row), hit = byReply && !reply && (row.replies || row.beside) ? undefined : hitOf(t, all, row, reply), kept = byReply ? reply : undefined, said = kept && { said: kept.said, of: kept.id };
  if (kept?.named) {
    const [ack = null, ...also] = kept.acks, { key, ref } = kept.named;
    const answer: PartAnswer = { box: hit?.b.key ?? key.id, ack, ...(also.length ? { also } : {}), names: [key.id, ...also.map((k) => k.id)], ...(hit && hit.b.ackId !== hit.b.key ? { ackId: hit.b.ackId } : {}), replies: [ref] };
    if (kept.end) return { answer, foot: 'read', ...kept.end, ...said };
    return { answer, foot: 'ack', ...(hit?.open && (hit.b.ack || hit.b.seen) ? { filedAt: filedAt(hit.b) } : { noBox: true }), ...said };
  }
  if (kept?.end) return { answer: null, foot: 'read', ...kept.end, ...said };
  if (kept?.above) return { answer: null, foot: 'kept', ...said };
  if (hit) {
    // Holding words for him with no Acknowledge of their own on the Threads list (threads_holding_ack not in force):
    // the read of exactly these words (the box's `seen`) is this card's Acknowledge, so a part this long is always his to acknowledge.
    // Short holding words (under the store's bare-hold length, thread-answer-facts.ts answerForHim) carry no
    // `seen` with the experiment off: they are no news for him, and the card says the thread's state (kept).
    const seen = hit.b.seen ? { id: hit.b.seen.id, at: hit.b.seen.at } : null;
    const named = byReply ? drawnKeys(t, hit.b as CardBox<OrgThreadMessage>) : null;
    const old = hit.open ? hit.b.ack ?? seen : null;
    const [own, ...also] = named && (old || named.unread) ? named.keys : [];
    const answer: PartAnswer = { box: hit.b.key, ack: own ?? old, ...(also.length ? { also } : {}), ...(named?.keys.length ? { names: named.keys.map((k) => k.id) } : {}), ...(hit.b.ackId !== hit.b.key ? { ackId: hit.b.ackId } : {}), ...(named ? { replies: named.replies } : {}) };
    if (answer.ack) return { answer, foot: 'ack', filedAt: filedAt(hit.b), ...said };
    const ids = [hit.b.ackId, ...(answer.names ?? [])];
    const acked = ids.some((id) => ackRead(t, id, filedAt(hit.b)));
    if (kept && !kept.end) return { answer, foot: 'kept', ...said };
    if (!hit.open) return { answer, foot: 'read', how: acked ? 'acknowledged' : 'read' };
    // Open with nothing to press: read where the store records his read of it (his press, which may
    // close the card; an answer's known mark), else its words are on the card with no key.
    if (acked || hit.b.exchange?.known) return { answer, foot: 'read', how: acked ? 'acknowledged' : 'read' };
    return { answer, foot: 'kept', ...said };
  }
  // Only a row that knows when its turn filed can tell newer words from its own: any other says the thread's state.
  const filed = Date.parse(row.turnAt ?? '');
  return { answer: null, foot: all.some(({ b }) => !!b.text && filedAt(b) > filed) ? 'updated' : 'kept', ...said };
}

/** A reply row's thread entries as served: its `thread`, then the threads its turn wrote (`wrote`). Pure. */
export function rowThreadsOf(row: { thread?: ReplyThread | undefined; wrote?: readonly ReplyThread[] | undefined }): ReplyThread[] {
  return [...(row.thread ? [row.thread] : []), ...(row.wrote ?? [])];
}

/** The same for the row's cards: a reply said before its turn's last words has them in `within`, with no line of its own. Pure. */
export function cardThreadsOf(row: Parameters<typeof rowThreadsOf>[0] & { within?: readonly ReplyThread[] | undefined }): ReplyThread[] {
  return [...rowThreadsOf(row), ...(row.within ?? [])];
}

/** What the row's entries say its turn filed on the thread `ids` name (as it is now, then as the part named it): the entry that has the replies, where a row has two of one thread, and of a merged thread what the turn filed on it alone. Pure. */
export const filedOn = (entries: readonly ReplyThread[] | undefined, ...ids: readonly string[]): Pick<PartRow, 'turnAt' | 'replies' | 'beside'> => {
  const its = entries?.filter((x) => ids.includes(x.id)).sort((a, b) => ids.lastIndexOf(b.id) - ids.lastIndexOf(a.id)), e = its?.find((x) => x.replies ?? x.beside) ?? its?.[0];
  return { ...(e?.turnAt ? { turnAt: e.turnAt } : {}), ...(e?.replies ? { replies: e.replies } : {}), ...(e?.beside ? { beside: e.beside } : {}) };
};

/** His press of a chat card's Acknowledge, until his Undo: what it read, and the server's record of it (its Undo names it). */
export interface ChatPress { ack: { id: string; at: string; words?: string }; also?: Array<{ id: string; at: string; words?: string }>; undoAt?: string }
/** Everything a press names, its own reply first. */
export const pressNames = (p: Pick<ChatPress, 'ack' | 'also'>): Array<ChatPress['ack']> => [p.ack, ...(p.also ?? [])];

/**
 * A chat card's marks: his press while the server holds it, and the write of his that did not go
 * (an Acknowledge refused or skipped as stale: no press; an Undo refused: the press stays), said
 * beside the key he pressed in the shared words (thread-write-failure.tsx). His next press clears it.
 * `undoGone`: the server said a reloaded card's Undo came too late; it is offered no more.
 */
export interface ChatCardMarks { press?: ChatPress; failed?: WriteFailure; undoGone?: boolean }

/** What an Undo of his press takes back: the server's record's time and the boxes it named. */
export interface PressUndo { at: string; boxes: readonly string[] }

/** How far apart his press's seen mark and the server's record of its box read may be (both the server's clock, written by one press). */
export const PRESS_MARK_SLACK_MS = 60_000;

/**
 * The Undo a chat card offers for his Acknowledge, only for a press made on THIS card: the press made here
 * once the server filed it, else (after a reload: the press store is this page's own) the server's record
 * of a press that read this card's box (OrgThread.ackUndo, served while in reach) that this card's own seen
 * mark of his goes with (the card's press writes both at once; review r1 item 5: a press in the Threads
 * list, or on another card, reads the same box but is not this card's), unless the server said that Undo
 * came too late. Either only while in reach at `now`: SEEN_UNDO_MS from the record's time, on a reload or
 * not (QA 2026-12-15: a press made here kept its Undo 15.5 min on; a reload lost one made a minute before). Pure.
 */
export function pressUndoOf(press: ChatPress | undefined, standing: PartStanding | null | undefined, t: Pick<OrgThread, 'ackUndo'> | undefined, m: ChatCardMarks | undefined, mark: { by: string; at: string } | null | undefined, now: number): PressUndo | null {
  const inReach = (u: PressUndo | null) => (u && now - Date.parse(u.at) < SEEN_UNDO_MS ? u : null);
  if (press) return inReach(press.undoAt ? { at: press.undoAt, boxes: pressNames(press).map((a) => a.id) } : null);
  const ids = standing?.foot === 'read' && standing.how === 'acknowledged' && standing.answer ? [standing.answer.ackId ?? standing.answer.box, ...(standing.answer.names ?? [])] : [];
  if (!ids.length || m?.undoGone || !mark || mark.by !== HUMAN_BY) return null;
  const markAt = Date.parse(mark.at);
  const r = [...(t?.ackUndo ?? [])].reverse().find((x) => x.boxes.some((b) => ids.includes(b)) && Math.abs(Date.parse(x.at) - markAt) <= PRESS_MARK_SLACK_MS);
  return inReach(r ? { at: r.at, boxes: r.boxes } : null);
}

const marks = new Map<string, ChatCardMarks>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

/** Of one reply's cards of a thread, one per stored reply: how many stand above it, whether another of them says the thread's state and asks his decision, and the lines of those below it. */
export interface RowPlace { nth: number; headElsewhere: boolean; later: readonly (CardTag | undefined)[] }

/** Where each card of a reply stands among those of its thread there. The thread's state and his decision are on the card whose line asks it, else on the last. Pure. */
export function rowPlacesOf(pieces: ReadonlyArray<Readonly<ChatPiece>>): ReadonlyMap<Readonly<ChatPiece>, RowPlace> {
  const by = new Map<string, Extract<ChatPiece, { kind: 'card' }>[]>();
  for (const p of pieces) if (p.kind === 'card') by.set(p.thread, [...(by.get(p.thread) ?? []), p]);
  return new Map([...by.values()].flatMap((cards) => {
    const head = cards.filter((p) => p.tag?.state === 'needs').at(-1) ?? cards.filter((p) => !lightPartOf(p, p.text)).at(-1);
    return cards.map((p, nth) => [p, { nth, headElsewhere: !!head && head !== p, later: cards.slice(nth + 1).map((x) => x.tag) }] as const);
  }));
}

/**
 * Whether the line of thread `t`, as the page read it, is from before the reply of `rowAt` that wrote `latest`. The turn's end
 * stores a reply and its line in two writes, and the page can read the thread before or between them: the newest card, saved a
 * moment ago, then said the line of the reply before (such as "Chose the blue shelf labels", an answer on the card above it),
 * so two cards showed the same line at once. Till the thread has a line as new as the reply, the card says its reply's own. Pure.
 */
export function lineBeforeReply(t: Pick<OrgThread, 'latest' | 'latest_at' | 'latestSaid'>, rowAt: string, latest: string | undefined): boolean {
  const said = t.latest_at ?? t.latestSaid;
  return !!latest?.trim() && !!t.latest && !!said && !sameWords(t.latest, latest) && Date.parse(said) < Date.parse(rowAt);
}

/** One card in the chat: its thread, its reply row (the row's message id; its time only where it has none), and how many cards of the thread stand above it in that row. */
export const pressKey = (thread: string, row: string, nth = 0): string => `${thread}\n${row}${nth ? `\n${nth}` : ''}`;
/** The row a card's seen mark names: the reply's, and for a later card of its thread there which one it is. */
export const seenRowOf = (rowId: string | undefined, rowAt: string, nth: number): string => `${rowId || `at:${rowAt}`}${nth ? `#${nth + 1}` : ''}`;

export const chatPresses = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  get(key: string): ChatCardMarks | undefined { return marks.get(key); },
  set(key: string, m: ChatCardMarks | undefined): void {
    if (m && (m.press || m.failed)) marks.set(key, m); else marks.delete(key);
    tell();
  },
};

/**
 * The reply as written draws its cards only where it is the row's words with Walnut's lines taken out
 * (its tags, markers and question tag): a reply cut per question (tagged-reply-split.ts) shows one part
 * of it in each row, and a row whose path was rewritten for a remote host shows other words; either is
 * drawn as today, never twice (2026-12-11 review; the lining-up replyPartsOf does). Pure.
 */
export function writtenIsShown(written: string, shown: string, streaming: boolean): boolean {
  const flat = (s: string) => s.replace(/\s+/gu, ' ').trim();
  return flat(stripTurnMarker(stripQuestionTag(written), streaming)) === flat(shown);
}
