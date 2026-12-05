/**
 * The node's answer to one of his thread messages, read from transcript rows (pure; the reads, the
 * store and the turn-end wiring are thread-answers.ts). Which row is his message, which rows are the
 * node's words, where a turn ends (at its words, or at an engine's error line), and which turn
 * Walnut resent his message to after an error.
 */
import { hasWordsBeyondControl } from '../../lib/walnut-control-text.js';
import { lastWordRow, spanEndsInAnswer } from '../../lib/turn-end-marker.js';
import { readCardTags } from '../../lib/card-tag.js';
import { cardStreamNow } from './card-stream-switch.js';
import { splitComposedFraming } from '../../lib/composed-framing.js';
import { walnutAddedOf } from '../../lib/walnut-added.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
import { personTextOf } from '../sessions/transcript-sent-by.js';
import { projectUserText } from '../sessions/user-text-projection.js';
import { readAboutTag, stripAboutTag } from './message-about.js';
import { userWordsOf } from './thread-capture.js';
import { answerMayAttach } from './thread-answer-off.js';
import { verifiedSource, type ThreadAnswer, type ThreadMessage, type ThreadTextSource } from './threads-model.js';

/** A transcript row as the projection gives it (session-projection.ts). */
export interface AnswerRow {
  role: string;
  text: string;
  timestamp: string;
  kind?: string;
  sentBy?: string;
  textWithoutContext?: string;
  /** A `person` row's own words, its envelopes left out (session-projection.ts sentByOf). */
  personText?: string;
  about?: string[];
  /** Claude Code's own error reply (session-projection.ts): never the node's words. */
  cliError?: boolean;
  /** The lines Walnut took out of an assistant row (a rich read: thread-answers.ts rowsSince). */
  hidden?: string;
  /** A system row's kind, where a reader gives one (the projection draws none: session-projection.ts drawsOwnRow). */
  systemVariant?: 'compact' | 'error' | 'info';
}

/** How far before its filing time a message's chat row may sit (clock and queue slack). */
export const ROW_BEFORE_MS = 2 * 60_000;
/** A queued message reaches the chat late, never this late. */
export const ROW_AFTER_MS = 12 * 3600_000;
const COMPARE_CHARS = 160;

/** Words as two sides compare them: spaces folded, the opening COMPARE_CHARS (`whole`: all of them). */
export function norm(s: string, whole = false): string {
  const folded = s.replace(/\s+/g, ' ').trim();
  return whole ? folded : folded.slice(0, COMPARE_CHARS);
}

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
  if (!cardStreamNow()) return false;
  for (let k = at; k >= 0; k--) {
    const row = rows[k];
    if (infoLine(row)) continue;
    if (isEngineRow(row) && k < at) return false;
    // The lines Walnut took out of each row, read by the one reader: an opening line among them (lib/card-pairs.ts).
    if (row.role === 'assistant' && readCardTags(row.hidden).opens?.length) return true;
    if (startsTurn(rows, k)) return false;
  }
  return false;
}

/**
 * The node's words in reply row `at` as an answer kept on his message (its tasks line read off as
 * `about`); none when its turn opened its threads' words (turnOpensCards): the lines' own parts are
 * their answers. The one way a reply row becomes an answer (tests/core/org/whole-reply-readers-guard.test.ts). Pure.
 */
export function answerOfRow(rows: readonly AnswerRow[], at: number): ThreadAnswer | null {
  const row = rows[at];
  if (turnOpensCards(rows, at)) return null;
  const about = row.about?.length ? row.about : readAboutTag(row.text).ids;
  return { text: row.text, at: row.timestamp, ...(about.length ? { about: [...about] } : {}) };
}

/**
 * His own words in a chat row: THE reading every match of a filed message of his against a chat row
 * takes (rowMatches; guard: tests/core/org/thread-row-words.test.ts). Never the raw row: Walnut puts
 * things around a person's words, and a row with any of them never matched (2026-12-04: a notice
 * the queue batched AFTER his question, in the same line, made the answered check drop the
 * question, and a plain-words answer never marked it answered).
 *
 * The person fact wins. A row the record says no person put in (`sentBy` agent or cli: another
 * session's mail, Walnut's own line, the CLI's) is never his chat message, whatever words it holds;
 * a person's row is read by the record's own reading of his words (`personText`, its envelopes left
 * out) where the row has one. A row with no sender named (an older server, a row built from text) is
 * read the same way here: every addition comes off, so words inside an envelope are never his.
 * What comes off, peeled until nothing more does (they come in any order): the message hints and
 * the reference-card block (projectUserText, as the transcript does), Walnut's notes in front and
 * after and every envelope (personTextOf), the context blocks and the composer's framing
 * (walnutAddedOf), then the attachment headers (userWordsOf). A letter answer (`inChat` false) is
 * read from its letter fence, whoever delivered it. Pure.
 */
export function hisWordsInRow(row: Pick<AnswerRow, 'text' | 'textWithoutContext' | 'sentBy' | 'personText'>, inChat: boolean): ReturnType<typeof userWordsOf> {
  if (inChat && row.sentBy !== undefined && row.sentBy !== 'person') return null;
  const text = row.sentBy === 'person' && row.personText !== undefined ? row.personText : row.textWithoutContext ?? row.text;
  return userWordsOf(peeled(text), { inChat });
}

/** `text` with everything that reads as Walnut's peeled off, until nothing more comes off. Pure. */
function peeled(text: string): string {
  for (let i = 0; i < 6; i++) {
    const hinted = projectUserText(text).text;
    const own = personTextOf(hinted) ?? hinted;
    const next = (walnutAddedOf(own).textWithoutContext ?? own).trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * His filed message read as his row is (hisWordsInRow): what reads as Walnut's comes off both sides
 * alike, so words of his that hold a paste of it (an envelope, a hint, a card block) still match
 * their own row. A letter's note is compared as the letter fence gives it. Pure.
 */
function filedWords(m: Pick<ThreadMessage, 'text' | 'via'>): string {
  const text = peeled(withoutFraming(m.text));
  return m.via === 'letter' ? text : userWordsOf(text, { inChat: true })?.text ?? '';
}

function withoutFraming(text: string): string {
  return splitComposedFraming(text)?.words || text;
}

/** Spaces folded, for a containment test. */
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Is this chat row the message he filed (his words, as both sides keep them)? Their openings are
 * compared; `whole`: all of their words, or the row's as a cut-short start of his (a resend item
 * cut by Walnut's budget or by the read's clip, at least COMPARE_CHARS long). Pure.
 */
export function rowMatches(row: AnswerRow, m: Pick<ThreadMessage, 'text' | 'images' | 'via'>, opts: { whole?: boolean } = {}): boolean {
  if (row.role !== 'user') return false;
  const words = hisWordsInRow(row, m.via !== 'letter');
  if (!words) return false;
  // The composer's framing (a Tree Mode page's line) is on the filed message and off the row's
  // `textWithoutContext`: both sides are compared without it.
  const a = norm(withoutFraming(words.text), opts.whole);
  const filed = filedWords(m);
  const b = norm(withoutFraming(filed), opts.whole);
  // Exactly his words: "this" is not the start of "this has subagent ...".
  if (!a && !b) return !!m.images?.length && words.images[0] === m.images[0];
  if (a !== b) return !!opts.whole && a.length >= COMPARE_CHARS && b.startsWith(a);
  // His message held a paste of Walnut's text: his row holds that paste too, so a message that
  // differs from another only in what it pasted never takes the other's row.
  const own = withoutFraming(m.text);
  return squash(own) === squash(filed) || squash(row.text).includes(squash(projectUserText(own).text));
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
  },
): Map<string, ThreadAnswer> {
  const source = verifiedSource(opts.source);
  const out = new Map<string, ThreadAnswer>();
  const used = new Set<number>();
  const sorted = [...messages].sort((a, b) => a.at.localeCompare(b.at));
  for (const m of sorted) {
    const at = Date.parse(m.at);
    let i = -1;
    for (let k = 0; k < rows.length; k++) {
      const ts = Date.parse(rows[k].timestamp);
      if (ts < at - ROW_BEFORE_MS || used.has(k)) continue;
      if (ts > at + ROW_AFTER_MS) break;
      if (rowMatches(rows[k], m)) { i = k; break; }
    }
    if (i < 0) continue;
    // One row is one message: "yes" twice is two rows, each answered on its own.
    used.add(i);
    // A letter answer is answered in the letter's own thread (letterAnswerOf), never by the chat:
    // the node's next chat words may be about anything else (2026-11-03: both of his letter notes
    // in one thread wore a reply about a task menu).
    if (m.answer || m.via === 'letter') continue;
    const answer = answerAfter(rows, i, opts.wholeUntil, m);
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
  let j = i + 1;
  for (; j < rows.length && !isReplyRow(rows[j]); j++) {
    if (!infoLine(rows[j]) && isEngineRow(rows[j])) return resentAfter(rows, j, wholeUntil, m);
  }
  if (j >= rows.length) return null;
  let last = j;
  let k = j + 1;
  let closed = false;
  for (; k < rows.length; k++) {
    const row = rows[k];
    if (infoLine(row)) continue;
    if (isEngineRow(row)) {
      if (isReplyRow(rows[k - 1])) { closed = true; break; }
      return resentAfter(rows, k, wholeUntil, m);
    }
    if (row.role !== 'assistant') {
      if (startsTurn(rows, k)) { closed = true; break; }
      continue;
    }
    if (isReplyRow(row)) last = k;
  }
  // Not closed by a turn's end: whole only when every row of it is older than the chat's finish,
  // and it ends on words (a turn ends on its words; a tool call last means more is coming).
  if (!closed) {
    let end = k - 1;
    while (end > j && rows[end].role !== 'assistant') end--;
    if (!wholeUntil || rows[k - 1].timestamp > wholeUntil || rows[end].kind === 'tool') return null;
  }
  return answerOfRow(rows, last);
}

/** The message an answer is looked for: his words as filed. */
type AnswerFor = Pick<ThreadMessage, 'text' | 'images' | 'via'>;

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

/** The answer of the turn Walnut resent `m` to, after the error at `from`; null while none was resent. */
function resentAfter(rows: readonly AnswerRow[], from: number, wholeUntil: string | null, m: AnswerFor): ThreadAnswer | null {
  for (let r = from + 1; r < rows.length; r++) if (resendsMessage(rows[r], m)) return answerAfter(rows, r, wholeUntil, m);
  return null;
}
