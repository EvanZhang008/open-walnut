/**
 * Lines of Walnut's own formats that a session's reply must never show the user.
 *
 * Walnut talks to a session in formats meant for Walnut alone: the status report a side question
 * asks right after each turn (FOR_USER_STATE, FOR_USER_NOW, FOR_USER_ASK, ...: session-hooks/
 * builtins.ts FOR_USER_PROMPT, sessions/status-question.ts), and until 2026-11-19 a version tag in
 * front of every line of a versioned rule block ("[v16908844] ", sessions/instruction-diff.ts).
 * Models copy both into their own replies:
 *   - 2026-10-29: after a compaction a lead's answer ended with a bare FOR_USER_BRIEF block.
 *   - 2026-11-19: replies began with "[v16908844]" after a compaction summary turned the tag into
 *     a rule for every line.
 *   - 2026-11-20: replies of several tasks ended with "FOR_USER_STATE: working" / FOR_USER_NOW /
 *     FOR_USER_NEXT lines, after op answers and a built-in skill told them to write FOR_USER_ASK
 *     "at the end of your turn" (the user: "why it show?").
 *   - 2026-11-24: replies of many sessions ended with one line per open thread ("th-0a1b2c3d4e5f:
 *     answered · ...", in about ten shapes, some inside a tag they made up, `<walnut-status>`), after
 *     the Threads rule said each turn ends with a line for each thread (the user: "why u keep show
 *     all the therd at bottom"; "Why itkeep show the thread info in the normal conversaiton"). A
 *     Claude Code session never sees the status side question in its own conversation, so it
 *     wrote the lines itself.
 * The status side question is how Walnut takes the report; in a reply those lines only print it
 * twice. So the text as the screen shows it (turn-end-marker.ts stripTurnMarker, used by the web
 * chat, the thread cards and the session find) leaves them out, and no text Walnut gives a session
 * tells it to write them in a reply (STATUS_REPORT_CHANNEL, THREAD_LINE_CHANNEL;
 * tests/lib/internal-lines.test.ts).
 *
 * Pure and shared with the web client. Outside code blocks only: a fenced or indented block shows
 * as written, and a mention of a field name inside a sentence is not a line of the report.
 */
import { ABOUT_TAG_NAME } from '../core/org/message-about.js';
import { stripCardTags } from './card-tag.js';
import { ENDS_WITH_COLON, EVIDENCE, EVIDENCE_TAIL, ID_FIRST, ID_SO_FAR_END, LEAD_IN, RULE_LINE, TABLE_OR_QUOTE, THREAD_AFTER_ID,
  THREAD_HEADING, THREAD_ID, THREAD_ID_SO_FAR, THREAD_STATE, THREAD_TAG_LINE, TITLE_FIRST, TITLE_ID_CLOSE, TITLE_ITEM_SO_FAR, WALNUT_TAG_LINE,
  WALNUT_WRAPPER_LINE, SELF_CLOSING, CLOSING_TAG, MADE_UP_WRAPPER_LINE, isWrapperOpen, TAG_START_SO_FAR } from './thread-line-patterns.js';
import { hideListLines, isThreadListLine, listLineCut, listLineSoFar, type ListView } from './thread-list-lines.js';

/**
 * Where a thread's line goes, named by every text that asks for one or says Walnut writes threads from
 * it (tests/core/sessions/status-threads-kept.test.ts): the status side question, which a Claude Code
 * session never sees in its own chat (2026-11-24). No text puts those lines at "the turn's end"
 * (tests/lib/internal-lines.test.ts). The Threads rule says it in full, once; the other texts name it.
 * Never "never in a reply" alone: a question of his about his threads is answered in the reply
 * (review 2026-11-25).
 */
export const STATUS_QUESTION = 'Walnut\'s status question';
export const THREAD_LINE_CHANNEL = `${STATUS_QUESTION} after your turn; in your reply only if he asks`;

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

const TAG_NAME = /<(walnut-[a-z0-9-]+)/iu;
/** A wrapper tag line's name, opening or closing, Walnut's or one a session made up. */
const WRAPPER_NAME = /<\/?([a-z][a-z0-9-]*)/iu;
/** While a reply streams in, a last line that is so far a tag of Walnut's still coming in (no ">" yet). */
const TAG_SO_FAR = /^\s{0,3}<\/?(?:w(?:a(?:l(?:n(?:u(?:t(?:-[^>\n]*)?)?)?)?)?)?)?$/iu;
/**
 * The tags whose starts another layer holds while a reply streams in: turn-end-marker.ts TAGS (it
 * imports this file, so they are written out here; tests/lib/internal-lines.test.ts keeps them
 * equal) and message-about.ts. A start of one of them is left to that hold.
 */
export const HELD_ELSEWHERE = ['<walnut-turn status="agent-ack"/>', '<walnut-turn status="no-action"/>'];
const ABOUT_START = `<${ABOUT_TAG_NAME}`;
/** While a reply streams in, a last line that is a tag of Walnut's still coming in that no other layer holds. */
const tagComing = (line: string) => {
  const t = line.trim();
  return TAG_SO_FAR.test(line) && !HELD_ELSEWHERE.some((h) => h.startsWith(t))
    && !(t.length >= 2 && (ABOUT_START.startsWith(t) || t.startsWith(ABOUT_START)));
};
/** A wrapper tag line of Walnut's (opening or closing, never self-closing). */
const isWrapper = (line: string) => WALNUT_WRAPPER_LINE.test(line) && !SELF_CLOSING.test(line);
/** A wrapper tag line a session made up (`<thread-status>`, MADE_UP_WRAPPER_LINE), never self-closing. */
const isMadeUpWrapper = (line: string) => MADE_UP_WRAPPER_LINE.test(line) && !SELF_CLOSING.test(line);
/** While a reply streams in, a text that may end with a thread heading (THREAD_HEADING; its lines still to come). */
const STREAMING_HEADING_END = /(?:threads?|status(?:es)?|updates?|\u7ebf\u7a0b|\u72b6\u6001)[^A-Za-z0-9_]*$/iu;
/**
 * A list item naming a thread, an optional title in brackets, then a colon, whatever its state words
 * say ("- th-...\uff08title\uff09\uff1awaits for your review"): a thread's line only in a block that is
 * plainly one (a heading over it, a tag of Walnut's around it, or a line with a known state word in
 * it), never a list of thread ids written as content ("the ones merged are:", review 2026-11-25).
 */
const THREAD_ITEM = /^\s{0,3}(?:[-*+]|[0-9]+[.)])\s+(?:\*\*)?`?th-[0-9a-f]{6,32}`?(?:\*\*)?\s*(?:(?:\uff08[^\uff09\n]{0,160}\uff09|\([^)\n]{0,160}\)|\u300c[^\u300d\n]{0,160}\u300d|\u3010[^\u3011\n]{0,160}\u3011|\[[^\]\n]{0,160}\])\s*)?(?:\*\*)?\s*[:\uff1a]/u;
const LIST_ITEM = /^\s*(?:[-*+]|[0-9]+[.)])\s/u;
const LEADING_SPACE = /^\s*/u;
/**
 * Where a sentence ends inside a line: \u3002\uff01\uff1f anywhere; ".", "!" or "?" only before a space or the
 * line's end (so never the dots of "1.0.267.0" or "x.test.ts:242", nor a "?" in a URL), closing
 * marks after it included.
 */
const SENTENCE_END = /(?:[\u3002\uff01\uff1f]+|[.!?]+(?=[)"'\u201d\u300d\uff09*_`]*(?:\s|$)))[)"'\u201d\u300d\uff09*_`]*/gu;
/**
 * A line that waits on him: its state is needs or new, or its words ask him ("waits for your review",
 * "your call", a question; the Chinese ones, escaped: wait for you to decide, review, pick, nod, reply;
 * needs you to; please answer me; please decide), once the words saying he is not needed are taken
 * out. A block with one stays (review 2026-11-25: 39 real replies hid a decision of his, some on
 * threads in waiting, which his Threads view does not show).
 */
const ASKING_STATE = /^(?:needs|new)$/iu;
const TAG_STATE = /(?<![A-Za-z0-9_-])state=["']?([A-Za-z]+)/u;
const ASKS_HIM = /\u7b49\u4f60(?:\u51b3\u5b9a|\u5b9a|\u5ba1|\u9009|\u70b9\u5934|\u56de|\u6279|\u786e\u8ba4|\u770b)|\u8981\u4f60(?:\u70b9\u5934|\u51b3\u5b9a|\u5b9a|\u786e\u8ba4|\u5ba1|\u9009|\u6279\u51c6|\u56de)|\u9700\u8981\u4f60(?:\u56de|\u51b3\u5b9a|\u786e\u8ba4|\u5ba1|\u9009|\u6279\u51c6|\u70b9\u5934|\u770b|\u5904\u7406)|\u8bf7\u56de\u6211|\u8bf7\u4f60(?:\u5b9a|\u9009|\u786e\u8ba4|\u51b3\u5b9a|\u56de)|\u4f60\u6765\u5b9a|\u7531\u4f60(?:\u5b9a|\u51b3\u5b9a)|(?<![A-Za-z])(?:your call|up to you|wait(?:s|ing)? (?:on|for) your?|needs? (?:you|your (?:decision|review|approval|answer|ok|yes|input))|for your (?:review|approval|decision|answer|ok|yes))(?![A-Za-z])|[?\uff1f]/iu;
const NOT_ASKING = /\u4e0d\u9700\u8981\u4f60|\u4e0d\u7528\u4f60|\u65e0\u9700\u4f60|\u4e0d\u7b49\u4f60|no need for you|nothing (?:for|from) you|not waiting (?:on|for) you/giu;

/**
 * How many sentences the words before a thread block hold: two lines or more count as two; in one
 * line, its sentence ends, and one more for words after the last end (a lead-in ending in a colon,
 * "Here is where they stand:", is one sentence). Pure.
 */
export function sentenceCount(lines: readonly string[]): number {
  if (lines.length !== 1) return lines.length === 0 ? 0 : 2;
  const line = lines[0].trim();
  let ends = 0;
  let after = 0;
  for (const m of line.matchAll(SENTENCE_END)) { ends++; after = m.index + m[0].length; }
  return ends + (line.slice(after).trim() ? 1 : 0);
}

/**
 * True when the line is a thread's line of the status question (outside code: the caller tracks
 * fences): a thread's id, then its state word, with at most a title and separators between them, or
 * a short title, the id in brackets, a colon and the state; or a line of a Walnut tag that names a
 * thread. Never a table row, a quote, or prose that names a thread. Pure.
 */
export function isThreadStatusLine(line: string): boolean {
  return threadStateOf(line) !== null;
}

/** A thread's line's state word (a tag's state attribute, '' for a tag without one); null for no thread line. */
function threadStateOf(line: string): string | null {
  const m = THREAD_ID.exec(line);
  if (!m || TABLE_OR_QUOTE.test(line)) return null;
  if (THREAD_TAG_LINE.test(line)) return TAG_STATE.exec(line)?.[1] ?? '';
  const before = line.slice(0, m.index);
  const rest = line.slice(m.index + m[0].length);
  let after: string;
  if (ID_FIRST.test(before)) after = rest.slice(THREAD_AFTER_ID.exec(rest)?.[0].length ?? 0);
  else {
    const close = TITLE_FIRST.test(before) ? TITLE_ID_CLOSE.exec(rest) : null;
    if (!close) return null;
    after = rest.slice(close[0].length);
  }
  return THREAD_STATE.exec(after)?.[0] ?? null;
}

/**
 * What the thread list rule cuts off the start of a list line it keeps without its id
 * (thread-list-lines.ts listLineWords: `th-...: ` before the state): a hidden piece of its own, right
 * before the line it was cut from (replySteps). Only the id, with what may stand before and after it.
 */
const isCutThreadId = (line: string) => {
  const m = THREAD_ID.exec(line);
  if (!m || TABLE_OR_QUOTE.test(line) || !ID_FIRST.test(line.slice(0, m.index))) return false;
  const rest = line.slice(m.index + m[0].length);
  return (THREAD_AFTER_ID.exec(rest)?.[0].length ?? 0) === rest.length;
};

/**
 * The forms of a line the strip below takes out of a reply as a thread's line (reportView): a thread's
 * line (its id and state, or a tag of Walnut's naming a thread), a list item naming a thread, a wrapper
 * tag line around them (`<walnut-turn-status>`, a tag a session made up), the heading over them and a
 * rule above it; and, with experiment threads_list_hidden on, a line of an agent's own thread list
 * (thread-list-lines.ts isThreadListLine) and the id it cuts off a list line it keeps. One list, read
 * by the chat that draws hidden lines in place (web hidden-card-lines-model.ts hiddenRuns, experiment
 * chat_hidden_parts), which folds every form into one closed line and never draws one bare
 * (2026-12-14: a run of them read as broken rendering). A card line is card-tag.ts's own
 * (hasCardLine). tests/web/hidden-thread-lines-guard.test.ts fails when the strip or the list rule
 * tests a line with a pattern that is neither here nor listed there with its reason.
 */
export const THREAD_LINE_FORMS = {
  list: isThreadListLine,
  id: isCutThreadId,
  status: isThreadStatusLine,
  item: (line: string) => THREAD_ITEM.test(line),
  wrapper: (line: string) => isWrapper(line) || isMadeUpWrapper(line) || TAG_START_SO_FAR.test(line),
  heading: (line: string) => THREAD_HEADING.test(line),
  rule: (line: string) => RULE_LINE.test(line),
} as const;
export type ThreadLineForm = keyof typeof THREAD_LINE_FORMS;

/** Which form of a thread block's line this one is (THREAD_LINE_FORMS), or null for none. Pure. */
export function threadLineForm(line: string): ThreadLineForm | null {
  for (const [form, is] of Object.entries(THREAD_LINE_FORMS) as [ThreadLineForm, (l: string) => boolean][]) if (is(line)) return form;
  return null;
}

/** A line that waits on him (ASKS_HIM): its words, without the proof in them (a "?" of a URL). */
const asksHim = (line: string) => {
  const state = threadStateOf(line);
  return (state !== null && ASKING_STATE.test(state)) || ASKS_HIM.test(line.replace(EVIDENCE, ' ').replace(NOT_ASKING, ' '));
};

/** While a reply streams in, a last line that may still become a thread's line (its id is in, its state not yet). */
const threadLineSoFar = (line: string) => {
  if (TABLE_OR_QUOTE.test(line)) return false;
  const m = THREAD_ID.exec(line) ?? ID_SO_FAR_END.exec(line);
  if (m && line.length - m.index < 200) {
    const before = line.slice(0, m.index);
    if (ID_FIRST.test(before) || TITLE_FIRST.test(before)) return true;
  }
  return line.trim() !== '' && THREAD_ID_SO_FAR.test(line);
};
/** The headings sessions wrote over thread lines, lowercase, for a heading still coming in ("Thre"). */
const HEADINGS = ['thread status', 'thread statuses', 'thread updates', 'threads', 'open threads',
  '\u5404 thread \u7684\u72b6\u6001', '\u5404 thread \u72b6\u6001', '\u5404\u7ebf\u7a0b\u72b6\u6001', '\u7ebf\u7a0b\u72b6\u6001', '\u672c\u8f6e\u53d8\u4e86\u7684\u7ebf\u7a0b'];
const HEADING_LEAD = /^\s{0,3}(?:#{1,4}\s*)?\**\s*/u;
const HEADING_TRAIL = /\s*[:\uff1a]?\**\s*$/u;
const SPACES = /\s+/gu;
const RULE_SO_FAR = /^\s{0,3}-{2,}\s*$/u;
/** While a reply streams in, a last line that is so far the start of one of those headings, or of a rule above them. */
export const headingSoFar = (line: string): boolean => {
  const t = line.replace(HEADING_LEAD, '').replace(HEADING_TRAIL, '').replace(SPACES, ' ').toLowerCase();
  return (t !== '' && HEADINGS.some((h) => h.startsWith(t))) || RULE_SO_FAR.test(line);
};

export const FENCE = /^\s{0,3}(`{3,}|~{3,})([^\n\r\u2028\u2029]*)$/u;
/** Four spaces (or a tab) in: an indented code block, whose lines are code. */
export const INDENTED_CODE = /^(?: {4}|\t)/u;
/** With the list hidden, a last line that may still become a list line ("1", "- Thread", "- Rain barrel"): the hide decides how much of it waits. */
const listItemSoFar = (line: string) => listLineSoFar(line) || TITLE_ITEM_SO_FAR.test(line);
/**
 * Which lines are code, by index: a fence line, a line inside a fence (it closes on a fence of its
 * mark, at least as long, with no info string: a nested ``` inside ```` stays code), or an indented
 * line. The one reader of code the strip and a card's pieces share (thread-list-hide.ts). Pure.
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

/** True when the line is a line of the status report (outside code: the caller tracks fences). */
export function isStatusReportLine(line: string): boolean {
  return STATUS_FIELD_LINE.test(line);
}

/** True when the line starts with an old version tag. */
export function hasVersionTag(line: string): boolean {
  return VERSION_TAG.test(line);
}

const TRAILING_SPACE = /\s+$/u;
const STREAMING_TAIL = /[Ft<]\S*$/u;
/** How much of a streaming reply's end the tail check reads: every test below is about its end. */
const STREAMING_TAIL_WINDOW = 4096;
/**
 * While a reply streams in, whether its last line that is not blank may still be held back. It runs
 * on every delta of the reply, so it reads only the reply's end: on the whole text, each delta of a
 * long reply copied and scanned all of it again (2026-11-30, the Org page soak: about 370 KB
 * allocated per stream event, a quarter of it this check's replace).
 */
export const streamingTailMayHold = (whole: string) => {
  const end = whole.length > STREAMING_TAIL_WINDOW ? whole.slice(-STREAMING_TAIL_WINDOW) : whole;
  // The whole text when the window may not hold what a test needs: a last line longer than the
  // window (the line and the newline before it), or a window with no ASCII word character (the
  // heading test's trailing run of other characters may start before it).
  const text = end.length < whole.length && (!end.replace(TRAILING_SPACE, '').includes('\n') || !/[A-Za-z0-9_]/u.test(end)) ? whole : end;
  const said = text.replace(TRAILING_SPACE, '');
  const tail = said.slice(said.lastIndexOf('\n') + 1);
  return STREAMING_TAIL.test(text) || STREAMING_HEADING_END.test(text) || threadLineSoFar(tail) || headingSoFar(tail) || (LIST_ITEM.test(tail) && said.includes('\n'));
};

/** The URLs and paths in some lines, without the sentence mark a line may end them with. */
const evidenceIn = (lines: readonly string[]) => lines.flatMap((l) => [...l.matchAll(EVIDENCE)].map((m) => m[0].replace(EVIDENCE_TAIL, '')));

/**
 * The text without Walnut's internal lines: the status report at its END (from a field line to the
 * end of the text, holding only field lines, the lines that carry a field's value on, blank lines
 * and Walnut's own tag lines, which stay) is dropped, and a version tag at the start of a line is
 * cut off. Only at the end: a field line with the session's words after it is the session
 * explaining the format, and stays. The Brief's block runs to the end whatever its lines are. A text
 * that opens with the report is left as it is: that is a session answering Walnut's own question,
 * which no chat shows as a reply.
 *
 * Thread lines (2026-11-24) go the same way, with their heading, a rule above them and a tag of
 * Walnut's around them, and only when they are strictly the end of the reply: a list item, a
 * paragraph, a table row or a quote after one ends the block, and then nothing goes; only a line
 * indented under a thread's list item carries it on. Precision first (review 2026-11-25): the rule's
 * words keep new replies clean, so this only cleans what older habits still write, and it never
 * hides what he may need. So the block also stays when it is the whole reply, when it follows one
 * sentence outside a tag a session made up, or a lead-in ("Here is where they stand:", "as
 * follows", a sentence naming the threads), when it holds a URL, a path, a letter or a task the
 * reply keeps nowhere else, when a line of it waits on him (a decision, a question, news he must
 * answer), and when it is the tail of a longer list. Sentences, not lines: a real answer is often one
 * line of several. `streaming`: a last line that is only the start of a field name, a thread's line,
 * its heading or a tag around them is held back, so it never flashes up while it is being written.
 *
 * Experiment threads_list_hidden: with `listHidden` on, an agent's own list of thread ids and states
 * goes too (thread-list-lines.ts holds the rule); off, or not passed, is the rule above byte for byte.
 * Both switches of the strip are one options object (StripOptions).
 */
export function stripInternalLines(text: string, streaming = false, opts: StripOptions = {}): string {
  // A thread's card line (card-tag.ts) never shows: taken off first, so it is no line of a thread
  // block below, and again after, when a report stood between it and the reply's end.
  return stripCardTags(stripReportLines(stripCardTags(text, streaming), streaming, opts), streaming);
}

/** How the strip runs (stripInternalLines); nothing passed is today's rule byte for byte. */
export interface StripOptions {
  /** The threads_list_hidden switch as the caller read it (thread-list-lines.ts holds the rule). */
  listHidden?: boolean;
  /**
   * 'drop': when a thread block stays (the keep rules above), the wrapper tag lines around it (a
   * `<walnut-...>` open or close tag on a line of its own, one a session made up) go all the same.
   * Kept, such a tag starts a raw-HTML block in the markdown step, which runs to the next blank line:
   * the sanitizer drops the unknown element and keeps its text, so the block's lines read as one
   * paragraph and the tag is gone anyway (2026-12-14). Without the tag each line is drawn as a line.
   * The text every screen is served (splitInternalLines, stripTurnMarker) drops them; the shared cases
   * both clients run (tests/fixtures/internal-lines/cases.json) keep the default, 'keep'. With
   * `listHidden` too, they go before the list rule reads the lines: a list line it keeps (proof, a
   * list he asked for, the whole reply) holds its pair open, so the tag would stay with it.
   */
  keptBlockWrappers?: 'keep' | 'drop';
}

/** The report, the version tags, a trailing thread block and, with the switch on, the list lines (reportView). */
const stripReportLines = (text: string, streaming: boolean, opts: StripOptions): string => reportView(text, streaming, opts).text;

/**
 * What the list rule does to a reply with the switch on (thread-list-hide.ts reads it): the text,
 * the list lines it takes out, whether it is only a list, and the list lines it keeps.
 */
export function threadListView(text: string, streaming: boolean): ReportView {
  return reportView(stripCardTags(text, streaming), streaming, { listHidden: true });
}

/** What the hide did to a reply (ListView), with the text he reads. */
export interface ReportView extends ListView { text: string }


/** Everything the comment above describes: the report, the version tags, a trailing thread block. */
function reportView(text: string, streaming: boolean, opts: StripOptions): ReportView {
  const hideList = opts.listHidden === true;
  const dropKeptWrappers = opts.keptBlockWrappers === 'drop';
  const as = (t: string): ReportView => ({ text: t, removed: 0, onlyList: false, kept: [], keptAs: [], bare: false });
  // With the list hidden, while it streams in, a last line that is a tag as far as it has come (`<`,
  // `</thread-sta`) is read as not there yet: it never shows, and the lines above it read as they will
  // once it is whole (listkept 2026-12-15: a list he asked for went for the frame its wrapper's closing
  // tag took to come in, a trailing block while a tag of Walnut's may be coming, and came back).
  // A tag typed inside code (`<div` in an html block) is code: it shows as it comes (review listkept r1).
  if (hideList && streaming) {
    const cut = text.lastIndexOf('\n');
    if (TAG_START_SO_FAR.test(text.slice(cut + 1)) && !codeLinesOf(text.split('\n')).at(-1)) return cut < 0 ? as('') : reportView(text.slice(0, cut + 1), streaming, opts);
  }
  // With the list hidden, a last line that may still become a list line ("1", "- Thread") waits too.
  if (!text.includes('FOR_USER_') && !text.includes('[v') && !text.includes('th-') && !(dropKeptWrappers && text.includes('</')) && !(streaming && (streamingTailMayHold(text)
    || (hideList && listItemSoFar(text.slice(text.lastIndexOf('\n') + 1).replace(/\r$/u, '')))))) return as(text);
  const lines = text.split('\n');
  const bare = (l: string) => l.replace(/\r$/u, '');
  // Which lines are code (a fence or an indented block), and the version tags cut off the rest.
  const code = codeLinesOf(lines);
  const out = lines.map((raw, i) => (code[i] ? raw : raw.replace(VERSION_TAG, '$1')));
  const isField = (i: number) => !code[i] && STATUS_FIELD_LINE.test(bare(out[i]));
  const first = out.findIndex((l) => bare(l).trim());
  // Nothing but blank lines once the version tags are cut (a reply that was only a tag): no report to look for,
  // and every scan below walks down to `first`, which would read past the start.
  if (first < 0) return as('');
  // A text that opens with the report: the answer to Walnut's own question, left whole.
  if (isField(first)) return as(out.join('\n') === text ? text : out.join('\n'));
  const last = out.length - 1;
  // The lines of a tag of Walnut's that names a thread, to its closing tag (one that spans lines).
  const inThreadTag: boolean[] = [];
  let closing: string | null = null;
  for (let i = 0; i < out.length; i++) {
    const line = bare(out[i]);
    if (closing === null && !code[i] && THREAD_TAG_LINE.test(line)) {
      const name = TAG_NAME.exec(line)![1];
      if (!line.includes(`</${name}>`) && !SELF_CLOSING.test(line)) closing = `</${name}>`;
      inThreadTag[i] = true;
    } else if (closing !== null) {
      inThreadTag[i] = true;
      if (line.includes(closing)) closing = null;
    }
  }
  const strict = out.map((l, i) => !code[i] && (inThreadTag[i] === true || isThreadStatusLine(bare(l))));
  const item = out.map((l, i) => !code[i] && THREAD_ITEM.test(bare(l)));
  // While it streams in, the last line as far as it has come (its id, not yet its state).
  let end = last;
  while (end > first && !bare(out[end]).trim()) end--;
  const soFar = streaming && end >= first && !code[end] && threadLineSoFar(bare(out[end]));
  const indent = (i: number) => LEADING_SPACE.exec(bare(out[i]))![0].length;
  const above = (i: number) => { let j = i - 1; while (j >= 0 && !bare(out[j]).trim()) j--; return j; };
  // A list item or an indented line carries a field's value on when nothing but such lines stand
  // between it and the field: a thread's line ends that (what follows one is not a field's value).
  const carriesField = (i: number) => {
    for (let j = above(i); j >= 0; j = above(j)) {
      const l = bare(out[j]);
      if (isField(j)) return true;
      if (strict[j] || item[j] || (code[j] && !INDENTED_CODE.test(l)) || !CONTINUATION.test(l)) return false;
    }
    return false;
  };
  // A line carries a thread's list item on only when it is indented deeper than the item.
  const carriesThread = (i: number, isBlock: (j: number) => boolean) => {
    const own = indent(i);
    if (own === 0) return false;
    for (let j = above(i); j >= 0; j = above(j)) {
      if (indent(j) < own) return isBlock(j) && LIST_ITEM.test(bare(out[j]));
    }
    return false;
  };
  /**
   * The report's start: the earliest line from which, to the end, nothing but the report follows.
   * `threadLines`: which lines count as thread lines (none: the report's fields alone). With thread
   * lines, their heading, a rule above them and a wrapper tag go too.
   */
  const reportStart = (isBlock: (i: number) => boolean) => {
    const withThreads = isBlock !== NONE;
    let start = -1;
    let threads = false;
    let heading = false;
    for (let i = last; i >= first; i--) {
      const line = bare(out[i]);
      if (!line.trim()) continue;
      if (isBlock(i)) { start = i; threads = true; continue; }
      // A heading over thread lines below it is part of the block (the one at its top is added below).
      if (threads && !code[i] && THREAD_HEADING.test(line)) { heading = true; continue; }
      if (WALNUT_TAG_LINE.test(line)) continue;
      if (isField(i)) { start = i; continue; }
      // While it streams in, a thread's line as far as it has come.
      if (withThreads && soFar && i === end) continue;
      // While it streams in, the next field's name as far as it has come ("F", "FOR"): part of the report.
      // So is a tag line of Walnut's as far as it has come ("<walnut-ab", "</"): it stays out until whole.
      if (streaming && i === last && !code[i] && (FIELD_START.test(line) || TAG_SO_FAR.test(line))) continue;
      // A value carried on, indented four spaces deep too (that is not code inside the report).
      if ((!code[i] || INDENTED_CODE.test(line)) && CONTINUATION.test(line) && (carriesField(i) || (withThreads && carriesThread(i, isBlock)))) continue;
      // The session's own words: the report, if any, started after them.
      break;
    }
    if (!withThreads) return { start, threads, heading };
    // While it streams in: a last line that may still become a thread's line, a heading over thread
    // lines that have not come yet, or a tag of Walnut's that may wrap them, stays out until they show
    // what they are. So does the first item under a thread heading while its title comes in before its id.
    const tail = end >= first ? bare(out[end]) : '';
    const up = above(end);
    const underHeading = up >= first && !code[up] && THREAD_HEADING.test(bare(out[up])) && LIST_ITEM.test(tail) && !THREAD_ID.test(tail) && tail.length <= 90;
    if (streaming && start < 0 && end >= first && !code[end] && (soFar || THREAD_HEADING.test(tail) || headingSoFar(tail) || tagComing(tail) || isWrapperOpen(tail) || underHeading)) {
      start = end;
      threads = true;
    }
    if (!threads) return { start, threads, heading };
    let top = false;
    for (let k = above(start); k >= first; k = above(k)) {
      const line = bare(out[k]);
      if (code[k]) break;
      if (isWrapper(line)) { start = k; continue; }
      if (!top && THREAD_HEADING.test(line)) { start = k; top = true; heading = true; continue; }
      if (RULE_LINE.test(line)) start = k;
      break;
    }
    return { start, threads, heading };
  };
  const NONE = () => false;
  const wrappedFrom = (start: number) => out.some((l, i) => i >= start && !code[i] && (inThreadTag[i] === true || isWrapper(bare(l))
    // While it streams in, a tag still coming in may be such a tag.
    || (streaming && i === end && tagComing(bare(l)))));
  // Items whose state is said in free words count only in a block that is plainly one.
  let block = reportStart((i) => strict[i] || item[i]);
  if (block.threads && !block.heading && !wrappedFrom(block.start) && !strict.some((s, i) => s && i >= block.start)) block = reportStart((i) => strict[i]);
  let { start, threads } = block;
  // The wrapper tag lines of a block that stays, when they go too (dropKeptWrappers).
  const wrapperGone = new Set<number>();
  if (threads) {
    // With the list hidden, a made-up wrapper over the block is no words either (listkept4: while it streamed, a
    // list he asked for under `<garden-status>` went from its first id-first item on, then came back at the end).
    const words = out.slice(0, start).map(bare).filter((l) => l.trim() && !WALNUT_TAG_LINE.test(l) && !(hideList && MADE_UP_WRAPPER_LINE.test(l)));
    const wrapped = wrappedFrom(start);
    const lead = words[words.length - 1] ?? '';
    const keptTags = out.slice(start).map(bare).filter((l, j) => WALNUT_TAG_LINE.test(l) && !inThreadTag[start + j] && !isWrapper(l));
    const shown = [...out.slice(0, start), ...keptTags].join('\n');
    // The list is the answer itself: the whole reply, after one sentence outside a made-up tag, or after a lead-in.
    const isTheAnswer = !words.length || (!wrapped && (ENDS_WITH_COLON.test(lead) || LEAD_IN.test(lead) || sentenceCount(words) <= 1));
    // The tail of a longer list: the list stays whole.
    const up = above(start);
    const tailOfList = up >= 0 && !code[up] && LIST_ITEM.test(bare(out[start])) && CONTINUATION.test(bare(out[up]));
    // Proof in it the reply keeps nowhere else, or a line that waits on him.
    const blockLines = out.slice(start).map(bare);
    const keeps = evidenceIn(blockLines).some((e) => !shown.includes(e)) || blockLines.some(asksHim);
    // They stay then, and only the report's field lines after them go; with dropKeptWrappers, the
    // wrapper tag lines around them go too (StripOptions).
    if (isTheAnswer || tailOfList || keeps) {
      if (dropKeptWrappers) for (let i = start; i <= last; i++) if (!code[i] && !inThreadTag[i] && isWrapper(bare(out[i]))) wrapperGone.add(i);
      ({ start, threads } = reportStart(NONE));
    }
  }
  // With dropKeptWrappers, a pair of wrapper tag lines anywhere goes too: around a block with more words
  // after it, which is no block of the end at all (2026-12-15 review: its `<walnut-turn-status>` lines
  // read as text, the list switch on or off). So does a pair of tags a session made up around thread
  // lines (`<thread-status>`, 2026-12-15 QA: kept, it glued the kept lines into one paragraph). An
  // opening line with no closing one stays where it is.
  if (dropKeptWrappers) {
    const opened = new Map<string, number[]>();
    const inBlock = (i: number) => !code[i] && (strict[i] || item[i] || isThreadListLine(bare(out[i])));
    for (let i = first; i <= last; i++) {
      const line = bare(out[i]);
      const own = isWrapper(line);
      if (code[i] || inThreadTag[i] || (!own && !isMadeUpWrapper(line))) continue;
      const name = WRAPPER_NAME.exec(line)![1].toLowerCase();
      if (!CLOSING_TAG.test(line)) { opened.set(name, [...(opened.get(name) ?? []), i]); continue; }
      const at = opened.get(name)?.pop();
      if (at === undefined) continue;
      if (own || out.slice(at + 1, i).some((_l, k) => inBlock(at + 1 + k))) { wrapperGone.add(at); wrapperGone.add(i); }
    }
  }
  // From the Brief's field on, everything is the Brief, whatever came after it.
  const briefAt = out.findIndex((l, i) => i > first && isField(i) && BRIEF_FIELD.test(bare(l)));
  if (briefAt > first && (start < 0 || briefAt < start)) start = briefAt;
  // Walnut's own self-closing tags after the report stay (the turn marker); a wrapper or a thread's tag
  // goes with the thread lines it holds. While it streams in, a tag still coming in after them waits
  // until it shows whether it is one.
  const keepTag = (l: string, i: number) => WALNUT_TAG_LINE.test(l) && (!threads || (!inThreadTag[i] && !isWrapper(l) && !(streaming && i === end && tagComing(l))));
  // What shows before the report: a kept block's wrapper tag lines out first (dropKeptWrappers), so the
  // list rule below reads the lines he would read (their indexes in `out`: shownAt; null when none went).
  const before = start < 0 ? out.length : start;
  const shownAt = wrapperGone.size ? [...out.keys()].filter((i) => i < before && !wrapperGone.has(i)) : null;
  const shownLines = shownAt ? shownAt.map((i) => out[i]) : out.slice(0, before);
  // threads_list_hidden: the list lines of what shows go (hideListLines). While it streams in, its last
  // line waits while it may still become a list line (the end is in what shows).
  const holdAt = streaming && end >= first && end < before ? (shownAt ? shownAt.indexOf(end) : end) : -1;
  const list = hideList ? hideListLines(shownLines, shownAt ? shownAt.map((i) => code[i]) : code, holdAt, streaming) : null;
  const head = list ? list.lines : shownLines;
  let kept = start < 0 ? head : [...head, ...out.slice(start).filter((l, j) => !wrapperGone.has(start + j) && keepTag(bare(l), start + j))];
  if (streaming && kept.length > 1 && FIELD_START.test(bare(kept[kept.length - 1])) && kept[kept.length - 1].trim().length >= 4) kept = kept.slice(0, -1);
  const joined = kept.join('\n');
  return { text: joined === text ? text : joined.replace(TRAILING_SPACE, ''), removed: list?.removed ?? 0, onlyList: list?.onlyList ?? false, kept: list?.kept ?? [], keptAs: list?.keptAs ?? [], bare: list?.bare ?? false };
}

/** A line as two texts are compared: its trailing white space (and a `\r`) does not count. */
const lineKey = (l: string) => l.replace(/\s+$/, '');
/** Past this many cells the middle is compared by set, not by the exact walk (a long rewrite). */
const DIFF_CELLS_MAX = 200_000;

/** One line of a reply as two texts are walked together: a line `shown` keeps, or one it leaves out of `raw`. */
interface ReplyStep { hidden: boolean; line: string }

/**
 * `raw` and `shown` walked together, line by line, in the reply's order: every line of `shown` as
 * it stands (so the kept lines, joined, are `shown` again), and between them the lines of `raw`
 * that `shown` leaves out. Any hiding works, since it only compares the two texts: a line is
 * hidden when no line of `shown` stands for it in the longest run they share. A line whose start
 * alone was cut (a `[Q4]:` tag before the words, an old version tag, a kept list line's id) or a
 * kept list line drawn as its words (listLineCut) gives what it lost as a hidden line right before
 * the line it was cut from, so the words are drawn once and the cut part folds as a thread line.
 */
function replySteps(raw: string, shown: string): ReplyStep[] {
  const rawLines = raw.split('\n');
  const shownLines = shown ? shown.split('\n') : [];
  const a = rawLines.map(lineKey);
  const b = shownLines.map(lineKey);
  const kept = (j: number): ReplyStep => ({ hidden: false, line: shownLines[j] });
  const left = (line: string): ReplyStep => ({ hidden: true, line });
  // The common head and tail first: Walnut hides lines at the end, so the walk is usually empty.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const steps: ReplyStep[] = [];
  for (let j = 0; j < head; j++) steps.push(kept(j));
  // What a raw line loses when a shown line stands for it ('' for nothing), null when it does not:
  // the same line, one the hiding cut only the start of, or a kept list line as its words (the last
  // line of a reply still streaming in may be its open form). The list reading is once per raw line.
  const cuts = new Map<string, { words: string[]; lost: string[] } | null>();
  const listCut = (r: string) => {
    if (!cuts.has(r)) {
      const forms = isThreadListLine(r) ? [listLineCut(r), listLineCut(r, true)] : null;
      cuts.set(r, forms && { words: forms.map((f) => lineKey(f.words)), lost: forms.map((f) => f.lost) });
    }
    return cuts.get(r)!;
  };
  const standsFor = (r: string, sh: string): string | null => {
    if (r === sh) return '';
    if (sh.trim() && r.endsWith(sh)) return r.slice(0, r.length - sh.length).trim();
    const list = sh.trim() ? listCut(r) : null;
    const at = list ? list.words.indexOf(sh) : -1;
    return at < 0 ? null : list!.lost[at];
  };
  const stands = (r: string, sh: string) => standsFor(r, sh) !== null;
  if (midB.length === 0) for (const l of midA) steps.push(left(l));
  else if (midA.length * midB.length > DIFF_CELLS_MAX) {
    // Too long for the exact walk. Hiding only takes lines out, so the kept lines are raw's own
    // in order: one walk places every hidden line. Only when they are not (a long rewrite) do the
    // kept lines come first, then what no kept line equals.
    const walked: ReplyStep[] = [];
    let j = 0;
    for (const l of midA) {
      const cut = j < midB.length ? standsFor(l, midB[j]) : null;
      if (cut !== null) {
        if (cut) walked.push(left(cut));
        walked.push(kept(head + j++));
      } else walked.push(left(l));
    }
    if (j === midB.length) steps.push(...walked);
    else {
      const have = new Set(midB);
      for (let k = 0; k < midB.length; k++) steps.push(kept(head + k));
      for (const l of midA) if (!have.has(l)) steps.push(left(l));
    }
  } else {
    // The longest common run of lines (classic table, from the end), then one walk from the start.
    const n = midA.length, m = midB.length, w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        len[i * w + j] = stands(midA[i], midB[j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n) {
      const cut = j < m ? standsFor(midA[i], midB[j]) : null;
      if (cut !== null) {
        if (cut) steps.push(left(cut));
        steps.push(kept(head + j));
        i++; j++;
      // Where neither stands for the other, the raw line goes first: a hidden line written right
      // before a line the row shows changed (a rewritten path) stays before it.
      } else if (j < m && len[i * w + j + 1] > len[(i + 1) * w + j]) steps.push(kept(head + j++));
      else steps.push(left(midA[i++]));
    }
    while (j < m) steps.push(kept(head + j++));
  }
  for (let j = b.length - tail; j < b.length; j++) steps.push(kept(j));
  return steps;
}

/**
 * The lines of `raw` that `shown` leaves out, in their order, as one text: what Walnut hid from a
 * reply (its status lines, a turn-end marker, a tasks line), for a developer who asked to see them
 * folded under the reply (Settings > Advanced, `ui.show_hidden_lines`). The walk is replySteps.
 * Blank lines at either end are dropped; '' when nothing is hidden.
 */
export function hiddenLinesOf(raw: string, shown: string): string {
  if (raw === shown) return '';
  const out = replySteps(raw, shown).filter((s) => s.hidden).map((s) => s.line);
  let s = 0, e = out.length;
  while (s < e && !out[s].trim()) s++;
  while (e > s && !out[e - 1].trim()) e--;
  return out.slice(s, e).join('\n');
}

/** A run of a reply's lines: the words the chat shows, or lines Walnut left out of them. */
export interface ReplyPart { hidden: boolean; text: string }

/**
 * A reply as written, cut where Walnut hides something: the words the chat shows and the lines it
 * leaves out of them, each run in its place (experiment chat_hidden_parts: the hidden runs are drawn
 * where they were written). The shown runs, joined by a line break, are `shown` again, so the reply
 * reads the same with the hidden runs taken out. A hidden run keeps the blank lines inside it and
 * loses the ones at its ends; one that is only blank lines is no run. Pure.
 *
 * `isHidden`: which of the lines `shown` leaves out Walnut hid. A row's words are not always the
 * written reply less its hidden lines: a path in them is rewritten for a remote host, a reply cut
 * per question shows one part of it. A line of `raw` that is neither in `shown` nor hidden is then
 * no run at all, so a changed line is never drawn as a hidden one. Without it every line left out
 * counts (a reply still streaming: its words are its text with Walnut's lines taken out).
 */
export function replyPartsOf(raw: string, shown: string, isHidden?: (line: string) => boolean): ReplyPart[] {
  if (raw === shown) return shown ? [{ hidden: false, text: shown }] : [];
  const parts: ReplyPart[] = [];
  let run: ReplyStep[] = [];
  const flush = () => {
    if (!run.length) return;
    const lines = run.map((s) => s.line);
    if (run[0].hidden) {
      let s = 0, e = lines.length;
      while (s < e && !lines[s].trim()) s++;
      while (e > s && !lines[e - 1].trim()) e--;
      if (e > s) parts.push({ hidden: true, text: lines.slice(s, e).join('\n') });
    } else {
      const last = parts[parts.length - 1];
      // Shown runs with only blank hidden lines between them are one run.
      if (last && !last.hidden) last.text += `\n${lines.join('\n')}`;
      else parts.push({ hidden: false, text: lines.join('\n') });
    }
    run = [];
  };
  for (const step of replySteps(raw, shown)) {
    // A blank line between two hidden lines stays in their run; any other left-out line must be hidden.
    if (step.hidden && isHidden && step.line.trim() && !isHidden(step.line)) continue;
    if (run.length && run[0].hidden !== step.hidden) flush();
    run.push(step);
  }
  flush();
  return parts;
}

/**
 * A stored reply as a person reads it (stripInternalLines), with what was taken out of it beside
 * the text (`hidden`, absent when nothing was): every parse that hides Walnut's lines from a chat row
 * calls this, so a developer's chat can show them folded (tests/lib/hidden-lines.test.ts).
 */
export function splitInternalLines(text: string, listHidden = false): { text: string; hidden?: string } {
  const shown = stripInternalLines(text, false, { listHidden, keptBlockWrappers: 'drop' });
  if (shown === text) return { text };
  const hidden = hiddenLinesOf(text, shown);
  return hidden ? { text: shown, hidden } : { text: shown };
}
