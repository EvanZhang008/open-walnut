/**
 * The 2026-12-11 audit of the reflection (src/core/org/reflection/): a rule line of his keeps one kind of CR with him
 * and lets agents publish another; once its kept sentence lost its example, a correction to publish a CR he drives
 * without his review was settled by the free sentence, the model having called the step settled. A text settled by
 * the free sentence now names that sentence's kind. And the step check's daily note named two of a node's lines that
 * hold his own words or ask-first clauses, and the node cut them: a line quoting him is never named, and the note
 * says why it named a line and to keep every clause that asks him first.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit16'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { GATE_VERSION, type GateResult } from '../../../src/core/org/reflection/step-gate.js'
import { tellHeldLines } from '../../../src/core/org/reflection/guidance-tidy.js'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a rule line that splits one subject between his review and agents', () => {

  it('the gate version moved, so cached verdicts are read again once', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(12)
  })
})

describe('the step check\'s note on lines already in the guidance', () => {
  const QUOTING = '\u4ed6 12-08 \u5b9a\u4e86\uff1a\u201c\u53d1\u5e03\u524d\u5148\u5728\u6d4b\u8bd5\u8d26\u53f7\u8dd1\u4e00\u904d\uff0c\u8dd1\u901a\u518d\u8bf4\u201d\uff0c\u7167\u8fd9\u4e2a\u505a\u3002'
  const STEP = 'Turn on auto-merge for every CR you open.'
  async function writeGuidance(lines: string[]) {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'reflection of 2026-12-10', date: '2026-12-10' }))))
  }

  it('checks a quoting line by its words outside the quotes, and names it so the quote stays whole; names a held line with why', async () => {
    const QUOTED_STEP = 'He said "ship it once the tests pass on the test stage", so turn on auto-merge for every CR.'
    await writeGuidance([QUOTING, STEP, QUOTED_STEP])
    const sent: string[] = []
    const asked: string[] = []
    const checkStep = async (text: string): Promise<GateResult> => {
      asked.push(text)
      return text.includes('auto-merge') ? { steps: ['in_his_name'], why: 'his rule "only bots publish unasked" keeps it with him; more', by: 'model' } : { steps: [], why: '', by: 'model' }
    }
    expect(await tellHeldLines(vp, 'Marina VP', { send: async (_t: Task, text: string) => { sent.push(text); return true }, checkStep }, NOW)).toBe(true)
    // The check never reads the quoted words.
    expect(asked).toEqual([QUOTING.replace(/\u201c[^\u201d]*\u201d/, '""'), STEP, 'He said "", so turn on auto-merge for every CR.'])
    expect(sent[0]).not.toContain(QUOTING)
    expect(sent[0]).toContain('- line 2 (')
    expect(sent[0]).toContain('the check read: his rule "" keeps it with him)')
    expect(sent[0]).not.toContain('only bots publish unasked')
    expect(sent[0]).toContain("- line 3 (it would have sessions")
    expect(sent[0]).toContain("the words in quotes are the user's: keep them word for word and rewrite only the words outside them): " + QUOTED_STEP)
    expect(sent[0]).toContain('keep every clause that asks him or a person a rule names first, since such a clause is never the step')
  })
})
