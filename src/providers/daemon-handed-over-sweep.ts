/**
 * No process works in a data home a leader switch handed over (lib/leader-home-gate.ts): the spawn guard refuses every
 * start there, and the switch's stop or the taken-over stop (core/leader/switch/home-sessions.ts) ends what ran. What
 * neither reached is ended here, by this host's runtime, the owner of the processes (the server never signals one): a
 * CLI or ACP worker that outlived its server (killed, crashed, or gone while cut off, then taken over) and that this
 * daemon adopted at its start, or kept (a daemon program of its own outlives its server).
 *
 * Only a home whose marker reads cleanly as 'handed-over' (a planned switch committed, or the home found taken over):
 * never one a switch is moving ('switching': that switch's own stop orders its sessions), and never on a torn marker.
 * Each process is stopped as the switch's stop does (cron supervision off, SIGINT then SIGTERM, never a force kill);
 * a stop that fails is logged and tried at the next sweep. A host where no home was ever marked reads, per live
 * session, the folders above its working folder and nothing else.
 */
import type { DaemonLog } from './daemon-module-deps.js'

export interface HandedOverSweepDeps {
  /** The live sessions this daemon holds: a CLI of its registry or an ACP worker, with its working folder. */
  live: () => Array<{ sid: string; kind: 'claude' | 'acp'; cwd: string; pid: number | null }>
  /** The data home at `cwd` or above it whose marker reads cleanly as handed over, or null. */
  handedOverAt: (cwd: string) => Promise<{ home: string; to?: string; switchId: string } | null>
  /**
   * The daemon's own stop of one (daemon-session-stop.ts stopInHandedOverHome): only the process seen (`pid`), while
   * `stillMarked` says the home is still handed over; `left` when it was not stopped and nothing is wrong.
   */
  stop: (sid: string, kind: 'claude' | 'acp', pid: number | null, stillMarked: () => Promise<boolean>) => Promise<{ ok: boolean; left?: boolean; detail: string }>
  /** The daemon is closing: no pass starts, and one in flight stops no more sessions. */
  closed?: () => boolean
  logMsg: DaemonLog
}

export function createHandedOverSweep(deps: HandedOverSweepDeps): { sweep: () => Promise<number> } {
  let running: Promise<number> | null = null
  async function once(): Promise<number> {
    let stopped = 0
    // One read per working folder per sweep (several sessions often share the home).
    const marks = new Map<string, Promise<Awaited<ReturnType<HandedOverSweepDeps['handedOverAt']>>>>()
    for (const s of deps.live()) {
      if (deps.closed?.()) break
      if (!s.cwd) continue
      let mark = marks.get(s.cwd)
      if (!mark) { mark = deps.handedOverAt(s.cwd).catch(() => null); marks.set(s.cwd, mark) }
      const at = await mark
      if (!at) continue
      deps.logMsg('warn', 'handed-over home: a session still works in a data home handed over to another machine; this runtime ends it', {
        sid: s.sid, kind: s.kind, pid: s.pid, cwd: s.cwd, home: at.home, to: at.to ?? null, switchId: at.switchId,
      })
      const stillMarked = async () => (await deps.handedOverAt(s.cwd).catch(() => null))?.home === at.home
      const r: { ok: boolean; left?: boolean; detail: string } = await deps.stop(s.sid, s.kind, s.pid, stillMarked).catch((error: unknown) => ({ ok: false, detail: error instanceof Error ? error.message : String(error) }))
      if (r.ok) stopped++
      const msg = r.ok ? 'handed-over home: the session is ended' : r.left ? 'handed-over home: the session is left as it is' : 'handed-over home: the session could not be ended; the next sweep tries again'
      deps.logMsg(r.ok || r.left ? 'info' : 'warn', msg, { sid: s.sid, kind: s.kind, home: at.home, detail: r.detail })
    }
    return stopped
  }
  return {
    /** One pass; a pass already running is joined, never doubled. Resolves to how many were ended. */
    sweep: () => (running ??= once().finally(() => { running = null })),
  }
}
