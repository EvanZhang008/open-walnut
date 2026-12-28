/**
 * The picked row of the lists a note opens at the caret (web/src/components/notes/usePickedRow.ts).
 *
 * The list is read again behind an open one: a row that comes, goes or moves changes no pick, for the row is
 * held by its key. Held by its number, the pick was another note and Enter linked that one (2026-12-28).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
Object.assign(g, { window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true })
if (!g.navigator) g.navigator = { platform: 'Linux', userAgent: 'node' }

const { act, createElement } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { usePickedRow, pickOnMove } = await import('../../web/src/components/notes/usePickedRow')

const itself = (row: string) => row
const LIMIT = 3
interface Shown { query: string; found: string[]; withNew?: boolean }

const open: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of open.splice(0)) await close() })

async function mount(first: Shown) {
  let list!: ReturnType<typeof usePickedRow<string>>
  function List({ query, found, withNew }: Shown) {
    list = usePickedRow(query, { found, limit: LIMIT, keyOf: itself, withNew, isNew: (row) => row === query })
    return null
  }
  const root = createRoot(doc.createElement('div'))
  const show = (next: Shown) => act(async () => { root.render(createElement(List, next)) })
  await show(first)
  open.push(() => act(async () => { root.unmount() }))
  return {
    show,
    pick: (i: number) => act(async () => { list.pick(i) }),
    /** The row Enter takes: its name, or 'new' for the one that makes what was typed. */
    picked: () => list.rows[list.picked] ?? 'new',
    rows: () => list.rows,
  }
}

describe('the picked row of a list in a note', () => {
  it('is the same row when others come before it, go, or push it past the last one shown', async () => {
    const list = await mount({ query: 'r', found: ['rose', 'rue', 'rye'] })
    await list.pick(1)
    for (const found of [['radish', 'rose', 'rue', 'rye'], ['rue', 'rye'], ['radish', 'reed', 'rice', 'rose', 'rue']]) {
      await list.show({ query: 'r', found })
      expect(list.picked(), found.join(', ')).toBe('rue')
      expect(list.rows().length).toBeLessThanOrEqual(LIMIT)
    }
  })

  it('is the first one he saw, with no key pressed yet', async () => {
    const list = await mount({ query: 'r', found: ['rose', 'rue'] })
    await list.show({ query: 'r', found: ['radish', 'rose', 'rue'] })
    expect(list.picked()).toBe('rose')
  })

  it('is the first again when the words change, or when it is gone', async () => {
    const list = await mount({ query: 'r', found: ['rose', 'rue', 'rye'] })
    await list.pick(2)
    await list.show({ query: 'ro', found: ['rose', 'rye'] })
    expect(list.picked(), 'other words').toBe('rose')
    await list.pick(1)
    await list.show({ query: 'ro', found: ['rose'] })
    expect(list.picked(), 'it is gone').toBe('rose')
  })

  it('goes with the row that makes a note to the note someone made of that name meanwhile', async () => {
    const list = await mount({ query: 'rose', found: ['old rose', 'tea rose'], withNew: true })
    await list.pick(9)
    expect(list.picked()).toBe('new')
    await list.show({ query: 'rose', found: ['old rose', 'red rose', 'tea rose'], withNew: true })
    expect(list.picked()).toBe('new')
    await list.show({ query: 'rose', found: ['old rose', 'red rose', 'tea rose', 'rose'] })
    expect(list.picked()).toBe('rose')
  })

  it('is not the row that makes a note when he did not go to it and a row that answers came', async () => {
    const list = await mount({ query: 'zebra', found: [], withNew: true })
    expect(list.picked()).toBe('new')
    await list.show({ query: 'zebra', found: [], withNew: true })
    expect(list.picked(), 'still the only row').toBe('new')
    await list.show({ query: 'zebra', found: ['zebra crossing'], withNew: true })
    expect(list.picked()).toBe('zebra crossing')
  })

  it('stays inside the list at either end', async () => {
    const list = await mount({ query: 'r', found: ['rose', 'rue'] })
    await list.pick(-1)
    expect(list.picked()).toBe('rose')
    await list.pick(5)
    expect(list.picked()).toBe('rue')
    await list.show({ query: 'x', found: [] })
    await list.pick(1)
    await list.show({ query: 'x', found: ['xeris'] })
    expect(list.picked()).toBe('xeris')
  })

  it('is taken by the mouse only when it moves', () => {
    let picks = 0
    const { onMouseMove } = pickOnMove(() => { picks += 1 })
    onMouseMove({ movementX: 0, movementY: 0 } as never)
    expect(picks, 'the row came under it').toBe(0)
    onMouseMove({ movementX: 0, movementY: -1 } as never)
    expect(picks).toBe(1)
  })
})
