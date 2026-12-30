/**
 * An ask the task answered is owed to no one (src/core/sessions/user-asks-model.ts owedAsks).
 *
 * The "Owes the user an answer" line of a lead's team note must not list a user message after the
 * task answered it. A turn-end verdict can keep naming an ask as owed because the work itself is
 * not done, although the task already gave a dry run and a question back, or delivered the result
 * (status needs). Such an ask waits on the user, so it must not be flagged or wake the task.
 *
 * Covers both shapes: once the task's status hands the move back to the user after their
 * message, the lead's note (staleOwedOf), the Stop hook and the wake (dueToWake) read nothing owed;
 * a bare promise ("I'll check", status working) is still owed. Then the source: every reader
 * outside the model reads owed asks through owedAsks, so a new reader cannot skip the check.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-asks-answered'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  addAsk, applyOwed, dueToWake, emptyUserAsks, handedToUser, NO_THREAD_WORDS, owedAsks, owedQuestionBlock, staleOwed, type OwedStatus, type UserAsksFile,
} from '../../../src/core/sessions/user-asks-model.js'
import { staleOwedOf } from '../../../src/core/sessions/user-asks.js'

const H = 3600_000
/** A task without Threads: the asks' own wake is every owed ask's waker. */
const ASKS_WAKE = { keepsThreads: false, orgOn: true }
const ms = (iso: string) => Date.parse(iso)

/** The cleanup case: an ask is filed, then judged owed at the turn end that asks a question back. */
function cleanupCase(): UserAsksFile {
  let f = emptyUserAsks('task-cleanup')
  f = addAsk(f, { id: 'ua-00000001', at: '2026-01-05T08:00:00.000Z', text: 'clean up the old seed list', via: 'chat' }).file
  return applyOwed(f, ['ua-00000001'], new Set(['ua-00000001']), '2026-01-05T08:55:00.000Z').file
}

/** The benchmark case: an ask is filed and judged owed at the first turn end, before the result is delivered. */
function benchmarkCase(): UserAsksFile {
  let f = emptyUserAsks('task-benchmark')
  f = addAsk(f, { id: 'ua-00000002', at: '2026-01-05T01:00:00.000Z', text: 'run the benchmark on a big oven timer list and show me the numbers', via: 'chat' }).file
  f = applyOwed(f, ['ua-00000002'], new Set(['ua-00000002']), '2026-01-05T01:05:00.000Z').file
  return f
}

const needs = (at: string, ask?: string): OwedStatus => ({ state: 'needs', source: 'session', at, checkedAt: at, ...(ask ? { ask } : {}) })
const working = (at: string): OwedStatus => ({ state: 'working', at })

describe('an answered ask is owed to no one', () => {
  it('the cleanup case: a dry run and "start with this plan?" hands it back; no flag at 6, 10, 12 or 13 hours, no wake', () => {
    const f = cleanupCase()
    const filed = ms(f.asks[0].at)
    for (const status of [needs('2026-01-05T08:55:00.015Z', 'Start the cleanup with this plan?'), needs('2026-01-05T08:55:00.015Z')]) {
      for (const h of [6, 10, 12, 13]) expect(staleOwed(f, status, NO_THREAD_WORDS, filed + h * H)).toEqual([])
      expect(dueToWake(f, status, NO_THREAD_WORDS, ms('2026-01-05T18:30:00.000Z'), ASKS_WAKE)).toEqual([])
    }
    // A task that says only "I'll check" and keeps working still owes the user an answer.
    const still = working('2026-01-05T08:55:00.015Z')
    expect(staleOwed(f, still, NO_THREAD_WORDS, filed + 6 * H).map((a) => a.id)).toEqual(['ua-00000001'])
    expect(dueToWake(f, still, NO_THREAD_WORDS, ms('2026-01-05T18:30:00.000Z'), ASKS_WAKE).map((a) => a.id)).toEqual(['ua-00000001'])
  })

  it('the benchmark case: the delivered result (status needs) hands it back; no wake while it waits on the user, no flag after delivery', () => {
    let f = benchmarkCase()
    expect(dueToWake(f, needs('2026-01-05T01:05:00.000Z'), NO_THREAD_WORDS, ms('2026-01-05T02:15:00.000Z'), ASKS_WAKE)).toEqual([])
    f = applyOwed(f, ['ua-00000002'], new Set(['ua-00000002']), '2026-01-05T03:00:00.000Z').file
    expect(staleOwed(f, needs('2026-01-05T03:00:00.010Z'), NO_THREAD_WORDS, ms('2026-01-05T03:40:00Z'))).toEqual([])
  })

  it('a message the user writes after the hand-back is owed again; a failed session hands nothing back', () => {
    let f = cleanupCase()
    f = addAsk(f, { id: 'ua-later001', at: '2026-01-05T10:00:00.000Z', text: 'and the shelf labels?', via: 'chat' }).file
    f = applyOwed(f, ['ua-00000001', 'ua-later001'], new Set(['ua-00000001', 'ua-later001']), '2026-01-05T10:01:00.000Z').file
    expect(owedAsks(f, needs('2026-01-05T08:55:00.015Z'), NO_THREAD_WORDS, ms('2026-01-05T12:00:00Z')).map((a) => a.id)).toEqual(['ua-later001'])
    // Its own question asked before the user wrote again does not answer the new message.
    expect(owedAsks(f, needs('2026-01-05T08:55:00.015Z', 'Start?'), NO_THREAD_WORDS, ms('2026-01-05T12:00:00Z')).map((a) => a.id)).toEqual(['ua-later001'])
    // Walnut's live record of what waits on the user (a prompt, a letter, a Board choice) is the user's move whenever they wrote.
    expect(owedAsks(f, { state: 'needs', source: 'choice', ask: 'Pick a design' }, NO_THREAD_WORDS, ms('2026-01-05T12:00:00Z'))).toEqual([])
    // A failed, machine-stopped or limited session carries an ask too, and answered nothing.
    const late = '2026-01-05T11:00:00Z'
    expect(handedToUser({ state: 'needs', source: 'error', ask: 'The session failed: restart it?', at: late }, f.asks[1])).toBe(false)
    expect(handedToUser({ state: 'needs', source: 'session', ask: 'Start?', at: late, stoppedBy: 'machine' }, f.asks[1])).toBe(false)
    expect(handedToUser({ state: 'needs', source: 'session', ask: 'Start?', at: late, limit: { engine: 'claude', auto: true } }, f.asks[1])).toBe(false)
    expect(handedToUser({ state: 'needs', source: 'session', ask: 'Start?', at: late }, f.asks[1])).toBe(true)
    expect(handedToUser({ state: 'read', toRead: 'answer', at: '2026-01-05T11:00:00Z' }, f.asks[1])).toBe(true)
    expect(handedToUser({ state: 'read', toRead: 'turn', at: '2026-01-05T11:00:00Z' }, f.asks[1])).toBe(false)
  })

  it('the turn-end question counts a plan or a question back as an answer, and "on it" as owed', () => {
    const block = owedQuestionBlock(cleanupCase().asks, ms('2026-01-05T09:00:00Z'))
    expect(block).toContain('[ua-00000001]')
    expect(block).toMatch(/"I will check" and "on it" are still owed/)
    expect(block).toMatch(/what he needs to decide \(a plan, a dry run, a question back to him\)/)
    expect(block).toMatch(/Work that still goes on after that answer belongs in your status/)
    expect(block).not.toMatch(/not done and reported back/)
  })
})

describe('the lead\'s note reads the same value', () => {
  beforeAll(async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    for (const f of [cleanupCase(), benchmarkCase()]) {
      await fsp.writeFile(path.join(WALNUT_HOME, 'user-asks', `${f.taskId}.json`), JSON.stringify(f))
    }
  })
  afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('staleOwedOf lists neither task once its status handed the move back, and lists one that only said "on it"', async () => {
    const base = { org_role: undefined, plugin_only: undefined, phase: 'NEED_ACTION' } as const
    const now = ms('2026-01-05T20:00:00Z')
    const answered = await staleOwedOf([
      { ...base, id: 'task-cleanup', user_status: needs('2026-01-05T08:55:00.015Z', 'Start?') as never },
      { ...base, id: 'task-benchmark', user_status: needs('2026-01-05T03:00:00.010Z') as never },
    ], now)
    expect([...answered.keys()]).toEqual([])
    const owed = await staleOwedOf([{ ...base, phase: 'IN_PROGRESS', id: 'task-cleanup', user_status: working('2026-01-05T08:55:00.015Z') as never }], now)
    expect([...owed.keys()]).toEqual(['task-cleanup'])
  })
})

describe('every reader of owed asks goes through owedAsks', () => {
  const SRC = path.resolve(__dirname, '../../../src')
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, out)
      else if (p.endsWith('.ts') || p.endsWith('.tsx')) out.push(p)
    }
    return out
  }

  it('no file outside the model reads an ask\'s owedAt, and the three readers pass the task\'s status', () => {
    const model = path.join(SRC, 'core/sessions/user-asks-model.ts')
    const readers = walk(SRC).filter((f) => f !== model && /\.owedAt\b/.test(fs.readFileSync(f, 'utf8')))
    expect(readers.map((f) => path.relative(SRC, f))).toEqual([])
    const store = fs.readFileSync(path.join(SRC, 'core/sessions/user-asks.ts'), 'utf8')
    const calls = store.split('\n').filter((l) => /\b(?:staleOwed|dueToWake|owedAsks)\(/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const l of calls) expect(l, `reads owed asks without the task's status: ${l.trim()}`).toMatch(/user_status/)
    // The lead's note takes its owed list from the store, not its own reading of the file.
    expect(fs.readFileSync(path.join(SRC, 'core/org/team-note.ts'), 'utf8')).toMatch(/staleOwedOf\(open, nowMs\)/)
  })
})
