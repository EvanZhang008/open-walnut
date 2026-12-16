/**
 * The patterns of a thread's line in a reply, shared by the strip of Walnut's lines (internal-lines.ts)
 * and the thread list hide (thread-list-lines.ts, experiment threads_list_hidden): one copy both read.
 *
 * Every pattern here runs in Unicode mode (`u`) and writes digits, word ends and "any character" out
 * ([0-9], (?![A-Za-z0-9_]), [^\n\r\u2028\u2029]): so it counts and folds as the phone's ICU does
 * (ios-native/Walnut/Timeline/InternalLines.swift, review 2026-11-25). Pure and shared with the web client.
 */

/** A line of Walnut's own tags (the turn-end marker, the tasks line): others read them, so kept. */
export const WALNUT_TAG_LINE = /^\s{0,3}<\/?walnut-/u;

/** A thread's id as Walnut writes it. */
export const THREAD_ID = /th-[0-9a-f]{6,32}/u;
/** Its state, in the words sessions wrote it (English, and Chinese, escaped). */
export const THREAD_STATE = /^(?:working|waiting|answered|done|needs|pending|new|closed|\u5904\u7406\u4e2d|\u8fdb\u884c\u4e2d|\u7b49\u5f85\u4e2d|\u5df2\u56de\u7b54|\u7b49\u4f60\u51b3\u5b9a|\u7b49\u4f60\u5b9a|\u5df2\u5b8c\u6210|\u5b8c\u6210|\u5df2\u5173\u95ed)(?![a-z])/iu;
/** A table row or a quote: never a thread's line, whatever it holds (review 2026-11-25). */
export const TABLE_OR_QUOTE = /^\s{0,3}[|>]/u;
/** Before the id, a thread's line holds at most a list mark, bold, "Thread " and an opening mark. */
export const ID_FIRST = /^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?(?:\*\*)?(?:thread\s+|\u7ebf\u7a0b\s*)?[`"]?$/iu;
/**
 * Or a short title right before the id in brackets ("Garden lights (th-...): working"). No sentence
 * mark or comma in it: words like that before the id are prose ("Merged it into the login thread
 * (th-...), done.", review 2026-11-25), and so is a title the id follows with a comma.
 */
export const TITLE_FIRST = /^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])\s+)?(?:\*\*)?(?:[^\n\u3002\uff01\uff1f\uff1b\uff0c!?;,.]|\.(?!\s)){1,60}[(\uff08]$/u;
/** After a title-first id: its closing bracket, then a colon. */
export const TITLE_ID_CLOSE = /^[)\uff09][`*]*\s*[:\uff1a]\s*[`*]*\s*/u;
/** Between the id and its state: closing marks, its title in brackets or quotes, separators. */
export const THREAD_AFTER_ID = /^[`*"\u300d\uff09)\u201d]*\s*(?:(?:"[^"\n]{0,160}"|\u201c[^\u201d\n]{0,160}\u201d|\u300c[^\u300d\n]{0,160}\u300d|\uff08[^\uff09\n]{0,160}\uff09|\([^)\n]{0,160}\))\s*)?[`*]*\s*[:\uff1a|\u00b7\u2014\u2013,\uff0c-]*\s*[`*]*\s*/u;
/** A line of a tag of Walnut's that names a thread (`<walnut-status thread="th-..." state="working">`). */
export const THREAD_TAG_LINE = /^\s{0,3}<walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*th-[0-9a-f]{6,32}/iu;

/**
 * The heading sessions put over those lines ("Thread status:", "Open threads:", "Threads:", and the
 * Chinese ones: "each thread's status", "threads that changed this turn").
 */
export const THREAD_HEADING = /^\s{0,3}(?:#{1,4}\s+)?(?:\*\*)?\s*(?:open\s+|\u5404\s*|\u672c\u8f6e[^\s:\uff1a*]{0,6}?)?(?:threads?|\u7ebf\u7a0b)\s*(?:\u7684\s*)?(?:\u72b6\u6001|status(?:es)?|updates?)?\s*(?:\*\*)?\s*[:\uff1a]?\s*(?:\*\*)?\s*$/iu;
export const RULE_LINE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/u;

/**
 * A lead-in: the sentence right before a list says it follows (a colon at its end, "as follows",
 * "below", the Chinese ones escaped) or names the threads. The list is then the answer, whatever came
 * before it (review 2026-11-25: "I checked. Here is where they stand:" hid the list he asked for).
 */
export const ENDS_WITH_COLON = /[:\uff1a][*_]*\s*$/u;
export const LEAD_IN = /\u5982\u4e0b|\u4ee5\u4e0b|\u4e0b\u9762|\u4e0b\u5217|as follows|(?<![A-Za-z])below(?![A-Za-z])|the following|\u7ebf\u7a0b|(?<![A-Za-z])threads?(?![A-Za-z])/iu;
/**
 * Proof a block holds: a URL (to the first CJK character or full-width mark), an absolute path, a
 * letter's id (lt-..., in a letter: link too), a task ref tag, or the target of a relative link or
 * image. A block holding one the reply keeps nowhere else stays (review 2026-11-25: 215 of 541
 * changed replies lost a link or a path with their block).
 */
export const EVIDENCE = /https?:\/\/[^\s<>"'`()\[\]\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+|(?<![A-Za-z0-9._~/-])~?\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)+|(?<![A-Za-z0-9_-])lt-[0-9a-z]{6,}|<task-ref[^>]*>|(?<=\]\()(?![A-Za-z][A-Za-z0-9+.-]*:)[^)\s]+(?=\))/gu;
export const EVIDENCE_TAIL = /[.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f]+$/u;

/** While a reply streams in, the start of a thread's line: a list mark, bold, then its id as far as it has come. */
export const THREAD_ID_SO_FAR = /^\s{0,3}(?:(?:[-*+]|[0-9]+[.)])(?:\s+|$))?\*{0,2}(?:t(?:h(?:-[0-9a-f]{0,31})?)?)?$/u;
/**
 * The thread list hide's (switch on) start of a list line while it streams in: ID_FIRST's whole prefix as
 * far as it has come (a list mark, or a number with its mark not come yet, bold, `Thread ` or a part of
 * it, a backtick or a quote), then the id as far as it has come (review r3: a backtick or `Thread `
 * before the id let part of it flash). THREAD_ID_SO_FAR stays today's rule's own.
 */
export const LIST_ID_SO_FAR = /^\s{0,3}(?:[0-9]+|(?:(?:[-*+]|[0-9]+[.)])(?:\s+|$))?(?:\*\*?)?(?:t(?:h(?:r(?:e(?:a(?:d)?)?)?)?)?|\u7ebf|(?:thread\s+|\u7ebf\u7a0b\s*)?[`"]?(?:t(?:h(?:-[0-9a-f]{0,31})?)?)?))$/iu;
/**
 * A list item that may still become a title-first list line ("- Garden lights (th-..."): a list mark,
 * then a short title with no sentence mark so far. The live hold (reply-language-live.ts) waits for its
 * end, as it cannot take back a title the hide then drops.
 */
export const TITLE_ITEM_SO_FAR = /^\s{0,3}(?:[-*+]|[0-9]+[.)])\s+(?:\*\*)?(?:[^\n\u3002\uff01\uff1f\uff1b\uff0c!?;,.]|\.(?!\s)){0,61}$/u;
/** A line that is only an opening or closing tag of Walnut's (a wrapper), never a self-closing one. */
export const WALNUT_WRAPPER_LINE = /^\s{0,3}<\/?walnut-[a-z0-9-]+(?![A-Za-z0-9_])[^>]*[^/>]?>\s*$/iu;
/**
 * Walnut's paired tags a client reads back from the reply's text as it is served: never a wrapper to
 * take out (2026-12-16: with every wrapper pair dropped, `<walnut-ask-answer>` left the served text and
 * an Ask here card waited for its answer forever). web/src/utils/ask-answer.ts reads walnut-ask-answer;
 * the board reads walnut-choice (src/lib/board-summary-text.ts) and walnut-task (board-items.frame.js).
 * A new tag a client reads joins here (tests/core/client-read-tags-guard.test.ts).
 */
export const CLIENT_READ_TAGS = ['walnut-ask-answer', 'walnut-choice', 'walnut-task'] as const;
const CLIENT_READ_LINE = new RegExp(`^\\s{0,3}<\\/?(?:${CLIENT_READ_TAGS.join('|')})(?![A-Za-z0-9_-])`, 'iu');
/** A tag line of one of the CLIENT_READ_TAGS (opening or closing). */
export const isClientReadTagLine = (line: string): boolean => CLIENT_READ_LINE.test(line);
export const SELF_CLOSING = /\/>\s*$/u;
/**
 * A line that is only an opening or closing tag a session made up, its name with a hyphen as a custom
 * element's (`<thread-status>`, `</open-threads>`): no element of HTML has one, so it is never markup he
 * meant, and never one of Walnut's own (WALNUT_WRAPPER_LINE). Around a thread block it is a wrapper too
 * (internal-lines.ts), and around a kept list it goes with the list (thread-list-lines.ts): kept, it
 * opened a raw-HTML block and glued the block's lines into one paragraph (2026-12-15 QA).
 */
export const MADE_UP_WRAPPER_LINE = /^\s{0,3}<\/?(?!walnut-)[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?:\s[^<>]*)?>\s*$/iu;
export const CLOSING_TAG = /^\s*<\//u;
/** A tag line's name, lower case, to pair it with its other end (a made-up wrapper, or a wrapper of Walnut's). */
export const wrapperName = (line: string): string | undefined => /^\s*<\/?([A-Za-z][A-Za-z0-9-]*)/u.exec(line)?.[1].toLowerCase();
/**
 * For each closing tag line `isTag` takes, the index of the opening one of its name it closes (the
 * nearest still open), else -1; -1 for every other line. The made-up wrappers that go with a list
 * (thread-list-lines.ts) and the kept wrapper pairs that go (internal-lines.ts) pair their tags here.
 */
export function wrapperPairs(lines: readonly string[], isTag: (i: number) => boolean): number[] {
  const open: number[] = [];
  return lines.map((l, i) => {
    if (!isTag(i)) return -1;
    if (!CLOSING_TAG.test(l)) { open.push(i); return -1; }
    const at = open.map((k) => wrapperName(lines[k])).lastIndexOf(wrapperName(l));
    return at < 0 ? -1 : open.splice(at, 1)[0];
  });
}
/** An opening wrapper tag of Walnut's, never its closing one or a self-closing tag. */
export const isWrapperOpen = (line: string): boolean => WALNUT_WRAPPER_LINE.test(line) && !SELF_CLOSING.test(line) && !CLOSING_TAG.test(line);
/**
 * While a reply streams in, a line that is any tag's start as far as it has come (no `>` yet: `<`,
 * `</thread-sta`, `<garden-status class="x"`): it may still become a MADE_UP_WRAPPER_LINE, so the hide, the
 * strip's cut of a last line and the live hold wait for it (one pattern for the three).
 */
export const TAG_START_SO_FAR = /^\s{0,3}<\/?(?:[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n]*)?)?\r?$/u;
/** While a reply streams in, an id as far as it has come at the line's end ("title (th-3"). */
export const ID_SO_FAR_END = /t(?:h(?:-[0-9a-f]{0,31})?)?$/u;
