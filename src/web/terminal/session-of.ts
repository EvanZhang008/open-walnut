/**
 * A session's record as the terminal reads it: a session recorded on the leading machine's own row is a session of this machine
 * (core/hosts/this-machine-row.ts localIfOwnRow), so its terminal, its dtach probe and its lifecycle all read this machine, as
 * for a `__local__` session, and the dtach socket the spawn made is the one the lifecycle looks for.
 */
import type { SessionRecord } from '../../core/types.js'
import { getSessionByClaudeId } from '../../core/session-tracker.js'
import { localIfOwnRow } from '../../core/hosts/this-machine-row.js'

export async function terminalSessionOf(sessionId: string): Promise<SessionRecord | null> {
  const record = await getSessionByClaudeId(sessionId)
  return record ? localIfOwnRow(record) : null
}
