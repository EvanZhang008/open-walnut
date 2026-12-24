/**
 * Whether a fork's source holds anything older than the fork (fork-prefix.ts sourceHoldsEarlier):
 * read from the heads of the sources' transcripts when the join left out all it inherited.
 * 2026-12-24: a fork made before its source's first compaction holds the conversation from its
 * first message, and once its source was too long for one read the chat said that its earlier
 * messages were in the original session. There were none.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Head = { messages: Array<{ msgId: string; timestamp?: string }>; fileSize: number }
const records = vi.hoisted(() => new Map<string, Record<string, unknown>>())
/** `session@host` (`here` for none) -> its head; null cannot be read, an error is a read that fails. */
const heads = vi.hoisted(() => new Map<string, unknown>())
const asked = vi.hoisted(() => [] as string[])

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-history.js', () => ({
  readSessionHistoryRange: async (sid: string, cwd: string | undefined, host: string | undefined, start: number, end: number) => {
    asked.push(`${sid}@${host ?? 'here'} ${cwd} ${start}-${end}`)
    const head = heads.get(`${sid}@${host ?? 'here'}`) ?? null
    if (head instanceof Error) throw head
    return head as Head | null
  },
}))

import { SOURCE_HEAD_BYTES, sourceHoldsEarlier } from '../../../src/core/sessions/fork-prefix.js'

const at = (minute: number) => Date.UTC(2026, 11, 1, 9, minute)
const rows = (...minutes: number[]): Head => ({ messages: minutes.map((m) => ({ msgId: `m${m}`, timestamp: new Date(at(m)).toISOString() })), fileSize: 1 })
let made = 0
/** A fork of `parent` nobody asked about before: what is known of a fork is remembered. */
const forkOf = (parent: string, o: Record<string, unknown> = {}) => {
  const id = `fork-${++made}`
  return { id, record: { claudeSessionId: id, forkedFromSessionId: parent, cwd: '/w/fork', ...o } as never }
}
const holds = (f: ReturnType<typeof forkOf>, began: number | undefined) => sourceHoldsEarlier(f.record, f.id, began)

beforeEach(() => {
  records.clear(); heads.clear(); asked.length = 0
  records.set('src', { claudeSessionId: 'src', cwd: '/w/src' })
})

describe('whether a source holds a part older than the fork', () => {
  it('no, when the source begins with the fork\'s first row: the fork is the whole conversation', async () => {
    heads.set('src@here', rows(10, 11, 40))
    expect(await holds(forkOf('src'), at(10))).toBe(false)
    expect(asked).toEqual([`src@here /w/src 0-${SOURCE_HEAD_BYTES}`])
  })

  it('yes, when the source has rows older than it: the fork copied from a compaction on', async () => {
    heads.set('src@here', rows(1, 2, 3))
    expect(await holds(forkOf('src'), at(10))).toBe(true)
  })

  it('a source that is a fork itself is judged by its copy, not by the newer line it queued above it', async () => {
    heads.set('src@here', rows(50, 1, 2))
    expect(await holds(forkOf('src'), at(10))).toBe(true)
    heads.set('src@here', rows(50, 10, 11))
    expect(await holds(forkOf('src'), at(10))).toBe(false)
  })

  it('every source above it is asked: one that holds an older part is enough', async () => {
    records.set('mid', { claudeSessionId: 'mid', forkedFromSessionId: 'src', cwd: '/w/mid' })
    heads.set('mid@here', rows(10)); heads.set('src@here', rows(1, 10))
    expect(await holds(forkOf('mid'), at(10))).toBe(true)
    heads.set('src@here', rows(10))
    expect(await holds(forkOf('mid'), at(10))).toBe(false)
  })

  it('not known counts as yes, and is asked again', async () => {
    const f = forkOf('src')
    for (const head of [null, new Error('the host is away'), rows(), { messages: [{ msgId: 'x' }], fileSize: 1 }]) {
      heads.set('src@here', head)
      expect(await holds(f, at(10))).toBe(true)
    }
    heads.set('src@here', rows(10))
    expect(await holds(f, at(10)), 'once it can be read').toBe(false)
    expect(await holds(forkOf('gone'), at(10)), 'a source with no record').toBe(true)
    // One source not known, another that answers: its yes is an answer, its no is not the whole one.
    records.set('mid', { claudeSessionId: 'mid', forkedFromSessionId: 'src', cwd: '/w/mid' })
    heads.set('mid@here', null)
    expect(await holds(forkOf('mid'), at(10))).toBe(true)
    heads.set('src@here', rows(1))
    expect(await holds(forkOf('mid'), at(10))).toBe(true)
  })

  it('a chain not walked to its end: none older is not known, so yes, and it is asked again', async () => {
    // Six sources. The nearest five were forked before any was compacted, so each begins with the
    // fork's first row; the walk stops at five, and the older part is in the sixth.
    for (let k = 1; k <= 5; k++) {
      records.set(`s${k}`, { claudeSessionId: `s${k}`, forkedFromSessionId: `s${k + 1}`, cwd: `/w/s${k}` })
      heads.set(`s${k}@here`, rows(10))
    }
    records.set('s6', { claudeSessionId: 's6', cwd: '/w/s6' }); heads.set('s6@here', rows(1))
    const deep = forkOf('s1')
    expect(await holds(deep, at(10))).toBe(true)
    expect(asked.filter((a) => a.startsWith('s6@'))).toEqual([])
    // The same chain ending within the walk is answered, and the yes above was not remembered.
    records.set('s5', { claudeSessionId: 's5', cwd: '/w/s5' })
    expect(await holds(deep, at(10))).toBe(false)
    // A source that names one whose record is gone: that one was not asked either.
    records.set('lone', { claudeSessionId: 'lone', forkedFromSessionId: 'deleted', cwd: '/w/lone' }); heads.set('lone@here', rows(10))
    expect(await holds(forkOf('lone'), at(10))).toBe(true)
    // An older part found within the walk is an answer all the same.
    heads.set('lone@here', rows(1))
    expect(await holds(forkOf('lone'), at(10))).toBe(true)
  })

  it('a fork whose own beginning is not known: yes, and nothing is read', async () => {
    heads.set('src@here', rows(10))
    expect(await holds(forkOf('src'), undefined)).toBe(true)
    expect(asked).toEqual([])
  })

  it('an answer is remembered, each for the row it was asked about', async () => {
    heads.set('src@here', rows(10, 11))
    const f = forkOf('src')
    expect(await holds(f, at(10))).toBe(false)
    expect(await holds(f, at(20))).toBe(true)
    asked.length = 0
    expect(await holds(f, at(10))).toBe(false)
    expect(await holds(f, at(20))).toBe(true)
    expect(asked).toEqual([])
  })

  it('a source that a move replaced is read where the fork was made, and on its own host when nothing is there', async () => {
    const moved = () => {
      const f = forkOf('old', { host: 'newbox', cwd: '/new' })
      records.set('old', { claudeSessionId: 'old', host: 'oldbox', cwd: '/old', supersededBy: f.id })
      return f
    }
    heads.set('old@newbox', rows(10)); heads.set('old@oldbox', rows(1))
    expect(await holds(moved(), at(10))).toBe(false)
    expect(asked).toEqual([`old@newbox /new 0-${SOURCE_HEAD_BYTES}`])
    heads.delete('old@newbox'); asked.length = 0
    expect(await holds(moved(), at(10))).toBe(true)
    expect(asked).toEqual([`old@newbox /new 0-${SOURCE_HEAD_BYTES}`, `old@oldbox /old 0-${SOURCE_HEAD_BYTES}`])
  })
})
