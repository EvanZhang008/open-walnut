/**
 * Which host rows are this machine (src/core/leader/switch/own-host-row.ts), the one rule every part asks: the leader's
 * own row a switch left in its config (hosts.<its host_key>, else hosts.<its id>) is this machine, never a remote host.
 * Remote Hosts folds it and the hosts-write guard keeps it (tests/web/leader-own-host-fold.test.ts,
 * tests/web/routes/switch-host-guard.test.ts); a part that dials hosts asks isOwnHostRow. Machine and host names are
 * neutral stand-ins.
 */
import { describe, expect, it } from 'vitest'
import { isOwnHostRow, machineOfHost, ownHostRow, ownHostRows, ownHostRowsOf, ownMachineLabelOf, OWN_MACHINE_NAME_MAX } from '../../../../src/core/leader/switch/own-host-row.js'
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

describe('this machine\'s name, for a window not on it (ownMachineLabelOf)', () => {
  it('its own row\'s label, trimmed, else the row\'s key', () => {
    expect(ownMachineLabelOf(on({ ...HOSTS, 'cloud-box': { hostname: 'cloud-box.example.net', label: '  Alpha box ' } }), { machine: 'machine-b' })).toBe('Alpha box')
    expect(ownMachineLabelOf(on(), { machine: 'machine-b' })).toBe('cloud-box')
    expect(ownMachineLabelOf(on({ ...HOSTS, 'cloud-box': { label: '   ' } }), { machine: 'machine-b' })).toBe('cloud-box')
    expect(ownMachineLabelOf(on({ ...HOSTS, 'cloud-box': { label: 7 } }), { machine: 'machine-b' })).toBe('cloud-box')
  })
  it('a key that is a machine id names no one: its hostname\'s first part (an IP whole), else none; a long label is cut', () => {
    const id = '0123456789abcdef0123456789abcdef'
    const byId = (row: Record<string, unknown>) => ({ experimental: { switchable_leader: true }, leader_switch: { ...LEADER_SWITCH, machines: [...LEADER_SWITCH.machines, { id, home: '/d/home', standby_dir: '/d/standby', port: 4953 }] }, hosts: { [id]: row } })
    expect(ownMachineLabelOf(byId({ hostname: 'alpha.example.net' }), { machine: id })).toBe('alpha')
    expect(ownMachineLabelOf(byId({ hostname: '10.0.0.7' }), { machine: id })).toBe('10.0.0.7')
    expect(ownMachineLabelOf(byId({ hostname: 'fd00::7' }), { machine: id })).toBe('fd00::7')
    expect(ownMachineLabelOf(byId({}), { machine: id })).toBeNull()
    expect(ownMachineLabelOf(byId({ label: 'Alpha box', hostname: 'alpha.example.net' }), { machine: id })).toBe('Alpha box')
    expect(ownMachineLabelOf(on({ ...HOSTS, 'cloud-box': { label: 'x'.repeat(80) } }), { machine: 'machine-b' })).toBe('x'.repeat(OWN_MACHINE_NAME_MAX))
  })
  it('null with no row of its own, the experiment off, or a machine outside leader_switch', () => {
    expect(ownMachineLabelOf(on({ 'build-box': {} }), { machine: 'machine-b' })).toBeNull()
    expect(ownMachineLabelOf({ ...on(), experimental: { switchable_leader: false } }, { machine: 'machine-b' })).toBeNull()
    expect(ownMachineLabelOf({ hosts: HOSTS }, { machine: 'machine-b' })).toBeNull()
    expect(ownMachineLabelOf(on(), { machine: 'machine-z' })).toBeNull()
  })
})

describe('the rule reads the machines alone (machine-rows.ts)', () => {
  const broken = (over: Record<string, unknown>) => ({ experimental: { switchable_leader: true }, leader_switch: { ...LEADER_SWITCH, ...over }, hosts: HOSTS })
  it('a witness list that fails to parse (too few, a repeated id, a dir mixed with a machine) does not hide this machine\'s own row', () => {
    for (const bad of [
      { witnesses: [{ id: 'w1', dir: '/w/1' }] },
      { witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w1', dir: '/w/2' }, { id: 'w3', dir: '/w/3' }] },
      { witnesses: [{ id: 'w1', dir: '/w/1' }, { id: 'w2', host: 'box' }, { id: 'w3', host: 'box2' }] },
      { witnesses: 'nonsense' },
    ]) {
      expect(parseSwitchSettings({ ...LEADER_SWITCH, ...bad }).settings, JSON.stringify(bad)).toBeNull()
      expect(ownHostRowsOf(broken(bad), { machine: 'machine-b' }), JSON.stringify(bad)).toEqual(['cloud-box'])
    }
  })
  it('a machine entry the full parse refuses (no home) still names its host row; an entry with no id, or a bad host_key, does not', () => {
    const entry = (e: Record<string, unknown>) => broken({ machines: [{ id: 'machine-b', ...e }] })
    expect(ownHostRowsOf(entry({ host_key: 'cloud-box' }), { machine: 'machine-b' })).toEqual(['cloud-box'])
    expect(ownHostRowsOf(entry({ host_key: 'bad key!' }), { machine: 'machine-b' })).toEqual([])
    expect(ownHostRowsOf(broken({ machines: [{ host_key: 'cloud-box' }, 'x', null] }), { machine: 'machine-b' })).toEqual([])
    expect(ownHostRowsOf(broken({ machines: 'nonsense' }), { machine: 'machine-b' })).toEqual([])
  })
  it('the real shape: a row named by a host_key that is not a machine id (clouddev) is found, the id\'s row too', () => {
    const real = { experimental: { switchable_leader: true }, leader_switch: LEADER_SWITCH, hosts: { clouddev: { hostname: 'clouddev.example.net' } } }
    const cfg = { ...real, leader_switch: { ...LEADER_SWITCH, machines: [{ id: '0123456789abcdef0123456789abcdef', home: '/a', standby_dir: '/s', port: 4950, host_key: 'clouddev' }] } }
    expect(ownHostRowsOf(cfg, { machine: '0123456789abcdef0123456789abcdef' })).toEqual(['clouddev'])
    expect(isOwnHostRow(cfg, 'clouddev', { machine: '0123456789abcdef0123456789abcdef' })).toBe(true)
    expect(isOwnHostRow(cfg, 'clouddev', { machine: 'someone-else' })).toBe(false)
  })
})
