/**
 * What the row of a seeded start says by the time the start is handed to its host
 * (host-judged-runner.ts startOnJudgingHost).
 *
 * A start on a host takes a moment before the session is the host's: its folder is made ready and
 * its pictures are copied over. Until the hand-over begins the session is this server's, so a
 * control used in that moment goes this server's own way and is answered as done. The start then
 * went as it was read at its beginning, and the host's row of the session put the start's own
 * values back (2026-12-25: a model, an effort and a stop in that moment each answered as done and
 * none took effect). So the start reads the seed's row again as the hand-over begins:
 *
 *   stop    a stop asked since the start began: the start is not sent. Judged as a start this
 *           server runs is (remote-session-manager.ts): by the stop coordinator's fence, read as
 *           the start begins, and in its order for the session as the hand-over begins. An engine
 *           whose stop does not go through the coordinator (ACP) says it on the row alone, which
 *           is read in that same step. The stop itself is settled where it was asked (the host's
 *           process manager knows no such session and says so); the row ends stopped by the
 *           person, never failed
 *   model   the model picked since the start began (the row's `cliModel`): the start names it
 *   effort  the same for the effort
 *   mode    host-saved-mode.ts (a mode also has to be told to a CLI, which the others do not)
 *
 * From the hand-over's first step on, each of these is the host's to take and waits on this server
 * for the hand-over to end (core/sessions/host-judged-controls.ts).
 */
import { log } from '../logging/index.js'
import { sessionPort } from '../core/sessions/session-port.js'
import { endedOnPurpose } from '../core/sessions/ended-since.js'
import { stopRequestStamp } from '../core/sessions/end-cause.js'
import { STOP_PARKED_REASON } from '../core/relay-fates.js'
import { dropModelHeldForSpawn } from '../core/sessions/model-held-for-spawn.js'
import { START_NOT_SENT, type SessionEffort, type SessionRecord } from '../core/types.js'

/** The seed's row as its start began: the stop it had seen, and the model and effort it named. */
export interface SeedAtStart {
  /** The stop coordinator's fence (session-stop.ts): the id of the last stop settled before the start, or null. */
  fence: string | null
  /** A person had ended it already (a row started again under its id): that end does not cancel this start. */
  ended: boolean
  cliModel?: string
  effort?: SessionEffort
}

const stoppedByPerson = (row: SessionRecord | null | undefined): boolean => !!row && row.process_status === 'stopped' && endedOnPurpose(row)

/** The seed `sid` as its start begins, or 'stopped': a stop of it is waiting for its host, so no start goes. */
export async function seedAsStartBegins(sid: string): Promise<SeedAtStart | 'stopped'> {
  const { sessionStops, isSessionStopSuperseded } = await sessionPort().recovery.loadSessionStop()
  let fence: string | null
  try { fence = await sessionStops.fence(sid) } catch (err) {
    if (isSessionStopSuperseded(err)) return 'stopped'
    throw err
  }
  const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
  const row = await getSessionByClaudeId(sid).catch(() => null)
  return { fence, ended: stoppedByPerson(row), ...(row?.cliModel ? { cliModel: row.cliModel } : {}), ...(row?.effort ? { effort: row.effort } : {}) }
}

/**
 * Begin the seed's hand-over (`hand`) unless a stop of it was asked since its start began: in the
 * stop coordinator's order for the session, so a stop on its way is settled first and one asked
 * later finds the session its host's. 'stopped': one was, and nothing was handed.
 */
export async function handSeedUnlessStopped<T>(sid: string, seed: SeedAtStart, hand: () => Promise<T>): Promise<T | 'stopped'> {
  const { sessionStops, isSessionStopSuperseded } = await sessionPort().recovery.loadSessionStop()
  const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
  try {
    return await sessionStops.dispatch(sid, seed.fence, async () => {
      // No step between this read and the hand-over's first, which makes the session its host's.
      if (!seed.ended && stoppedByPerson(await getSessionByClaudeId(sid).catch(() => null))) return 'stopped' as const
      return hand()
    })
  } catch (err) {
    // The coordinator's own refusal (a hand-over throws none of its kind): the fence moved since the start began.
    if (isSessionStopSuperseded(err)) return 'stopped'
    throw err
  }
}

/**
 * The model and the effort picked for the seed since its start began, read from its row once the
 * hand-over has begun (a pick from then on is the host's): what the start names instead of its own.
 */
export async function pickedSinceStartBegan(sid: string, seed: SeedAtStart): Promise<{ model?: string; effort?: SessionEffort }> {
  const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
  const row = await getSessionByClaudeId(sid).catch(() => null)
  // The start names the pick: no spawn of this session lands here to adopt it (model-held-for-spawn.ts).
  dropModelHeldForSpawn(sid)
  const picked: { model?: string; effort?: SessionEffort } = {}
  if (row?.cliModel && row.cliModel !== seed.cliModel) picked.model = row.cliModel
  if (row?.effort && row.effort !== seed.effort) picked.effort = row.effort
  if (picked.model || picked.effort) log.session.info('host start: a model or an effort picked while the start was being made ready goes with it', { sessionId: sid, ...picked })
  return picked
}

/**
 * The seed's start was stopped before it was handed to its host: no start was sent. Its row says
 * stopped by whoever asked for that stop, unless it says how it ended already (the stop's own confirmation writes
 * the same) or a process of it is known. Answers what the start answers.
 *
 * `fresh`: the start was of a new conversation (no source it continues). No CLI ran under its id,
 * so no conversation exists: the row is marked as a start this server stopped before its CLI ran
 * is (SessionRecord.startRefused, claude-code-session.ts), and the session's next message starts
 * it under the same id, never a resume of a transcript nobody wrote.
 *
 * `line`: the start's first message (and the file a long one names). Nothing else holds it, so it waits in the chat with Retry
 * (stopped-start-line.ts), before the caller hears the start is over.
 */
export async function seedStoppedBeforeHandOver(sid: string, host: string, taskId: string | undefined, fresh: boolean, line?: { text: string; spill?: string }): Promise<{ claudeSessionId: string; title: string }> {
  log.session.info('host start: stopped before it was handed to its host; the start was not sent', { sessionId: sid, host, taskId, fresh })
  try {
    const tracker = await sessionPort().records.loadTracker()
    const at = new Date().toISOString()
    const stopped = await tracker.updateSessionRecordConditionally(sid, (row) => ({
      process_status: 'stopped' as const, activity: undefined, errorMessage: undefined, ...stopRequestStamp(row),
      ...(fresh ? { startRefused: { at, kind: START_NOT_SENT } } : {}),
    }), (row) => !(typeof row.pid === 'number' && row.pid > 1) && row.status_reason === 'awaiting_spawn', { judgeStub: true })
    if (stopped) tracker.emitSessionStatusChanged(stopped, {}, ['*'])
    // The stop's own confirmation wrote the end already: the mark is all that is left to write.
    else if (fresh) {
      await tracker.updateSessionRecordConditionally(sid, { startRefused: { at, kind: START_NOT_SENT } },
        (row) => !(typeof row.pid === 'number' && row.pid > 1) && !row.firstTurnAt && !row.startRefused, { judgeStub: true })
    }
  } catch (err) {
    log.session.warn('host start: the row of a start stopped before its hand-over was not written; the stop\'s own confirmation writes it', {
      sessionId: sid, host, error: err instanceof Error ? err.message : String(err),
    })
  }
  if (line) {
    const { keepStoppedStartLine } = await import('../core/sessions/stopped-start-line.js')
    await keepStoppedStartLine(sid, line, STOP_PARKED_REASON)
  }
  return { claudeSessionId: sid, title: '' }
}
