/**
 * A leader and one machine, both real sides on one fake clock, for the lease tests: the leader's runner
 * (plugins/backend-runner.ts, its handover gate) and the machine's own module (replica/plugin-backends.ts)
 * with the lease it really gets (replica/leader-lease.ts, from the daemon's follower view). Shared by
 * backend-lease-two-sides.test.ts and backend-lease-one-way.test.ts. Fake plugins, fake machines.
 *
 * What is cut is the path between the leader and that machine's daemon; the replica's own link to its
 * daemon never drops. The ways it is cut:
 *   - `cut()`            both ways: the daemon hears nothing from the cut on and drops the socket; the leader's
 *                        polls get no answer, and its own ping loop closes its link LEADER_CLOSES_MS later;
 *   - `cutSilently()`    both ways, and no close reaches the daemon: it still calls the socket connected;
 *   - `cutOneWay('answers', ...)`   only the way back (machine to leader): the leader's frames still reach the
 *                        daemon until its link closes, but no answer comes back;
 *   - `cutOneWay('requests', ...)`  only the way there (leader to machine): the daemon hears nothing, its own
 *                        frames still reach the leader, so the leader's link stays up until the daemon drops it;
 *   - `serverDown()`     nothing is cut: the server there ended, and its daemon answers each poll that it is not running;
 *   - `install()`        nothing is cut: the leader installs a new build there (host-server/manager.ts, phase `installing`): its
 *                        polls wait for that reconcile and so does any spec, while the old server runs on and hears the leader;
 *                        `installDone()` starts the new build's server with the spec the install's configure step carries.
 * And `restart('server' | 'machine')`: the machine's server starts again mid-cut from the spec its daemon kept, the daemon
 * too for a machine (it has not heard the leader since it started); `restartLeader()`: the leader's server starts again (its
 * memory is gone, its record on disk stays) while the machine goes on as it was.
 *
 * `otherRow`: the leader reaches the machine's daemon under a second row too (an SSH row and its host network row:
 * core/hosts/daemon-twins.ts), always up unless `closeOtherRow()`. `cutRow()` cuts only the row the plugin is placed on:
 * its polls and specs stop, while the daemon goes on hearing the leader on the other row.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { mergeMachineLinks } from '../../../src/core/plugins/backend-machine-link.js'
import type { SessionLink } from '../../../src/core/plugins/backend-handover-gate.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { _forgetBackendRecordForTesting } from '../../../src/core/plugins/backend-record.js'
import { startHostPluginBackends } from '../../../src/replica/plugin-backends.js'
import { createLeaderLease } from '../../../src/replica/leader-lease.js'
import type { FollowerView } from '../../../src/host-server/daemon-link.js'

const roots: string[] = []
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-machines-')); roots.push(d); return d }
afterAll(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }) })

/** The leader's ping loop closes a link it hears nothing on within 45 to 60 s (daemon-connection.ts startPing). */
export const LEADER_CLOSES_MS = 50_000

export interface MachinesOptions {
  /** What the wiring read before the review: this server's own link to its daemon (always up). */
  daemonLinkOnly?: boolean
  /** The plugin ships with Walnut (it has no code folder of its own). */
  builtin?: boolean
  /** The leader's spec names it in `pluginBackendsLeased` (a leader that counts with the solo ledger). */
  leasedField?: boolean
  /** How long the plugin still runs after its unload began (at most BACKEND_STEP_MS, which the module waits for). */
  unloadMs?: number
  /** How often each side looks (ms): the machine on its follower views or its tick, the leader on its views and its clock. Absent: every step. */
  machineEveryMs?: number
  leaderEveryMs?: number
  /** The leader is told nothing of its link (the wiring before the one-way fix): its silence counts from its first look alone. */
  noLinkState?: boolean
  /**
   * The machine has no placement ask (a build from before it: its report does not say it asks, and it starts a plugin its
   * lease stopped again 15 s after it hears the leader, from the spec it kept), or its leader is an older build that answers it 404.
   */
  noAsk?: boolean
  /** With `noAsk`: its report says it asks all the same (the leader's wiring before the older-machine fix, which never looked). */
  claimsAsk?: boolean
  olderLeader?: boolean
  /** The leader reaches the machine's daemon under a second row too (see the header). */
  otherRow?: boolean
  /** With `otherRow`: the leader counts the placed row's link alone (the wiring before the rows were taken together). */
  rowsApart?: boolean
  /** Whether the machine is still one of Walnut's (backend-runner.ts inWalnut); absent: it is. */
  inWalnut?: () => boolean
  /** After a rejoin, how long the leader's new spec takes to reach the machine (its link set up again first). */
  specDelayMs?: number
  /** The wiring before the delivery fix: the leader has no record of what the daemon took, so a respec that resolved counts as delivered. */
  trustsRespec?: boolean
}

type Cut =
  | { kind: 'none' }
  | { kind: 'both'; at: number; closeAt: number }
  | { kind: 'silent'; at: number; closeAt: number }
  | { kind: 'answers'; at: number; pollFailsAt: number; lastFrameAt: number; closeAt: number }
  | { kind: 'requests'; at: number; pollFailsAt: number; closeAt: number }
  | { kind: 'down'; at: number; closeAt: number }
  | { kind: 'install'; at: number; closeAt: number }
  | { kind: 'row'; at: number; closeAt: number }

export async function machines(o: MachinesOptions = {}) {
  _forgetBackendRecordForTesting()
  const t = { now: 1_700_000_000_000 }
  let cut: Cut = { kind: 'none' }
  const leaderRuns = new Set<string>(['p'])
  const running = new Set<string>()
  /** Until when the plugin still runs on the machine after its unload began. */
  let stoppingUntil = 0
  const overlaps: string[] = []
  const listeners: Array<() => void> = []
  /** Whether the leader's link to the daemon is down now (its own ping loop closed it, or the daemon dropped it). */
  const closed = () => cut.kind !== 'none' && t.now >= cut.closeAt
  /** Whether the leader's frames reach the daemon now (its request, its spec, its pings). */
  // The placed row carries the spec: cut on its own, the spec waits as for any cut.
  const reachesMachine = () => cut.kind === 'none' || cut.kind === 'install' || (cut.kind === 'answers' && t.now < Math.min(cut.lastFrameAt, cut.closeAt))
  /** When the last rejoin was (the leader's spec reaches the machine `specDelayMs` after it). */
  let rejoinedAt = -Infinity
  /** Whether the machine's frames reach the leader now (its ask). */
  const reachesLeader = () => cut.kind === 'none' || cut.kind === 'down' || cut.kind === 'install' || (cut.kind === 'requests' && t.now < cut.closeAt)
  /** Whether a poll of the leader is answered now. */
  const answered = () => cut.kind === 'none' || ((cut.kind === 'answers' || cut.kind === 'requests') && t.now < cut.pollFailsAt)

  /** The daemon's follower view (the replica's own link to it never drops). */
  function daemonView(): { primaryConnected: boolean; primaryHeardAgoMs: number } {
    switch (cut.kind) {
      case 'none': return { primaryConnected: true, primaryHeardAgoMs: 0 }
      case 'both': return { primaryConnected: false, primaryHeardAgoMs: t.now - cut.at }
      case 'silent': return { primaryConnected: true, primaryHeardAgoMs: t.now - cut.at }
      case 'answers': {
        const last = Math.min(cut.lastFrameAt, cut.closeAt)
        return { primaryConnected: t.now < cut.closeAt, primaryHeardAgoMs: Math.max(0, t.now - last) }
      }
      case 'requests': return { primaryConnected: t.now < cut.closeAt && t.now - cut.at < 60_000, primaryHeardAgoMs: t.now - cut.at }
      case 'down': case 'install': return { primaryConnected: true, primaryHeardAgoMs: 0 }
      // Only the placed row is cut: the daemon hears the leader on the other row while it is up.
      case 'row': return otherRowDownAt === null ? { primaryConnected: true, primaryHeardAgoMs: 0 } : { primaryConnected: t.now - otherRowDownAt < 60_000, primaryHeardAgoMs: t.now - otherRowDownAt }
    }
  }
  /** When the other row's link went down (null: up, while there is one). */
  let otherRowDownAt: number | null = null
  /** When the daemon itself last started while the leader was away (a machine restart): it has not heard the leader since. */
  let daemonBootAt: number | null = null
  const link = {
    view: () => ({
      at: t.now,
      view: {
        holder: 'primary', backup: false, ...daemonView(),
        ...(daemonBootAt !== null ? { primaryConnected: false, primaryHeardAgoMs: t.now - daemonBootAt, heardSinceBoot: false } : { heardSinceBoot: true }),
        takeoverMs: 60_000, quietMs: 30_000, settings: {}, walnutId: 'w', home: '/h', epoch: 1, bridge: { connected: false, companion: null },
      } as unknown as FollowerView,
    }),
    on: (_event: 'view', cb: () => void) => { listeners.push(cb); return () => {} },
  } as unknown as Parameters<typeof createLeaderLease>[0]
  /** The spec the replica holds: what the leader last delivered through the tunnel (its daemon keeps it across a restart). */
  let held: string[] = []
  /** What the leader's host-server manager saw the daemon take last (host-server/manager.ts backendsTaken), and when. */
  let taken: { at: number; named: string[] } | null = null
  /** A respec resolved without reaching the machine: the manager's reconcile on the next connect sends the spec then. */
  let owed = false
  /** Whether a spec sent now reaches the machine's daemon (as manager.ts configure does on a connected host). */
  const deliverable = () => reachesMachine() && !closed() && cut.kind !== 'install' && t.now - rejoinedAt >= (o.specDelayMs ?? 0)
  /** The spec the leader's runner names for the machine now reaches it. */
  const deliver = async () => {
    held = runner.namesOn('p', 'h') && placed.get('p') === 'h' ? ['p'] : []
    taken = { at: t.now, named: [...held] }
    owed = false
    for (const cb of listeners) cb()
    await replica.look()
  }
  /** One server process on the machine: its own lease of the daemon's view, its own module. */
  const startServer = () => {
    const lease = createLeaderLease(link, () => t.now)
    return startHostPluginBackends({
      walnutId: 'w',
      named: () => [],
      ownNamed: () => held,
      settings: () => undefined,
      credentialKeys: () => [],
      load: async (req) => { for (const id of req.only) running.add(id) },
      unload: async () => { if (running.size > 0) stoppingUntil = t.now + (o.unloadMs ?? 0); running.clear() },
      records: () => [...running].map((id) => ({ id, state: 'active' })),
      seed: () => {},
      wroteSecret: async () => false,
      findHome: async () => ({ why: 'none' }),
      builtin: async () => !!o.builtin,
      ...(o.leasedField ? { leased: () => held } : {}),
      ownCodeDir: async (id) => path.join(tmp(), id),
      ownHome: () => tmp(),
      log: () => {},
      tickMs: 3_600_000,
      linked: o.daemonLinkOnly ? () => true : lease.heard,
      ...(o.daemonLinkOnly ? {} : { heardAt: lease.heardAt }),
      viewSeq: lease.viewSeq,
      // The ask goes to the leader and its answer back, each way through the cut (the leader's runner answers, as its door does).
      ...(o.noAsk ? {} : {
        askPlaced: async (id: string) => {
          if (!reachesLeader()) throw new Error('the leader is away (no answer)')
          if (o.olderLeader) return null
          const placed = runner.placedOn(id, 'h')
          if (!reachesMachine() || closed()) throw new Error('the leader is away (its answer was lost)')
          return placed
        },
      }),
      clock: () => t.now,
      wall: () => t.now,
    })
  }
  let replica = startServer()
  /** Whether the plugin runs on the machine now (an unload that began still lets it run for `unloadMs`). */
  const machineRuns = () => running.has('p') || t.now < stoppingUntil

  /** The leader's view of the machine (host-server/manager.ts): a fresh report while polls are answered, else what the last poll left. */
  let lastReportAt = t.now
  const view = (): BackendHostView | undefined => {
    if (answered()) {
      lastReportAt = t.now
      return { phase: 'running', program: 'replica', lastReportAt, daemon: { state: 'running' }, server: { pluginBackends: replica.report() ?? {}, pluginBackendsApplied: replica.applied() ?? [], ...(!o.noAsk || o.claimsAsk ? { pluginBackendsAsksPlacement: true } : {}) } } as BackendHostView
    }
    // The daemon answers that its server is not running; a poll with no answer leaves no daemon status; a dropped link leaves the host waiting.
    if (cut.kind === 'down') return { phase: 'error', program: 'replica', lastReportAt, daemon: { state: 'retrying' }, server: null } as BackendHostView
    // An install keeps the last poll's daemon answer; no poll runs while it does.
    if (cut.kind === 'install') return { phase: 'installing', program: 'replica', lastReportAt, daemon: { state: 'running' }, server: null } as BackendHostView
    return { phase: closed() ? 'waiting-for-host' : 'error', program: 'replica', lastReportAt, server: null } as BackendHostView
  }
  const placed = new Map<string, string>([['p', 'h']])
  const sample = () => { if (leaderRuns.has('p') && machineRuns()) overlaps.push(`t+${t.now}`) }

  const home = tmp()
  /** The placed row's own link, as the leader's connection under that row says it. */
  /** Whether the leader's link under that row came up in this leader process (a restart mid-cut has none until the rejoin). */
  let linkUpHere = true
  const ownLink = (): SessionLink | null => (!linkUpHere ? null : cut.kind !== 'none' && closed() ? { open: false as const, downSince: cut.closeAt } : { open: true as const })
  const otherLink = (): SessionLink | null => (!o.otherRow ? null : otherRowDownAt === null ? { open: true } : { open: false, downSince: otherRowDownAt })
  const buildRunner = () => createLeaderBackendRunner({
    home,
    placed: async () => new Map(placed),
    view: () => view(),
    settle: async (id) => { leaderRuns[runner.elsewhere(id) ? 'delete' : 'add'](id); sample() },
    log: () => {},
    now: () => t.now,
    strict: () => true,
    labelOf: () => 'Home PC',
    ...(o.noLinkState ? {} : { linkOf: () => (o.rowsApart ? ownLink() : mergeMachineLinks(ownLink(), [otherLink()])) }),
    ...(o.inWalnut ? { inWalnut: o.inWalnut } : {}),
    // As host-server/manager.ts reconcile does: it resolves whether or not the spec reached the machine (a host not connected
    // waits for its connect, an install goes first), and what the daemon took is the manager's own record.
    ...(o.trustsRespec ? {} : { delivered: () => taken }),
    respec: async () => {
      if (!deliverable()) { owed = true; return }
      await deliver()
    },
  })
  let runner = buildRunner()

  let lastMachineLook = -Infinity
  let lastLeaderLook = -Infinity
  const step = async (ms = 5_000) => {
    t.now += ms
    // A server that is down looks at nothing.
    // The manager's own reconcile on a connect sends a spec a respec could not (host-server/manager.ts connected).
    if (owed && deliverable()) await deliver()
    if (cut.kind !== 'down' && t.now - lastMachineLook >= (o.machineEveryMs ?? 0)) { lastMachineLook = t.now; await replica.look() }
    if (t.now - lastLeaderLook >= (o.leaderEveryMs ?? 0)) { lastLeaderLook = t.now; await runner.look() }
    sample()
  }
  return {
    t, leaderRuns, running, overlaps, step, placed, machineRuns, home,
    /** The leader's runner now (a leader restart starts another). */
    get runner() { return runner },
    /**
     * The leader's server starts again: a new runner with this leader's record on disk, nothing in memory. What its loader
     * holds at boot is what the record keeps; the plugin is not run here until that runner says so.
     */
    // Its host-server manager starts again too: nothing taken is known until its next configure there.
    restartLeader: () => { _forgetBackendRecordForTesting(); leaderRuns.clear(); linkUpHere = cut.kind === 'none'; taken = null; owed = true; runner = buildRunner() },
    /** Only the placed row's link is cut (its polls and specs stop); the other row still carries the leader's frames. */
    cutRow: () => { cut = { kind: 'row', at: t.now, closeAt: t.now } },
    closeOtherRow: () => { otherRowDownAt = t.now },
    /** The machine's module now (a restart starts another). */
    get replica() { return replica },
    cut: () => { cut = { kind: 'both', at: t.now, closeAt: t.now + LEADER_CLOSES_MS } },
    /** A cut that sends no close: the daemon still counts its tunnel connected, and only the time since the leader last spoke grows. */
    cutSilently: () => { cut = { kind: 'silent', at: t.now, closeAt: t.now + LEADER_CLOSES_MS } },
    /** Offsets from now (ms): when the leader's poll first gets no answer, its last frame the daemon hears, when a link closes. */
    cutOneWay: (kind: 'answers' | 'requests', at: { pollFails: number; lastFrame?: number; close: number }) => {
      cut = kind === 'answers'
        ? { kind, at: t.now, pollFailsAt: t.now + at.pollFails, lastFrameAt: t.now + (at.lastFrame ?? at.close), closeAt: t.now + at.close }
        : { kind, at: t.now, pollFailsAt: t.now + at.pollFails, closeAt: t.now + at.close }
    },
    /** The server on the machine stops (its process ended: it runs nothing); its daemon answers each poll that it is not running. */
    serverDown: () => { cut = { kind: 'down', at: t.now, closeAt: Infinity }; running.clear(); stoppingUntil = 0 },
    install: () => { cut = { kind: 'install', at: t.now, closeAt: Infinity } },
    /** The install's configure step: the spec it carries now, and the new build's server in place of the old one. */
    installDone: async () => {
      cut = { kind: 'none' }
      held = runner.namesOn('p', 'h') && placed.get('p') === 'h' ? ['p'] : []
      taken = { at: t.now, named: [...held] }
      owed = false
      await replica.stop()
      replica = startServer()
      await replica.look()
    },
    rejoin: () => { cut = { kind: 'none' }; daemonBootAt = null; rejoinedAt = t.now; linkUpHere = true; otherRowDownAt = null; for (const cb of listeners) cb() },
    /** The server on the machine starts again (its daemon kept its spec); `machine`: the daemon too (it has not heard the leader since). */
    restart: async (what: 'server' | 'machine') => {
      await replica.stop()
      if (what === 'machine') daemonBootAt = t.now
      replica = startServer()
      await replica.look()
    },
  }
}

export type Machines = Awaited<ReturnType<typeof machines>>
