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

  it('the window rule: one message or a waiting state reads every kept day, else days (1 to 14, default 3)', () => {
    expect(deliveryDaysToRead({ id: 'qm-x' })).toBe(DELIVERY_KEEP_DAYS)
    for (const state of DELIVERY_WAITING_STATES) expect(deliveryDaysToRead({ state })).toBe(DELIVERY_KEEP_DAYS)
    // A held message settles to removed once it leaves the hold: its first step is as old.
    expect(DELIVERY_LONG_READ_STATES).toEqual(new Set([...DELIVERY_WAITING_STATES, 'removed']))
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
