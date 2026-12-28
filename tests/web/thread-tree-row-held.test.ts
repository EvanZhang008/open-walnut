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
 * A first-use walk of the same day found the row drawing more than its card says once: a moved or merged
 * row had two keys named Show, every row a second (unread) dot beside its state mark, a row of a task below
 * a label wider than its title; and a card another's write took while the Tree showed kept no row, because
 * only a card drawn open told its list he could see it. Each is held below as its class.
 * Made-up threads only.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, type ReactNode } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { MemoryRouter } from '../../web/node_modules/react-router-dom'
import { TreeFrame } from '../../web/src/components/org/thread-cards-tree'
import { ThreadFoldedItem } from '../../web/src/components/org/thread-fold'
import { UNREAD_REPLY_WORDS } from '../../web/src/components/org/ThreadState'
import { GROUP_DOT, groupBadge, threadBadge, type ThreadBadge } from '../../web/src/components/org/thread-badge'
import type { ThreadGroup } from '../../src/core/org/thread-groups'
import { AckStaysStoreContext } from '../../web/src/components/org/ack-stay-store'
import { AckUndoContext } from '../../web/src/components/org/useAckStay'
import { AckStayLabel } from '../../web/src/components/org/stay-label'
import { NO_STAYS, cardGreyed, stayAcked, stayBoxes, stayChose, staySnoozed, choiceWord, type AckStays } from '../../web/src/components/org/ack-stay'
import { goneShort, stayGone } from '../../web/src/components/org/gone-stay'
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

  it('in the List a folded card is greyed by no stay: his Acknowledge folds none, it greys the card whole', () => {
    for (const m of [staySnoozed(NO_STAYS, ROW, NOW), stayAcked(NO_STAYS, ROW, NOW)]) {
      expect(within(m, false, foldedRow(ROW)).querySelector('li')!.hasAttribute('data-ack-stay-box')).toBe(false)
    }
  })
})

/** Every way another's write takes a card out of the list (gone-stay.ts goneKey), as its row now. A new way joins here. */
const SOON = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString()
const WENT: Array<[string, OrgThread, string | null]> = [
  ['closed', { ...ROW, closed: { how: 'acked', at: at(590), by: 'task:t-other' } } as OrgThread, 'Reopen'],
  // Its question taken back first: asking him still, no snooze but his own takes it away (thread-view.ts snoozedNow).
  ['snoozed', { ...ROW, state: 'pending', ask: undefined, options: undefined, snoozed: { until: SOON, at: at(590), by: 'task:t-other' } } as OrgThread, 'Unsnooze'],
  ['merged', { ...ROW, closed: { how: 'acked', at: at(590), by: 'task:t-other' }, mergedInto: { id: OTHER.id, title: OTHER.title, at: at(590), by: 'task:t-other' } } as OrgThread, null],
  ['moved', { ...ROW, closed: { how: 'acked', at: at(590), by: 'task:t-other' }, movedTo: { task: 't-beside', title: 'Print shop', at: at(590), by: 'task:t-other' } } as unknown as OrgThread, null],
]

describe('a row of the Tree has one key named Show, its own', () => {
  it.each(WENT)('a card another\'s write took (%s): the row says the card\'s words, and only a key of another name stands beside its Show', (_how, gone, rowKey) => {
    const m = stayGone(NO_STAYS, [[ROW, gone]], Date.now())
    const row = within(m, true, foldedRow(ROW)).querySelector(`li[data-thread-id="${ROW.id}"]`)!
    const card = said(within(m, false, createElement('li', { 'data-thread-id': ROW.id, className: 'org-thread' }, createElement(AckStayLabel, { m, threadId: ROW.id }))).querySelector('li'))
    expect(row.hasAttribute('data-ack-gone'), 'the row is greyed as a card that went').toBe(true)
    expect(said(row).word, 'the words are the card\'s').toBe(card.word)
    // The card in the List keeps its one key, whatever it is named; the row drops only the one named as its own Show.
    expect(card.keys).toEqual([rowKey ?? 'Show'])
    expect(said(row).keys, 'the label\'s keys on the row').toEqual(rowKey ? [rowKey] : [])
    const named = Array.from(row.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim())
    expect(named.filter((n) => n === 'Show'), 'keys named Show on the row').toHaveLength(1)
    expect(row.querySelector('[data-testid="org-thread-show"]')!.textContent).toBe('Show')
  })
  it.each(WENT)('%s: the row holds the one word a narrow row draws beside the sentence, the card none', (how, gone) => {
    const m = stayGone(NO_STAYS, [[ROW, gone]], Date.now())
    const row = within(m, true, foldedRow(ROW)).querySelector(`li[data-thread-id="${ROW.id}"]`)!
    const short = row.querySelector('.thread-ack-stay-short')!
    expect(short.textContent).toBe(how[0]!.toUpperCase() + how.slice(1))
    expect(goneShort(gone, Date.now())).toBe(short.textContent)
    // The sentence stays the label's name: the one word is hidden from a screen reader, and the hover says the sentence.
    expect(short.getAttribute('aria-hidden')).toBe('true')
    const label = row.querySelector('[data-testid="thread-ack-stay-label"]')!
    expect(label.getAttribute('title')).toBe(row.querySelector('.thread-ack-stay-word')!.textContent)
    const card = within(m, false, createElement('li', { 'data-thread-id': ROW.id, className: 'org-thread' }, createElement(AckStayLabel, { m, threadId: ROW.id })))
    expect(card.querySelector('.thread-ack-stay-short'), 'a card says the sentence alone').toBeNull()
  })
  it('a narrow greyed row is one line: no rule lets its line wrap, and the one word is drawn only there', () => {
    const css = readFileSync(join(process.cwd(), 'web/src/styles/thread-keys-below.css'), 'utf8')
    expect(css.split('\n').filter((l) => l.includes('.org-thread-folded') && /flex-wrap|line-clamp/.test(l))).toEqual([])
    expect(css).toContain('.thread-ack-stay-short { display: none; }')
  })
  it('the ways played are every key a gone card can have', () => {
    expect(WENT.map(([, , k]) => k ?? 'Show').sort()).toEqual(['Reopen', 'Show', 'Show', 'Unsnooze'])
  })
})

describe('a folded row has one dot, its state mark, red when it needs him, or a reply waits unread', () => {
  const GROUPS: ThreadGroup[] = ['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived']
  const RED = GROUP_DOT.needs
  /** The row's dots: every state mark's dot with its colour, and any other dot drawn. */
  const dots = (doc: Document) => ({
    marks: Array.from(doc.querySelectorAll('[data-testid="org-thread-state"] > i')).map((i) => /background:\s*([^;]+)/.exec(i.getAttribute('style') ?? '')?.[1]?.trim() ?? null),
    others: doc.querySelectorAll('.task-unread-dot, .top-thread-dot').length,
  })
  const rowOf = (tree: boolean, badge: ThreadBadge, unread: boolean) => within(NO_STAYS, tree, createElement(ThreadFoldedItem, { t: ROW, badge, onShow: () => {}, unread }))
  it.each([true, false])('in the Tree (%s) and in the List: unread, every group\'s row has one dot and says so once, the red one; not unread, only Needs you is red', (tree) => {
    for (const badge of [...GROUPS.map(groupBadge), { ...groupBadge('read'), stands: 'waiting' as const }, { ...groupBadge('read'), label: 'Done' }]) {
      const what = `${badge.group}${badge.stands ? ' standing ' + badge.stands : ''} "${badge.label}"`
      const unread = rowOf(tree, badge, true)
      expect(dots(unread), `${what}, unread`).toEqual({ marks: [RED], others: 0 })
      expect(unread.querySelector('li')!.getAttribute('data-unread')).toBe('true')
      const mark = unread.querySelector('[data-testid="org-thread-state"]')!
      expect(mark.getAttribute('data-unread')).toBe('true')
      expect(mark.getAttribute('title')).toBe(UNREAD_REPLY_WORDS)
      // Heard once, and its word stays the group's.
      expect(Array.from(unread.querySelectorAll('[data-testid="org-thread-folded-unread"]')).map((e) => e.textContent)).toEqual([UNREAD_REPLY_WORDS])
      expect(mark.textContent).toBe(badge.label)
      const plain = rowOf(tree, badge, false)
      const d = dots(plain)
      expect(d.others, `${what}, nothing unread`).toBe(0)
      expect(d.marks.length).toBe(1)
      // Its own colour: red only for what needs him, to decide or to read (a group with a ring for a dot draws no fill).
      expect(d.marks[0] === RED, `${what}, nothing unread: red`).toBe(badge.group === 'needs' || badge.group === 'read')
      if (badge.group !== 'known') expect(d.marks[0]).toBe(badge.dot)
      expect(plain.querySelector('[data-testid="org-thread-folded-unread"]')).toBeNull()
      expect(plain.querySelector('[data-testid="org-thread-state"]')!.hasAttribute('data-unread')).toBe(false)
    }
  })
  it('the words for a screen reader take no room in the line', () => {
    const css = readFileSync(join(process.cwd(), 'web/src/styles/thread-reply-card.css'), 'utf8')
    expect(css).toMatch(/\.org-thread-folded-unread \{ position: absolute; width: 1px; height: 1px;/)
  })
})

describe('a card he folded to its line in the List, taken by another\'s write while he read the Tree', () => {
  it.each(WENT)('%s: back in the List its line is greyed and says what happened, with the one word for a narrow line and no second Show', (_how, gone, rowKey) => {
    const m = stayGone(NO_STAYS, [[ROW, gone]], Date.now())
    const line = within(m, false, foldedRow(ROW)).querySelector(`li[data-thread-id="${ROW.id}"]`)!
    const row = within(m, true, foldedRow(ROW)).querySelector(`li[data-thread-id="${ROW.id}"]`)!
    expect(line.hasAttribute('data-ack-stay-box'), 'greyed').toBe(true)
    expect(line.hasAttribute('data-ack-gone')).toBe(true)
    expect(said(line), 'the same words and keys as its row in the Tree').toEqual(said(row))
    expect(said(line).word).toBeTruthy()
    expect(line.querySelector('.thread-ack-stay-short')!.textContent).toBe(row.querySelector('.thread-ack-stay-short')!.textContent)
    expect(Array.from(line.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()).sort()).toEqual([...(rowKey ? [rowKey] : []), 'Show'].sort())
    expect(line.querySelector('[data-testid="org-thread-state"]'), 'no blank state beside it').toBeNull()
  })
})

describe('a row\'s task label stands among its words, where the title has the room first', () => {
  const BELOW_ROW = thread('th-aaaaaa000004', 'Order the tiles for the shed roof', 4, { owner: { task_id: 't-below', title: 'Mend the shed roof' } })
  it('the label is a part of the row\'s words, after the title, with its hover text', () => {
    const doc = within(NO_STAYS, true, foldedRow(BELOW_ROW))
    const from = doc.querySelector('[data-testid="org-thread-from"]')!
    expect(from.parentElement!.getAttribute('data-testid')).toBe('org-thread-folded-words')
    expect(from.previousElementSibling, 'after the title, or its line').not.toBeNull()
    expect(from.parentElement!.firstElementChild!.getAttribute('data-testid')).toBe('org-thread-title')
    expect(from.getAttribute('title')).toContain('Mend the shed roof')
    expect(within(NO_STAYS, false, foldedRow(BELOW_ROW)).querySelector('[data-testid="org-thread-from"]'), 'the List\'s folded line names no task').toBeNull()
  })
  it('the label gives way before the title, down to a floor, and is not drawn where the words have no room for both', () => {
    const css = readFileSync(join(process.cwd(), 'web/src/styles/org-requests.css'), 'utf8')
    const rule = css.split('\n').find((l) => l.startsWith('.org-thread-folded-words > .org-thread-folded-from {'))!
    const shrink = Number(/flex: 0 (\d+) auto/.exec(rule)?.[1])
    const title = readFileSync(join(process.cwd(), 'web/src/styles/thread-reply-card.css'), 'utf8').split('\n').find((l) => l.startsWith('.org-thread-folded-subject {'))!
    expect(shrink, 'the label shrinks before the title').toBeGreaterThan(Number(/flex: 0 (\d+) auto/.exec(title)?.[1]) * 100)
    expect(rule).toMatch(/max-width: min\(50%/)
    const floor = Number(/min-width: (\d+)px/.exec(rule)?.[1])
    expect(floor).toBeGreaterThan(0)
    // Not drawn on a row too narrow for a title as wide as the label's floor beside it: read on the row's own container, never on one of the words (their width places their line).
    const gone = /@container card-line \(max-width: (\d+)px\) \{\s*\.org-thread-folded-words > \.org-thread-folded-from \{ display: none; \}/.exec(css)
    expect(Number(gone?.[1]), 'the row\'s width under which the label is not drawn').toBeGreaterThanOrEqual(2 * floor + 190)
    expect(css).not.toMatch(/\.org-thread-folded-words \{[^}]*container/)
  })
})

describe('a card another\'s write takes stays greyed in both views, by one answer', () => {
  it('every card tells its list by the fold\'s own `seen`, never by a rule of its own', () => {
    const dir = join(process.cwd(), 'web/src/components/org')
    const calls = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => /^\s*useCardOpen\(/.test(l)).map((l) => `${f}: ${l.trim()}`))
    expect(calls.length, 'the cards that tell their list').toBeGreaterThanOrEqual(2)
    expect(calls.filter((c) => !/useCardOpen\(t\.id, fold\.seen\b/.test(c)), 'calls that do not read the fold\'s `seen`').toEqual([])
    // The Tree's row counts as seen, the List's folded line does not: the one line that says so.
    const fold = readFileSync(join(dir, 'thread-fold.tsx'), 'utf8')
    expect(fold).toContain('seen: !!treeRow || !drawnFolded')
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
