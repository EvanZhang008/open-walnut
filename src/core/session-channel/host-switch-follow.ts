/**
 * Whether a host replica's session side (host-boot.ts startHostSessions) runs: it follows the switch
 * (switch.ts hostRunsSessionsAnyNow) on this host's config copy, or, on a host that keeps no copy,
 * the leader switch's word in this service's own settings (switch.ts serviceSaysDialLeaderDoor: the
 * old leader's machine after a switch, which reaches its new leader only by dialing its door).
 * Started by the web server (server.ts) only where the side can run (host-boot.ts hostCanRunSessions).
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import type { StartHostSessionsOptions } from './host-boot.js'

type Say = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

/**
 * Has this host run sessions of its own for this Walnut (its fact log exists)? The log lives under
 * this host's own home, `session-channel/` (home manifest: session-channel, a machine's place).
 */
export function hostRanSessions(walnutId: string, stateDir: string = WALNUT_HOME): boolean {
  if (!walnutId) return false
  return fs.existsSync(path.join(stateDir, 'session-channel', `facts-${walnutId}.ndjson`))
}

/**
 * The session side follows the switch: started now when the switch is on for any host (or the
 * switch's word says so, with no copy here) or this host ran sessions before (its fact log, so the
 * sessions it ran keep reporting after the switch went off; not on a host with no copy, where the
 * switch's word alone decides), and else started, with no restart, after
 * the first copy round, or the first view of this service's settings, that turns it on. Once up it
 * stays up when the switch goes off again: a new start answers host_runs_sessions_off
 * (host-routes.ts), and the door and companion dialers do not dial again once their link drops
 * (host-dialer.ts, companion-dialer.ts); the sessions it runs, its fact log and the leader's own link
 * to its channel go on. Returns the stop of the following.
 */
export async function followHostSwitch(o: StartHostSessionsOptions): Promise<() => Promise<void>> {
  const say = o.log ?? (() => {})
  const [{ hostRunsSessionsAnyNow, onServiceWordChanged, serviceWordDecides }, { onConfigCopyChanged }, boot] = await Promise.all([
    import('./switch.js'), import('../replication/kinds/config.js'), import('./host-boot.js'),
  ])
  return followSwitch({
    // Off until the leader's first config copy (switch.ts configNow): a host does not start its
    // session side on the registry default before it knows whether its leader turned it off. On a
    // host the switch's word alone decides (no copy), the fact log keeps nothing on: a word withdrawn
    // stays withdrawn at the next start.
    isOn: async () => {
      if (await hostRunsSessionsAnyNow().catch(() => false)) return true
      if (await serviceWordDecides().catch(() => false)) return false
      return hostRanSessions(o.walnutId, o.stateDir)
    },
    isUp: () => boot.hostSessionsRunning() !== null,
    start: async () => { await boot.startHostSessions(o) },
    stop: boot.stopHostSessions,
    onChange: (fn) => {
      const offCopy = onConfigCopyChanged(fn)
      const offWord = onServiceWordChanged(fn)
      return () => { offCopy(); offWord() }
    },
    log: say,
  })
}

/**
 * The following itself (followHostSwitch), over seams for tests: look now, and at every change
 * until up. A change heard while a look runs is looked at again once that look ends, so a word that
 * came after the look read the switch is never missed until some later change. Its stop waits for
 * a start still in flight and then stops what it brought up, so a stop of the server during a late
 * start leaves no dialer or timer running (review round 1, N1).
 */
export async function followSwitch(d: {
  isOn(): Promise<boolean>
  isUp(): boolean
  start(): Promise<void>
  stop(): Promise<void>
  onChange(fn: () => void): () => void
  log?: Say
}): Promise<() => Promise<void>> {
  let starting: Promise<void> | null = null
  let again = false
  let looks = 0
  let stopped = false
  let startedHere = false
  const look = (): Promise<void> => {
    if (stopped || d.isUp()) return Promise.resolve()
    if (starting) { again = true; return starting }
    const id = ++looks
    const done = (): void => { if (looks === id) starting = null }
    starting = (async () => {
      try {
        for (;;) {
          again = false
          const on = await d.isOn()
          if (stopped || d.isUp()) return
          if (on) { await d.start(); startedHere = d.isUp(); return }
          // Cleared here, in the same step that decides whether to look again: a change heard after
          // this point starts a look of its own, never one on a look that already ended.
          if (!again) { done(); return }
        }
      } catch (err) {
        d.log?.('warn', 'host sessions: not started; the leader runs this host\'s sessions as before', { error: err instanceof Error ? err.message : String(err) })
      } finally {
        done()
      }
    })()
    return starting
  }
  await look()
  let off: (() => void) | null = null
  if (!d.isUp()) off = d.onChange(() => { void look().then(() => { if (d.isUp()) { off?.(); off = null } }) })
  return async () => {
    stopped = true
    off?.(); off = null
    const inFlight = starting
    if (inFlight) await inFlight
    // A start that finished after the stop began: what it brought up goes too.
    if (startedHere && d.isUp()) await d.stop()
  }
}

/**
 * Where the session side cannot run (a plain host server, with a daemon program beside it and no
 * runtime in its own process: host-boot.ts hostCanRunSessions), the switch's word to dial is said
 * once in the log, so a person reading it knows why the old machine does not dial its new leader.
 */
export async function sayWhenToldWithoutSessionSide(say: Say): Promise<void> {
  const { serviceSaysDialLeaderDoor, onServiceWordChanged } = await import('./switch.js')
  let said = false
  const look = (): void => {
    if (said || !serviceSaysDialLeaderDoor()) return
    said = true
    off()
    say('warn', 'host sessions: the leader switch asked this service to dial the new leader\'s door, but it holds no session runtime of its own (a separate session program runs beside it), so it runs no session side and does not dial; run this machine\'s Walnut as its one service for that')
  }
  const off = onServiceWordChanged(look)
  look()
}
