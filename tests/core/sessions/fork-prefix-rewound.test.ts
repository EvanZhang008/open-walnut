/**
 * The history a rewind's copy inherits, before it has a transcript of its own (fork-prefix.ts
 * readForkPrefix): its source's rows, cut where the copy went back to.
 *
 * 2026-12-23: the copy's row named only the transcript line its CLI resumes at, and the cut looked
 * for that line's uuid among the rows. An answer's row is named by its API message id, so after an
 * answer nothing was found and the copy showed its source whole. Its row names the row now
 * (`rewoundAtRowId`); a copy made before that is cut by the line's uuid, as it was.
 */
import { describe, it, expect, vi } from 'vitest'

const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())
const rows = vi.hoisted(() => new Map<string, Array<Record<string, unknown>>>())

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-history.js', () => ({ rewriteHistoryRemoteImages: async (m: unknown) => m }))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async (sid: string) => ({ messages: rows.get(sid) ?? [] }),
}))

import { readForkPrefix } from '../../../src/core/sessions/fork-prefix.js'

/** The line of the first answer: where the copy's CLI resumes. No row carries it. */
const ANSWER_LINE = '0199ee01-0000-4000-8000-0000000000a1'
const at = (i: number) => new Date(Date.UTC(2026, 11, 23, 0, 0, i)).toISOString()

describe('the history a rewind\'s copy inherits from its source', () => {
  const source = [
    { role: 'user', text: 'first', msgId: '0199ee01-0000-4000-8000-000000000001', timestamp: at(1) },
    { role: 'assistant', text: 'answer one', msgId: 'msg_answer_one', timestamp: at(2) },
    { role: 'user', text: 'the ask taken back', msgId: '0199ee01-0000-4000-8000-000000000002', timestamp: at(3) },
    { role: 'assistant', text: 'answer two', msgId: 'msg_answer_two', timestamp: at(4) },
  ]
  const copy = (extra: Record<string, unknown>) => ({ claudeSessionId: 'copy', forkedFromSessionId: 'src', cwd: '/work/a', rewoundAtMessageUuid: ANSWER_LINE, ...extra }) as never
  const words = async (extra: Record<string, unknown>) => (await readForkPrefix(copy(extra), 'copy')).messages.map((m) => m.text)

  it('ends at the row the rewind recorded: the answer before the ask', async () => {
    records.set('src', { claudeSessionId: 'src', cwd: '/work/a' })
    rows.set('src', source)
    expect(await words({ rewoundAtRowId: 'msg_answer_one' })).toEqual(['first', 'answer one'])
  })

  it('a copy that went back to before the first row inherits none', async () => {
    expect(await words({ rewoundAtRowId: 'none' })).toEqual([])
  })

  it('a copy made before the row was recorded is cut by the line\'s uuid, which names a row only for a message of his', async () => {
    // After an answer: not found, the source whole (what every copy showed before the row was recorded).
    expect(await words({})).toEqual(['first', 'answer one', 'the ask taken back', 'answer two'])
    // After a message of his own: that row.
    expect(await words({ rewoundAtMessageUuid: '0199ee01-0000-4000-8000-000000000001' })).toEqual(['first'])
  })
})
