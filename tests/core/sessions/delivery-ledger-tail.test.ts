/**
 * The ledger's repeated reader (sessions/delivery-ledger-tail.ts) gives each line once, however many
 * reads are asked for at once: two that both took the same new bytes kept them twice and moved the
 * offset past lines nobody had read (2026-12-24, found beside the same fault in session-history.ts).
 */
import { it, expect, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-delivery-tail'))

import { DELIVERY_LEDGER_DIR } from '../../../src/core/sessions/delivery-ledger.js'
import { deliveryLineTail } from '../../../src/core/sessions/delivery-ledger-tail.js'

it('gives every line once to reads asked for at once', async () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  await fs.mkdir(DELIVERY_LEDGER_DIR(), { recursive: true })
  const add = (id: string) => fs.appendFile(path.join(DELIVERY_LEDGER_DIR(), '2026-12-23.ndjson'), JSON.stringify({ at: new Date(now).toISOString(), step: 'sent', id }) + '\n')
  const tail = deliveryLineTail(() => true)
  const want: string[] = []
  for (const id of ['qm-1', 'qm-2', 'qm-3', 'qm-4']) {
    await add(id)
    want.push(id)
    for (const lines of await Promise.all([tail.read(2, now), tail.read(2, now)])) expect(lines.map((l) => l.id)).toEqual(want)
  }
})
