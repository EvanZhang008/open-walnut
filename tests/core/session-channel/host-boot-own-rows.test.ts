/**
 * host-boot.ts ownSessionRows: this host's own rows, whole (their prompts in them), read in slices of
 * the session side's start budget, never all in one turn of the loop.
 *
 * 2026-12-15T14:49Z, clouddev's host replica's start: the read of every own row whole, in one turn,
 * held its loop 458 and 232 ms (its stall records: ownRows < withPromptFields). The real-size guard is
 * host-own-rows-loop.test.ts; this one says it without a clock: with the budget always spent, the read
 * yields before every row.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-boot-own-rows'))

import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { allowOwnRowWrites } from '../../../src/core/session-db.js'
import { startLoopBudget } from '../../../src/core/session-channel/start-budget.js'
import { ownSessionRows } from '../../../src/core/session-channel/host-boot.js'
import { setOwnRowListener } from '../../../src/core/session-channel/row-hook.js'
import { rowDigest } from '../../../src/core/session-channel/said-rows.js'
import type { SessionRecord } from '../../../src/core/types.js'
import { wholeRecordStats } from '../../../src/core/session-whole-records.js'

const HOST = 'devbox'
const ENV = ['WALNUT_ROLE', 'WALNUT_HOST_KEY'] as const
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))

beforeAll(async () => {
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = HOST
  _resetServerRoleForTesting()
  allowOwnRowWrites(HOST)
  for (let i = 0; i < 6; i++) {
    await createSessionRecord(`own-${i}`, '', 'p', '/w', { host: HOST, judge: 'host', appliedAppendSystemPrompt: `the spawn prompt of ${i}` } as never)
  }
})

afterEach(() => { vi.restoreAllMocks() })

afterAll(() => {
  allowOwnRowWrites(null)
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  _resetServerRoleForTesting()
})

describe('a host\'s own rows read whole', () => {
  it('are every own row, each whole with its prompt', async () => {
    const rows = await ownSessionRows(HOST)
    expect(rows.map((r) => r.claudeSessionId).sort()).toEqual(['own-0', 'own-1', 'own-2', 'own-3', 'own-4', 'own-5'])
    for (const r of rows) expect(r.appliedAppendSystemPrompt).toBe(`the spawn prompt of ${r.claudeSessionId.slice(4)}`)
  })

  // 2026-12-17, clouddev: each leader ask for one row read every own row whole (a SQLite read and
  // its payload's parse each), 500 to 700 ms of the host's loop an ask.
  it('for a resync of named sessions, read only those rows whole: N own rows and an ask for 1 is one whole read', async () => {
    const reads = (): number => { const st = wholeRecordStats(); return st.hits + st.misses }
    const before = reads()
    const all = await ownSessionRows(HOST)
    expect(all).toHaveLength(6)
    const perAll = reads() - before
    // The count sees each whole read (else the next line proves nothing).
    expect(perAll, 'whole reads for every own row').toBe(6)
    const mid = reads()
    const one = await ownSessionRows(HOST, new Set(['own-3']))
    expect(one.map((r) => r.claudeSessionId)).toEqual(['own-3'])
    expect(one[0]!.appliedAppendSystemPrompt).toBe('the spawn prompt of 3')
    expect(reads() - mid, 'whole reads for an ask of one').toBe(1)
    const none = await ownSessionRows(HOST, new Set(['not-here']))
    expect(none).toEqual([])
  })

  // A start leaves out the rows whose digest is the one taken from the hook's row (said-rows.ts): a
  // difference between the two reads would send every row again, with nothing to show for it.
  it('are, by their digest, the rows the row hook announced when they were written', async () => {
    const announced = new Map<string, SessionRecord>()
    setOwnRowListener((row) => { announced.set(row.claudeSessionId, row) })
    try {
      await updateSessionRecord('own-2', { process_status: 'idle', messageCount: 4, title: 'Marina plan' })
      await updateSessionRecord('own-4', { errorMessage: 'cut', pid: 4242 })
      await updateSessionRecord('own-4', { errorMessage: undefined, pid: undefined })
    } finally { setOwnRowListener(null) }
    expect([...announced.keys()].sort()).toEqual(['own-2', 'own-4'])
    for (const [sid, row] of announced) {
      const [read] = await ownSessionRows(HOST, new Set([sid]))
      expect(rowDigest(JSON.parse(JSON.stringify(read)))).toBe(rowDigest(JSON.parse(JSON.stringify(row))))
    }
  })

  it('hand out rows of their own: a change to one is not the store\'s', async () => {
    const [a] = await ownSessionRows(HOST, new Set(['own-1']))
    a!.title = 'changed by a reader'
    const [b] = await ownSessionRows(HOST, new Set(['own-1']))
    expect(b!.title).not.toBe('changed by a reader')
  })

  it('give the loop a turn whenever the start budget is spent, before the list and before each row', async () => {
    vi.spyOn(startLoopBudget, 'over').mockReturnValue(true)
    const yields = vi.spyOn(startLoopBudget, 'yieldTurn')
    let turns = 0
    let counting = true
    const count = (): void => { if (!counting) return; turns++; setImmediate(count) }
    setImmediate(count)
    const rows = await ownSessionRows(HOST)
    counting = false
    expect(rows).toHaveLength(6)
    expect(yields, 'a yield before the list of them, and before each own row').toHaveBeenCalledTimes(7)
    expect(turns, 'turns of the loop while the rows were read').toBeGreaterThanOrEqual(7)
  })
})
