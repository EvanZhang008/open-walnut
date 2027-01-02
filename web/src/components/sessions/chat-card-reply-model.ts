/**
 * A chat thread card's Reply (experiment threads_chat_cards; chat-card-reply.tsx): where his words
 * are filed, and what the card shows of them after. Pure but for the page-lived record of his sends.
 *
 * Filed as a Follow up from one box of the thread's card, through the box field's own send
 * (thread-follow-up-send.ts threadFollowUp), on the thread the card is of now (a merged thread's card
 * sends to the thread it was merged into: the card passes the thread threadNow found). It names what
 * the Threads page names for the same press (org/box-reply-ref.ts): the one reply this part is, whether a
 * box of the thread still holds it or a newer one took its place, so the server reads that one alone
 * (naming the box only, a card already replied on would ask again after a reload, and the newest card,
 * with no reply on it, would say Replied; an answer replaced by a newer one would name the newest box,
 * and stay unread). Words the thread does not hold as a
 * reply of their own name its newest open box, no reply of it, and the time of this card: the server reads nothing. On a closed thread his words on such an answer open it again
 * and stand under it; naming none, they are filed as any Follow up there (threads-model.ts fileMessage).
 *
 * After the send, the card shows his words under it: those that name its reply (`replyTo`) or this card (`fromCard`), and,
 * naming none, by their time, read from the threads as stored (so the same
 * after a reload and in a second window): his Follow ups (typed on a card of the thread, never in
 * the chat itself; his pick on a decision is the decision card's own) on the thread, and the first
 * message of a thread that follows it, that he sent after this card's words and before the next
 * words the node wrote on the thread. So each of his replies sits under the card that was the node's
 * newest word when he sent it, and stays there when the answer changes the card's boxes (matched
 * by the box's id, the words would leave the card the moment the answer came; and a Reply on a card
 * he had acknowledged long before, filed as a thread of its own, never showed at all). A send this
 * page made from another card stays under that one while the page lives. Whether each still
 * waits is the server's one fact (still-waits.ts toldWaits).
 */
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { boxesOfCard } from '@/components/org/thread-card-boxes-model';
import { isLocalWords } from '@/components/org/thread-drawn-now';
import type { ReplyRef } from '@/components/org/drawn-keys';
import { boxReplyRef, boxUnread, replyRefBox } from '@/components/org/box-reply-ref';
import type { ThreadBox } from '@/components/org/thread-follow-up-send';
import { hasCardLine } from '../../../../src/lib/card-tag';
import { splitInternalLines } from '../../../../src/lib/internal-lines';
import { NO_REPLY } from '../../../../src/core/org/box-ref';
import { namesBoxOf, takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';
import { toldWaits } from '../../../../src/core/org/still-waits';

const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

export const REPLY_WORDS = 'Reply';
/** A second Enter on a card whose Reply the server has not taken yet: said on the field's "Not sent" line (FollowUpRefused). */
export const STILL_SENDING = 'Not sent: your last Reply from this card is still on its way.';
/** Who his undelivered Reply was on its way to, in the Threads list's words for it (ThreadSentWords deliveryNote): the card names no task. */
export const UNDELIVERED_OWNER = 'its task';

/** Where a card's Reply is filed: the thread, and what it names there (none: a plain Follow up of the thread). */
export interface ReplyTarget { threadId: string; box?: ThreadBox }

/** Where the Reply of the card whose part is box `box` of `t` (null: in no box) is filed; `replies`: the replies its words are (PartStanding.replies); `rowAt`: when the card was written; `onAsk`: the question this card put to him and he is through with, by its message's id: his Reply here is on that one, and ends no other. Pure. */
export function replyTargetOf(t: OrgThread, shared: ReadonlySet<string>, now: number, box: string | null, replies: readonly ReplyRef[] = [], rowAt?: string, onAsk?: string): ReplyTarget {
  const boxes = boxesOfCard(t, cardView(t, shared, { reply: true }), shared, false, now);
  // Only a box the server finds on this thread (its message, its first post, its summary).
  const named = (b: { ackId: string }) => namesBoxOf(t, b.ackId);
  const own = box ? [...boxes.open, ...boxes.earlier].find((b) => b.key === box && named(b)) : undefined;
  const newest = takesBoxInput(t) ? [...boxes.open].reverse().find(named) : undefined;
  const ref = (onAsk && replyRefBox(t, { id: onAsk })) || (own ? boxReplyRef(t, own) : (replies[0] && replyRefBox(t, replies[0])) || (newest && boxUnread(newest.ackId, rowAt)));
  // A chat card shows nothing written after it, whichever way names its box.
  return { threadId: t.id, ...(ref ? { box: { ...ref, ...(rowAt ? { drewTo: rowAt } : {}) } } : {}) };
}

/** What the host's Reply field (ReplyThreadHost.replyField) is given: the card's thread now, where it files, its row, and the close. */
export interface ChatCardReplyFieldProps {
  t: OrgThread; chat: string; target: ReplyTarget; rowAt: string; cardKey: string;
  /** He left it empty: the plain box again, with the focus on it (`rest`) after Escape. */
  onClose: (rest: boolean) => void;
  /** He is at a Reply in it. One on its way keeps the field drawn, not open, until the send settles. */
  open: boolean;
  /** The focus is still in its field since his Enter, or since his answer to the card's decision: what comes into it opens it. */
  stays: boolean;
  /** Counts his presses of the card's Reply that opened the row: each puts the focus in its field, once. */
  opened: number;
  /** The last of those presses that has its focus, and whether the focus is in the field (`inIt`). Kept by the card: a field drawn anew
   * under news takes the focus only where the one before it had it, never from where he types now. */
  focus: { current: { answered: number; inIt: boolean } };
  /** He types on right after his Enter: the row opens again for his next Reply, drawn as this returns; `later`: in this draw or the next, for words that are in it already. The focus is in it. */
  onReopen: (later?: boolean) => void;
  /** His Enter sent from the row: it leaves the card (the key reads closed). `inIt`: the focus is in its field. */
  onSending: (inIt: boolean) => void;
  /** The focus is in the row while it is out of sight, or left it. */
  onStays: (inIt: boolean) => void;
  /**
   * A send from the row settled: taken (true; a hidden row then goes) or not (false; the row shows
   * again with his words). Settles only that send: it never closes a row he opened again, nor moves his focus.
   */
  onSettled: (ok: boolean) => void;
}

/**
 * One message of his shown under a card: the thread it is filed on (the card's, or one that follows
 * it), whether it still waits for an answer, and whether its way to the task that answers it ended
 * for good (its stored `delivery` dropped: the card says so instead of the wait, as the Threads list does).
 */
export interface SentReply { m: OrgThreadMessage; t: OrgThread; waits: boolean; undelivered: boolean }

/**
 * The reply row a card is in: its time, when its turn filed the part when that was later
 * (ReplyThread.turnAt), the box of the thread's card this part is (null: in none), and the time of
 * the next row of the chat with a card of the same thread (none: this is the thread's newest card).
 * `replies`: the replies this part is (PartAnswer.replies; absent: the experiment is off).
 */
export interface ReplyRow { at: string; turnAt?: string | undefined; box?: string | null | undefined; nextAt?: string | undefined; replies?: readonly ReplyRef[] | undefined }

/** A row of the chat as the card times read it: who wrote it, its time and the threads it names as served (`thread`, then `wrote`). */
interface TimedRow { role?: string | undefined; timestamp?: string | undefined; thread?: { id: string } | undefined; wrote?: readonly { id: string }[] | undefined }

/**
 * The times of the chat's rows that name each thread (its card's rows), oldest first: one pass over
 * the chat when its rows change, so each card finds the next card of its thread without a scan.
 * Only the node's rows (assistant) draw cards: his own row carries `thread` too (the thread Walnut
 * filed it under, a card's Reply among them), and counted it would end the card's span before his
 * next Reply (2026-12-13 review: after a reload his second Reply showed under no card). Pure.
 */
export function cardTimesOf(rows: readonly TimedRow[]): ReadonlyMap<string, readonly number[]> {
  const out = new Map<string, number[]>();
  for (const r of rows) {
    if (r.role !== 'assistant') continue;
    const at = ms(r.timestamp);
    if (!Number.isFinite(at)) continue;
    for (const e of [...(r.thread ? [r.thread] : []), ...(r.wrote ?? [])]) {
      const list = out.get(e.id) ?? [];
      if (list[list.length - 1] !== at) list.push(at);
      out.set(e.id, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

/** Whether two chats' card times say the same: every thread with the same times. Pure. */
function sameCardTimes(a: ReadonlyMap<string, readonly number[]>, b: ReadonlyMap<string, readonly number[]>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, list] of a) {
    const other = b.get(id);
    if (!other || other.length !== list.length || list.some((x, i) => x !== other[i])) return false;
  }
  return true;
}

/**
 * The card times of `rows`, as `prev` itself while they say the same. The chat gives them to every
 * card (ChatCardTimesContext), and its rows are made again on each history read, translation and
 * held streamed chunk: a new map each time drew every card of the chat again (2026-12-13 review), so
 * the value is new only when a thread's cards are. Pure.
 */
export function cardTimesKept(prev: ReadonlyMap<string, readonly number[]> | null, rows: readonly TimedRow[]): ReadonlyMap<string, readonly number[]> {
  const next = cardTimesOf(rows);
  return prev && sameCardTimes(prev, next) ? prev : next;
}

/** Words as one line, however a row wraps them. */
const flatWords = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** Words line by line, each line's spaces as one, empty lines out, a line break at both ends: whole lines are found whole in it. */
const linesOf = (s: string | undefined): string => `\n${(s ?? '').split('\n').map(flatWords).filter(Boolean).join('\n')}\n`;

/**
 * A row of the chat as his words are placed in it: a saved row (`hidden`: the lines Walnut left out of it, a card line among
 * them draws a card), or a send the page holds until its row comes (`threadId`: the thread it named; `queueId`: its id in the chat till then).
 */
interface PlacedRow {
  role?: string | undefined; text?: string | undefined; timestamp?: string | undefined; msgId?: string | undefined; queueId?: string | undefined; hidden?: string | undefined; thread?: { id: string } | undefined; threadId?: string | undefined
  /** What says which of his sends it is (sendsOf), and how far a send not in the history yet is on its way. */
  walnutMessageId?: string | undefined; sourceUuid?: string | undefined; userUuid?: string | undefined; mergedUuids?: readonly string[] | undefined; status?: string | undefined
}
/** An item of the chat's live end, in its order (SessionChatHistory buildTimeline): a block still streaming, or a send of his. */
interface LiveItem { kind: string; msg?: PlacedRow; block?: { type: string; content?: unknown; msgId?: string | undefined; parentToolUseId?: string | undefined } }

/** The row a card is in, by its reply's id (the same while it streams and once it is saved), else by its time. */
export const cardRowOf = (msgId: string | undefined, at: string | undefined): string => msgId ?? at ?? '';

/** What he said in a row of this chat, as one line, and when; the thread it is filed on (null: none yet), and the nearest row above it that draws a card (`under`, cardRowOf; null: none). `lines`: a row filed on none yet, line by line (linesOf). `row`: the row they are (cardRowOf), and `over` the next row that draws a card, once it stands. `sends`, `batch`: which send they are (sendsOf). `keys`: the row has keys of its own: queued (Edit, Delete) or failed (Retry, Discard). */
export interface OwnWords { thread: string | null; words: string; at: number; under: string | null; lines?: string; row: string; over?: string; sends: string; batch?: string; keys?: 'received' | 'failed' }
/** His words in the rows of this chat, each with its place among the cards, and the last row that draws a card. */
export interface ChatSaid { said: readonly OwnWords[]; last: string | null }

/** One id of a list of them, each between two line breaks. */
const among = (ids: string, id: string): boolean => ids.includes(`\n${id}\n`);
/**
 * Which send of his a row is, by ids: the one the chat has it under till it is saved, and its line's own uuid, which a send on a
 * thread takes its id from (src/web/routes/session-chat.ts ownId), so a restart and a reload keep it. None for a line Claude Code made
 * of several sends. `batch`: the first of the sends Walnut may have put in it (src/core/echo-claims.ts): it may say more than that one.
 */
function sendsOf(r: PlacedRow): Pick<OwnWords, 'sends' | 'batch'> {
  if (r.mergedUuids?.length) return { sends: '' };
  const ids = [r.queueId, ...[r.msgId, r.sourceUuid, r.userUuid].map((u) => u && `qm-u-${u}`)].filter(Boolean);
  return { sends: ids.length ? `\n${ids.join('\n')}\n` : '', ...(r.walnutMessageId ? { batch: r.walnutMessageId } : {}) };
}

/** A card comes after what `into` holds: it stands right under his words since the card before. */
function cardComes(into: { said: OwnWords[]; last: string | null }, row: string): void {
  for (let i = into.said.length - 1; i >= 0 && into.said[i]!.over === undefined; i--) into.said[i] = { ...into.said[i]!, over: row };
  into.last = row;
}

/** `into` with `r` read after it: a row that draws a card, or words of his under the last one. */
function readRow(into: { said: OwnWords[]; last: string | null }, r: PlacedRow): void {
  if (r.role === 'assistant') { if (r.hidden && hasCardLine(r.hidden)) cardComes(into, cardRowOf(r.msgId, r.timestamp)); return; }
  const words = r.role === 'user' || r.role === undefined ? flatWords(r.text) : '', thread = r.threadId ?? r.thread?.id ?? null;
  if (words) into.said.push({ thread, words, at: ms(r.timestamp), under: into.last, row: cardRowOf(r.msgId ?? r.queueId, r.timestamp), ...(thread === null ? { lines: linesOf(r.text) } : {}), ...sendsOf(r), ...(r.queueId && (r.status === 'received' || r.status === 'failed') ? { keys: r.status } : {}) });
}

/**
 * The user's words in the chat's saved rows, in the chat's order: a card's Reply is one of them, so its words stand there once, and
 * the card says only how they stand (else a long reply would show in the greyed card and again right under it).
 * The order is the rows' own, never their times: a message sent while the agent works stands where the agent took it, under
 * what was written meanwhile, with its send time (ordered by time, the card replied on would show none of the reply's words). Pure.
 */
export function chatSaidOf(rows: readonly PlacedRow[]): ChatSaid {
  const out: { said: OwnWords[]; last: string | null } = { said: [], last: null };
  for (const r of rows) readRow(out, r);
  return out;
}

/** Whether a streamed reply draws a card, once per block object: a block that grows is a new one. */
const blockCards = new WeakMap<object, boolean>();
function blockDrawsCard(block: NonNullable<LiveItem['block']>): boolean {
  if (block.type !== 'text' || !block.msgId || block.parentToolUseId || typeof block.content !== 'string') return false;
  let is = blockCards.get(block);
  // Read as its saved row will be: a card line quoted in the reply's words draws none there.
  if (is === undefined) blockCards.set(block, is = hasCardLine(block.content) && hasCardLine(splitInternalLines(block.content).hidden));
  return is;
}

/**
 * `saved` (chatSaidOf) with the chat's live end read after it: his sends on their way, each where the chat draws it among the
 * replies still streaming. `prev` itself while it says the same (cardTimesKept). Pure.
 */
export function chatSaidKept(prev: ChatSaid | null, saved: ChatSaid, live: readonly LiveItem[] = []): ChatSaid {
  const next = { said: [...saved.said], last: saved.last };
  // Read with none of his on its way too: his Enter asks which card is the last before the chat has drawn his send (2026-12-26
  // review: his words showed on a card still streaming, and went as his row came right under it).
  for (const x of live) {
    if (x.msg) readRow(next, x.msg);
    else if (x.block && blockDrawsCard(x.block)) cardComes(next, cardRowOf(x.block.msgId, undefined));
  }
  return prev && prev.last === next.last && prev.said.length === next.said.length
    && next.said.every((n, i) => { const p = prev.said[i]!; return p.thread === n.thread && p.words === n.words && p.lines === n.lines && p.under === n.under && p.row === n.row && p.over === n.over && p.sends === n.sends && p.batch === n.batch && p.keys === n.keys && Object.is(p.at, n.at); }) ? prev : next;
}

/** The store keeps a long message's start only: what of it a row is asked for. */
const WORDS_ASKED = 200;
/** How much earlier than its filing a send's row may read: two machines' clocks. A row filed on no thread yet is as near on the other side too. */
const ROW_NEAR_MS = 120_000;

/** Whether a row filed on no thread yet is his send all the same: near it in time, and saying just that, or holding it as whole lines (what Walnut and Claude Code add stands on lines of its own). */
function unfiledSays(o: OwnWords, text: string, words: string, t: number): boolean {
  if (!(Math.abs(o.at - t) <= ROW_NEAR_MS)) return false;
  const lines = linesOf(text), long = lines.length > WORDS_ASKED;
  return o.words === words || !!o.lines?.includes(long ? lines.slice(0, WORDS_ASKED) : lines);
}

/**
 * The row of this chat that says `text`, his on one of `threads` at `at`: the nearest in time, for he may say the same twice.
 * Never the whole row's text: its row may say more, as Walnut puts what a picture is above his words and its notes under them,
 * and Claude Code takes several sends as one line. A row not filed yet counts (unfiledSays): its thread comes with a later read. Pure.
 */
function rowSaying(chat: ChatSaid | null, threads: readonly (string | undefined)[], text: string, at: string): OwnWords | undefined {
  const words = flatWords(text).slice(0, WORDS_ASKED).trim();
  if (!chat || !words) return undefined;
  const t = ms(at), away = (o: OwnWords) => { const d = Math.abs(o.at - t); return Number.isNaN(d) ? Number.POSITIVE_INFINITY : d; };
  let best: OwnWords | undefined;
  for (const o of chat.said) {
    if (o.thread === null ? !unfiledSays(o, text, words, t) : !threads.includes(o.thread) || o.at < t - ROW_NEAR_MS || !o.words.includes(words)) continue;
    if (!best || away(o) <= away(best)) best = o;
  }
  return best;
}

/**
 * Whether the chat's own row right under the card in row `card` says `text`: then the card does not say it too. With another card
 * between, of any thread, or no row of it, the card says the words (else a reply on an older card would show only "Replied" there,
 * with its text at the far end of the chat). THE one rule for words on their way, stored, and after a reload. Pure.
 */
export function saidUnder(chat: ChatSaid | null, card: string, threads: readonly (string | undefined)[], text: string, at: string): boolean {
  const row = rowSaying(chat, threads, text, at);
  return !!row && (row.under === null || row.under === card);
}

/**
 * The row of this chat that is the send `key` of his (ThreadMessage.key, or the id the chat has it under), which says `text`: by
 * an id both keep, never by its words, for a short reply's letters stand in many a longer sentence of his. None known: undefined. Pure.
 */
export const rowOfSend = (chat: ChatSaid | null, key: string | undefined, text: string): OwnWords | undefined => (key ? chat?.said.find((o) => among(o.sends, key) || (o.batch === key && o.words === flatWords(text))) : undefined);

/** Whether row `row` says `text` and nothing more. Pure. */
export const saysOnly = (chat: ChatSaid | null, row: string, text: string): boolean => !!chat?.said.some((o) => o.row === row && o.words === flatWords(text));

/** The row of this chat that says `text` right over the card in row `card`, with no other card between: then the card does not say it. Pure. */
export function rowOver(chat: ChatSaid | null, card: string, threads: readonly (string | undefined)[], text: string, at: string): string | undefined {
  const row = rowSaying(chat, threads, text, at);
  return row?.over === card ? row.row : undefined;
}

/** Whether a card stands below the card in row `card`: his next send, the chat's last row, is then not right under it. Pure. */
export function cardBelow(chat: ChatSaid | null, card: string): boolean {
  return !!chat && chat.last !== null && chat.last !== card;
}

/** The time of the first row after `rowAt` with a card of any of `ids` (the thread now, the thread the part named); undefined: none. Pure. */
export function nextCardAtOf(times: ReadonlyMap<string, readonly number[]> | null, ids: readonly string[], rowAt: string): string | undefined {
  const at = ms(rowAt);
  if (!times || !Number.isFinite(at)) return undefined;
  let next = Number.POSITIVE_INFINITY;
  for (const id of new Set(ids)) for (const x of times.get(id) ?? []) if (x > at) { if (x < next) next = x; break; }
  return Number.isFinite(next) ? new Date(next).toISOString() : undefined;
}


/** When the node wrote the words of box `box` of `t`'s card: its summary, its first post, or its answer under that message of his. */
function boxWroteAt(t: OrgThread, box: string | null | undefined): number {
  if (!box) return Number.NaN;
  if (box === 'description') return ms(t.replyAt);
  if (box === 'opener') return ms(t.opener?.at);
  return ms(t.messages.find((m) => m.id === box)?.answer?.at);
}

/** A write of the node this soon after a card's row, nothing of his in between, is that turn's own filing of the card's words (the server's clock, a moment after the row). */
const FILED_WITH_PART_MS = 60_000;

/**
 * The span his replies to a card fall in: after the card's own words (its row, its turn's filing, and
 * what that turn filed a moment after: the card's box and the thread's summary, within
 * FILED_WITH_PART_MS of the row with nothing of his in between) and before the next words the node
 * wrote on `t` (an answer under a message of his, by the session's clock, or its summary); null for a
 * row with no time. The box's and the summary's times are read only as that filing: they are the
 * thread's times NOW, and a later write moves them (2026-12-13: a card whose part answered his message
 * ended its span at the summary its own turn filed, and a summary filed again later started a card's
 * span after his Reply; either way his words showed under no card until a later answer). The next
 * card of the thread in the chat (`row.nextAt`) bounds it: no filing at or after it is this card's,
 * and the span ends there at the latest, so a Reply shows under one card, the thread's last at or
 * before it (2026-12-13: a later card that wrote only the summary 45 s after an earlier card's row
 * gave both the same span, and his Reply showed under both after a reload). Pure.
 */
function replySpanOf(t: OrgThread, row: ReplyRow): { from: number; to: number } | null {
  const starts = [ms(row.at), ms(row.turnAt)].filter(Number.isFinite);
  if (!starts.length) return null;
  const rowAt = Math.max(...starts);
  const next = Number.isFinite(ms(row.nextAt)) ? ms(row.nextAt) : Number.POSITIVE_INFINITY;
  const filedWith = (x: number) => Number.isFinite(x) && x > rowAt && x < next && x - rowAt <= FILED_WITH_PART_MS
    && !t.messages.some((m) => { const a = ms(m.at); return a > rowAt && a < x; });
  for (const x of [boxWroteAt(t, row.box), ms(t.replyAt)]) if (filedWith(x)) starts.push(x);
  const from = Math.max(...starts);
  const wrote = [...t.messages.map((m) => ms(m.answer?.at)), ms(t.replyAt)].filter((x) => Number.isFinite(x) && x > from);
  return { from, to: Math.min(next, ...wrote) };
}

/**
 * His words typed on a card of their thread (a Follow up), not his pick on a decision: the decision card shows that itself.
 * The page's guess of words on their way (heardOn) says neither which card they came from nor that they are a pick: a pick
 * stood under an older card of its thread, greyed as replied on, until the server answered (2026-12-24, QA). One on a question the
 * thread kept open beside its own is marked there alone (`onQuestion`): it stood under the newest card, which asked another (2027-01-01). Pure.
 */
const typedOnCard = (m: OrgThreadMessage): boolean => m.via === 'follow-up' && !m.chose && m.onQuestion?.pick === undefined && !isLocalWords(m);

/**
 * Whether words he typed on a card of `t` stand on the one that is reply `reply`, written at `at` (ms): they name that reply, or,
 * naming none, that card. Such a card never goes into a fold, whatever else he did with it (card-rows.ts olderFolded). Words that name
 * neither, which sentRepliesOf places by their time, hold no card out. Pure.
 */
export function hisWordsOn(t: OrgThread, reply: string, at: number, threads: readonly OrgThread[]): boolean {
  const on = (m: OrgThreadMessage | undefined) => !!m && typedOnCard(m) && (m.replyTo ? m.replyTo.id === reply : ms(m.fromCard) === at);
  return t.messages.some(on) || threads.some((x) => x.follows === t.id && x.id !== t.id && on(x.messages[0]));
}

/**
 * His messages shown under the card `cardKey` of `t` in reply row `row`, oldest first: those of `t`,
 * and the first message of each thread of `threads` (the chat's list) that follows `t`, his Reply
 * on the card once `t` was closed. `sends`: the send ids this page holds, each with the card it was
 * sent from. Pure.
 */
export function sentRepliesOf(t: OrgThread, row: ReplyRow, cardKey: string, sends: ReadonlyMap<string, string>, threads: readonly OrgThread[] = []): SentReply[] {
  const span = replySpanOf(t, row);
  const out: SentReply[] = [];
  const take = (on: OrgThread, m: OrgThreadMessage) => {
    const from = sends.get(m.id) ?? (m.key ? sends.get(m.key) : undefined);
    const at = ms(m.at);
    // Naming the reply it answers, it is that card's, never the newest one's by its time.
    const to = row.replies && m.replyTo?.id;
    // His answer to a question stands with that question (chat-card-decided.tsx), never by its time under the card of a later one.
    // Said on words the thread does not hold as they stand: under no card that is an answer of it.
    const elsewhere = !!row.replies?.length && !!m.reReplies?.includes(NO_REPLY);
    const mine = to ? row.replies!.some((r) => r.id === to) : m.fromCard ? ms(m.fromCard) === ms(row.at) : !elsewhere && !m.onQuestion && !!span && at > span.from && at < span.to;
    const inSpan = typedOnCard(m) && mine;
    // Sent from a card on this page: under that card, whichever span it falls in.
    if (from !== undefined ? from === cardKey : inSpan) out.push({ m, t: on, waits: toldWaits(on, m), undelivered: m.delivery?.state === 'dropped' });
  };
  for (const m of t.messages) take(t, m);
  for (const x of threads) if (x.follows === t.id && x.id !== t.id && x.messages[0]) take(x, x.messages[0]);
  return out.sort((a, b) => ms(a.m.at) - ms(b.m.at));
}

/**
 * His words on their way from a card (pressKey), from his Enter until the stored thread holds them:
 * the field empties at his Enter (ChatInput's send), and the chat draws them at once in a row of its
 * own (hooks/chat-row-sends.ts); the card says "Sending" (stay-words-sent.ts) until the server took them (`id`, its
 * answer: then they wait for an answer as any Reply). A send that failed takes them away: the field
 * has them back with its "Not sent" line (2026-12-13: while the session's answer to the send was slow,
 * his words were nowhere for 20 s). `row`: the id the chat has its row under till then. `left`: the chat was told of that row, and has drawn it if it shows that session.
 */
export interface PendingReply { text: string; at: string; id?: string; row?: string; left?: true }

/**
 * How long a Reply the server has not answered holds its card's next one back. A send whose answer
 * never comes (a socket that stays open and silent) must not lock the card's Reply until a reload
 * (2026-12-13 review).
 */
export const SENDING_HOLD_MS = 30_000;

/** Whether card `key` has a Reply the server has not yet taken (no id, sent under SENDING_HOLD_MS ago): a second one waits for it, so no second entry can take its id. */
export function sendingFrom(key: string, now: number): boolean {
  const p = pending.get(key);
  return !!p && !p.id && now - Date.parse(p.at) < SENDING_HOLD_MS;
}


/** Whether the card still draws its pending Reply: none of its Replies read from the stored threads is it. Pure. */
export function pendingShown(p: PendingReply | undefined, replies: readonly SentReply[]): p is PendingReply {
  return !!p && !replies.some((r) => !!p.id && (r.m.id === p.id || r.m.key === p.id));
}

/** The send ids of his Replies, each with the card (pressKey) it was sent from, while the page lives. */
let sends: ReadonlyMap<string, string> = new Map();
/** Each card's Reply on its way (PendingReply), while the page lives. */
let pending: ReadonlyMap<string, PendingReply> = new Map();
/** The cards whose Reply went with no id (chatReplies.went), while the page lives. */
let wentBare: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

export const chatReplies = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  /** Every send of the page: a new map after each, so a reader comparing by identity sees the change. */
  all(): ReadonlyMap<string, string> { return sends; },
  /**
   * The server took the send from card `key`: its id. `at` names the send (the time `sending` took):
   * the answer of an earlier send that came late never marks the card's newer one.
   */
  add(key: string, id: string, at?: string): void {
    sends = new Map([...sends, [id, key]]);
    const p = pending.get(key);
    if (p && (at === undefined || p.at === at)) pending = new Map([...pending, [key, { ...p, id }]]);
    tell();
  },
  /** Every card's Reply on its way: a new map after each change. */
  pendingAll(): ReadonlyMap<string, PendingReply> { return pending; },
  /** His Enter on card `key`: his words, on their way. */
  sending(key: string, text: string, at: string): void { pending = new Map([...pending, [key, { text, at }]]); tell(); },
  /** The chat has the words on their way from card `key` in a row of its own, under this id. */
  inRow(key: string, row: string): void { const p = pending.get(key); if (p && p.row !== row) { pending = new Map([...pending, [key, { ...p, row }]]); tell(); } },
  /** The chat was told of the row of the words on their way from card `key`, and has drawn since: showing none now, it has none coming. */
  left(key: string): void { const p = pending.get(key); if (p && !p.left) { pending = new Map([...pending, [key, { ...p, left: true as const }]]); tell(); } },
  /** The send from card `key` (the one `sending` took at `at`, when named) did not go: its words are back in the field. */
  failed(key: string, at?: string): void {
    const p = pending.get(key);
    if (!p || (at !== undefined && p.at !== at)) return;
    const next = new Map(pending); next.delete(key); pending = next; tell();
  },
  /**
   * The send from card `key` went. Taken with no id (a resend of a send still waiting, a redirect
   * followed, an answer naming no message: useSessionSend says true without onAnswer), the card has
   * nothing to match it by, so it stops drawing it: the stored thread shows what was filed on its
   * next read (2026-12-13 review: such a Reply said "Sending" until a reload, or showed twice). The
   * card stays greyed all the same (wentFrom): it went, and the grey taken at his Enter never comes off.
   */
  went(key: string, at?: string): void {
    const p = pending.get(key);
    if (!p || p.id || (at !== undefined && p.at !== at)) return;
    wentBare = new Set([...wentBare, key]);
    this.failed(key, at);
  },
  /** Every card whose Reply went with no id to match it by (went), while the page lives: a new set after each. */
  wentAll(): ReadonlySet<string> { return wentBare; },
};
