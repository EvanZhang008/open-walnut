/**
 * A leader keeps its own threads true (2026-12-01, the user, in a lead's chat: "all leader need to
 * actively maintain all the thread, also try to make sure they are still accurate and up to date").
 * Main and every lead (a VP is a lead) read this in their core instructions: Walnut's default for
 * the role, and after the user's own words too (session-context.ts orgInstructionsLine), so no
 * leader is left without it.
 *
 * The server side that makes it more than words: the list of its threads names a card whose tasks
 * are all complete, once, and the leader says whether the matter is over (thread-tasks-done.ts). The rule names no event to re-read on: "whenever its work moves" had
 * a lead rewrite both threads a task was listed on at every merge of that task (2026-12-21).
 */
export const THREADS_UPKEEP_RULE = 'Keep every open thread of yours true without waiting for the user to point one out: at least '
  + 'once a day for all of them, read each again; rewrite a summary that is no longer accurate, close one whose work is finished '
  + '(done), and bring a quiet one up to where it stands now.';

/** Words the rule must keep: a rewording that drops one fails tests/core/org/thread-upkeep-rule.test.ts. */
export const THREADS_UPKEEP_MARKS = [
  'without waiting for the user to point one out',
  'at least once a day for all of them',
  'no longer accurate',
  'work is finished (done)',
  'where it stands now',
] as const;
