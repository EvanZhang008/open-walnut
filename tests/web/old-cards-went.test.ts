/**
 * The new Threads screen's section of old cards tells a card's move out of it through the old list's
 * one path (web/src/components/org/thread-went.ts wentOf, useWentOf; 2026-12-10 UI review 2: the
 * section showed no copy where a moved card stood): its targets are the request groups, named as the
 * screen names them, a thread in several of them told as in the first the screen draws. And the section
 * runs the close motion with that resolver on its own root. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { drawnGroupOf, moveLineSaid, wentOf } from '../../web/src/components/org/thread-went'
import type { RequestGroups } from '../../web/src/components/org/request-view-model'
import { oldCardTargets, oldTargetLabel } from '../../web/src/components/org/request-view-old-model'

const AT = '2026-12-11T08:00:00.000Z'
const thread = (id: string, title: string) => ({ id, title, state: 'needs', createdAt: AT, updatedAt: AT, messages: [] }) as never
const row = (t: unknown) => ({ t, requests: [], elsewhere: 0 }) as never

describe('a move out of the old cards names the request group it went to', () => {
  const quince = thread('th-quince', 'The quince hedge')
  const medlar = thread('th-medlar', 'The medlar graft')
  const groups = { needs: [row(quince)], fyi: [row(quince), row(medlar)], working: [], done: [] } as unknown as RequestGroups
  const at = drawnGroupOf(oldCardTargets([], groups))

  it('a thread in two request groups is told as in the first the screen draws', () => {
    expect(at.get('th-quince')).toBe('needs')
    expect(at.get('th-medlar')).toBe('fyi')
  })
  it('says "Moved to" and the group\'s own name, a link to its page', () => {
    const shown: string[] = []
    const went = wentOf(medlar, 'old', at, (id) => shown.push(id), Date.parse(AT), oldTargetLabel)
    expect(went?.word).toBe('Moved to')
    expect(went?.name).toBe('For your information')
    went?.show?.()
    expect(shown).toEqual(['th-medlar'])
  })
  it('a card still in the section has nothing to say', () => {
    const still = drawnGroupOf(oldCardTargets([medlar], { needs: [], fyi: [], working: [], done: [] } as unknown as RequestGroups))
    expect(wentOf(medlar, 'old', still, () => {}, Date.parse(AT), oldTargetLabel)).toBeNull()
  })
  it('the section runs the close motion on its root with that resolver', () => {
    const code = fs.readFileSync('web/src/components/org/request-view-old-cards.tsx', 'utf8')
    expect(code).toMatch(/useWentOf\([^;]*oldTargetLabel\)/)
    // With the section's onIdle (round p, blocker 1: the section stays drawn while its last card's copy plays).
    expect(code).toMatch(/useLeaveMotion\(sectionRef, old\.key, 'early', went, old\.linger\.idle\)/)
    expect(code).toMatch(/<section ref=\{sectionRef\}[^>]*data-group="old"/)
  })
})

describe('a move note line says what happened only where "Moved to" would not (CI 49165056071, :323)', () => {
  it('a close and a plain move say nothing of their own: the line reads "Moved to <group>"', () => {
    expect(moveLineSaid({ word: 'Closed' })).toBeNull()
    expect(moveLineSaid({ word: 'Moved to', name: 'Done' })).toBeNull()
    expect(moveLineSaid(null)).toBeNull()
  })
  it('a Snooze and a merge say what happened', () => {
    expect(moveLineSaid({ word: 'Snoozed until 4 PM' })).toEqual({ word: 'Snoozed until 4 PM' })
    expect(moveLineSaid({ word: 'Merged into', name: 'The medlar graft' })).toEqual({ word: 'Merged into', name: 'The medlar graft' })
  })
})
