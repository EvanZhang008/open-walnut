/**
 * threads_explicit_open: every thread says what he asked and why (src/core/org/thread-description-check.ts).
 * Nothing is refused for it (the user, 2026-12-21): a new thread with none, or one that only repeats its
 * title or TL;DR, is opened and its answer says so; the open-thread list marks at most
 * DESCRIPTION_MARKS_MAX rows and asks for each in one line, within DESCRIPTION_ASK_MAX_BYTES whatever the
 * count, and says nothing once each has one; a card line on such a thread is written and told so once.
 * Made-up garden data; CJK only as escapes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { descriptionMiss, descriptionNote, describeCall, undescribedOf } from '../../../src/core/org/thread-description-check.js'
import { DESCRIPTION_ASK_MAX_BYTES, DESCRIPTION_MARKS_MAX, NO_DESCRIPTION, describeAsk, heldStateOf, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { chatOpenRefusal } from '../../../src/core/org/thread-explicit-open.js'
import { refusal } from '../../../src/core/org/reply-card-told.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'

const NODE = 'node-garden'
const NOW = Date.parse('2026-12-21T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const hex = (n: number) => n.toString(16).padStart(12, '0')
const thread = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-${hex(n)}`, title: `Bean row ${n}`, state: 'working', messages: [], createdAt: ago(9e6), updatedAt: ago(60_000 + n), latest: `Bean row ${n}: staked, waits on rain`, ...over,
}) as OrgThread
const bytes = (s: string | null) => Buffer.byteLength(s ?? '', 'utf8')
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('a description is one, missing, or only the title and TL;DR again', () => {
  it('reads words: none or no word is missing, only title and tldr words repeats, a new word is one', () => {
    expect(descriptionMiss({ title: 'Slug fence' })).toBe('missing')
    expect(descriptionMiss({ title: 'Slug fence', description: '  ' })).toBe('missing')
    expect(descriptionMiss({ title: 'Slug fence', description: 'ok' })).toBe('missing')
    expect(descriptionMiss({ title: 'Slug fence', description: 'Slug fence.' })).toBe('repeats')
    expect(descriptionMiss({ title: 'Slug fence', tldr: 'Copper tape bought', description: 'The slug fence: copper tape bought.' })).toBe('repeats')
    expect(descriptionMiss({ title: 'Slug fence', tldr: 'Copper tape bought', description: 'He asked how to keep slugs off the lettuce bed without pellets.' })).toBeNull()
    // CJK: a pair counts as new only when one of its characters is in neither the title nor the tldr.
    const title = '\u83dc\u56ed\u56f4\u680f'
    expect(descriptionMiss({ title, description: title })).toBe('repeats')
    expect(descriptionMiss({ title, description: '\u4ed6\u95ee\u83dc\u56ed\u56f4\u680f\u600e\u4e48\u505a' })).toBeNull()
  })

  it('the note names the thread and the call that writes one; a good description has none', () => {
    const id = 'th-0a1d00000001'
    expect(descriptionNote(id, { title: 'Slug fence' })).toBe(`${id} has no description yet: ${describeCall(id)}.`)
    expect(descriptionNote(id, { title: 'Slug fence', description: 'Slug fence' })).toContain('only repeats its title or tldr')
    expect(descriptionNote(id, { title: 'Slug fence', description: 'He asked how to keep slugs off the lettuce.' })).toBeNull()
    expect(describeCall(id)).toContain(`thread_update {"id":"${id}","description":"<`)
  })

  it('a chat open is never refused for its description, only for its title or tldr', () => {
    expect(chatOpenRefusal({ title: 'Compost', tldr: 'Turn it weekly.' })).toBeNull()
    expect(chatOpenRefusal({ title: 'Compost', tldr: 'Turn it weekly.', description: 'Compost' })).toBeNull()
    expect(chatOpenRefusal({ title: 'Compost', tldr: ' ' })).toContain('needs tldr:')
  })

  it('of the threads a turn wrote, only the own open ones with none are named', () => {
    const rows = [thread(1), thread(2, { description: 'Which beans to stake first.' }), thread(3, { closed: { at: ago(1), by: 'human', how: 'done' } } as Partial<OrgThread>), thread(4, { movedTo: { task: 'x', at: ago(1) } } as Partial<OrgThread>)]
    expect(undescribedOf(rows, rows.map((t) => t.id).concat(['th-ffffffffffff', rows[0]!.id]))).toEqual([rows[0]!.id])
  })

  it('a card line\'s receipt: written, no description yet, told once while it has none', () => {
    const r = refusal.described('th-0a1d00000001')
    expect(r).toMatchObject({ kind: 'described', thread: 'th-0a1d00000001', key: 'described:th-0a1d00000001', standing: true })
    expect(r.reason).toBe(`th-0a1d00000001: your line was written; the thread has no description yet: ${describeCall('th-0a1d00000001')}.`)
  })
})

describe('the open-thread list asks for the missing descriptions, within a cap', () => {
  const many = (n: number, over: Partial<OrgThread> = {}) => Array.from({ length: n }, (_, i) => thread(i + 1, over))

  it(`marks at most ${DESCRIPTION_MARKS_MAX} rows and counts the rest on the ask's own line`, () => {
    on(true)
    const text = threadsHeldText(heldStateOf(NODE, many(22), [], NOW))!
    const marked = text.split('\n').filter((l) => l.startsWith('- ') && l.includes(NO_DESCRIPTION))
    expect(marked).toHaveLength(DESCRIPTION_MARKS_MAX)
    expect(text).toContain(`22 of yours have no description (${DESCRIPTION_MARKS_MAX} marked ${NO_DESCRIPTION}, ${22 - DESCRIPTION_MARKS_MAX} more after them): write each now, ${describeCall()}.`)
  })

  it('what the marks and the ask add to a list stays within the cap, for 1, 22 or 300 threads', () => {
    on(true)
    for (const n of [1, 22, 300]) {
      const bare = threadsHeldText(heldStateOf(NODE, many(n, { description: 'Which beans to stake first.' }), [], NOW))
      const asked = threadsHeldText(heldStateOf(NODE, many(n), [], NOW))
      expect(bytes(asked) - bytes(bare), `${n} threads`).toBeLessThanOrEqual(DESCRIPTION_ASK_MAX_BYTES)
      expect(bytes(asked) - bytes(bare), `${n} threads`).toBeGreaterThan(0)
    }
    // The worst ask line itself, with the most marks.
    expect(bytes(describeAsk(1_000, DESCRIPTION_MARKS_MAX)) + 1 + DESCRIPTION_MARKS_MAX * bytes(` ${NO_DESCRIPTION}`)).toBeLessThanOrEqual(DESCRIPTION_ASK_MAX_BYTES)
  })

  it('stops once each is written, and says nothing with the switch off', () => {
    on(true)
    const rows = many(3)
    expect(threadsHeldText(heldStateOf(NODE, rows, [], NOW))).toContain('3 of yours have no description')
    const written = rows.map((t) => ({ ...t, description: `Which beans of ${t.title} to stake first.` }))
    const after = threadsHeldText(heldStateOf(NODE, written, [], NOW))!
    expect(after).not.toContain(NO_DESCRIPTION)
    expect(after).not.toContain('have no description')
    on(false)
    const off = threadsHeldText(heldStateOf(NODE, rows, [], NOW))!
    expect(off).not.toContain(NO_DESCRIPTION)
    expect(off).not.toContain('have no description')
  })
})
