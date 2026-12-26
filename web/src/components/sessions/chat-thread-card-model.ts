/**
 * Which answer of a thread a reply's part in the chat is (experiment threads_chat_cards,
 * chat-thread-card.tsx), his presses on it, and which reply rows draw cards. Pure but for the press store.
 *
 * The store files a reply's answer under a message of his on the thread at one of two times: the
 * reply row's own (an answer read from the row, core/org/thread-answer-rows.ts), or the end of the
 * row's turn (a reply's part, filed by the turn's card lines: core/org/reply-part-answers.ts), which
 * a real session ends a second or two after the row. The row's entry for the thread (`thread` or one
 * of `wrote`, core/org/reply-thread-index.ts) names that second time (`turnAt`), from the turn's
 * mark on this very row, so the card's answer is the box of the thread's card (thread-card-boxes-model.ts
 * boxesOfCard, the Threads list's own boxes) whose answer was filed at the row's time or the entry's;
 * the words only choose between boxes of those times (one row answering two of his messages). A part
 * filed at neither (one that became the card's summary has no answer time; a row with no entry for the
 * thread has no `turnAt`) is the box whose words ARE the part's, or those cut short by the store's own
 * cut (thread-answer-max.ts isCutShortOf replays it), time only choosing between several (2026-12-11:
 * 10 of 33 cards missed so). An answer to one of his messages is taken by its words only when it was
 * filed at or after the row: an answer another, earlier turn filed is never this row's, the same words
 * or not (a merged thread's too); only the node's own boxes (summary, opener, earlier updates), whose
 * time is a write's, may be older. So an Acknowledge reads only the words this card draws. Its Acknowledge is
 * that box's, the very same write: none when the box is read already, or the answer was replaced or
 * is gone. None either while the row streams (its time is the client's, and the store's answer still
 * grows: he has not seen it whole), on a part whose end line has not come, or on a row with no time.
 * A part spread over several messages gets it only on the row the store filed it at: a lost button,
 * never an acknowledgement of words he did not see (2026-12-11 review).
 */
import { HUMAN_BY, SEEN_UNDO_MS, boxReadByHim } from '../../../../src/core/org/card-seen';
import { cardView } from '@open-walnut/thread-view';
import { SAME_END_MS } from '../../../../src/core/org/one-reply';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import type { ReplyThread } from '@open-walnut/reply-thread';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ServedStatus5 } from '@/components/org/conversation-status';
import { drawnKeys, type ReplyRef } from '@/components/org/drawn-keys';
import { boxesOfCard, type BoxKind, type CardBox } from '@/components/org/thread-card-boxes-model';
import { CUT_MARK, cutFormsOf } from '../../../../src/core/org/thread-answer-max';
import { bareHold } from '../../../../src/core/org/thread-answer-facts';
import type { CardState, CardTag } from '@open-walnut/card-tag';
import type { WriteFailure } from '@/components/org/thread-write-failure';
import { groupBadge, type ThreadBadge } from '@/components/org/thread-badge';
import { ownPart } from '@/components/org/request-runs';
import { sameWords } from '@/components/org/thread-tldr';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';

/** The answer a part is on its thread's card: what its Acknowledge sends (null: nothing to acknowledge), and its box. */
export interface PartAnswer { box: string; ack: { id: string; at: string; words?: string } | null; /** The same words under another message of his, read by the same press. */ also?: Array<{ id: string; at: string; words?: string }>; /** What a press names where replies record these words (org/drawn-keys.ts), read or not. */ names?: readonly string[]; /** The box's ack id where it is not its key (absent: the key), read or not: the server's Undo record of a press names it (OrgThread.ackUndo). */ ackId?: string; /** With threads_request_response: the replies these words are, by their own ids. */ replies?: readonly ReplyRef[] }

/** Words compared by their start, as the reply index finds an answer's row. */
const HEAD_CHARS = 80;
const flat = (text: string) => text.replace(/\s+/gu, ' ').trim();
const head = (text: string) => flat(text).slice(0, HEAD_CHARS);
/** A box's words as the card draws a part's: Walnut's own lines taken out (its question tag, its markers). */
const drawn = (text: string) => flat(stripTurnMarker(stripQuestionTag(text), false));

/**
 * The reply row a part is in: its time, whether it is still written, and `turnAt`, the time the row's
 * entry for this thread says its turn filed it at (ReplyThread.turnAt; absent: the row's own time only).
 */
export interface PartRow { at: string; streaming: boolean; turnAt?: string | undefined; /** When the thread's cards below it in the chat were written (ms). */ below?: readonly number[] | undefined }

/**
 * Which kinds of box a reply's part can be found in by its words (partAnswerOf), `true`, or why it can
 * never be a reply's part. Guard: tests/web/chat-thread-card-model.test.ts (a new kind fails until placed here).
 */
export const PART_BOX_KINDS: Record<BoxKind, true | string> = {
  answer: true, holding: true, update: true, opener: true,
  waiting: 'his messages with no answer yet: no words of the node on it, so never a reply\'s part',
  decision: 'the decision\'s question drawn with its choices: a chat card draws it under its words (chat-thread-card.tsx `decides`), so no words of a part stand for one',
};

/** A box of the card, whether it is open, and its words as the card draws a part's (`drawn`), flattened once per run. */
type Found = { b: CardBox; open: boolean; text: string };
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
  const found = (b: CardBox, open: boolean): Found => ({ b, open, text: PART_BOX_KINDS[b.kind] === true && b.text ? drawn(b.text) : '' });
  return [...boxes.open.map((b) => found(b, true)), ...boxes.earlier.map((b) => found(b, false))];
}

/**
 * Whether a text, as `drawn` has it, is the part `words`: those very words, or those cut short by the store's own cut (its
 * forms made once for the part, compared only when the length can match). Pure.
 */
function saysPart(words: string): (text: string) => boolean {
  const whole = flat(words);
  let cuts: ReadonlySet<string> | undefined;
  return (text) => text.length === whole.length
    ? text === whole
    : text.length < whole.length && text.endsWith(CUT_MARK) && (cuts ??= cutFormsOf(words, HEAD_CHARS)).has(text);
}

/** A reply of a thread as a part looks for it: its time and its words as the card draws them, whole and by paragraph. */
interface KeptReply { r: ThreadReply; ms: number; text: string; paras: readonly string[] }
const keptReplies = new WeakMap<OrgThread, readonly KeptReply[]>();

/** The replies `t` keeps, under his messages or its first post: read once for a thread as it stands, whichever card asks. */
function keptRepliesOf(t: OrgThread): readonly KeptReply[] {
  const known = keptReplies.get(t);
  if (known) return known;
  type Holds = { req?: number; replies?: ThreadReply[] };
  const all = [t.opener as Holds | undefined, ...(t.messages as readonly Holds[])].flatMap((m) => (m?.req === undefined ? [] : m.replies ?? []))
    .filter((r) => r.id && !isOpenerCopy(r)).map((r): KeptReply => { const own = ownPart(r.text); return { r, ms: Date.parse(r.at), text: drawn(own), paras: own.split(/\n[^\S\n]*\n/u).map(drawn).filter(Boolean) }; });
  keptReplies.set(t, all);
  return all;
}

/** Whether one of several parts of `x` is the words `whole`: a paragraph or more, each whole. Pure. */
function holdsPart(x: KeptReply, whole: string): boolean {
  return x.paras.length > 1 && x.paras.some((_, i) => { let said = ''; for (let k = i; k < x.paras.length && said.length < whole.length; k++) said = said ? `${said} ${x.paras[k]!}` : x.paras[k]!; return said === whole; });
}

/**
 * The reply of `t` that is the part `words`, or that holds it: by its words AND its time (`off`: how far a reply's time is from
 * the part's, null: another moment), never one alone (2026-12-26 review: the same words said 40 minutes before, or other words
 * of that moment, are another reply). The nearest that is these very words first, then one that says them among others: a turn
 * that says two things on one thread draws two cards, and the store keeps both as one reply (core/org/turn-words.ts joined). Pure.
 */
function replyHolding(t: OrgThread, words: string, off: (ms: number) => number | null, asks: boolean): KeptReply | undefined {
  const whole = flat(words);
  if (!whole) return undefined;
  const says = saysPart(words);
  let is: KeptReply | undefined, holds: KeptReply | undefined, isOff = Number.POSITIVE_INFINITY, holdsOff = Number.POSITIVE_INFINITY;
  for (const x of keptRepliesOf(t)) {
    const d = asks || x.r.kind !== 'ask' ? off(x.ms) : null;
    if (d === null) continue;
    if (d < isOff && says(x.text)) { is = x; isOff = d; } else if (!is && d < holdsOff && holdsPart(x, whole)) { holds = x; holdsOff = d; }
  }
  return is ?? holds;
}

/** How far a reply's time is from the nearest of `times`, where one reply's end could be both. */
const nearOf = (times: readonly (string | undefined)[]) => {
  const at = times.map((x) => Date.parse(x ?? '')).filter(Number.isFinite);
  return (ms: number): number | null => { const d = Math.min(...at.map((x) => Math.abs(ms - x))); return d <= SAME_END_MS ? d : null; };
};

/**
 * The reply a Reply on the part `words` names, whether or not a box of its card still draws it. One reply of several parts is
 * its LAST card's, the one no other card of the thread stands under before the turn's end (`row.below`): he has read down to it.
 * On an earlier card it is none, as there is more of the reply below (2026-12-26). The order is the rows', never that of the
 * words kept: a part said again longer takes its first place in them. Pure.
 */
function replyOfPart(t: OrgThread, words: string, row: PartRow): ReplyRef | undefined {
  const x = replyHolding(t, words, nearOf([row.turnAt, row.at]), false);
  if (!x || (!saysPart(words)(x.text) && row.below?.some((at) => at <= x.ms))) return undefined;
  return { id: x.r.id!, at: x.r.at };
}

/** The reply that is the part `words`, or holds it, written from `from` to its turn's end `to` (ms), and whether the server says he is through with it. Undefined: the thread keeps none. Pure. */
export function partKept(t: OrgThread, words: string, { from, to }: { from: number; to: number }): { id: string; handled: boolean } | undefined {
  const x = replyHolding(t, words, (ms) => (ms >= from - SAME_END_MS && ms <= to + SAME_END_MS ? Math.abs(ms - from) : null), true);
  return x && { id: x.r.id!, handled: (t as OrgThread & ServedStatus5).status5?.messages?.[x.r.id!] === 'acknowledged' };
}

/** The box a part is: filed at the row's time or its entry's (several: by the words' start), else the one whose words ARE the part's. */
function hitOf(all: Found[], row: PartRow, words: string): Found | undefined {
  // By their milliseconds, never as strings: two spellings of one instant are one time.
  const times = new Set([Date.parse(row.at), row.turnAt ? Date.parse(row.turnAt) : Number.NaN].filter(Number.isFinite));
  const atRow = (at: string | undefined) => !!at && times.has(Date.parse(at));
  const filed = all.filter(({ b }) => atRow(b.exchange?.answer?.at));
  const said = head(words);
  const timed = filed.length === 1 ? filed[0] : said ? filed.find(({ b }) => !!b.text && head(b.text) === said) : undefined;
  if (timed) return timed;
  // By its words: the very words this card draws, or those cut short by the store's own cut (saysPart).
  const whole = flat(words);
  if (!whole || !times.size) return undefined;
  const rowAt = Math.min(...times);
  // The turn's own span on the session's clock: from the row to its turn's end (no end known: open).
  const turnEnd = row.turnAt ? Math.max(...times) : Number.POSITIVE_INFINITY;
  // An answer to his message is this turn's only when the session wrote it inside that span: by its `at`
  // (the row's clock), never `filedAt` (the server's own clock, late by design after a host link was down:
  // reply-thread.ts), so neither an earlier turn's answer filed late nor a later turn's is this row's.
  const inTurn = (b: CardBox) => {
    const a = b.exchange?.answer;
    if (!a) return true;
    const ms = Date.parse(a.at);
    return Number.isFinite(ms) && ms >= rowAt && ms <= turnEnd;
  };
  const says = saysPart(words);
  const same = all.filter(({ b, text }) => !!text && inTurn(b) && says(text));
  if (same.length <= 1) return same[0];
  // Several: the one filed nearest at or after the row's time, else (the node's own boxes) the newest.
  const after = same.filter(({ b }) => filedAt(b) >= rowAt).sort((x, y) => filedAt(x.b) - filedAt(y.b));
  return after[0] ?? [...same].sort((x, y) => filedAt(y.b) - filedAt(x.b))[0];
}

/** The box of `t`'s card that holds the part `words` (its end line came: `closed`) of `row`, or null. Pure. */
export function partAnswerOf(t: OrgThread, shared: ReadonlySet<string>, now: number, row: PartRow, part: { words: string; closed: boolean }): PartAnswer | null {
  return partStandingOf(t, shared, now, row, part).answer;
}

/**
 * Where a part stands on its thread's card, what its foot says (chat-thread-card.tsx):
 *   ack      its box, unread: its Acknowledge
 *   read     its box, read by him as the store records it (an answer's known mark, the summary's read):
 *            greyed, said "Acknowledged" where his Acknowledge read it (`how`), else "Read"
 *   replaced its box sits behind Earlier only because newer words replaced it (an earlier update,
 *            `history`) with no record he read it, so never "Read" (amendment 1 of 2026-12-11; his Acknowledge of it before, here or in the Threads list, makes it `read`); its
 *            Acknowledge is the card's own seen mark (src/core/org/card-seen.ts), as for kept,
 *            updated and missing (chat-thread-card-grey.ts SEEN_BY)
 *   kept     its box, open with nothing to press and no read of his recorded (a card closed another way, an
 *            answer still asked about)
 *   updated  no box holds these words, and the card has words filed after this row
 *   missing  no box holds them, and nothing newer
 * Every one draws a foot (PART_FOOTS; 2026-12-12, the user, paraphrased: a finished card always
 * has an action unless it is acknowledged, then one greyed look).
 *   null     no foot yet: the row streams, the part's end line has not come, or the row has no time
 */
export type PartFoot = 'ack' | 'read' | 'replaced' | 'kept' | 'updated' | 'missing';
/** `filedAt`: on an `ack` standing, when its box's words were filed (ms), so a mark of his before it reads the box seen (card-seen.ts replySeen). */
export interface PartStanding { answer: PartAnswer | null; foot: PartFoot | null; how?: 'acknowledged' | 'read'; filedAt?: number; /** With threads_request_response: the replies of the thread these words are, a box of its card holding them or not (a newer answer took its place): what his Reply here names (chat-card-reply-model.ts). */ replies?: readonly ReplyRef[] }

/** The words of the quiet foot lines (PART_FOOTS), written once. */
export const UPDATED_WORDS = 'Updated';
export const LATEST_WORDS = 'Latest reply';
export const MISSING_WORDS = 'Not on the card';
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
  replaced: { kind: 'line', words: UPDATED_WORDS, link: 'latest' },
  updated: { kind: 'line', words: UPDATED_WORDS, link: 'latest' },
  kept: { kind: 'line', words: null, link: null },
  missing: { kind: 'line', words: MISSING_WORDS, link: 'open' },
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
 * work goes on, with nothing for him (2026-12-13, the user, paraphrased: a bare "working on it" is one
 * light line, quick to scan; real explanation above a working line stays a card he acknowledges). So:
 * finished (its own end line came), that line's state working or waiting (LIGHT_STATES), never an update
 * (CardTag `update`: news for him, read as working), its words bare holding words (bareHold, the store's
 * own cut) in plain prose on one line (plainOneLine). Decided at the part's own end line, never at the
 * end of the whole reply: its standing is not asked, so a part does not draw full until the row ends
 * and then collapse. The caller adds that the chat reads its thread here (a thread moved or gone keeps
 * its full card with its away foot). A light card asks nothing of him: no Acknowledge, whatever its
 * standing. The one rule; nothing else re-derives it. Pure.
 */
export function lightPartOf(part: { closed: boolean; tag?: CardTag | undefined }, words: string): boolean {
  const tag = part.tag;
  if (!part.closed || !tag || tag.update || !tag.state || !LIGHT_STATES[tag.state]) return false;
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

/** Where the part `words` of `row` stands on `t`'s card (PartStanding). `byReply` (threads_request_response): its Acknowledge names the reply it draws, so none beside it is read. Pure. */
export function partStandingOf(t: OrgThread, shared: ReadonlySet<string>, now: number, row: PartRow, part: { words: string; closed: boolean }, byReply = false): PartStanding {
  if (!row.at || row.streaming || !part.closed) return { answer: null, foot: null };
  const all = foundBoxesOf(t, shared, now);
  const hit = hitOf(all, row, part.words);
  if (hit) {
    // Holding words for him with no Acknowledge of their own (threads_holding_ack not in force) are read
    // by the write the Threads list sends once they were on his screen (the box's `seen`): the same read
    // of exactly these words is this card's Acknowledge, so a part this long is always his to acknowledge.
    // Short holding words (under the store's bare-hold length, thread-answer-facts.ts answerForHim) carry no
    // `seen` with the experiment off: they are no news for him, and the card says the thread's state (kept).
    const seen = hit.b.seen ? { id: hit.b.seen.id, at: hit.b.seen.at } : null;
    const named = byReply ? drawnKeys(t, hit.b as CardBox<OrgThreadMessage>) : null;
    const old = hit.open ? hit.b.ack ?? seen : null;
    const [own, ...also] = named && (old || named.unread) ? named.keys : [];
    const answer: PartAnswer = { box: hit.b.key, ack: own ?? old, ...(also.length ? { also } : {}), ...(named?.keys.length ? { names: named.keys.map((k) => k.id) } : {}), ...(hit.b.ackId !== hit.b.key ? { ackId: hit.b.ackId } : {}), ...(named ? { replies: named.replies } : {}) };
    if (answer.ack) return { answer, foot: 'ack', filedAt: filedAt(hit.b) };
    const ids = [hit.b.ackId, ...(answer.names ?? [])];
    const readAt = (at: number): boolean => ids.some((id) => ackRead(t, id, at));
    const acked = readAt(filedAt(hit.b));
    // Behind Earlier only because newer words replaced it: white unless he read it, here or in the
    // Threads list (review r2 M1: a box read anywhere is never asked of him again). A carried earlier
    // note keeps no time of its own: read where his Acknowledge came after this row drew it.
    if (!hit.open && hit.b.history) {
      const filed = filedAt(hit.b);
      const read = Number.isFinite(filed) ? acked : readAt(Date.parse(row.at));
      return read ? { answer, foot: 'read', how: 'acknowledged' } : { answer, foot: 'replaced' };
    }
    if (!hit.open) return { answer, foot: 'read', how: acked ? 'acknowledged' : 'read' };
    // Open with nothing to press: read where the store records his read of it (his press, which may
    // close the card; an answer's known mark), else its words are on the card with no key.
    if (acked || hit.b.exchange?.known) return { answer, foot: 'read', how: acked ? 'acknowledged' : 'read' };
    return { answer, foot: 'kept' };
  }
  const rowAt = Math.max(...[row.at, row.turnAt].map((x) => (x ? Date.parse(x) : Number.NaN)).filter(Number.isFinite));
  const newer = all.some(({ b }) => !!b.text && filedAt(b) > rowAt);
  const said = byReply ? replyOfPart(t, part.words, row) : undefined;
  return { answer: null, foot: newer ? 'updated' : 'missing', ...(said ? { replies: [said] } : {}) };
}

/** A reply row's thread entries as served: its `thread`, then the threads its turn wrote (`wrote`). Pure. */
export function rowThreadsOf(row: { thread?: ReplyThread | undefined; wrote?: readonly ReplyThread[] | undefined }): ReplyThread[] {
  return [...(row.thread ? [row.thread] : []), ...(row.wrote ?? [])];
}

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

/** One card in the chat: its thread and its reply row. */
export const pressKey = (thread: string, row: string): string => `${thread}\n${row}`;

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

/**
 * His last answer to the question `ask` of `t` that he took back unread (Discard on a choice that did not arrive:
 * src/core/org/thread-take-back.ts), by its message id; '' with none. A card asks anew from there: what it kept of
 * that answer ("Chose ...", its greyed choices) is over, and his next choice is held as the first one was.
 * `newer`: when the thread's newer full cards were drawn; one there when he answered is the card he answered on. Pure.
 */
export function takenBackOf(t: Pick<OrgThread, 'messages'> | undefined, ask: string | undefined, newer: readonly number[]): string {
  return answersTo(t, ask, newer).filter((m) => !!m.delivery?.withdrawn).at(-1)?.id ?? '';
}

/**
 * His answers to the decision `ask` of `t` made on this card, never one made on a newer card of the thread (`newer`: takenBackOf).
 * By when he answered, not when it was asked: a thread_update asks before the reply that draws its card.
 */
function answersTo(t: Pick<OrgThread, 'messages'> | undefined, ask: string | undefined, newer: readonly number[]): OrgThread['messages'] {
  return t?.messages.filter((m) => !!m.took && (!ask || !m.took.ask || sameWords(ask, m.took.ask))
    && !newer.some((at) => at <= Date.parse(m.at))) ?? [];
}

/**
 * Which of his messages that did not reach the agent (`all`) is his choice on this card: his last answer to the
 * decision it asked, by its send's id, or by its words once it was sent again under another one. Never another
 * message of his that says the same, nor his answer to a newer card of the thread. Pure.
 */
export function lostChoiceOf<U extends { threadId: string; queueId: string; text: string }>(t: Pick<OrgThread, 'id' | 'messages'>, ask: string | undefined, newer: readonly number[], all: readonly U[]): U | null {
  const here = all.filter((u) => u.threadId === t.id);
  const his = here.length ? answersTo(t, ask, newer).at(-1) : undefined;
  if (!his || his.delivery?.withdrawn) return null;
  return here.find((u) => u.queueId === his.key)
    ?? here.find((u) => sameWords(u.text, his.text) && !t.messages.some((m) => m.key === u.queueId)) ?? null;
}
