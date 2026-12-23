/**
 * GET /api/delivery reads every kept day for a lookup of one message or of a waiting state
 * (src/web/routes/delivery.ts deliveryDaysToRead). 2026-12-06 audit: a note held for a stopped task
 * since 12-03 was "nowhere": no delivery and no drop in the default 3-day window, while it was
 * still held (a 14-day read found it).
 *
 * - by id and by state=held, a message held 5 days ago is found with no `days`;
 * - a plain listing keeps its default window;
 * - the class: every state a trail counts as waiting (it carries `waitingMin`) is in
 *   DELIVERY_WAITING_STATES, so a new waiting state cannot slip out of the long read.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-delivery-window'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { DELIVERY_KEEP_DAYS, DELIVERY_LEDGER_DIR, trailsOf, type DeliveryLine, type DeliveryState } from '../../../src/core/sessions/delivery-ledger.js'
import { DELIVERY_LONG_READ_STATES, DELIVERY_WAITING_STATES, deliveryDaysToRead, deliveryRouter } from '../../../src/web/routes/delivery.js'

const DAY = 24 * 3600_000
const dayFile = (msAgo: number) => path.join(DELIVERY_LEDGER_DIR(), `${new Date(Date.now() - msAgo).toISOString().slice(0, 10)}.ndjson`)

async function writeLines(msAgo: number, lines: DeliveryLine[]): Promise<void> {
  await fs.mkdir(DELIVERY_LEDGER_DIR(), { recursive: true })
  await fs.appendFile(dayFile(msAgo), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

function app() {
  const a = express()
  a.use('/api/delivery', deliveryRouter)
  return a
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a message still waiting is found however long ago it began', () => {
  it('by id and by state=held, with no days given; a plain listing keeps its 3 days', async () => {
    const at = new Date(Date.now() - 5 * DAY).toISOString()
    await writeLines(5 * DAY, [
      { at, step: 'held', id: 'qm-old-held', sessionId: 's-stopped', taskId: 'task-stopped', from: 's-sender' },
    ])
    await writeLines(0, [{ at: new Date().toISOString(), step: 'read', id: 'qm-today', sessionId: 's1' }])

    const byId = await request(app()).get('/api/delivery?id=qm-old-held')
    expect(byId.status).toBe(200)
    expect(byId.body.days).toBe(DELIVERY_KEEP_DAYS)
    expect(byId.body.messages.map((m: { id: string; state: string }) => [m.id, m.state])).toEqual([['qm-old-held', 'held']])

    const held = await request(app()).get('/api/delivery?state=held')
    expect(held.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-old-held'])

    const plain = await request(app()).get('/api/delivery')
    expect(plain.body.days).toBe(3)
    expect(plain.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-today'])
  })

  it('one message is read from its own lines, never by parsing every kept day (2026-12-23: 119 lookups took 2 GB)', async () => {
    const at = new Date().toISOString()
    await writeLines(5 * DAY, [{ at: new Date(Date.now() - 5 * DAY).toISOString(), step: 'held', id: 'qm-old-held', sessionId: 's1' }])
    await writeLines(0, Array.from({ length: 400 }, (_, i) => ({ at, step: 'read' as const, id: `qm-f${i}`, sessionId: 's2' })))
    const parse = vi.spyOn(JSON, 'parse')
    const byId = await request(app()).get('/api/delivery?id=qm-old-held')
    const parsed = parse.mock.calls.length
    parse.mockRestore()
    expect(byId.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-old-held'])
    expect(parsed).toBeLessThan(50)
  })

  it('the window rule: one message or a waiting state reads every kept day, else days (1 to 14, default 3)', () => {
    expect(deliveryDaysToRead({ id: 'qm-x' })).toBe(DELIVERY_KEEP_DAYS)
    for (const state of DELIVERY_WAITING_STATES) expect(deliveryDaysToRead({ state })).toBe(DELIVERY_KEEP_DAYS)
    // A held message settles to removed once it leaves the hold: its first step is as old. One whose turn failed can sit in a stopped session for days.
    expect(DELIVERY_LONG_READ_STATES).toEqual(new Set([...DELIVERY_WAITING_STATES, 'turn_failed', 'removed']))
    expect(deliveryDaysToRead({ state: 'turn_failed' })).toBe(DELIVERY_KEEP_DAYS)
    expect(deliveryDaysToRead({ state: 'removed' })).toBe(DELIVERY_KEEP_DAYS)
    expect(deliveryDaysToRead({ state: 'read' })).toBe(3)
    expect(deliveryDaysToRead({})).toBe(3)
    expect(deliveryDaysToRead({ days: '7' })).toBe(7)
    expect(deliveryDaysToRead({ days: '99' })).toBe(DELIVERY_KEEP_DAYS)
  })
})

describe('the class', () => {
  it('every state a trail counts as waiting is in DELIVERY_WAITING_STATES', () => {
    const states: DeliveryState[] = ['read', 'written', 'queued', 'parked', 'held', 'carried', 'dropped', 'failed', 'cancelled', 'removed', 'sent']
    const waiting = states.filter((state) => {
      const lines: DeliveryLine[] = [{ at: new Date(Date.now() - DAY).toISOString(), step: 'sent', id: 'qm-s' }]
      if (state !== 'sent') lines.push({ at: new Date(Date.now() - DAY).toISOString(), step: state, id: 'qm-s' } as DeliveryLine)
      return trailsOf(lines, Date.now())[0]?.waitingMin !== undefined
    })
    expect(waiting.length).toBeGreaterThan(0)
    expect([...DELIVERY_WAITING_STATES].sort()).toEqual(waiting.sort())
  })
})

/**
 * 2026-12-09 audit: a note held 23 hours for a stopped task read as "held" with no told step (its
 * sender was Walnut's own title check, nobody to tell), and one held 182 hours read as never told
 * although its sender was told an hour after it was held. Every held quiet note the route lists
 * says whether its sender was told, or why nobody is: each kind of sender below.
 */
describe('a held note says whether its sender was told', () => {
  it('a session sender told, a script and Walnut itself with nobody to tell', async () => {
    const { holdQuietNote } = await import('../../../src/core/sessions/quiet-notes.js')
    const { _clearHeldNotices, tellStillWaiting } = await import('../../../src/core/sessions/held-notices.js')
    const { recordDelivery } = await import('../../../src/core/sessions/delivery-ledger.js')
    _clearHeldNotices()
    const sid = 'ffffffff-1111-4111-8111-999999999999'
    const at = Date.now() - 3 * 3600_000
    await holdQuietNote(sid, { key: 'eeeeeeee-1111-4111-8111-999999999999', label: 'VP' },
      { at, mid: 'qm-from-session', text: 'FYI.', from: 'eeeeeeee-1111-4111-8111-999999999999', whole: true, fromTask: 't-vp', task: 't-stopped', by: 'session' })
    await holdQuietNote(sid, { key: 'automation: watchdog@local', label: 'automation: watchdog' },
      { at, mid: 'qm-from-script', text: 'Paused.', task: 't-stopped', by: 'script' })
    await holdQuietNote(sid, { key: 'Walnut (title-topic)@local', label: 'Walnut (title-topic)' },
      { at, mid: 'qm-from-walnut', text: 'Your title moved.', by: 'walnut' })
    expect(tellStillWaiting(sid, 'stopped', Date.now(), 'the stopped task')).toBe(1)
    // Held after the tell: its sender is not told yet.
    await holdQuietNote(sid, { key: 'eeeeeeee-1111-4111-8111-999999999999', label: 'VP' },
      { at: Date.now(), mid: 'qm-fresh', text: 'FYI 2.', from: 'eeeeeeee-1111-4111-8111-999999999999', whole: true, fromTask: 't-vp', task: 't-stopped', by: 'session' })
    // A batched notice Walnut made (a direction notice's part, org/direction-notice.ts).
    const { DIRECTION_HELD_KEY, renderDirections } = await import('../../../src/core/org/direction-notice.js')
    const { holdFoldedNotice } = await import('../../../src/core/sessions/held-notices.js')
    await holdFoldedNotice(sid, DIRECTION_HELD_KEY, { at: Date.now(), mid: `qm-below@${sid}`, task: 't-child', text: 'It moved.', batch: { afterMs: 3600_000, count: 6 } },
      (parts, dropped) => renderDirections(parts, dropped), { now: Date.now() })
    for (const mid of ['qm-from-session', 'qm-from-script', 'qm-from-walnut', 'qm-fresh', `qm-below@${sid}`]) {
      await recordDelivery({ step: 'held', id: mid, sessionId: sid, taskId: 't-stopped', at: new Date(at).toISOString() })
    }

    const res = await request(app()).get('/api/delivery?state=held')
    const told = Object.fromEntries(res.body.messages.map((m: { id: string; senderTold?: string }) => [m.id, m.senderTold]))
    expect(told['qm-from-session']).toMatch(/^told at /)
    expect(told['qm-from-script']).toMatch(/^nobody to tell: a script/)
    expect(told['qm-from-walnut']).toBe('nobody to tell: Walnut itself made this notice')
    expect(told['qm-fresh']).toMatch(/^not told yet/)
    expect(told[`qm-below@${sid}`]).toBe('nobody to tell: Walnut itself made this notice')
    // The class: no held quiet note is left saying nothing about its sender.
    expect(res.body.messages.filter((m: { senderTold?: string }) => !m.senderTold).map((m: { id: string }) => m.id)).toEqual([])
    _clearHeldNotices()
  })
})
