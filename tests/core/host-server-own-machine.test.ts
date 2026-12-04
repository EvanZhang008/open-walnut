/**
 * A host row whose daemon runs on this server's own machine (its hello's machine id is this machine's) is this
 * computer, whatever its server switch says (src/core/host-server/manager.ts): no follower of this Walnut is set
 * up there, and a switch turned off takes down nothing but a follower of this Walnut there. A leader switch carries
 * such a row: after a switch back, the config holds the row the other leader kept for this machine as its host,
 * often with the person's switch on (2026-11-30, the leader switch's old machine).
 */
import { describe, it, expect, vi } from 'vitest'
import { createHostServerManager } from '../../src/core/host-server/manager.js'
import { defaultFollowerBench, ON_BY_DEFAULT, TURNED_ON } from '../helpers/host-server-default-bench.js'
import type { FakeHost } from '../helpers/host-server-fake-host.js'

const b = defaultFollowerBench()
const OFF = { enabled: false, expose: { enabled: false, provider: null, options: {} } }

/** A host whose hello named `machine`. */
function hostOn(machine: string | null, key = 'machine-a'): FakeHost {
  const h = b.host(key)
  Object.assign(h, { helloMachineId: machine })
  return h
}

describe('a host row on this server\'s own machine', () => {
  it('the person\'s switch on: no follower of this Walnut is set up there (nothing installed, nothing configured)', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
    const h = hostOn('mid-a')
    await m.connected(h)
    expect(m.view('machine-a')).toMatchObject({ phase: 'not-eligible', gate: { reason: 'this-computer' } })
    expect(m.view('machine-a').message).toBe('No Walnut server runs on this host: it is the machine that leads this Walnut, which runs Walnut already.')
    expect(h.uploads).toEqual([])
    expect(h.specs).toEqual([])
    m.stop()
  })

  it('on by default: the same, with no probe of its room', async () => {
    b.settings = ON_BY_DEFAULT
    const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
    const h = hostOn('mid-a')
    await m.connected(h)
    expect(m.view('machine-a')).toMatchObject({ phase: 'not-eligible', gate: { reason: 'this-computer' } })
    expect(h.calls).not.toContain('room')
    expect(h.specs).toEqual([])
    m.stop()
  })

  it('a follower of this Walnut left running there is taken down; the switch off reads off', async () => {
    b.settings = OFF
    const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
    const h = hostOn('mid-a')
    h.daemonState = 'running'
    await m.connected(h)
    expect(h.specs).toEqual([null])
    expect(m.view('machine-a')).toMatchObject({ enabled: false, phase: 'off' })
    m.stop()
  })

  it('this machine running as this Walnut\'s one service there: nothing is taken down, whatever the switch says', async () => {
    for (const settings of [OFF, TURNED_ON]) {
      b.settings = settings
      const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
      const h = hostOn('mid-a')
      h.daemonState = 'running'
      h.servesAs = () => ({ serves: 'walnut-serve', serviceHome: '/Users/me/.open-walnut' })
      await m.connected(h)
      expect(h.specs, JSON.stringify(settings)).toEqual([])
      m.stop()
    }
  })

  it('a daemon that says it is another process is another machine, even when its hello names this machine\'s id', async () => {
    // A container that shares this HOME, a disk image that carried ~/.local/state: the same id, another daemon.
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
    const h = hostOn('mid-a')
    Object.assign(h, { daemonInstanceId: 'inst-2', reachesThisComputer: async () => false })
    await m.connected(h)
    expect(m.view('machine-a').phase).toBe('running')
    expect(h.specs.length).toBe(1)
    m.stop()
  })

  it('the daemon\'s own word that it is this computer\'s daemon decides first; not known (or no process named), the id does', async () => {
    b.settings = TURNED_ON
    for (const [said, reaches, instance, here] of [
      [null, true, 'inst-1', true], ['mid-b', true, 'inst-1', true], ['mid-a', null, 'inst-1', true], ['mid-a', false, null, true], ['mid-b', null, 'inst-1', false],
    ] as const) {
      const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
      const h = hostOn(said)
      Object.assign(h, { daemonInstanceId: instance, reachesThisComputer: async () => reaches })
      await m.connected(h)
      const what = JSON.stringify({ said, reaches, instance })
      if (here) expect(m.view('machine-a'), what).toMatchObject({ phase: 'not-eligible', gate: { reason: 'this-computer' } })
      else expect(m.view('machine-a').phase, what).toBe('running')
      m.stop()
    }
  })

  it('a row read as this computer by its id alone is judged again once this computer\'s own daemon links', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
    const h = hostOn('mid-a')
    // Not known yet (this computer's own daemon not linked, as at a boot): the id decides.
    let reaches: boolean | null = null
    Object.assign(h, { daemonInstanceId: 'inst-2', reachesThisComputer: async () => reaches })
    await m.connected(h)
    expect(m.view('machine-a')).toMatchObject({ phase: 'not-eligible', gate: { reason: 'this-computer' } })
    // Linked now, and it says that daemon is another process (a container that shares this HOME).
    reaches = false
    const local = hostOn('mid-a', '__local__')
    await m.connected(local)
    await vi.waitFor(() => expect(m.view('machine-a').phase).toBe('running'))
    expect(h.specs.length).toBe(1)
    m.stop()
  })

  it('a switch never carries the old id seed (local/machine-id is this machine\'s, never copied by a standby)', async () => {
    const { homePathClass } = await import('../../src/core/home-manifest/index.js')
    expect(homePathClass('local/machine-id')).toBe('machine')
  })

  it('another machine\'s row, and a hello that names no machine, are set up as before', async () => {
    b.settings = TURNED_ON
    for (const machine of ['mid-b', null]) {
      const m = createHostServerManager(b.deps({ ownMachineId: async () => 'mid-a' }))
      const h = hostOn(machine)
      await m.connected(h)
      expect(m.view('machine-a').phase, String(machine)).toBe('running')
      expect(h.specs.length, String(machine)).toBe(1)
      m.stop()
    }
  })
})

// The leader's own row never dials (hosts/this-machine-row.ts), so no link of its own ever says "this computer": the config
// does (deps.ownRows). 2026-12-03: after a switch the new leader's own row read "waiting for host" for good, and a follower
// of this Walnut that the machine ran as a host before the switch had no one to take it down.
describe('the leading machine\'s own row, which never connects', () => {
  const own = { ownRows: async () => ['machine-b'] }

  it('reads this computer at once, with no connect: no "waiting for the host", nothing set up', async () => {
    for (const settings of [TURNED_ON, ON_BY_DEFAULT]) {
      b.settings = settings
      const m = createHostServerManager(b.deps(own))
      await m.reconcile('machine-b')
      expect(m.view('machine-b')).toMatchObject({ enabled: true, phase: 'not-eligible', gate: { reason: 'this-computer' } })
      expect(m.view('machine-b').message).toBe('No Walnut server runs on this host: it is the machine that leads this Walnut, which runs Walnut already.')
      m.stop()
    }
  })

  it('its switch off reads off', async () => {
    b.settings = OFF
    const m = createHostServerManager(b.deps(own))
    await m.reconcile('machine-b')
    expect(m.view('machine-b')).toMatchObject({ enabled: false, phase: 'off' })
    m.stop()
  })

  it('a follower of this Walnut kept on this machine\'s own daemon (it was a host before the switch) is left alone: the daemon holds it off while this machine leads, so the view is all this sets', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps(own))
    const local = hostOn('mid-b', '__local__')
    local.daemonState = 'running'
    await m.connected(local)
    await vi.waitFor(() => expect(m.view('machine-b')).toMatchObject({ phase: 'not-eligible', gate: { reason: 'this-computer' } }))
    // The daemon's own supervisor keeps such a follower off while this machine leads (host-server-core.ts `held`).
    // The one take-down is the `__local__` row's own (this computer's daemon is a host row of this computer); the own row asks nothing more.
    expect(local.calls).toEqual(['send server.status', 'send server.configure'])
    expect(local.uploads).toEqual([])
    m.stop()
  })

  it('this machine running as this Walnut\'s one service: nothing is taken down', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps(own))
    const local = hostOn('mid-b', '__local__')
    local.daemonState = 'running'
    local.servesAs = () => ({ serves: 'walnut-serve', serviceHome: '/Users/me/.open-walnut' })
    await m.connected(local)
    await m.reconcile('machine-b')
    expect(local.specs).toEqual([])
    m.stop()
  })

  it('the row is judged again when this machine\'s own daemon links', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps(own))
    const local = hostOn('mid-b', '__local__')
    await m.connected(local)
    await vi.waitFor(() => expect(m.view('machine-b').phase).toBe('not-eligible'))
    m.stop()
  })

  it('another row is set up as before while the own row reads this computer', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps(own))
    const other = hostOn(null, 'machine-a')
    await m.connected(other)
    expect(m.view('machine-a').phase).toBe('running')
    await m.reconcile('machine-b')
    expect(m.view('machine-b').phase).toBe('not-eligible')
    m.stop()
  })

  it('with no own row named (the experiment off) a row that never connects waits for its host as before', async () => {
    b.settings = TURNED_ON
    const m = createHostServerManager(b.deps({ ownRows: async () => [] }))
    await m.reconcile('machine-b')
    expect(m.view('machine-b')).toMatchObject({ phase: 'waiting-for-host' })
    m.stop()
  })
})
