/**
 * Every kind of `org-threads:changed` says whether it moves where a chat's thread lines point
 * (src/lib/threads-change.ts LINE_KINDS: the page asks the wide read) or not (LINE_KEEPING_KINDS),
 * each with why. The kinds are read from the event's type (event-types.ts OrgThreadsChangedEvent): a
 * new kind fails here until it is listed in one of the two (2026-12-10: a merge moved the lines of
 * earlier replies, and only the current turn's reply followed it until a reload). Only a change of
 * identity asks (a merge, a move, a split): `updated`, `filed` and `swept` ride ordinary writes, and a
 * wide read on each cost every open column of the node (review 2026-12-11).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { quotedStrings } from '../../helpers/source-literals'
import { LINE_KEEPING_KINDS, LINE_KINDS, movesLines, turnWroteAsk, type LinedRow } from '../../../src/lib/threads-change.js'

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
    for (const [k, why] of Object.entries({ ...LINE_KINDS, ...LINE_KEEPING_KINDS })) expect(why.length, k).toBeGreaterThan(20)
    expect(moving.sort(), 'only a change of identity asks the wide read').toEqual(['merged', 'moved', 'split'])
  })

  const ID = 'th-0a1b2c3d4e5f'
  const SID = '11111111-2222-4333-8444-555555555555'
  const CHAT = 'task-garden'
  const BELOW = 'task-shed'
  /** Rows a chat holds: one whose line names ID on its own node, one naming a thread on the task below. */
  const HELD: LinedRow[] = [{ thread: { id: ID } }, { wrote: [{ id: 'th-9f8e7d6c5b4a', node: BELOW }] }]

  it('each kind answers by its kind alone: a held line naming the thread changes nothing', () => {
    for (const kind of KINDS) {
      const asks = kind in LINE_KINDS
      expect(movesLines({ kind, threadId: ID }), kind).toBe(asks)
      expect(movesLines({ kind }), `${kind}, no thread named`).toBe(asks)
      // The page's rule on the chat's own node, with and without a held line naming the thread.
      for (const rows of [HELD, []]) {
        expect(turnWroteAsk({ kind, taskId: CHAT, threadId: ID }, SID, CHAT, rows), `${kind}, ${rows.length} held`).toBe(asks ? 'wide' : 'none')
        expect(turnWroteAsk({ kind, taskId: CHAT }, SID, CHAT, rows), `${kind}, no thread, ${rows.length} held`).toBe(asks ? 'wide' : 'none')
        // A turn of this session: the narrow read for every other kind.
        expect(turnWroteAsk({ kind, taskId: CHAT, threadId: ID, wroteBy: SID }, SID, CHAT, rows), `${kind}, ours`).toBe(asks ? 'wide' : 'narrow')
      }
    }
    expect(movesLines(null)).toBe(false)
    expect(turnWroteAsk(null, SID, CHAT, HELD)).toBe('none')
  })

  it('a change on a node a held line points at counts as the chat\'s own: only a merge, a move or a split asks', () => {
    for (const kind of KINDS) {
      expect(turnWroteAsk({ kind, taskId: BELOW, threadId: 'th-9f8e7d6c5b4a' }, SID, CHAT, HELD), kind).toBe(kind in LINE_KINDS ? 'wide' : 'none')
      // No held line points there: not heard.
      expect(turnWroteAsk({ kind, taskId: BELOW, threadId: 'th-9f8e7d6c5b4a' }, SID, CHAT, [{ thread: { id: ID } }]), `${kind}, not held`).toBe('none')
    }
    // A merge on a node no line points at, and none of the chat's: not heard.
    expect(turnWroteAsk({ kind: 'merged', taskId: 'task-orchard' }, SID, CHAT, HELD)).toBe('none')
  })
})
