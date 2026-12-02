/**
 * A world of one leader and two hosts for the handover tests: what each runs, by its own records
 * (fake hosts, a fake host link, fake plugins). Shared by backend-handover.test.ts and
 * backend-code-gap.test.ts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { addRecordBootHolds, createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { strictPlacementRefused, type BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { INSTALLED_PLUGIN_LEASE_MS } from '../../../src/lib/plugin-backend-names.js'
import { _forgetBackendRecordForTesting } from '../../../src/core/plugins/backend-record.js'

const homes: string[] = []
const freshHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-handover-')); homes.push(h); return h }
afterAll(() => { for (const h of homes) fs.rmSync(h, { recursive: true, force: true }) })

export interface WorldExtra {
  /** The installed plugins' code each host holds, as its replica reports it (a host not listed sends no such field: an older replica). */
  installed?: Record<string, string[]>
  /** `host:plugin` pairs whose plugin does not load there for a reason that does not pass by itself. */
  blocked?: string[]
  /** The leader counts with the solo ledger: a plugin is placed only on a machine whose replica reports it stops a built-in plugin at its lease (the strict plugins here stand for built-in ones). */
  checkLease?: boolean
  /** Machines whose replica does not report that (an older build), from the start. */
  noLease?: string[]
  /** Machines whose replica reports an applied list and does not say it asks before it starts a plugin again (a build before the ask). */
  noAsk?: string[]
}

/** A world of one leader and two hosts: what each runs, by its own records. */
export function world(strictIds: string[], oldHosts: string[] = [], extra: WorldExtra = {}) {
  _forgetBackendRecordForTesting()
  let clock = 1_000_000
  const placed = new Map<string, string>()
  /** What each host's spec names now, as its replica applied it (the spec is applied at once, or held back with `slow`). */
  const named = new Map<string, Set<string>>([['a', new Set()], ['h', new Set()]])
  const applied = new Map<string, Set<string>>([['a', new Set()], ['h', new Set()]])
  const reportedAt = new Map<string, number>([['a', clock], ['h', clock]])
  const home = freshHome()
  let runner: ReturnType<typeof createLeaderBackendRunner>
  const leaderRuns = new Set<string>(['p'])
  const overlaps: string[] = []
  /** What happened to the plugins, in order: the leader stopping or starting one, a host applying a spec that names one. */
  const order: string[] = []
  const check = () => {
    for (const id of strictIds) {
      const where = [...(leaderRuns.has(id) ? ['leader'] : []), ...[...applied].filter(([, ids]) => ids.has(id)).map(([h]) => h)]
      if (where.length > 1) overlaps.push(`${id} on ${where.join(' and ')}`)
    }
  }
  /** A host's replica applies the spec it holds: what it starts and stops, in order, then reports. */
  const apply = (host: string, now: ReadonlySet<string>) => {
    for (const id of now) if (!applied.get(host)!.has(id)) order.push(`${host} starts ${id}`)
    for (const id of applied.get(host)!) if (!now.has(id)) order.push(`${host} stops ${id}`)
    applied.set(host, new Set(now)); reportedAt.set(host, clock + 1); clock += 2; check()
  }
  let slow = false
  const noLease = new Set(extra.noLease ?? [])
  const noAsk = new Set(extra.noAsk ?? [])
  // An older build (oldHosts) ignores the own list and sends no applied list.
  /** Machines the leader cannot reach: no report of theirs stands, and their replica stops an installed plugin by itself at the lease. */
  const silent = new Map<string, number>()
  const entryOf = (h: string, id: string) => (extra.blocked ?? []).includes(`${h}:${id}`)
    ? { state: 'not-loaded' as const, why: 'its code is not installed on this machine', blocked: true as const }
    : { state: 'live' as const, loadedAt: 'x' }
  const views = () => new Map<string, BackendHostView>([...applied].filter(([h]) => !silent.has(h)).map(([h, ids]) => [h, {
    phase: 'running', program: 'replica', lastReportAt: reportedAt.get(h)!,
    server: oldHosts.includes(h) ? { pluginBackends: {} } : {
      pluginBackends: Object.fromEntries([...ids].map((id) => [id, entryOf(h, id)])),
      pluginBackendsApplied: [...ids].sort(),
      ...(noLease.has(h) ? {} : { pluginBackendsLeasesBuiltins: true }),
      ...(noLease.has(h) || noAsk.has(h) ? {} : { pluginBackendsAsksPlacement: true }),
      ...(extra.installed?.[h] ? { installedPlugins: extra.installed[h] } : {}),
    },
  } as BackendHostView]))
  /** A strict plugin is placed only where its handover can be kept (backend-places.ts loaderPlaceability asks the same of the real views): with `checkLease`, a built-in one on a solo leader. */
  const leaseRefused = (id: string, h: string) => strictIds.includes(id) && strictPlacementRefused(views().get(h), { leaseNeeded: !!extra.checkLease }, clock)
  const respecNames = (host: string) => {
    const now = new Set([...placed].filter(([id, h]) => h === host && !leaseRefused(id, h) && runner.namesOn(id, h)).map(([id]) => id))
    named.set(host, now)
    return now
  }
  const build = (bootHeld?: ReadonlyMap<string, string>) => createLeaderBackendRunner({
    home,
    ...(bootHeld ? { bootHeld } : {}),
    placed: async () => new Map(placed),
    view: (h) => views().get(h),
    settle: async (id) => { const was = leaderRuns.has(id); leaderRuns[runner.elsewhere(id) ? 'delete' : 'add'](id); if (was !== leaderRuns.has(id)) order.push(`leader ${leaderRuns.has(id) ? 'starts' : 'stops'} ${id}`); check() },
    log: () => {},
    now: () => clock,
    strict: (id) => strictIds.includes(id),
    leaseRefused,
    labelOf: (h) => (h === 'a' ? 'Old Mac' : 'Home Mac'),
    respec: async (host) => {
      const now = respecNames(host)
      if (slow || oldHosts.includes(host)) return
      // The replica applies the spec it was sent, and reports a moment later.
      apply(host, now)
    },
  })
  runner = build()
  return {
    get runner() { return runner },
    /**
     * The leader's server restarts: its memory is gone, only its record on disk stays. What the loader holds
     * at boot is what holdPlacedBackendsAtBoot says (the record's unconfirmed machines), the runner is a new one,
     * and the machines go on running what they run.
     */
    restart: () => {
      _forgetBackendRecordForTesting()
      const held = addRecordBootHolds(new Map<string, string>(), home)
      leaderRuns.clear()
      for (const id of strictIds) if (!held.has(id)) leaderRuns.add(id)
      runner = build(held)
      check()
    },
    /** The runner is stopped and a new one started (the experiment turned off, then on): no boot hold, no memory, the record only. */
    replaceRunner: () => { _forgetBackendRecordForTesting(); runner = build(); check() },
    placed, applied, leaderRuns, overlaps, order, home,
    tick: (ms = 5_000) => {
      clock += ms
      for (const h of reportedAt.keys()) if (!silent.has(h)) reportedAt.set(h, clock)
      // A machine out of reach stops what it ran by itself once its own lease runs out (replica/plugin-backends.ts).
      for (const [h, since] of silent) {
        if (clock - since > INSTALLED_PLUGIN_LEASE_MS && [...applied.get(h)!].some((id) => strictIds.includes(id))) {
          const keep = new Set([...applied.get(h)!].filter((id) => !strictIds.includes(id)))
          for (const id of applied.get(h)!) if (!keep.has(id)) order.push(`${h} stops ${id} by its lease`)
          applied.set(h, keep); check()
        }
      }
    },
    /** The link to `host` is cut: no report of it stands from now on. */
    cutOff: (host: string) => { silent.set(host, clock) },
    /** The link is back: its replica reports again, holding whatever it kept. */
    reconnect: (host: string) => { silent.delete(host); reportedAt.set(host, clock + 1); clock += 2 },
    /** What the leader's spec for `host` names now (a reconnected replica applies it). */
    specOf: (host: string) => new Set(respecNames(host)),
    /** A replica that comes back applies the spec it is then given. */
    applySpec: (host: string) => apply(host, respecNames(host)),
    setSlow: (v: boolean) => { slow = v },
    /** The machine's Walnut is replaced by an older build: it goes on reporting, without the lease bit. */
    downgrade: (host: string) => { noLease.add(host) },
    /** The machine's Walnut is updated to a build that asks before it starts a plugin again. */
    upgrade: (host: string) => { noAsk.delete(host) },
    applyNow: (host: string) => apply(host, named.get(host)!),
  }
}

