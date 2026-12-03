/**
 * The fleet view's gathering (core/hosts/fleet.ts): which hosts it lists, that
 * it asks only connected daemons with the capability, the deadline and the
 * stale fallback, the reuse window, one background probe per daemon, and the
 * spend by host, and that the placement fields are session placement's own view.
 *
 * Real: host profiles on a temp WALNUT_HOME, the host status frames, placement's
 * judgeHost. Fake: the config, the daemon connections, the cost report, the load
 * each host reports to placement.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('host-fleet'))
const clockRefresh = vi.hoisted(() => vi.fn())
vi.mock('../../../src/core/routines/clock-placement-watch.js', () => ({ scheduleClockPlacement: clockRefresh }))

const config = {
  hosts: {
    devbox: { hostname: 'devbox.example.internal', label: 'Dev box' },
    slowbox: { hostname: 'slow.example.internal' },
    // A machine that joined with a link: the host network, never an SSH tunnel.
    oldbox: { hostname: 'oldbox.walnut-net.invalid', transport: 'net', endpoint: 'e'.repeat(64) },
    offbox: { hostname: 'off.example.internal', enabled: false },
  },
}
vi.mock('../../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/config-manager.js')>()),
  getConfig: async () => config,
}))
const costCalls: Array<{ start?: string }> = []
const cost = { fail: false }
vi.mock('../../../src/core/usage/cost-report.js', () => ({
  buildCostReport: async (_view: string, range: { start?: string }) => {
    costCalls.push(range)
    if (cost.fail) throw new Error('rollup locked')
    return { groups: [{ id: 'host', heading: 'By host', lines: [{ key: '__local__', costUsd: 2345.6 }, { key: 'devbox', costUsd: 1234.2 }] }] }
  },
}))
vi.mock('../../../src/core/usage/collection.js', () => ({
  responseUsageStore: () => ({ rollup: {}, database: {}, timezone: 'America/Los_Angeles' }),
}))
// A host's profile probe writes in the background, after the read that started it returned: counted,
// so no test ends with one still to land in the next test's emptied home (2026-12-02, a loaded run:
// the previous test's probe wrote devbox's profile just after this file's beforeEach removed it).
const probeWrites = vi.hoisted(() => ({ running: 0 }))
vi.mock('../../../src/core/hosts/host-profile.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/hosts/host-profile.js')>()
  return {
    ...real,
    recordProbedFacts: async (...a: Parameters<typeof real.recordProbedFacts>) => {
      probeWrites.running++
      try { return await real.recordProbedFacts(...a) } finally { probeWrites.running-- }
    },
  }
})
// Each host is its own machine here (one machine, one host: usage-machines.ts).
vi.mock('../../../src/core/usage/usage-machines.js', () => ({ usageMachines: async () => ({ machineOf: (host: string) => host }) }))

const bootConn = { conn: null as null | { checkBootStart: () => Promise<void> } }
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/providers/daemon-connection.js')>()),
  getConnectedDaemonConnection: (host: string) => (host === 'devbox' ? bootConn.conn : null),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { __setFleetConnectionsForTesting, __setFleetLoadsForTesting, BootStartCheckError, checkHostBootStart, getFleetHost, listFleet } from '../../../src/core/hosts/fleet.js'
import { judgeHost, type HostLoadView } from '../../../src/core/hosts/host-loads.js'
import { readHostProfile } from '../../../src/core/hosts/host-profile.js'
import { cachedFleet, fleetRefreshIdle, readHostsOnConnect, startFleetRefresh, __setFleetRefreshDeadlinesForTesting } from '../../../src/core/hosts/fleet-refresh.js'
import { flushFleetCacheNow, __resetFleetCacheForTesting } from '../../../src/core/hosts/fleet-cache.js'
import { eventually, withTimersStopped } from '../../helpers/wall-clock-cures.js'

const NOW = Date.now()
function vitalsReply(running: number) {
  return {
    ok: true,
    stats: { sampledAt: NOW, cpus: 8, cpuUtil: 0.5, load: [1, 1, 1], memTotalBytes: 16, memAvailBytes: 8, uptimeSec: 100, bootedAt: NOW - 100_000, daemonStartedAt: NOW - 50_000, linked: true, running },
    history: { coverageFrom: NOW - 3600_000, bucketMinutes: 1440, buckets: [], windows: [{ days: 7, minutes: 60, up: 60, linked: 60, online: 1, linkedShare: 1, drops: 0, downs: 0 }], outages: [], boots: [], daemonStarts: 1 },
    ledger: { lastWriteAt: NOW, writeErrors: 0, lastError: null },
  }
}

interface Fake { sends: Array<{ cmd: string; params: Record<string, unknown> }>; conn: Record<string, unknown> }
function fake(caps: string[], answer: (cmd: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>, instance = 'i-1'): Fake {
  const sends: Fake['sends'] = []
  return {
    sends,
    conn: {
      connected: true, roundTripMs: 40, daemonVersion: '0.6.20', daemonStartedAt: NOW - 50_000, daemonStartup: 'service', daemonInstanceId: instance, remoteRuntime: 'bun',
      hasCapability: (c: string) => caps.includes(c),
      send: (cmd: string, params: Record<string, unknown>) => { sends.push({ cmd, params }); return answer(cmd, params) },
    },
  }
}

const facts = { ok: true, os: { platform: 'linux', release: '5.10', prettyName: 'Ubuntu 24.04' }, arch: 'x64', cpus: 8, memBytes: 16, home: '/home/dev', proxyEnv: {}, cloud: null, internet: null, tools: {}, uptimeSec: 100, probedAt: new Date(NOW).toISOString() }

const GB = 1024 ** 3
const loadAsks: string[][] = []
/** What each host reports to placement: devbox is idle, the Mac is over the load cap, the others are unknown. */
function views(hosts: string[]): HostLoadView[] {
  loadAsks.push(hosts)
  return hosts.map((h) => {
    if (h === 'devbox') return { ...judgeHost(h, 'Dev box', { cpus: 8, load: [1, 1, 1], cpuBusy: 0.25, memTotalBytes: 16 * GB, memAvailBytes: 8 * GB, diskFreeBytes: 100 * GB, at: new Date(NOW).toISOString() } as never, 2, 10), weight: 50 }
    if (h === '__local__') return { ...judgeHost(h, 'this Mac', { cpus: 10, load: [40, 40, 40], cpuBusy: 0.5, memTotalBytes: 32 * GB, memAvailBytes: 8 * GB, diskFreeBytes: 100 * GB, at: new Date(NOW).toISOString() } as never, 4, 10), weight: 50 }
    return { ...judgeHost(h, h, undefined, 0, 10, undefined, 'not connected'), weight: 50 }
  })
}

let local: Fake, dev: Fake, slow: Fake, old: Fake
beforeEach(async () => {
  loadAsks.length = 0
  costCalls.length = 0
  clockRefresh.mockClear()
  __setFleetLoadsForTesting(async (hosts) => views(hosts))
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  local = fake(['host-vitals-v1', 'host-facts-v1'], async (cmd) => cmd === 'host.vitals' ? vitalsReply(4) : facts)
  dev = fake(['host-vitals-v1', 'host-facts-v1'], async (cmd) => cmd === 'host.vitals' ? vitalsReply(19) : facts)
  slow = fake(['host-vitals-v1'], () => new Promise(() => {})) // never answers
  old = fake([], async () => ({ ok: false, error: 'unknown command' })) // predates the capability
  __setFleetConnectionsForTesting(() => new Map([
    ['__local__', [local.conn]], ['devbox', [dev.conn]], ['slowbox', [slow.conn]], ['oldbox', [old.conn]],
  ]) as never)
})
afterEach(async () => {
  // A probe answered just now begins its write on the next turn: let it begin, then land.
  await new Promise((r) => setImmediate(r))
  await eventually('the profile probes to land', () => probeWrites.running === 0)
  __setFleetConnectionsForTesting(null); __setFleetLoadsForTesting(null)
})
/** A wait for a step that must come (a clock refresh, a probe's write): the test's own timeout bounds it. */
const until = (what: string, ready: () => unknown) => eventually(what, ready, undefined, 10)

it('a host connection reads missing facts and reconsiders clocks without opening Fleet', async () => {
  let connected!: (host: string) => void
  __setFleetRefreshDeadlinesForTesting({ connectReadDelayMs: 1 })
  const off = readHostsOnConnect(cb => { connected = cb; return () => {} })
  try {
    connected('devbox')
    await until('a clock refresh', () => clockRefresh.mock.calls.length > 0)
    await fleetRefreshIdle()
    expect(dev.sends.some(s => s.cmd === 'host.vitals')).toBe(true)
    expect(dev.sends.some(s => s.cmd === 'host.facts')).toBe(true)
  } finally {
    off()
    __setFleetRefreshDeadlinesForTesting(null)
  }
})

it('a completed host read reconsiders clocks that connected before capability facts arrived', async () => {
  await startFleetRefresh(['devbox'])
  await fleetRefreshIdle()
  await until('a clock refresh', () => clockRefresh.mock.calls.length > 0)
})

it('reconsiders clocks again when the profile arrives after the vitals push', async () => {
  let answerFacts!: (value: Record<string, unknown>) => void
  const lateFacts = new Promise<Record<string, unknown>>(resolve => { answerFacts = resolve })
  dev = fake(['host-vitals-v1', 'host-facts-v1'], async cmd => cmd === 'host.vitals' ? vitalsReply(19) : lateFacts, 'i-late-facts')
  __setFleetConnectionsForTesting(() => new Map([['devbox', [dev.conn]]]) as never)
  await startFleetRefresh(['devbox'])
  await fleetRefreshIdle()
  await until('a clock refresh', () => clockRefresh.mock.calls.length > 0)
  expect((await readHostProfile('devbox')).probed).toBeUndefined()
  clockRefresh.mockClear()
  answerFacts(facts)
  await until('the clock refresh the profile brings', () => clockRefresh.mock.calls.length > 0)
  expect(clockRefresh).toHaveBeenCalledTimes(1)
  expect((await readHostProfile('devbox')).probed?.home).toBe('/home/dev')
})

describe('listFleet', () => {
  it('lists the Mac first, then every enabled host, and asks only daemons that can answer', async () => {
    // slowbox never answers: only its deadline lets the list return, its card empty (below).
    const hosts = await listFleet()
    expect(hosts.map((h) => h.host)).toEqual(['__local__', 'devbox', 'slowbox', 'oldbox'])
    const [mac, devbox, slowbox, oldbox] = hosts
    expect(mac).toMatchObject({ label: 'This computer', local: true, connection: { kind: 'local', connected: true }, sessions: { running: 4 } })
    expect(devbox).toMatchObject({ label: 'Dev box', connection: { kind: 'ssh-tunnel' }, sessions: { running: 19 }, daemon: { version: '0.6.20', startup: 'service', vitals: true } })
    expect(devbox.now).toMatchObject({ cpuUtil: 0.5, stale: false })
    expect(devbox.spend).toMatchObject({ last30dUsd: 1234.2, basis: 'list-price' })
    expect(mac.spend?.last30dUsd).toBe(2345.6)
    expect(slowbox).toMatchObject({ now: null, history: null, spend: { last30dUsd: 0 } })
    expect(oldbox).toMatchObject({ now: null, history: null, daemon: { vitals: false }, connection: { kind: 'host-network' } })
    expect(old.sends.filter((s) => s.cmd === 'host.vitals')).toHaveLength(0)
    expect(dev.sends.find((s) => s.cmd === 'host.vitals')?.params).toEqual({ days: 30 })
    expect(costCalls).toHaveLength(1)
  }, 15_000)

  it('reuses an answer for 15 s, and a host that stops answering keeps its last reading as stale', async () => {
    await listFleet()
    // The hung host's ask already outlived its deadline: not waited for twice. With timers stopped a
    // second wait on any deadline never ends, so returning at all proves none was waited on.
    await withTimersStopped(() => listFleet())
    expect(dev.sends.filter((s) => s.cmd === 'host.vitals')).toHaveLength(1)
    expect(slow.sends.filter((s) => s.cmd === 'host.vitals')).toHaveLength(1)
    // The link drops: the card keeps what it knew, its session count included, marked stale.
    ;(dev.conn as { connected: boolean }).connected = false
    const devbox = (await listFleet()).find((h) => h.host === 'devbox')!
    expect(devbox.now).toMatchObject({ cpuUtil: 0.5, stale: true })
    expect(devbox.sessions).toMatchObject({ running: expect.any(Number), source: 'host', at: expect.any(Number) }) // never "?"
    expect(dev.sends.filter((s) => s.cmd === 'host.vitals')).toHaveLength(1)
  }, 20_000)

  it('probes a host with no profile once per daemon instance, in the background', async () => {
    await listFleet()
    await until('the probe to write the profile', async () => (await readHostProfile('devbox')).probed?.os.prettyName === 'Ubuntu 24.04')
    await listFleet()
    expect(dev.sends.filter((s) => s.cmd === 'host.facts')).toHaveLength(1)
    expect(old.sends.filter((s) => s.cmd === 'host.facts')).toHaveLength(0) // no capability, no probe
    const card = (await listFleet()).find((h) => h.host === 'devbox')!
    expect(card.system).toMatchObject({ os: 'Ubuntu 24.04', cpus: 8 })
    expect(card.line).toContain('Ubuntu 24.04')
  }, 20_000)

  it('a fresh profile probed before host-caps-v1 is probed again once the daemon can say what it can do', async () => {
    const { recordProbedFacts } = await import('../../../src/core/hosts/host-profile.js')
    const { ok: _ok, ...oldFacts } = facts
    await recordProbedFacts('devbox', oldFacts as never) // fresh, but without ios/browsers/mcp
    config.hosts.devbox = { ...config.hosts.devbox, capabilities: ['GPU'] } as never
    ;(config as { local_capabilities?: string[] }).local_capabilities = ['Studio-Display']
    try {
      const withCaps = { ...facts, ios: null, browsers: [], mcp: [{ name: 'docs-mcp' }] }
      dev = fake(['host-vitals-v1', 'host-facts-v1', 'host-caps-v1'], async (cmd) => cmd === 'host.vitals' ? vitalsReply(19) : withCaps, 'i-caps')
      __setFleetConnectionsForTesting(() => new Map([['__local__', [local.conn]], ['devbox', [dev.conn]]]) as never)
      const before = (await listFleet()).find((h) => h.host === 'devbox')!
      expect(before.capabilities.unknown).toContain('mcp')
      expect(before.capabilities.tags).toContain('gpu')
      await until('the probe to write what the daemon can do', async () => (await readHostProfile('devbox')).probed?.mcp?.[0]?.name === 'docs-mcp')
      expect((await readHostProfile('devbox')).probed?.mcp).toEqual([{ name: 'docs-mcp' }])
      const after = (await listFleet()).find((h) => h.host === 'devbox')!
      expect(after.capabilities.tags).toEqual(expect.arrayContaining(['linux', 'gpu', 'mcp:docs-mcp']))
      expect(after.capabilities.unknown).not.toContain('mcp')
      expect(dev.sends.filter((s) => s.cmd === 'host.facts')).toHaveLength(1)
      // This machine has no hosts entry: its own tags come from local_capabilities.
      expect((await listFleet()).find((h) => h.host === '__local__')!.capabilities.declared).toEqual(['studio-display'])
    } finally {
      delete (config.hosts.devbox as { capabilities?: string[] }).capabilities
      delete (config as { local_capabilities?: string[] }).local_capabilities
    }
  }, 20_000)
})

describe('placement', () => {
  it('each card carries the room session placement judges the host by, never a second score', async () => {
    const hosts = await listFleet()
    expect(loadAsks).toEqual([['__local__', 'devbox', 'slowbox', 'oldbox']])
    const byHost = new Map(hosts.map((h) => [h.host, h]))
    const dev = byHost.get('devbox')!
    const judged = views(['devbox'])[0]
    expect(dev.placement).toMatchObject({ score: judged.score, busy: false, reasons: [], weight: 50 })
    expect(dev.placement.score).toBeGreaterThan(0)
    const mac = byHost.get('__local__')!
    expect(mac.placement).toMatchObject({ score: 0, busy: true, weight: 50 })
    expect(mac.placement.reasons[0]).toMatch(/^load 40 on 10 CPUs/)
    expect(mac.line).toContain('too busy for new sessions: load 40 on 10 CPUs')
    // A host placement cannot read is unknown, not "busy".
    expect(byHost.get('oldbox')!.placement).toMatchObject({ score: null, busy: null, reasons: [] })
  }, 15_000)

  it('placement that does not answer in time leaves the fields unknown and the page on time', async () => {
    // Placement never answers: only its deadline lets the card return, its fields unknown (below).
    __setFleetLoadsForTesting(() => new Promise(() => {}))
    const card = await getFleetHost('devbox')
    expect(card?.placement).toMatchObject({ score: null, busy: null, reasons: [], weight: null })
    expect(card?.now).toMatchObject({ cpuUtil: 0.5 }) // the rest of the card is there
  }, 15_000)
})

describe('the spend', () => {
  // 2026-11-20: every deploy started a cold cost report 8 s into boot (260 to 570 ms of SQLite
  // page reads on the loop thread each); the spend the cache file kept is fresh enough.
  it('a restart within the TTL shows the kept spend and starts no cost report; past it, one', async () => {
    const restart = async () => {
      await flushFleetCacheNow()
      __resetFleetCacheForTesting()
      __setFleetConnectionsForTesting(() => new Map([['__local__', [local.conn]], ['devbox', [dev.conn]]]) as never)
      await cachedFleet()
    }
    await listFleet()
    expect(costCalls).toHaveLength(1)
    await restart()
    const after = await listFleet()
    expect(after.find((h) => h.host === 'devbox')?.spend?.last30dUsd).toBeCloseTo(1234.2)
    expect(costCalls).toHaveLength(1)
    // The positive control: the kept spend past its TTL is read again.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 31 * 60_000)
      await restart()
      await listFleet()
      await until('the spend to be read again', () => costCalls.length >= 2)
      expect(costCalls).toHaveLength(2)
    } finally { vi.useRealTimers() }
  }, 20_000)

  it('a failing cost report reads as unknown, and is not asked again on every read', async () => {
    cost.fail = true
    try {
      costCalls.length = 0
      const first = await listFleet()
      expect(first.every((h) => h.spend === null)).toBe(true)
      // Not asked again (one report), and no deadline waited on a second time.
      await withTimersStopped(() => listFleet())
      expect(costCalls).toHaveLength(1)
    } finally { cost.fail = false }
  }, 20_000)
})

describe('getFleetHost', () => {
  it('asks the host at the resolution named, and knows only configured hosts', async () => {
    const card = await getFleetHost('devbox', { days: 1, bucketMinutes: 60 })
    expect(card?.host).toBe('devbox')
    expect(dev.sends.find((s) => s.cmd === 'host.vitals')?.params).toEqual({ days: 1, bucketMinutes: 60 })
    expect(await getFleetHost('offbox')).toBeNull() // disabled
    expect(await getFleetHost('nosuch')).toBeNull()
  }, 15_000)
})

describe('checkHostBootStart (the Overview\'s Set up)', () => {
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof BootStartCheckError ? e.code : String(e)))
  it('refuses a host it does not know, this Mac, and a host it has no link to now', async () => {
    bootConn.conn = null
    expect(await code(checkHostBootStart('nosuch'))).toBe('unknown_host')
    expect(await code(checkHostBootStart('offbox'))).toBe('unknown_host')
    expect(await code(checkHostBootStart('__local__'))).toBe('not_remote')
    expect(await code(checkHostBootStart('devbox'))).toBe('not_connected')
  })
  it('asks the host\'s keeper once and answers the card after it', async () => {
    let checks = 0
    bootConn.conn = { checkBootStart: async () => { checks++ } }
    const card = await checkHostBootStart('devbox')
    expect(checks).toBe(1)
    expect(card.host).toBe('devbox')
    bootConn.conn = { checkBootStart: async () => { throw new Error('ssh: connection reset') } }
    const err = await checkHostBootStart('devbox').catch((e) => e)
    expect(err).toBeInstanceOf(BootStartCheckError)
    expect(err).toMatchObject({ code: 'check_failed', message: 'Walnut could not check Dev box: ssh: connection reset' })
    bootConn.conn = null
  }, 15_000)
})

describe('a reading kept until the next one comes (2026-11-04: "cache should cache for long tie until the real data come")', () => {
  it('hours later, with the host gone and the server restarted, every value stays on the card, marked stale', async () => {
    await startFleetRefresh(['__local__', 'devbox'])
    await fleetRefreshIdle()
    await flushFleetCacheNow()
    const fresh = (await cachedFleet()).hosts.find((h) => h.host === 'devbox')!
    expect(fresh.sessions).toMatchObject({ running: 19, source: 'host' })
    expect(fresh.spend?.last30dUsd).toBeCloseTo(1234.2)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 3 * 3_600_000)
      ;(dev.conn as { connected: boolean }).connected = false
      cost.fail = true
      // A restart: the server's memory is gone, only the file is left.
      __setFleetConnectionsForTesting(() => new Map([['__local__', [local.conn]], ['devbox', [dev.conn]]]) as never)
      const later = (await cachedFleet()).hosts.find((h) => h.host === 'devbox')!
      expect(later.now).toMatchObject({ cpuUtil: 0.5, stale: true })
      expect(later.sessions).toMatchObject({ running: 19, source: 'host', at: fresh.now!.at })
      expect(later.history?.windows.length).toBeGreaterThan(0)
      expect(later.spend?.last30dUsd).toBeCloseTo(1234.2)
      expect(later.readAt).toBe(fresh.readAt)
      // A cost report that fails now keeps the spend it read before.
      await listFleet()
      expect((await cachedFleet()).hosts.find((h) => h.host === 'devbox')!.spend?.last30dUsd).toBeCloseTo(1234.2)
    } finally {
      vi.useRealTimers()
      cost.fail = false
    }
  }, 20_000)
})

describe('a machine in config twice (found in ~/.ssh/config, then joined)', () => {
  it('is listed and read once, as the joined machine', async () => {
    // oldbox joined the host network; its own address is the found row's HostName.
    const hosts = config.hosts as Record<string, unknown>
    hosts['oldbox-ssh'] = { hostname: '10.20.30.40', discovered: true }
    ;(config as { net?: unknown }).net = { enabled: true, where: { ['e'.repeat(64)]: { addrs: ['10.20.30.40:5000'], self: ['10.20.30.40:5000'] } } }
    const found = fake(['host-vitals-v1', 'host-facts-v1'], async (cmd) => cmd === 'host.vitals' ? vitalsReply(2) : facts, 'i-found')
    __setFleetConnectionsForTesting(() => new Map([
      ['__local__', [local.conn]], ['devbox', [dev.conn]], ['oldbox', [old.conn]], ['oldbox-ssh', [found.conn]],
    ]) as never)
    try {
      const listed = (await listFleet()).map((h) => h.host)
      expect(listed).toContain('oldbox')
      expect(listed).not.toContain('oldbox-ssh')
      expect(loadAsks.flat()).not.toContain('oldbox-ssh')
      const { started } = await startFleetRefresh()
      expect(started).toContain('oldbox')
      expect(started).not.toContain('oldbox-ssh')
      await fleetRefreshIdle()
      expect((await cachedFleet()).hosts.map((h) => h.host)).not.toContain('oldbox-ssh')
      expect(found.sends).toHaveLength(0) // no list asked it anything
      // Asked for by its own alias (host_get from a session still on it, Set up), it is still found.
      expect((await getFleetHost('oldbox-ssh'))?.host).toBe('oldbox-ssh')
      bootConn.conn = null
      await expect(checkHostBootStart('oldbox-ssh')).rejects.toMatchObject({ code: 'not_connected' })
    } finally {
      delete hosts['oldbox-ssh']
      delete (config as { net?: unknown }).net
    }
  }, 20_000)
})

// a3b land 2 review L4: a host that runs a SECOND Walnut's one service still runs this Walnut's
// server as a separate program there: the card says "Walnut service" only for this Walnut's own.
describe('the card names the one Walnut service only when it is this Walnut\'s', () => {
  it.each([
    ['this Walnut\'s service', { serves: 'walnut-serve', serviceHome: WALNUT_HOME }, 'walnut-serve'],
    ['another Walnut\'s service', { serves: 'walnut-serve', serviceHome: '/home/other/.open-walnut' }, undefined],
    ['a service whose home was not said', { serves: 'walnut-serve', serviceHome: null }, undefined],
    ['the daemon', { serves: 'daemon', serviceHome: null }, undefined],
  ] as const)('%s', async (_what, servesAs, serves) => {
    dev.conn.servesAs = servesAs
    const card = await getFleetHost('devbox')
    expect(card?.daemon?.serves).toBe(serves)
  })
})

// The leader switch makes a machine lead only when the version there, and the version its launcher
// goes back to, say they can (src/providers/service-roles.ts): both reach the card host_get shows.
describe('the card carries what the host\'s versions can be as its one Walnut service', () => {
  it('serviceRoles from hello and the launcher\'s goodRoles; nothing from a host that says nothing', async () => {
    dev.conn.serviceRoles = ['replica', 'leader']
    dev.conn.launcher = { current: '/v/cur/walnut', good: '/v/good/walnut', phase: 'committed', since: 1, goodRoles: ['replica', 'leader'] }
    const card = await getFleetHost('devbox')
    expect(card?.daemon?.serviceRoles).toEqual(['replica', 'leader'])
    expect(card?.daemon?.launcher?.goodRoles).toEqual(['replica', 'leader'])
    delete dev.conn.serviceRoles
    dev.conn.launcher = { current: '/v/cur/walnut', good: '/v/good/walnut', phase: 'committed', since: 1 }
    const older = await getFleetHost('devbox')
    expect(older?.daemon).not.toHaveProperty('serviceRoles')
    expect(older?.daemon?.launcher).not.toHaveProperty('goodRoles')
  })
})
