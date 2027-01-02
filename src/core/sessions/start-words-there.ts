/**
 * A start that went out and was never answered: are its first words in the session?
 *
 * Its machine answers by the id of that line (`line.fate`, line-fate-core.ts), never by whether some turn ran there:
 * 2027-01-02, a message written after the link was back ran a turn of its own before the machine was asked, that turn
 * was taken for the first words', and they were dropped. Asked by restart recovery before it gives the start again
 * (session-auto-recover.ts), and after a stop, before the words read as not delivered.
 *
 * Until it is known, what was written since waits behind them (firstWordsUnsettled, the runner's gate). The first words
 * are a row held for the recovery, and the wait is as long as that row is held: recovery removes it (they were read),
 * puts it back in line (they were not) or parks it for a Retry (its wait is over, the task moved on, a boot without
 * recovery); a delete takes it with the session.
 */
import { judgeOf } from './judge-of.js'
import { execHostOf } from './session-row-owner.js'
import type { SessionRecord } from '../types.js'
import type { SessionSnapshot } from '../../providers/daemon-fold.js'
import type { LineFate } from '../../providers/line-fate-core.js'

/**
 * `there`: the words are in the session (`open`: a turn runs there). `coming`: its process is up and has not read them
 * yet. `none`: that machine has no such session, or its process never read them. `refused`: Claude Code dropped the
 * line unread, and would drop it again.
 */
export type StartThere = { words: 'there'; open: boolean } | { words: 'coming' } | { words: 'none' } | { words: 'refused' }

type StateReply = { ok?: boolean; exists?: boolean; alive?: boolean; snapshot?: SessionSnapshot } | null | undefined

/**
 * What a machine's `getState` of the session and its word on the line say together. `line`: `no-word`, it has the session
 * and nothing of the line; null, it cannot say by the line's id (an older Walnut server, a session it only has on disk).
 * Then a turn there is the line's: nothing else was let in since. null: it did not say.
 */
export function startThereOf(resp: StateReply, line: LineFate | 'no-word' | null = null): StartThere | null {
  if (!resp?.ok) return null
  if (resp.exists === false) return { words: 'none' }
  const snap = resp.snapshot
  if (!snap) return null
  const dead = snap.cliState === 'dead'
  const there: StartThere = { words: 'there', open: snap.turnActive && !dead }
  const notYet: StartThere = dead ? { words: 'none' } : { words: 'coming' }
  if (line === null) return snap.turnActive || snap.lastResult ? there : notYet
  // A turn that ended and no word of the line: it was never written there. (Before any turn ended, the process may be booting.)
  if (line === 'no-word') return snap.lastResult && !snap.turnActive ? { words: 'none' } : notYet
  if (line.fate === 'waiting') return notYet
  return line.fate === 'ran' || line.fate === 'unanswered' ? there : { words: 'refused' }
}

/** Asks the session's machine; null when it cannot be asked now. Never dials, writes or starts anything there. */
export async function askStartThere(record: SessionRecord): Promise<StartThere | null> {
  try {
    const [{ getPooledSnapshotConnection, readDaemonLine }, { startRecoveryHeld }] = await Promise.all([
      import('../../providers/daemon-connection.js'), import('../session-message-queue.js')])
    const sid = record.claudeSessionId
    // One its host judges by now: that host settles its start.
    const conn = judgeOf(sid) === 'host' ? null : getPooledSnapshotConnection(execHostOf(record))
    if (!conn) return null
    const uuid = (await startRecoveryHeld(sid)).find((r) => r.lineUuid)?.lineUuid
    const line = uuid ? await readDaemonLine(conn, sid, uuid, []) : null
    return startThereOf(await conn.send('getState', { sid }, 15_000) as StateReply, line)
  } catch {
    return null
  }
}

/** Is a start of this session still to be settled, its first words held for it? */
export async function firstWordsUnsettled(record: Pick<SessionRecord, 'claudeSessionId' | 'restartLoss'> | null | undefined): Promise<boolean> {
  if (record?.restartLoss?.cause !== 'start_died' || !record.restartLoss.before?.startSent) return false
  const { startRecoveryHeld } = await import('../session-message-queue.js')
  return (await startRecoveryHeld(record.claudeSessionId)).length > 0
}
