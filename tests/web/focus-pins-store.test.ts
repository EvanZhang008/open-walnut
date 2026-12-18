/**
 * One task's pin, read from the focus bar without the bar's whole value
 * (web/src/contexts/FocusBarContext.tsx `useTaskPinTier`).
 *
 * Every open chat panel shows its own task's pin. They read the focus bar's context, whose value
 * is new on every pin, so one pin ran the body of every panel (2026-12-17). A reader now hears the
 * bar as a store and draws only when its own task's answer changed. The store is moved in the
 * provider's layout effect, in the commit that changes the bar, so:
 *  - a reader already mounted draws once more inside that commit, before the frame is painted;
 *  - a reader that MOUNTS in the very commit that pins its task first draws the tier from before
 *    (it reads the bar as last committed and is not yet listening when the store moves), and is
 *    put right by the store's own check as soon as it listens. Held here as it is: no panel
 *    shows a pin where it is seen on that first draw (the pin is a row of the task menu).
 *
 * Mounted with React under linkedom; the focus bar itself is a stand-in.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, memo, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const held = vi.hoisted(() => ({ bar: null as unknown }))
vi.mock('@/hooks/useFocusBar', () => ({ useFocusBar: () => held.bar }))

const { FocusBarProvider, useTaskPinTier, useFocusBarActions } = await import('../../web/src/contexts/FocusBarContext')

let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  doc.body.innerHTML = ''
})

const NONE: string[] = []
const NO_TIERS = {}
const calls: string[] = []

/** The focus bar with these tasks pinned, each in its tier. */
function barWith(pins: Record<string, string>) {
  const ids = Object.keys(pins)
  return {
    pinnedIds: ids, focusIds: ids.filter((id) => pins[id] === 'focus'), satelliteIds: ids.filter((id) => pins[id] === 'satellite'),
    customTiers: NONE, customTiersLoaded: true, customTierIds: NO_TIERS, visible: true,
    isPinned: (id: string) => id in pins,
    tierOf: (id: string) => pins[id] ?? 'focus',
    pin: (id: string) => { calls.push(`pin ${id} with ${ids.length} pinned`) },
    unpin: (id: string) => { calls.push(`unpin ${id}`) },
    setTier: (id: string, tier: string) => { calls.push(`tier ${id} ${tier}`) },
  }
}

interface Seen { tiers: Array<string | undefined> }

const Pin = memo(function Pin({ taskId, seen }: { taskId: string; seen: Seen }) {
  const tier = useTaskPinTier(taskId)
  seen.tiers.push(tier)
  return createElement('span', { 'data-task': taskId, 'data-pin': tier ?? '' })
})

const ActionsProbe = memo(function ActionsProbe({ into }: { into: { actions: unknown[] } }) {
  into.actions.push(useFocusBarActions())
  return null
})

async function mount(first: Record<string, string>, tasks: string[]) {
  held.bar = barWith(first)
  const seen: Record<string, Seen> = {}
  const into = { actions: [] as unknown[] }
  const drive: { set: ((tasks: string[]) => void) | null } = { set: null }
  function Page() {
    const [shown, setShown] = useState(tasks)
    drive.set = setShown
    return createElement(FocusBarProvider, null,
      createElement(ActionsProbe, { into }),
      shown.map((id) => createElement(Pin, { key: id, taskId: id, seen: (seen[id] ??= { tiers: [] }) })))
  }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const r = createRoot(host as unknown as Element)
  root = r as unknown as typeof root
  await act(async () => { r.render(createElement(Page)) })
  /** The bar changes (and the page draws again, as the tasks' provider above it does), with these tasks shown. */
  const change = async (pins: Record<string, string>, show: string[] = tasks) => {
    tasks = show
    await act(async () => { held.bar = barWith(pins); drive.set!([...show]) })
  }
  const pinOf = (id: string) => host.querySelector(`[data-task="${id}"]`)?.getAttribute('data-pin')
  return { seen, into, change, pinOf }
}

describe('a task\'s pin read from the focus bar', () => {
  it('a pin draws the reader of that task once, and no reader of another task', async () => {
    const { seen, change, pinOf } = await mount({}, ['tomato', 'bean', 'kale'])
    expect(Object.values(seen).map((s) => s.tiers)).toEqual([[undefined], [undefined], [undefined]])
    await change({ bean: 'focus' })
    expect(seen.bean!.tiers, 'the pinned task\'s reader').toEqual([undefined, 'focus'])
    expect(seen.tomato!.tiers, 'another task\'s reader').toEqual([undefined])
    expect(seen.kale!.tiers).toEqual([undefined])
    expect(pinOf('bean')).toBe('focus')
    // A move between tiers draws it once more; a pin of another task, not at all.
    await change({ bean: 'satellite', kale: 'focus' })
    expect(seen.bean!.tiers).toEqual([undefined, 'focus', 'satellite'])
    expect(seen.kale!.tiers).toEqual([undefined, 'focus'])
    expect(seen.tomato!.tiers).toEqual([undefined])
    await change({ kale: 'focus' })
    expect(seen.bean!.tiers).toEqual([undefined, 'focus', 'satellite', undefined])
    expect(pinOf('bean')).toBe('')
    expect(seen.tomato!.tiers).toEqual([undefined])
  })

  it('a reader that mounts in the commit that pins its task is right once that commit is done (its first draw reads the bar from before)', async () => {
    const { seen, change, pinOf } = await mount({}, ['tomato'])
    await change({ leek: 'focus' }, ['tomato', 'leek'])
    // As it is today: first the bar as last committed (not pinned), then the pin, with no further event.
    expect(seen.leek!.tiers).toEqual([undefined, 'focus'])
    expect(pinOf('leek')).toBe('focus')
    expect(seen.tomato!.tiers).toEqual([undefined])
  })

  it('the bar\'s writes are one object for the provider\'s life, and each call runs the bar as it stands then', async () => {
    const { into, change } = await mount({}, ['tomato'])
    await change({ bean: 'focus' })
    await change({ bean: 'focus', kale: 'satellite' })
    expect(into.actions, 'a reader of the actions drew once').toHaveLength(1)
    calls.length = 0
    ;(into.actions[0] as { pin: (id: string) => void }).pin('tomato')
    expect(calls).toEqual(['pin tomato with 2 pinned'])
  })
})
