/**
 * A host replica names the leader's own machine by the `leader_name` its config copy carries, and drops the name
 * when the leader no longer has a host row of its own, every piece a real process (tests/helpers/replica-cluster.ts).
 *
 * After a leader switch the leader's config holds a host row for its own machine (the machine's `host_key` in
 * `leader_switch.machines`). The leader sends its replicas a copy-only config row `leader_name` (that row's label,
 * else its key; replication/config-allowlist.ts withHostsRunSessions, leader/switch/own-host-row.ts ownMachineLabelOf),
 * and a replica answering by itself gives it as GET /api/config `serverMachine` (web/server-machine.ts).
 *
 *   baseline  a Mac leading as always has no own row: the replica's config has no serverMachine
 *   named     the own row is set on the leader: the replica's copy gets leader_name and, with the Mac asleep,
 *             GET /api/config says serverMachine 'Alpha box'
 *   dropped   the leader loses the row: its next copy carries no leader_name, the replica's copy drops it and
 *             GET /api/config has no serverMachine key at all
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startReplicaCluster, waitFor, type ReplicaCluster } from '../helpers/replica-cluster.js'

const RUN = process.platform !== 'win32'

describe.skipIf(!RUN)('a host replica of a leader that has a host row of its own', () => {
  let c: ReplicaCluster
  let token = ''
  let tmp = ''

  /** The replica's copy of the config (cache/replica/config.json: `rows` holds each row the leader sent); null while there is none. */
  const copy = (): { rows?: Record<string, { value?: unknown }> } | null => {
    try { return JSON.parse(fs.readFileSync(path.join(c.replicaData, 'cache', 'replica', 'config.json'), 'utf8')) } catch { return null }
  }
  /** The leader_name row of that copy; undefined when the copy has none (or there is no copy yet). */
  const leaderNameRow = (): unknown => copy()?.rows?.leader_name?.value

  /** The replica's own answer to GET /api/config with the Mac asleep (it answers by itself). */
  async function configWhileAsleep(): Promise<any> {
    c.sleepMac()
    try {
      await c.waitAway(token)
      const r = await c.replica('GET', '/api/config', { token })
      expect(r.status, r.text.slice(0, 400)).toBe(200)
      return r.json
    } finally {
      c.wakeMac()
    }
  }

  async function putConfig(body: unknown): Promise<void> {
    const r = await c.mac('PUT', '/api/config', body)
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200)
  }

  beforeAll(async () => {
    c = await startReplicaCluster({ twin: 'source' })
    token = await c.pairDevice('acme-phone')
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-name-e2e-'))
  }, 600_000)

  afterAll(async () => {
    await c?.stop()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  }, 120_000)

  it('names the leader\'s machine while its row is there and drops the name when the row goes', async () => {
    // Baseline: a Mac leading as always has no own row, so the replica names no machine.
    const before = await configWhileAsleep()
    expect(before.serverMachine).toBeUndefined()
    expect('serverMachine' in before).toBe(false)

    // The leader learns it is switchable and which machine it is.
    await putConfig({ experimental: { switchable_leader: true } })
    const hosts = await c.mac('GET', '/api/leader-hosts')
    expect(hosts.status, JSON.stringify(hosts.json).slice(0, 400)).toBe(200)
    const machine = hosts.json?.here?.machine as string | null | undefined
    expect(machine, 'GET /api/leader-hosts here.machine').toBeTruthy()

    // The own row: leader_switch names this machine with host_key alpha-box, and hosts has the row (enabled false:
    // the leader never dials it).
    const dir = (name: string) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d }
    const switchSection = (hostKey?: string) => ({
      witnesses: [{ id: 'w1', dir: dir('w1') }, { id: 'w2', dir: dir('w2') }, { id: 'w3', dir: dir('w3') }],
      machines: [
        { id: machine, home: dir('home-a'), standby_dir: dir('standby-a'), port: 3456, ...(hostKey ? { host_key: hostKey } : {}) },
        { id: 'other-machine-id', home: dir('home-b'), standby_dir: dir('standby-b'), port: 3456 },
      ],
    })
    await putConfig({
      leader_switch: switchSection('alpha-box'),
      hosts: { 'alpha-box': { hostname: 'alpha.example.net', label: 'Alpha box', enabled: false } },
    })
    const own = await c.mac('GET', '/api/leader-hosts')
    expect(own.json?.here?.label, 'the leader reads its own row').toBe('Alpha box')

    // The round lands: the replica's copy holds leader_name, and by itself it says serverMachine.
    await waitFor(() => leaderNameRow() !== undefined, 120_000, 'leader_name in the replica\'s config copy')
    expect(leaderNameRow()).toBe('Alpha box')
    const named = await configWhileAsleep()
    expect(named.serverMachine).toBe('Alpha box')

    // Switch back: leader_switch no longer names the host row as this machine's (the hosts guard keeps an own row
    // while it does), so the row stays in hosts but is a remote host's again, and the leader has no row of its own.
    await putConfig({ leader_switch: switchSection() })
    const gone = await c.mac('GET', '/api/leader-hosts')
    expect(gone.json?.here?.label ?? null, 'the leader reads no row of its own').toBeNull()
    await waitFor(() => copy() !== null && leaderNameRow() === undefined, 120_000, 'leader_name dropped from the replica\'s config copy')
    const dropped = await configWhileAsleep()
    expect('serverMachine' in dropped, JSON.stringify(dropped.serverMachine)).toBe(false)
  }, 300_000)
})
