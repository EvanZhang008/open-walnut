/**
 * A leader keeps its own threads true: it maintains every open thread it owns, so that each one stays
 * accurate and current without a reminder.
 * Main and every lead (a VP is a lead) read this in their core instructions: Walnut's default for
 * the role, and after the user's own words too (session-context.ts orgInstructionsLine), so no
 * leader is left without it.
 *
 * The server side that makes it more than words: the list of its threads names a card whose tasks
 * are all complete, once, and the leader says whether the matter is over (thread-tasks-done.ts). The rule names no event to re-read on: a wording like
 * "whenever its work moves" makes a lead rewrite every thread a task is listed on at each merge of that task.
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
