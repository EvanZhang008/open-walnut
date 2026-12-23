/**
 * What a row of the applied-ops ledger costs the disk, on made-up rows whose pages outnumber a
 * checkpoint's many times (the live file: 416,000 rows in 800 MB).
 *
 * 2026-12-22: the ledger was 1.3 GB of writes a day for 15,000 rows of about 900 bytes: its op ids
 * were random, so each row, and each row the prune took out, had its pages for itself.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ledger-cost'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { LEDGER_TTL_MS, lookupApplied, pruneLedgerStep, recordApplied, _setLedgerFileForTesting } from '../../../src/core/offline-merge/ledger.js'
import { newCallId, writeOpId } from '../../../src/lib/op-call-id.js'
import { mintOpId as webMint } from '../../../web/src/api/op-id.js'
import Database, { type Database as DatabaseType } from '../../../src/lib/sqlite.js'
import { walCost, walReset } from '../../helpers/wal-cost.js'

const OLD_ROWS = 12_000
const NEW_ROWS = 150
const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex')
const body = (n: number) => JSON.stringify({ ok: true, words: 'garden '.repeat(80 + (n % 40)) })
const key = (opId: string) => ({ hostKey: 'local', home: WALNUT_HOME, opId })
/** The ids as clients made them before: random from their first character. */
const randomId = (n: number) => (n % 2 ? `oc-${hex(16)}-${hex(4)}-1` : `op-${hex(8)}`)
const outcome = (n: number) => ({ outcome: 'applied' as const, status: 200, source: 'http' as const, route: 'POST /api/x', body: body(n) })
let db: DatabaseType

beforeAll(() => {
  const file = path.join(WALNUT_HOME, 'cache', 'applied-ops.sqlite')
  _setLedgerFileForTesting(file)
  expect(lookupApplied(key('none'))).toBeNull()
  db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = OFF')
  const now = Date.now()
  const put = db.prepare('INSERT INTO applied_ops VALUES (?,?,?,?,?,?)')
  db.transaction(() => { for (let k = 0; k < OLD_ROWS; k++) put.run('local', WALNUT_HOME, randomId(k), 1, now - 86_400_000 - k, JSON.stringify(outcome(k))) })()
  walReset(db)
})
afterAll(() => { db.close(); _setLedgerFileForTesting(null) })

const record = (ids: string[]) => {
  ids.forEach((opId, n) => expect(recordApplied(key(opId), outcome(n))).toBe(true))
  return walCost(db).bytes / ids.length
}

/** The prune of these rows alone, a month on: its own batches take them out. */
const prune = (ids: string[]) => {
  const due = Date.now() + 5 * LEDGER_TTL_MS
  db.prepare('UPDATE applied_ops SET applied_at = CASE WHEN op_id IN (SELECT value FROM json_each(?)) THEN ? ELSE ? END').run(JSON.stringify(ids), due - LEDGER_TTL_MS - 1_000, due)
  walReset(db)
  while (pruneLedgerStep(due) === 'more') { /* the next batch */ }
  return walCost(db).bytes / ids.length
}

describe('the ledger\'s writes', () => {
  it('a row under a client\'s id shares its pages with the rows beside it, and so does the prune that takes it out', () => {
    const clients = Array.from({ length: NEW_ROWS }, (_, n) => (n % 2 ? writeOpId(newCallId(), 'POST', '/api/x', 1) : webMint()))
    const random = Array.from({ length: NEW_ROWS }, (_, n) => randomId(n))
    // Measured with random ids as the control: 92 KB a row beside 37 KB, and 43 KB beside 12 KB to prune.
    const put = { random: record(random), clients: record(clients) }
    expect(put.clients).toBeLessThan(put.random / 2)
    for (const opId of clients) expect(lookupApplied(key(opId))?.status).toBe(200)
    const pruned = { clients: prune(clients), random: prune(random) }
    expect(pruned.clients).toBeLessThan(pruned.random / 2)
    expect(db.prepare('SELECT COUNT(*) n FROM applied_ops').get()).toEqual({ n: OLD_ROWS })
    for (const opId of clients) expect(lookupApplied(key(opId))).toBeNull()
  })
})
