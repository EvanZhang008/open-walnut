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
import { awakeMs, NET_SILENT_END_MS } from './net-adopt.js'
import { netConfigFileText, netConfigTextHash, parseNetConfig, type NetConfigureRequest } from './net-config-core.js'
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
  /** How long no answer means hung with the machine awake (NET_SILENT_END_MS). */
  readonly silentEndMs?: number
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
  /** When the running child started (supervisor clock), and that clock. */
  readonly startedAt?: number
  now?(): number
  /** `proc` did not answer two looks after a signal: end it if it is still the child (net-core.ts); whether it was. */
  endHung?(proc: ChildProcess): boolean
}

/**
 * The look after a wake or a network change (`net.recheck`). 2026-12-16 18:22Z: walnut-net hung during
 * a sleep's dark wakes; after the full wake the hold needed two misses 5 s apart and a `stop` that got
 * no answer to end it, so links came back 19 s after the wake. Now the signal looks at once, and two
 * looks with no answer end it. The first is the network-change cue itself (SIGNAL_LOOK_MS; it waits
 * for iroh's own network check, so a miss alone proves nothing) or, after a wake, a `hello`; the second
 * is always a `hello`, which takes no lock in walnut-net (HUNG_HELLO_MS). After a network change, or
 * a wake with no sleep seen behind it, its links may still be up, so the hellos go on until it has answered
 * nothing for NET_SILENT_END_MS (net-adopt.ts): two misses alone also come from a machine with no CPU to
 * give. A walnut-net that started or
 * ended within HUNG_GRACE_MS is never judged (a busy start, or a flap), one judgment runs at a time,
 * and its end is a failure that waits out the supervisor's backoff.
 */
export const SIGNAL_LOOK_MS = 3_000
export const HUNG_HELLO_MS = 5_000
export const HUNG_GRACE_MS = 30_000
/** How long `net.recheck` waits for the walnut-net started after a hung one (the backoff included). */
export const HUNG_RESTART_WAIT_MS = 15_000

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

/** `kept`: an off asked for one config only (`onlyIf`) that is not the one here any more; nothing was done. */
export type NetConfigured = { endpointId: string; running: boolean; kept?: true }

type Joined = { joined: boolean; name?: string; error?: string }

export function createNetCommands(c: NetCore) {
  let configChain: Promise<unknown> = Promise.resolve()
  // One hung judgment at a time: a signal during one never starts a second.
  // `endAt` (awakeMs): the next miss after it ends the child.
  let judging: { endAt: number } | null = null
  const clock = () => c.now?.() ?? Date.now()

  async function look(op: string, ms: number): Promise<{ res: Record<string, unknown> } | { err: unknown }> {
    try { return { res: await netControlCall(c.control, { op }, ms) } } catch (err) { return { err } }
  }

  function timedOut(err: unknown): boolean {
    return (err as { code?: unknown } | null)?.code === 'ETIMEDOUT'
  }

  /** A judgment may run: none runs, and the child neither started nor ended within HUNG_GRACE_MS. */
  function mayJudge(): boolean {
    const t = clock()
    if (judging || !c.endHung) return false
    if (typeof c.startedAt === 'number' && t - c.startedAt < HUNG_GRACE_MS) return false
    return !(c.lastExit && t - c.lastExit.at < HUNG_GRACE_MS)
  }

  /**
   * The first look got no answer: a `hello` decides; a second miss ends `proc` if it is still the child,
   * once `endAt` (awakeMs) has come: until then it is asked again. A wake meanwhile brings it to now.
   */
  async function judgeHung(proc: ChildProcess, endAt: number): Promise<{ sent: boolean; why: string; restarted?: boolean; ready?: boolean }> {
    const judgment = { endAt }
    judging = judgment
    try {
      for (;;) {
        const again = await look('hello', HUNG_HELLO_MS)
        if (!('err' in again)) return { sent: false, why: 'walnut-net answered late' }
        if (!timedOut(again.err)) { c.lookNow?.(); throw again.err }
        if (awakeMs() >= judgment.endAt || c.child !== proc) break
      }
      if (!c.endHung!(proc)) return { sent: false, why: 'walnut-net was replaced or is stopping, so it was not ended' }
      return { sent: false, why: 'walnut-net did not answer two looks, so it was ended and started again', restarted: true, ready: await nextReady(proc) }
    } finally {
      judging = null
    }
  }

  /** The child after `old` is up, within HUNG_RESTART_WAIT_MS (its backoff included). */
  async function nextReady(old: ChildProcess): Promise<boolean> {
    const until = Date.now() + HUNG_RESTART_WAIT_MS
    const up = () => !!c.child && c.child !== old && c.ready
    while (!up() && Date.now() < until) {
      const ok = await c.waitReady(Math.max(1, Math.min(1_000, until - Date.now())))
      if (!ok || !up()) await pause(200)
    }
    return up()
  }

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

  async function applyConfig(req: NetConfigureRequest): Promise<NetConfigured> {
    if (c.taking) await c.taking
    // The leader's word on net_survives_restart (capability net-adopt-v1): kept for this daemon's
    // next shutdown and the next daemon's start; the walnut-net running now is not restarted for it.
    if (typeof req.survivesRestart === 'boolean') c.chooseSurvives(req.survivesRestart)
    if (req.enabled === false) {
      // Asked for one config only: what runs now is another one (or none), so it stays. No wait between this read and the off.
      const now = req.onlyIf === undefined ? null : c.readText(c.configFile)
      if (req.onlyIf !== undefined && (now === null || netConfigTextHash(now) !== req.onlyIf)) {
        return { endpointId: await c.identity(), running: !!c.child && c.ready, kept: true }
      }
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
        // Only about the one asked: a hung one's timeout that lands after the next is up is not the next one's error.
        const asked = c.child
        try { node = await netControlCall(c.control, { op: 'status' }, 5_000) } catch (err) { if (c.child === asked) c.lastError = (err as Error).message }
      }
      return {
        available: !!(c.bin() ?? c.previousBin()), enabled, running: !!c.child && c.ready, pid: c.child?.pid ?? null, endpointId: c.id, restarts: c.restarts,
        lastExit: c.lastExit, lastError: c.lastError, node, ...(c.ready ? { protocol: c.protocol } : {}), ...(c.leased ? { leased: c.leased, adopted: c.adopted } : {}),
      }
    },

    /** Write the config the server sent and (re)start walnut-net; `enabled: false` stops and removes it. One at a time. */
    configure(req: NetConfigureRequest): Promise<NetConfigured> {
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
     * On a network change walnut-net is sent `network-change` (protocol 4 on: it looks at the network
     * again and dials every member fresh, instead of riding a path that is gone until QUIC's 30 s idle
     * timeout); on a wake (`wake: true`, capability net-wake-check-v1), or with an older walnut-net, a
     * `hello`. Gone or cut: the supervisor looks now, so its end is told at once. No answer: the hung
     * look above (two misses end it, `restarted` with `ready` once the next one is up). Never waits for
     * a walnut-net that is not up.
     */
    async networkChange(req: { wake?: unknown; slept?: unknown } = {}): Promise<{ sent: boolean; refreshed?: number; why?: string; restarted?: boolean; ready?: boolean }> {
      const proc = c.child
      if (!proc || !c.ready) return { sent: false, why: 'walnut-net is not running' }
      const cue = req.wake !== true && c.protocol >= NETWORK_CHANGE_PROTOCOL
      // Only a wake the clocks or macOS saw a sleep behind is quick (`slept`): this server's own loop held up on a
      // machine with no CPU to give reads as a wake too, and that is when walnut-net is slow, not hung.
      const slept = req.wake === true && req.slept === true
      const lookedAt = awakeMs()
      const first = await look(cue ? 'network-change' : 'hello', cue ? SIGNAL_LOOK_MS : HUNG_HELLO_MS)
      if ('err' in first) {
        // A wake's own miss while a network change is still judged: its links are gone anyway, so no more waiting.
        if (slept && judging && timedOut(first.err)) judging.endAt = 0
        if (!timedOut(first.err) || !mayJudge()) { c.lookNow?.(); throw first.err }
        return judgeHung(proc, slept ? 0 : lookedAt + (c.silentEndMs ?? NET_SILENT_END_MS))
      }
      if (!cue) return { sent: false, why: req.wake === true ? 'a wake: walnut-net answered' : 'walnut-net is older than the network-change op' }
      const res = first.res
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
