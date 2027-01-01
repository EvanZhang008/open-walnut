/**
 * The node's answer to one of his thread messages, read from transcript rows (pure; the reads, the
 * store and the turn-end wiring are thread-answers.ts). Which row is his message, which rows are the
 * node's words, where a turn ends (at its words, or at an engine's error line), and which turn
 * Walnut resent his message to after an error.
 */
import { hasWordsBeyondControl } from '../../lib/walnut-control-text.js';
import { lastWordRow, spanEndsInAnswer } from '../../lib/turn-end-marker.js';
import { readCardTags } from '../../lib/card-tag.js';
import { endsOnWords, readNamesThread } from '../../lib/card-turn.js';
import { cardStreamNow } from './card-stream-switch.js';
import { cardReadNow } from './card-read-now.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
import { readAboutTag, stripAboutTag } from './message-about.js';
import { answerMayAttach } from './thread-answer-off.js';
import { asksOwnAnswer } from './thread-answer-earlier.js';
import { verifiedSource, type ThreadAnswer, type ThreadMessage, type ThreadTextSource } from './threads-model.js';
import { rowMatches, type AnswerRow } from './thread-row-words.js';

// The match itself lives in thread-row-words.ts (pure, shared with the web).
export { hisWordsInRow, norm, rowMatches, type AnswerRow } from './thread-row-words.js';

/** How far before its filing time a message's chat row may sit (clock and queue slack). */
export const ROW_BEFORE_MS = 2 * 60_000;
/** A queued message reaches the chat late, never this late. */
export const ROW_AFTER_MS = 12 * 3600_000;
/**
 * How long a message whose turn an engine's error line ended waits for Walnut's resend of it
 * before a turn's end may count it again (turnsOver), measured from the error row to the newest
 * row read (the rows' own clock). Walnut resends after a context-full recovery or a safeguard
 * switch, within minutes; a time-out, an overload or a limit is never resent, and without this
 * bound such a message kept every turn end of a busy lead reading back for it (2026-12-10 review
 * round 2, R2). What is given up for it: a resend that comes later than this plus TRIES_MAX turn
 * ends (thread-answer-reach.ts) finds the message given up, and its answer can wait up to
 * REACH_KEEP_MS before a read files it.
 */
export const RESEND_WAIT_MS = 2 * 3600_000;
/** The reply as words: without the turn marker and the tasks line, is anything said? */
function said(text: string): boolean {
  return hasWordsBeyondControl(stripAboutTag(text));
}

/** A row of the node's own words: an assistant row that is no tool call, says something and is no engine's error line. Pure. */
export function isReplyRow(row: AnswerRow): boolean {
  return row.role === 'assistant' && !row.kind && said(row.text) && !isEngineRow(row);
}


/**
 * Whether the row at `k` starts a new turn: a message sent into the session after a span that ended
 * in the node's words. One after a tool call came in while the turn was still working (Walnut
 * delivers it into the running turn), so the turn goes on. The history's own rule, read through its
 * own function (lib/turn-end-marker.ts spanEndsInAnswer: an info line is passed over; review round 3,
 * N8), these rows seen as its rows (a tool row is a tool call). A Stop hook's sent-back note is no
 * row here at all: the projection hands a CLI-injected line to the row before it
 * (transcript-injected.ts), and the history parse counts it in the turn (history-parse.ts
 * turnReplyOf). Pure.
 */
function startsTurn(rows: readonly AnswerRow[], k: number): boolean {
  return rows[k].role === 'user' && spanEndsInAnswer(rows, -1, k, asTurnRow);
}

/**
 * A transcript row as the turn rule reads a history row: a tool row is a tool call, and a system row
 * that names no kind is an error line (it is an engine's or Walnut's line: engine-error-row.ts).
 */
const asTurnRow = (r: AnswerRow) => ({
  role: r.role as 'user' | 'assistant' | 'system',
  ...(r.role === 'system' ? { systemVariant: r.systemVariant ?? 'error' } : {}),
  ...(r.kind === 'tool' ? { tools: [{ name: r.text }] } : {}),
});

/** An info line the turn rule passes over (lib/turn-end-marker.ts lastWordRow): never a turn's end nor its words. Pure. */
const infoLine = (r: AnswerRow): boolean => lastWordRow([r], -1, 1, asTurnRow) < 0;

/**
 * Whether the turn of reply row `at` holds an opening line (threads_card_stream in force:
 * card-stream-switch.ts cardStreamNow): any row of that turn up to `at`, back to where the turn
 * started (startsTurn), over his messages that came in while it worked and over a tool call. Then
 * its words are read by pairs (card-turn.ts) and the whole reply is never anyone's answer
 * (2026-12-05 review, M1: a pair that went wrong put every thread's words under his message; round
 * 2, B1: his message during the turn cut the walk short, and the words after it were filed whole
 * on his other thread). An engine's error line ends a turn too; an info line is passed over. Pure but
 * for the switch.
 */
export function turnOpensCards(rows: readonly AnswerRow[], at: number): boolean {
  return cardStreamNow() && turnLinesHold(rows, at, (r) => !!r.opens?.length);
}

/**
 * Whether the turn of reply row `at` holds a card line that names a thread (an opening line, a state
 * or merge line, read or not):
 * then every word of the turn above or inside a line is that line's part, filed on the thread it names
 * (reply-part-answers.ts), and the reply is no one's whole answer. 2026-12-16, a lead's own threads:
 * his message on Y waited, the next reply held parts for X1 and X2 only, and the words of a reply row
 * were filed under his message on Y (plain lines, or opening lines while the stream read off). A line
 * that names no thread (`unnamed`: "none", a placeholder) is no thread's part (lib/card-turn.ts
 * readNamesThread). The words outside every part (after
 * the last line) still answer: a done line with no words of its own takes them (reply-card-earlier.ts).
 * `chosen`: that reply was named as the answer by its time (thread-chat-answers.ts), so what its own line says of it is not asked.
 * Pure but for the switch.
 */
export function turnNamesThreads(rows: readonly AnswerRow[], at: number, own?: string, chosen = false): boolean {
  // Its own line says whether the turn's words are an answer: one at work, one that owes it still, or an emoji alone, says they are none (card-turn.ts endsOnWords).
  let ends: boolean | undefined;
  const others = turnLinesHold(rows, at, own ? (r) => { ends ??= r.cards.length ? endsOnWords(r.cards.at(-1)!) : r.reacts?.length ? false : undefined; return r.cards.some((c) => !!c.merge) || namedThreadsOf(r).some((t) => t !== own); } : readNamesThread);
  return others || (!chosen && ends === false);
}

/**
 * The threads a read of lines names: each line's, each opening's, each unread line's. With `own` (the
 * thread of the message an answer is looked for), a turn whose lines name that thread alone holds no
 * other thread's words: its reply is still that message's answer (2026-12-16: a host's turns, whose
 * parts its leader could not file, left his first question unanswered by the chat's read too). A merge
 * line still refuses it: where the merge's words land is the part door's call, which may be nowhere
 * (reply-part-answers.ts). Opening lines with threads_card_stream on stay refused (turnOpensCards):
 * their pairs are read whole there. Pure.
 */
function namedThreadsOf(r: ReturnType<typeof readCardTags>): string[] {
  return [...r.cards.map((c) => c.thread), ...(r.opens ?? []), ...r.unread.map((u) => u.thread)];
}

/**
 * The walk both rules share: any row of the node's words in the turn of reply row `at`, up to `at`,
 * back to where the turn started (startsTurn), over his messages that came in while it worked and over
 * a tool call, whose lines Walnut took out (`hidden`), read by the one reader, `hit`. An engine's error
 * line ends a turn too; an info line is passed over. Pure.
 */
function turnLinesHold(rows: readonly AnswerRow[], at: number, hit: (read: ReturnType<typeof readCardTags>) => boolean): boolean {
  for (let k = at; k >= 0; k--) {
    const row = rows[k];
    if (infoLine(row)) continue;
    if (isEngineRow(row) && k < at) return false;
    // The lines alone, read with the one set of options (card-read-now.ts): a switched attribute never makes a line unread here only.
    if (row.role === 'assistant' && row.hidden && hit(readCardTags(row.hidden, cardReadNow(false)))) return true;
    if (startsTurn(rows, k)) return false;
  }
  return false;
}

/**
 * The node's words in reply row `at` as an answer kept on his message (its tasks line read off as
 * `about`); none when its turn opened its threads' words (turnOpensCards) or, with the reply as the
 * card, named a thread in any line (turnNamesThreads) but `own`, the thread of the message it may
 * answer: the lines' own parts are their answers, each on its own thread, never under his message on
 * a thread no line named. The one way a reply row becomes
 * an answer (tests/core/org/whole-reply-readers-guard.test.ts), for the chat's read (thread-answers.ts).
 * Pure but for the switches.
 */
export function answerOfRow(rows: readonly AnswerRow[], at: number, own?: string): ThreadAnswer | null {
  const row = rows[at];
  if (turnOpensCards(rows, at) || turnNamesThreads(rows, at, own)) return null;
  const about = row.about?.length ? row.about : readAboutTag(row.text).ids;
  return { text: row.text, at: row.timestamp, ...(about.length ? { about: [...about] } : {}), ...(row.msgId ? { msgId: row.msgId } : {}) };
}

/**
 * Each message's own row in these rows, oldest message first: the first row of its words in its span
 * not taken by an older one ("yes" twice is two rows, each answered on its own). A message whose row
 * the rows do not hold is left out. Pure.
 */
function rowsOfMessages<M extends ThreadMessage>(messages: readonly M[], rows: readonly AnswerRow[]): Array<[M, number]> {
  const out: Array<[M, number]> = [];
  const used = new Set<number>();
  for (const m of [...messages].sort((a, b) => a.at.localeCompare(b.at))) {
    const at = Date.parse(m.at);
    for (let k = 0; k < rows.length; k++) {
      const ts = Date.parse(rows[k].timestamp);
      if (ts < at - ROW_BEFORE_MS || used.has(k)) continue;
      if (ts > at + ROW_AFTER_MS) break;
      if (rowMatches(rows[k], m)) { used.add(k); out.push([m, k]); break; }
    }
  }
  return out;
}

/**
 * The messages whose own turn these rows show over: a row that opens a later turn (startsTurn)
 * stands after the message's row, or, when the rows hold no row of it, after the span its row may
 * sit in (ROW_AFTER_MS past its filing). A message whose turn is the one still running never is: its
 * reply may yet be written (2026-12-10 review, B1). A lead takes its next queued message the moment a
 * turn ends, so its chat is never at rest at a turn's end, and only this tells that an older
 * message's turn is done.
 *
 * Never over here (2026-12-10 review round 1): a letter note, whose answer is the node's turn in the
 * letter's own thread (thread-answers.ts letterAnswerOf), which no chat turn tells about (B1); and a
 * message whose turn an engine's error line ended, until Walnut resent it and a turn opened after
 * that resend (resentAfter's rule; B2). `resend`: those last ones, whose answer only a resend can
 * bring: a turn's end does not count them, the chat at rest or not, for RESEND_WAIT_MS after the
 * error (review round 2, R2). Pure.
 */
export function turnsOver(messages: readonly ThreadMessage[], rows: readonly AnswerRow[]): { over: Set<string>; resend: Set<string> } {
  let last = -1;
  for (let k = rows.length - 1; k > 0 && last < 0; k--) if (startsTurn(rows, k)) last = k;
  const over = new Set<string>();
  const resend = new Set<string>();
  // Letters are matched too: each holds its own row, as in answersFromRows.
  const own = new Map(rowsOfMessages(messages, rows).map(([m, i]) => [m.id, i]));
  for (const m of messages) {
    if (m.via === 'letter') continue;
    const i = own.get(m.id);
    const state = i !== undefined ? turnAt(rows, i, m) : last >= 0 && Date.parse(rows[last].timestamp) > Date.parse(m.at) + ROW_AFTER_MS ? 'over' : 'open';
    if (state === 'over') over.add(m.id);
    else if (state === 'resend') resend.add(m.id);
  }
  return { over, resend };
}

/**
 * Where the turn of `m`'s row `i` stands, by the one walk the answer is read by (replyRun): `over`
 * once the reply run after it was closed; `open` while it may still be written (in doubt, not over:
 * a row with no words before any reply is no turn's end there either). After an engine's error
 * line, as the turn Walnut resent it to stands; `resend` while none was and the error is younger
 * than RESEND_WAIT_MS against the newest row; past that, the error is passed over and a later
 * turn's start makes it over. Pure.
 */
function turnAt(rows: readonly AnswerRow[], i: number, m: AnswerFor): 'over' | 'open' | 'resend' {
  const run = replyRun(rows, i);
  if (run.end !== 'error') return run.end === 'closed' ? 'over' : 'open';
  const r = resendOf(rows, run.at, m);
  if (r >= 0) return turnAt(rows, r, m);
  if (Date.parse(rows[rows.length - 1].timestamp) - Date.parse(rows[run.at].timestamp) < RESEND_WAIT_MS) return 'resend';
  for (let k = run.at + 1; k < rows.length; k++) if (startsTurn(rows, k)) return 'over';
  return 'open';
}

/**
 * Pure: the answers these transcript rows hold for the messages that have none yet. Messages
 * already answered are matched too, only to hold their rows ("yes" again is not the earlier yes).
 * `wholeUntil`: the time up to which the chat is finished (its turn ended, or it runs none); a
 * reply run that reaches past it, or past the end of what was read without a turn's end, may still
 * be talking and is not kept. Null: only runs a later message closed are whole.
 */
export function answersFromRows(
  messages: readonly ThreadMessage[],
  rows: readonly AnswerRow[],
  opts: {
    wholeUntil: string | null;
    /** The session these rows are the transcript of: every answer read here is its words. */
    source?: ThreadTextSource;
    /** Each message's thread, by message id: a reply whose lines name that thread alone still answers it (answerOfRow). */
    threadOf?: ReadonlyMap<string, string>;
    /** The answer of his newer message is none for the older one, in another Request of the thread (request-groups.ts answerStands): one reply is the newer's alone (reply-part.ts itsRequestOnly). */
    apart?: (newer: string, older: string) => boolean;
  },
): Map<string, ThreadAnswer> {
  const source = verifiedSource(opts.source);
  const out = new Map<string, ThreadAnswer>();
  // What each question of his was answered with, the newest first: an older one in another Request is not answered by it too.
  const said: Array<{ id: string; reply: ThreadAnswer }> = [];
  const read = (m: ThreadMessage, i: number): ThreadAnswer | null => answerAfter(rows, i, opts.wholeUntil, { text: m.text, images: m.images, via: m.via, thread: opts.threadOf?.get(m.id) });
  const matched = rowsOfMessages(messages, rows);
  const others = new Set<string>();
  if (opts.apart && matched.length > 1) for (const [m, i] of [...matched].reverse()) {
    const reply = asksOwnAnswer(m) && !m.needsLine ? read(m, i) : null;
    if (!reply) continue;
    if (said.some((x) => x.reply.at === reply.at && x.reply.text === reply.text && opts.apart!(x.id, m.id))) others.add(m.id);
    else said.push({ id: m.id, reply });
  }
  for (const [m, i] of matched) {
    // A letter answer is answered in the letter's own thread (letterAnswerOf), never by the chat:
    // the node's next chat words may be about anything else, and a letter note would then show an
    // unrelated reply as its answer.
    // Nor one the agent said asks for nothing: the words above its emoji are the chat's alone (lib/card-receipt.ts).
    // Nor one a turn that read it left waiting: the words after it are a later turn's, and only a line makes them his answer (message-needs-line.ts).
    if (m.answer || m.asksNothing || m.needsLine || m.via === 'letter' || others.has(m.id)) continue;
    const answer = read(m, i);
    // The reply the node took off this message stays off (thread-answer-off.ts).
    if (answer && answerMayAttach(m, answer)) out.set(m.id, source ? { ...answer, sid: source.sid, ...(source.host ? { host: source.host } : {}) } : answer);
  }
  return out;
}

/**
 * The node's words that answered the row at `i`: the last thing it said in the turn that first
 * spoke after it. A turn ends on its words: a message that arrives after a tool call came in
 * while the turn was still working (Walnut delivers it into the running turn), so the turn goes on.
 * (A turn cut off after a tool call reads on into the next one: rare, and the next is its sequel.)
 *
 * An engine's error line (engine-error-row.ts) is never an answer nor the start of one, and the
 * turn that holds it ENDS there (2026-12-01: an error line was filed as his answer; read past, a
 * later turn's unrelated words were). Its words before the error answer him when the turn ended on
 * them; a turn the error cut after a tool call, or before it said anything, answered nothing, and
 * only a turn Walnut resent his message to (resentAfter) answers it, as a turn of its own.
 */
function answerAfter(rows: readonly AnswerRow[], i: number, wholeUntil: string | null, m: AnswerFor): ThreadAnswer | null {
  const run = replyRun(rows, i);
  if (run.end === 'error') return resentAfter(rows, run.at, wholeUntil, m);
  if (run.end === 'none') return null;
  // Not closed by a turn's end: whole only when every row of it is older than the chat's finish,
  // and it ends on words (a turn ends on its words; a tool call last means more is coming).
  if (run.end === 'open') {
    let end = rows.length - 1;
    while (end > run.first && rows[end].role !== 'assistant') end--;
    if (!wholeUntil || rows[rows.length - 1].timestamp > wholeUntil || rows[end].kind === 'tool') return null;
  }
  return answerOfRow(rows, run.last, m.thread);
}

/**
 * The reply run after `m`'s row `i`, the one walk both the answer (answerAfter) and the count
 * (turnAt) read: `error` at an engine's error line before the node's words or after a tool call;
 * `none` when no words came yet; else its first and last words row, `closed` by a later turn's
 * start or an error line right after its words, `open` while the rows end inside it. Pure.
 */
type ReplyRun = { end: 'error'; at: number } | { end: 'none' } | { end: 'closed' | 'open'; first: number; last: number };
function replyRun(rows: readonly AnswerRow[], i: number): ReplyRun {
  let j = i + 1;
  for (; j < rows.length && !isReplyRow(rows[j]); j++) {
    if (!infoLine(rows[j]) && isEngineRow(rows[j])) return { end: 'error', at: j };
  }
  if (j >= rows.length) return { end: 'none' };
  let last = j;
  for (let k = j + 1; k < rows.length; k++) {
    const row = rows[k];
    if (infoLine(row)) continue;
    if (isEngineRow(row)) return isReplyRow(rows[k - 1]) ? { end: 'closed', first: j, last } : { end: 'error', at: k };
    if (row.role !== 'assistant') {
      if (startsTurn(rows, k)) return { end: 'closed', first: j, last };
      continue;
    }
    if (isReplyRow(row)) last = k;
  }
  return { end: 'open', first: j, last };
}

/** The message an answer is looked for: his words as filed. */
type AnswerFor = Pick<ThreadMessage, 'text' | 'images' | 'via'> & { thread?: string };

/**
 * Each message a resend note hands the session again, after the error turn that left it with no
 * answer: safeguard-stop.ts and context-full-recovery.ts resendNoteText write one item per message,
 * under a "--- Message 1 of 2, from the user, at ... ---" line, its words as they reached the session.
 */
const RESENT_ITEM_RE = /^--- Message \d+ of \d+, from [^\n]*? ---\n/m;

/** The line Walnut puts under an item it cut to the note's budget. */
const RESENT_CUT_RE = /\n\[\d+ more characters of this message are left out here[^\n]*\]\s*$/;

/**
 * Walnut's note that hands the session `m` again: an input row one of whose items is his words. An
 * item is the queue's row as it reached the session, his words with what Walnut put around them
 * (hint blocks, context blocks, notes): read as a row of its own through the one reading of his words
 * (hisWordsInRow, by rowMatches), and all of his words must match, so two messages of his that open
 * alike are never one. The note itself is Walnut's, so the item names no sender. Pure.
 */
export function resendsMessage(row: AnswerRow, m: AnswerFor): boolean {
  if (row.role !== 'user') return false;
  const items = row.text.split(RESENT_ITEM_RE).slice(1);
  return items.some((item) => rowMatches({ role: 'user', text: item.replace(RESENT_CUT_RE, '').trim(), timestamp: row.timestamp }, m, { whole: true }));
}

/** The row of Walnut's note that resent `m` after the error at `from`; -1 while none was. Pure. */
function resendOf(rows: readonly AnswerRow[], from: number, m: AnswerFor): number {
  for (let r = from + 1; r < rows.length; r++) if (resendsMessage(rows[r], m)) return r;
  return -1;
}

/** The answer of the turn Walnut resent `m` to, after the error at `from`; null while none was resent. */
function resentAfter(rows: readonly AnswerRow[], from: number, wholeUntil: string | null, m: AnswerFor): ThreadAnswer | null {
  const r = resendOf(rows, from, m);
  return r < 0 ? null : answerAfter(rows, r, wholeUntil, m);
}
