/**
 * A host row whose daemon runs on this server's own machine (its hello's machine id is this machine's) is this
 * computer, whatever its server switch says (src/core/host-server/manager.ts): no follower of this Walnut is set
 * up there, and a switch turned off takes down nothing but a follower of this Walnut there. A leader switch carries
 * such a row: after a switch back, the config holds the row the other leader kept for this machine as its host,
 * often with the person's switch on (2026-11-30, the leader switch's old machine).
 */
import { describe, it, expect } from 'vitest'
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
