/**
 * GET /api/config `serverMachine` (src/web/server-machine.ts): the name a window that is not on this server's machine
 * gives `__local__` after a leader switch left this machine a host row (its label, else its key). Absent, so the
 * answer is unchanged, with the experiment off, with no such row (the Mac leading as always) and for a window on this
 * machine. A follower gives only the leader's name its config copy carries (`leader_name`), never one of its own.
 * Machine and host names are neutral stand-ins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const role = vi.hoisted(() => ({ follower: false, machine: 'machine-b' as string | null }))
vi.mock('../../src/core/server-role.js', async (orig) => ({
  ...await orig<typeof import('../../src/core/server-role.js')>(),
  isFollower: () => role.follower,
}))
vi.mock('../../src/core/machine-id.js', async (orig) => ({
  ...await orig<typeof import('../../src/core/machine-id.js')>(),
  permitHolderId: () => role.machine,
}))

import { serverMachineFact } from '../../src/web/server-machine.js'

const LEADER_SWITCH = {
  witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w2', dir: '/w/2' }, { id: 'w3', dir: '/w/3' }],
  machines: [
    { id: 'machine-a', home: '/a/home', standby_dir: '/a/standby', port: 4950, host_key: 'home-pc' },
    { id: 'machine-b', home: '/b/home', standby_dir: '/b/standby', port: 4951, host_key: 'alpha-box' },
  ],
}
const HOSTS = { 'home-pc': { hostname: 'home-pc.example.net' }, 'alpha-box': { hostname: 'alpha.example.net', label: 'Alpha box' } }
const switched = { experimental: { switchable_leader: true }, leader_switch: LEADER_SWITCH, hosts: HOSTS }
/** The old leader's window, through the tunnel: not on this machine. */
const remote = { socket: { remoteAddress: '127.0.0.1', localPort: 1 }, headers: { 'x-walnut-origin': 'remote-http' } }
/** A window on this machine. */
const local = { socket: { remoteAddress: '127.0.0.1', localPort: 1 }, headers: {} }

afterEach(() => { role.follower = false; role.machine = 'machine-b' })

describe('the leader', () => {
  it('a window elsewhere after a switch: this machine\'s own row\'s label, else its key', async () => {
    expect(await serverMachineFact(remote, switched)).toEqual({ serverMachine: 'Alpha box' })
    expect(await serverMachineFact(remote, { ...switched, hosts: { ...HOSTS, 'alpha-box': { hostname: 'alpha.example.net' } } })).toEqual({ serverMachine: 'alpha-box' })
  })
  it('nothing for a window on this machine, the experiment off, or no row of its own', async () => {
    expect(await serverMachineFact(local, switched)).toEqual({})
    expect(await serverMachineFact(remote, { ...switched, experimental: { switchable_leader: false } })).toEqual({})
    expect(await serverMachineFact(remote, { ...switched, hosts: { 'home-pc': HOSTS['home-pc'] } })).toEqual({})
    expect(await serverMachineFact(remote, { hosts: HOSTS })).toEqual({})
    role.machine = 'machine-a'
    // machine-a (host_key home-pc) leading as always: the hosts hold only another machine's row, none of its own.
    expect(await serverMachineFact(remote, { ...switched, hosts: { 'alpha-box': HOSTS['alpha-box'] } })).toEqual({})
  })
  it('the Mac leading again with a row of its own (kept after a switch back): a window elsewhere gets its name too', async () => {
    // The rule is the row, not which switch made it: a phone or console not on the main Walnut's machine is told its name.
    role.machine = 'machine-a'
    expect(await serverMachineFact(remote, { ...switched, hosts: { ...HOSTS, 'home-pc': { hostname: 'home-pc.example.net', label: 'Home PC' } } })).toEqual({ serverMachine: 'Home PC' })
    expect(await serverMachineFact(local, { ...switched, hosts: { ...HOSTS, 'home-pc': { hostname: 'home-pc.example.net', label: 'Home PC' } } })).toEqual({})
  })
  it('a leader_name in its own config.yaml is never read: only its own row names it', async () => {
    expect(await serverMachineFact(remote, { hosts: HOSTS, leader_name: 'Forged' })).toEqual({})
  })
})

describe('a follower (the companion, a host replica)', () => {
  it('the leader\'s name from its config copy, trimmed; never a row of its own', async () => {
    role.follower = true
    expect(await serverMachineFact(remote, { leader_name: ' Alpha box ' })).toEqual({ serverMachine: 'Alpha box' })
    expect(await serverMachineFact(local, { leader_name: 'Alpha box' })).toEqual({ serverMachine: 'Alpha box' })
    expect(await serverMachineFact(remote, switched)).toEqual({})
    expect(await serverMachineFact(remote, { leader_name: '  ' })).toEqual({})
    expect(await serverMachineFact(remote, { leader_name: 7 })).toEqual({})
  })
})
