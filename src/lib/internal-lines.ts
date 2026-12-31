/**
 * Lines of Walnut's own formats that a session's reply must never show the user.
 *
 * Walnut talks to a session in formats meant for Walnut alone, and models copy them into their replies: the
 * status report a side question asks right after each turn (FOR_USER_STATE, FOR_USER_NOW, FOR_USER_ASK, ...:
 * session-hooks/builtins.ts FOR_USER_PROMPT, sessions/status-question.ts), the version tag that stood in front of
 * every line of a versioned rule block until 2026-11-19 ("[v16908844] ", sessions/instruction-diff.ts), and tags
 * named walnut-... on a line of their own. So the text as every screen shows it (turn-end-marker.ts stripTurnMarker)
 * leaves them out, and no text Walnut gives a session tells it to write them in a reply (STATUS_REPORT_CHANNEL;
 * tests/lib/internal-lines.test.ts).
 *
 * Only what is in one of those formats goes. Every other line is the agent's words to the user and shows as written,
 * a line naming a thread and its state too: whether such a line asks something, or is the answer, cannot be told from
 * its words (tests/lib/internal-lines-idempotent.test.ts).
 *
 * Pure and shared with the web client. Outside code blocks only: a fenced or indented block shows
 * as written, and a mention of a field name inside a sentence is not a line of the report.
 */
import { ABOUT_TAG_NAME, aboutStart } from '../core/org/message-about.js';
import { ANSWER_TAG, cutAnswerTags, cutClosingSoFar, opensAnswer } from './answer-tag.js';
import { stripCardTags } from './card-tag.js';
import { hiddenLinesOf } from './reply-parts.js';

/**
 * Where a thread's state goes, named by every text that asks for one or says Walnut writes threads from
 * it (tests/core/sessions/status-threads-kept.test.ts): the status side question, which a Claude Code
 * session never sees in its own chat (2026-11-24). No text puts those lines at "the turn's end"
 * (tests/lib/internal-lines.test.ts).
 */
export const STATUS_QUESTION = 'Walnut\'s status question';

/** Where a session's status, and an ask of the user, go: never lines of a reply. */
export const STATUS_REPORT_CHANNEL = 'your status report (Walnut asks for it in a question of its own right after your turn; '
  + 'never write its lines in a reply) or task_report_set';

/**
 * A line of the status report: a FOR_USER_ field name (any: a new field is covered too, such as
 * "FOR_USER_THREAD t1:"), optionally bold, then a colon (a full-width one too). A bare field name
 * alone on a line too. Never a list item: "- FOR_USER_STATE: ..." is someone explaining the fields.
 *
 * Every pattern here runs in Unicode mode (`u`) and writes digits, word ends and "any character" out
 * ([0-9], (?![A-Za-z0-9_]), [^\n\r\u2028\u2029]): so it counts and folds as the phone's ICU does
 * (ios-native/Walnut/Timeline/InternalLines.swift, review 2026-11-25).
 */
const STATUS_FIELD_LINE = /^\s{0,3}(?:\*\*)?FOR_USER_[A-Z][A-Z0-9_]*(?:\*\*)?(?:(?:\s+[^\s:\uFF1A]{1,40})?\s*(?:\*\*)?[:\uFF1A]|\s*$)/u;
/** The version tag a versioned block put before each of its lines until 2026-11-19 (one or several, then a space or the line's end). */
const VERSION_TAG = /^(\s{0,3})(?:\[v[0-9a-f]{8}\]\s*)*\[v[0-9a-f]{8}\](?:\s+|$)/u;
/** A line that carries a field's value on: indented, or an item of a list. */
const CONTINUATION = /^(?:\s+\S|\s{0,3}(?:[-*+]|[0-9]+[.)])\s)/u;
/** While a reply streams in, a last line that is so far only the start of a field name. */
const FIELD_START = /^\s{0,3}(?:\*\*)?F(?:O(?:R(?:_(?:U(?:S(?:E(?:R(?:_[A-Z0-9_]*)?)?)?)?)?)?)?)?$/u;
const BRIEF_FIELD = /FOR_USER_BRIEF(?![A-Za-z0-9_])/u;

/** A line of Walnut's own tags (the turn-end marker, the tasks line): others read them, so kept. */
const WALNUT_TAG_LINE = /^\s{0,3}<\/?walnut-/u;
const TAG_NAME = /<(walnut-[a-z0-9-]+)/u;
const RULE_LINE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/u;
/** A line that is only an opening or closing tag of Walnut's, never a self-closing one. */
const WALNUT_WRAPPER_LINE = /^\s{0,3}<\/?walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*>\s*$/u;
const SELF_CLOSING = /\/>\s*$/u;
/**
 * Walnut's paired tags a client reads back from the reply's text as it is served: never a wrapper to
 * take out (2026-12-16: without `<walnut-ask-answer>` in the served text an Ask here card waited for its
 * answer forever). web/src/utils/ask-answer.ts reads walnut-ask-answer; the board reads walnut-choice
 * (src/lib/board-summary-text.ts) and walnut-task (board-items.frame.js).
 * A new tag a client reads joins here (tests/core/client-read-tags-guard.test.ts).
 */
export const CLIENT_READ_TAGS = ['walnut-ask-answer', 'walnut-choice', 'walnut-task'] as const;
const CLIENT_READ_LINE = new RegExp(`^\\s{0,3}<\\/?(?:${CLIENT_READ_TAGS.join('|')})(?![A-Za-z0-9_-])`, 'u');
/**
 * An opening or closing tag line of Walnut's around some words (`<walnut-turn-status>`), which goes wherever it
 * stands; the words it holds stay. Kept, it starts a raw-HTML block in the markdown step, which runs to the next blank
 * line: the sanitizer drops the unknown element and keeps its text, so the lines read as one paragraph (2026-12-14).
 */
const isWrapper = (line: string) => WALNUT_WRAPPER_LINE.test(line) && !SELF_CLOSING.test(line) && !CLIENT_READ_LINE.test(line);

/** While a reply streams in, a last line that is so far a tag of Walnut's still coming in (no ">" yet). */
const TAG_SO_FAR = /^\s{0,3}<\/?(?:w(?:a(?:l(?:n(?:u(?:t(?:-[^>\n]*)?)?)?)?)?)?)?$/u;
/** A line that is so far only the start of a tag of Walnut's (`<`, `<wal`): held out of a reply that streams in. Pure. */
export const isWalnutTagStart = (line: string): boolean => TAG_SO_FAR.test(line);
/**
 * The tags whose starts another layer holds while a reply streams in: turn-end-marker.ts TAGS (it
 * imports this file, so they are written out here; tests/lib/internal-lines.test.ts keeps them
 * equal) and message-about.ts. A start of one of them is left to that hold.
 */
export const HELD_ELSEWHERE = ['<walnut-turn status="agent-ack"/>', '<walnut-turn status="no-action"/>'];
const ABOUT_START = `<${ABOUT_TAG_NAME}`;
/** A tasks line on a line of its own (message-about.ts ABOUT_LINE): every screen takes it off. */
const ABOUT_ONLY_LINE = new RegExp(`^\\s{0,3}<${ABOUT_TAG_NAME}\\s+tasks="[^"]*"\\s*/>\\s*$`, 'u');
/**
 * The lines of every tasks tag outside code, the one-line tag and one written over several lines alike
 * (`<walnut-about`, `tasks="..."`, `/>`: message-about.ts aboutStart), which every screen takes off: the rules
 * that look past a tasks line look past all of its lines (2026-12-16 review: a report field with a value carried
 * on under a tag of three lines stayed on the first read and went on the second). Pure.
 */
function aboutTagLines(lines: readonly string[], code: readonly boolean[]): boolean[] {
  const out = lines.map(() => false);
  const plain = lines.map((l) => l.replace(/\r$/u, ''));
  for (let i = 0; i < plain.length; i++) {
    if (code[i] || !/\/>\s*$/u.test(plain[i]!)) continue;
    if (ABOUT_ONLY_LINE.test(plain[i]!)) { out[i] = true; continue; }
    const s = aboutStart(plain, i);
    if (s < i && !code.slice(s, i).some(Boolean)) for (let k = s; k <= i; k++) out[k] = true;
  }
  return out;
}
/** While a reply streams in, a last line that is a tag of Walnut's still coming in that no other layer holds. */
const tagComing = (line: string) => {
  const t = line.trim();
  return TAG_SO_FAR.test(line) && !HELD_ELSEWHERE.some((h) => h.startsWith(t))
    && !(t.length >= 2 && (ABOUT_START.startsWith(t) || t.startsWith(ABOUT_START)));
};

export const FENCE = /^\s{0,3}(`{3,}|~{3,})([^\n\r\u2028\u2029]*)$/u;
/** Four spaces (or a tab) in: an indented code block, whose lines are code. */
export const INDENTED_CODE = /^(?: {4}|\t)/u;
/**
 * Which lines are code, by index: a fence line, a line inside a fence (it closes on a fence of its
 * mark, at least as long, with no info string: a nested ``` inside ```` stays code), or an indented
 * line. Pure.
 */
export function codeLinesOf(lines: readonly string[]): boolean[] {
  let open: string | null = null;
  return lines.map((raw) => {
    const line = raw.replace(/\r$/u, '');
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      if (open === null) open = mark;
      else if (mark[0] === open[0] && mark.length >= open.length && !fence[2].trim()) open = null;
      return true;
    }
    return open !== null || INDENTED_CODE.test(line);
  });
}

/** Whether a reply's lines (as written, or the hidden ones of its row) hold the mark of an answer (answer-tag.ts), outside code. Pure. */
export function hasAnswerMark(text: string | undefined): boolean {
  if (!text?.includes(ANSWER_TAG)) return false;
  const lines = text.split('\n');
  const code = codeLinesOf(lines);
  return lines.some((l, i) => !code[i] && opensAnswer(l));
}

/** The text without the mark of an answer, in every form agents write it; the words it stands with stay. */
function cutAnswerMarks(text: string, streaming: boolean): string {
  if (!hasAnswerMark(text)) return text;
  const lines = text.split('\n');
  const code = codeLinesOf(lines);
  return lines.flatMap((l, i) => {
    if (code[i]) return [l];
    const cut = cutAnswerTags(streaming && i === lines.length - 1 ? cutClosingSoFar(l) : l);
    return cut !== l && !cut.trim() ? [] : [cut];
  }).join('\n').replace(TRAILING_SPACE, '');
}

const TRAILING_SPACE = /\s+$/u;
/**
 * The last line of a text that is not blank. The strip asks for it on every delta of a reply that streams in, so it
 * walks back from the end and never copies or scans the whole text.
 */
function lastLineOf(text: string): string {
  let end = text.length;
  while (end > 0 && /\s/u.test(text[end - 1]!)) end--;
  return text.slice(text.lastIndexOf('\n', end - 1) + 1, end);
}

/**
 * The text without Walnut's internal lines: the status report at its END (from a field line to the
 * end of the text, holding only field lines, the lines that carry a field's value on, blank lines
 * and Walnut's own tag lines, which stay) is dropped, a version tag at the start of a line is
 * cut off, an opening or closing tag line of Walnut's goes (isWrapper), and so does the mark of an answer in each of
 * its forms (answer-tag.ts). The report only at the end: a field
 * line with the session's words after it is the session explaining the format, and stays. The Brief's block runs to
 * the end whatever its lines are. A text that opens with the report is left as it is: that is a session answering
 * Walnut's own question, which no chat shows as a reply. `streaming`: a last line that is only the start of a field
 * name or of a tag is held back, so it never flashes up while it is being written.
 */
export function stripInternalLines(text: string, streaming = false): string {
  // A thread's card line (card-tag.ts) never shows: taken off first, and again after, when a report
  // stood between it and the reply's end.
  return stripCardTags(stripReportLines(stripCardTags(text, streaming), streaming), streaming);
}

/** Everything the comment above describes but the card lines. */
function stripReportLines(written: string, streaming: boolean): string {
  const text = cutAnswerMarks(written, streaming);
  const mayHold = () => { const tail = lastLineOf(text); return FIELD_START.test(tail) || TAG_SO_FAR.test(tail); };
  if (!text.includes('FOR_USER_') && !text.includes('[v') && !text.includes('walnut-') && !(streaming && mayHold())) return text;
  const lines = text.split('\n');
  // Which lines are code (a fence or an indented block), and the version tags cut off the rest.
  const code = codeLinesOf(lines);
  const out = lines.map((raw, i) => (code[i] ? raw : raw.replace(VERSION_TAG, '$1')));
  const bare = out.map((l) => l.replace(/\r$/u, ''));
  const isField = (i: number) => !code[i] && STATUS_FIELD_LINE.test(bare[i]!);
  const first = bare.findIndex((l) => l.trim());
  // Nothing but blank lines once the version tags are cut (a reply that was only a tag): no report to look for.
  if (first < 0) return '';
  // A text that opens with the report: the answer to Walnut's own question, left whole.
  if (isField(first)) return out.join('\n');
  const last = out.length - 1;
  const aboutAt = aboutTagLines(out, code);
  const wrapperAt = bare.map((l, i) => !code[i] && isWrapper(l));
  // The report is read as the lines will stand: past blank lines, a tasks line, which every screen takes off
  // (message-about.ts readAboutTag), and a wrapper, so a second read, without them, reads it the same.
  const gone = (i: number) => !bare[i]!.trim() || aboutAt[i] || wrapperAt[i];
  // A list item or an indented line carries a field's value on when nothing but such lines stand between them.
  const carriesField = (i: number) => {
    for (let j = i - 1; j >= first; j--) {
      if (gone(j)) continue;
      if (isField(j)) return true;
      if ((code[j] && !INDENTED_CODE.test(bare[j]!)) || !CONTINUATION.test(bare[j]!)) return false;
    }
    return false;
  };
  // The report's start: the earliest line from which, to the end, nothing but the report follows. From the Brief's
  // field on, everything is the Brief, whatever came after it.
  const briefAt = bare.findIndex((l, i) => i > first && isField(i) && BRIEF_FIELD.test(l));
  let start = briefAt;
  for (let i = briefAt < 0 ? last : briefAt - 1; i >= first; i--) {
    const line = bare[i]!;
    if (gone(i) || WALNUT_TAG_LINE.test(line)) continue;
    if (isField(i)) { start = i; continue; }
    // A rule between two parts of the report is the report's too.
    if (start >= 0 && !code[i] && RULE_LINE.test(line)) continue;
    // While it streams in, the next field's name as far as it has come ("F", "FOR"): part of the report.
    // So is a tag line of Walnut's as far as it has come ("<walnut-ab", "</"): it stays out until whole.
    if (streaming && i === last && !code[i] && (FIELD_START.test(line) || TAG_SO_FAR.test(line))) continue;
    // A value carried on, indented four spaces deep too (that is not code inside the report).
    if ((!code[i] || INDENTED_CODE.test(line)) && CONTINUATION.test(line) && carriesField(i)) continue;
    // The session's own words: the report, if any, started after them.
    break;
  }
  // While it streams in, the last line when it is a tag still coming in.
  let end = last;
  while (end > first && !bare[end]!.trim()) end--;
  const held = streaming && !code[end] && tagComing(bare[end]!) ? end : -1;
  // Walnut's own self-closing tags after the report stay (the turn marker). A bare `<walnut-` (no name yet, TAG_NAME)
  // is no tag anyone reads. A tag line in code stays only as code: with the report gone, its fence may be gone too.
  const keepTag = (i: number) => aboutAt[i] || (!code[i] && WALNUT_TAG_LINE.test(bare[i]!) && TAG_NAME.test(bare[i]!));
  const kept = out.filter((_l, i) => !wrapperAt[i] && i !== held && (start < 0 || i < start || keepTag(i)));
  const tail = kept[kept.length - 1] ?? '';
  if (streaming && kept.length > 1 && FIELD_START.test(tail.replace(/\r$/u, '')) && tail.trim().length >= 4) kept.pop();
  const joined = kept.join('\n');
  return joined === text ? text : joined.replace(TRAILING_SPACE, '');
}

/**
 * A stored reply as a person reads it (stripInternalLines), with what was taken out of it beside
 * the text (`hidden`, absent when nothing was): every parse that hides Walnut's lines from a chat row
 * calls this, so a developer's chat can show them folded (tests/lib/hidden-lines.test.ts).
 */
export function splitInternalLines(text: string): { text: string; hidden?: string } {
  const shown = stripInternalLines(text);
  if (shown === text) return { text };
  const hidden = hiddenLinesOf(text, shown);
  return hidden ? { text: shown, hidden } : { text: shown };
}
