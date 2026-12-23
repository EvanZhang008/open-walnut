/**
 * The readback check's words for a session that leads others (Main, a VP, a Pure leader). The check itself is the same:
 * a cause, a number or a "done" needs a read at its source. Only who reads differs: a worker is told to read it, a lead
 * to have it read (src/core/org/source-check.ts). 2026-12-22: a Pure leader whose rule was to run nothing was told
 * "Read the source now (log, code ...)" by this check.
 *
 * Each pair replaces every place the words stand in the program (readback-guard-hook.ts). A new message of the check
 * that tells its reader to read fails tests/core/org/role-texts-guard.test.ts until it has a pair here.
 */
const HAVE = 'ave the task that owns it (task_send) or one read-only subagent'

export const READBACK_LEAD_WORDS: ReadonlyArray<readonly [from: string, to: string]> = [
  ['A success line is no proof: read it back at the source (', `A success line is no proof: h${HAVE} read it back at the source (`],
  ['A success line is no proof: read it back now (', `A success line is no proof: h${HAVE} read it back (`],
  ['Read it once (git', `H${HAVE} read it (git`],
  ['a letter or card): read it now and', `a letter or card): h${HAVE} read it and`],
  ['Look commands this turn used up are no reason: read it next turn.', 'That you look little yourself is no reason: the task that owns it or a read-only subagent reads it.'],
  ['Read the source now (', `H${HAVE} read the source (`],
  ['Read it now (', `H${HAVE} read it (`],
  ['Read what it rests on now (', `H${HAVE} read what it rests on (`],
  ['Read its source now', `H${HAVE} read its source`],
  ['answers it, read the source now (', `answers it, h${HAVE} read the source (`],
  ['ask that task to read it again now (task_send, then wait for its answer), or read the source yourself (', 'ask that task to read it again now (task_send, then wait for its answer), or have one read-only subagent read the source ('],
]

export function forLead(program: string): string {
  return READBACK_LEAD_WORDS.reduce((text, [from, to]) => text.split(from).join(to), program)
}
