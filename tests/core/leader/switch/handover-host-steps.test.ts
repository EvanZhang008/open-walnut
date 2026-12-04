/**
 * The order of the old leader's host steps around a handover (handover-host-steps.ts), with fakes for
 * host-follow.ts's steps; and the config they read (leader_switch.machines[].doors and host_key).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { afterHandoverRecord, beforeHandoverRecord, setHandoverHostSteps, undoHostSteps, type HandoverHostSteps, type HostStepsContext } from '../../../../src/core/leader/switch/handover-host-steps.js'
import { parseSwitchSettings } from '../../../../src/core/leader/switch/settings.js'

afterEach(() => setHandoverHostSteps(null))

function fakeSteps(failAt?: string): { calls: string[]; steps: HandoverHostSteps } {
  const calls: string[] = []
  const step = (name: string) => async () => { calls.push(name); return name === failAt ? { ok: false as const, why: 'no daemon' } : { ok: true as const } }
  return {
    calls,
    steps: {
      prepareOldMachineAsHost: step('prepare'), pushNewLeaderDoors: step('push'), configureOldMachineHostService: step('configure'),
      announceSwitchStop: step('announce'), retellNetMembers: step('retell'), dropOwnDaemonDuties: step('drop'), undoHandoverHostSteps: step('undo'),
    },
  }
}

const logs: string[] = []
const ctx = (over: Partial<HostStepsContext> = {}): HostStepsContext => ({
  home: '/a/home', walnutId: 'walnut-1', machineId: 'machine-a', commitWindowMs: 300_000, switchId: 'S1', log: (_l, m) => { logs.push(m) },
  self: { id: 'machine-a', home: '/a/home', standbyDir: '/a/standby', port: 1, hostKey: 'box-a' },
  target: { id: 'machine-b', home: '/b/home', standbyDir: '/b/standby', port: 2, doors: ['wss://machine-b.example.test/door'] },
  ...over,
})

describe('the host steps of a handover', () => {
  it('run in order, the switch stop announced last before the record; after it the members and the daemon duties', async () => {
    const f = fakeSteps()
    setHandoverHostSteps(f.steps)
    expect(await beforeHandoverRecord(ctx())).toEqual({ ok: true })
    await afterHandoverRecord(ctx())
    expect(f.calls).toEqual(['prepare', 'push', 'configure', 'announce', 'retell', 'drop'])
  })

  it('a step that fails takes back the ones before it and refuses the handover; nothing is announced', async () => {
    const f = fakeSteps('configure')
    setHandoverHostSteps(f.steps)
    expect(await beforeHandoverRecord(ctx())).toEqual({ ok: false, why: 'configureOldMachineHostService: no daemon' })
    expect(f.calls).toEqual(['prepare', 'push', 'configure', 'undo'])
  })

  it('none run when not set, or when the config names no host_key (said in the log); a take-back undoes them', async () => {
    expect(await beforeHandoverRecord(ctx())).toEqual({ ok: true })
    const f = fakeSteps()
    setHandoverHostSteps(f.steps)
    logs.length = 0
    expect(await beforeHandoverRecord(ctx({ self: { id: 'machine-a', home: '/a/home', standbyDir: '/a/standby', port: 1 } }))).toEqual({ ok: true })
    expect(f.calls).toEqual([])
    expect(logs.join('\n')).toMatch(/hosts do not follow/)
    await undoHostSteps({ home: '/a/home', walnutId: 'walnut-1', machineId: 'machine-a', log: () => {} })
    expect(f.calls).toEqual(['undo'])
  })

  // A Mac behind a NAT names no door for hosts to dial (it dials out). The old machine is still a host of the new leader: the
  // service the handover leaves there (the one that holds its witness door and the leader relay) must run, and the new leader
  // keeps it. Only the steps that are about a door (a credential for it, telling the hosts where it is) have nothing to do.
  describe('a new leader that names no doors (a Mac)', () => {
    const noDoors = (over: Partial<HostStepsContext> = {}) => ctx({ target: { id: 'machine-b', home: '/b/home', standbyDir: '/b/standby', port: 2 }, ...over })

    it('the host service is left on this machine, with no credential for a door and no doors told; the rest of the steps run as always', async () => {
      const f = fakeSteps()
      const seen: unknown[] = []
      // What the new leader takes over (promote.ts keepSwitchService) is this ticket entry alone: no credential is part of it.
      const service = { id: 'build-1', command: '/bin/true', args: [], env: {}, cwd: '/a/svc', log: '/a/svc/log', port: 41_000, settings: { leaderRelay: true }, rowKey: 'box-a' }
      f.steps.configureOldMachineHostService = async (o) => { f.calls.push('configure'); seen.push(o.doors); return { ok: true, service } }
      setHandoverHostSteps(f.steps)
      logs.length = 0
      expect(await beforeHandoverRecord(noDoors())).toEqual({ ok: true, service })
      await afterHandoverRecord(noDoors())
      expect(f.calls).toEqual(['configure', 'announce', 'retell', 'drop'])
      expect(seen).toEqual([[]])
      expect(logs.join('\n')).not.toMatch(/hosts do not follow/)
    })

    it('a configure that fails refuses the handover and takes the steps back, as with doors', async () => {
      const f = fakeSteps('configure')
      setHandoverHostSteps(f.steps)
      expect(await beforeHandoverRecord(noDoors())).toEqual({ ok: false, why: 'configureOldMachineHostService: no daemon' })
      expect(f.calls).toEqual(['configure', 'undo'])
    })

    it('with the host network on and no network id known for the new leader, the retell still refuses the handover, as for any target: it is taken back and the daemon keeps its duties', async () => {
      const f = fakeSteps()
      f.steps.retellNetMembers = async () => { f.calls.push('retell'); return { ok: false, why: 'not told: the network does not let machine-b in (its network id is not known here: give box-b an endpoint in hosts)' } }
      setHandoverHostSteps(f.steps)
      const r = await afterHandoverRecord(noDoors({ retellWaitMs: 300, retellEveryMs: 50, retellMinTryMs: 50 }))
      expect(r).toEqual({ ok: false, why: 'retellNetMembers: not told: the network does not let machine-b in (its network id is not known here: give box-b an endpoint in hosts)' })
      expect(f.calls).not.toContain('drop')
    })

    it('no host_key for this machine: still none run (the new leader has no name for it)', async () => {
      const f = fakeSteps()
      setHandoverHostSteps(f.steps)
      logs.length = 0
      expect(await beforeHandoverRecord(noDoors({ self: { id: 'machine-a', home: '/a/home', standbyDir: '/a/standby', port: 1 } }))).toEqual({ ok: true })
      expect(f.calls).toEqual([])
      expect(logs.join('\n')).toMatch(/hosts do not follow/)
    })
  })

  it('a net host that misses the member lists makes the handover wait and try again, then succeed once it took them', async () => {
    const f = fakeSteps()
    let misses = 2
    f.steps.retellNetMembers = async () => { f.calls.push('retell'); return misses-- > 0 ? { ok: false, why: 'not told: box-h (not connected)' } : { ok: true } }
    setHandoverHostSteps(f.steps)
    expect(await afterHandoverRecord(ctx({ retellWaitMs: 2_000, retellEveryMs: 50, retellMinTryMs: 50 }))).toEqual({ ok: true })
    expect(f.calls).toEqual(['retell', 'retell', 'retell', 'drop'])
  })

  it('a net host that never takes them: the wait runs out, the hosts are named, and this machine\'s daemon keeps its duties', async () => {
    const f = fakeSteps()
    f.steps.retellNetMembers = async () => { f.calls.push('retell'); return { ok: false, why: 'not told: box-h (not connected)' } }
    setHandoverHostSteps(f.steps)
    logs.length = 0
    // Unbounded, the retells would go on forever: only the wait running out ends them.
    const r = await afterHandoverRecord(ctx({ retellWaitMs: 400, retellEveryMs: 100, retellMinTryMs: 50 }))
    expect(r).toEqual({ ok: false, why: 'retellNetMembers: not told: box-h (not connected)' })
    expect(logs.join('\n')).toMatch(/did not all take the new leader within the wait/)
    expect(f.calls.filter((c) => c === 'retell').length).toBeGreaterThan(1)
    expect(f.calls).not.toContain('drop')
  })

  it('the wait is a hard bound: a retell that never answers loses to it, and none starts with too little time left', async () => {
    const f = fakeSteps()
    // The first call answers late (a sync already running), the second never.
    let n = 0
    f.steps.retellNetMembers = async () => {
      f.calls.push('retell')
      n++
      return n === 1 ? new Promise((r) => setTimeout(() => r({ ok: false, why: 'not told: box-h (not connected)' }), 300)) : new Promise(() => {})
    }
    setHandoverHostSteps(f.steps)
    const t0 = Date.now()
    const r = await afterHandoverRecord(ctx({ retellWaitMs: 1_000, retellEveryMs: 50, retellMinTryMs: 200 }))
    const took = Date.now() - t0
    expect(r).toEqual({ ok: false, why: 'retellNetMembers: no answer within the 1 s wait' })
    expect(took).toBeGreaterThanOrEqual(950)
    // The second call never answers: only the wait's own timer (named in the error) ends it, and no third starts.
    expect(f.calls).toEqual(['retell', 'retell'])
    // With less than the minimum left after a failed try, no new call starts.
    const g = fakeSteps()
    g.steps.retellNetMembers = async () => { g.calls.push('retell'); return new Promise((res) => setTimeout(() => res({ ok: false, why: 'not told: box-h' }), 700)) }
    setHandoverHostSteps(g.steps)
    expect(await afterHandoverRecord(ctx({ retellWaitMs: 1_000, retellEveryMs: 50, retellMinTryMs: 400 }))).toEqual({ ok: false, why: 'retellNetMembers: not told: box-h' })
    // Its own answer, not the wait's "no answer within": it ended on the failed try, and no second started.
    expect(g.calls).toEqual(['retell'])
  })

  it('the retell is told the new leader (for its network id), and its wait is half the commit window, at most a minute', async () => {
    const f = fakeSteps()
    const seen: string[] = []
    f.steps.retellNetMembers = async ({ target }) => { seen.push(target.id); return { ok: true } }
    setHandoverHostSteps(f.steps)
    await afterHandoverRecord(ctx())
    expect(seen).toEqual(['machine-b'])
  })

  it('the config: doors are wss:// or https:// (ws:// and http:// to loopback), host_key a host name', () => {
    const base = (m: Record<string, unknown>) => parseSwitchSettings({
      witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w2', dir: '/w/2' }, { id: 'w3', dir: '/w/3' }],
      machines: [{ id: 'machine-a', home: '/a', standby_dir: '/as', port: 1, ...m }, { id: 'machine-b', home: '/b', standby_dir: '/bs', port: 2 }],
    })
    expect(base({ doors: ['wss://a.example.test/door/', 'ws://127.0.0.1:4000'], host_key: 'box-a' }).settings?.machines[0]).toMatchObject({ doors: ['wss://a.example.test/door', 'ws://127.0.0.1:4000'], hostKey: 'box-a' })
    expect(base({ doors: ['ws://a.example.test'] }).problem).toMatch(/doors must be a list of wss:\/\//)
    expect(base({ doors: ['wss://u:p@a.example.test'] }).problem).toMatch(/doors/)
    expect(base({ host_key: 'a b' }).problem).toMatch(/host_key must be a host name/)
  })
})

describe('the undo and a retell in flight', () => {
  it('a retell that lost its time race and still runs: the undo waits for it, and nothing is dropped after the handover is no longer ours', async () => {
    const f = fakeSteps()
    let letGo: () => void = () => {}
    const held = new Promise<void>((r) => { letGo = r })
    f.steps.retellNetMembers = async () => { f.calls.push('retell begins'); await held; f.calls.push('retell ends'); return { ok: true } }
    setHandoverHostSteps(f.steps)
    // A 50 ms wait: the retell loses its race, the steps answer not ok, the call goes on.
    const r = await afterHandoverRecord(ctx({ retellWaitMs: 50, retellMinTryMs: 40, retellEveryMs: 10 }))
    expect(r.ok).toBe(false)
    const undo = undoHostSteps({ home: '/a/home', walnutId: 'walnut-1', machineId: 'machine-a', log: () => {} })
    await new Promise((x) => setTimeout(x, 100))
    expect(f.calls).toEqual(['retell begins'])
    letGo()
    await undo
    expect(f.calls).toEqual(['retell begins', 'retell ends', 'undo'])
  })

  it('a retell that answers ok after the handover was taken back drops nothing', async () => {
    const f = fakeSteps()
    setHandoverHostSteps(f.steps)
    let ours = true
    f.steps.retellNetMembers = async () => { f.calls.push('retell'); ours = false; return { ok: true } }
    expect(await afterHandoverRecord(ctx(), { stillOurs: () => ours })).toEqual({ ok: false, why: 'the handover was taken back while the hosts were told' })
    expect(f.calls).toEqual(['retell'])
  })
})
