/**
 * A session's recap draws the readers of that session, and no other.
 *
 * The recap of every session lives in one store (stores/recap-tip-store.ts), fed by the server's
 * `session:recap-updated`. Every open chat panel reads its own session's recap in its body
 * (useLatestUpdateEntry, for the "+" menu's Latest update), and the task list's detail row reads
 * one too (SessionRecapLine). Until 2026-12-21 the hook's snapshot was one count for the whole
 * store, so one session's recap, written at the end of each of its turns, was a changed snapshot
 * for every reader: the body of every open panel ran for it.
 *
 * Now the snapshot is the session's own live copy: every reader is still told (one subscription),
 * and only the readers of that session hold a snapshot that differs.
 *
 * Here the readers are mounted with real React (linkedom), one per chat as a page of seven chats
 * has them and two list lines, the frame is played through the store's own subscription, and
 * three numbers are read: the store hooks told (React's own useSyncExternalStore, wrapped), those
 * whose snapshot then differed, and the components that drew.
 *
 * The class (a hook whose snapshot is a counter for a whole store) is held by
 * tests/web/entity-label-readers.test.ts: this store left its list with this fix, and a hook that
 * takes a counter again fails there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Each telling of a store hook, with whether its snapshot then differed from the one last drawn with. */
const watch = vi.hoisted(() => ({ told: [] as Array<{ changed: boolean }> }))
/** The app's socket: what the store subscribed to, by event name. */
const socket = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }))

vi.mock('../../web/node_modules/react/index.js', async (orig) => {
  const { reactWithWatchedStores } = await import('./helpers/store-hook-watch')
  return reactWithWatchedStores(await orig<Record<string, unknown>>(), watch)
})
vi.mock('@/api/ws', () => ({
  wsClient: { onEvent: (name: string, fn: (data: unknown) => void) => { socket.handlers.set(name, fn); return () => {} } },
}))

import { installPanelDom } from './helpers/panel-dom'

installPanelDom()
const { act, createElement, useLayoutEffect } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { recapTipStore, initRecapTipStore, useRecapTip } = await import('@/stores/recap-tip-store')

type Root = ReturnType<typeof createRoot>
type Fields = { recap?: string; recapAt?: string; overview?: string; overviewAt?: string }

const CHATS = 7
const sidOf = (i: number) => `sess-garden-${i}`
const T0 = '2026-09-18T09:00:00.000Z'
const T1 = '2026-09-18T09:30:00.000Z'
const T2 = '2026-09-18T10:00:00.000Z'

const draws = new Map<string, number>()
const drew = (name: string) => { draws.set(name, (draws.get(name) ?? 0) + 1) }

/** A chat panel's body as it reads the recap (useLatestUpdateEntry): its own session's. */
function Panel({ sid, record }: { sid: string; record?: Fields | null }) {
  const tip = useRecapTip(sid, record ?? null)
  drew(`panel-${sid}`)
  return createElement('div', { 'data-row': `panel-${sid}` }, tip.recap ?? '(none)')
}

/** The task list's line for a session (SessionRecapLine). */
function Line({ sid }: { sid: string }) {
  const tip = useRecapTip(sid, null)
  drew(`line-${sid}`)
  return createElement('div', { 'data-row': `line-${sid}` }, tip.recap ?? '(none)')
}

let host: HTMLElement
let root: Root | null = null

const shown = (name: string) => host.querySelector(`[data-row="${name}"]`)?.textContent ?? null
const mount = async (...rows: unknown[]) => { await act(async () => { root!.render(createElement('div', null, ...(rows as never[]))) }) }
/** The server's frame, as the store's one subscription takes it. */
const push = (data: unknown) => socket.handlers.get('session:recap-updated')!(data)

/** One change, with all it set off: the hooks told, those whose snapshot differed, and who drew. */
async function change(make: () => void): Promise<{ told: number; changed: number; drew: string[] }> {
  watch.told.length = 0
  draws.clear()
  await act(async () => { make() })
  return { told: watch.told.length, changed: watch.told.filter((t) => t.changed).length, drew: [...draws.keys()].sort() }
}

/** A page of seven chats, and the list's line for two of their sessions. */
const page = () => [
  ...Array.from({ length: CHATS }, (_, i) => createElement(Panel, { key: `p${i}`, sid: sidOf(i) })),
  createElement(Line, { key: 'l3', sid: sidOf(3) }),
  createElement(Line, { key: 'l5', sid: sidOf(5) }),
]
const READERS = CHATS + 2

initRecapTipStore()

beforeEach(() => {
  recapTipStore.reset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  recapTipStore.reset()
  document.body.innerHTML = ''
})

describe('a session\'s recap draws the readers of that session', () => {
  it('the store takes the server\'s frame through its one subscription', () => {
    expect([...socket.handlers.keys()]).toEqual(['session:recap-updated'])
  })

  it('one session\'s recap: its panel and its line, and no other chat', async () => {
    await mount(...page())
    expect(shown(`panel-${sidOf(3)}`)).toBe('(none)')

    const read = await change(() => push({ sessionId: sidOf(3), recap: 'The beans are in', recapAt: T1 }))
    console.log(`RECAP-TIP-READERS one session's recap, ${READERS} readers on the page: ${JSON.stringify({ ...read, drew: read.drew.length })}`)

    expect(shown(`panel-${sidOf(3)}`)).toBe('The beans are in')
    expect(shown(`line-${sidOf(3)}`)).toBe('The beans are in')
    expect(shown(`panel-${sidOf(4)}`)).toBe('(none)')
    expect(read.drew, 'the components that drew').toEqual([`line-${sidOf(3)}`, `panel-${sidOf(3)}`])
    expect(read.changed, 'the store hooks whose snapshot differed').toBe(2)
    // One subscription for every session: each reader is told, and all but two hold what they held.
    expect(read.told, 'the store hooks told').toBe(READERS)
  })

  it('a recap for a session no reader shows: nothing draws', async () => {
    await mount(...page())
    const read = await change(() => push({ sessionId: 'sess-elsewhere', recap: 'Turned the compost', recapAt: T1 }))
    expect(read).toEqual({ told: READERS, changed: 0, drew: [] })
  })

  it('the words it holds already, sent again: nobody is told', async () => {
    await mount(...page())
    await change(() => push({ sessionId: sidOf(3), recap: 'The beans are in', recapAt: T1 }))
    const again = await change(() => push({ sessionId: sidOf(3), recap: 'The beans are in', recapAt: T1 }))
    expect(again).toEqual({ told: 0, changed: 0, drew: [] })
    // The same words with a later stamp are news for that session alone.
    const later = await change(() => push({ sessionId: sidOf(3), recap: 'The beans are in', recapAt: T2 }))
    expect(later.drew).toEqual([`line-${sidOf(3)}`, `panel-${sidOf(3)}`])
  })

  it('an overview alone keeps the recap the session had, and draws that session', async () => {
    await mount(...page())
    await change(() => push({ sessionId: sidOf(5), recap: 'Netted the brassicas', recapAt: T1 }))
    const read = await change(() => push({ sessionId: sidOf(5), overview: 'The autumn beds', overviewAt: T2 }))
    expect(shown(`panel-${sidOf(5)}`)).toBe('Netted the brassicas')
    expect(read.drew).toEqual([`line-${sidOf(5)}`, `panel-${sidOf(5)}`])
    expect(recapTipStore.resolve(sidOf(5), null)).toEqual({ recap: 'Netted the brassicas', recapAt: T1, overview: 'The autumn beds', overviewAt: T2 })
  })

  it('a record newer than the live copy keeps its words', async () => {
    await mount(createElement(Panel, { key: 'p', sid: sidOf(1), record: { recap: 'From the record', recapAt: T2 } }))
    await change(() => push({ sessionId: sidOf(1), recap: 'An older event', recapAt: T1 }))
    expect(shown(`panel-${sidOf(1)}`)).toBe('From the record')
    await mount(createElement(Panel, { key: 'p', sid: sidOf(1), record: { recap: 'From the record', recapAt: T0 } }))
    expect(shown(`panel-${sidOf(1)}`)).toBe('An older event')
  })

  it('a recap that lands before React has subscribed the reader: the reader draws it', async () => {
    // A layout effect runs before the reader's subscription (a passive effect): the frame lands in between.
    function PushesAsItMounts() {
      useLayoutEffect(() => { push({ sessionId: sidOf(2), recap: 'Landed early', recapAt: T1 }) }, [])
      return null
    }
    await mount(createElement(Panel, { key: 'p', sid: sidOf(2) }), createElement(PushesAsItMounts, { key: 'push' }))
    expect(shown(`panel-${sidOf(2)}`)).toBe('Landed early')
  })

  it('a panel that turns to another session reads that session\'s recap', async () => {
    await change(() => push({ sessionId: sidOf(6), recap: 'Six, already held', recapAt: T1 }))
    await mount(createElement(Panel, { key: 'p', sid: sidOf(0) }))
    expect(shown(`panel-${sidOf(0)}`)).toBe('(none)')
    await mount(createElement(Panel, { key: 'p', sid: sidOf(6) }))
    expect(shown(`panel-${sidOf(6)}`)).toBe('Six, already held')
    // And is told of that one from now on, not of the one it left.
    const left = await change(() => push({ sessionId: sidOf(0), recap: 'Zero, after it left', recapAt: T1 }))
    expect(left.drew).toEqual([])
    const own = await change(() => push({ sessionId: sidOf(6), recap: 'Six, renewed', recapAt: T2 }))
    expect(own.drew).toEqual([`panel-${sidOf(6)}`])
    expect(shown(`panel-${sidOf(6)}`)).toBe('Six, renewed')
  })

  it('everything forgotten (a test\'s reset): the sessions that had a live copy draw, the rest hold', async () => {
    await mount(...page())
    await change(() => push({ sessionId: sidOf(3), recap: 'The beans are in', recapAt: T1 }))
    const read = await change(() => recapTipStore.reset())
    expect(shown(`panel-${sidOf(3)}`)).toBe('(none)')
    expect(read.drew).toEqual([`line-${sidOf(3)}`, `panel-${sidOf(3)}`])
  })
})
