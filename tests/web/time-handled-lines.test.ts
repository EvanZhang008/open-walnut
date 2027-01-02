/**
 * By conversation on the lighter card folds what he is through with as the List does (web/src/components/org/time-handled.tsx;
 * since 2026-12-25 handled Requests are not left on show in grey): neighbours of one thread are one
 * line, a press opens it, and nothing he has not read, no question that waits and no words he began are ever in one. Drawn by the
 * list itself over threads of every shape, from a seed. Made-up orchard words.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

// Where a draft is kept: there before the page's modules read it.
vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  const g = globalThis as any; Object.defineProperty(g, 'Storage', { value: S, configurable: true, writable: true }); Object.defineProperty(g, 'localStorage', { value: new S(), configurable: true, writable: true }) })
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k], experimentOnAt: (k: string) => (flags[k] ? '2026-11-01T00:00:00.000Z' : undefined) }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
// He is in the middle of the list.
vi.mock('../../web/src/components/org/thread-news', async (orig) => ({ ...(await orig<Record<string, unknown>>()), atListTop: () => false }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { RouteShownSignalContext } = await import('../../web/src/contexts/RouteShownContext')
const { boxesIn, byConversation } = await import('../../web/src/components/org/thread-time-model')
const { handledRows, isHandled, heldIn, firstRows } = await import('../../web/src/components/org/time-handled')
const { needsHimIn } = await import('../../web/src/components/org/time-needs')
const { answerDraftKey, boxReplyDraftKey, cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { decidesAs, decisionOf } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { writeDraft } = await import('../../web/src/utils/drafts')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { groupThreads } = await import('../../src/core/org/thread-groups')
const { requestSwitches } = await import('../helpers/request-page')
const { MADE_UP_NOW: NOW, madeUpThread, seeded } = await import('../helpers/made-up-threads')
const { AckStaysStoreContext, NO_LIST } = await import('../../web/src/components/org/ack-stay-store')
const { ACK_STAY_MS, NO_STAYS, stayAcked, stayBoxes } = await import('../../web/src/components/org/ack-stay')
const { noteReleased } = await import('../../web/src/components/org/ack-stay-release')
const { useForHim } = await import('../../web/src/components/org/time-for-him')
type Conversation = import('../../web/src/components/org/thread-time-model').Conversation

const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_light_card', 'ask_threads']
const NOBODY = new Set<string>()
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
type Row = Record<string, unknown>
const serve = (t: object): any => ({ ...t, status5: status5Of(t as never, NOW) })

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>'), g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 0
  g.CSS = { escape: (x: string) => x }
  dom.window.Element.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 }) as DOMRect
  g.cancelAnimationFrame = () => {}
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
const shut = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } await new Promise((r) => { setTimeout(r, 0) }); document.body.innerHTML = '' }
beforeEach(() => { requestSwitches(true); for (const k of ON) flags[k] = true })
afterEach(async () => { await shut(); greyed = NO_STAYS; requestSwitches(false); localStorage.clear(); for (const k of Object.keys(flags)) delete flags[k] })
/** Told as he leaves the page the list is on, and as he is back. */
let shows: ((here: boolean) => void) | null = null
const signal = { shown: true, watch: (fn: (here: boolean) => void) => { shows = fn; return () => {} } }
/** The list's greyed cards. */
let greyed = NO_STAYS
const store = { ...NO_LIST, get: () => greyed }
async function draw(threads: readonly any[], anew = true): Promise<void> {
  if (anew) { await shut(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) }
  const state = { threads, error: null, update: async () => true, split: async () => true, heard: () => {}, failureOf: () => null }
  const node = createElement(ConversationList, { threads, root: { current: host }, handle: null, name: 'Orchard', shared: NOBODY, tasks: [], state, onFollowUp: () => {}, now: NOW, owner: undefined, toCard: () => {}, whole: () => null, onNeeds: () => {}, waiting: 0 } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(RouteShownSignalContext.Provider, { value: signal } as never, createElement(AckStaysStoreContext.Provider, { value: store } as never, node)))) })
}
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
const all = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)]
const lines = () => all('thread-time-handled-key').map((el) => text(el.querySelector('.thread-time-line-name')!))
const itemsOf = (threads: readonly any[]): Conversation[] => byConversation(threads, NOBODY, NOW, { everyAck: true, once: true, status: true, aside: true, decision: (x) => { const d = decisionOf(x, { owner: undefined, shared: NOBODY, oneCard: true, askThreads: true }); return { stored: d.stored, decides: decidesAs(d.kind) } } } as never)

it('neighbours of one thread share a line; every conversation stands once, in its order', () => {
  const random = seeded(5), pick = (n: number) => Math.floor(random() * n)
  for (let i = 0; i < 400; i++) {
    const list = Array.from({ length: pick(12) }, (_, k) => ({ id: `c${k}`, t: { id: `t${pick(3)}` }, b: pick(9) ? {} : null, read: pick(3) > 0 }) as unknown as Conversation), rows = handledRows(list, (c) => c.read)
    expect(rows.flatMap(heldIn)).toEqual(list)
    for (const [k, r] of rows.entries()) {
      if (isHandled(r)) { expect(r.list.length).toBeGreaterThan(1); expect(new Set(r.list.map((c) => c.t.id)).size).toBe(1); expect(r.list.every((c) => c.read && c.b)).toBe(true) }
      const next = rows[k + 1]
      if (next) { const a = heldIn(r).at(-1)!, b = heldIn(next)[0]!; expect(a.read && b.read && !!a.b && !!b.b && a.t.id === b.t.id, 'two lines that could be one').toBe(false) }
    }
    const n = pick(9), some = firstRows(rows, n).flatMap(heldIn)
    expect(some.length).toBeGreaterThanOrEqual(Math.min(n, list.length))
    expect(some).toEqual(list.slice(0, some.length))
  }
})

it('nothing that waits for him and no words he began are in a line, in threads of every shape', async () => {
  let waits = 0, wrote = 0
  // A batch as large as the list draws at once, so each one is on the page.
  for (let seed = 1; seed <= 60; seed++) {
    localStorage.clear()
    const random = seeded(seed), threads = Array.from({ length: 5 }, (_, i) => serve({ ...madeUpThread(random, i, seed % 2 === 0), letter: undefined, choice: undefined, id: `th-${String(seed * 100 + i).padStart(12, '0')}` })), list = itemsOf(threads)
    if (list.length > 20) continue
    // Words begun here and there: under an answer, in a box, on a whole thread.
    const begun = new Map<string, string>()
    for (const c of list) {
      if (random() > 0.2 || !c.b) continue
      const b = boxesIn(c).find((x) => x.messages.length && x.text)
      if (!b) continue
      const words = `Begun ${begun.size} on the ladder`, key = random() < 0.5 ? answerDraftKey(c.t.id, b, random() < 0.5 ? undefined : c.t.messages.flatMap((m) => m.replies ?? []).find((r) => r.at === b.at) as { id: string } | undefined) : boxReplyDraftKey(c.t.id, b.key)
      writeDraft(key, words); begun.set(words, c.id)
    }
    const whole = threads.filter((t) => random() < 0.15 && list.some((c) => c.t === t))
    for (const t of whole) writeDraft(cardDraftKey(t.id), 'About all of it')
    await draw(threads)
    const stands = (id: string) => host.querySelector(`[data-testid="thread-time-list"] [data-group="${id}"]`)
    for (const c of list) {
      if (!needsHimIn(c, false) && ![...begun.values()].includes(c.id)) continue
      waits++
      expect(stands(c.id), `${c.id} stands above the lines at the end`).toBeTruthy()
      expect(stands(c.id)!.classList.contains('is-line'), c.id).toBe(false)
    }
    // This page's stand-in keeps no field's words (the browser spec reads them): the field they are in is open, but under an answer behind
    // "1 earlier", whose own words are the Request card's to show (RequestCard.tsx).
    for (const id of begun.values()) { if (stands(id)!.querySelector('[data-testid="org-request-read"]')) continue; wrote++; expect(stands(id)!.querySelectorAll('textarea').length, id).toBeGreaterThan(0) }
    for (const t of whole) expect([...host.querySelectorAll(`[data-testid="thread-time-list"] [data-thread-id="${t.id}"]:not(.is-line)`)].length, `the words about the whole of ${t.id} stand`).toBeGreaterThan(0)
    for (const t of whole) expect(host.querySelectorAll(`[data-testid="thread-time-list"] [data-thread-id="${t.id}"] textarea`).length, t.id).toBeGreaterThan(0)
  }
  // More of the fields are behind a Request's one line since that holds all but what stands open (request-stands.ts).
  expect([waits > 200, wrote > 10], `${waits} ${wrote}`).toEqual([true, true])
})

const ACK = { how: 'ack', at: at(3) }
const asked = (n: number, title: string, words: string, more: Row = {}) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(90 - n * 5), text: `Please ${title.toLowerCase()}.`, asks: title, via: 'chat', by: 'human', readsNothing: true, req: n, round: 'A', replies: [{ name: `A${n}`, id: `rp-0a1b2c3d4e0${n}`, at: at(88 - n * 5), filedAt: at(88 - n * 5), kind: 'answer', text: words, from: 'answer', placed: true, ...more }] })
const orchard = (unread: readonly number[]) => serve({ id: 'th-0a1b2c3d6e01', title: 'Orchard', titled: true, state: 'answered', createdAt: at(200), updatedAt: at(2), messages: [[1, 'Prune the pears', 'The pears are pruned.'], [2, 'Tie the wires', 'The wires are tied.'], [3, 'Turn the compost', 'It is turned.'], [4, 'Oil the ladder', 'It is oiled.']].map(([n, t, w]) => asked(n as number, t as string, w as string, unread.includes(n as number) ? {} : { acted: ACK })) })

it('three handled Requests of a thread are one line, which opens to a line each, and each of those whole', async () => {
  await draw([orchard([4])])
  expect(all('thread-time-item').map((el) => el.querySelector('[data-testid="org-request-asks"]')!.textContent)).toEqual(['Oil the ladder'])
  await click(all('thread-time-rest-done')[0]!)
  expect(lines()).toEqual(['Acknowledged'])
  expect(text(all('thread-time-handled')[0]!)).toContain('Orchard')
  expect(all('thread-time-line')).toEqual([])
  await click(all('thread-time-handled-key')[0]!)
  expect(all('thread-time-line').map((el) => text(el.querySelector('.wn-disclosure-label')!))).toEqual(['Request 3 Turn the compost', 'Request 2 Tie the wires', 'Request 1 Prune the pears'])
  await click(all('thread-time-line')[1]!)
  expect(host.textContent).toContain('The wires are tied.')
  expect(lines()).toEqual(['Acknowledged'])
  await click(all('thread-time-handled-key')[0]!)
  expect([all('thread-time-line').length, host.textContent!.includes('The wires are tied.')]).toEqual([0, false])
})

it('one of them put back with no act of his: their line says "Earlier"', async () => {
  const t = orchard([4]), of = (putBack: Row) => ({ ...t, status5: { ...t.status5, putBack } })
  await draw([of({ [t.messages[1].replies[0].id]: true })])
  await click(all('thread-time-rest-done')[0]!)
  expect(lines()).toEqual(['Earlier'])
})

it('those he handles while he looks stay whole where they are, and are one line there once he left and is back', async () => {
  await draw([orchard([2, 3, 4])])
  await draw([orchard([4])], false)
  expect(all('thread-time-item').map((el) => el.classList.contains('is-line'))).toEqual([false, false, false])
  expect(host.textContent).toContain('It is turned.')
  expect(lines()).toEqual([])
  await act(async () => { shows!(false) })
  await act(async () => { shows!(true) })
  expect(all('thread-time-item').map((el) => el.querySelector('[data-testid="org-request-asks"]')!.textContent)).toEqual(['Oil the ladder'])
  expect(lines()).toEqual(['Acknowledged'])
  expect(host.querySelector('[data-testid="thread-time-list"] > li:last-child')!.getAttribute('data-testid'), 'where they stood').toBe('thread-time-handled')
  expect(all('thread-time-rest-done').map(text)).toEqual(['Done\u00b71'])
})

it('on the card of before each keeps a line of its own', async () => {
  flags.threads_light_card = false
  await draw([orchard([4])])
  await click(all('thread-time-rest')[0]!)
  expect([all('thread-time-handled').length, all('thread-time-line').length]).toEqual([0, 3])
})

it('a line of handled ones says "Acknowledged" and no number, whatever stands behind it', async () => {
  const ask = 'Larch or oak?', chosen = (n: number) => asked(n, 'Choose the wood', 'Larch is cheaper.', { kind: 'ask', from: 'ask', ask, askId: 'wood', options: ['Larch', 'Oak'], acted: { how: 'choice', at: at(3), pick: { id: 'a', label: 'Larch' } } })
  const words = (n: number, text: string, more: Row) => { const { asks: _asks, ...m } = asked(n, 'x', 'Good to hear.', { acted: ACK, ...more }); return { ...m, text } }
  const plain = (n: number) => asked(n, `Job ${n}`, `Job ${n} is done.`, { acted: ACK })
  const thread = (more: Row, ...messages: Row[]) => serve({ id: 'th-0a1b2c3d6e21', title: 'Orchard', titled: true, state: 'answered', createdAt: at(200), updatedAt: at(2), messages, ...more })
  const post = { opener: { id: 'rp-0a1b2c3d4ef1', text: 'The beds are dug.', at: at(150), from: 'node', by: 'agent', req: 9, round: 'A', replies: [{ name: 'A1', at: at(150), filedAt: at(150), kind: 'update', text: 'The beds are dug.', from: 'opener', acted: ACK }] } }
  const SHAPES: Array<[string, any]> = [
    ['two answers', thread({}, plain(1), plain(2))],
    ['a choice he made', thread({}, plain(1), chosen(2))],
    ['a Request that begins with words that ask nothing', thread({}, plain(1), { ...words(2, 'Thanks for that.', {}), req: 2, asksNothing: true }, { ...asked(3, 'Mix the mortar', 'It is mixed.', { acted: ACK }), req: 2 })],
    ['the first post beside a Request', thread(post, plain(1))],
    ['words of his on a card with no Request', thread({}, words(1, 'The frost is over.', {}), words(2, 'It rained at last.', {}))],
  ]
  for (const [name, t] of SHAPES) {
    await draw([t])
    await click(all('thread-time-rest-done')[0]!)
    expect(lines(), name).toEqual(['Acknowledged'])
    expect(all('thread-time-handled')[0]!.textContent, name).not.toMatch(/handled|Request/)
    await click(all('thread-time-handled-key')[0]!)
    expect(all('thread-time-line').length, `${name}: a line each`).toBe(2)
  }
})

it('what waits in a thread he, or its agent, put aside stands under "Snoozed" as in the List, never under "WIP"', async () => {
  const put = { snoozed: { until: '2099-01-01T00:00:00.000Z', at: at(2) } }
  const one = (id: string, more: Row, messages: Row[]) => serve({ id, title: id.slice(-2), titled: true, state: 'answered', createdAt: at(200), updatedAt: at(2), messages, ...more })
  const threads = [
    one('th-0a1b2c3d6e11', { state: 'working' }, [asked(1, 'Prune the pears', 'The pears are pruned.', put)]),
    one('th-0a1b2c3d6e12', {}, [asked(2, 'Tie the wires', 'The wires are tied.', put)]),
    one('th-0a1b2c3d6e13', { state: 'pending' }, [{ ...asked(3, 'Turn the compost', ''), replies: [] }]),
    one('th-0a1b2c3d6e14', { state: 'working' }, [{ ...asked(4, 'Oil the ladder', ''), replies: [] }]),
    one('th-0a1b2c3d6e15', { state: 'working', ...put }, [{ ...asked(5, 'Dig the pond', ''), replies: [] }]),
  ]
  const groups = groupThreads(threads, NOW), idsIn = (g: 'working' | 'waiting') => groups[g].map((t) => t.id).sort()
  expect([idsIn('working').length > 0, idsIn('waiting').length > 1], JSON.stringify([idsIn('working'), idsIn('waiting')])).toEqual([true, true])
  for (const [line, g] of [['wip', 'working'], ['wait', 'waiting']] as const) {
    await draw(threads)
    await click(all(`thread-time-rest-${line}`)[0]!)
    expect([...new Set([...host.querySelectorAll('[data-testid="thread-time-list-rest"] [data-thread-id]')].map((el) => el.getAttribute('data-thread-id')))].sort(), line).toEqual(idsIn(g))
  }
})

/** The items of the orchard, by their Request, and whether each is its line. */
const drawnAs = () => Object.fromEntries([...host.querySelectorAll('[data-testid="thread-time-item"]')].map((el) => [/Oil the ladder|Turn the compost|Tie the wires|Prune the pears/.exec(text(el))![0], el.classList.contains('is-line')]))
const ORCHARD = 'th-0a1b2c3d6e01'
/** The list as its clock lets go (stay-minute.ts): told first, then the greyed set and the rows as the server has them in one draw. */
const minuteOver = async (live: any[], ids: string[], boxes: Array<[string, string]> = [], still = true) => { await act(async () => { noteReleased(ids, boxes, { still }) }); greyed = NO_STAYS; await draw(live, false) }
const greys = async (unread: readonly number[], m: typeof greyed) => { await draw([orchard(unread)]); greyed = m; await draw([orchard(unread)], false) }

it('By conversation an item greyed whole is its line as its minute is over, and never before', async () => {
  await greys([2, 3, 4], stayAcked(NO_STAYS, orchard([2, 3, 4]), NOW))
  expect(drawnAs()).toEqual({ 'Oil the ladder': false, 'Turn the compost': false, 'Tie the wires': false })
  await minuteOver([orchard([])], [ORCHARD])
  expect([drawnAs(), lines()]).toEqual([{}, ['Acknowledged']])
  expect(ACK_STAY_MS).toBe(60_000)
})

it('of a card that stays, only what that minute was of: not one still unread, nor what news came on, nor another thread\'s', async () => {
  const b = itemsOf([orchard([3, 4])]).find((c) => c.title === 'Turn the compost')!.b!.ack!
  await greys([3, 4], stayBoxes(NO_STAYS, orchard([3, 4]), [b.id], NOW))
  await minuteOver([orchard([4])], [], [[ORCHARD, b.id]])
  expect(drawnAs()).toEqual({ 'Oil the ladder': false, 'Turn the compost': true })
  // News on one of them in the read that comes with it: drawn whole.
  greyed = NO_STAYS
  await greys([2, 3], stayAcked(NO_STAYS, orchard([2, 3]), NOW))
  await minuteOver([orchard([3])], [ORCHARD])
  expect(drawnAs()['Turn the compost']).toBe(false)
  // Another thread's minute, or a list that let go with no minute over, folds nothing here.
  for (const [ids, still] of [[['th-0a1b2c3d6e99'], true], [[ORCHARD], false]] as const) {
    greyed = NO_STAYS
    await greys([3, 4], stayAcked(NO_STAYS, orchard([3, 4]), NOW))
    await minuteOver([orchard([])], [...ids], [], still)
    expect(drawnAs(), `${ids} ${still}`).toEqual({ 'Oil the ladder': false, 'Turn the compost': false })
  }
})

it('one he opened from its line stays open through it', async () => {
  await draw([orchard([3])])
  await click(all('thread-time-rest-done')[0]!)
  await click(all('thread-time-handled-key')[0]!)
  await click(all('thread-time-line').find((el) => text(el).includes('Tie the wires'))!)
  greyed = stayAcked(NO_STAYS, orchard([3]), NOW)
  await draw([orchard([3])], false)
  await minuteOver([orchard([])], [ORCHARD])
  expect(drawnAs()).toMatchObject({ 'Tie the wires': false, 'Turn the compost': true })
})

it('By thread a card goes under the line at the end as its minute is over, and stays with something left for him', async () => {
  await shut()
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
  let forHim = new Set(['a', 'b', 'c']), seen: { top: string[]; rest: string[] } = { top: [], rest: [] }
  const List = () => { const { top, rest } = useForHim('Orchard/thread', 0, ['a', 'b', 'c'], (x) => x, (x) => forHim.has(x)); seen = { top, rest }; return null }
  const again = () => act(async () => { root!.render(createElement(List)) })
  await again()
  forHim = new Set(['c'])
  await again()
  expect(seen, 'handled while he looks: where they are').toEqual({ top: ['a', 'b', 'c'], rest: [] })
  await act(async () => { noteReleased(['a', 'c'], [], { still: true }) })
  await again()
  expect(seen).toEqual({ top: ['b', 'c'], rest: ['a'] })
})
