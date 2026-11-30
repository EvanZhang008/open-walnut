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
/** Lines guidance.md holds: past it a new lesson is merged into the closest line instead of added. */
export const GUIDANCE_LINES_MAX = 15;
