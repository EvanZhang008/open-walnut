/**
 * A sortable list hands dnd-kit the same array of ids for as long as its ids and their order stay
 * the same (web/src/components/common/SameOrderSortableContext.tsx, web/src/hooks/useSameSet.ts).
 *
 * dnd-kit reads "the items changed" off the array's identity. Handed a new array with the same ids
 * in the same order, it draws every row of the list again (the array is part of the context they
 * read) and gives each row the inline style `transition: transform 0ms linear`, taken off again in
 * the next draw that comes with the same array. On Home (2026-12-19,
 * tests/e2e/browser/home-task-push-reads.ts) a tier's ids were built anew whenever the tasks
 * changed: a push that renamed a task wrote the style of every card of the tier, and the scroll
 * keeper of the list around them, holding one of those cards at its top edge, took that for a
 * change that may have moved the card and read layout inside the commit.
 *
 * Mounted for real (linkedom + the web app's own React and dnd-kit): the owner draws its list with
 * a new array on every draw, as the app's lists do. Counted: each row's draws, what dnd-kit hands
 * each row, and each row's `style` as it stands in the document.
 *
 * The last block is the class: every sortable list in web/src is drawn through the one component
 * that keeps the array.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act, memo } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

// The document, then dnd-kit and the app's modules, while the file is collected: dnd-kit reads
// `window` as it loads, and a cold import inside a beforeAll races the hook's limit on a loaded
// host (before-all-cold-import-ratchet.test.ts).
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'MutationObserver']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
}
const { DndContext } = await import('../../web/node_modules/@dnd-kit/core')
const { SortableContext, useSortable, verticalListSortingStrategy } = await import('../../web/node_modules/@dnd-kit/sortable')
const { CSS } = await import('../../web/node_modules/@dnd-kit/utilities')
const { SameOrderSortableContext } = await import('../../web/src/components/common/SameOrderSortableContext')
const { sameOrder, useSameOrder } = await import('../../web/src/hooks/useSameSet')

const ROOT = path.resolve(import.meta.dirname, '../..')
/** What dnd-kit gives a row that kept its index in a draw whose array is a new one. */
const NO_GLIDE = 'transform 0ms linear'

/** Each row's draws, and what dnd-kit handed it in its last one. */
const draws = new Map<string, number>()
const handed = new Map<string, { items: readonly unknown[]; index: number; transition: string | undefined }>()

/** A row as the app's are: memo'd, its element given dnd-kit's transform and transition as its style. */
const Row = memo(function Row({ id }: { id: string }) {
  const s = useSortable({ id })
  draws.set(id, (draws.get(id) ?? 0) + 1)
  handed.set(id, { items: s.items, index: s.index, transition: s.transition })
  return createElement('div', { ref: s.setNodeRef, className: 'row', 'data-id': id, style: { transform: CSS.Transform.toString(s.transform), transition: s.transition } }, id)
})

type List = typeof SortableContext

let mounted: { unmount: () => void } | null = null
afterEach(async () => {
  await act(async () => { mounted?.unmount() })
  mounted = null
  while (document.body.firstChild) document.body.firstChild.remove()
  draws.clear()
  handed.clear()
})

/** One list of `first`, drawn through `list`; `draw(ids)` draws its owner again with that array. */
async function page(list: List, first: string[]) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  const Owner = ({ ids }: { ids: string[] }) => createElement(DndContext, null,
    createElement(list, { items: ids, strategy: verticalListSortingStrategy }, ids.map((id) => createElement(Row, { key: id, id }))))
  const draw = (ids: string[]) => act(async () => { root.render(createElement(Owner, { ids })) })
  await draw(first)
  const styleOf = (id: string) => (host.querySelector(`[data-id="${id}"]`) as HTMLElement).getAttribute('style') ?? ''
  const styles = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, styleOf(id)]))
  return { draw, styleOf, styles }
}

const IDS = ['a', 'b', 'c', 'd', 'e']
const drawsOf = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, draws.get(id)]))

describe('a list of ids kept while its items and their order are the same', () => {
  it('sameOrder: the same items in the same order, whichever arrays hold them', () => {
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameOrder([], [])).toBe(true)
    expect(sameOrder(['a', 'b'], ['b', 'a']), 'the same members in another order').toBe(false)
    expect(sameOrder(['a', 'b'], ['a']), 'one removed').toBe(false)
    expect(sameOrder(['a', 'b'], ['a', 'b', 'c']), 'one added').toBe(false)
    expect(sameOrder(['a', 'b'], ['a', 'c']), 'one replaced').toBe(false)
  })

  it('useSameOrder: the array of the last draw for an equal list, the new array for any other', async () => {
    const got: string[][] = []
    const Probe = ({ ids }: { ids: string[] }) => { got.push(useSameOrder(ids)); return null }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    mounted = root
    const draw = async (ids: string[]) => { await act(async () => { root.render(createElement(Probe, { ids })) }); return got[got.length - 1]! }
    const first = ['a', 'b', 'c']
    expect(await draw(first)).toBe(first)
    expect(await draw(['a', 'b', 'c']), 'an equal list: the array it had').toBe(first)
    expect(await draw([...first]), 'and again').toBe(first)
    const added = ['a', 'b', 'c', 'd']
    expect(await draw(added), 'one added: the new array').toBe(added)
    const removed = ['a', 'c', 'd']
    expect(await draw(removed), 'one removed: the new array').toBe(removed)
    const moved = ['c', 'a', 'd']
    expect(await draw(moved), 'another order: the new array').toBe(moved)
    expect(await draw(['c', 'a', 'd']), 'an equal list after that: the array of the last change').toBe(moved)
    expect(await draw(first), 'back to the first order: that array, it is the new one').toBe(first)
  })
})

describe('a sortable list drawn again with a new array of the same ids in the same order', () => {
  it('hands dnd-kit the array it had: no row is drawn again and no row style is written', async () => {
    const p = await page(SameOrderSortableContext, IDS)
    const before = { draws: drawsOf(IDS), styles: p.styles(IDS), items: handed.get('a')!.items }
    for (const id of IDS) expect(handed.get(id), `${id} is a row of the list`).toMatchObject({ items: IDS, index: IDS.indexOf(id), transition: undefined })
    // Three pushes that change no order: the owner builds its ids anew each time.
    for (let i = 0; i < 3; i++) await p.draw([...IDS])
    expect(drawsOf(IDS), 'no row drawn again').toEqual(before.draws)
    expect(p.styles(IDS), 'no row style written').toEqual(before.styles)
    for (const id of IDS) {
      expect(handed.get(id)!.items, `${id} reads the items of the first draw`).toBe(before.items)
      expect(handed.get(id)!.transition).toBeUndefined()
    }
  })

  it('dnd-kit itself, handed the new array, draws every row again and writes its style: what the list is kept from', async () => {
    const p = await page(SortableContext, IDS)
    const before = { draws: drawsOf(IDS), styles: p.styles(IDS) }
    for (const id of IDS) expect(handed.get(id)!.transition).toBeUndefined()
    await p.draw([...IDS])
    for (const id of IDS) {
      expect(draws.get(id), `${id} drawn again`).toBe(before.draws[id]! + 1)
      expect(handed.get(id)!.transition, `${id} is handed dnd-kit's 0 ms transition`).toBe(NO_GLIDE)
      expect(p.styleOf(id), `${id}: its style written`).not.toBe(before.styles[id])
      expect(p.styleOf(id)).toContain(NO_GLIDE)
    }
  })
})

describe('ids that did change reach dnd-kit as the new array', () => {
  it('one added', async () => {
    const p = await page(SameOrderSortableContext, IDS)
    const first = handed.get('a')!.items
    const next = [...IDS, 'f']
    await p.draw(next)
    for (const id of next) expect(handed.get(id), id).toMatchObject({ items: next, index: next.indexOf(id) })
    expect(handed.get('a')!.items, 'new items for dnd-kit, not those of the first draw').not.toBe(first)
  })

  it('one removed', async () => {
    const p = await page(SameOrderSortableContext, IDS)
    const first = handed.get('a')!.items
    const next = ['a', 'c', 'd', 'e']
    await p.draw(next)
    for (const id of next) expect(handed.get(id), id).toMatchObject({ items: next, index: next.indexOf(id) })
    expect(handed.get('c')!.items, 'new items for dnd-kit, not those of the first draw').not.toBe(first)
  })

  it('another order', async () => {
    const p = await page(SameOrderSortableContext, IDS)
    const first = handed.get('a')!.items
    const next = ['b', 'a', 'c', 'e', 'd']
    await p.draw(next)
    for (const id of next) expect(handed.get(id), id).toMatchObject({ items: next, index: next.indexOf(id) })
    const changed = handed.get('a')!.items
    expect(changed, 'new items for dnd-kit, not those of the first draw').not.toBe(first)
    // And an equal list after the change keeps the changed one.
    await p.draw([...next])
    expect(handed.get('a')!.items).toBe(changed)
  })
})

describe('every sortable list in web/src', () => {
  const KEEPER = 'web/src/components/common/SameOrderSortableContext.tsx'
  const sources = (rel: string): string[] => {
    const full = path.join(ROOT, rel)
    if (fs.statSync(full).isFile()) return /\.tsx?$/.test(rel) ? [rel] : []
    return fs.readdirSync(full, { withFileTypes: true }).flatMap((e) => sources(path.join(rel, e.name)))
  }
  const files = sources('web/src').map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }))
  /** The names a file imports from dnd-kit's sortable package (`*` for the whole of it, or one loaded as it runs). */
  const fromSortable = (text: string): string[] => [
    ...[...text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]@dnd-kit\/sortable['"]/g)].flatMap((m) => m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!).filter(Boolean)),
    ...(/import\s+\*\s+as\s+\w+\s+from\s*['"]@dnd-kit\/sortable['"]|import\(\s*['"]@dnd-kit\/sortable['"]\s*\)|require\(\s*['"]@dnd-kit\/sortable['"]\s*\)/.test(text) ? ['*'] : []),
  ]

  it('is drawn through the component that keeps its array: none takes dnd-kit\'s SortableContext itself', () => {
    const own = files.filter(({ file, text }) => file !== KEEPER && (fromSortable(text).some((n) => n === 'SortableContext' || n === '*') || /<SortableContext[\s>]/.test(text))).map(({ file }) => file)
    expect(own, `a list handed a new array of the same ids has every row drawn again and its style written: draw it with SameOrderSortableContext (${KEEPER})`).toEqual([])
    expect(fromSortable(files.find(({ file }) => file === KEEPER)!.text), 'the keeper is the one that takes it').toContain('SortableContext')
  })

  it('is handed its ids themselves: a list of { id } objects built for a draw never holds the items of the draw before', () => {
    const keeper = files.find(({ file }) => file === KEEPER)!.text
    expect(keeper, 'the keeper takes ids only').toMatch(/\bitems: UniqueIdentifier\[\]/)
    expect(keeper, 'and not dnd-kit\'s own props, whose items may be objects').not.toMatch(/\}: SortableContextProps\)/)
  })

  it('and the scan sees the lists the app has', () => {
    const lists = files.flatMap(({ file, text }) => [...text.matchAll(/<SameOrderSortableContext[\s>]/g)].map(() => file))
    // The tiers, Recent, the main list's projects and their rows, the status sections, the Tasks page's rail, the watched threads.
    expect(lists.length, 'the lists drawn through the keeper').toBeGreaterThanOrEqual(7)
  })
})
