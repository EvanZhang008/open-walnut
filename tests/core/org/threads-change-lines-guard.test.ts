/**
 * Every kind of `org-threads:changed` says whether it may move where a chat's thread lines point
 * (src/lib/threads-change.ts LINE_KINDS: the page asks the wide read) or not (LINE_KEEPING_KINDS,
 * with why). The kinds are read from the event's type (event-types.ts OrgThreadsChangedEvent): a new
 * kind fails here until it is listed in one of the two (2026-12-10: a merge moved the lines of earlier
 * replies, and only the current turn's reply followed it until a reload).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { quotedStrings } from '../../helpers/source-literals'
import { LINE_KEEPING_KINDS, LINE_KINDS, movesLines, THREADS_MARKED } from '../../../src/lib/threads-change.js'

const ROOT = path.resolve(__dirname, '../../..')

/** The kinds of the event, from its type. */
const KINDS = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/event-types.ts'), 'utf8')
  const body = src.slice(src.indexOf('export interface OrgThreadsChangedEvent'))
  return quotedStrings(/\bkind:\s*([^;]+);/.exec(body)![1]!).sort()
})()

describe('the kinds of org-threads:changed and the thread lines', () => {
  it('each kind of the event is listed once: one that moves lines, or one that keeps them, with why', () => {
    expect(KINDS.length).toBeGreaterThan(5)
    const moving = Object.keys(LINE_KINDS)
    const keeping = Object.keys(LINE_KEEPING_KINDS)
    expect(moving.filter((k) => keeping.includes(k)), 'a kind listed both ways').toEqual([])
    expect([...moving, ...keeping].sort(), 'a new kind of org-threads:changed: say in src/lib/threads-change.ts whether it moves lines').toEqual(KINDS)
    for (const [k, why] of Object.entries(LINE_KEEPING_KINDS)) expect(why.length, k).toBeGreaterThan(20)
  })

  it('a merge, a move, a split and a sweep always ask the wide read; a close or a reopen of a named thread does', () => {
    const none = () => false
    for (const kind of ['merged', 'moved', 'split', 'swept']) expect(movesLines({ kind, threadId: 'th-0a1b2c3d4e5f' }, none), kind).toBe(true)
    // `updated` (a close, a reopen): only a thread a held line names, or a write of several.
    expect(movesLines({ kind: 'updated', threadId: 'th-0a1b2c3d4e5f' }, none)).toBe(false)
    expect(movesLines({ kind: 'updated', threadId: 'th-0a1b2c3d4e5f' }, (id) => id === 'th-0a1b2c3d4e5f')).toBe(true)
    expect(movesLines({ kind: 'updated' }, none)).toBe(true)
    // The narrow kinds, a mark-only write among them.
    for (const kind of [THREADS_MARKED, 'answered', 'opened', 'cards-read', 'below']) expect(movesLines({ kind, threadId: 'th-0a1b2c3d4e5f' }, () => true), kind).toBe(false)
    expect(movesLines(null, () => true)).toBe(false)
  })
})
