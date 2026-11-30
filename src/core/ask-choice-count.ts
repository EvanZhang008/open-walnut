/**
 * How many options a choice the user answers with one click may offer, for every door that takes
 * them: a report's ask_options (task_report_set and the turn-end self-report), a thread's options
 * (thread_update, thread_create, a card line), the router's question card, and every reader that
 * shows them (user-status.ts askFormFrom, the web's org-ask-form.ts). One rule, so no door asks for
 * a made-up second answer (2026-11-30: a task asking "I am ready" had to add "not today, try
 * tomorrow" beside it). Guard: tests/core/ask-choice-count-ratchet.test.ts. Pure, no imports.
 */

/** One option alone is a one-button question ("I am ready"). */
export const ASK_OPTIONS_MIN = 1;
export const ASK_OPTIONS_MAX = 5;

/** Whether `count` options make a choice: ASK_OPTIONS_MIN to `max` (ASK_OPTIONS_MAX unless a door keeps fewer). */
export const choiceCountHolds = (count: number, max = ASK_OPTIONS_MAX): boolean => count >= ASK_OPTIONS_MIN && count <= max;
