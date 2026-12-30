/**
 * In a chat's cards mode the top of the chat is one row (web/src/components/org/top-thread-model.ts
 * topForm, TopThreadRow.tsx): the chat already draws each thread's card, so the card above it only
 * repeated them (2026-12-14, the user picked the one row of the design). The rule:
 *  - cards mode on (the experiment, a thread host, the task's "On, as cards"): the row, whatever the
 *    top's x folded before (the row is one line already);
 *  - off: today's card, or the line its x folded it to.
 * The guard below holds the component to the rule: one card element for both forms (never a second
 * copy of the card), the floating card portalled and placed by useMenuPlacement, its portal stopping
 * the press, its closer one overlay layer. The browser flow is tests/e2e/browser/top-thread-row.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { topForm } from '../../web/src/components/org/top-thread-model'
import { chatCardsOn } from '../../web/src/components/sessions/chat-cards-mode'

const ROOT = path.join(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('the top of a chat: one row in its cards mode, today\'s card otherwise', () => {
  it('cards mode on draws the row, folded or not', () => {
    expect(topForm(true, false)).toBe('row')
    expect(topForm(true, true)).toBe('row')
  })

  it('cards mode off draws today\'s card, or its folded line', () => {
    expect(topForm(false, false)).toBe('card')
    expect(topForm(false, true)).toBe('line')
  })

  it('cards mode is on only with the experiment, a thread host and the task\'s cards choice', () => {
    const cases: [boolean, string | null, 'cards' | 'plain', 'row' | 'card'][] = [
      [true, 'task-garden', 'cards', 'row'],
      [false, 'task-garden', 'cards', 'card'],
      [true, null, 'cards', 'card'],
      [true, 'task-garden', 'plain', 'card'],
    ]
    for (const [experiment, host, view, form] of cases) expect(topForm(chatCardsOn(experiment, host, view), false), `${experiment} ${host} ${view}`).toBe(form)
  })
})

describe('the row and its floating card (source guard)', () => {
  const top = read('web/src/components/org/TopThread.tsx')
  const row = read('web/src/components/org/TopThreadRow.tsx')

  it('the top reads the cards mode and draws the row for it', () => {
    expect(top).toMatch(/topForm\(useChatCardsOn\(\), folded\)/)
    expect(top).toMatch(/if \(row\) \{[\s\S]*?<TopThreadRow /)
  })

  it('one card element for both forms: the bar\'s compact card and the floating one', () => {
    expect(top.match(/<ThreadItem\b/g)).toHaveLength(1)
    expect(row).not.toMatch(/<ThreadItem\b/)
    expect(top).toMatch(/\{card\(true\)\}<\/ul>/)
    expect(top).toMatch(/\{card\(false\)\}/)
  })

  it('the pager and the counts are one component each, shared by the bar and the row', () => {
    expect(top.match(/data-testid="top-thread-prev"/g)).toHaveLength(1)
    expect(top.match(/data-testid="top-thread-left"/g)).toHaveLength(1)
  })

  it('the floating card follows the overlay rules: portalled, placed, its press stopped, one layer', () => {
    // The row's card is the one floating card (ThreadFloat.tsx, shared with a thread link's), beside the row.
    const float = read('web/src/components/org/ThreadFloat.tsx')
    expect(row).toMatch(/<ThreadFloat [^>]*anchorRef=\{rowRef\}/)
    expect(row).not.toMatch(/createPortal\(|useMenuPlacement\(|useOverlayLayer\(/)
    expect(float).toMatch(/createPortal\(/)
    expect(float).toMatch(/useMenuPlacement\(/)
    expect(float).toMatch(/onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/)
    expect(float).toMatch(/useOverlayLayer\(\{[\s\S]*?refs: \[floatRef, anchorRef, \.\.\.\(insideRef \? \[insideRef\] : \[\]\)\]/)
    // A field of the card (its reply box and its @ list) takes Escape first (2026-12-15 review: the
    // card's layer took it, so Escape in the @ list closed the whole card).
    expect(float).toMatch(/closeOnEscape: \(\) => \(fieldIn\(floatRef\.current\) \? 'if-unclaimed' : true\)/)
    expect(read('web/src/styles/top-thread-row.css')).toMatch(/\.top-row-float \{[^}]*overflow-y: auto/)
  })

  it('the title is the shared disclosure, never a menu key whose open look is the accent pill', () => {
    const title = row.slice(row.indexOf('<DisclosureButton'), row.indexOf('</DisclosureButton>'))
    expect(title).toMatch(/expanded=\{open\}/)
    expect(title).toMatch(/data-testid="top-thread-row-title"/)
    // aria-haspopup on a key draws its open state as the on key (buttons.css); a .btn class the same.
    expect(title).not.toMatch(/aria-haspopup|className="btn/)
    expect(row).not.toMatch(/MenuCaret/)
  })

  it('as the row narrows its parts give way by levels (top-row-fit.ts); the keys never shrink', () => {
    const css = read('web/src/styles/top-thread-row.css')
    // The title alone shrinks (its words cut, down to a floor the levels keep), every other part is whole or gone.
    expect(css).toMatch(/\.wn-disclosure\.top-row-title \{[^}]*flex: 0 1 auto;[^}]*min-width: 0/)
    // The key takes its short form by its level, the dot and the arrow, its words its name.
    expect(row).toMatch(/elsewhere\(level >= ROW_LEVELS\.indexOf\('key-short'\)\)/)
    expect(read('web/src/components/org/WaitsKey.tsx')).toMatch(/'aria-label': words, 'data-short': 'true'/)
    expect(read('web/src/components/org/TopThread.tsx')).toMatch(/<WaitsKey words=\{elsewhereWords\}[^>]* short=\{short\}/)
    expect(css).toMatch(/\.top-row-counts \{[^}]*flex: none/)
    expect(css).toMatch(/\.top-row-key \{[^}]*flex: none/)
    expect(css).toMatch(/\.top-row-pager \{[^}]*flex: none/)
    // Show all is the row's own child, never inside a box that shrinks (it was cut 8 px in a 421 px column).
    expect(row).not.toMatch(/top-row-end/)
    expect(row).toMatch(/className="btn btn-link btn-sm top-row-key top-row-whole"/)
  })
})
