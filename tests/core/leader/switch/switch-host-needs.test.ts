/**
 * Which host rows a running leader switch needs (core/leader/switch/switch-host-needs.ts): the one whose machine it goes
 * to (by id or host_key), and each that keeps a remote witness, by the witness's host alias, its machine, or its door's
 * address; a witness kept on this machine needs no host. The refusal says why in words; a row sent back with its keys
 * in another order is the same row.
 */
import { describe, expect, it } from 'vitest'
import { hostNeedsOf, needWords, sameHostRow, switchNeedsRefusal, witnessWords } from '../../../../src/core/leader/switch/switch-host-needs.js'
import type { LeaderSwitchSettings } from '../../../../src/core/leader/switch/settings.js'

const settings = {
  witnesses: [
    { id: 'w1', dir: '/w/w1' },
    { id: 'w2', url: 'https://Door.Example.net/witness', key: 'k2' },
    { id: 'w3', machine: 'machine-c' },
    { id: 'w4', host: 'machine-d' },
    { id: 'w5', relay: 'w2', url: 'https://other.example.net/x', key: 'k5' },
  ],
  machines: [
    { id: 'machine-a', home: '/a', standbyDir: '/a/s', port: 1 },
    { id: 'machine-b', home: '/b', standbyDir: '/b/s', port: 2, hostKey: 'cloud-box' },
    { id: 'machine-c', home: '/c', standbyDir: '/c/s', port: 3, hostKey: 'spare-box' },
    { id: 'machine-d', home: '/d', standbyDir: '/d/s', port: 4 },
  ],
} as unknown as LeaderSwitchSettings

const hosts = {
  'cloud-box': { hostname: 'cloud-box.example.net' },
  'door-box': { hostname: 'door.example.NET' },
  'spare-box': { hostname: 'spare.example.net' },
  'machine-d': { hostname: 'd.example.net' },
  'home-pc': { hostname: 'home-pc.example.net' },
}

describe('hostNeedsOf', () => {
  it('names the target by host_key, and each host keeping a witness by door, machine or alias; none kept here', () => {
    expect(hostNeedsOf({ settings, to: 'machine-b', hosts })).toEqual({
      'cloud-box': { target: true, witnesses: [] },
      'door-box': { witnesses: ['w2'] },
      'spare-box': { witnesses: ['w3'] },
      'machine-d': { witnesses: ['w4'] },
    })
  })

  it('no target before the record names one; no settings, nothing', () => {
    expect(hostNeedsOf({ settings, to: null, hosts })['cloud-box']).toBeUndefined()
    expect(hostNeedsOf({ settings: null, to: 'machine-b', hosts })).toEqual({})
  })
})

describe('the words', () => {
  it('a witness by its number; the target and its witness together', () => {
    expect(witnessWords('w3')).toBe('witness 3')
    expect(witnessWords('north')).toBe('witness north')
    expect(needWords('spare-box', { witnesses: ['w2', 'w3'] })).toBe('spare-box keeps witness 2 and witness 3, which the switch needs')
    expect(needWords('cloud-box', { target: true, witnesses: [] })).toBe('the switch is moving your main Walnut to cloud-box')
    expect(switchNeedsRefusal({ to: 'machine-b', toHost: 'cloud-box', needs: { 'spare-box': { witnesses: ['w3'] } } }, 'spare-box'))
      .toBe('spare-box waits for the switch to cloud-box to end: spare-box keeps witness 3, which the switch needs.')
    expect(switchNeedsRefusal({ to: null, toHost: null, needs: {} }, 'home-pc')).toBeNull()
  })

  it('a row is the same row whatever its key order, an absent field and an undefined one alike', () => {
    expect(sameHostRow({ hostname: 'a', port: 22, opts: { x: 1, y: [1, 2] } }, { opts: { y: [1, 2], x: 1 }, port: 22, hostname: 'a', user: undefined })).toBe(true)
    expect(sameHostRow({ hostname: 'a' }, { hostname: 'b' })).toBe(false)
    expect(sameHostRow({ hostname: 'a' }, undefined)).toBe(false)
  })
})
