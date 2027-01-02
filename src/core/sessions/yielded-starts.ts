/**
 * This server's own starts that gave way to the session a host made of the same task while this server was
 * away (providers/one-start-core.ts): the id each was to have, and the session the task has instead. The start
 * may still be on its way here when that is settled, in the runner or in the start that waits for it, and both
 * read it here: what comes back to them is no failed start. In memory, for the life of the process: a start
 * of an earlier one is asked of its host again, which answers the same. Zero imports: the runner reads it
 * synchronously on its failure path.
 */
const yielded = new Map<string, string>()

export function noteYielded(sid: string, to: string): void {
  yielded.delete(sid)
  yielded.set(sid, to)
  while (yielded.size > 500) yielded.delete(yielded.keys().next().value as string)
}

/**
 * The session a host names as it refuses this server's start `sid` (its session id, or its worker's runtime id):
 * noted, for every kind of start alike. Undefined: refused for another reason, or not at all.
 */
export function yieldedByHost(sid: string, answer: { errorKind?: unknown; startedSid?: unknown }): string | undefined {
  if (answer.errorKind !== 'started_here' || typeof answer.startedSid !== 'string') return undefined
  noteYielded(sid, answer.startedSid)
  return answer.startedSid
}

/** The session the task has instead of `sid`, or undefined: that start did not give way. */
export function yieldedTo(sid: string | null | undefined): string | undefined {
  return sid ? yielded.get(sid) : undefined
}
