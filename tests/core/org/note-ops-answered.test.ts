/**
 * Every Walnut op a thread reminder's note tells a node to call is one whose permission Walnut
 * answers itself (src/providers/acp-permission-posture.ts walnutOpAnswered), and no note sends a node
 * through the generic `api` op. A call that asks the person stops the node on an approval nobody is
 * there to give: 2026-12-17 a note (gone since 2026-12-26) named `api` POST /api/v1/org/threads-compact/run,
 * and Claude Code's auto mode refused it in one run of four, leaving the node waiting for 8 minutes.
 * Invented data.
 */
import { describe, expect, it } from 'vitest'
import '../../../src/ops/index.js'
import { opNames } from '../../../src/ops/registry.js'
import { walnutOpAnswered, isWalnutOwnToolUse } from '../../../src/providers/acp-permission-posture.js'
import { walnutCoordinationAllowRules } from '../../../src/providers/claude-walnut-allow.js'
import { threadRecheckMessage } from '../../../src/core/org/thread-recheck.js'

const ops = new Set(opNames())
/** The op names a note's words name (whole words only). */
const named = (words: string): string[] => [...new Set((words.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []).filter((w) => ops.has(w)))]
/** Ops a note names in a call form (mcp__walnut__<op>, walnut tools call <op>, <op> {...}): each must be a real op. */
const called = (words: string): string[] => [...words.matchAll(/mcp__walnut__([a-z0-9_]+)|walnut tools call ([a-z0-9_]+)|\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+) \{/g)].map((m) => m[1] ?? m[2] ?? m[3]!)

const thread = { id: 'th-00000000b001', title: 'Water the beans', state: 'working', messages: [{ id: 'tm-00000000b001', at: '2026-12-01T09:00:00.000Z', text: 'Water the beans', via: 'chat' }] } as never
const at = '2026-12-01T09:00:00.000Z'

describe('the ops a thread note names', () => {
  it('the whole note Walnut sends names no op that asks and no op that is not real', () => {
    const note = threadRecheckMessage([{ thread, overdue: { why: 'reply', since: at, dueAt: at, showAt: at, unanswered: true, hisAt: at } }] as never, Date.parse('2026-12-01T10:05:00.000Z'))
    expect(note).toContain('thread_update')
    expect(note).not.toMatch(/\bapi op\b|POST \/api\/|tools call api\b/)
    for (const op of called(note)) expect(ops.has(op), `${op} is a real op`).toBe(true)
    for (const op of named(note)) expect(walnutOpAnswered(op), op).toBe(true)
  })

  it('thread_compact, the node\'s own choice of how its unread replies show, is preapproved for Claude Code and answered for every engine', () => {
    expect(walnutCoordinationAllowRules()).toContain('mcp__walnut__thread_compact')
    expect(isWalnutOwnToolUse('mcp__walnut__thread_compact', { thread: 'th-00000000b001', keep: 'apart' })).toBe(true)
    expect(walnutOpAnswered('api')).toBe(false)
  })
})
