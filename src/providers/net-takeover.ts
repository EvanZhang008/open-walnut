/**
 * The first start of a daemon's network (net-core.ts start()), before it starts a walnut-net of its
 * own: what runs on its control socket is taken over, ended or waited for (net-adopt.ts judges it).
 *
 *   on (net_survives_restart): the walnut-net a previous daemon left running is taken over when it
 *   is the one this daemon would start (or, while this version downloads, the older download it would
 *   run meanwhile); otherwise one on a lease is asked to stop, any other is waited for.
 *   off: only a walnut-net on a lease (only a daemon with it on starts one, and only such a one writes
 *   running.json) is asked to stop, so turning it off never leaves the network waiting out the lease.
 *
 * A daemon stopping while it looks leaves what runs alone: its lease ends it, or the next daemon
 * takes it. Bundled with net-core.ts into the binary daemon and its net-core.cjs sidecar.
 */
import { netControlCall } from './net-control.js'
import { adoptNet, clearRunning, judgeRunning, netHello, type AdoptedNet, type AdoptIo, type NetFound, type ProcStart } from './net-adopt.js'

export interface TakeOverDeps {
  control: string
  stateDir: string
  io: AdoptIo
  holdMs: number
  silentEndMs: number
  survives: boolean
  bin: string | null
  previousBin: () => string | null
  stopping: () => boolean
  hasConfig: () => boolean
  identity: () => Promise<string>
  /** Each hold of the one taken over (the log's rotation). */
  onTick: () => void
  /** Make it the supervisor's child: ready on it, its exit watched. */
  install: (proc: AdoptedNet, found: Extract<NetFound, { kind: 'adopt' }>, endpointId: string) => void
  /** It runs the older download: this version is fetched, then replaces it. */
  fetchNew: () => void
  /** One still answers after the wait: a start now would be refused, so the backoff tries again. */
  backoff: () => void
  /** One SIGKILLed that keeps its pid (held in the kernel): the next starts beside it; watched until gone. */
  linger: (pid: number, start: ProcStart) => void
  log: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void
}

export async function takeOverRunning(t: TakeOverDeps): Promise<void> {
  const { control, io } = t
  let found: NetFound
  try {
    if (t.survives) found = await judgeRunning({ control, stateDir: t.stateDir, bin: t.bin, previousBin: t.bin ? null : t.previousBin(), io })
    else {
      const h = await netHello(control)
      const start = h && h !== 'old' && h.leased && h.pid > 1 ? await io.startOf(h.pid) : null
      found = h && h !== 'old' && h.leased ? { kind: 'replace', why: 'net_survives_restart is off', stop: true, pid: start ? h.pid : null, start } : { kind: 'none' }
    }
  } catch (err) {
    found = { kind: 'replace', why: (err as Error).message, stop: false, pid: null, start: null }
  }
  if (t.stopping()) return
  if (found.kind === 'adopt' && t.hasConfig()) {
    try {
      const me = await t.identity()
      // Held again just before: one that no longer answers is not taken over.
      const held = await netControlCall(control, { op: 'hold' }, 3_000)
      if (held.ok !== true) throw new Error('it did not take a hold')
      if (t.stopping()) return
      t.install(adoptNet({ control, pid: found.hello.pid, start: found.start, holdMs: t.holdMs, silentEndMs: t.silentEndMs, io, onTick: t.onTick }), found, me)
      if (found.previous) t.fetchNew()
      return
    } catch (err) {
      if (t.stopping()) return
      t.log('warn', 'walnut-net: could not take over the one running', { error: (err as Error).message })
      found = { kind: 'replace', why: 'it could not be taken over', stop: true, pid: found.hello.pid, start: found.start }
    }
  }
  if (found.kind === 'none') return
  const replace = found.kind === 'replace' ? found : { kind: 'replace' as const, why: 'this host has no network config', stop: true, pid: found.hello.pid, start: found.start }
  t.log('info', 'walnut-net: the one running is not taken over', { why: replace.why })
  if (!(await clearRunning(replace, control, io, t.stopping, t.linger)) && !t.stopping()) {
    t.log('warn', 'walnut-net: the one running did not go; starting a new one after the backoff')
    t.backoff()
  }
}
