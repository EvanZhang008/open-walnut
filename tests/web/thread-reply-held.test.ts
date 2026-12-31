/**
 * A card with a reply being typed keeps its place (web/src/components/org/thread-reply-held.ts).
 * News that closes or snoozes the card would take its field away, and the next keys would be lost. Every group a card can be in is walked, so a new one is held too, and every
 * way a row's news takes the card's field away. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { parseHTML } from 'linkedom'
import { act, createElement as h, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { repliedIn, replyRows, useReplyHeld, useReplyOnShow } = await import('../../web/src/components/org/thread-reply-held')
const { noteReleased } = await import('../../web/src/components/org/ack-stay-release')
const { holdWritten } = await import('../../web/src/components/org/thread-words-held')
const { placesIn } = await import('../../web/src/components/org/stay-places')
const { threadLists } = await import('../../web/src/components/org/useThreadLists')
const { THREAD_GROUPS } = await import('../../src/core/org/thread-groups')
type Thread = import('../../web/src/api/org-threads').OrgThread

const at = '2026-12-06T09:00:00.000Z', NOW = Date.parse(at) + 60_000
const row = (id: string, more: Partial<Thread> = {}) => ({ id, title: id, state: 'answered', createdAt: at, updatedAt: at, messages: [], ...more }) as unknown as Thread
const BEANS = row('th-beans0000001'), PEAS = row('th-peas00000001')

describe('where the card stands', () => {
  const groups = (over: Record<string, Thread[]>) => ({ ...Object.fromEntries(THREAD_GROUPS.map((g) => [g, []])), ...over }) as Parameters<typeof holdWritten>[0]
  it.each(THREAD_GROUPS.flatMap((from) => THREAD_GROUPS.filter((to) => to !== from).map((to) => [from, to] as const)))('from %s its news says %s: it stays, with the news', (from, to) => {
    const news = { ...BEANS, state: 'working', reply: 'Up the fence.' } as unknown as Thread
    const was = placesIn(groups({ [from]: [PEAS, BEANS] }))
    const out = holdWritten(groups({ [from]: [PEAS], [to]: [news] }), was, [BEANS])
    expect(out[from]).toEqual([PEAS, news])
    expect(out[to]).toEqual([])
  })

  it('in the plain list its news leaves it among the open cards', () => {
    const open = (writing: string[]) => threadLists([PEAS, row(BEANS.id, { state: 'working' } as Partial<Thread>)], NOW, new Set(writing)).open.map((t) => t.id)
    expect(open([])).not.toContain(BEANS.id)
    expect(open([BEANS.id])).toContain(BEANS.id)
    expect(fs.readFileSync('web/src/components/org/OrgThreads.tsx', 'utf8')).toMatch(/useThreadLists\(all, now, tick, \[useLiveIdsKey\(true\), replied\.listed\]\.filter\(Boolean\)\.join\(' '\), replied\.below, /)
  })

  // Drawn in another list the card is a new field: the caret and the keys typed go with the old one.
  it('in the plain list one in progress keeps its place there, one of a task below told apart from this node\'s under the same id', () => {
    const below = { ...BEANS, owner: { task_id: 'mbelow01-0001', title: 'Fence' } } as unknown as Thread
    expect(repliedIn([BEANS], [PEAS, BEANS])).toEqual({ listed: '', below: BEANS.id })
    expect(repliedIn([BEANS], [PEAS])).toEqual({ listed: BEANS.id, below: '' })
    expect(repliedIn([BEANS], [below]), 'the other card of that id').toEqual({ listed: BEANS.id, below: '' })
    expect(repliedIn([], [PEAS])).toEqual({ listed: '', below: '' })
  })

  it('a refused send takes it to the list above only when its own state puts it there: one that was at work as he sent stays', () => {
    const open = (state: string) => threadLists([row(BEANS.id, { state } as Partial<Thread>)], NOW, new Set([BEANS.id]), new Set([BEANS.id]), new Set([BEANS.id])).open.map((t) => t.id)
    expect(open('working')).toEqual([])
    expect(open('needs')).toEqual([BEANS.id])
  })

  it('what waits is the card as last drawn, the answer he replies to on it; another task\'s card of that id is another card', () => {
    const answered = row(BEANS.id, { reply: 'Up the fence.' } as Partial<Thread>), shut = { ...answered, closed: { how: 'acked', at, by: 'node' } } as unknown as Thread
    expect(replyRows([shut], [BEANS], [answered], NOW)![0]).toMatchObject({ reply: 'Up the fence.' })
    expect(replyRows([shut], [BEANS], [answered], NOW)![0]!.closed).toBeUndefined()
    const below = { ...BEANS, owner: { task_id: 'task-beans' } } as unknown as Thread
    expect(replyRows([BEANS], [below], [BEANS, below], NOW)).toEqual([BEANS, below])
  })

  it('news that keeps its field is drawn; news that takes it waits', () => {
    const rows = (t: Thread | null) => replyRows(t ? [PEAS, t] : [PEAS], [BEANS], [PEAS, BEANS], NOW)!.find((t) => t.id === BEANS.id)
    const live = row(BEANS.id, { state: 'working', reply: 'Up the fence.' } as Partial<Thread>)
    expect(rows(live)).toBe(live)
    for (const gone of [
      { closed: { how: 'acked', at, by: 'node' } }, { snoozed: { until: '2026-12-09T09:00:00.000Z', at } },
    ]) expect(rows(row(BEANS.id, gone as unknown as Partial<Thread>)), JSON.stringify(gone)).toEqual({ ...BEANS, titled: undefined, description: undefined })
    expect(rows(null), 'gone from the rows').toBeTruthy()
    // Placed by the agent out of Pending triage.
    const fresh = row(BEANS.id, { state: 'working', forNow: at } as Partial<Thread>), placed = { ...fresh, replyAt: '2026-12-06T09:00:30.000Z' } as Thread
    expect(replyRows([placed], [fresh], [fresh], NOW)![0]!.replyAt).toBeUndefined()
    const all = [PEAS, live]
    expect(replyRows(all, [], all, NOW)).toBe(all)
  })
})

describe('when it is held', () => {
  let root: ReturnType<typeof createRoot>, held: readonly Thread[] = [], top: Thread[] = [], show: (list: Thread[], all: Thread[]) => Promise<void>, active: Element | null = null
  let List: (p: { list: Thread[]; all: Thread[]; seen?: () => void }) => ReturnType<typeof h>
  // The list's own marks of the cards he takes away (useOrgThreads.ts isLeft).
  const gone = new Set<string>(), hears = new Set<() => void>()
  let left = { isLeft: (id: string) => gone.has(id), subscribeLeft: (fn: () => void) => { hears.add(fn); return () => { hears.delete(fn) } } }
  const field = (id: string) => document.querySelector(`[data-thread-id="${id}"] textarea`) as HTMLTextAreaElement
  const fire = (el: Element, type: string) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true })) })
  const focus = async (el: Element | null) => { const was = active; active = el; if (was) await fire(was, 'focusout'); if (el) await fire(el, 'focusin') }
  const type = async (el: HTMLTextAreaElement, words: string) => { await fire(el, 'keydown'); el.value = words; await fire(el, 'input') }
  const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
  const ids = () => held.map((t) => t.id)
  beforeEach(async () => {
    vi.useFakeTimers()
    gone.clear()
    const { window, document } = parseHTML('<!doctype html><html><body><div id="r"></div></body></html>')
    active = null
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active ?? document.body })
    Object.assign(globalThis, { window: Object.assign(window, { setTimeout, clearTimeout, getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) }), document, IS_REACT_ACT_ENVIRONMENT: true })
    const ref = { current: null as HTMLElement | null }, place = { current: 1 }
    List = ({ list, all, seen }) => {
      held = useReplyHeld(ref, all, left)
      useLayoutEffect(() => { seen?.() })
      top = useReplyOnShow(ref, list, all, place, left)
      return h('div', { ref }, ...[BEANS, PEAS].map((t) => h('li', { key: t.id, 'data-testid': 'org-thread', 'data-thread-id': t.id }, h('textarea'), h('span', { className: 'thread-words' }, h('textarea')))))
    }
    root = createRoot(document.getElementById('r') as never)
    show = (list, all) => act(async () => { root.render(h(List, { list, all })) })
    await show([PEAS, BEANS], [PEAS, BEANS])
    // React loaded with no document here, so it hears input the old way.
    for (const f of Array.from(document.querySelectorAll('textarea'))) Object.assign(f, { attachEvent() {}, detachEvent() {} })
  })
  afterEach(async () => { await act(async () => { root.unmount() }); vi.useRealTimers() })

  it('from the caret in its field on, however long he thinks, until he leaves it', async () => {
    await focus(field(BEANS.id))
    expect(ids()).toEqual([BEANS.id])
    await pass(60_000)
    expect(ids()).toEqual([BEANS.id])
    await type(field(BEANS.id), 'Which fence')
    await pass(60_000)
    expect(ids()).toEqual([BEANS.id])
    await focus(null)
    expect(ids(), 'a key typed straight on still finds it').toEqual([BEANS.id])
    await pass(2_200)
    expect(ids()).toEqual([])
  })

  it('after a send it is let go, the caret in the empty field or not; a word typed on holds it again', async () => {
    const f = field(BEANS.id)
    await focus(f)
    await type(f, 'Which fence?')
    await fire(f, 'keydown')
    f.value = ''
    await pass(1_900)
    expect(ids()).toEqual([BEANS.id])
    await type(f, 'And')
    await pass(60_000)
    expect(ids()).toEqual([BEANS.id])
    await fire(f, 'keydown')
    f.value = ''
    await pass(2_200)
    expect(ids()).toEqual([])
  })

  it('his presses elsewhere never put its end off: each took the focus off something, and a card he was through with stood on', async () => {
    const f = field(BEANS.id)
    await focus(f)
    await type(f, 'Which fence?')
    await fire(f, 'keydown')
    f.value = ''
    await focus(null)
    const key = document.body.appendChild(document.createElement('button'))
    for (let i = 0; i < 3; i++) { await pass(700); await focus(key); await focus(null) }
    await pass(200)
    expect(ids()).toEqual([])
  })

  it('a send that takes the card away itself ends it at once: held on, the card was drawn back a frame later', async () => {
    const f = field(BEANS.id)
    await focus(f)
    await type(f, 'Which fence?')
    await fire(f, 'keydown')
    f.value = ''
    await act(async () => { gone.add(PEAS.id); hears.forEach((fn) => fn()) })
    expect(ids(), 'another card he took away').toEqual([BEANS.id])
    await act(async () => { gone.add(BEANS.id); hears.forEach((fn) => fn()) })
    expect(ids()).toEqual([])
  })

  it('another chat drawn in this list\'s place (its own marks) holds no card of the last one', async () => {
    await focus(field(BEANS.id))
    await focus(null)
    left = { ...left, isLeft: (id: string) => gone.has(id) }
    await show([PEAS, BEANS], [PEAS, BEANS])
    expect(ids()).toEqual([])
  })

  it('the card above a chat stays on show with its news, and goes once he left it', async () => {
    await focus(field(BEANS.id))
    await type(field(BEANS.id), 'Which fence')
    const news = { ...BEANS, state: 'working', reply: 'Up the fence.' } as unknown as Thread
    await show([PEAS], [PEAS, news])
    expect(top).toEqual([PEAS, news])
    await focus(null)
    await pass(2_200)
    expect(top).toEqual([PEAS])
  })

  it('an empty field keeps no change waiting: the closed card goes', async () => {
    await focus(field(BEANS.id))
    await pass(60_000)
    const shut = { ...BEANS, closed: { how: 'acked', at, by: 'node' } } as unknown as Thread
    await show([PEAS], [PEAS, shut])
    expect(ids()).toEqual([BEANS.id])
    await pass(2_200)
    expect(ids()).toEqual([])
  })

  it('his field gone with no word of it (its box answered elsewhere): the next read lets the card go', async () => {
    await focus(field(BEANS.id))
    await type(field(BEANS.id), 'Which')
    await pass(5_000)
    active = null
    await show([PEAS, BEANS], [PEAS, { ...BEANS }])
    await pass(2_200)
    expect(ids()).toEqual([])
  })

  // A sent reply's hold ends with Hide all: held for its remaining time, the card would leave late, as if the agent had moved it.
  it('his Hide all lets the card go in the same commit; words under his caret keep it', async () => {
    const f = field(BEANS.id)
    const drawn: string[] = []
    const news = { ...BEANS, state: 'working' } as unknown as Thread
    const clear = () => act(async () => { noteReleased([BEANS.id]); root.render(h(List, { list: [PEAS], all: [PEAS, { ...news }], seen: () => drawn.push(ids().join()) })) })
    await focus(f)
    await type(f, 'Which fence?')
    await fire(f, 'keydown')
    f.value = ''
    await clear()
    expect(drawn, 'sent, the field empty: no commit draws it held').toEqual([''])
    await type(f, 'And the gate')
    await clear()
    await pass(60_000)
    expect(ids(), 'he types on').toEqual([BEANS.id])
    await focus(null)
    await pass(2_200)
    expect(ids()).toEqual([])
  })

  it('reads that keep coming do not put it off', async () => {
    await focus(field(BEANS.id))
    await focus(null)
    for (let i = 0; i < 5; i++) { await pass(500); await show([PEAS, BEANS], [PEAS, { ...BEANS }]) }
    expect(ids()).toEqual([])
  })

  it('his title or Description being edited is its own hold, never a reply', async () => {
    const title = document.querySelector(`[data-thread-id="${BEANS.id}"] .thread-words textarea`) as HTMLTextAreaElement
    await focus(title)
    await type(title, 'Which fence')
    expect(ids()).toEqual([])
    expect(fs.readFileSync('web/src/components/org/thread-words-edit.tsx', 'utf8')).toMatch(/<span className="thread-words" /)
  })

  it('the caret in another card holds that one', async () => {
    await focus(field(BEANS.id))
    await focus(field(PEAS.id))
    expect(ids()).toEqual([PEAS.id])
    await pass(60_000)
    expect(ids()).toEqual([PEAS.id])
  })
})
