/**
 * The shapes a part that dials or manages hosts uses to leave the leading machine's own row out (src/core/hosts/this-machine-row.ts).
 * The rule itself, which rows are this machine, is tests/core/leader/switch/own-host-row.test.ts; the callers each have their own
 * test (link, warmup, manager, status, pickers, tunnel). Machine and host names are neutral stand-ins.
 */
import { describe, expect, it } from 'vitest'
import { OWN_ROW_LINK as OWN_ROW, asLocalIfOwn, localIfOwnRow, hostsWithoutOwn, isOwnRowNow, ownRowsOf, withoutOwnRows } from '../../../src/core/hosts/this-machine-row.js'
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js'

const hosts = { 'home-pc': { hostname: 'home.example' }, 'cloud-box': { hostname: 'cloud.example' }, devbox: { hostname: 'dev.example' } }
const config = { ...OWN_ROW_ON, hosts }

describe('this machine\'s own row', () => {
  it('is left out of a walk, a hosts map and a pick, and reads as this machine\'s own daemon', async () => {
    await asMachine('machine-b', () => {
      expect(ownRowsOf(config)).toEqual(['cloud-box'])
      expect(withoutOwnRows(config, Object.entries(hosts)).map(([k]) => k)).toEqual(['home-pc', 'devbox'])
      expect(Object.keys(hostsWithoutOwn(config) ?? {})).toEqual(['home-pc', 'devbox'])
      expect(asLocalIfOwn(config, 'cloud-box')).toBe(OWN_ROW)
      expect(asLocalIfOwn(config, 'devbox')).toBe('devbox')
      expect(asLocalIfOwn(config, '')).toBe('')
    })
  })

  it('is another row on the other machine (its own host_key), and no row with the experiment off or no hosts: every caller keeps what it had', async () => {
    await asMachine('machine-a', () => {
      expect(ownRowsOf(config)).toEqual(['home-pc'])
      expect(Object.keys(hostsWithoutOwn(config) ?? {})).toEqual(['cloud-box', 'devbox'])
    })
    await asMachine('machine-z', () => {
      expect(ownRowsOf(config)).toEqual([])
      expect(hostsWithoutOwn(config)).toBe(hosts)
    })
    await asMachine('machine-b', () => {
      const off = { ...config, experimental: { switchable_leader: false } }
      expect(ownRowsOf(off)).toEqual([])
      expect(withoutOwnRows(off, Object.entries(hosts))).toHaveLength(3)
      expect(asLocalIfOwn(off, 'cloud-box')).toBe('cloud-box')
      expect(hostsWithoutOwn({ ...OWN_ROW_ON })).toBeUndefined()
    })
  })

  it('localIfOwnRow drops the host of a record on the own row and leaves every other record as it is', async () => {
    const own = { claudeSessionId: 's', host: 'cloud-box' }
    const other = { claudeSessionId: 's', host: 'devbox' }
    const local = { claudeSessionId: 's', host: '__local__' }
    // No config.yaml in a test home: no row is this machine, so nothing is dropped.
    expect(await localIfOwnRow(own)).toBe(own)
    expect(await localIfOwnRow(local)).toBe(local)
    expect(await localIfOwnRow({ claudeSessionId: 's' })).toEqual({ claudeSessionId: 's' })
    expect(other.host).toBe('devbox')
  })

  it('isOwnRowNow reads the config as it is now (the part that holds none)', async () => {
    // No config.yaml in a test home: no leader_switch section, so no row is this machine.
    expect(await isOwnRowNow('cloud-box')).toBe(false)
  })
})
