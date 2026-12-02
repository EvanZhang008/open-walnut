/**
 * The node's answer to one of his thread messages, read from transcript rows (pure; the reads, the
 * store and the turn-end wiring are thread-answers.ts). Which row is his message, which rows are the
 * node's words, where a turn ends (at its words, or at an engine's error line), and which turn
 * Walnut resent his message to after an error.
 */
import { hasWordsBeyondControl } from '../../lib/walnut-control-text.js';
import { splitComposedFraming } from '../../lib/composed-framing.js';
import { walnutAddedOf } from '../../lib/walnut-added.js';
import { parseHinted } from '../hints/hint-format.js';
import { isEngineRow } from '../sessions/engine-error-row.js';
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
  about?: string[];
  /** Claude Code's own error reply (session-projection.ts): never the node's words. */
  cliError?: boolean;
}

/** How far before its filing time a message's chat row may sit (clock and queue slack). */
export const ROW_BEFORE_MS = 2 * 60_000;
/** A queued message reaches the chat late, never this late. */
export const ROW_AFTER_MS = 12 * 3600_000;
const COMPARE_CHARS = 160;
/** A Walnut notice batched in front of his words in one chat row (its body escapes every tag). */
const LEADING_ENVELOPE_RE = /^<walnut-message\b[^>]*>[\s\S]*?<\/walnut-message>\s*/;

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

/** The node's words in `row` as an answer kept on his message (its tasks line read off as `about`). Pure. */
export function answerOfRow(row: AnswerRow): ThreadAnswer {
  const about = row.about?.length ? row.about : readAboutTag(row.text).ids;
  return { text: row.text, at: row.timestamp, ...(about.length ? { about: [...about] } : {}) };
}

/** His words in a chat row: Walnut's notices batched in front of them taken off. */
function rowWords(row: AnswerRow, inChat: boolean): ReturnType<typeof userWordsOf> {
  let text = row.textWithoutContext ?? row.text;
  for (let i = 0; i < 8 && LEADING_ENVELOPE_RE.test(text); i++) {
    const rest = text.replace(LEADING_ENVELOPE_RE, '');
    if (!rest.trim()) break;
    text = rest;
  }
  return userWordsOf(text, { inChat });
}

function withoutFraming(text: string): string {
  return splitComposedFraming(text)?.words || text;
}

/**
 * Is this chat row the message he filed (his words, as both sides keep them)? Their openings are
 * compared; `whole`: all of their words, or the row's as a cut-short start of his (a resend item
 * cut by Walnut's budget or by the read's clip, at least COMPARE_CHARS long). Pure.
 */
export function rowMatches(row: AnswerRow, m: Pick<ThreadMessage, 'text' | 'images' | 'via'>, opts: { whole?: boolean } = {}): boolean {
  if (row.role !== 'user') return false;
  const words = rowWords(row, m.via !== 'letter');
  if (!words) return false;
  // The composer's framing (a Tree Mode page's line) is on the filed message and off the row's
  // `textWithoutContext`: both sides are compared without it.
  const a = norm(withoutFraming(words.text), opts.whole);
  const b = norm(withoutFraming(m.text), opts.whole);
  // Exactly his words: "this" is not the start of "this has subagent ...".
  if (!a && !b) return !!m.images?.length && words.images[0] === m.images[0];
  return a === b || (!!opts.whole && a.length >= COMPARE_CHARS && b.startsWith(a));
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
    if (isEngineRow(rows[j])) return resentAfter(rows, j, wholeUntil, m);
  }
  if (j >= rows.length) return null;
  let last = j;
  let k = j + 1;
  let closed = false;
  for (; k < rows.length; k++) {
    const row = rows[k];
    if (isEngineRow(row)) {
      if (isReplyRow(rows[k - 1])) { closed = true; break; }
      return resentAfter(rows, k, wholeUntil, m);
    }
    if (row.role !== 'assistant') {
      const before = rows[k - 1];
      if (before.role === 'assistant' && before.kind !== 'tool') { closed = true; break; }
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
  return answerOfRow(rows[last]);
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
 * item is the queue's row as it reached the session, his words with the hint blocks they rode
 * (`<system-reminder>Walnut ...`) and any context block in front (`[Conversation context]`): both
 * come off the way every reader of a delivered message takes them off (parseHinted, walnutAddedOf),
 * and all of his words must match, so two messages of his that open alike are never one. Pure.
 */
export function resendsMessage(row: AnswerRow, m: AnswerFor): boolean {
  if (row.role !== 'user') return false;
  const items = (row.textWithoutContext ?? row.text).split(RESENT_ITEM_RE).slice(1);
  return items.some((item) => {
    const words = parseHinted(item.replace(RESENT_CUT_RE, '').trim()).text;
    const own = (walnutAddedOf(words).textWithoutContext ?? words).trim();
    return rowMatches({ role: 'user', text: own, timestamp: row.timestamp }, m, { whole: true });
  });
}

/** The answer of the turn Walnut resent `m` to, after the error at `from`; null while none was resent. */
function resentAfter(rows: readonly AnswerRow[], from: number, wholeUntil: string | null, m: AnswerFor): ThreadAnswer | null {
  for (let r = from + 1; r < rows.length; r++) if (resendsMessage(rows[r], m)) return answerAfter(rows, r, wholeUntil, m);
  return null;
}
