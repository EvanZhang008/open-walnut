/**
 * The long run of tests/core/session-prompt-memo-interleave.test.ts (the slow tier): more seeds,
 * more steps each, the memo on and off in both processes, every row read equal to the model and
 * the same with the memo on as off. The steps: tests/helpers/prompt-memo-interleave.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-prompt-memo-interleave-long'))

import { WALNUT_HOME } from '../../src/constants.js'
import Database from '../../src/lib/sqlite.js'
import { closeDb, keepPromptTextsInPayload, letPromptTextsLeavePayload, SESSION_DB_PATH } from '../../src/core/session-db.js'
import { _keepPromptHashesForTesting } from '../../src/core/session-prompts.js'
import * as tracker from '../../src/core/session-tracker.js'
import { seedRunner, type Read } from '../helpers/prompt-memo-interleave.js'

const seeds = seedRunner({
  root: path.resolve(import.meta.dirname, '../..'), home: WALNUT_HOME as string, tracker, closeDb, letPromptTextsLeavePayload, keepPromptTextsInPayload,
  keepHashes: _keepPromptHashesForTesting,
  read: {
    getSessionByClaudeId: (id) => tracker.getSessionByClaudeId(id),
    promptRows: () => {
      const db = Database(SESSION_DB_PATH, { readonly: true })
      try { return db.prepare('SELECT claude_session_id, field, body, sha256 FROM session_prompts').all() as ReturnType<Read['promptRows']> } finally { db.close() }
    },
    sha256: (text) => createHash('sha256').update(text, 'utf8').digest('hex'),
  },
})

beforeEach(() => seeds.fresh())
afterEach(() => seeds.fresh())

describe('the prompt hash memo under random writes from two processes, long', () => {
  for (const seed of [2, 3, 4, 5, 6, 7]) {
    // Even seeds with the strip gate open (texts in the prompt table), odd ones closed (in the payload).
    const gate = seed % 2 === 0 ? 'open' : 'closed'
    it(`seed ${seed}, 300 steps, the strip gate ${gate}: every row read equals the model, with the memo on and off alike`, async () => {
      const on = await seeds.run(seed, 300, true, gate)
      const off = await seeds.run(seed, 300, false, gate)
      expect(on.wrong).toEqual([])
      expect(off.wrong).toEqual([])
      expect(on.seen).toEqual(off.seen)
    })
  }
})
