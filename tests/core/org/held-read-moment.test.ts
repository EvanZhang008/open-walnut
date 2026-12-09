/**
 * The moment holding words with real words are read only by his own act from (thread-answer-facts.ts
 * heldReadMoment, HELD_READ_BY_HIM_KEY): a stored moment in config.yaml `experimental_on`, written once
 * by the leader's status sync the first time it reads the switch in force with none recorded, never
 * taken off. An install whose switch came on before the first release of the rule records that
 * release's instant (so nothing read or unread changes on upgrade); a later one records its switch's
 * moment. Invented data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const written: Array<Record<string, unknown>> = []
vi.mock('../../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  updateConfig: async (patch: { experimental_on?: Record<string, unknown> }) => { written.push(patch.experimental_on ?? {}) },
}))
vi.mock('../../../src/core/config-broadcast.js', () => ({ emitConfigChanged: () => {} }))

import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { forgetHoldingAck, heldReadWrite, holdingAckSince, readHoldingAck } from '../../../src/core/org/holding-ack-switch.js'
import { forgetReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { HELD_READ_BY_HIM_KEY, heldForHisAct, heldReadMoment, setHeldReadRecorded, setHoldingAckRead } from '../../../src/core/org/thread-view.js'

const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_tag: true, threads_reply_is_card: true, threads_card_boxes: true, threads_holding_ack: true }
const FIRST = '2026-12-09T00:00:00.000Z'
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking the compost.'
const held = (at: string) => ({ text: LONG, at, part: true, interim: true as const })

afterEach(() => { forgetHoldingAck(); forgetReplyIsCard(); setExperimentConfigReader(undefined as never); written.length = 0 })

describe('heldReadMoment: the one rule for the record and the readers before it', () => {
  it('a recorded moment that parses is the moment, whatever the switch says', () => {
    expect(heldReadMoment('2026-12-20T08:00:00.000Z', '2026-12-01T00:00:00.000Z')).toBe('2026-12-20T08:00:00.000Z')
  })
  it("none recorded: the switch's moment, never before the first release's instant", () => {
    expect(heldReadMoment(undefined, '2026-12-01T00:00:00.000Z')).toBe(FIRST)
    expect(heldReadMoment(undefined, '2026-12-15T07:00:00.000Z')).toBe('2026-12-15T07:00:00.000Z')
    for (const bad of [123, true, 'soon', { at: FIRST }]) expect(heldReadMoment(bad, '2026-12-15T07:00:00.000Z')).toBe('2026-12-15T07:00:00.000Z')
  })
  it('the switch not in force and none recorded: no moment', () => {
    expect(heldReadMoment(undefined, undefined)).toBeUndefined()
  })
  it('the write: once, while in force with none recorded; never a removal', () => {
    expect(heldReadWrite('2026-12-01T00:00:00.000Z', undefined)).toBe(FIRST)
    expect(heldReadWrite('2026-12-15T07:00:00.000Z', 'soon')).toBe('2026-12-15T07:00:00.000Z')
    expect(heldReadWrite('2026-12-15T07:00:00.000Z', FIRST)).toBeUndefined()
    expect(heldReadWrite(undefined, undefined)).toBeUndefined()
  })
})

describe('the server keeps it', () => {
  it('the boot read takes the recorded moment from experimental_on', async () => {
    setExperimentConfigReader(async () => ({ experimental: ON }))
    await readHoldingAck(async () => ({ experimental_on: { threads_holding_ack: '2026-12-01T00:00:00.000Z', [HELD_READ_BY_HIM_KEY]: '2026-12-20T00:00:00.000Z' } }))
    expect(holdingAckSince()).toBe('2026-12-01T00:00:00.000Z')
    expect(heldForHisAct(held('2026-12-10T09:00:00.000Z'))).toBe(false)
    expect(heldForHisAct(held('2026-12-21T09:00:00.000Z'))).toBe(true)
  })

  it("the leader's status sync records it once beside the switch's moment, and never again", async () => {
    const sync = await import('../../../src/core/user-status-sync.js')
    const m = await import('../../../src/core/org/holding-ack-switch.js')
    setExperimentConfigReader(async () => ({ experimental: ON }))
    // The switches it needs read, as the boot does.
    await readHoldingAck(async () => ({ experimental_on: { threads_holding_ack: '2026-12-01T00:00:00.000Z' } }))
    // An install whose switch came on before the first release: its instant is recorded.
    await sync.syncHoldingAck(m, { experimental_on: { threads_holding_ack: '2026-12-01T00:00:00.000Z' } }, ON, undefined, false)
    expect(written).toEqual([{ [HELD_READ_BY_HIM_KEY]: FIRST }])
    await sync.syncHoldingAck(m, { experimental_on: { threads_holding_ack: '2026-12-01T00:00:00.000Z', [HELD_READ_BY_HIM_KEY]: FIRST } }, ON, holdingAckSince(), false)
    expect(written).toHaveLength(1)
    // Turned off: the switch's moment goes, the rule's stays.
    await sync.syncHoldingAck(m, { experimental_on: { threads_holding_ack: '2026-12-01T00:00:00.000Z', [HELD_READ_BY_HIM_KEY]: FIRST } }, { ...ON, threads_holding_ack: false }, holdingAckSince(), false)
    expect(written[1]).toEqual({ threads_holding_ack: null })
  })

  it('a new install: the moment the rule first runs, its switch coming on in the same write', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T07:00:00.000Z'), toFake: ['Date'] })
    try {
      const sync = await import('../../../src/core/user-status-sync.js')
      const m = await import('../../../src/core/org/holding-ack-switch.js')
      setExperimentConfigReader(async () => ({ experimental: ON }))
      await readHoldingAck(async () => ({}))
      await sync.syncHoldingAck(m, {}, ON, undefined, false)
      expect(written).toEqual([{ threads_holding_ack: '2026-12-15T07:00:00.000Z', [HELD_READ_BY_HIM_KEY]: '2026-12-15T07:00:00.000Z' }])
    } finally { vi.useRealTimers() }
  })
})

// Last: it hands in readers of its own, in place of the switch module's (holding-ack-switch.ts).
describe('heldForHisAct counts from the recorded moment', () => {
  afterEach(() => { setHoldingAckRead(() => undefined); setHeldReadRecorded(() => undefined) })
  it('a moment recorded later than the first release: words before it read as before', () => {
    setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
    setHeldReadRecorded(() => '2026-12-20T00:00:00.000Z')
    expect(heldForHisAct(held('2026-12-10T09:00:00.000Z'))).toBe(false)
    expect(heldForHisAct(held('2026-12-20T00:00:00.000Z'))).toBe(true)
  })
  it('none recorded yet: the first record it would write (an install that ran the first release keeps its instant)', () => {
    setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
    expect(heldForHisAct(held('2026-12-08T23:59:59.000Z'))).toBe(false)
    expect(heldForHisAct(held(FIRST))).toBe(true)
  })
})
