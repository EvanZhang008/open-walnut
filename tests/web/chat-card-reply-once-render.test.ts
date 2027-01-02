/**
 * The chat card of a reply draws its words once (until 2026-12-19 a card could draw its newest reply
 * twice). One reply that answered two of the user's messages, filed
 * whole under one of them (the chat's read) and in part under the other (the line's part): rendered with
 * real React on a DOM (sessions/chat-thread-card.tsx), the card draws its words once, and its Acknowledge
 * reads every box that holds them, so none of those words is left open on the thread's card. Before the
 * fix the press read only the part's box, and the whole reply stayed open there under his other message:
 * the same words drawn again. The core rule is thread-view.ts exchangesOf (one-reply.ts oneReplyOf);
 * tests/core/org/card-boxes-words-once.test.ts walks its shapes over the box model.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})
const hold = vi.hoisted(() => ({ threads: [] as unknown[], writes: [] as Array<{ id: string; patch: unknown }> }))
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => String(text ?? '').split(/\n\s*\n/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useOrgThreads: () => ({ threads: hold.threads, error: null, split: async () => true, heard: () => {}, update: async (id: string, patch: unknown) => { hold.writes.push({ id, patch }); return true } }),
}))
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async () => true }) }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { ChatCardTimesContext, ChatOwnWordsContext } = await import('../../web/src/components/sessions/chat-card-reply')
const { cardTimesOf, chatReplies, chatSaidKept, chatSaidOf, saidUnder } = await import('../../web/src/components/sessions/chat-card-reply-model')
const { parseSessionMessages } = await import('../../src/core/session-history')
const { splitQueuedTail } = await import('../../web/src/stream/chat-order')
const { pressKey } = await import('../../web/src/components/sessions/chat-thread-card-model')
const { ackAnswerOn } = await import('../../src/core/org/thread-answer-ack')
const { boxesOfCard } = await import('../../src/core/org/thread-card-boxes')
const { cardView } = await import('../../src/core/org/thread-view')

const NOW = Date.parse('2026-12-19T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ID = 'th-0d1e2f3a4b01'
const TASK = 'task-roses-1'
const SID = 'sess-roses-1'
const PRUNE = 'Prune the roses back to three buds on each cane, this week before the frost.'
const MULCH = 'Then mulch the beds with the bark from the shed, about two inches deep.'
const WHOLE = `${PRUNE}\n\n${MULCH}`
/** The reply's turn ends a second after its row (20 minutes ago): its part's time. */
const TURN_END = at(20 - 1 / 60)
const Q1 = { id: 'tm-0d1e2f3a4b11', text: 'What do the roses need this week?' }
const Q2 = { id: 'tm-0d1e2f3a4b12', text: 'And the beds around them?' }

/** One reply to both: whole under the first (the chat's read), its split part under the second (the line's). */
function thread(second: string, id = ID): Record<string, unknown> {
  return {
    id, title: 'Roses before the frost', titled: true, state: 'answered', createdAt: at(90), updatedAt: at(5), by: 'agent',
    messages: [
      { id: Q1.id, at: at(30), text: Q1.text, via: 'follow-up', answer: { text: WHOLE, at: at(20), msgId: 'msg-roses-1', sid: SID } },
      { id: Q2.id, at: at(28), text: Q2.text, via: 'follow-up', answer: { text: second, at: TURN_END, part: true, sid: SID } },
    ],
  }
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  for (const k of ['Element', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent']) if (!(k in g)) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  for (const k of Object.keys(flags)) delete flags[k]
  Object.assign(flags, { threads: true }, {
    threads_one_card: true, threads_chat_cards: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true, threads_reply_is_card: true,
  })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  hold.threads = []
  hold.writes = []
  localStorage.clear()
  vi.useRealTimers()
})

/** How often each of `words` stands in the drawn text, its spaces folded. */
const countsIn = (el: Element, words: string[]) => {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ')
  return words.map((w) => text.split(w).length - 1)
}

describe('the chat card of one reply filed under two of his messages', () => {
  const PART_AT = TURN_END
  // Each case its own thread: the card's press is kept per card for the page's life (chatPresses).
  it.each([
    ['its split part under the second', MULCH, ID],
    ['the same words as a part under the second (no split)', WHOLE, 'th-0d1e2f3a4b02'],
  ])('%s: its words drawn once, and its Acknowledge leaves none of them open on the thread\'s card', async (_name, second, id) => {
    const t = thread(second, id)
    hold.threads = [t]
    // The reply row (the chat's whole reply) and its line's part for this thread, filed at the turn's end.
    const piece = { kind: 'card' as const, thread: id, text: second, closed: true }
    const card = createElement(ChatThreadCard, { piece, rowAt: at(20), rowId: 'msg-roses-1', rowThreads: [{ id, turnAt: PART_AT }], rowStreaming: false, scope: 'card-0', streaming: false, md: {} })
    const value = { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow }
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value }, card))) })
    const cards = Array.from(host.querySelectorAll('[data-testid="chat-thread-card"]'))
    expect(cards.length).toBe(1)
    expect(countsIn(cards[0]!, [PRUNE, MULCH]).every((n) => n <= 1), host.innerHTML.slice(0, 4000)).toBe(true)
    const ack = host.querySelector('[data-testid="chat-thread-card-ack"]')
    expect(ack, 'the card draws its Acknowledge').not.toBeNull()
    await act(async () => { ack!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    const sent = hold.writes.flatMap((w) => ((w.patch as { ack_answers?: Array<{ id: string; at: string }> }).ack_answers ?? []))
    expect(sent.length, `the press sent no ack_answers: ${JSON.stringify(hold.writes)}`).toBeGreaterThan(0)
    // The server reads the press as it reads any (ackAnswerOn by message and time): what the card drew is read.
    let cur = t as unknown as Parameters<typeof ackAnswerOn>[0]
    for (const s of sent) { const r = ackAnswerOn(cur, s.id, at(1), new Set(), s.at); if (r.ok) cur = { ...cur, messages: r.messages } }
    const left = boxesOfCard(cur as never, cardView(cur, new Set(), { reply: true }), new Set(), false, NOW).open
    // No box of the thread's card is left open with the words the chat card's press read.
    expect(left.filter((b) => (b.text ?? '').includes(MULCH)).map((b) => b.key)).toEqual([])
  })
})

describe('a card whose thread is not the one its line named', () => {
  const NAMED = 'th-0d1e2f3a4c01', NOW_ON = 'th-0d1e2f3a4c02', RID = 'rp-0d1e2f3a4c03'
  const on = (id: string, replies: object[], more: object = {}) => ({ id, title: id === NAMED ? 'Roses' : 'Beds', titled: true, state: 'answered', createdAt: at(90), updatedAt: at(5), by: 'agent', messages: [{ id: `${id}-m`, at: at(30), text: Q1.text, via: 'follow-up', req: 1, round: 'A', replies }], ...more })
  const its = { id: RID, name: 'A1', kind: 'answer', from: 'answer', at: at(20), filedAt: at(20), placed: true, text: MULCH }
  it.each([
    ['its reply went there with a split: no word of a merge', [on(NAMED, []), on(NOW_ON, [its])], 0],
    ['its thread was merged there', [on(NOW_ON, [its], { was: [NAMED] })], 1],
  ])('%s', async (_name, threads, merged) => {
    Object.assign(flags, { threads_request_response: true })
    hold.threads = threads
    const card = createElement(ChatThreadCard, { piece: { kind: 'card' as const, thread: NAMED, text: MULCH, closed: true }, rowAt: at(20), rowId: 'msg-roses-9', nth: 0, headElsewhere: false, rowThreads: [{ id: NAMED, replies: [RID] }], rowStreaming: false, scope: 'card-0', streaming: false, md: {} } as never)
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value: { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow } }, card))) })
    expect(host.textContent).toContain('Beds')
    expect(host.querySelectorAll('[data-testid="chat-thread-card-merged"]').length).toBe(merged)
  })
})

/**
 * His Reply on a card, times where the card stands in the chat (2026-12-26: on an older card it said only "Replied", and his
 * sentence stood at the far end of the chat). With another card between, the card says his words too, from his press on and
 * after a reload alike; right under it, the chat's own row says them once (2026-12-23).
 */
describe('his sentences on the card he wrote them on', () => {
  const HIS = ['How deep\n do I mulch?', 'And is the bark dry enough to use?']
  const OTHER = 'th-0d1e2f3a4bff'
  const said = () => Array.from(host.querySelectorAll('[data-testid="chat-thread-card-sent"] [data-testid="org-thread-bubble"]')).map((e) => (e.textContent ?? '').replace(e.querySelector('.org-request-when')?.textContent ?? '', '').replace(/\s+/g, ' ').trim())
  const flat = (s: string) => s.replace(/\s+/g, ' ')
  let made = 0
  /** A card whose reply asked something (`needs`) or only told him, with what he wrote on it as the thread keeps it. */
  const threadOf = (id: string, state: string, texts: readonly string[], delivery?: object) => ({
    ...thread(MULCH, id), state, ...(state === 'needs' ? { ask: 'Shall I buy the bark?' } : {}),
    messages: [{ id: Q1.id, at: at(30), text: Q1.text, via: 'follow-up', answer: { text: MULCH, at: TURN_END, part: true, sid: SID } },
      ...texts.map((text, i) => ({ id: `${id}-his-${i}`, at: at(9 - i), text, via: 'follow-up', re: Q1.id, ...(delivery ? { delivery } : {}) }))],
  })
  /** The chat drawn: this card 20 minutes ago, another thread's cards at `others`; `rows`: the chat holds his words as rows of its own. */
  const draw = async (t: Record<string, unknown>, { others = [] as number[], rows = [] as readonly string[], rowCards = undefined as string | undefined } = {}) => {
    hold.threads = [t]
    const id = t.id as string
    const piece = { kind: 'card' as const, thread: id, text: MULCH, closed: true }
    const card = createElement(ChatThreadCard, { piece, rowAt: at(20), rowId: 'msg-roses-1', rowThreads: [{ id, turnAt: TURN_END }], rowCards, rowStreaming: false, scope: 'card-0', streaming: false, md: {} })
    // As the history serves them: only the last row a thread was written in names it.
    const cards = [20, ...others].sort((a, b) => b - a).map((m, i, all) => ({ m, role: 'assistant', msgId: m === 20 ? 'msg-roses-1' : `msg-other-${m}`, timestamp: at(m), hidden: `<walnut-card open="${m === 20 ? id : OTHER}"/>`, ...(i === all.length - 1 ? { thread: { id: OTHER } } : {}) }))
    const chat = [...cards, ...rows.map((text) => ({ m: 8, role: 'user', text, timestamp: at(8), thread: { id } }))].sort((a, b) => b.m - a.m)
    const times = cardTimesOf(chat), own = chatSaidOf(chat)
    const value = { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow }
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value },
      createElement(ChatCardTimesContext.Provider, { value: times }, createElement(ChatOwnWordsContext.Provider, { value: own }, card))))) })
  }
  const fresh = () => `th-0d1e2f3a5b${String(made += 1).padStart(2, '0')}`

  describe.each(['answered', 'needs'])('a card whose reply is %s', (state) => {
    it('another card between: every sentence, whole and in order, the chat holding them or not', async () => {
      for (const rows of [HIS, []]) {
        await draw(threadOf(fresh(), state, HIS), { others: [15], rows })
        expect(said(), `rows of its own: ${rows.length}`).toEqual(HIS.map(flat))
      }
    })
    it('right under it in the chat: never on the card too', async () => {
      await draw(threadOf(fresh(), state, HIS), { others: [40], rows: HIS })
      expect(said()).toEqual([])
      // A card that came after his words is no card between.
      await draw(threadOf(fresh(), state, HIS), { others: [2], rows: HIS })
      expect(said()).toEqual([])
    })
    it('at his press on an older card: at once, the same once stored, and away when it was not sent', async () => {
      const id = fresh(), key = pressKey(id, 'msg-roses-1'), where = { others: [15], rows: HIS.slice(0, 1) }
      await draw(threadOf(id, state, []), where)
      expect(said()).toEqual([])
      await act(async () => { chatReplies.sending(key, HIS[0]!, at(9)) })
      expect(said(), 'at his press').toEqual([flat(HIS[0]!)])
      await act(async () => { chatReplies.add(key, `${id}-his-0`, at(9)) })
      expect(said(), 'taken').toEqual([flat(HIS[0]!)])
      await draw(threadOf(id, state, HIS.slice(0, 1)), where)
      expect(said(), 'stored').toEqual([flat(HIS[0]!)])
      await act(async () => { chatReplies.sending(key, HIS[1]!, at(8)) })
      expect(said(), 'a second one').toEqual(HIS.map(flat))
      await act(async () => { chatReplies.failed(key, at(8)) })
      expect(said(), 'not sent: the field has it back').toEqual([flat(HIS[0]!)])
    })
  })
  it('a reply between that draws no card is no card between, whatever Walnut left out of it', () => {
    const row = (msgId: string, m: number, hidden?: string) => ({ role: 'assistant', msgId, timestamp: at(m), ...(hidden ? { hidden } : {}), thread: { id: OTHER } })
    const his = { role: 'user', text: HIS[1], timestamp: at(9), thread: { id: OTHER } }
    const under = (hidden?: string) => saidUnder(chatSaidOf([row('a', 20, '<walnut-card open="th-0d1e2f3a4bff"/>'), row('b', 15, hidden), his]), 'a', [OTHER], HIS[1]!, at(9))
    expect([under(), under('<walnut-message kind="notification">\n</walnut-message>'), under('<walnut-card open="th-0d1e2f3a4bfe"/>')]).toEqual([true, true, false])
  })
  it('two cards of one row: his words stand under the lower one, so the upper one says them', async () => {
    const id = fresh()
    await draw(threadOf(id, 'answered', HIS), { rows: HIS, rowCards: `${id} ${OTHER}` })
    expect(said()).toEqual(HIS.map(flat))
    const low = fresh()
    await draw(threadOf(low, 'answered', HIS), { rows: HIS, rowCards: `${OTHER} ${low}` })
    expect(said()).toEqual([])
  })
})

/**
 * He replies on a card while the agent still works (2026-12-26): the agent writes on, and Claude Code takes his message later, so
 * the chat places his row where it was taken, with the time he sent it. The rows here are what the real transcript parser gives
 * for made-up transcripts, the live end what the chat draws under them. His words stand on the card from the moment another card
 * stands between, and never go again; right under the card, only the chat's row says them.
 */
describe('his Reply on a card while the agent still works', () => {
  const HIS = 'How deep do I mulch?'
  const OTHER = 'th-0d1e2f3a4bfe'
  const T0 = Date.parse(at(20))
  const T = (s: number) => new Date(T0 + s * 1000).toISOString()
  const said = () => Array.from(host.querySelectorAll('[data-testid="chat-thread-card-sent"] [data-testid="org-thread-bubble"]')).map((e) => (e.textContent ?? '').replace(e.querySelector('.org-request-when')?.textContent ?? '', '').replace(/\s+/g, ' ').trim())
  const q = (operation: string, s: number, content?: string) => ({ type: 'queue-operation', operation, timestamp: T(s), sessionId: SID, ...(content ? { content } : {}) })
  const user = (uuid: string, parentUuid: string | null, content: unknown, s: number) => ({ type: 'user', uuid, parentUuid, timestamp: T(s), message: { role: 'user', content } })
  const asst = (uuid: string, parentUuid: string, content: unknown[], s: number) => ({ type: 'assistant', uuid, parentUuid, timestamp: T(s), message: { id: `msg_${uuid}`, role: 'assistant', content } })
  const card = (id: string, words: string) => [{ type: 'text', text: `<walnut-card open="${id}" title="Beds"/>\n${words}` }]
  const taken = (parentUuid: string, s: number, text = HIS, uuid = 'k1') => [{ type: 'attachment', uuid, parentUuid, timestamp: T(s), attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', source_uuid: `src-${uuid}` } }, q('remove', s, text)]
  /** The turn as Claude Code writes it: card A at 5 s, a tool, his message sent at 10 s. */
  const start = (id: string) => [
    q('enqueue', 0, 'Tend the garden.'), q('dequeue', 0), user('u0', null, 'Tend the garden.', 0),
    asst('a1', 'u0', card(id, MULCH), 5), asst('t1', 'a1', [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'sleep 30' } }], 6)]
  const sent = q('enqueue', 10, HIS)
  const cardB = asst('a2', 't1', card(OTHER, 'The hose is mended.'), 20)
  const done = (parentUuid: string) => user('r1', parentUuid, [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }], 30)
  /** The rows the chat holds for a transcript, his filed on `id` as the server serves them (`filed` off: its thread not read yet). */
  const rowsOf = (lines: readonly unknown[], id: string, filed = true) => splitQueuedTail((parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n')) as Array<Record<string, unknown>>)
    .map((m) => (filed && m.role === 'user' && String(m.text).includes(HIS) ? { ...m, thread: { id } } : m)) as never[]) as unknown as { rows: Array<Record<string, unknown>>; queued: Array<Record<string, unknown>> }
  const bubble = (id: string) => ({ kind: 'user', msg: { role: 'user', text: HIS, timestamp: T(10), threadId: id } })
  const streamed = (id: string, msgId = 'msg_a2') => ({ kind: 'block', block: { type: 'text', msgId, content: `<walnut-card open="${id}" title="Beds"/>\nThe hose` } })
  const threadOf = (id: string, his: readonly string[]) => ({
    ...thread(MULCH, id), messages: [{ id: Q1.id, at: at(30), text: Q1.text, via: 'follow-up', answer: { text: MULCH, at: T(5), part: true, sid: SID } },
      ...his.map((text, i) => ({ id: `${id}-his-${i}`, at: T(10 + i), text, via: 'follow-up', re: Q1.id }))],
  })
  let made = 0
  const fresh = () => `th-0d1e2f3a6b${String(made += 1).padStart(2, '0')}`
  let kept: ReturnType<typeof chatSaidOf> | null = null
  /** Card A in the chat of these lines, with `live` under them. */
  const draw = async (id: string, his: readonly string[], lines: readonly unknown[], live: ReadonlyArray<Record<string, unknown>> = [], filed = true) => {
    hold.threads = [threadOf(id, his)]
    const { rows, queued } = rowsOf(lines, id, filed)
    const a = rows.find((m) => m.msgId === 'msg_a1') ?? { timestamp: T(5) }
    kept = chatSaidKept(kept, chatSaidOf(rows), [...live, ...queued.map((msg) => ({ kind: 'user', msg }))] as never)
    const el = createElement(ChatThreadCard, { piece: { kind: 'card' as const, thread: id, text: MULCH, closed: true }, rowAt: a.timestamp as string, rowId: 'msg_a1', rowThreads: [{ id, turnAt: a.timestamp as string }], rowStreaming: false, scope: 'card-0', streaming: false, md: {} })
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value: { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow } },
      createElement(ChatCardTimesContext.Provider, { value: cardTimesOf(rows) }, createElement(ChatOwnWordsContext.Provider, { value: kept }, el))))) })
    return said()
  }

  it('the parser places his row under the card written meanwhile, with the time he sent it: the card he replied on says his words', async () => {
    const id = fresh(), lines = [...start(id), sent, cardB, done('a2'), ...taken('r1', 30)]
    const { rows } = rowsOf(lines, id)
    expect(rows.filter((m) => m.text).map((m) => (m.role === 'user' ? m.text : m.msgId))).toEqual(['Tend the garden.', 'msg_a1', 'msg_a2', HIS])
    expect(rows.at(-1)!.timestamp, 'the time he sent it, before card B').toBe(T(10))
    expect(await draw(id, [HIS], lines)).toEqual([HIS])
  })
  it('from his Enter to a reload: once on the card they stay, and right under it they are said once', async () => {
    const id = fresh(), key = pressKey(id, 'msg_a1'), seen: string[][] = []
    await draw(id, [], start(id))
    await act(async () => { chatReplies.sending(key, HIS, T(10)) })
    seen.push(await draw(id, [], start(id), [bubble(id)]))
    // Card B streams above his waiting send, then its row is saved; the server took his words, and the thread holds them.
    seen.push(await draw(id, [], start(id), [streamed(OTHER), bubble(id)]))
    await act(async () => { chatReplies.add(key, `${id}-his-0`, T(10)) })
    seen.push(await draw(id, [HIS], start(id), [streamed(OTHER), bubble(id)]))
    seen.push(await draw(id, [HIS], [...start(id), sent, cardB]), await draw(id, [HIS], [...start(id), sent, cardB], [bubble(id)]))
    seen.push(await draw(id, [HIS], [...start(id), sent, cardB, done('a2'), ...taken('r1', 30)]))
    expect(seen).toEqual([[], [HIS], [HIS], [HIS], [HIS], [HIS]])
  })
  it('his Enter with card B still streaming under card A: on the card at once', async () => {
    const id = fresh(), key = pressKey(id, 'msg_a1')
    await act(async () => { chatReplies.sending(key, HIS, T(10)) })
    expect(await draw(id, [], start(id), [streamed(OTHER), bubble(id)])).toEqual([HIS])
  })
  it('his Enter on a card still streaming, an older card saved above it: never on it, before his send is drawn and after', async () => {
    const id = fresh(), key = pressKey(id, 'msg_a1'), seen: string[][] = []
    // Card Z saved, card A (his) streaming under it: its row is no saved one yet.
    const older = [...start(OTHER).slice(0, 3), asst('z1', 'u0', card(OTHER, 'The hose is mended.'), 2)]
    await act(async () => { chatReplies.sending(key, HIS, T(10)) })
    for (const live of [[streamed(id, 'msg_a1')], [streamed(id, 'msg_a1'), bubble(id)]]) seen.push(await draw(id, [], older, live))
    expect(seen).toEqual([[], []])
    // The other way round: card A saved, the newer one streaming, on the card before his send is drawn too.
    expect(await draw(id, [], start(id), [streamed(OTHER)])).toEqual([HIS])
  })
  it('taken before any other card: only the chat\'s row right under it, in the queue, once taken, and with a card written after', async () => {
    const id = fresh(), early = [...start(id), sent, done('t1'), ...taken('r1', 12)]
    for (const [when, lines, filed] of [['queued', [...start(id), sent], true], ['taken', early, true], ['its thread not read yet', early, false], ['a card after it', [...early, asst('a2', 'k1', card(OTHER, 'The hose is mended.'), 20)], true]] as const) {
      expect(await draw(id, [HIS], lines, [], filed), when).toEqual([])
    }
  })
  it('the same words twice, before and after card B: the card says the one that is not right under it', async () => {
    const id = fresh(), again = q('enqueue', 11, HIS)
    const lines = [...start(id), sent, done('t1'), ...taken('r1', 10), again, asst('a2', 'k1', card(OTHER, 'The hose is mended.'), 20), asst('t2', 'a2', [{ type: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'ls' } }], 21), user('r2', 't2', [{ type: 'tool_result', tool_use_id: 'tu2', content: 'ok' }], 30), ...taken('r2', 30, HIS, 'k2')]
    expect(await draw(id, [HIS, HIS], lines)).toEqual([HIS])
  })
  it('a card line his agent only quotes, still streaming, is no card between', async () => {
    const id = fresh(), quoted = { kind: 'block', block: { type: 'text', msgId: 'msg_a2', content: `The line reads:\n\n\`\`\`\n<walnut-card open="${OTHER}"/>\n\`\`\`\n` } }
    expect(await draw(id, [HIS], start(id), [quoted, bubble(id)])).toEqual([])
  })
})
