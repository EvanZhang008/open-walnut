/**
 * A leader keeps its own threads true (2026-12-01, the user, in a lead's chat: "all leader need to
 * actively maintain all the thread, also try to make sure they are still accurate and up to date").
 * Main and every lead (a VP is a lead) read this in their core instructions: Walnut's default for
 * the role, and after the user's own words too (session-context.ts orgInstructionsLine), so no
 * leader is left without it.
 *
 * The server side that makes it more than words: Walnut's thread check (thread-audit-rules.ts
 * staleFinding) names a card whose task ended after the card was last written, and a card that sat
 * new, working or in needs too long; the six-hourly sweep closes a pending card whose work ended
 * (thread-ended.ts).
 */
export const THREADS_UPKEEP_RULE = 'Keep every open thread of yours true without waiting for the user to point one out: whenever '
  + 'its work moves, and at least once a day for all of them, read each again; rewrite a summary that is no longer accurate, close '
  + 'one whose work is finished (done), and bring a quiet one up to where it stands now.';

/** Words the rule must keep: a rewording that drops one fails tests/core/org/thread-upkeep-rule.test.ts. */
export const THREADS_UPKEEP_MARKS = [
  'without waiting for the user to point one out',
  'at least once a day for all of them',
  'no longer accurate',
  'work is finished (done)',
  'where it stands now',
] as const;
