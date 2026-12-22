/**
 * threads_explicit_open: every thread's label is whole, a description of what he asked and why and a
 * TL;DR that fits his card (src/core/org/thread-label-check.ts). Nothing is refused for it (the user,
 * 2026-12-21): a write that leaves a gap is written and its answer says what to fix; the open-thread list
 * marks at most LABEL_MARKS_MAX rows with one mark and asks for each in one line, within
 * LABEL_ASK_MAX_BYTES whatever the count, and says nothing once each is whole; a card line on a thread
 * with no description is written and told so once. Made-up garden data; CJK only as escapes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { describeCall, descriptionMiss, labelGaps, labelMark, labelNote, shortTldrCall, tldrCut, undescribedOf } from '../../../src/core/org/thread-label-check.js'
import { LABEL_ASK_MAX_BYTES, LABEL_MARKS_MAX, NO_DESCRIPTION, heldStateOf, labelAsk, threadsHeldText, type HeldRow } from '../../../src/core/org/threads-held.js'
import { chatOpenRefusal, openForChat } from '../../../src/core/org/thread-explicit-open.js'
import { applyLatest } from '../../../src/core/org/thread-latest-write.js'
import { NOTHING_NEXT, withOutcome } from '../../../src/ops/outcome.js'
import { refusal } from '../../../src/core/org/reply-card-told.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { cutToWidth } from '../../../src/lib/thread-latest.js'

const NODE = 'node-garden'
const NOW = Date.parse('2026-12-21T12:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const hex = (n: number) => n.toString(16).padStart(12, '0')
const WHY = 'He asked which beans to stake first before the rain.'
const CUT = cutToWidth('Bean row staked with hazel poles from the hedge, twine at every joint, waits on rain')
const thread = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-${hex(n)}`, title: `Bean row ${n}`, state: 'working', messages: [], createdAt: ago(9e6), updatedAt: ago(60_000 + n), latest: `Bean row ${n}: staked, waits on rain`, ...over,
}) as OrgThread
const bytes = (s: string | null) => Buffer.byteLength(s ?? '', 'utf8')
function on(x: boolean) { setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('a label\'s gaps: no description, one that only repeats, a TL;DR that was cut', () => {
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

  it('a TL;DR cut at write is a gap; one that fits is not', () => {
    expect(CUT.endsWith('\u2026')).toBe(true)
    expect(tldrCut(CUT)).toBe(true)
    expect(tldrCut('Bean row 1: staked, waits on rain')).toBe(false)
    expect(tldrCut(undefined)).toBe(false)
    expect(labelGaps({ latest: CUT })).toEqual(['description', 'tldr'])
    expect(labelGaps({ description: WHY, latest: CUT })).toEqual(['tldr'])
    expect(labelGaps({ description: WHY, latest: 'Staked.' })).toEqual([])
    expect(labelMark(['description', 'tldr'])).toBe('[fix: description, tldr]')
    expect(NO_DESCRIPTION).toBe('[fix: description]')
  })

  it('the note names the thread and the call for each gap; a whole label has none', () => {
    const id = 'th-0a1d00000001'
    expect(labelNote(id, { title: 'Slug fence' })).toBe(`${id}: no description yet: ${describeCall(id)}.`)
    expect(labelNote(id, { title: 'Slug fence', description: 'Slug fence' })).toContain('its description only repeats its title or tldr')
    expect(labelNote(id, { title: 'Slug fence', description: WHY, latest: CUT })).toBe(`${id}: its tldr was cut to fit his card: ${shortTldrCall(id)}.`)
    // A thread_update's note reads only its TL;DR.
    expect(labelNote(id, { latest: CUT }, false)).toBe(`${id}: its tldr was cut to fit his card: ${shortTldrCall(id)}.`)
    expect(labelNote(id, { latest: 'Staked.' }, false)).toBeNull()
    expect(labelNote(id, { title: 'Slug fence', description: WHY })).toBeNull()
    // The receipt keeps a note key whole, and the longest note stays a short one anyway.
    expect(labelNote(`th-${'f'.repeat(32)}`, { title: 'Slug fence', description: 'Slug fence', latest: CUT })!.length).toBeLessThanOrEqual(400)
  })

  it('a chat open is never refused for its description, only for its title or tldr', () => {
    expect(chatOpenRefusal({ title: 'Compost', tldr: 'Turn it weekly.' })).toBeNull()
    expect(chatOpenRefusal({ title: 'Compost', tldr: 'Turn it weekly.', description: 'Compost' })).toBeNull()
    expect(chatOpenRefusal({ title: 'Compost', tldr: ' ' })).toContain('needs tldr:')
  })

  it('of the threads a turn wrote, only the own open ones with no description are named', () => {
    const rows = [thread(1), thread(2, { description: WHY }), thread(3, { closed: { at: ago(1), by: 'human', how: 'done' } } as Partial<OrgThread>), thread(4, { movedTo: { task: 'x', at: ago(1) } } as Partial<OrgThread>)]
    expect(undescribedOf(rows, rows.map((t) => t.id).concat(['th-ffffffffffff', rows[0]!.id]))).toEqual([rows[0]!.id])
  })

  it('a card line\'s receipt: written, no description yet, told once while it has none', () => {
    const r = refusal.described('th-0a1d00000001')
    expect(r).toMatchObject({ kind: 'described', thread: 'th-0a1d00000001', key: 'described:th-0a1d00000001', standing: true })
    expect(r.reason).toBe(`th-0a1d00000001: your line was written; the thread has no description yet: ${describeCall('th-0a1d00000001')}.`)
  })
})

describe('review r1 of 12-21: what Walnut did decides, never a guess from the words', () => {
  it('a TL;DR is cut when Walnut cut it at write; one a writer ended with three dots is no cut', () => {
    on(true)
    const cur = thread(1)
    const cutNow = { ...cur }
    applyLatest(cutNow, cur, 'Bean row staked with hazel poles from the hedge, twine at every joint, waits on rain', ago(1))
    expect(cutNow.latestCut).toBe(true)
    expect(labelGaps({ ...cutNow, description: WHY })).toEqual(['tldr'])
    const typed = { ...cur }
    applyLatest(typed, cur, 'Waiting on his review...', ago(1))
    expect(typed.latestCut).toBe(false)
    expect(labelGaps({ ...typed, description: WHY })).toEqual([])
    // A line written before the record: only the ellipsis Walnut's cut adds counts.
    expect(tldrCut('Waiting on his review...')).toBe(false)
    expect(tldrCut(CUT)).toBe(true)
    on(false)
    const off = { ...cur }
    applyLatest(off, cur, 'Waiting on his review...', ago(1))
    expect(off.latestCut).toBeUndefined()
  })

  it('a result with to_fix is never told nothing is needed: its next names the call (one place: withOutcome)', () => {
    expect(withOutcome({ to_fix: 'th-1: no description yet: thread_update {...}.' }, 'Opened.', NOTHING_NEXT).next).toBe('th-1: no description yet: thread_update {...}.')
    expect(withOutcome({ to_fix: 'th-1: fix.' }, 'Opened.', 'Keep it current.').next).toBe('th-1: fix. Keep it current.')
    expect(withOutcome({}, 'Opened.', NOTHING_NEXT).next).toBe(NOTHING_NEXT)
  })

  it('a chat open with no description keeps the one the thread it takes already has', () => {
    on(true)
    const held = thread(7, { description: WHY, messages: [{ id: 'tm-000001', text: 'which beans first?', at: ago(5) }] } as Partial<OrgThread>)
    const out = openForChat({ taskId: NODE, threads: [held] } as never, { title: 'Bean order', tldr: 'Runners first, then the dwarf ones.' }, held.id, 'task:node-garden', ago(1), () => thread(8))
    expect(out.out.thread.description).toBe(WHY)
  })

  it('a description of only short common words is none, in the note and the list alike', () => {
    expect(descriptionMiss({ title: 'Slug fence', description: 'This is for you' })).toBe('missing')
    expect(labelGaps({ title: 'Slug fence', description: 'This is for you', latest: 'Copper tape bought' })).toEqual(['description'])
    expect(labelNote('th-0a1d00000001', { title: 'Slug fence', description: 'This is for you' })).toContain('no description yet')
  })
})

describe('the open-thread list asks for each gap, with one mark, within a cap', () => {
  const many = (n: number, over: Partial<OrgThread> = {}) => Array.from({ length: n }, (_, i) => thread(i + 1, over))
  const marks = (text: string) => text.split('\n').filter((l) => l.startsWith('- ') && l.includes('[fix: '))

  it(`marks at most ${LABEL_MARKS_MAX} rows, one mark each, and counts each gap on the ask's own line`, () => {
    on(true)
    const rows = [...many(20), thread(21, { description: WHY, latest: CUT, updatedAt: ago(2) }), thread(22, { latest: CUT, updatedAt: ago(1) })]
    const text = threadsHeldText(heldStateOf(NODE, rows, [], NOW))!
    expect(marks(text)).toHaveLength(LABEL_MARKS_MAX)
    expect(text).toContain(`- th-${hex(22)} "Bean row 22": ${CUT} [fix: description, tldr]`)
    expect(text).toContain(`- th-${hex(21)} "Bean row 21": ${CUT} [fix: tldr]`)
    expect(text).toContain(`22 of yours to fix now (${LABEL_MARKS_MAX} marked [fix: ...], ${22 - LABEL_MARKS_MAX} more after them): 21 with no description: ${describeCall()}; 2 with a tldr cut to fit his card: ${shortTldrCall()}.`)
  })

  it('what the marks and the ask add to a list stays within the cap, for 1, 22 or 300 threads', () => {
    on(true)
    for (const n of [1, 22, 300]) {
      const st = heldStateOf(NODE, many(n, { latest: CUT }), [], NOW)
      // The same rows with the gaps taken off: only the marks and the ask differ.
      const bare = { ...st, own: st.own.map(({ gaps: _g, ...r }) => r) }
      const added = bytes(threadsHeldText(st)) - bytes(threadsHeldText(bare))
      expect(added, `${n} threads`).toBeGreaterThan(0)
      expect(added, `${n} threads`).toBeLessThanOrEqual(LABEL_ASK_MAX_BYTES)
    }
    // The worst the marks and the ask can add: every row with both gaps, counts of four digits.
    const worst: HeldRow[] = Array.from({ length: 9_999 }, (_, i) => ({ id: `th-${hex(i)}`, title: 't', state: 'working', updatedAt: ago(i), gaps: ['description', 'tldr'] }))
    expect(bytes(labelAsk(worst, LABEL_MARKS_MAX)) + 1 + LABEL_MARKS_MAX * bytes(` ${labelMark(['description', 'tldr'])}`)).toBeLessThanOrEqual(LABEL_ASK_MAX_BYTES)
  })

  it('stops once each label is whole, and says nothing with the switch off', () => {
    on(true)
    const rows = many(3, { latest: CUT })
    expect(threadsHeldText(heldStateOf(NODE, rows, [], NOW))).toContain('3 of yours to fix now')
    const written = rows.map((t) => ({ ...t, description: `Which beans of ${t.title} to stake first.`, latest: 'Staked, waits on rain' }))
    const after = threadsHeldText(heldStateOf(NODE, written, [], NOW))!
    expect(after).not.toContain('[fix: ')
    expect(after).not.toContain('to fix now')
    on(false)
    const off = threadsHeldText(heldStateOf(NODE, rows, [], NOW))!
    expect(off).not.toContain('[fix: ')
    expect(off).not.toContain('to fix now')
  })
})
