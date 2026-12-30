/**
 * The team guidance's budget, set in one place (2026-11-30, the user: "is this too long? The reflection
 * keeps adding, so it gets longer and longer. For something that is only a reflection, this much is
 * absurd"). One node's guidance.md had grown to 41 lines and 15.6 KB, lines up to 900 characters, of
 * which the sessions read only the first 3,600 characters (its first 6 lines), and every session start
 * and compaction carried about 4,500 tokens of it. The guidance is now a short list of GENERAL rules:
 * a line states the rule its cases share in one sentence. The node writes it itself, and is told each night
 * how much of it the sessions read (nightly.ts).
 *
 * The three numbers are tied (tests/core/hints/team-guidance-hint.test.ts holds the invariant):
 *   GUIDANCE_LINES_MAX lines of half GUIDANCE_LINE_MAX all show in the tightest hint (one that also names
 *   the org's skills), and that hint has no more room than GUIDANCE_LINES_MAX lines of GUIDANCE_LINE_MAX fill.
 * Raising one alone breaks it: change them together.
 */

/** Characters the `team-guidance` hint text aims at, head and skills included: the node is told what its lines leave of it (nightly.ts). */
export const GUIDANCE_TEXT_ROOM = 1800;
/**
 * Characters of that text a session reads at most (team-guidance-hint.ts); lines past it are cut with a pointer to the
 * file. The room over the aim is for lines nobody but the user may say shorter: which those are is the node's
 * to know, so no line is measured by how it is written.
 */
export const GUIDANCE_READ_MAX = 3000;
/** With org skills to name, the guidance leaves them at least this much of the room: lessons come first. */
export const GUIDANCE_SKILLS_ROOM_MIN = 300;
/** A usual line, one sentence of a general rule: what the rooms here are measured by. */
export const GUIDANCE_LINE_MAX = 160;
/**
 * Characters of the hint the newest lessons waiting for a place have to themselves (guidance-file.ts
 * parseWaiting), only while some wait.
 */
export const GUIDANCE_WAITING_ROOM = 320;
/** Lines of that length the hint shows. */
export const GUIDANCE_LINES_MAX = 15;
