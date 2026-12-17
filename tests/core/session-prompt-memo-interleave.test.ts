/**
 * The prompt hash memo never makes a write that should land skip, whatever another process wrote
 * in between (src/core/session-prompts.ts promptSha256; the steps: tests/helpers/prompt-memo-interleave.ts).
 *
 * This process and another one (each its own connection and its own memo) write one session row
 * in a seeded random order: status writes, new texts, the same text again, the row's first text
 * back, renames, a delete with a new row of the same id, a text cleared; texts from a pool with
 * equal texts, more than the memo keeps, two of one length, and one over 1,048,576 characters.
 * After each step the row read back equals the model's, and each prompt row's sha256 is its body's. Each seed runs with the memo on and off in both
 * processes, with the strip gate open (texts in the prompt table) and closed (in the payload): with
 * the memo on and off the same rows are read, step by step.
 *
 * This file is the short run (the land guards run it); session-prompt-memo-interleave-long.test.ts
 * (the slow tier) runs more seeds, longer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

/** sha256 digests of texts over 10,000 characters while a write of this process runs. */
let counting = false
let hashes = 0
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  const createHash = ((algorithm: string, ...rest: unknown[]) => {
    const h = (actual.createHash as (...a: unknown[]) => import('node:crypto').Hash)(algorithm, ...rest)
    if (algorithm !== 'sha256') return h
    const update = h.update.bind(h)
    ;(h as { update: unknown }).update = (data: unknown, ...more: unknown[]) => {
      if (counting && typeof data === 'string' && data.length > 10_000) hashes += 1
      return (update as (...a: unknown[]) => unknown)(data, ...more)
    }
    return h
  }) as typeof actual.createHash
  return { ...actual, default: { ...actual, createHash }, createHash }
})
vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-memo-interleave'))

import { createHash } from 'node:crypto'
import { WALNUT_HOME } from '../../src/constants.js'
import Database from '../../src/lib/sqlite.js'
import { closeDb, keepPromptTextsInPayload, letPromptTextsLeavePayload, SESSION_DB_PATH } from '../../src/core/session-db.js'
import { _keepPromptHashesForTesting } from '../../src/core/session-prompts.js'
import * as tracker from '../../src/core/session-tracker.js'
import { seedRunner, type Gate, type Read } from '../helpers/prompt-memo-interleave.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

const seeds = seedRunner({
  root: ROOT, home: WALNUT_HOME as string, tracker, closeDb, letPromptTextsLeavePayload, keepPromptTextsInPayload, keepHashes: _keepPromptHashesForTesting,
  read: {
    getSessionByClaudeId: (id) => tracker.getSessionByClaudeId(id),
    promptRows: () => {
      const db = Database(SESSION_DB_PATH, { readonly: true })
      try { return db.prepare('SELECT claude_session_id, field, body, sha256 FROM session_prompts').all() as ReturnType<Read['promptRows']> } finally { db.close() }
    },
    sha256: (text) => {
      const was = counting
      counting = false
      try { return createHash('sha256').update(text, 'utf8').digest('hex') } finally { counting = was }
    },
  },
})

beforeEach(() => seeds.fresh())
afterEach(() => seeds.fresh())

/** One seed with the memo on or off in both processes: the rows read, and the hashes this one paid. */
async function runSeed(seed: number, steps: number, memo: boolean, gate: Gate): Promise<{ seen: string[]; wrong: string[]; hashes: number }> {
  hashes = 0
  const out = await seeds.run(seed, steps, memo, gate, (on) => { counting = on })
  return { ...out, hashes }
}

describe('the prompt hash memo under random writes from two processes', () => {
  for (const gate of ['open', 'closed'] as const) {
    it(`seed 1, 60 steps, the strip gate ${gate}: every row read equals the model, with the memo on and off alike`, async () => {
      const on = await runSeed(1, 60, true, gate)
      const off = await runSeed(1, 60, false, gate)
      expect(on.wrong).toEqual([])
      expect(off.wrong).toEqual([])
      expect(on.seen).toEqual(off.seen)
      // The memo was in play: with it this process hashed fewer texts for the same steps.
      expect(on.hashes).toBeLessThan(off.hashes)
    })
  }
})
