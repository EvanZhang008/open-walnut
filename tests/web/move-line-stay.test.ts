/**
 * The older "Moved to" line (thread-moves.ts) is dropped only for a card that gets a stay saying where
 * it went (leave-motion-stay.ts staysForMove; 2026-12-08 review R5). Before, with the stays and the
 * motion on, the list dropped every line: a move that got no stay (his own leave, nowhere to name) then
 * said nothing at all. The release of his own stay (its clock, his Clear all) no longer keeps its line
 * (2026-12-11, measured on the deployed build: the line went 6 s after his Clear all and every card below
 * moved up 38 px per line, a second move of the list); the greyed card already said what he did, so the
 * moves model leaves it out (thread-moves.ts releasedBetween; tests/web/move-line-stay-kinds.test.ts).
 * Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { staysForMove } = await import('../../web/src/components/org/leave-motion-stay')
const { noteOwnLeave } = await import('../../web/src/components/org/leave-motion-parts')
import { blankComments } from '../helpers/source-literals'

const went = (id: string, from: string | null) => (id === 'th-00000000ba01' && from === 'review' ? { word: 'Moved to' } : null)

describe('a move line is dropped only for a card whose copy stays saying where it went', () => {
  it('a node move with somewhere to name: its copy says it, no line', () => {
    expect(staysForMove('th-00000000ba01', 'review', went)).toBe(true)
  })

  it('nowhere to name, or the stays off: the line stays', () => {
    expect(staysForMove('th-00000000ba02', 'review', went)).toBe(false)
    expect(staysForMove('th-00000000ba01', 'review', null)).toBe(false)
  })

  it('his own leave plays no stay: the line stays', () => {
    const undo = noteOwnLeave('th-00000000ba01', true)
    try {
      expect(staysForMove('th-00000000ba01', 'review', went)).toBe(false)
    } finally {
      undo()
    }
    expect(staysForMove('th-00000000ba01', 'review', went)).toBe(true)
  })

  it('the list asks per move, never one switch for every line', () => {
    const list = blankComments(fs.readFileSync('web/src/components/org/OrgThreadsByState.tsx', 'utf8'))
    // Per card: a folded line (thread-moves.ts foldMoves) asks for each card it stands for, and goes only when every one stays.
    expect(list).toMatch(/moves\.filter\(\(m\) => m\.from === g && !\(movesStay && cardsOf\(m\)\.every\(\(id\) => movesStay\(\{ \.\.\.m, id, ids: undefined \}\)\)\)\)/)
    expect(blankComments(fs.readFileSync('web/src/components/org/OrgThreads.tsx', 'utf8'))).toMatch(/movesStay=\{went \? \(m\) => staysForMove\(m\.id, m\.from, went\) : undefined\}/)
  })
})
