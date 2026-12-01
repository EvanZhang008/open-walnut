/**
 * A line write the store does not make is accounted too (src/core/sessions/status-thread-line.ts
 * withStoreRefusals, threads-store.ts writeOwnThreads; status-threads.ts applyThreadLines). The
 * planner says `written`, and the store may still refuse it: here a line with news on a thread Walnut
 * closed by itself plans a reopen, which a status line's write never makes. Its outcome is
 * `store_refused` with the store's reason, it is listed as unwritten, and (switch on) it is told.
 * Through the real store, with invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-thread-line-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { applyThreadLines } from '../../../src/core/sessions/status-threads.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { setLineWordsCurrent, unwrittenOf, type LineOutcome } from '../../../src/core/sessions/status-thread-line.js'
import { refusalText, unwrittenRefusals } from '../../../src/core/org/reply-card-told.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const TASK = 'garden-line-store-task'
const HOUR_AGO = new Date(Date.now() - 3600_000).toISOString()
const SETTLED = 'th-a1b2c3e1'
const BUSY = 'th-a1b2c3e2'

function thread(id: string, title: string, extra: Partial<OrgThread>): OrgThread {
  return {
    id, title, titled: true, state: 'working', messages: [], createdAt: HOUR_AGO, updatedAt: HOUR_AGO,
    opener: { text: `${title} started.`, at: HOUR_AGO, from: 'node', by: `task:${TASK}` }, ...extra,
  } as OrgThread
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  const file: ThreadsFile = { version: 1, taskId: TASK, threads: [
    thread(SETTLED, 'Balcony herbs', { state: 'answered', reply: 'Basil and thyme are on the rail.', replyAt: HOUR_AGO, closed: { how: 'acked', at: HOUR_AGO, by: 'agent', settled: 'chat' } }),
    thread(BUSY, 'Rail planter', { state: 'working' }),
  ] }
  await fs.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify(file))
})
afterEach(() => setLineWordsCurrent(false))

describe('a planned line write the store does not make', () => {
  it('is store_refused with the store\'s reason, listed as unwritten, and told with the switch on', async () => {
    setLineWordsCurrent(true)
    const out: { outcomes?: LineOutcome[] } = {}
    const report = { threads: [
      { id: SETTLED, title: 'Balcony herbs', state: 'working' as const, progress: 'Potting the mint in the shade now.' },
      { id: BUSY, title: 'Rail planter', state: 'working' as const, progress: 'Screwing the planter to the rail.' },
    ] }
    const changed = await applyThreadLines(TASK, report, undefined, 'reply card lines', undefined, undefined, out)
    expect(changed).toEqual([BUSY])
    expect(out.outcomes).toEqual([
      { id: SETTLED, why: 'store_refused', news: true, store: { code: 'hands_to_user', text: expect.any(String) } },
      { id: BUSY, why: 'written', news: true },
    ])
    // The thread is as it was.
    const settled = (await readThreads(TASK)).threads.find((t) => t.id === SETTLED)!
    expect(settled).toMatchObject({ reply: 'Basil and thyme are on the rail.', closed: { settled: 'chat' } })
    // Ids and reason names on the log rows; the store's words in what the session is told.
    expect(unwrittenOf(out.outcomes!)).toEqual([{ thread: SETTLED, why: 'store_refused', store: 'hands_to_user' }])
    const told = unwrittenRefusals(out.outcomes!)
    expect(told.map((r) => [r.thread, r.why])).toEqual([[SETTLED, 'store_refused']])
    expect(await refusalText(told[0])).toContain('neither reopens a closed thread')
  })

  it('with the switch off it is counted, not told', async () => {
    const out: { outcomes?: LineOutcome[] } = {}
    await applyThreadLines(TASK, { threads: [{ id: SETTLED, title: 'Balcony herbs', state: 'answered', progress: 'Mint went in the shade too.' }] }, undefined, 'reply card lines', undefined, undefined, out)
    expect(out.outcomes?.map((o) => o.why)).toEqual(['store_refused'])
    expect(unwrittenRefusals(out.outcomes!)).toEqual([])
  })
})
