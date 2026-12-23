/**
 * A row of the Tree says what its card says, and stands for the card without being one
 * (web/src/components/org/thread-fold.tsx ThreadFoldedItem, stay-label.tsx FoldedStayLabel,
 * thread-tree-row.ts, thread-sweep-frame.tsx sweepFoldedShowOf, useThreadsHold.ts feedHoldOn).
 * A review on 2026-12-23 found four places where the row had a rule of its own:
 *
 *  - a card he snoozed, followed up on or answered in the List stood greyed there, and in the Tree was
 *    a plain "Needs you" row with no word and no Undo: only an Acknowledge greyed a row. Guard of the
 *    class: for EVERY press that greys a card whole, the row in the Tree is greyed and says the word
 *    the card's own label says, with the card's Undo (one source: the store the card's grey reads);
 *  - the sweep's key, pressed in the Tree, pressed the row's Show (which goes to a card and marks the
 *    row) as if it were a folded card's: the sweep presses no Show drawn in a Tree;
 *  - the feed's hold still ran under the rows, so a thread that arrived while he read the Tree stood
 *    behind a dot in the List: the hold is off while rows are drawn;
 *  - the Show of a row was named without the word it shows, from the raw title.
 * Made-up threads only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, type ReactNode } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { MemoryRouter } from '../../web/node_modules/react-router-dom'
import { TreeFrame } from '../../web/src/components/org/thread-cards-tree'
import { ThreadFoldedItem } from '../../web/src/components/org/thread-fold'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { AckStaysStoreContext } from '../../web/src/components/org/ack-stay-store'
import { AckUndoContext } from '../../web/src/components/org/useAckStay'
import { AckStayLabel } from '../../web/src/components/org/stay-label'
import { NO_STAYS, cardGreyed, stayAcked, stayBoxes, stayChose, staySnoozed, choiceWord, type AckStays } from '../../web/src/components/org/ack-stay'
import { stayGone } from '../../web/src/components/org/gone-stay'
import { CardIds } from '../../web/src/components/org/card-ids'
import { TREE_FRAME_CLASS, inTreeFrame, treeRowLabel } from '../../web/src/components/org/thread-tree-row'
import { sweepFoldedShowOf } from '../../web/src/components/org/thread-sweep-frame'
import { feedHoldOn } from '../../web/src/components/org/useThreadsHold'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
const NOW = Date.parse(at(600))
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return { id, title, state: 'needs', createdAt: at(min), updatedAt: at(min + 1), messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }], ...extra } as unknown as OrgThread
}
const ROW = thread('th-aaaaaa000001', 'Pick the cover photo', 1, { ask: 'Which one?', options: [{ id: 'o-1', label: 'The lake' }, { id: 'o-2', label: 'The hill' }] })
const OTHER = thread('th-aaaaaa000002', 'Check the print costs', 2)
const CLOSED = { ...ROW, closed: { how: 'done', at: at(590), by: 'node' } } as OrgThread

/** Every press that greys a card whole, by what the user did. A new kind of whole stay joins here (the count below holds it). */
const WHOLE_STAYS: Array<[string, AckStays]> = [
  ['his Acknowledge', stayAcked(NO_STAYS, ROW, NOW)],
  ['his Snooze', staySnoozed(NO_STAYS, ROW, NOW)],
  ['his follow-up', stayChose(NO_STAYS, ROW, NOW, choiceWord(ROW, 'follow-up', 'And the back cover?'), false, 'And the back cover?')],
  ['his answer in words', stayChose(NO_STAYS, ROW, NOW, choiceWord(ROW, 'answer', 'Neither, reshoot it'), false, 'Neither, reshoot it')],
  ['his choice of an option', stayChose(NO_STAYS, ROW, NOW, choiceWord(ROW, 'choice', 'The lake'), false, 'The lake')],
  ['another\'s write that took it (its node closed it)', stayGone(NO_STAYS, [[ROW, CLOSED]], NOW)],
]

const storeOf = (m: AckStays) => ({ get: () => m, subscribe: () => () => {} })
const NAV = { open: () => {}, current: () => false }
const within = (m: AckStays, tree: boolean, ...rows: ReactNode[]): Document => {
  const list = createElement('ul', null, ...rows)
  const page = createElement(AckStaysStoreContext.Provider, { value: storeOf(m) },
    createElement(AckUndoContext.Provider, { value: () => {} },
      tree ? createElement(TreeFrame, { treeRef: { current: null }, nav: NAV, name: 'Lead', families: null, hint: false }, list) : list))
  // A router: the label of a card another's write took opens its thread through one (open-thread.ts).
  return parseHTML(`<html><body>${renderToStaticMarkup(createElement(MemoryRouter, null, page))}</body></html>`).document as unknown as Document
}
const foldedRow = (t: OrgThread, extra: Record<string, unknown> = {}) => createElement(ThreadFoldedItem, { key: t.id, t, badge: threadBadge(t, true, NOW), onShow: () => {}, ...extra })
/** What a stay's label says and offers: its word, and its keys by name. */
const said = (root: Element | null) => ({
  word: root?.querySelector('.thread-ack-stay-word, .thread-ack-stay-said')?.textContent ?? null,
  keys: Array.from(root?.querySelectorAll('.thread-ack-stay-label button') ?? []).map((b) => (b.textContent ?? '').trim()).filter(Boolean),
})

describe('a row of the Tree says what its card says for every kind of stay', () => {
  it('the kinds played are every press that greys a card whole', () => {
    for (const [what, m] of WHOLE_STAYS) expect(cardGreyed(m, ROW.id), what).toBe(true)
    expect(WHOLE_STAYS.length).toBe(6)
  })

  it.each(WHOLE_STAYS)('%s: the row is greyed, says the card\'s word and offers the card\'s key', (_what, m) => {
    const doc = within(m, true, foldedRow(ROW), foldedRow(OTHER))
    const row = doc.querySelector(`li[data-thread-id="${ROW.id}"]`)!
    // Greyed as the card is, on the card's clock.
    expect(row.hasAttribute('data-ack-stay'), 'the row is held').toBe(true)
    expect(row.hasAttribute('data-ack-stay-box'), 'the row is greyed').toBe(true)
    expect(row.getAttribute('data-ack-until')).toBe(String(m.deadline))
    // Only his Acknowledge may stand as its check mark alone on a narrow row (thread-keys-below.css): any other word is drawn.
    expect(row.hasAttribute('data-stay-ack'), 'marked as an Acknowledge only when it is one').toBe(_what === 'his Acknowledge')
    // No state word of a live thread beside the stay's.
    expect(row.querySelector('[data-testid="org-thread-state"]'), 'a held row draws no "Needs you"').toBeNull()
    // The word and the key are the card's own label's.
    const card = within(m, false, createElement('li', { 'data-thread-id': ROW.id, className: 'org-thread' }, createElement(AckStayLabel, { m, threadId: ROW.id })))
    const cardSays = said(card.querySelector('li'))
    const rowSays = said(row)
    expect(cardSays.word, 'the card says a word').toBeTruthy()
    expect(rowSays).toEqual(cardSays)
    // Its Show still works on the greyed row.
    expect(row.querySelector('[data-testid="org-thread-show"]')!.hasAttribute('data-stay-live')).toBe(true)
    // A thread with no stay beside it is a plain row.
    const plain = doc.querySelector(`li[data-thread-id="${OTHER.id}"]`)!
    expect(plain.hasAttribute('data-ack-stay-box')).toBe(false)
    expect(plain.querySelector('[data-testid="org-thread-state"]')).not.toBeNull()
  })

  it('a card with only a box greyed stays live in the List, and its row is plain', () => {
    const m = stayBoxes(NO_STAYS, ROW, ['m-th-aaaaaa000001'], NOW)
    expect(cardGreyed(m, ROW.id)).toBe(false)
    const row = within(m, true, foldedRow(ROW)).querySelector(`li[data-thread-id="${ROW.id}"]`)!
    expect(row.hasAttribute('data-ack-stay-box')).toBe(false)
  })

  it('in the List a folded card is greyed only by the fold his Acknowledge made (`read`)', () => {
    const m = staySnoozed(NO_STAYS, ROW, NOW)
    expect(within(m, false, foldedRow(ROW)).querySelector('li')!.hasAttribute('data-ack-stay-box')).toBe(false)
    const acked = stayAcked(NO_STAYS, ROW, NOW)
    const row = within(acked, false, foldedRow(ROW, { read: true })).querySelector('li')!
    expect(row.hasAttribute('data-ack-stay-box')).toBe(true)
    expect(said(row).word).toBe('Acknowledged')
  })
})

describe('a narrow row hides the stay\'s word only when a check mark says it', () => {
  it('the rule that leaves the check mark alone reads the Acknowledge mark of the row', () => {
    const css = readFileSync(join(process.cwd(), 'web/src/styles/thread-keys-below.css'), 'utf8')
    const narrow = css.slice(css.indexOf('@container card-line'))
    const hides = narrow.slice(0, narrow.indexOf('\n}')).split('\n').filter((l) => l.includes('.thread-ack-stay-said'))
    expect(hides.length).toBe(1)
    expect(hides[0]!.trim().startsWith('.org-thread-folded[data-stay-ack] ')).toBe(true)
  })
})

describe('a row\'s Show is named by the word it shows and the title the row draws', () => {
  it('the name holds the visible word "Show", so a voice command for what he sees finds it', () => {
    expect(treeRowLabel('Pick the cover photo')).toMatch(/\bShow\b/)
    expect(treeRowLabel('Pick the cover photo')).toContain('Pick the cover photo')
  })
  it('the title in the name is the one drawn, its ids out', () => {
    const t = thread('th-aaaaaa000003', 'Follow th-bbbbbb000009 up with the printer', 3)
    const row = createElement(CardIds.Provider, { value: { own: t.id } }, foldedRow(t))
    const doc = within(NO_STAYS, true, row)
    const drawn = doc.querySelector('[data-testid="org-thread-title"]')!.textContent!
    expect(drawn, 'the row draws the title with the id out').not.toContain('th-bbbbbb000009')
    const show = doc.querySelector('[data-testid="org-thread-show"]')!
    expect(show.textContent).toBe('Show')
    expect(show.getAttribute('aria-label')).toBe(treeRowLabel(drawn))
    expect(show.getAttribute('aria-label')).toContain('Show')
  })
})

describe('the sweep presses no Show drawn in a Tree', () => {
  const pageOf = (tree: boolean): Element => {
    const row = `<ul><li class="org-thread-folded" data-thread-id="${ROW.id}"><button data-testid="org-thread-show">Show</button></li></ul>`
    const { document } = parseHTML(`<html><body><div data-testid="org-threads">${tree ? `<div class="${TREE_FRAME_CLASS}">${row}</div>` : row}</div></body></html>`)
    return document.querySelector('[data-testid="org-threads"]') as unknown as Element
  }
  it('a card folded to its line in the List: its Show is the one the jump presses', () => {
    const root = pageOf(false)
    expect(sweepFoldedShowOf(root, ROW.id)).toBe(root.querySelector('button'))
  })
  it('the same thread as a row of the Tree: nothing to press, the jump waits for the List', () => {
    const root = pageOf(true)
    expect(inTreeFrame(root.querySelector('button')!)).toBe(true)
    expect(sweepFoldedShowOf(root, ROW.id)).toBeNull()
  })
  it('the frame the Tree draws carries the class the rule reads', () => {
    const doc = within(NO_STAYS, true, foldedRow(ROW))
    expect(inTreeFrame(doc.querySelector(`li[data-thread-id="${ROW.id}"]`)!)).toBe(true)
    expect(inTreeFrame(within(NO_STAYS, false, foldedRow(ROW)).querySelector('li')!)).toBe(false)
  })
})

describe('the feed\'s hold is off while the list is drawn as rows', () => {
  it('on only with threads_feed_stable and the cards drawn', () => {
    expect(feedHoldOn(true, false)).toBe(true)
    expect(feedHoldOn(true, true), 'the Tree: no card waits behind a dot').toBe(false)
    expect(feedHoldOn(false, false)).toBe(false)
    expect(feedHoldOn(false, true)).toBe(false)
  })
})
