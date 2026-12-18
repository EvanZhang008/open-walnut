/**
 * How the supervisor (net-core.ts) ends a walnut-net, and what follows when one outlives its SIGKILL.
 *
 * 2026-12-17 23:53Z, after a Mac wake: a walnut-net that stopped answering was ended (SIGTERM, then
 * SIGKILL 0.2 s later, both sent after the start check) and kept its pid 49 s more: its sockets, all
 * diverted through a content filter's network extension, were closed only as it finally exited. The
 * supervisor told its exit only once its pid was gone, so the next walnut-net started 49 s late and
 * every host link waited. A process held in the kernel like that runs no code again, so it can never
 * answer again: one that keeps its pid STUCK_AFTER_KILL_MS after a SIGKILL that was sent is told
 * 'stuck', the next one starts beside it (net-core.ts watchExit), and its pid is watched here until
 * it is gone, only to say so in the log.
 *
 * Self-contained apart from net-adopt.ts: bundled with net-core.ts into the binary daemon and its
 * net-core.cjs sidecar.
 */
import type { ChildProcess } from 'node:child_process'
import { isAdoptedNet, stillThere, STUCK_AFTER_KILL_MS, type AdoptIo, type ProcStart } from './net-adopt.js'

/** How often one that outlived its SIGKILL is looked at until its pid is gone. */
export const LINGER_LOOK_MS = 1_000
/**
 * How long it is looked at, at most. A pid that never goes (a zombie in a container with no init to
 * reap it reads as there) is no longer watched past this.
 */
export const LINGER_MAX_MS = 10 * 60_000

/**
 * End a child: SIGTERM, then SIGKILL after 3 s. `waitExit` waits for its exit (or its 'stuck'), else
 * only for the kill. A child this server started is told 'stuck' here, STUCK_AFTER_KILL_MS after a
 * SIGKILL that was sent if it has not exited; one taken over tells its own (net-adopt.ts adoptNet).
 */
export function endChild(proc: ChildProcess, waitExit: boolean): Promise<void> {
  return new Promise<void>((resolve) => {
    let stuckTimer: ReturnType<typeof setTimeout> | null = null
    const done = () => {
      clearTimeout(kill)
      if (stuckTimer) clearTimeout(stuckTimer)
      proc.removeListener('exit', done)
      proc.removeListener('stuck', done)
      resolve()
    }
    const kill = setTimeout(() => {
      let sent = false
      try { sent = proc.kill('SIGKILL') } catch { /* gone */ }
      if (sent && !isAdoptedNet(proc)) {
        stuckTimer = setTimeout(() => { if (proc.exitCode == null && proc.signalCode == null) proc.emit('stuck') }, STUCK_AFTER_KILL_MS)
        stuckTimer.unref?.()
      }
      if (!waitExit) resolve()
    }, 3_000)
    proc.once('exit', done)
    proc.once('stuck', done)
    try { proc.kill('SIGTERM') } catch { done() }
  })
}

/**
 * The walnut-nets that outlived their SIGKILL and are not children of this server (one taken over,
 * one not taken over at the start): each pid is looked at every LINGER_LOOK_MS, after the start check,
 * until it is gone (logged) or LINGER_MAX_MS passed. A child this server started needs none: its exit
 * comes as its parent's (net-core.ts watchExit).
 */
export function createLingering(io: AdoptIo, log: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void) {
  const stops = new Set<() => void>()
  return {
    watch(pid: number, start: ProcStart): void {
      const since = Date.now()
      let timer: ReturnType<typeof setTimeout> | null = null
      let stopped = false
      const stop = () => { stopped = true; stops.delete(stop); if (timer) clearTimeout(timer) }
      const look = async () => {
        if (stopped) return
        const there = await stillThere(io, pid, start).catch(() => true)
        if (stopped) return
        const afterMs = Date.now() - since + STUCK_AFTER_KILL_MS
        if (!there) { stop(); log('info', 'walnut-net that did not exit after SIGKILL has now exited', { pid, afterKillMs: afterMs }); return }
        if (Date.now() - since > LINGER_MAX_MS) { stop(); log('warn', 'walnut-net that did not exit after SIGKILL is still there; no longer watched', { pid, afterKillMs: afterMs }); return }
        timer = setTimeout(() => { void look() }, LINGER_LOOK_MS)
        timer.unref?.()
      }
      stops.add(stop)
      timer = setTimeout(() => { void look() }, LINGER_LOOK_MS)
      timer.unref?.()
    },
    /** This supervisor stops: none is watched any more. */
    stopAll(): void {
      for (const stop of [...stops]) stop()
    },
  }
}
