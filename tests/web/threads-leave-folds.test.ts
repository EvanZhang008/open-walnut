/**
 * What he is done with folds as he leaves the page and stands so as he comes back, whenever the server answers his press: a
 * Request joins the line of those handled beside it while its card still asks him something, and a card with nothing left for
 * him is one line under Done, its Requests one line once he opens it there. The list's real store, its greys and its cards,
 * with real React on a DOM (linkedom); he leaves as the window is hidden, one of the two ways fold-as-he-leaves.ts hears of
 * (the other, another page of Walnut over Home, is the browser's: this DOM tells no change of a class). The server is
 * this file's: it files his act when the test lets it. Where a row stands on the screen is the browser's to show
 * (tests/e2e/browser/request-response-card.spec.ts). Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread, OrgThreadPatch } from '../../web/src/api/org-threads'
import { experimentalEnabled } from '../../src/core/experimental'
import { status5Of } from '../../src/core/org/thread-status5'
import { requestSwitches } from '../helpers/request-page'
import { click, installPanelDom, reactProps } from './helpers/panel-dom'

/** The switches the page has in the browser's member of this test (request-response-card.spec.ts): the ones each in its own right, the rest by the first. */
const REQUESTS = Object.fromEntries(`
  every_experiment sessions_attach_read_on threads_ack_stays threads_box_input threads_card_boxes threads_card_check threads_card_stream
  threads_close_motion threads_close_settled threads_done_group threads_feed_stable threads_fold_by_state threads_hand_quoted threads_layers
  threads_layers_auto threads_line_words_current threads_modes threads_one_card threads_one_matter threads_pop_up threads_reply_is_card
  threads_reply_tag threads_sqlite threads_cards_tree threads_conversation_status threads_requests threads_holding_ack threads_leave_at_once
  threads_keys_below threads_time_view threads_choice_reads_box threads_request_response`.trim().split(/\s+/).map((f) => [f, true]))
/** The older looks (grey-opens-fold-after-reload.spec.ts): boxes with Load earlier, and a card with its whole Conversation. */
const OLDER = Object.fromEntries('sessions_attach_read_on threads_ack_stays threads_box_input threads_card_boxes threads_done_group threads_one_card threads_one_matter threads_reply_is_card threads_reply_tag hidden_page_rests brief_off'.split(' ').map((f) => [f, true]))
const PLAIN = { ...OLDER, threads_card_boxes: false, threads_reply_is_card: false }
const flags: Record<string, boolean> = {}
const server = vi.hoisted(() => ({ list: [] as unknown[], holds: false, waiting: [] as Array<() => void>, readsWait: false, reads: [] as Array<() => void>, changed: new Set<(d: unknown) => void>() }))
const fresh = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
/** Each thread as the server serves it, with the status it works out. */
const served = (t: OrgThread): OrgThread => fresh({ ...t, status5: status5Of(t as never, Date.now()) }) as OrgThread
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: async () => { if (server.readsWait) await new Promise<void>((done) => { server.reads.push(done) }); return (await import('../../src/core/org/thread-order')).sortedThreads(server.list as never).map((t) => served(t as never)) },
  forgetHeldThreads: () => undefined,
  fetchOrgThread: async (_node: string, id: string) => { const t = (server.list as OrgThread[]).find((x) => x.id === id); return t ? served(t) : null },
  patchOrgThread: async (_node: string, id: string, patch: OrgThreadPatch) => {
    if (server.holds) await new Promise<void>((done) => { server.waiting.push(done) })
    const { optimistic } = await import('../../web/src/components/org/thread-drawn-now')
    const rows = server.list as OrgThread[]
    server.list = rows.map((t) => (t.id === id ? optimistic(t, patch, rows) : t))
    return { thread: served((server.list as OrgThread[]).find((t) => t.id === id)!) }
  },
  replyOnOrgThread: async (_node: string, id: string) => ({ thread: served((server.list as OrgThread[]).find((t) => t.id === id)!) }),
  splitOrgThread: async () => undefined,
  fetchWatchedBelow: async () => [],
}))
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  return {
    useEvent: (name: string, fn: (d: unknown) => void) => {
      const now = useRef(fn)
      now.current = fn
      useEffect(() => {
        if (name !== 'org-threads:changed') return undefined
        const hear = (d: unknown) => now.current(d)
        server.changed.add(hear)
        return () => { server.changed.delete(hear) }
      }, [name])
    },
    useWebSocket: () => ({}),
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const AT = Date.parse('2026-12-10T12:00:05.000Z')
installPanelDom()
// No layout here: everything on the page has a size, as what he sees has, a card drawn anew in another group too.
;(Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = function (this: Element) { return this.isConnected ? [this.getBoundingClientRect()] : [] }
// What a list let go is remembered for two seconds of this clock: each test starts past them.
const clock = performance.now.bind(performance)
let past = 0
performance.now = () => clock() + past
vi.useFakeTimers({ now: AT, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
;(globalThis as unknown as Record<string, unknown>).fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })

const { act, createElement: h } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')

const NODE = 'task-garden-node'
const OWNER = { id: NODE, title: 'Garden', status: 'todo', phase: 'IN_PROGRESS', session_id: 'sess-garden-1' }
const at = (minAgo: number) => new Date(AT - minAgo * 60_000).toISOString()

/** Request `n` of thread `k`, answered; `read`: he acknowledged that answer. */
const asked = (k: number, n: number, minAgo: number, text: string, answer: string, read = false) => ({
  id: `tm-0c0000000${k}0${n}`, at: at(minAgo), text, via: 'chat', req: n, round: 'A', readsNothing: true, asks: `Matter ${n}`, ...(read ? { readAt: at(minAgo - 5) } : {}),
  answer: { text: answer, at: at(minAgo - 4), part: true },
  replies: [{ name: 'A1', id: `rp-0c0000000${k}0${n}`, at: at(minAgo - 4), filedAt: at(minAgo - 4), kind: 'answer', text: answer, from: 'answer', placed: true, ...(read ? { acted: { how: 'ack', at: at(minAgo - 5) } } : {}) }],
})
const thread = (k: number, title: string, messages: object[], more: object = {}): OrgThread => ({ id: `th-0c0000000${k}00`, title, titled: true, state: 'answered', createdAt: at(6000), updatedAt: at(20 + k), messages, ...more }) as unknown as OrgThread
const TRAYS = 'Two of us, twelve trays each.'
const three = (k: number, title: string) => thread(k, title, [
  asked(k, 1, 6000, 'When do the seedlings go out?', 'On Saturday morning, after the last cold night.', true),
  asked(k, 2, 150, 'And the peppers?', 'A week later, they want warmer soil.', true),
  asked(k, 3, 40, 'Who carries the trays?', TRAYS),
])
const SEEDLINGS = three(1, 'Moving the seedlings'), WRITES = three(2, 'Moving the peppers')
/** The same with a fourth he has not read: the card stays where it is. */
const FOURTH = thread(6, 'Moving the leeks', [...(three(6, '') as unknown as { messages: object[] }).messages, asked(6, 4, 30, 'Is there a second cart?', 'The neighbour lends one.')])
/** One answer, greyed whole by his press. */
const NET = thread(3, 'The torn net', [asked(3, 1, 60, 'Is the net mended?', 'It is, with a double knot.')])
const ASK = { ask: 'Which shade do we put up?', askId: 'ak-0a1b2c3d01' }, POTS = 'Both stand in pots at the nursery.'
const SHADE = thread(4, 'Shade for the ferns', [{
  id: 'tm-0c0000000401', at: at(60), text: 'What shade do the ferns get?', via: 'chat', req: 1, round: 'A', readsNothing: true,
  replies: [{ name: 'A1', id: 'rp-0c0000000401', at: at(20), filedAt: at(20), kind: 'ask', text: POTS, from: 'ask', placed: true, ...ASK, options: ['A new net', 'Hurdles'] }],
}], { state: 'needs', ...ASK, needsAt: at(20), options: [{ label: 'A new net' }, { label: 'Hurdles' }], reply: POTS, replyAt: at(20) })

/** One he is through with, so its group stands on the page from the start: what he is done with goes there as he leaves. */
const BEDS = thread(5, 'The raised beds', [asked(5, 1, 300, 'Are the beds filled?', 'To the brim.', true)], { closed: { how: 'acked', at: at(290), by: 'human' } })

/** His pick on SHADE's decision, filed as the server files it: the decision is answered, his words stand on the thread, and the task works on. */
const picks = async () => {
  const when = new Date().toISOString()
  server.list = (server.list as Array<Record<string, any>>).map((t) => {
    if (t.id !== SHADE.id) return t
    const { ask: _a, askId: _i, needsAt: _n, options: _o, ...rest } = t
    const [first] = t.messages
    return { ...rest, state: 'working', updatedAt: when, messages: [{ ...first, replies: [{ ...first.replies[0], acted: { how: 'choice', at: when, choice: 'A new net' } }] }, { id: 'tm-0c0000000402', at: when, text: 'A new net', via: 'chat', readsNothing: true, decision: { ask: ASK.ask, choice: 'A new net', options: t.options, at: at(20) } }] }
  })
  return true
}

function Pane() {
  const state = useOrgThreads(NODE, true)
  return h(OrgThreads, { name: 'Garden', owner: OWNER as never, state, onFollowUp: picks, place: 'threads-only', now: Date.now() } as never)
}
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const settle = async (ms = 1_000) => { for (let i = 0; i < 5; i++) { await vi.advanceTimersByTimeAsync(ms / 5); await new Promise<void>((done) => setImmediate(done)) } }
const step = async (what: () => void = () => {}, ms?: number) => { await act(async () => { what(); await settle(ms) }) }
const card = (t: OrgThread) => host.querySelector(`[data-testid="org-thread"][data-thread-id="${t.id}"]`) as HTMLElement
/** Each line of handled Requests on it, as it reads, and which Requests stand by themselves. */
const drawn = (t: OrgThread) => ({ lines: [...card(t).querySelectorAll('[data-testid="org-request-fold"]')].map((x) => x.textContent), alone: [...card(t).querySelectorAll('[data-request]')].map((x) => x.getAttribute('data-n')) })
const ackKey = (t: OrgThread) => card(t).querySelector('[data-request][data-n="3"] button.org-thread-entry-ack:not([disabled])')!
const answers = async () => { server.holds = false; await step(() => { for (const go of server.waiting.splice(0)) go() }) }

/** The window goes from his sight, or comes back. */
const turn = (to: 'hidden' | 'visible') => step(() => {
  Object.defineProperty(document, 'visibilityState', { value: to, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})

const opensGroups = async () => { for (const shut of host.querySelectorAll('[data-testid="org-thread-group-head"][aria-expanded="false"]')) await step(() => click(shut)) }

/** The page as he comes to it, in the look `on` switches. */
async function opensPage(on: Record<string, boolean>, list: readonly OrgThread[]): Promise<void> {
  if (root) await act(async () => { root!.unmount(); await settle() })
  for (const k of Object.keys(flags)) delete flags[k]
  Object.assign(flags, on)
  resetOrgThreadsForTest()
  Object.assign(server, { list: fresh(list), holds: false, waiting: [], readsWait: false, reads: [] })
  document.body.innerHTML = ''
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await step(() => root!.render(h(MemoryRouter, null, h(Pane))))
  await step(() => {}, 3_000)
  await opensGroups()
}
beforeEach(async () => {
  requestSwitches(true)
  await opensPage(REQUESTS, [SEEDLINGS, WRITES, NET, SHADE, BEDS, FOURTH])
})
afterEach(async () => {
  await answers()
  await act(async () => { root!.unmount(); await settle() })
  root = null
  document.body.innerHTML = ''
  requestSwitches(false)
  vi.setSystemTime(AT)
  past += 10_000
})
afterAll(() => { performance.now = clock; vi.useRealTimers() })

/** What he did on the card before his press: the line of the two opened, one of them read, all of it shown and folded again. */
async function looksAround(t: OrgThread): Promise<void> {
  for (const sel of ['[data-testid="org-request-read"]', '[data-request][data-n="1"] [data-testid="org-thread-box-line"]', '[data-request][data-n="1"] [data-testid="org-thread-box-less"]', '[data-testid="org-request-all"]', '[data-testid="org-request-all"]']) await step(() => click(card(t).querySelector(sel)!))
}
const WHEN = ['before he leaves', 'while he is away', 'after he is back'] as const
/** His press on Request 3 of `t`, then away and back, the server answering `when`. */
async function acksAndLeaves(t: OrgThread, when: (typeof WHEN)[number]): Promise<void> {
  server.holds = when !== 'before he leaves'
  const was = drawn(t)
  await step(() => click(ackKey(t)))
  expect(drawn(t), 'nothing folds while he looks').toEqual(was)
  await turn('hidden')
  if (when === 'while he is away') await answers()
  await turn('visible')
  if (when !== 'after he is back') return
  const back = drawn(t)
  await answers()
  expect(drawn(t), 'nor as the answer comes under his eyes').toEqual(back)
  await turn('hidden')
  await turn('visible')
}

describe.each(WHEN)('he acknowledges the third Request, leaves and comes back, the server answering %s', (when) => {
  it.each([['as he found the card', false], ['after he opened and folded its lines', true]] as const)('another of the card asks him still: the three are one line, %s', async (_name, looks) => {
    if (looks) await looksAround(FOURTH)
    await acksAndLeaves(FOURTH, when)
    expect(drawn(FOURTH)).toEqual({ lines: ['AcknowledgedRequests 1 to 3'], alone: ['4'] })
  })

  it('nothing of the card asks him: it is one line under Done, and opened there the three are one line', async () => {
    await looksAround(SEEDLINGS)
    await acksAndLeaves(SEEDLINGS, when)
    expect(card(SEEDLINGS).getAttribute('data-group')).toBe('done')
    expect(card(SEEDLINGS).querySelector('[data-testid="org-thread-boxes"]'), 'the card is its one line').toBeNull()
    await step(() => click(card(SEEDLINGS).querySelector('[data-testid="org-thread-show"]')!))
    expect(drawn(SEEDLINGS)).toEqual({ lines: ['AcknowledgedRequests 1 to 3'], alone: [] })
  })
})

// What each of these did since what he acknowledged goes as he leaves (2026-12-29).
describe('the others of the page, as he leaves and comes back', () => {
  it('a card greyed whole is one line under Done', async () => {
    await step(() => click(card(NET).querySelector('button.org-thread-entry-ack:not([disabled])')!))
    expect(card(NET).textContent, 'whole while he looks').toContain('It is, with a double knot.')
    await turn('hidden')
    await turn('visible')
    expect(card(NET).getAttribute('data-group')).toBe('done')
    expect(card(NET).querySelector('[data-testid="org-thread-boxes"]')).toBeNull()
  })

  it('a decision he answered a moment ago shows its options no more', async () => {
    const options = () => card(SHADE).querySelectorAll('[data-testid="org-answer-option"]').length
    await step(() => click(card(SHADE).querySelector('[data-testid="org-answer-option"]')!))
    expect(options(), 'as they were while he looks').toBe(2)
    await turn('hidden')
    await turn('visible')
    // The task works on it: the card is in that group, shut till he opens it.
    await opensGroups()
    expect(card(SHADE), 'it is still on the page').toBeTruthy()
    expect(options()).toBe(0)
  })

  it('a card with his unsent words in it stays open, his field the same one with his words', async () => {
    await step(() => click(ackKey(WRITES)))
    await step(() => click(card(WRITES).querySelector('[data-request][data-n="3"] [data-testid="org-thread-box-reply"] [role="textbox"]')!))
    const field = card(WRITES).querySelector('[data-request][data-n="3"] textarea') as HTMLTextAreaElement
    field.value = 'And the far row'
    await step(() => (reactProps(field).onChange as (e: unknown) => void)({ target: field, currentTarget: field }))
    await turn('hidden')
    await turn('visible')
    expect(card(WRITES).querySelector('[data-request][data-n="3"] textarea')).toBe(field)
    expect(field.value).toBe('And the far row')
  })
})

/** Answer `n` of `t` is acknowledged on his phone: the server has it, and tells the page. */
const onHisPhone = async (t: OrgThread, ...numbers: number[]) => {
  const { optimistic } = await import('../../web/src/components/org/thread-drawn-now')
  await step(() => {
    const rows = server.list as OrgThread[]
    server.list = rows.map((x) => (x.id === t.id ? optimistic(x, { ack_answers: numbers.flatMap((n) => { const m = x.messages[n - 1] as unknown as { id: string; answer: { at: string; text: string } }; return [{ id: `#${n} A1`, at: m.answer.at, words: m.answer.text }, { id: m.id, at: m.answer.at }] }) } as never, rows) : x))
    for (const hear of [...server.changed]) hear({ taskId: NODE })
  })
}
const readsCome = async () => { server.readsWait = false; await step(() => { for (const go of server.reads.splice(0)) go() }) }

// A hidden page reads nothing until it is shown, so an acknowledgement made on another device folds only with the first read after that.
describe('handled on his phone while the window is hidden', () => {
  const JOINED = { lines: ['AcknowledgedRequests 1 to 3'], alone: ['4'] }
  it('the first read after he is back folds it', async () => {
    await turn('hidden')
    await onHisPhone(FOURTH, 3)
    await step(() => {}, 3_000)
    await turn('visible')
    expect(drawn(FOURTH)).toEqual(JOINED)
  })

  it('a card with nothing left for him goes under Done', async () => {
    await turn('hidden')
    await onHisPhone(SEEDLINGS, 3)
    await turn('visible')
    expect(card(SEEDLINGS).getAttribute('data-group')).toBe('done')
    expect(card(SEEDLINGS).querySelector('[data-testid="org-thread-boxes"]')).toBeNull()
  })

  it('what a later read says is handled stands as it stood: he looks', async () => {
    await turn('hidden')
    await onHisPhone(FOURTH, 3)
    await turn('visible')
    await onHisPhone(FOURTH, 4)
    expect(drawn(FOURTH)).toEqual(JOINED)
  })

  it('a first read long after he is back folds nothing', async () => {
    await turn('hidden')
    await turn('visible')
    await step(() => {}, 20_000)
    await onHisPhone(FOURTH, 3)
    expect(drawn(FOURTH)).toEqual({ lines: ['AcknowledgedRequests 1 to 2'], alone: ['3', '4'] })
  })

  it('a first read that is slow to come finds him reading, and folds nothing', async () => {
    await turn('hidden')
    server.readsWait = true
    await onHisPhone(FOURTH, 3)
    await turn('visible')
    await step(() => {}, 4_000)
    const stood = drawn(FOURTH)
    await readsCome()
    expect(drawn(FOURTH)).toEqual({ lines: ['AcknowledgedRequests 1 to 2'], alone: ['3', '4'] })
    expect(stood.alone).toEqual(['3', '4'])
  })

  it('a card he pressed in before that read came keeps what he opened', async () => {
    await turn('hidden')
    server.readsWait = true
    await onHisPhone(FOURTH, 3)
    await turn('visible')
    const line = card(FOURTH).querySelector('[data-testid="org-request-read"]')!
    await step(() => { line.dispatchEvent(new Event('pointerdown', { bubbles: true })); click(line) })
    const opened = drawn(FOURTH)
    expect(opened.alone).toEqual(['1', '2', '3', '4'])
    await readsCome()
    expect(drawn(FOURTH)).toEqual(opened)
  })
})

// A card opened by hand must not stay open for that reason alone: with all of it handled, it folds as the tab is hidden and shown.
describe('what he opened by hand, all of it handled, as the window is hidden and shown', () => {
  const watched = { watched: { at: at(299), by: 'human' } }
  const handled = (k: number, title: string, more: object = {}) => thread(k, title, [asked(k, 1, 90, 'Is the hose in?', 'The hose is in.', true), asked(k, 2, 80, 'Is the tap shut?', 'The tap is shut.', true)], more)
  const unread = (k: number, title: string, more: object = {}) => thread(k, title, [asked(k, 1, 90, 'Is the hose in?', 'The hose is in.', true), asked(k, 2, 80, 'Is the tap shut?', 'The tap is shut.')], more)
  const waits = (k: number, title: string) => { const t = handled(k, title) as unknown as { messages: object[] }; return { ...t, state: 'working', messages: [...t.messages, { id: `tm-0c0000000${k}09`, at: at(5), text: 'And the gate?', via: 'chat', req: 3, round: 'A', asks: 'The gate' }] } as unknown as OrgThread }
  const copy = (t: OrgThread) => host.querySelector(`[data-testid="org-thread"][data-copy="watching"][data-thread-id="${t.id}"]`) as HTMLElement
  const own = (t: OrgThread) => host.querySelector(`[data-testid="org-thread"][data-thread-id="${t.id}"]:not([data-copy])`) as HTMLElement
  const away = async () => { await turn('hidden'); await step(() => {}, 3_000); await turn('visible'); await opensGroups() }
  const openCopy = (t: OrgThread) => copy(t).getAttribute('data-folded') !== 'true'
  const history = (t: OrgThread) => own(t).querySelector('[data-testid="org-thread-history"]') as HTMLElement
  const openHistory = (t: OrgThread) => history(t).getAttribute('aria-expanded') === 'true'

  it.each([['Requests', REQUESTS], ['boxes', OLDER], ['no boxes', PLAIN]] as const)('a Watching row opened into its card folds, and one with something for him stays: %s', async (_name, on) => {
    const done = handled(1, 'The hose', watched), news = unread(2, 'The tap', watched)
    await opensPage(on, [done, news])
    for (const t of [done, news]) { await step(() => click(copy(t).querySelector('[data-testid="org-thread-head"]')!)); expect(openCopy(t), 'he opened it').toBe(true) }
    await away()
    expect(openCopy(done), 'all of it handled').toBe(false)
    expect(openCopy(news), 'something for him in it').toBe(true)
  })

  it('the boxes behind Load earlier fold', async () => {
    const t = unread(1, 'The hose')
    await opensPage(OLDER, [t])
    await step(() => click(history(t)))
    expect(openHistory(t), 'he opened it').toBe(true)
    await away()
    expect(openHistory(t)).toBe(false)
    expect(own(t).textContent, 'what he has not read stands').toContain('The tap is shut.')
  })

  it('the whole Conversation folds, but for one that holds a message that waits', async () => {
    // What he has not read stands on the card itself, so the conversation of `news` holds what he is done with alone.
    const done = handled(1, 'The hose'), news = unread(2, 'The tap'), asks = waits(3, 'The gate')
    await opensPage(PLAIN, [done, news, asks])
    for (const t of [done, asks]) await step(() => click(own(t).querySelector('[data-testid="org-thread-show"]')!))
    for (const t of [done, news, asks]) { await step(() => click(history(t))); expect(openHistory(t), 'he opened it').toBe(true) }
    await away()
    expect([done, news, asks].map(openHistory)).toEqual([false, false, true])
    expect(own(news).textContent).toContain('The tap is shut.')
  })
})
