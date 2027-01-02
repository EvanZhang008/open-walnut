/**
 * A Threads list's place is kept for the tab (web/src/components/org/thread-place-store.ts): in memory
 * and in the tab's sessionStorage, so a reload of the page finds the card he read. Covered here: which
 * list a place is of (its node and where it is drawn), what a stored text is read as (a text this
 * build did not write holds nothing), that a scroll's many changes are one write, that a new page over
 * the same storage reads what the last one kept, and what the list does with it (thread-cards-tree.tsx:
 * kept as it is read at rest, taken once the list is drawn, dropped when he scrolls first).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { parseHTML } from 'linkedom'
import { PLACES_MAX, enteringNow, restoredTop } from '../../web/src/components/org/thread-cards-tree-model'
import { PARTS_MAX, nearestParts, standingPart, standsNow } from '../../web/src/components/org/view-place-parts'
import { isHisScrollOf } from '../../web/src/hooks/scroll-jump'
import { PLACES_KEY, PLACES_WRITE_MS, keepPlacesNow, listKeyOf, listOnPage, parsePlaces, placeStore, placesText } from '../../web/src/components/org/thread-place-store'

/** A tab's storage, counting its writes. */
function fakeStorage(start: Record<string, string> = {}) {
  const held = new Map(Object.entries(start))
  const s = {
    writes: 0,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => { s.writes++; held.set(k, v) },
    removeItem: (k: string) => { held.delete(k) },
  }
  return s
}

/** Writes put off, run by the test. */
function fakeLater() {
  const due: Array<{ run: () => void; ms: number; off: boolean }> = []
  const later = (run: () => void, ms: number) => { const d = { run, ms, off: false }; due.push(d); return () => { d.off = true } }
  return { later, due, fire: () => { for (const d of due.splice(0)) if (!d.off) d.run() } }
}

describe('which list a place is of', () => {
  it('a node read in two places of the page is two lists; with no place named, the node alone', () => {
    expect(listKeyOf('task-lead', 'org-rail')).not.toBe(listKeyOf('task-lead', 'chat-pane'))
    expect(listKeyOf('task-lead', 'org-rail')).toBe(listKeyOf('task-lead', 'org-rail'))
    expect(listKeyOf('task-lead', 'org-rail')).not.toBe(listKeyOf('task-other', 'org-rail'))
    expect(listKeyOf('task-lead')).toBe('task-lead')
  })
})

describe('what a stored text is read as', () => {
  it('reads back exactly what was written, in its order', () => {
    const kept = new Map([
      ['org-rail/a', { node: 'org-rail/a', list: { root: -5000, row: { id: 'th-aaaaaa000002', offset: 52.5, owner: 'task-below' } }, tree: { root: -240 } }],
      ['chat-pane/b', { node: 'chat-pane/b', 'time-conversation': { root: -90, row: { id: 'tm-1', offset: 12 } } }],
    ])
    const back = parsePlaces(placesText(kept))
    expect([...back.keys()]).toEqual(['org-rail/a', 'chat-pane/b'])
    expect(back.get('org-rail/a')).toEqual(kept.get('org-rail/a'))
    expect(back.get('chat-pane/b')).toEqual(kept.get('chat-pane/b'))
  })

  it('what he saw inside the cards is read back too, and a part that is none is left out', () => {
    const part = { id: 'th-1', owner: 'task-below', key: 'rq-2', offset: -310.5 }
    const place = { root: -900, row: { id: 'th-1', offset: -700 }, parts: [part] }
    expect(parsePlaces(placesText(new Map([['n', { node: 'n', list: place }]]))).get('n')!.list).toEqual(place)
    const read = parsePlaces(JSON.stringify([{ node: 'n', list: { ...place, parts: [part, null, { id: 'th-1' }, { ...part, offset: 'far' }, 7] } }]))
    expect(read.get('n')!.list!.parts).toEqual([part])
  })

  it('a text that is no list of places holds nothing, and a part that is no place is left out', () => {
    for (const raw of [null, '', 'not json', '{}', '42', '"x"', '[1, null, "a", {}]', '[{"node": 7, "list": {"root": 1}}]']) expect(parsePlaces(raw).size, String(raw)).toBe(0)
    const back = parsePlaces(JSON.stringify([{ node: 'n', list: { root: 'far' }, tree: { root: -3, row: { id: 9, offset: 1 } }, 'time-thread': { root: -7, row: { id: 'th-1', offset: NaN } }, other: { root: -1 } }]))
    // No number for its root: no place. A row that is no row: the view's own place alone.
    expect(back.get('n')).toEqual({ node: 'n', tree: { root: -3 }, 'time-thread': { root: -7 } })
  })

  it('holds PLACES_MAX lists at most, the ones left last', () => {
    const many = Array.from({ length: PLACES_MAX + 5 }, (_, i) => ({ node: `n${i}`, list: { root: -i } }))
    const back = parsePlaces(JSON.stringify(many))
    expect(back.size).toBe(PLACES_MAX)
    expect(back.has('n0')).toBe(false)
    expect(back.has(`n${PLACES_MAX + 4}`)).toBe(true)
  })
})

describe('the places of a tab', () => {
  it('a scroll\'s many changes are one write, made later; a reload reads what was kept', () => {
    const storage = fakeStorage()
    const clock = fakeLater()
    const store = placeStore(() => storage, clock.later)
    for (let i = 0; i < 60; i++) store.keepPlace('org-rail/a', 'list', { root: -i * 10, row: { id: 'th-1', offset: 40 } })
    // Read at once by the page itself, not written yet.
    expect(store.placesOf('org-rail/a').list).toEqual({ root: -590, row: { id: 'th-1', offset: 40 } })
    expect(storage.writes).toBe(0)
    expect(clock.due.map((d) => d.ms)).toEqual([PLACES_WRITE_MS])
    clock.fire()
    expect(storage.writes).toBe(1)
    // The page loaded again in the same tab: a store over the same storage.
    const reloaded = placeStore(() => storage, fakeLater().later)
    expect(reloaded.placesOf('org-rail/a')).toEqual({ node: 'org-rail/a', list: { root: -590, row: { id: 'th-1', offset: 40 } } })
    expect(reloaded.placesOf('org-rail/never')).toEqual({ node: 'org-rail/never' })
  })

  it('the page hidden or left writes at once what is not written yet, and nothing when nothing changed', () => {
    const storage = fakeStorage()
    const clock = fakeLater()
    const store = placeStore(() => storage, clock.later)
    store.flush()
    expect(storage.writes).toBe(0)
    store.keepPlace('chat-pane/b', 'time-thread', { root: -300 })
    store.flush()
    expect(storage.writes).toBe(1)
    expect(parsePlaces(storage.getItem(PLACES_KEY)).get('chat-pane/b')).toEqual({ node: 'chat-pane/b', 'time-thread': { root: -300 } })
    // The write put off was withdrawn: it never writes a second time.
    clock.fire()
    store.flush()
    expect(storage.writes).toBe(1)
  })

  it('each view of a list keeps its own place, and the list left longest ago goes first', () => {
    const store = placeStore(() => fakeStorage(), fakeLater().later)
    store.keepPlace('first', 'list', { root: -1 })
    for (let i = 0; i < PLACES_MAX - 1; i++) store.keepPlace(`n${i}`, 'list', { root: -i })
    store.keepPlace('first', 'tree', { root: -2 })
    store.keepPlace('one-more', 'list', { root: -3 })
    expect(store.placesOf('first')).toEqual({ node: 'first', list: { root: -1 }, tree: { root: -2 } })
    expect(store.placesOf('n0')).toEqual({ node: 'n0' })
  })

  it('storage that is off, full or holds another build\'s text: the places hold while the page lives', () => {
    const broken = { getItem: () => { throw new Error('off') }, setItem: () => { throw new Error('full') }, removeItem: () => { throw new Error('off') } }
    for (const storage of [() => broken, () => null, () => { throw new Error('blocked') }, () => fakeStorage({ [PLACES_KEY]: '{"version":0}' })]) {
      const clock = fakeLater()
      const store = placeStore(storage as never, clock.later)
      expect(store.placesOf('a')).toEqual({ node: 'a' })
      store.keepPlace('a', 'list', { root: -12 })
      clock.fire()
      store.flush()
      expect(store.placesOf('a').list).toEqual({ root: -12 })
      store.forget()
      expect(store.placesOf('a')).toEqual({ node: 'a' })
    }
  })

  it('forgetting clears the tab\'s storage too', () => {
    const storage = fakeStorage()
    const store = placeStore(() => storage, fakeLater().later)
    store.keepPlace('a', 'list', { root: -1 })
    store.flush()
    expect(storage.getItem(PLACES_KEY)).not.toBeNull()
    store.forget()
    expect(storage.getItem(PLACES_KEY)).toBeNull()
  })
})

describe('the place taken again after a reload', () => {
  it('puts the card he read at the distance it had, whatever the list above it measures now', () => {
    const [place] = [...parsePlaces(JSON.stringify([{ node: 'org-rail/a', list: { root: -5000, row: { id: 'th-1', offset: 52 } } }])).values()].map((p) => p.list)
    // Drawn again 4,300 px into a box that stands at its top: the scroll that puts its top 52 px under the box's.
    expect(restoredTop(place, { top: 0, root: 0, row: 4300 })).toBe(4248)
    // The card is gone: the list's own top goes where it stood.
    expect(restoredTop(place, { top: 0, root: 0, row: null })).toBe(5000)
  })

  it('the list keeps its place as it is read at rest, takes none while one is still to be taken, and drops it when he scrolls first', () => {
    const file = readFileSync(join(process.cwd(), 'web/src/components/org/thread-cards-tree.tsx'), 'utf8')
    const hook = file.slice(file.indexOf('export function useCardsTree'))
    const note = hook.slice(hook.indexOf('const note = useLeanCallback('), hook.indexOf('const leave = useLeanCallback('))
    // A reload takes the page with no leave: the place read at rest is the place kept.
    expect(note).toMatch(/keepPlace\(list, shown, place\)/)
    // What the box shows before the saved place is taken is not his place.
    expect(note).toMatch(/if \(entering\.current\?\.restore && entering\.current\.view === shown\) return;/)
    expect(note.indexOf('entering.current?.restore')).toBeLessThan(note.indexOf('readPlace('))
    // His own scroll before the list is drawn: the saved place is not taken, never written under him.
    expect(hook).toMatch(/untilHisScroll\(\(\) => scrollBoxOf\(root\.current\), \(\) => \{\s*scrolled\.current = true;\s*if \(entering\.current\?\.restore\) entering\.current = \{ view: entering\.current\.view, restore: false \};/)
    // One store for a look away and for a reload: no place kept beside it.
    expect(file).toMatch(/from '\.\/thread-place-store'/)
    expect(readFileSync(join(process.cwd(), 'web/src/components/org/thread-cards-tree-model.ts'), 'utf8')).not.toMatch(/new Map<string, ViewPlaces>/)
  })

  it('a view or a list that changed by no press of his takes its own saved place, unless he scrolled first', () => {
    // The switches were read after the list came (a tab's first load): the Tree shows where the List was drawn.
    expect(enteringNow({ view: 'list', restore: true }, 'view', 'tree', true, false)).toEqual({ view: 'tree', restore: true })
    expect(enteringNow(null, 'view', 'time-conversation', true, false)).toEqual({ view: 'time-conversation', restore: true })
    // No place saved for it, or he scrolled the list himself meanwhile: nothing is taken.
    expect(enteringNow({ view: 'list', restore: true }, 'view', 'tree', false, false)).toBeNull()
    expect(enteringNow(null, 'view', 'tree', true, true)).toBeNull()
    // A view he pressed for stays as his press asked (a card's own jump places it), and the same draw again changes nothing.
    const asked = { view: 'tree' as const, restore: false }
    expect(enteringNow(asked, 'view', 'tree', true, false)).toBe(asked)
    expect(enteringNow(null, null, 'tree', true, false)).toBeNull()
    // The node's own task was read after its list was drawn (a reload on a node known by its name first): the same view, another list.
    expect(enteringNow(null, 'list', 'list', true, false)).toEqual({ view: 'list', restore: true })
    expect(enteringNow(null, 'list', 'list', true, true)).toBeNull()
    expect(enteringNow(asked, 'list', 'tree', false, false)).toBe(asked)
  })

  it('his own scroll of the list: a wheel or a finger over its box, a scroll key on the page or in the box; never another column, a field, or a list with nowhere to go', () => {
    const inside = { tagName: 'LI' } as unknown as Element
    const chat = { tagName: 'DIV' } as unknown as Element
    const field = { tagName: 'TEXTAREA' } as unknown as Element
    const body = { tagName: 'BODY' } as unknown as Element
    const box = { contains: (el: unknown) => el === inside, scrollHeight: 4000, clientHeight: 800 }
    expect(isHisScrollOf(box, { type: 'wheel', deltaY: 120 }, inside)).toBe(true)
    expect(isHisScrollOf(box, { type: 'touchmove' }, inside)).toBe(true)
    expect(isHisScrollOf(box, { type: 'wheel', deltaY: 120 }, chat)).toBe(false)
    // A wheel to the side scrolls no list.
    expect(isHisScrollOf(box, { type: 'wheel', deltaY: 0 }, inside)).toBe(false)
    expect(isHisScrollOf(box, { type: 'keydown', key: 'PageDown' }, body)).toBe(true)
    expect(isHisScrollOf(box, { type: 'keydown', key: 'ArrowDown' }, inside)).toBe(true)
    expect(isHisScrollOf(box, { type: 'keydown', key: 'ArrowDown' }, chat)).toBe(false)
    expect(isHisScrollOf(box, { type: 'keydown', key: ' ' }, field)).toBe(false)
    expect(isHisScrollOf(box, { type: 'keydown', key: 'a' }, body)).toBe(false)
    // The list is still being read: its box has nowhere to scroll to, or is not drawn.
    expect(isHisScrollOf({ ...box, scrollHeight: 800 }, { type: 'wheel', deltaY: 120 }, inside)).toBe(false)
    expect(isHisScrollOf(null, { type: 'wheel', deltaY: 120 }, chat)).toBe(false)
    for (const type of ['pointerdown', 'pointermove', 'click', 'focusin']) expect(isHisScrollOf(box, { type }, inside), `${type} scrolls nothing`).toBe(false)
  })
})

describe('what he saw inside a card, as the list is drawn again', () => {
  const at = (top: number, bottom: number, key = `${top}`) => ({ key, top, bottom })
  it('keeps what shows, nearest the middle first, a few at most', () => {
    expect(nearestParts([at(-400, 90), at(90, 300), at(300, 700), at(700, 1500), at(1500, 1600)], 100, 900).map((p) => p.key)).toEqual(['300', '90', '700'])
    expect(nearestParts(Array.from({ length: 40 }, (_, i) => at(i * 20, i * 20 + 20)), 0, 900)).toHaveLength(PARTS_MAX)
  })
  it('a Request that holds answers comes after them all: what is inside it may fold', () => {
    expect(nearestParts([{ ...at(-900, 1500, 'request'), holds: true }, at(-900, 90, 'one'), at(90, 500, 'two'), at(520, 1400, 'three')], 0, 900).map((p) => p.key)).toEqual(['two', 'three', 'one', 'request'])
  })
  const parts = [{ id: 't', key: 'a', offset: -300 }, { id: 't', key: 'b', offset: 420 }, { id: 'u', key: 'c', offset: 800 }]
  const drawn = (now: Record<string, { top: number; line: boolean }>) => standingPart(parts, (p) => now[p.key] ?? null, 900)
  it('comes back at the one nearest the middle that is drawn whole, at the distance it had', () => {
    expect(drawn({ a: { top: 50, line: false }, b: { top: 900, line: false } })).toEqual({ top: 50, offset: -300 })
    expect(drawn({ a: { top: 50, line: true }, b: { top: 90, line: false } })).toEqual({ top: 90, offset: 420 })
  })
  it('with all of them folded, the line of what he read stands in the upper part of the view', () => {
    const { top, offset } = drawn({ a: { top: 50, line: true }, b: { top: 50, line: true } })!
    expect(top).toBe(50)
    expect(offset).toBeGreaterThan(0)
    expect(offset).toBeLessThan(400)
    expect(drawn({ c: { top: 10, line: true } })!.offset).toBe(360)
  })
  it('with none of them drawn, there is none', () => { expect(drawn({})).toBeNull() })
  // 2026-12-30: the list came back in another order. The card he read was a title still, a part of another card was drawn, and he was taken there.
  it('while the card he read is a title that waits, no part of another card stands for it', () => {
    const { document } = parseHTML('<ul><li id="read" class="org-thread is-soon"></li><li id="other" class="org-thread"><div data-testid="org-thread-entry" data-entry="b"></div></li></ul>')
    for (const el of document.querySelectorAll('*')) Object.assign(el, { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 700, bottom: 900, height: 200 }) })
    const root = document.querySelector('ul')!, rows = ['read', 'other'].map((id) => ({ id, owner: undefined, el: document.getElementById(id)! }))
    const parts = [{ id: 'read', key: 'a', offset: 300 }, { id: 'other', key: 'b', offset: 20 }]
    expect(standsNow(parts, root, rows, 100, 800)).toBeNull()
    rows[0]!.el.classList.remove('is-soon')
    expect(standsNow(parts, root, rows, 100, 800), 'drawn, with that part gone from it: the next one seen').toEqual({ top: 600, offset: 20 })
  })
})

// A card he was done with goes by itself a minute later, in a hidden window too, and the next one stands in its place. Kept
// as it was read before that, the list came back with the next card a whole card lower, and the page's own check said it was lost.
describe('a page that loads by itself keeps every list as it stands then, not as it was scrolled last', () => {
  it('each list on the page is asked, and one that left it is not', () => {
    const asked: string[] = []
    const off = listOnPage(() => asked.push('a')), offB = listOnPage(() => asked.push('b'))
    keepPlacesNow()
    off()
    keepPlacesNow()
    offB()
    expect(asked).toEqual(['a', 'b', 'b'])
  })
  it('the list gives its own reading, and the page asks before it goes', () => {
    const src = (f: string) => readFileSync(join(__dirname, '../../web/src', f), 'utf8')
    expect(src('components/org/thread-cards-tree.tsx')).toContain('useEffect(() => listOnPage(note), [note]);')
    expect(src('utils/self-move-page.ts')).toMatch(/leave: \(\) => \{ keepPlacesNow\(\); return leaveWindowOwn\(/)
  })
})
