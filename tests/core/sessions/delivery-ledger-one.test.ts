/**
 * One message's trail, read without parsing the whole ledger (src/core/sessions/delivery-ledger-one.ts;
 * 2026-12-23: 119 lookups by id in 17 seconds parsed 15 days of ledger each, and the server grew by
 * 2 GB). It answers exactly what trailsOf over every kept day answers, for every way a line can bear
 * on a message, and parses only the lines that do. The ratchet holds the class: the full reader is
 * for a caller that needs every message.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-delivery-one'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { DELIVERY_KEEP_DAYS, DELIVERY_LEDGER_DIR, START_LINE_PREFIX, readDeliveryLines, trailsOf, type DeliveryLine, type DeliveryStep } from '../../../src/core/sessions/delivery-ledger.js'
import { deliveryTrailOf } from '../../../src/core/sessions/delivery-ledger-one.js'

const DAY = 24 * 3600_000
const NOW = Date.parse('2026-12-23T12:00:00Z')
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()

/** Appends each line to the file of its own day. */
async function write(lines: DeliveryLine[], tail = '\n'): Promise<void> {
  await fs.mkdir(DELIVERY_LEDGER_DIR(), { recursive: true })
  const byDay = new Map<string, string[]>()
  for (const l of lines) byDay.set(l.at.slice(0, 10), [...(byDay.get(l.at.slice(0, 10)) ?? []), JSON.stringify(l)])
  for (const [day, rows] of byDay) await fs.appendFile(path.join(DELIVERY_LEDGER_DIR(), `${day}.ndjson`), rows.join('\n') + tail)
}

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('one message\'s trail', () => {
  it('is the full reader\'s, for every message of ledgers made at random', async () => {
    // A fixed seed: the same ledgers on every run.
    let seed = 20261223
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    const steps: DeliveryStep[] = ['sent', 'held', 'queued', 'parked', 'written', 'read', 'carried', 'turn_ok', 'turn_failed', 'failed', 'removed', 'told', 'server_start']
    for (let round = 0; round < 12; round++) {
      await fs.rm(WALNUT_HOME, { recursive: true, force: true })
      const lines: DeliveryLine[] = []
      for (let i = 0; i < 300; i++) {
        const step = steps[rnd(steps.length)]
        const s = `s${rnd(4)}`
        const when = at(5 * DAY - i * 20 * 60_000)
        const id = `qm-${rnd(25)}`
        if (step === 'server_start') lines.push({ at: when, step } as DeliveryLine)
        else if (step === 'written' && rnd(3) === 0) lines.push({ at: when, step, id: `${START_LINE_PREFIX}${s}-${i}`, sessionId: s, ...(rnd(2) ? { lineUuid: `u-${s}-${i}` } : {}) })
        else if (step === 'read' && rnd(2)) {
          // A read no row names: under the uuid of a start, or of its own, soon after the last line.
          const start = lines.findLast((l) => l.id?.startsWith(START_LINE_PREFIX) && l.sessionId === s)
          lines.push({ at: start && rnd(2) ? new Date(Date.parse(start.at) + 60_000).toISOString() : when, step, sessionId: s, lineUuid: start?.lineUuid ?? `r-${i}` })
        } else if (step === 'read') lines.push({ at: when, step, sessionId: s, lineUuid: `u-${i}`, ids: [id, `qm-${rnd(25)}`] })
        else if (step === 'carried') lines.push({ at: when, step, id, sessionId: s, ids: [`mid-${rnd(12)}`, `mid-${rnd(12)}`] })
        else if (step === 'turn_ok' || step === 'turn_failed') {
          const read = lines.findLast((l) => l.step === 'read' && l.sessionId === s && !l.ids)
          lines.push({ at: when, step, sessionId: s, ids: [id], ...(read?.lineUuid ? { lineUuids: [read.lineUuid] } : {}) })
        } else lines.push({ at: when, step, id: rnd(3) ? id : `mid-${rnd(12)}`, sessionId: s, taskId: `t-${s}`, why: 'why "quoted"', title: '\u4e2d\u6587 title' })
      }
      await write(lines)
      const all = trailsOf(await readDeliveryLines(DELIVERY_KEEP_DAYS, NOW), NOW)
      expect(all.length).toBeGreaterThan(30)
      for (const t of all) expect(await deliveryTrailOf(t.id, NOW), t.id).toEqual(t)
    }
  })

  it('finds a line across the read chunks, a line longer than one, the last line with no newline, and nothing for an unknown id', async () => {
    const filler = (i: number): DeliveryLine => ({ at: at(DAY), step: 'queued', id: `qm-f${i}`, sessionId: 's9', why: 'x'.repeat(900) })
    await write([{ at: at(DAY), step: 'sent', id: 'qm-one', sessionId: 's1', title: 'y'.repeat(2_500_000) }])
    await write(Array.from({ length: 2500 }, (_, i) => filler(i)))
    await write([{ at: at(DAY), step: 'queued', id: 'qm-one', sessionId: 's1' }])
    await write(Array.from({ length: 2500 }, (_, i) => filler(3000 + i)))
    await write([{ at: at(DAY), step: 'written', id: 'qm-one', sessionId: 's1' }], '')
    const parse = vi.spyOn(JSON, 'parse')
    const got = await deliveryTrailOf('qm-one', NOW)
    const parsed = parse.mock.calls.length
    parse.mockRestore()
    expect(got?.steps.map((s) => s.step)).toEqual(['sent', 'queued', 'written'])
    // Only its own three lines, never the 5,000 beside them.
    expect(parsed).toBe(3)
    // An id that only starts like another is not that one.
    expect(await deliveryTrailOf('qm-on', NOW)).toBeNull()
    expect(await deliveryTrailOf('qm-none', NOW)).toBeNull()
  })
})

describe('the whole ledger is parsed only by a caller that needs every message', () => {
  it('ratchet: who calls readDeliveryLines', async () => {
    const src = path.resolve(import.meta.dirname, '../../../src')
    const callers: string[] = []
    for (const f of await fs.readdir(src, { recursive: true })) {
      if (!/\.tsx?$/.test(f) || f.endsWith('sessions/delivery-ledger.ts')) continue
      if (/\breadDeliveryLines\s*\(/.test(await fs.readFile(path.join(src, f), 'utf-8'))) callers.push(f)
    }
    // The route's lists (3 days, or a waiting state), and the teller's one read at its start. A new
    // caller that asks about one message takes deliveryTrailOf; one that reads again and again takes
    // deliveryLineTail (delivery-ledger-tail.ts).
    expect(callers.sort()).toEqual(['core/sessions/undelivered-tell.ts', 'web/routes/delivery.ts'])
  })
})
