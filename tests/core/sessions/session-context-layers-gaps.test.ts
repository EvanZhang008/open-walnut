/**
 * A session's "What it reads" tells three preview states apart (session-context-layers.ts ReadGap;
 * 2026-12-12 design review: a timed-out hint read showed as "nothing would be added", and a failed
 * compaction part gave a partial total with no warning): a read that fails or runs past its deadline
 * is a gap that names it and why; the parts that were read still show; nothing read and nothing due
 * are not the same answer. The reads themselves are stubbed here: what is under test is how their
 * failures reach the answer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { SessionRecord } from '../../../src/core/types.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-scl-gaps'))

const reads = vi.hoisted(() => ({
  hints: (): Promise<unknown[]> => Promise.resolve([]),
  notice: (): Promise<unknown> => Promise.resolve(null),
  openItems: (_sid: string, _now: number, _opts: { part?: number; wordsPart?: number; morePart?: number }): Promise<{ text?: string }> => Promise.resolve({ text: '' }),
}))

vi.mock('../../../src/core/hints/hint-send.js', () => ({ previewNextSendHints: () => reads.hints() }))
vi.mock('../../../src/core/sessions/instruction-notice.js', () => ({ previewInstructionNotice: () => reads.notice() }))
vi.mock('../../../src/core/sessions/open-items.js', () => ({ collectOpenItems: (sid: string, now: number, opts: { part?: number; wordsPart?: number; morePart?: number }) => reads.openItems(sid, now, opts) }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: () => Promise.resolve({}) }))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: () => Promise.resolve({ id: 't1', title: 'Sort the seed list', phase: 'IN_PROGRESS' }) }))
vi.mock('../../../src/core/sessions/session-context.js', () => ({ composeSessionContext: () => Promise.resolve({ composed: { blocks: [] } }) }))

const { readSessionContextLayers } = await import('../../../src/core/sessions/session-context-layers.js')

const record = { claudeSessionId: 'sid-gaps', taskId: 't1', appliedAppendSystemPrompt: 'A start prompt.', mcpMountStatus: { walnut: 'blocked' } } as unknown as SessionRecord
const never = () => new Promise<never>(() => undefined)

beforeEach(() => {
  reads.hints = () => Promise.resolve([])
  reads.notice = () => Promise.resolve(null)
  reads.openItems = () => Promise.resolve({ text: '' })
})

describe('session context layers: unavailable, partial and nothing due', () => {
  it('nothing due: every read answered, and none had anything', async () => {
    const got = await readSessionContextLayers(record)
    expect(got.messages).toMatchObject({ parts: [], gaps: [], notice: 'none' })
    expect(got.compaction).toMatchObject({ hooked: true, parts: [], gaps: [] })
    expect(got.taskTitle).toBe('Sort the seed list')
  })

  it('unavailable: a failed hint plan and a notice read past its deadline are gaps, never "none"', async () => {
    reads.hints = () => Promise.reject(new Error('hint store unreadable'))
    reads.notice = never
    const got = await readSessionContextLayers(record)
    expect(got.messages.parts).toEqual([])
    expect(got.messages.notice).toBe('unread')
    expect(got.messages.gaps).toEqual([
      { what: 'The hints its next message would carry', why: 'failed' },
      { what: 'The changed-instructions notice', why: 'timed out' },
    ])
    // Which hints wait for a message's own words is not known while the plan is not: none are named.
    expect(got.messages.conditional).toEqual([])
  }, 15_000)

  it('a due notice is a row of its own, its exact words and when it rides', async () => {
    reads.notice = () => Promise.resolve({ text: 'Walnut: your default instructions changed.', held: false })
    const got = await readSessionContextLayers(record)
    expect(got.messages.notice).toBe('due')
    expect(got.messages.parts).toEqual([expect.objectContaining({ id: 'notice', text: 'Walnut: your default instructions changed.', chars: 42 })])
    expect(got.messages.parts[0].source).toMatch(/^Due now\. It leads the next message from you, a task or a trigger/)
  })

  it('partial: a compaction part that fails is named, and the parts read still show with their own sizes', async () => {
    reads.openItems = (_sid, _now, opts) => {
      if (opts.wordsPart) return Promise.resolve({ text: opts.wordsPart === 1 ? 'Please label each tray.' : '' })
      if (opts.morePart) return opts.morePart === 2 ? Promise.reject(new Error('read failed')) : Promise.resolve({ text: opts.morePart === 1 ? 'Rule 1: ask before you dig.' : '' })
      if (!opts.part) return Promise.resolve({ text: 'Open work: water the trays.' })
      if (opts.part === 2) return Promise.reject(new Error('read failed'))
      return Promise.resolve({ text: opts.part === 1 ? 'Changed: label each tray.' : '' })
    }
    const got = await readSessionContextLayers(record)
    expect(got.compaction.parts.map((p) => p.id)).toEqual(['hook', 'more', 'words', 'instructions'])
    expect(got.compaction.gaps).toEqual([
      { what: 'Walnut\'s note after a compaction, the rest, part 2 of 4', why: 'failed' },
      { what: 'Changed default instructions, part 2 of 4', why: 'failed' },
    ])
    expect(got.compaction.parts.find((p) => p.id === 'more')!.text).toBe('Rule 1: ask before you dig.')
    const changed = got.compaction.parts.find((p) => p.id === 'instructions')!
    expect(changed.text).toBe('Changed: label each tray.')
    expect(changed.partial).toBe('part 2 of 4 failed')
  })
})
