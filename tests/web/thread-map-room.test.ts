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
import { usePanelThreads, type PanelThreads } from '../../web/src/hooks/useSessionThreads'
import { questionInTail } from '../../web/src/utils/thread-map'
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
  function Chat({ tree, toCome, rowsIn, inNextLoad }: { tree: typeof NONE; toCome: boolean; rowsIn: boolean; inNextLoad: boolean }) {
    drew.push(useThreadMapLayout(boxRef, true, { tree, index: new Map() as never, pins: [], currentKey: null, doneGroupsOpen: new Set() }, () => false, { id: 'c', toCome, rowsIn, inNextLoad }))
    return null
  }
  root = createRoot(document.createElement('div'))
  return { drew, draw: (tree: typeof NONE, toCome: boolean, rowsIn = true, inNextLoad = tree === ASKED) => act(async () => { root!.render(createElement(Chat, { tree, toCome, rowsIn, inNextLoad })) }) }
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
    // The record is here, its rows are not all: a question may be among them.
    await draw(NONE, false, false)
    expect(drew.at(-1)!.shape).toBe('rail')
    expect(hadThreadMap('c')).toBe(true)
    await draw(NONE, false)
    expect(drew.at(-1)!.shape).toBeNull()
    expect(hadThreadMap('c')).toBe(false)
  })

  it('a long chat whose questions are all in rows older than a load brings is given no empty strip, load after load', async () => {
    noteThreadMap('c', true)
    const first = await shows()
    await first.draw(NONE, true, false)
    await first.draw(NONE, false)
    expect(first.drew.at(-1)!.shape).toBeNull()
    // He asks for the older rows: the map comes with them, and the next load draws none all the same.
    await first.draw(ASKED, false, true, false)
    expect(first.drew.at(-1)!.drawn).toBe(true)
    await act(async () => { root?.unmount() })
    const next = await shows()
    await next.draw(NONE, hadThreadMap('c'), false)
    await next.draw(NONE, false)
    expect(next.drew.map((d) => d.shape)).toEqual(next.drew.map(() => null))
  })

  it('a question counts for the next load while it starts among the rows that load brings', () => {
    // Its row is the third of four.
    expect([1, 2, 400].map((tail) => questionInTail(ASKED, 4, tail))).toEqual([false, true, true])
    expect(questionInTail(NONE, 4, 400)).toBe(false)
  })

  it('with storage off, a chat noted leaves the others remembered for this page', () => {
    const on = globalThis.localStorage
    noteThreadMap('a', true)
    Object.assign(globalThis, { localStorage: { getItem: () => { throw new Error('off') }, setItem: () => { throw new Error('off') } } })
    noteThreadMap('b', true)
    expect([hadThreadMap('a'), hadThreadMap('b')]).toEqual([true, true])
    Object.assign(globalThis, { localStorage: on })
  })

  it('a chat never seen with a map keeps none, and what is remembered outlives the page and has a limit', () => {
    expect(hadThreadMap('c')).toBe(false)
    for (let i = 0; i < 205; i++) noteThreadMap(`s${i}`, true)
    noteThreadMap('s10', true)
    forgetThreadMapsForTest()
    expect([hadThreadMap('s4'), hadThreadMap('s5'), hadThreadMap('s10'), hadThreadMap('s204')]).toEqual([false, true, true, true])
  })

  it('the only question taken away brings no empty strip while the record still holds it', async () => {
    noteThreadMap('c', true)
    globalThis.fetch = (() => new Promise(() => {})) as never
    const anchors = [{ msgId: 'u2', parent: 'a1', source: 'rail', at: '2026-01-01T00:00:00Z' }] as never
    const none = { current: null }
    const seen: boolean[] = []
    let threads: PanelThreads | undefined
    function Panel({ here }: { here: boolean }) {
      threads = usePanelThreads({
        sessionId: 'c', serverAnchors: here ? anchors : undefined, pins: [], panelRef: none, place: undefined, canAsk: true, recordToCome: !here,
        send: async () => true, interruptSend: async () => true, composer: { current: () => null } as never, focusComposer: () => false,
      } as never)
      seen.push(threads.api.mapToCome)
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => { root!.render(createElement(Panel, { here: false })) })
    expect(seen.at(-1)).toBe(true)
    await act(async () => { root!.render(createElement(Panel, { here: true })) })
    expect(seen.at(-1)).toBe(false)
    const before = seen.length
    await act(async () => { threads!.api.remove('u2') })
    expect(threads!.api.anchors).toEqual([])
    expect(seen.slice(before)).not.toContain(true)
  })
})
