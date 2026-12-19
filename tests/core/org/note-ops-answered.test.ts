/**
 * Every Walnut op a thread reminder's note tells a node to call is one whose permission Walnut
 * answers itself (src/providers/acp-permission-posture.ts walnutOpAnswered), and no note sends a node
 * through the generic `api` op. A call that asks the person stops the node on an approval nobody is
 * there to give: 2026-12-17 the unread-replies note named `api` POST /api/v1/org/threads-compact/run,
 * and Claude Code's auto mode refused it in one run of four, leaving the node waiting for 8 minutes.
 * A new reason of NOTE_REASONS (src/core/org/thread-recheck.ts) whose words name an op that asks
 * fails here. Invented data.
 */
import { describe, expect, it } from 'vitest'
import '../../../src/ops/index.js'
import { opNames } from '../../../src/ops/registry.js'
import { walnutOpAnswered, isWalnutOwnToolUse } from '../../../src/providers/acp-permission-posture.js'
import { walnutCoordinationAllowRules } from '../../../src/providers/claude-walnut-allow.js'
import { NOTE_REASONS, endedLine, threadRecheckMessage } from '../../../src/core/org/thread-recheck.js'
import { unseenLine } from '../../../src/core/org/thread-unseen-ask.js'

const ops = new Set(opNames())
/** The op names a note's words name (whole words only). */
const named = (words: string): string[] => [...new Set((words.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []).filter((w) => ops.has(w)))]
/** Ops a note names in a call form (mcp__walnut__<op>, walnut tools call <op>, <op> {...}): each must be a real op. */
const called = (words: string): string[] => [...words.matchAll(/mcp__walnut__([a-z0-9_]+)|walnut tools call ([a-z0-9_]+)|\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+) \{/g)].map((m) => m[1] ?? m[2] ?? m[3]!)

const sampleLine = unseenLine({ id: 'th-00000000b001', title: 'Water the beans' }, { batch: 'b', count: 3, newestAt: '2026-12-01T10:00:00.000Z', node: 'task-garden', openings: ['Sown.', 'Sprouted.', 'Flowering.'] }, '5 minutes ago')

describe('the ops a thread note names', () => {
  // A reason that goes alone has no head line: its notice is its lines (a sample ended line here).
  const endedSample = endedLine({ id: 'th-00000000b002', title: 'Net the beans', state: 'answered', messages: [] } as never, { kind: 'task', at: '2026-12-01T09:00:00.000Z', taskId: 'task-net', taskTitle: 'Net the beans', allEnded: true, tasks: 1, open: 0 }, Date.parse('2026-12-01T10:00:00.000Z'))
  it.each(Object.entries(NOTE_REASONS).map(([reason, r]) => ({ reason, words: 'alone' in r ? r.alone([endedSample]) : reason === 'unseen' ? `${r.head}\n${sampleLine}` : r.head })))('$reason: every op it names is answered by Walnut, and none is the generic api op', ({ words }) => {
    expect(words).not.toMatch(/\bapi op\b|POST \/api\//)
    for (const op of named(words)) expect(walnutOpAnswered(op), op).toBe(true)
  })

  it('the whole note Walnut sends (an unread-replies line, an overdue-free pass) names no op that asks and no op that is not real', () => {
    const note = threadRecheckMessage([], Date.parse('2026-12-01T10:05:00.000Z'), [{ thread: { id: 'th-00000000b001', title: 'Water the beans' } as never, reason: 'unseen', fact: {}, text: sampleLine } as never])
    expect(note).not.toMatch(/\bapi op\b|POST \/api\/|tools call api\b/)
    for (const op of called(note)) expect(ops.has(op), `${op} is a real op`).toBe(true)
    for (const op of named(note)) expect(walnutOpAnswered(op), op).toBe(true)
  })

  it('the unread-replies note names thread_compact, preapproved for Claude Code and answered for every engine', () => {
    expect(named(`${NOTE_REASONS.unseen.head}\n${sampleLine}`)).toContain('thread_compact')
    expect(walnutCoordinationAllowRules()).toContain('mcp__walnut__thread_compact')
    expect(isWalnutOwnToolUse('mcp__walnut__thread_compact', { thread: 'th-00000000b001', keep: 'apart' })).toBe(true)
    expect(walnutOpAnswered('api')).toBe(false)
  })
})
