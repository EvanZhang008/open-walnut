/**
 * The room a chat's question map takes beside its rows is kept from the chat's first draw
 * (web/src/hooks/useThreadMapLayout.ts, web/src/utils/thread-map-seen.ts). The questions come with the chat's record,
 * after the rows a page loaded anew draws from its own copy; drawn without the map's room, every row wrapped again
 * when they came, and the line being read moved.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { useThreadMapLayout, type ThreadMapLayout } from '../../web/src/hooks/useThreadMapLayout'
import { forgetThreadMapsForTest, hadThreadMap, noteThreadMap } from '../../web/src/utils/thread-map-seen'
import { buildThreadTree } from '../../web/src/utils/thread-tree'

const store = new Map<string, string>()
beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } },
  })
})
let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => { store.clear(); forgetThreadMapsForTest() })
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined })

const ROWS = [
  { msgId: 'u1', role: 'user', text: 'Ask' }, { msgId: 'a1', role: 'assistant', text: 'Answer' },
  { msgId: 'u2', role: 'user', text: 'About that' }, { msgId: 'a2', role: 'assistant', text: 'Well' },
] as unknown as Parameters<typeof buildThreadTree>[0]
const ANCHORS = [{ msgId: 'u2', parent: 'a1', source: 'rail' }] as unknown as Parameters<typeof buildThreadTree>[1]
const NONE = buildThreadTree(ROWS, [])
const ASKED = buildThreadTree(ROWS, ANCHORS)

/** Every draw of the chat's map, as `tree` and what is still to come change. */
async function shows() {
  const box = document.createElement('div')
  Object.defineProperty(box, 'offsetWidth', { get: () => 600 })
  const boxRef = { current: box as unknown as HTMLElement }
  const drew: ThreadMapLayout[] = []
  function Chat({ tree, toCome, whole }: { tree: typeof NONE; toCome: boolean; whole: boolean }) {
    drew.push(useThreadMapLayout(boxRef, true, { tree, index: new Map() as never, pins: [], currentKey: null, doneGroupsOpen: new Set() }, () => false, { id: 'c', toCome, whole }))
    return null
  }
  root = createRoot(document.createElement('div'))
  return { drew, draw: (tree: typeof NONE, toCome: boolean, whole = true) => act(async () => { root!.render(createElement(Chat, { tree, toCome, whole })) }) }
}

describe('the room of a question map still to come', () => {
  it('is kept from the first draw, with nothing drawn in it, and the map that comes changes no room', async () => {
    const { drew, draw } = await shows()
    await draw(NONE, true, false)
    expect(drew.map((d) => [d.shape, d.drawn])).toEqual(drew.map(() => ['rail', false]))
    const before = drew.length
    await draw(ASKED, false)
    expect(drew.slice(before).map((d) => [d.shape, d.drawn])).toEqual(drew.slice(before).map(() => ['rail', true]))
    expect(hadThreadMap('c')).toBe(true)
  })

  it('goes when the chat turns out to have no questions, and is not kept the next time', async () => {
    noteThreadMap('c', true)
    const { drew, draw } = await shows()
    await draw(NONE, true, false)
    // The record is here, older rows are not: a question may be among them.
    await draw(NONE, false, false)
    expect(hadThreadMap('c')).toBe(true)
    await draw(NONE, false)
    expect(drew.at(-1)!.shape).toBeNull()
    expect(hadThreadMap('c')).toBe(false)
  })

  it('a chat never seen with a map keeps none, and what is remembered outlives the page and has a limit', () => {
    expect(hadThreadMap('c')).toBe(false)
    for (let i = 0; i < 205; i++) noteThreadMap(`s${i}`, true)
    noteThreadMap('s10', true)
    forgetThreadMapsForTest()
    expect([hadThreadMap('s4'), hadThreadMap('s5'), hadThreadMap('s10'), hadThreadMap('s204')]).toEqual([false, true, true, true])
  })
})
