/**
 * The switch of threads_holding_ack as the server reads it (core/org/holding-ack-switch.ts
 * readHoldingAck): at boot, before it answers a route, the experiments it needs and the moment
 * recorded in config.yaml (`experimental_on`) are read, so a restart keeps the moment and the first
 * read agrees with the page (review of round 1, R1 and R3); where the status sync does not run (a
 * replica), the same read follows every config change, read only (followHoldingAck, review of round
 * 2, F1); a fallback config changes nothing (F3); a moment that is not a string is none (F2).
 * Invented data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { followHoldingAck, forgetHoldingAck, holdingAckMoment, holdingAckNow, holdingAckSince, readHoldingAck } from '../../../src/core/org/holding-ack-switch.js'
import { forgetReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { holdingAckRead } from '../../../src/core/org/thread-view.js'

const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_tag: true, threads_reply_is_card: true, threads_card_boxes: true, threads_holding_ack: true }
const MOMENT = '2026-12-08T05:10:00.250Z'

afterEach(() => { vi.useRealTimers(); forgetHoldingAck(); forgetReplyIsCard(); setExperimentConfigReader(undefined as never) })

describe('the switch read at boot', () => {
  it('a recorded moment survives the restart: in force with it, before any status sync ran', async () => {
    setExperimentConfigReader(async () => ({ experimental: ON }))
    await readHoldingAck(async () => ({ experimental_on: { threads_holding_ack: MOMENT } }))
    expect(holdingAckNow()).toBe(true)
    expect(holdingAckSince()).toBe(MOMENT)
    expect(holdingAckRead()).toBe(true)
  })

  it('on with none recorded: the moment is now, so everything already there is old', async () => {
    setExperimentConfigReader(async () => ({ experimental: ON }))
    const before = Date.now()
    await readHoldingAck(async () => ({}))
    expect(Date.parse(holdingAckSince()!)).toBeGreaterThanOrEqual(before)
  })

  it('off, or on without the boxes: not in force, no moment, whatever is recorded', async () => {
    for (const experimental of [{ ...ON, threads_holding_ack: false }, { ...ON, threads_card_boxes: false }]) {
      setExperimentConfigReader(async () => ({ experimental }))
      await readHoldingAck(async () => ({ experimental_on: { threads_holding_ack: MOMENT } }))
      expect(holdingAckSince()).toBeUndefined()
      expect(holdingAckRead()).toBe(false)
    }
  })
})

describe('a server without the status sync (a replica) follows every config change, read only', () => {
  let flags: Record<string, boolean> = ON
  let onAt: Record<string, unknown> = { threads_holding_ack: MOMENT }
  let fallback = false
  const reads: Array<() => void> = []
  const moves: number[] = []
  const start = () => {
    setExperimentConfigReader(async () => ({ experimental: flags }))
    const read = () => readHoldingAck(async () => ({ experimental_on: onAt }), () => fallback)
    return { read, settled: followHoldingAck((fn) => { reads.push(fn) }, read, () => moves.push(1)) }
  }
  const change = async (settled: () => Promise<void>) => { for (const fn of reads) fn(); await settled() }

  it('on at boot, a change turns it off: readers say off; on again: on, with the moment the copy brought', async () => {
    flags = ON; onAt = { threads_holding_ack: MOMENT }; fallback = false; reads.length = 0; moves.length = 0
    const { read, settled } = start()
    await read()
    expect(holdingAckSince()).toBe(MOMENT)
    flags = { ...ON, threads_holding_ack: false }; onAt = {}
    await change(settled)
    expect(holdingAckRead()).toBe(false)
    expect(moves).toHaveLength(1)
    const later = '2026-12-08T06:00:00.000Z'
    flags = ON; onAt = { threads_holding_ack: later }
    await change(settled)
    expect(holdingAckSince()).toBe(later)
    expect(moves).toHaveLength(2)
    // A change that moves nothing tells no one.
    await change(settled)
    expect(moves).toHaveLength(2)
  })

  it('off at boot, a change turns it on; a moment that moves is taken', async () => {
    flags = { ...ON, threads_holding_ack: false }; onAt = {}; fallback = false; reads.length = 0; moves.length = 0
    const { read, settled } = start()
    await read()
    expect(holdingAckRead()).toBe(false)
    flags = ON; onAt = { threads_holding_ack: MOMENT }
    await change(settled)
    expect(holdingAckSince()).toBe(MOMENT)
    onAt = { threads_holding_ack: '2026-12-08T07:00:00.000Z' }
    await change(settled)
    expect(holdingAckSince()).toBe('2026-12-08T07:00:00.000Z')
    expect(moves).toHaveLength(2)
  })

  it('in force with no moment copied yet: the one kept stays from change to change', async () => {
    flags = ON; onAt = {}; fallback = false; reads.length = 0; moves.length = 0
    // Only the clock is faked (timers stay real): the change is read a minute after the first read,
    // so a new "now" would differ from the moment kept.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T07:00:00.000Z') })
    const { read, settled } = start()
    await read()
    const first = holdingAckSince()
    vi.setSystemTime(new Date('2026-12-08T07:01:00.000Z'))
    await change(settled)
    expect(holdingAckSince()).toBe(first)
    expect(moves).toHaveLength(0)
  })

  it('a fallback config changes nothing: what was in force and its moment stay', async () => {
    flags = ON; onAt = { threads_holding_ack: MOMENT }; fallback = false; reads.length = 0; moves.length = 0
    const { read, settled } = start()
    await read()
    fallback = true; flags = {}; onAt = {}
    await change(settled)
    expect(holdingAckSince()).toBe(MOMENT)
    expect(moves).toHaveLength(0)
  })
})

describe('a moment that is not a string is none', () => {
  it('a number, a boolean or an object records now; off with one of them still takes it off', () => {
    for (const bad of [123, true, { at: MOMENT }]) {
      expect(holdingAckMoment(true, bad, '2026-12-08T08:00:00.000Z')).toEqual({ since: '2026-12-08T08:00:00.000Z', write: '2026-12-08T08:00:00.000Z' })
      expect(holdingAckMoment(false, bad, '2026-12-08T08:00:00.000Z')).toEqual({ since: undefined, write: null })
    }
  })
})

describe('the status sync on a fallback config (config.yaml unreadable)', () => {
  it('sets nothing and writes nothing: what was in force and its moment stay', async () => {
    const sync = await import('../../../src/core/user-status-sync.js')
    const m = await import('../../../src/core/org/holding-ack-switch.js')
    setExperimentConfigReader(async () => ({ experimental: ON }))
    await readHoldingAck(async () => ({ experimental_on: { threads_holding_ack: MOMENT } }))
    expect(holdingAckSince()).toBe(MOMENT)
    // A fallback config has no switches on and no moment: read as a reading, it would turn it off.
    await sync.syncHoldingAck(m, {}, {}, holdingAckSince(), true)
    expect(holdingAckSince()).toBe(MOMENT)
    expect(holdingAckRead()).toBe(true)
  })
})
