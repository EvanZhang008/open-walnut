/**
 * What needs him is ONE group on screen, Needs you (src/core/org/thread-groups.ts headOf; 2026-12-23,
 * the user: no second group for what he only has to read, and a card must not jump between two).
 *
 * Fails when:
 *  - a text a person or an agent reads (a string, a template or JSX text, comments aside; the
 *    experiment registry too) spells a word the group of results had of its own: "For your
 *    information", or "To review" before it;
 *  - the group of results reads another word than Needs you, or draws a list of its own;
 *  - the wire changes with the look: the group's id stays `read`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../../helpers/source-literals'
import { loadSources } from '../../helpers/source-files'
import { THREAD_GROUPS, drawnGroups, groupLabel, headOf, threadGroupOf, type GroupedThread } from '../../../src/core/org/thread-groups.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
/** Lowercase "to review" is the verb (a code review, "something to review"); only the capital spelled the group. */
const spelled = (code: string): boolean => /\bFor your information\b/i.test(code) || /\bTo review\b/.test(code)

type Row = GroupedThread & { id: string; updatedAt: string }
const at = (min: number) => `2026-12-01T10:${String(min).padStart(2, '0')}:00.000Z`
const row = (id: string, state: string, min: number): Row => ({ id, state, createdAt: '2026-12-01T08:00:00.000Z', updatedAt: at(min), reply: 'The net is up.', replyAt: at(min), messages: [] }) as unknown as Row

describe('what needs him is one group', () => {
  it('no text in src/ or web/src/ spells the old words of the results group', async () => {
    const set = await loadSources(ROOT, ['src', 'web/src'])
    const hits: string[] = []
    for (const f of set.filesWith(/For your information|To review/i)) {
      blankComments(readFileSync(path.join(ROOT, f), 'utf8')).split('\n').forEach((line, i) => { if (spelled(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`) })
    }
    expect(hits, 'a group reads its word from groupLabel (thread-groups.ts), a card from STATUS5_WORDS (thread-status5.ts)').toEqual([])
  })

  it('the scan sees a spelled word in a string, a template and JSX text, and none in a comment', () => {
    const body = (s: string) => spelled(blankComments(s))
    expect(body("const a = 'To review'")).toBe(true)
    expect(body('const a = `reads For your information`')).toBe(true)
    expect(body('const a = <span>For your information</span>')).toBe(true)
    expect(body("// Done reads To review\nconst a = 1")).toBe(false)
    expect(body("/** For your information */ const a = 'to review the diff'")).toBe(false)
  })

  it('a result is drawn under Needs you, by its word and its head; every other group under its own; the id stays', () => {
    expect(THREAD_GROUPS).toContain('read')
    expect(threadGroupOf(row('th-1', 'answered', 1), true, Date.parse('2026-12-01T11:00:00.000Z'))).toBe('read')
    expect(groupLabel('read')).toBe('Needs you')
    for (const g of THREAD_GROUPS) expect(headOf(g), g).toBe(g === 'read' ? 'needs' : g)
  })

  it('decisions and results in one list, newest change first, whichever each is; the others untouched', () => {
    const empty = Object.fromEntries(THREAD_GROUPS.map((g) => [g, [] as Row[]])) as Record<(typeof THREAD_GROUPS)[number], Row[]>
    const working = [row('w', 'working', 50)]
    const g = { ...empty, needs: [row('n2', 'needs', 30), row('n1', 'needs', 10)], read: [row('r2', 'answered', 40), row('r1', 'answered', 20)], working }
    const drawn = drawnGroups(g)
    expect(drawn.needs.map((t) => t.id)).toEqual(['r2', 'n2', 'r1', 'n1'])
    expect(drawn.read).toEqual([])
    expect(drawn.working).toBe(working)
    // A decision that becomes a result, nothing newer on it, keeps its place among the others.
    const after = drawnGroups({ ...g, needs: [row('n1', 'needs', 10)], read: [row('r2', 'answered', 40), row('n2', 'answered', 30), row('r1', 'answered', 20)] })
    expect(after.needs.map((t) => t.id)).toEqual(['r2', 'n2', 'r1', 'n1'])
  })
})
