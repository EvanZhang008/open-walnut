/**
 * The queue's "taken once" record of a trigger fire's message id (relay-fates.ts, kept in the queue file): with the
 * leader switch's automatic takeover on, every trigger fire's message is queued by its id once (onceById), so a fire
 * delivered again (a replay a restart or a takeover could not tell from a new one) queues nothing. Those ids have a
 * cap of their own, so a busy trigger never pushes a phone message's fate out, nor the other way round; each is kept
 * FATE_HORIZON_MS.
 */
import { describe, expect, it } from 'vitest'
import { FATE_HORIZON_MS, MAX_FATES, MAX_TRIGGER_FATES, fateOf, pruneFates, setFate, type FateStore } from '../../src/core/relay-fates.js'

const triggerId = (i: number) => `qm-trigger-f${i.toString(16).padStart(20, '0')}`

describe('the taken-once record of trigger fire ids', () => {
  it('keeps at most MAX_TRIGGER_FATES trigger ids, the oldest dropped first, and never a phone fate for them', () => {
    const s: FateStore = { queues: {} }
    const now = Date.now()
    setFate(s, 'qm-mobile-1', 'taken', now)
    for (let i = 0; i < MAX_TRIGGER_FATES + 25; i++) setFate(s, triggerId(i), 'taken', now)
    const ids = Object.keys(s.relay!)
    expect(ids.filter((id) => id.startsWith('qm-trigger-'))).toHaveLength(MAX_TRIGGER_FATES)
    expect(fateOf(s, triggerId(0), now)).toBeUndefined()
    expect(fateOf(s, triggerId(MAX_TRIGGER_FATES + 24), now)).toBe('taken')
    expect(fateOf(s, 'qm-mobile-1', now)).toBe('taken')
  })

  it('phone fates keep their own cap: trigger ids do not count against it', () => {
    const s: FateStore = { queues: {} }
    const now = Date.now()
    for (let i = 0; i < MAX_FATES; i++) setFate(s, `qm-mobile-${i}`, 'taken', now)
    for (let i = 0; i < 10; i++) setFate(s, triggerId(i), 'taken', now)
    expect(fateOf(s, 'qm-mobile-0', now)).toBe('taken')
    expect(Object.keys(s.relay!).filter((id) => id.startsWith('qm-mobile-'))).toHaveLength(MAX_FATES)
  })

  it('a trigger id is kept FATE_HORIZON_MS', () => {
    const s: FateStore = { queues: {} }
    const now = Date.now()
    setFate(s, triggerId(1), 'taken', now)
    expect(fateOf(s, triggerId(1), now + FATE_HORIZON_MS - 1)).toBe('taken')
    pruneFates(s, now + FATE_HORIZON_MS + 1)
    expect(s.relay?.[triggerId(1)]).toBeUndefined()
  })
})
