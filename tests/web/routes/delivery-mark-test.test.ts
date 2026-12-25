/**
 * POST /api/delivery/mark-test puts right who sent a message the ledger recorded as the user's
 * (src/core/sessions/delivery-ledger-mark.ts). 2026-12-25: a check's script asked questions that were
 * kept as his own typing, and an audit of his words reads the ledger.
 *
 * - every line written before the mark is still there, byte for byte, and one line is added a message;
 * - the message says which test run sent it, and its state, session, turn and tells stay as they were;
 * - an id the ledger does not hold is said back, never written; the same call again adds nothing.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-delivery-mark'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { DELIVERY_LEDGER_DIR, _resetDeliveryTurns, deliveryLedgerWritten, recordDelivery, trailsOf, turnFailureOf, type DeliveryLine, type DeliveryStep } from '../../../src/core/sessions/delivery-ledger.js'
import { MARK_MAX } from '../../../src/core/sessions/delivery-ledger-mark.js'
import { STEP_MEANING } from '../../../src/core/sessions/undelivered-tell.js'
import { deliveryRouter } from '../../../src/web/routes/delivery.js'

const DAY = 24 * 3600_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const fileOf = (at: string) => path.join(DELIVERY_LEDGER_DIR(), `${at.slice(0, 10)}.ndjson`)

async function write(lines: DeliveryLine[]): Promise<void> {
  await fs.mkdir(DELIVERY_LEDGER_DIR(), { recursive: true })
  for (const l of lines) await fs.appendFile(fileOf(l.at), `${JSON.stringify(l)}\n`)
}
async function everything(): Promise<string> {
  await deliveryLedgerWritten()
  const names = (await fs.readdir(DELIVERY_LEDGER_DIR())).sort()
  return (await Promise.all(names.map((n) => fs.readFile(path.join(DELIVERY_LEDGER_DIR(), n), 'utf-8')))).join('')
}
const app = () => { const a = express(); a.use(express.json()); a.use('/api/delivery', deliveryRouter); return a }
const mark = (body: unknown) => request(app()).post('/api/delivery/mark-test').send(body as object)
const read = async (id: string) => (await request(app()).get(`/api/delivery?id=${id}`)).body.messages[0]

/** A start's first line and a queued question, as the ledger kept them under the user's name. */
const START = 'start-aaaaaaaa-1111-4111-8111-111111111111-mjl0x1'
const ROWS: DeliveryLine[] = [
  { at: ago(2 * DAY), step: 'written', id: START, sessionId: 's-copy', source: 'side-thread:typed-message' },
  { at: ago(2 * DAY - 1000), step: 'read', sessionId: 's-copy', lineUuid: 'u-1' },
  { at: ago(60_000), step: 'queued', id: 'qm-ask', sessionId: 's-standby', taskId: 't-1', source: 'side-thread' },
  { at: ago(50_000), step: 'read', ids: ['qm-ask'], sessionId: 's-standby', lineUuid: 'u-2' },
  { at: ago(40_000), step: 'queued', id: 'qm-his', sessionId: 's-standby', source: 'ui' },
]

beforeEach(async () => {
  await deliveryLedgerWritten()
  _resetDeliveryTurns()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('messages a test run sent under the user\'s name', () => {
  it('are marked with the run, and nothing else about them or the ledger changes', async () => {
    await write(ROWS)
    const before = await everything()
    const was = await Promise.all([START, 'qm-ask', 'qm-his'].map(read))

    const res = await mark({ ids: [START, 'qm-ask', 'qm-nowhere'], run: 'garden-check' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toEqual({ run: 'garden-check', marked: [START, 'qm-ask'], already: [], missing: ['qm-nowhere'] })

    const after = await everything()
    expect(after.split('\n').filter((l) => !l.includes('"marked"')).join('\n')).toBe(before)
    expect(after.split('\n').filter((l) => l.includes('"marked"')).map((l) => JSON.parse(l))).toEqual([START, 'qm-ask'].map((id) => (
      { at: expect.any(String), step: 'marked', id, via: 'test', run: 'garden-check', by: expect.any(String) })))

    const now = await Promise.all([START, 'qm-ask', 'qm-his'].map(read))
    // Who marked it, and when, beside the run.
    const said = { run: 'garden-check', by: expect.any(String), at: expect.any(String) }
    expect(now.map((t) => t.test)).toEqual([said, said, undefined])
    // Everything but the mark reads as before: the state, the session, the task, the steps.
    expect(now.map(({ test: _test, steps, ...t }) => ({ ...t, steps: steps.filter((s: DeliveryLine) => s.step !== 'marked') }))).toEqual(was)
    expect(was.map((t) => t.state)).toEqual(['read', 'read', 'queued'])
  })

  it('the same call again adds no line; another run\'s name replaces the first', async () => {
    await write(ROWS)
    await mark({ ids: ['qm-ask'], run: 'garden-check' })
    const once = await everything()
    expect((await mark({ ids: ['qm-ask', 'qm-ask'], run: 'garden-check' })).body).toMatchObject({ marked: [], already: ['qm-ask'] })
    expect(await everything()).toBe(once)
    expect((await mark({ ids: ['qm-ask'], run: 'orchard-check' })).body).toMatchObject({ marked: ['qm-ask'] })
    expect((await read('qm-ask')).test.run).toBe('orchard-check')
  })

  it('a wrong mark is taken back by one more line, and can be set again', async () => {
    await write(ROWS)
    const was = await read('qm-his')
    await mark({ ids: ['qm-his'], run: 'garden-check' })
    const marked = await everything()
    expect((await mark({ ids: ['qm-his', 'qm-ask'], undo: true })).body).toEqual({ undo: true, marked: ['qm-his'], already: ['qm-ask'], missing: [] })
    const after = await everything()
    expect(after.startsWith(marked)).toBe(true)
    expect(after.slice(marked.length).trim().split('\n').map((l) => JSON.parse(l))).toEqual([{ at: expect.any(String), step: 'marked', id: 'qm-his', via: 'undo', by: expect.any(String) }])
    const now = await read('qm-his')
    expect(now.test).toBeUndefined()
    expect({ ...now, steps: now.steps.filter((s: DeliveryLine) => s.step !== 'marked') }).toEqual(was)
    await mark({ ids: ['qm-his'], run: 'garden-check' })
    expect((await read('qm-his')).test.run).toBe('garden-check')
  })

  it('a list whose window holds only the mark shows no message for it', async () => {
    const old = { at: ago(6 * DAY), step: 'read' as const, id: 'qm-last-week', sessionId: 's-copy' }
    await write([old, ...ROWS])
    await mark({ ids: ['qm-last-week'], run: 'garden-check' })
    const list = (await request(app()).get('/api/delivery')).body.messages as Array<{ id: string }>
    expect(list.map((m) => m.id)).toContain('qm-his')
    expect(list.map((m) => m.id)).not.toContain('qm-last-week')
    expect(await read('qm-last-week')).toMatchObject({ state: 'read', test: { run: 'garden-check' } })
  })

  it('refuses a call that names no run or no ids, and writes nothing', async () => {
    await write(ROWS)
    const before = await everything()
    for (const body of [{}, { ids: [], run: 'x' }, { ids: 'qm-ask', run: 'x' }, { ids: ['qm-ask', 7], run: 'x' }, { ids: ['qm-ask'] }, { ids: ['qm-ask'], run: ' ' }, { ids: ['qm-ask'], run: 'x', undo: true }, { undo: true },
      { ids: Array.from({ length: MARK_MAX + 1 }, (_, i) => `qm-${i}`), run: 'x' }]) {
      expect((await mark(body)).status, JSON.stringify(body).slice(0, 60)).toBe(400)
    }
    expect(await everything()).toBe(before)
  })
})

describe('a mark says who sent a message, never where it is', () => {
  it('no state a message can be in moves when it is marked', () => {
    // Every step the ledger has, read from the table each new one must join.
    for (const step of Object.keys(STEP_MEANING) as DeliveryStep[]) {
      if (step === 'server_start' || step === 'marked') continue
      const lines = [{ at: ago(5000), step: 'sent', id: 'qm-1', from: 'person' }, { at: ago(4000), step, id: 'qm-1', ids: ['qm-1'], sessionId: 's1' }] as DeliveryLine[]
      const marked = [...lines, { at: ago(0), step: 'marked', id: 'qm-1', via: 'test', run: 'garden-check' } as DeliveryLine]
      const [a] = trailsOf(lines); const [b] = trailsOf(marked)
      expect([b!.state, b!.from], step).toEqual([a!.state, a!.from])
      expect(b!.test?.run, step).toBe('garden-check')
    }
    expect(STEP_MEANING.marked).toBe('bookkeeping')
  })

  it('a message waiting behind a failed turn still waits after its mark', async () => {
    await recordDelivery({ step: 'read', ids: ['qm-2'], sessionId: 's2', lineUuid: 'u-9' })
    await recordDelivery({ step: 'turn_failed', ids: ['qm-2'], lineUuids: ['u-9'], sessionId: 's2', why: 'overloaded' })
    expect(turnFailureOf('qm-2')).toMatchObject({ why: 'overloaded' })
    await mark({ ids: ['qm-2'], run: 'garden-check' })
    expect(turnFailureOf('qm-2')).toMatchObject({ why: 'overloaded' })
  })
})
