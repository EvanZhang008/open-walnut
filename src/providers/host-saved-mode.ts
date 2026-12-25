/**
 * A permission mode saved on a seeded start's row before the session became its host's, carried to
 * that host by the start (host-judged-runner.ts startOnJudgingHost).
 *
 * A start on a host takes a moment before the session is the host's: its folder is made ready and
 * its pictures are copied over. A mode picked in that moment goes this server's own way: saved on
 * its row, and the session marked (core/sessions/untold-mode.ts). No CLI of the session ever runs
 * here to be told, so the start carries it (2026-12-25: such a pick answered as saved, and the
 * host's row of the session put the start's own mode back a moment later):
 *
 *   start  the start names it instead of its own mode: a stricter one, so the first turn runs in it
 *          (the rule of a start this server runs: untold-mode.ts savedModeToStartIn). A start that
 *          names no mode runs in the one its host's settings pick, which this server does not know:
 *          it names the saved mode only when the rule gives it against every mode there is
 *   after  the host is told once it has the session (tellHostSavedMode): a looser one or Auto, which
 *          its CLI answers for
 *   named  the start names that mode already
 *
 * A mode changed once the hand-over began is the host's to take, and waits on this server for the
 * hand-over to be answered (core/sessions/host-judged-controls.ts changeModeOnHost). It is the last
 * pick from the moment it is asked: the saved one is never told after it.
 */
import { log } from '../logging/index.js'
import { sessionPort } from '../core/sessions/session-port.js'
import { clearModeUntold, modeIsUntold, savedModeToStartIn } from '../core/sessions/untold-mode.js'
import { SESSION_MODE_IDS, VALID_SESSION_MODE_IDS, type SessionMode } from '../core/types.js'
import type { LostHooks } from './host-handover.js'

/** A mode saved on a seed's row before its hand-over, and how its start carries it (the header). */
export interface SavedSeedMode { mode: SessionMode; goes: 'start' | 'after' | 'named' }

/** The saved mode of the seed `sid` whose start names `launch`, or null when none was saved. */
export async function savedModeOfSeed(sid: string, launch: string | undefined): Promise<SavedSeedMode | null> {
  if (!modeIsUntold(sid)) return null
  const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
  const picked = (await getSessionByClaudeId(sid).catch(() => null))?.mode
  if (!picked || !VALID_SESSION_MODE_IDS.has(picked)) return null
  if (picked === launch) return { mode: picked, goes: 'named' }
  const inStart = launch && VALID_SESSION_MODE_IDS.has(launch)
    ? savedModeToStartIn(picked, launch as SessionMode, true) !== null
    : SESSION_MODE_IDS.every((m) => savedModeToStartIn(picked, m, false) !== null)
  if (inStart) log.session.info('host start: a mode saved before the hand-over is the mode the session starts in', { sessionId: sid, launchMode: launch, mode: picked })
  return { mode: picked, goes: inStart ? 'start' : 'after' }
}

/**
 * The hooks of a start whose answer was lost (host-handover.ts startLostHooks), telling a saved mode
 * the start did not carry once the host's row says the session started after all. `keep`: the
 * runner's own keeping of work nobody awaits.
 */
export function tellingSavedMode(hooks: LostHooks, seed: string, host: string, saved: SavedSeedMode | null, launch: string | undefined, keep: (work: Promise<unknown>) => void): LostHooks {
  if (!saved) return hooks
  return { ...hooks, onBorn: () => { hooks.onBorn?.(); keep(tellHostSavedMode(seed, seed, host, saved, launch)) } }
}

/**
 * The host has the session of a start that had a saved mode. One the start did not carry is told
 * to the host now, as a change made a moment later is: the host keeps it on its row and tells its
 * CLI, and the task's slots follow here. Never over a later pick, which took the mark with it
 * (host-judged-controls.ts tellSavedModeOnHost). This server runs no CLI of the session, so its
 * mark goes either way: a host that did not take the mode keeps the one its row says, which its
 * row brings here.
 */
export async function tellHostSavedMode(seed: string, sid: string, host: string, saved: SavedSeedMode, launch: string | undefined): Promise<void> {
  try {
    if (saved.goes !== 'after') return
    // The mark and the row are the seed's.
    if (sid !== seed) throw new Error(`the host answered under another id (${sid})`)
    const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
    const row = await getSessionByClaudeId(sid)
    if (!row) throw new Error('this server has no row of the session')
    const { tellSavedModeOnHost } = await import('../core/sessions/host-judged-controls.js')
    // The slots move from the mode the session was linked by (leader-tasks.ts noteHostSessionStarted):
    // the one its start named, whatever this server's copy of its row says by now, else that copy's.
    const from = launch && VALID_SESSION_MODE_IDS.has(launch) ? launch as SessionMode : row.mode
    const told = await tellSavedModeOnHost({ ...row, mode: from }, sid, saved.mode)
    log.session.info(told
      ? 'host start: a mode saved before the hand-over was told to the host once it had the session'
      : 'host start: a mode saved before the hand-over was not told, a later one was picked', { sessionId: sid, host, launchMode: launch, mode: saved.mode })
  } catch (err) {
    log.session.warn('host start: a mode saved before the hand-over was not taken by the host; its row says the mode the session runs in', {
      sessionId: sid, host, mode: saved.mode, error: err instanceof Error ? err.message : String(err),
    })
  } finally {
    clearModeUntold(seed)
  }
}
