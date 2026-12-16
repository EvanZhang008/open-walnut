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
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { allowOwnRowWrites } from '../../../src/core/session-db.js'
import { startLoopBudget } from '../../../src/core/session-channel/start-budget.js'
import { ownSessionRows } from '../../../src/core/session-channel/host-boot.js'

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

  it('give the loop a turn whenever the start budget is spent, before each row', async () => {
    vi.spyOn(startLoopBudget, 'over').mockReturnValue(true)
    const yields = vi.spyOn(startLoopBudget, 'yieldTurn')
    let turns = 0
    let counting = true
    const count = (): void => { if (!counting) return; turns++; setImmediate(count) }
    setImmediate(count)
    const rows = await ownSessionRows(HOST)
    counting = false
    expect(rows).toHaveLength(6)
    expect(yields, 'a yield before each own row').toHaveBeenCalledTimes(6)
    expect(turns, 'turns of the loop while the rows were read').toBeGreaterThanOrEqual(6)
  })
})
