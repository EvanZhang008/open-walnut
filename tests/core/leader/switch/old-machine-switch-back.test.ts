/**
 * Every leader switch finds the old machine's daemon ready, there and back and again (host-follow.ts
 * configureOldMachineHostService and its take-backs; daemon-standalone.ts adoptCommandHome,
 * speakerHomeOf), on two REAL daemon twins, one per machine, linked as the servers link them: the
 * leader to its own daemon and to the other machine's, and a new leader declares its move on both.
 *
 *   four switches   A -> B -> A -> B -> A: the old machine's own daemon takes the follower of the new leader's
 *                   data dir (on a switch back a home this Walnut left there, on a third switch an alias of
 *                   where it is now) and keeps it under that very home, the one the switch's service role
 *                   names (service-mode.ts takes only a spec whose home is that one); its server's
 *                   follower.hello is let in before the new leader's declared move reaches that daemon; the
 *                   new leader's move is taken on both daemons; its first lead takes back what its home's
 *                   handover left on its own daemon; one follower of the Walnut in all, on the old machine's
 *                   daemon
 *   a rollback      a switch back that does not happen takes its follower back (the handover undone)
 *   a stale socket  a server whose Walnut moved away from its home is refused for another home's follower too
 *   an older daemon one without host-server-switch-back-v1 (host-follow-ready.ts) refuses a switch back at its
 *                   preflight, before anything changes, and never a first switch; the switch command's
 *                   preflight hears it through the old leader's begin, and writes nothing
 *
 * 2026-11-30: the mac-shaped rehearsal's switch back rolled back, "this machine's daemon refused the host
 * service: this Walnut moved to another data dir": the old machine's daemon read the follower's home as the
 * home its socket spoke as, and refused the rollback's take-back the same way; its follower's hello was
 * refused until the new leader's move back reached that daemon.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-switch-back'))

import { configureOldMachineHostService, hostServiceRecordFile, removeSwitchHostService, undoHandoverHostSteps, type OwnDaemon } from '../../../../src/core/leader/switch/host-follow.js'
import { followerSpecsFor } from '../../../../src/binary/service-mode.js'
import { oldMachineDaemonRefusal, SWITCH_BACK_CAPABILITY } from '../../../../src/core/leader/switch/host-follow-ready.js'
import { beforeHandoverRefusal, setHandoverHostSteps, type HostStepsContext } from '../../../../src/core/leader/switch/handover-host-steps.js'
import { hostFollowSteps } from '../../../../src/core/leader/switch/host-follow-steps.js'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { switchStateFile } from '../../../../src/core/leader/switch/flow.js'
import { readMarker, writePromoted } from '../../../../src/core/leader/switch/records.js'
import type { SwitchSide } from '../../../../src/core/leader/switch/side.js'
import YAML from 'yaml'
import { bootStandbyTwin, type StandbyTwin } from '../../standby/twin-link.js'
import { testBun } from '../../../helpers/bun-runtime.js'

const BUN = testBun()
type Side = 'a' | 'b'
type Linked = OwnDaemon & { hasCapability(name: string): boolean; said: Record<string, unknown> }

describe.skipIf(!BUN)('every switch finds the old machine\'s daemon ready: there, back, and again (two real daemon twins)', () => {
  let dir = ''
  const twins = {} as Record<Side, StandbyTwin>

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-switch-back-'))
    for (const k of ['a', 'b'] as const) twins[k] = await bootStandbyTwin(path.join(dir, `machine-${k}`), BUN!)
  }, 120_000)
  afterAll(async () => {
    for (const t of Object.values(twins)) await t?.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const other = (k: Side): Side => (k === 'a' ? 'b' : 'a')
  /** A fresh server socket on machine `k`'s daemon that speaks for `home` (as a server's link does at connect). */
  async function socketOn(k: Side, home: string, walnutId: string, extra: Record<string, unknown> = {}): Promise<Linked> {
    twins[k].drop()
    const link = await twins[k].connect()
    const said = await link.send('leader.configure', { home, walnutId, backup: false, ...extra }, 10_000) as Record<string, unknown>
    expect(said.ok, String(said.error ?? '')).toBe(true)
    return { send: (cmd, payload, ms) => link.send(cmd, payload, ms) as Promise<Record<string, unknown>>, hasCapability: (n) => link.hasCapability!(n), said }
  }
  /** The follower spec files machine `k`'s daemon keeps for `walnutId`. */
  const savedOn = (k: Side, walnutId: string) => {
    const at = path.join(dir, `machine-${k}`, 'daemon', 'host-server')
    return (fs.existsSync(at) ? fs.readdirSync(at) : []).filter((n) => n.endsWith('.json'))
      .map((n) => JSON.parse(fs.readFileSync(path.join(at, n), 'utf8')) as { spec: { home: string; walnutId: string }; token: string })
      .filter((s) => s.spec.walnutId === walnutId)
  }
  /** The homes those specs are kept under. */
  const specsOn = (k: Side, walnutId: string) => savedOn(k, walnutId).map((s) => s.spec.home)
  const stateOf = async (d: OwnDaemon, home: string) => ((await d.send('server.status', { home }, 10_000)) as { status?: { state?: string }; error?: string })
  /** This test's two data dirs (fresh paths per test, so the twins' alias files never mix two tests). */
  const homesFor = (name: string): Record<Side, string> => {
    const h = { a: path.join(dir, name, 'a-home'), b: path.join(dir, name, 'b-home') }
    for (const p of Object.values(h)) fs.mkdirSync(p, { recursive: true })
    return h
  }
  /** The old machine's host service for the switch from `from` to its other machine (a sleeping shell as the program). */
  const configureFrom = (from: Side, own: OwnDaemon, homes: Record<Side, string>, walnutId: string, n: number, name: string) => configureOldMachineHostService({
    daemon: own, home: homes[from], leaderHome: homes[other(from)], walnutId, hostKey: `machine-${from}`, port: 41_400 + n, switchId: `${name}-${n}`, dialLeaderDoor: false,
    dirs: { dataDir: path.join(dir, name, `svc-${n}`, 'data'), logFile: path.join(dir, name, `svc-${n}`, 'logs', 'server.log'), runDir: path.join(dir, name, `svc-${n}`, 'run') },
    program: { command: '/bin/sh', prefix: ['-c', 'exec sleep 300', 'walnut'] },
  })

  it('four switches A -> B -> A -> B -> A: each old machine\'s daemon keeps the new leader\'s follower under its home, each new leader takes back what its home left, one follower in all', async () => {
    const W = 'beadfeed'.repeat(4)
    const homes = homesFor('round-trip')
    // A leads: its link to its own daemon, and its copy link to B's.
    let own = await socketOn('a', homes.a, W)
    await socketOn('b', homes.a, W)
    let from: Side = 'a'
    let newLeaderOnOld: Linked | null = null
    for (let n = 1; n <= 4; n++) {
      const to = other(from)
      const step = `switch ${n} (${from} -> ${to})`
      const r = await configureFrom(from, own, homes, W, n, 'round-trip')
      expect(r.ok, `${step}: ${r.ok ? '' : r.why}`).toBe(true)
      expect(r.ok && r.specHome, step).toBe(homes[to])
      // Kept under the new leader's home as the switch names it (the one spec the service role there takes), and it runs.
      expect(specsOn(from, W), step).toEqual([homes[to]])
      expect(followerSpecsFor(path.join(dir, `machine-${from}`, 'daemon'), homes[to]), step).toHaveLength(1)
      await vi.waitFor(async () => expect((await stateOf(own, homes[to])).status?.state, step).toBe('running'), { timeout: 20_000 })
      // Its server's follower.hello names the home it follows, and is let in before the new leader reaches
      // this daemon (it may never: the old machine dials the new leader's door).
      const follower = await twins[from].open()
      const hello = await follower.send('follower.hello', { home: homes[to], walnutId: W, token: savedOn(from, W)[0]!.token }, 10_000) as { ok?: boolean; error?: string; walnutId?: string; home?: string }
      expect(hello, `${step}: ${hello.error ?? ''}`).toMatchObject({ ok: true, walnutId: W })
      // The home its journal is kept by (journalStats, follower.op: the follower's home). From the switch back on it is
      // this Walnut's first home on that daemon (A's, which led first on both), the home every drain is read as there,
      // so one journal: none drained twice, none left. The first switch's is the new leader's own, a home the
      // daemon does not know yet.
      expect(hello.home, step).toBe(n === 1 ? homes.b : homes.a)
      // The new leader commits and declares its move on the daemons it reaches: the old machine's, and its own.
      const moved = { movedFrom: homes[from], formerHomes: [homes[from]] }
      newLeaderOnOld = await socketOn(from, homes[to], W, moved)
      expect(newLeaderOnOld.said.moveNotTaken, step).toBeUndefined()
      own = await socketOn(to, homes[to], W, moved)
      expect(own.said.moveNotTaken, step).toBeUndefined()
      // Once the move is declared there, the follower is kept by that first home on every switch, the first's included.
      expect(((await follower.send('follower.status', {}, 10_000)) as { home?: string }).home, step).toBe(homes.a)
      follower.close()
      // Its first lead takes back what its home's handover left on its own daemon (nothing before the first switch back).
      const back = await removeSwitchHostService({ daemon: own, home: homes[to] })
      expect(back, step).toEqual({ ok: true, removed: n > 1 })
      expect(fs.existsSync(hostServiceRecordFile(homes[to])), step).toBe(false)
      // One follower of the Walnut in all: the one this switch set up, on the old machine's daemon.
      expect(specsOn(to, W), step).toEqual([])
      expect(specsOn(from, W), step).toEqual([homes[to]])
      // The old machine's follower is the new leader's to read there, by the home it leads from.
      expect((await stateOf(newLeaderOnOld, homes[to])).status?.state, step).toBe('running')
      from = to
    }
    // The new leader's manager removes it there (as a host it no longer runs a server on).
    expect((await newLeaderOnOld!.send('server.configure', { home: homes.a, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOn('b', W)).toEqual([])
  }, 240_000)

  it('a switch back that does not happen takes its follower back on the old machine\'s daemon (the handover undone)', async () => {
    const W = 'decade00'.repeat(4)
    const homes = homesFor('rollback')
    // Switch 1 (A -> B) done: B leads, its move declared on both daemons.
    const aOwn = await socketOn('a', homes.a, W)
    await socketOn('b', homes.a, W)
    expect((await configureFrom('a', aOwn, homes, W, 11, 'rollback')).ok).toBe(true)
    const moved = { movedFrom: homes.a, formerHomes: [homes.a] }
    const bOnA = await socketOn('a', homes.b, W, moved)
    const bOwn = await socketOn('b', homes.b, W, moved)
    // The switch back starts: B sets up A's follower on its own daemon, under the home this Walnut left there.
    const r = await configureFrom('b', bOwn, homes, W, 12, 'rollback')
    expect(r.ok, r.ok ? '' : r.why).toBe(true)
    expect(specsOn('b', W)).toEqual([homes.a])
    // A never commits: B's handover is undone while its server leads on.
    const undone = await undoHandoverHostSteps({ home: homes.b, walnutId: W, machineId: 'machine-b', daemon: { ...bOwn, recheckTriggers: () => {}, pushBridgeConfig: () => {} } })
    expect(undone.ok && undone.hostService, undone.ok ? '' : undone.why).toBe(true)
    expect(specsOn('b', W)).toEqual([])
    expect(fs.existsSync(hostServiceRecordFile(homes.b))).toBe(false)
    // Switch 1's follower on A's daemon is untouched; B, leading, removes it there.
    expect(specsOn('a', W)).toEqual([homes.b])
    expect((await bOnA.send('server.configure', { home: homes.b, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOn('a', W)).toEqual([])
  }, 120_000)

  it('a server whose Walnut moved away from its home is refused for another home\'s follower too, and the one where it is now is not', async () => {
    const W = 'facade00'.repeat(4)
    const homes = homesFor('stale')
    // A's old server keeps its socket on its own daemon open past the move.
    const stale = await twins.a.open()
    expect((await stale.send('leader.configure', { home: homes.a, walnutId: W, backup: false }, 10_000) as { ok?: boolean }).ok).toBe(true)
    const staleOwn = { send: (cmd: string, p: Record<string, unknown>, ms?: number) => stale.send(cmd, p, ms) as Promise<Record<string, unknown>>, hasCapability: (n: string) => stale.hasCapability!(n) }
    expect((await configureFrom('a', staleOwn, homes, W, 21, 'stale')).ok).toBe(true)
    // B leads and declares its move on A's daemon.
    const bOnA = await socketOn('a', homes.b, W, { movedFrom: homes.a, formerHomes: [homes.a] })
    // The old socket speaks for a home this Walnut left here: refused, whichever home's follower it names.
    for (const home of [homes.b, homes.a]) {
      for (const cmd of ['server.status', 'server.configure'] as const) {
        const said = await staleOwn.send(cmd, cmd === 'server.status' ? { home } : { home, spec: null }, 10_000)
        expect(said, `${cmd} ${home}`).toMatchObject({ ok: false, errorKind: 'walnut_home_busy', movedTo: homes.b })
      }
    }
    expect(specsOn('a', W)).toEqual([homes.b])
    stale.close()
    // The socket that speaks from where the Walnut is now reads and removes it by either of its homes.
    expect((await stateOf(bOnA, homes.a)).status?.state).toBe('running')
    expect((await bOnA.send('server.configure', { home: homes.b, spec: null }, 15_000)).ok).toBe(true)
    expect(specsOn('a', W)).toEqual([])
  }, 120_000)
  it('a daemon older than host-server-switch-back-v1 refuses a switch back before it starts, never a first switch, and says how to update it', async () => {
    const W = 'feedface'.repeat(4)
    const homes = homesFor('older')
    const aOwn = await socketOn('a', homes.a, W)
    await socketOn('b', homes.a, W)
    /** `d` as a daemon with the other home but not the switch back says it, every command it is sent kept. */
    const older = (d: Linked, sent: string[]): OwnDaemon => ({
      send: (cmd, p, ms) => { sent.push(cmd); return d.send(cmd, p, ms) },
      hasCapability: (n) => n !== SWITCH_BACK_CAPABILITY && d.hasCapability(n),
    })
    // The first switch (A -> B): B's home is new to A's daemon, which reads it, and the switch goes on.
    const firstSent: string[] = []
    expect(await oldMachineDaemonRefusal({ home: homes.a, leaderHome: homes.b, daemon: older(aOwn, firstSent) })).toBeNull()
    expect(firstSent).toEqual(['server.status'])
    expect((await configureFrom('a', aOwn, homes, W, 31, 'older')).ok).toBe(true)
    const moved = { movedFrom: homes.a, formerHomes: [homes.a] }
    const bOnA = await socketOn('a', homes.b, W, moved)
    const bOwn = await socketOn('b', homes.b, W, moved)
    // The switch back from B: B's home was made by that switch (its promotion record), so its daemon keeps A's home.
    writePromoted(homes.b, { switchId: 'older-31', state: 'led', to: 'machine-b', fromHomeOnHosts: homes.a, at: new Date().toISOString() })
    const sent: string[] = []
    const why = await oldMachineDaemonRefusal({ home: homes.b, leaderHome: homes.a, daemon: older(bOwn, sent) })
    expect(why).toContain(`this machine's Walnut server is older than host-server-switch-back-v1, and the new leader's data dir (${homes.a}) is a home this Walnut used before on it`)
    expect(why).toContain('Update this machine\'s Walnut server first (host_daemon_update): Walnut updates itself on this machine when it starts')
    expect(sent).toEqual([])
    // With the capability, the same daemon takes it.
    expect(await oldMachineDaemonRefusal({ home: homes.b, leaderHome: homes.a, daemon: bOwn })).toBeNull()
    // A daemon that reads that home as one this Walnut left (an older daemon's own answer, 2026-11-30), with no
    // promotion record here: refused the same way; a read it cannot give is no answer (the configure decides).
    const answering = (said: Record<string, unknown> | Error): OwnDaemon => ({ send: async () => { if (said instanceof Error) throw said; return said }, hasCapability: (n) => n !== SWITCH_BACK_CAPABILITY })
    expect(await oldMachineDaemonRefusal({ home: homes.a, leaderHome: homes.b, daemon: answering({ ok: false, errorKind: 'walnut_home_busy', error: 'this Walnut moved to another data dir: x' }) })).toContain('older than host-server-switch-back-v1')
    expect(await oldMachineDaemonRefusal({ home: homes.a, leaderHome: homes.b, daemon: answering(new Error('no link to the daemon')) })).toBeNull()
    // A daemon older than the other home keeps the follower under this home, which it takes: nothing to refuse.
    expect(await oldMachineDaemonRefusal({ home: homes.b, leaderHome: homes.a, daemon: { send: bOwn.send, hasCapability: () => false } })).toBeNull()

    // The switch command's preflight, through the old leader's begin and the real host steps: refused, and nothing changes.
    fs.writeFileSync(path.join(homes.b, 'config.yaml'), YAML.stringify({
      experimental: { switchable_leader: true },
      leader_switch: {
        witnesses: [{ id: 'w1', machine: 'machine-a' }, { id: 'w2', machine: 'machine-b' }, { id: 'w3', url: 'https://k.example/leader-witness', key: 'ab'.repeat(32) }],
        machines: [
          { id: 'machine-a', home: homes.a, standby_dir: path.join(dir, 'older', 'a-standby'), port: 4991, doors: ['wss://a.example/host-door'], host_key: 'machine-a' },
          { id: 'machine-b', home: homes.b, standby_dir: path.join(dir, 'older', 'b-standby'), port: 4992, doors: ['wss://b.example/host-door'], host_key: 'machine-b' },
        ],
      },
    }))
    const daemonSent: string[] = []
    setHandoverHostSteps({ ...hostFollowSteps, oldMachineDaemonRefusal: (o) => oldMachineDaemonRefusal({ ...o, daemon: older(bOwn, daemonSent) }) })
    const asked: string[] = []
    const machine = (id: string, home: string) => ({ id, home, standbyDir: path.join(dir, 'older', `${id}-standby`), port: 1, doors: ['wss://x.example/host-door'], hostKey: id })
    const side = {
      machine: machine('machine-b', homes.b),
      runningServer: () => ({ pid: process.pid, port: 4992 }),
      standbyServer: () => null,
      async api(method: string, url: string, body?: { to?: string; switchId?: string }) {
        asked.push(`${method} ${url}`)
        if (method === 'GET' && url === '/api/leader/status') return { status: 200, json: { version: '1', permit: { mayAct: true, state: 'leading' }, homeOnHosts: { home: homes.b, formerHomes: [] }, daemonShape: 'program' } }
        // The begin route's own step (web/routes/leader-switch.ts): the host steps' look ahead, its answer as the route gives it.
        if (method === 'POST' && url === '/api/leader/switch/begin') {
          const c: HostStepsContext = { home: homes.b, walnutId: W, machineId: 'machine-b', self: machine('machine-b', homes.b), target: machine('machine-a', homes.a), commitWindowMs: 300_000, switchId: body?.switchId, log: () => {} }
          const notReady = await beforeHandoverRefusal(c)
          return notReady ? { status: 409, json: { ok: false, why: notReady.why, code: notReady.code, machine: 'machine-b' } } : { status: 200, json: { ok: true } }
        }
        return { status: 404, json: null }
      },
    } as unknown as SwitchSide
    const held = { kind: 'renew', holder: 'machine-b', by: 'machine-b', number: 10, nonce: 'n', validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0 }
    try {
      await expect(runSourceJob({ home: homes.b, to: 'machine-a', side, notes: null, readWitnesses: async () => ({ standing: held, answered: 3 }) as never, setServiceRole: async () => ({ changed: false }) as never }))
        .rejects.toThrow(/the old leader refused the switch: this machine's Walnut server is older than host-server-switch-back-v1/)
    } finally { setHandoverHostSteps(null) }
    expect(asked).toEqual(['GET /api/leader/status', 'POST /api/leader/switch/begin'])
    expect(daemonSent).toEqual([])
    expect(fs.existsSync(switchStateFile(homes.b))).toBe(false)
    expect(readMarker(homes.b)).toBeNull()
    expect(fs.existsSync(hostServiceRecordFile(homes.b))).toBe(false)
    expect(specsOn('b', W)).toEqual([])
    // Switch 1's follower on A's daemon: B, leading, removes it there.
    expect((await bOnA.send('server.configure', { home: homes.b, spec: null }, 15_000)).ok).toBe(true)
  }, 120_000)
})
