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
 *          its CLI answers for. A host that did not take it is told again, a few times; then it is
 *          given up and said in Walnut Health, with this server's row back on the mode the session
 *          started in (2026-12-25: told once, a tell that failed was dropped without a word, and
 *          a session picked into Auto ran on in Bypass)
 *   named  the start names that mode already
 *
 * A mode changed once the hand-over began is the host's to take, and waits on this server for the
 * hand-over to be answered (core/sessions/host-judged-mode.ts changeModeOnHost). It is the last
 * pick from the moment it is asked: the saved one is never told after it, unless that pick changed
 * nothing on the host.
 */
import { log } from '../logging/index.js'
import { sessionPort } from '../core/sessions/session-port.js'
import { modeIsUntold, savedModeToStartIn } from '../core/sessions/untold-mode.js'
import { SESSION_MODE_IDS, SESSION_MODE_LABELS, VALID_SESSION_MODE_IDS, type SessionMode } from '../core/types.js'
import { hostLabel, raiseHealthItem } from '../core/notifications/health-items.js'
import type { LostHooks } from './host-handover.js'

/** A mode saved on a seed's row before its hand-over, and how its start carries it (the header). */
export interface SavedSeedMode { mode: SessionMode; goes: 'start' | 'after' | 'named' }

/** The saved mode of the seed `sid` whose start names `launch`, or null when none was saved. */
export async function savedModeOfSeed(sid: string, launch: string | undefined): Promise<SavedSeedMode | null> {
  // Marked, or its mark taken by a mode picked since the hand-over began that is still on its way
  // to the host (host-judged-mode.ts savedModeBehindPick): that pick gives the mark back if it
  // changes nothing, and the saved mode is told then.
  if (!modeIsUntold(sid) && !(await import('../core/sessions/host-judged-mode.js')).savedModeBehindPick(sid)) return null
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

/** The waits before the second, third and fourth try of telling a saved mode (tellHostSavedMode). */
const RETRY_WAITS_MS = [2_000, 8_000, 30_000]

/** One of those waits; WALNUT_HOST_SAVED_MODE_RETRY_MS replaces each of them (tests shorten them). */
function retryWaitMs(i: number): number {
  const set = process.env.WALNUT_HOST_SAVED_MODE_RETRY_MS
  const n = set ? Number(set) : NaN
  return Number.isFinite(n) && n >= 0 ? n : RETRY_WAITS_MS[i]!
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * The host has the session of a start that had a saved mode. One the start did not carry is told
 * to the host now, as a change made a moment later is: the host keeps it on its row and tells its
 * CLI, and the task's slots follow here. Never over a later pick, which took the mark with it
 * (host-judged-mode.ts tellSavedModeOnHost); a later pick that changed nothing gives the mark
 * back, and the saved mode is told after all.
 *
 * A tell the host did not take is tried again while the mark stands (RETRY_WAITS_MS): telling a
 * host the mode it already runs changes nothing, so a try whose answer was lost is safe to repeat.
 * After the last try it is given up (savedModeNotKept). This server runs no CLI of the session, so
 * the mark has no other reader: it goes when the host took the mode, and when the tell is given up.
 * A session taken back meanwhile keeps it: it is this server's again, and its next start tells its CLI.
 */
export async function tellHostSavedMode(seed: string, sid: string, host: string, saved: SavedSeedMode, launch: string | undefined): Promise<void> {
  const modes = await import('../core/sessions/host-judged-mode.js')
  // The start carried it, or named it already: the mark has done its work.
  if (saved.goes !== 'after') { modes.dropSavedMode(seed); return }
  const { getSessionByClaudeId } = await sessionPort().records.loadTracker()
  const named = launch && VALID_SESSION_MODE_IDS.has(launch) ? launch as SessionMode : undefined
  const said = { sessionId: sid, host, launchMode: launch, mode: saved.mode }
  /** A try whose outcome is not known (an answer that did not come): the host may run the saved mode. */
  let unsure = false
  let why = ''
  for (let failed = 0; ;) {
    // The mark and the row are the seed's.
    if (sid !== seed) { why = `the host answered under another id (${sid})`; break }
    const row = await getSessionByClaudeId(sid).catch(() => null)
    if (!row) {
      modes.dropSavedMode(seed)
      log.session.info('host start: a mode saved before the hand-over was not told, this server has no row of the session any more', said)
      return
    }
    let told: Awaited<ReturnType<typeof modes.tellSavedModeOnHost>> | null = null
    try {
      // The slots move from the mode the session was linked by (leader-tasks.ts noteHostSessionStarted):
      // the one its start named, whatever this server's copy of its row says by now, else that copy's.
      told = await modes.tellSavedModeOnHost({ ...row, mode: named ?? row.mode }, sid, saved.mode)
    } catch (err) {
      why = errText(err)
      if (!modes.modeChangedNothing(err)) unsure = true
    }
    if (told === 'told') {
      log.session.info('host start: a mode saved before the hand-over was told to the host once it had the session', { ...said, tries: failed + 1 })
      return
    }
    if (told === 'taken-back') {
      log.session.info('host start: a mode saved before the hand-over was not told, the session is this server\'s again and its next start tells its CLI', said)
      return
    }
    if (told === 'superseded') {
      // A mode picked since took the mark. One that changed nothing on the host gives it back
      // (changeModeOnHost), which is known once every change in line has ended.
      await modes.modeChangesSettled(sid)
      if (modeIsUntold(seed)) continue
      log.session.info('host start: a mode saved before the hand-over was not told, a later one was picked', said)
      return
    }
    if (failed >= RETRY_WAITS_MS.length) break
    const waitMs = retryWaitMs(failed++)
    log.session.info('host start: the host did not take a mode saved before the hand-over; it is told again', { ...said, tries: failed, waitMs, error: why })
    await new Promise<void>((resolve) => { const t = setTimeout(resolve, waitMs); t.unref?.() })
  }
  await savedModeNotKept(seed, sid, host, saved, named, { unsure, why })
}

/**
 * The host did not take a saved mode, try after try: given up. The mark goes, this server's row
 * goes back to the mode the session started in when it still says the saved one (the host's own
 * row says the same once it comes; only when every try surely changed nothing, and the start named
 * its mode), and Walnut Health says it once: the person picked a mode, was answered that it was
 * saved, and the session runs in another.
 */
async function savedModeNotKept(seed: string, sid: string, host: string, saved: SavedSeedMode, named: SessionMode | undefined, o: { unsure: boolean; why: string }): Promise<void> {
  (await import('../core/sessions/host-judged-mode.js')).dropSavedMode(seed)
  if (named && !o.unsure && sid === seed) {
    try {
      const tracker = await sessionPort().records.loadTracker()
      const { judgedByHost, writingAsHost } = await import('../core/sessions/session-row-owner.js')
      // As the host's writer: the mode of a session its host runs is the host's field (ownedPartOf).
      const back = await writingAsHost(() => tracker.updateSessionRecordConditionally(
        sid, { mode: named }, (row) => judgedByHost(row) && row.mode === saved.mode, { preserveLastActiveAt: true, judgeStub: true },
      ))
      if (back) tracker.emitSessionStatusChanged(back, {}, ['*'])
    } catch (err) {
      log.session.warn('host start: this server\'s row was not put back to the mode the session started in; its host\'s row brings it', { sessionId: sid, host, error: errText(err) })
    }
  }
  log.session.warn('host start: a mode saved before the hand-over was not taken by the host; given up, and said in Walnut Health', {
    sessionId: sid, host, launchMode: named, mode: saved.mode, unsure: o.unsure, error: o.why,
  })
  const label = await hostLabel(host)
  const picked = SESSION_MODE_LABELS[saved.mode] ?? saved.mode
  const began = named ? `${SESSION_MODE_LABELS[named] ?? named}, the mode it started in` : 'the mode it started in'
  const tries = RETRY_WAITS_MS.length + 1
  await raiseHealthItem({
    kind: 'operation-error', severity: 'warning', category: 'Sessions', host, sessionId: sid,
    title: 'A session did not take the mode picked while it was starting',
    body: o.unsure
      ? `${picked} was picked for this session while it was still starting on ${label}. That host did not confirm the change in ${tries} tries, so the session may still run in ${began}. Open the session to see its mode, and pick again if it is not the one you want.`
      : `${picked} was picked for this session while it was still starting on ${label}. That host did not take the change in ${tries} tries, so the session runs in ${began}. Pick the mode again in the session to change it.`,
    ...(o.why ? { detail: o.why } : {}),
    dedupKey: `host-saved-mode-not-kept:${sid}`,
  }, 'host-saved-mode', { once: true })
}
