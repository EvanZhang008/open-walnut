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

const { holdInStay, staysForMove } = await import('../../web/src/components/org/leave-motion-stay')
const { noteOwnLeave } = await import('../../web/src/components/org/leave-motion-parts')
import { blankComments } from '../helpers/source-literals'
import { parseHTML } from 'linkedom'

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
    expect(blankComments(fs.readFileSync('web/src/components/org/OrgThreads.tsx', 'utf8'))).toMatch(/movesStay=\{went && !keysBelow \? \(m\) => staysForMove\(m\.id, m\.from, went\) : undefined\}/)
  })

  it('a copy that stays says only where it went: his press\'s word goes from every row of the card (r9 stills: "Followed up" over "Moved to")', () => {
    const { document, HTMLElement } = parseHTML(`<div data-testid="thread-leaving"><article data-testid="org-thread">
      <div class="org-thread-actions"><button>Snooze</button></div>
      <div class="ask-card-answer"><span class="thread-ack-stay-label is-start">Followed up</span><button>Send</button></div>
      <div class="org-thread-entry-meta"><span class="thread-ack-stay-label is-slot is-start"><span class="thread-ack-stay-label is-start">Followed up</span><button class="thread-ack-stay-undo">Undo</button></span></div>
    </article></div>`)
    const el = document.querySelector('[data-testid="thread-leaving"]') as unknown as HTMLElement
    const card = document.querySelector('[data-testid="org-thread"]') as unknown as HTMLElement
    vi.stubGlobal('HTMLElement', HTMLElement)
    const { label, stop } = (() => { try { return holdInStay(el, card, { word: 'Moved to', name: 'For your information' }) } finally { vi.unstubAllGlobals() } })()
    stop()
    // The copy's test ids are gone before it stays (markLeaving): the labels are found by their class.
    expect(card.querySelectorAll('.thread-ack-stay-label:not(.thread-stay-went)').length).toBe(0)
    expect(card.querySelectorAll('.thread-ack-stay-label').length).toBe(1)
    expect(label.textContent).toBe('Moved to For your information')
    // The copy is one line in its place, the label in it, none of the card's old rows (D2, 2026-12-11).
    expect(label.parentElement?.className).toBe('thread-stay-went-line')
    expect(card.children.length).toBe(1)
    expect(card.querySelector('.org-thread-actions, .ask-card-answer')).toBeNull()
  })
})
