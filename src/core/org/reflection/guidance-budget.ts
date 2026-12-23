/**
 * The team guidance's budget, set in one place (2026-11-30, the user: "is this too long? The reflection
 * keeps adding, so it gets longer and longer. For something that is only a reflection, this much is
 * absurd"). One node's guidance.md had grown to 41 lines and 15.6 KB, lines up to 900 characters, of
 * which the sessions read only the first 3,600 characters (its first 6 lines), and every session start
 * and compaction carried about 4,500 tokens of it. The guidance is now a short list of GENERAL rules:
 * a line states the rule its cases share in one sentence, and the reflection generalizes and merges
 * lines (guidance-merge.ts, guidance-compact.ts) to stay inside this budget however many lessons arrive.
 *
 * The three numbers are tied (tests/core/hints/team-guidance-hint.test.ts holds the invariant):
 *   GUIDANCE_LINES_MAX lines of half GUIDANCE_LINE_MAX all show in the tightest hint (one that also names
 *   the org's skills), and that hint has no more room than GUIDANCE_LINES_MAX lines of GUIDANCE_LINE_MAX fill.
 * Raising one alone breaks it: change them together.
 */

/** Characters of the `team-guidance` hint text (team-guidance-hint.ts), head and skills included. */
export const GUIDANCE_TEXT_ROOM = 1800;
/** With org skills to name, the guidance leaves them at least this much of the room: lessons come first. */
export const GUIDANCE_SKILLS_ROOM_MIN = 300;
/** A line the reflection writes or rewrites is at most this long: one sentence of a general rule. */
export const GUIDANCE_LINE_MAX = 160;
/**
 * The most characters a rewrite of `old` may take: GUIDANCE_LINE_MAX, or as many as the longest line it replaces when
 * that one is longer already. A node's own lines run to 270 characters and more, and none of them can take a lesson in
 * at 160 without losing a limit (2026-12-22: every merge of a full file failed so, and its lessons waited). A rewrite
 * still never grows such a line. Pure.
 */
export const lineMaxFor = (old: readonly string[]): number => Math.max(GUIDANCE_LINE_MAX, ...old.map((t) => t.length));
/**
 * Characters of the hint the newest lessons waiting for a place have to themselves (guidance-waiting.ts), only while
 * some wait: a lesson is read from the pass it was learned, not from the day a line can take it (2026-12-23).
 */
export const GUIDANCE_WAITING_ROOM = 320;
/** Lines guidance.md holds: past it a new lesson is merged into the closest line instead of added. */
export const GUIDANCE_LINES_MAX = 15;

/**
 * Characters of the hint the lines quoting the user's own words have to themselves, beside GUIDANCE_TEXT_ROOM
 * (2026-12-19, Walnut VP: "引他原话的行不算进 1,800 字的上限", with a cap of their own so a node that keeps quoting
 * him does not grow the hint without end). His words are never said shorter by anyone but him, and on a lead's live
 * file three such lines, 891 characters, left the other eight 453 over: the last lesson, line 11, reached no session.
 * A quoted line past this room is cut from the hint and the node is told (guidance-tidy.ts tellQuotedOver), never
 * cut silently.
 */
export const GUIDANCE_QUOTED_ROOM = 1200;

/**
 * A line quoting someone's words: a span of QUOTED_MIN characters or more in quote marks (the user's words always
 * come quoted). A short quoted label ("Needs you") is none, nor a line that only says "when the user asked" (review). Pure.
 */
export const quotesSomeone = (text: string): boolean => [...text.matchAll(QUOTE_SPAN_RE)].some((m) => m[0].length - 2 >= QUOTED_MIN);
const QUOTED_MIN = 12;
/**
 * Quoted spans, each from its own opening mark: straight quotes pair in order, so two short labels are no long quote. A
 * straight mark right after a digit (13" wide) opens none: it took the opening mark of the quote after it.
 */
export const QUOTE_SPAN_RE = /(?<!\d)"[^"\n]*"|\u201c[^\u201d\n]*\u201d|\u300c[^\u300d\n]*\u300d|\u300e[^\u300f\n]*\u300f/g;
