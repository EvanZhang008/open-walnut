/**
 * Whether a window may turn the automatic takeover on (core/leader/switch/takeover-window.ts): in effect only with the
 * experiment on and `leader_switch.takeover.enabled`; refused while the last readiness check of the standby (within an
 * hour) does not find the way back, or there is none, or no standby; a write that turns it on from off (by either
 * section) is refused then, one that keeps it as it was or turns it off never is.
 */
import { describe, expect, it } from 'vitest'
import { WAY_BACK_FRESH_MS, takeoverOnIn, takeoverWindowRefusal, takeoverWriteRefusal } from '../../../../src/core/leader/switch/takeover-window.js'
import type { ReadinessCheckState } from '../../../../src/core/leader/switch/readiness.js'

const flag = { switchable_leader: true }
const on = { enabled: true }
const NOW = 10 * WAY_BACK_FRESH_MS
const check = (wayBack: 'ready' | 'not-yet', over: Partial<ReadinessCheckState> = {}): ReadinessCheckState => ({
  id: 'c1', host: 'cloud-box', machine: 'm-b', startedAt: NOW - 60_000, finishedAt: NOW - 30_000,
  rows: [{ key: 'copy', state: 'ready' }, { key: 'way-back', state: wayBack }], verdict: wayBack === 'ready' ? 'ready' : 'one-way', ...over,
})

describe('the automatic takeover from a window', () => {
  it('is in effect only with the experiment on and the takeover enabled', () => {
    expect(takeoverOnIn({ experimental: flag, leader_switch: { takeover: on } })).toBe(true)
    // The experiment keeps its own switch: "Every experiment on" does not turn it on (experimental.ts keepsOwnSwitch).
    expect(takeoverOnIn({ experimental: { every_experiment: true }, leader_switch: { takeover: on } })).toBe(false)
    expect(takeoverOnIn({ leader_switch: { takeover: on } })).toBe(false)
    expect(takeoverOnIn({ experimental: flag, leader_switch: { takeover: { enabled: false } } })).toBe(false)
    expect(takeoverOnIn({ experimental: flag, leader_switch: { takeover: { enabled: 'yes' } } })).toBe(false)
    expect(takeoverOnIn({ experimental: flag, leader_switch: null })).toBe(false)
    expect(takeoverOnIn({ experimental: [true], leader_switch: [] })).toBe(false)
  })

  it('the way back decides: from the last readiness check of the standby, finished within the hour', () => {
    const at = (c: ReadinessCheckState | null, standbyHost: string | null = 'cloud-box') => takeoverWindowRefusal({ standbyHost, check: c, now: NOW })
    expect(at(check('ready'))).toBeNull()
    expect(at(check('not-yet'))).toBe('one-way')
    expect(at(check('ready'), null)).toBe('no-standby')
    expect(at(null)).toBe('unchecked')
    expect(at(check('ready', { host: 'spare-box' }))).toBe('unchecked')
    expect(at(check('ready', { finishedAt: undefined }))).toBe('unchecked')
    expect(at(check('ready', { finishedAt: NOW - WAY_BACK_FRESH_MS - 1 }))).toBe('unchecked')
    expect(at(check('ready', { rows: [{ key: 'copy', state: 'ready' }] }))).toBe('one-way')
  })

  it('a write that turns it on is refused while the way back is not there, by the takeover or by the experiment', () => {
    expect(takeoverWriteRefusal({ experimental: flag, leader_switch: {} }, { experimental: flag, leader_switch: { takeover: on } }, 'one-way')).toMatch(/could not move back to this machine yet/)
    expect(takeoverWriteRefusal({ experimental: flag, leader_switch: {} }, { experimental: flag, leader_switch: { takeover: on } }, 'unchecked')).toMatch(/run Check readiness first/)
    expect(takeoverWriteRefusal({ experimental: flag, leader_switch: {} }, { experimental: flag, leader_switch: { takeover: on } }, 'no-standby')).toMatch(/no standby copy/)
    // Over a takeover config.yaml already holds: the words say where it is and what to do first.
    expect(takeoverWriteRefusal({ leader_switch: { takeover: on } }, { experimental: flag, leader_switch: { takeover: on } }, 'one-way')).toMatch(/^config\.yaml turns the automatic takeover on .*Turn it off there first, then turn the experiment on\.$/)
  })

  it('never refused with the way back there, nor a write that keeps it as it was, turns it off, or leaves the experiment off', () => {
    expect(takeoverWriteRefusal({ experimental: flag, leader_switch: {} }, { experimental: flag, leader_switch: { takeover: on } }, null)).toBeNull()
    const was = { experimental: flag, leader_switch: { takeover: on } }
    expect(takeoverWriteRefusal(was, was, 'one-way')).toBeNull()
    expect(takeoverWriteRefusal(was, { experimental: flag, leader_switch: { takeover: { enabled: false } } }, 'one-way')).toBeNull()
    expect(takeoverWriteRefusal(was, { experimental: {}, leader_switch: { takeover: on } }, 'one-way')).toBeNull()
    expect(takeoverWriteRefusal({}, { leader_switch: { takeover: on } }, 'one-way')).toBeNull()
    expect(takeoverWriteRefusal({}, {}, 'one-way')).toBeNull()
  })
})
