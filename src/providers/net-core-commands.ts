/**
 * The daemon's `net.*` commands on the walnut-net its supervisor runs (net-core.ts): the config the
 * server sends (`net.configure`, one at a time), its status, a forward, a probe, the network-change
 * cue, invites and a join. The supervisor owns the process (its start, end, restart and takeover);
 * this half only reads its state through `NetCore` and asks it to start or stop.
 *
 * Bundled with net-core.ts into the binary daemon and its net-core.cjs sidecar.
 */
import fs from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { nothingListens } from '../lib/nothing-listens.js'
import { netConfigFileText, parseNetConfig, type NetConfigureRequest } from './net-config-core.js'
import {
  endpointArg, inviteList, JOIN_PROTOCOL, joinRequest, NETWORK_CHANGE_PROTOCOL, NetConfigRefused, netControlCall,
  OLD_NET, OLD_NET_RELAY, OLD_NET_RELAY_RETRY, writeFileAtomic, type JoinAsk, type NetStatus,
} from './net-control.js'

/** What the commands read of the supervisor, and ask of it. */
export interface NetCore {
  readonly configFile: string
  readonly goodFile: string
  readonly keyFile: string
  readonly portFile: string
  readonly control: string
  readonly child: ChildProcess | null
  readonly ready: boolean
  readonly protocol: number
  readonly id: string | null
  readonly restarts: number
  readonly lastExit: NetStatus['lastExit']
  /** The child runs on a lease; `adopted`: a previous daemon started it. */
  readonly leased: boolean
  readonly adopted: boolean
  lastError: string | null
  /** The last start rolled the config back to the last one that came up. */
  rolledBack: boolean
  /** The look at what runs before the first start, while it lasts. */
  readonly taking: Promise<void> | null
  bin(): string | null
  previousBin(): string | null
  haveBin(): Promise<string>
  readText(file: string): string | null
  ensureState(): void
  identity(): Promise<string>
  waitReady(timeoutMs: number): Promise<boolean>
  catchUp(): Promise<void>
  stopChild(): Promise<void>
  spawnChild(): void
  /** A start asked for now: the backoff starts over. */
  startFresh(): void
  /** The leader's word on net_survives_restart (net.configure `survivesRestart`). */
  chooseSurvives(on: boolean): void
  /** Look at the running walnut-net now rather than at the next hold (its end is then told at once). */
  lookNow?(): void
  /** The running walnut-net did not answer the look after a signal: end it and start the next one now (net-core.ts). */
  endHung?(): void
}

/**
 * How long the look after a wake or a network change waits for walnut-net's answer before it reads
 * as hung. 2026-12-16 18:22Z: walnut-net hung during a sleep's dark wakes; after the full wake the hold
 * needed two misses 5 s apart (and a `stop` that got no answer) to end it, so links came back 19 s
 * after the wake. One miss after a signal now ends it.
 */
export const SIGNAL_LOOK_MS = 3_000
/** How long `net.recheck` waits for the walnut-net started in place of a hung one. */
export const HUNG_RESTART_WAIT_MS = 10_000

/**
 * How long a request waits for walnut-net when its control socket is gone or not listening: walnut-net
 * ended (its lease ran out as this machine woke, or it was ended as hung) and the supervisor starts it
 * again. 2026-12-15 06:29Z: walnut-net's lease ran out 0.4 s after a wake from a 77-minute sleep, and
 * every forward for 7 s failed with ENOENT on ctl.sock (each a host read as offline) until the next
 * hold tick saw it gone; the new one was ready 3 s later.
 */
export const CONTROL_GONE_WAIT_MS = 10_000
const CONTROL_GONE_POLL_MS = 250

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.() })

type Joined = { joined: boolean; name?: string; error?: string }

export function createNetCommands(c: NetCore) {
  let configChain: Promise<unknown> = Promise.resolve()

  async function call(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!c.ready && !(await c.waitReady(10_000))) throw new Error(c.lastError ?? 'walnut-net is not running on this host')
    const res = await callWhileItRestarts(req)
    if (res.ok !== true) throw new Error(typeof res.error === 'string' ? res.error : 'walnut-net refused')
    return res
  }

  /**
   * One request, waited through walnut-net's restart (CONTROL_GONE_WAIT_MS): its socket gone, the
   * supervisor is asked to look now and the request goes again once the next one is ready.
   */
  async function callWhileItRestarts(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const until = Date.now() + CONTROL_GONE_WAIT_MS
    for (;;) {
      try {
        return await netControlCall(c.control, req)
      } catch (err) {
        if (!nothingListens(err) || Date.now() >= until) throw err
        c.lookNow?.()
        await pause(CONTROL_GONE_POLL_MS)
        if (!c.ready && !(await c.waitReady(Math.max(1, until - Date.now())))) throw err
      }
    }
  }

  async function applyConfig(req: NetConfigureRequest): Promise<{ endpointId: string; running: boolean }> {
    if (c.taking) await c.taking
    // The leader's word on net_survives_restart (capability net-adopt-v1): kept for this daemon's
    // next shutdown and the next daemon's start; the walnut-net running now is not restarted for it.
    if (typeof req.survivesRestart === 'boolean') c.chooseSurvives(req.survivesRestart)
    if (req.enabled === false) {
      // The config first: the server's link to this daemon may ride the child it stops.
      try { fs.rmSync(c.configFile, { force: true }) } catch { /* gone */ }
      try { fs.rmSync(c.goodFile, { force: true }) } catch { /* gone */ }
      await c.stopChild()
      return { endpointId: await c.identity(), running: false }
    }
    const parsed = parseNetConfig(req)
    // An older walnut-net reads no relay mode and would run with no relay at all. A host with
    // none at all fetches this version before it starts (a new machine joining waits for it);
    // one running, or starting, an older one is checked by the protocol it reports.
    if (parsed.relayMode && c.child) {
      if (!c.ready) await c.waitReady(15_000)
      // The protocol its ready line gave: an older download run while this one downloads may
      // well have relay modes (0.2.0 and on); only one without them is refused, and one that
      // has not said yet is not taken on trust. One that exited meanwhile starts below.
      if (c.child && !c.ready) throw new Error(`walnut-net is still starting on this host; try again in a minute${c.lastError ? ` (${c.lastError})` : ''}`)
      if (c.child && c.protocol < JOIN_PROTOCOL) throw new Error(OLD_NET_RELAY)
    }
    if (parsed.relayMode && !c.child && !c.bin() && !c.previousBin()) await c.haveBin()
    const firstStart = !c.child
    const before = c.readText(c.configFile)
    c.ensureState()
    const me = await c.identity()
    const text = netConfigFileText(parsed, { self: me, keyFile: c.keyFile, portFile: c.portFile, control: c.control })
    if (c.readText(c.configFile) !== text) writeFileAtomic(c.configFile, text)
    c.rolledBack = false
    if (!c.child) {
      c.startFresh()
    } else if (await c.waitReady(15_000)) {
      // Running: it reads the new text now. A child still starting reads it once ready.
      try {
        await c.catchUp()
      } catch (err) {
        if (err instanceof NetConfigRefused) throw new Error(`walnut-net refused the config: ${err.message}`)
        // No answer: the file holds the new text and the next configure, or the next
        // start, applies it (applied still names the old one).
        throw new Error(`walnut-net did not take the new config yet: ${(err as Error).message}`)
      }
    }
    const ok = await c.waitReady(15_000)
    if (!ok && c.rolledBack) throw new Error(c.lastError ?? 'walnut-net did not start on this config')
    if (ok && firstStart && parsed.relayMode && c.protocol < JOIN_PROTOCOL) {
      // It started an older one (an older download while this version downloads, or a build
      // with no version in its name), which ignored the mode: what ran before goes back.
      const downloading = !c.bin()
      await c.stopChild()
      if (before !== null) { writeFileAtomic(c.configFile, before); c.spawnChild() } else fs.rmSync(c.configFile, { force: true })
      throw new Error(downloading ? OLD_NET_RELAY_RETRY : OLD_NET_RELAY)
    }
    return { endpointId: me, running: ok }
  }

  return {
    async status(): Promise<NetStatus> {
      const enabled = fs.existsSync(c.configFile)
      if (!c.id && (c.bin() ?? c.previousBin()) && fs.existsSync(c.keyFile)) { try { await c.identity() } catch { /* reported below */ } }
      // Read after the awaits above: `running` and `node` describe the same moment.
      let node: Record<string, unknown> | null = null
      if (c.ready) {
        try { node = await netControlCall(c.control, { op: 'status' }, 5_000) } catch (err) { c.lastError = (err as Error).message }
      }
      return {
        available: !!(c.bin() ?? c.previousBin()), enabled, running: !!c.child && c.ready, pid: c.child?.pid ?? null, endpointId: c.id, restarts: c.restarts,
        lastExit: c.lastExit, lastError: c.lastError, node, ...(c.ready ? { protocol: c.protocol } : {}), ...(c.leased ? { leased: c.leased, adopted: c.adopted } : {}),
      }
    },

    /** Write the config the server sent and (re)start walnut-net; `enabled: false` stops and removes it. One at a time. */
    configure(req: NetConfigureRequest): Promise<{ endpointId: string; running: boolean }> {
      const run = configChain.then(() => applyConfig(req), () => applyConfig(req))
      configChain = run.catch(() => {})
      return run
    },

    async forward(req: { to?: unknown }): Promise<{ port: number }> {
      const res = await call({ op: 'forward', to: endpointArg(req.to) })
      return { port: Number(res.port) }
    },

    async probe(req: { to?: unknown }): Promise<Record<string, unknown>> {
      const res = await call({ op: 'probe', to: endpointArg(req.to) })
      return (res.link ?? {}) as Record<string, unknown>
    },

    /**
     * `net.recheck`: this machine woke or its network changed (the server's signal, host-wake-signal.ts).
     * walnut-net is asked at once, with a short deadline (SIGNAL_LOOK_MS): on a network change the ask
     * is `network-change` (protocol 4 on: it looks at the network again and dials every member fresh,
     * instead of riding a path that is gone until QUIC's 30 s idle timeout); on a wake (`wake: true`,
     * capability net-wake-check-v1) or with an older walnut-net, `status`, a look only. Gone or cut:
     * the supervisor looks now, so its end is told at once. No answer in time: it is hung, so it is
     * ended and the next one started now (endHung), and the answer waits for that one (`restarted`).
     * Never waits for a walnut-net that is not up.
     */
    async networkChange(req: { wake?: unknown } = {}): Promise<{ sent: boolean; refreshed?: number; why?: string; restarted?: boolean; ready?: boolean }> {
      if (!c.child || !c.ready) return { sent: false, why: 'walnut-net is not running' }
      const cue = req.wake !== true && c.protocol >= NETWORK_CHANGE_PROTOCOL
      let res: Record<string, unknown>
      try {
        res = await netControlCall(c.control, { op: cue ? 'network-change' : 'status' }, SIGNAL_LOOK_MS)
      } catch (err) {
        if ((err as { code?: unknown }).code !== 'ETIMEDOUT' || !c.endHung) { c.lookNow?.(); throw err }
        c.endHung()
        return { sent: false, why: 'walnut-net did not answer, so it was started again', restarted: true, ready: await c.waitReady(HUNG_RESTART_WAIT_MS) }
      }
      if (req.wake === true) return { sent: false, why: 'a wake: walnut-net answered' }
      if (!cue) return { sent: false, why: 'walnut-net is older than the network-change op' }
      if (res.ok !== true) throw new Error(typeof res.error === 'string' ? res.error : 'walnut-net refused')
      return { sent: true, refreshed: typeof res.refreshed === 'number' ? res.refreshed : 0 }
    },

    /**
     * The invites walnut-net checks joins against (a Mac with no companion): replaces the
     * pending set. Only a hash of each code ever reaches walnut-net.
     */
    async invites(req: { invites?: unknown }): Promise<{ ok: true }> {
      const invites = inviteList(req.invites)
      if (!c.ready && !(await c.waitReady(10_000))) throw new Error(c.lastError ?? 'walnut-net is not running on this host')
      if (c.protocol < JOIN_PROTOCOL) throw new Error(OLD_NET)
      await call({ op: 'invites', invites })
      return { ok: true }
    },

    /**
     * On a new machine: let the Mac at `to` in on the ticket's relay (`relayMode`), ask it
     * to take this machine in with the code from its invite, and on a refusal put back the
     * network this machine had (none: off), so a second paste of the same command never
     * cuts off a machine that joined. Without `relayMode` it asks over the network as it
     * runs. `joined`, not `ok`: the daemon's reply already has an `ok` of its own.
     */
    async join(req: JoinAsk): Promise<Joined> {
      const { to, control: joinControl, relayMode } = joinRequest(req)
      const ask = async (): Promise<Joined> => {
        if (!c.ready && !(await c.waitReady(10_000))) throw new Error(c.lastError ?? 'walnut-net is not running on this host')
        if (c.protocol < JOIN_PROTOCOL) throw new Error(OLD_NET)
        const res = await netControlCall(c.control, joinControl, 40_000)
        if (res.ok === true) return { joined: true, name: typeof res.name === 'string' ? res.name : '' }
        return { joined: false, error: typeof res.error === 'string' ? res.error : 'refused' }
      }
      if (relayMode === undefined) return ask()
      const mode = relayMode
      // One at a time with every configure: nothing changes the network halfway through.
      const run = configChain.then(async () => {
        const before = c.readText(c.configFile)
        let res: Joined | null = null
        try {
          await applyConfig({ relayMode: mode, members: [{ id: to, name: 'Mac', accept: true }] })
          res = await ask()
          return res
        } finally {
          // No answer on a machine that had no network: kept, so a Mac that took it in but whose
          // answer was lost still reaches it, and the same command can be run again.
          if (!res?.joined && !(res?.error === 'no_answer' && before === null)) {
            let previous: NetConfigureRequest | null = null
            try { previous = before ? JSON.parse(before) as NetConfigureRequest : null } catch { /* unreadable: off */ }
            await applyConfig(previous ?? { enabled: false }).catch((err: Error) => { c.lastError = `could not put back the network after a refused join: ${err.message}` })
          }
        }
      })
      configChain = run.catch(() => {})
      return run
    },
  }
}
