/**
 * Which host rows are this machine (src/core/leader/switch/own-host-row.ts), the one rule every part asks: the leader's
 * own row a switch left in its config (hosts.<its host_key>, else hosts.<its id>) is this machine, never a remote host.
 * Remote Hosts folds it and the hosts-write guard keeps it (tests/web/leader-own-host-fold.test.ts,
 * tests/web/routes/switch-host-guard.test.ts); a part that dials hosts asks isOwnHostRow. Machine and host names are
 * neutral stand-ins.
 */
import { describe, expect, it } from 'vitest'
import { isOwnHostRow, machineOfHost, ownHostRow, ownHostRows, ownHostRowsOf } from '../../../../src/core/leader/switch/own-host-row.js'
import { parseSwitchSettings } from '../../../../src/core/leader/switch/settings.js'

const LEADER_SWITCH = {
  witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w2', dir: '/w/2' }, { id: 'w3', dir: '/w/3' }],
  machines: [
    { id: 'machine-a', home: '/a/home', standby_dir: '/a/standby', port: 4950, host_key: 'home-pc' },
    { id: 'machine-b', home: '/b/home', standby_dir: '/b/standby', port: 4951, host_key: 'cloud-box' },
    { id: 'machine-c', home: '/c/home', standby_dir: '/c/standby', port: 4952 },
  ],
}
const settings = parseSwitchSettings(LEADER_SWITCH).settings
const HOSTS = { 'home-pc': { hostname: 'home-pc.example.net' }, 'cloud-box': { hostname: 'cloud-box.example.net' }, 'machine-c': { hostname: 'c.example.net' }, 'build-box': { hostname: 'build.example.net' } }
const on = (hosts: Record<string, unknown> = HOSTS) => ({ experimental: { switchable_leader: true }, leader_switch: LEADER_SWITCH, hosts })

describe('the pure rule', () => {
  it('a machine\'s rows: its host_key\'s first, then its id\'s, only those the hosts hold', () => {
    expect(settings).not.toBeNull()
    expect(ownHostRows(settings, 'machine-b', HOSTS)).toEqual(['cloud-box'])
    expect(ownHostRows(settings, 'machine-b', { ...HOSTS, 'machine-b': {} })).toEqual(['cloud-box', 'machine-b'])
    expect(ownHostRows(settings, 'machine-c', HOSTS)).toEqual(['machine-c'])
    expect(ownHostRow(settings, 'machine-b', { 'machine-b': {} })).toBe('machine-b')
    expect(ownHostRow(settings, 'machine-b', {})).toBeNull()
  })
  it('no row for a machine outside leader_switch, no machine id, or no settings', () => {
    expect(ownHostRows(settings, 'machine-z', HOSTS)).toEqual([])
    expect(ownHostRows(settings, null, HOSTS)).toEqual([])
    expect(ownHostRows(null, 'machine-b', HOSTS)).toEqual([])
  })
  it('machineOfHost reads a row the other way, by host_key or id', () => {
    expect(machineOfHost(settings, 'cloud-box')).toBe('machine-b')
    expect(machineOfHost(settings, 'machine-c')).toBe('machine-c')
    expect(machineOfHost(settings, 'build-box')).toBeUndefined()
  })
})

describe('from a config already read', () => {
  it('this machine\'s row is its own; another machine\'s row and a plain host are remote', () => {
    expect(ownHostRowsOf(on(), { machine: 'machine-b' })).toEqual(['cloud-box'])
    expect(isOwnHostRow(on(), 'cloud-box', { machine: 'machine-b' })).toBe(true)
    expect(isOwnHostRow(on(), 'home-pc', { machine: 'machine-b' })).toBe(false)
    expect(isOwnHostRow(on(), 'build-box', { machine: 'machine-b' })).toBe(false)
  })
  it('with the experiment off no row is, unless asked withFlagOff (a section left after the flag went off)', () => {
    const off = { ...on(), experimental: { switchable_leader: false } }
    expect(ownHostRowsOf(off, { machine: 'machine-b' })).toEqual([])
    expect(isOwnHostRow(off, 'cloud-box', { machine: 'machine-b' })).toBe(false)
    expect(isOwnHostRow(off, 'cloud-box', { machine: 'machine-b', withFlagOff: true })).toBe(true)
    expect(ownHostRowsOf({ hosts: HOSTS }, { machine: 'machine-b', withFlagOff: true })).toEqual([])
  })
  it('no leader_switch section, no hosts, or a broken section: no row', () => {
    expect(ownHostRowsOf({ experimental: { switchable_leader: true }, hosts: HOSTS }, { machine: 'machine-b' })).toEqual([])
    expect(ownHostRowsOf({ ...on(), hosts: null }, { machine: 'machine-b' })).toEqual([])
    expect(ownHostRowsOf({ ...on(), leader_switch: { witnesses: [], machines: [] } }, { machine: 'machine-b' })).toEqual([])
  })
})
