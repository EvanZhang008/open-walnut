/**
 * A held state's setter does nothing when handed the value it holds
 * (web/src/hooks/held-state.ts, and web/src/hooks/useSetOnChange.ts built on it).
 *
 * React starts no render for a setter called with the value its state holds, but it keeps the call
 * in the hook's queue, and the component's next render at another priority runs once more for that
 * call alone. The hook writes a ref with every set, so it knows the value last written: such a
 * call stops there.
 *
 * Real React over linkedom: a host on one held state, with or without a `keep`. Held:
 *  - a set of the value held leaves no update in the host's queue (helpers/queued-updates.ts) and
 *    the host's body runs once in its next transition; so does a set whose `keep` hands back the
 *    value held (a list equal to the one held);
 *  - a set of another value writes the ref at once and runs the body once;
 *  - useSetOnChange is the same state without the ref;
 *  - a start given as a function is worked out once, and is the value held.
 * The control sets a plain React state to the value it holds, as the hook did: the call waits in
 * the queue and the body runs twice in the next transition.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { watchQueuedUpdates } from './helpers/queued-updates'

// Before any react-dom loads: it looks for the commit hook once, as it loads.
const queued = watchQueuedUpdates()

const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
Object.assign(g, { window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true })
if (!g.navigator) g.navigator = { platform: 'Linux', userAgent: 'node' }

const { act, createElement, startTransition, useState } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { useHeldState } = await import('../../web/src/hooks/held-state')
const { useSetOnChange } = await import('../../web/src/hooks/useSetOnChange')

type Words = readonly string[]
/** keep: a list with the words of the one held is the one held. */
const keepSame = (held: Words, next: Words): Words => (held.length === next.length && held.every((w, i) => w === next[i]) ? held : next)

interface Host {
  set(next: Words): Promise<void>
  /** The setter itself: nothing is rendered until the caller's act ends. */
  setNow(next: Words): void
  /** What the host last drew, the ref's value now, and how often its body ran. */
  drawn(): Words
  held(): Words | undefined
  runs(): number
  /** The updates waiting in the host's queues. */
  waiting(): number
  /** The host renders in a transition for something else. */
  turn(): Promise<void>
}

const open: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of open.splice(0)) await close() })

async function mount(kind: 'held' | 'kept' | 'on change' | 'plain' | 'lazy', first: Words | (() => Words)): Promise<Host> {
  let runs = 0
  let drawn: Words = []
  let set: (next: Words) => void = () => {}
  let ref: { current: Words } | undefined
  let turn = () => {}
  // The state under test, one hook for the host's life.
  const useWords = (): [Words, { current: Words } | undefined, (next: Words) => void] => {
    if (kind === 'plain') {
      const [value, setValue] = useState<Words>(first)
      return [value, undefined, (next) => setValue(() => next)]
    }
    if (kind === 'on change' || kind === 'lazy') {
      const [value, setValue] = useSetOnChange<Words>(first)
      return [value, undefined, setValue]
    }
    return useHeldState<Words>(first, kind === 'kept' ? keepSame : undefined)
  }
  function Host() {
    runs++
    const [, setTurn] = useState(0)
    turn = () => setTurn((n: number) => n + 1)
    ;[drawn, ref, set] = useWords()
    return null
  }
  const at = doc.createElement('div')
  doc.body.appendChild(at)
  const root = createRoot(at)
  await act(async () => { root.render(createElement(Host)) })
  open.push(async () => { await act(async () => { root.unmount() }) })
  return {
    set: async (next) => { await act(async () => { set(next) }) },
    setNow: (next) => set(next),
    drawn: () => drawn,
    held: () => ref?.current,
    runs: () => runs,
    waiting: () => queued.read().filter((q) => q.component === 'Host').reduce((n, q) => n + q.lanes.length, 0),
    turn: async () => { await act(async () => { startTransition(() => turn()) }) },
  }
}

/** A set of `same` (the value held, as the hook sees it) three times, then a transition: what waits and how often the body ran. */
async function quiet(host: Host, same: Words): Promise<Record<string, number>> {
  const read: Record<string, number> = {}
  for (let n = 0; n < 3; n++) await host.set(same)
  read['waiting after three sets of the value held'] = host.waiting()
  read['runs of the body for them'] = host.runs() - 1
  const before = host.runs()
  await host.turn()
  read['runs of the body in the next transition'] = host.runs() - before
  return read
}
const NOTHING = { 'waiting after three sets of the value held': 0, 'runs of the body for them': 0, 'runs of the body in the next transition': 1 }

describe('a held state\'s setter does nothing when handed the value it holds', () => {
  it('a set of the value held leaves no update waiting and runs no body', async () => {
    const first: Words = ['bean']
    const host = await mount('held', first)
    expect(await quiet(host, first)).toEqual(NOTHING)
    expect(host.drawn()).toBe(first)
  })

  it('a set that `keep` answers with the value held is one of the value held', async () => {
    const first: Words = ['bean', 'kale']
    const host = await mount('kept', first)
    expect(await quiet(host, ['bean', 'kale'])).toEqual(NOTHING)
    expect(host.held(), 'the list held is still the first one').toBe(first)
  })

  it('a set of another value writes the ref at once and runs the body once', async () => {
    const host = await mount('kept', ['bean'])
    const next: Words = ['bean', 'kale']
    let before: { held: Words | undefined; drawn: Words } | undefined
    await act(async () => { host.setNow(next); before = { held: host.held(), drawn: host.drawn() } })
    expect(before?.held, 'the ref before the render').toBe(next)
    expect(before?.drawn, 'what is drawn before the render').toEqual(['bean'])
    expect({ drawn: host.drawn(), runs: host.runs(), waiting: host.waiting() }).toEqual({ drawn: next, runs: 2, waiting: 0 })
  })

  it('useSetOnChange is the same state without the ref', async () => {
    const first: Words = ['bean']
    const host = await mount('on change', first)
    expect(await quiet(host, first)).toEqual(NOTHING)
    const next: Words = ['kale']
    await host.set(next)
    expect({ drawn: host.drawn(), waiting: host.waiting() }).toEqual({ drawn: next, waiting: 0 })
  })

  it('a start worked out by a function is the value held from the first set on', async () => {
    const first: Words = ['bean']
    let asked = 0
    const host = await mount('lazy', () => { asked++; return first })
    expect({ drawn: host.drawn(), asked }).toEqual({ drawn: first, asked: 1 })
    expect(await quiet(host, first)).toEqual(NOTHING)
    expect(asked, 'the start is worked out once').toBe(1)
  })

  it('the control: on plain state the same sets wait in the queue, and the body runs twice in the next transition', async () => {
    const first: Words = ['bean']
    const host = await mount('plain', first)
    expect(await quiet(host, first)).toEqual({ 'waiting after three sets of the value held': 3, 'runs of the body for them': 0, 'runs of the body in the next transition': 2 })
  })
})
