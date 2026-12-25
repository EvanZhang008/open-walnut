/**
 * What the agent writes on a thread while his press holds its card is on the card at once, unread, with its own
 * Acknowledge, whatever he pressed and wherever the thread is drawn (2026-12-25: he picked an option, the result came on
 * the same Request, and the card said "Needs you" with no such words on it till he left the view and came back: the
 * picture of the decision he answered and the box the result came in had one name, and only the first was drawn).
 *
 * Every act of his x every way an agent writes x every view that holds a press. The thread is the store's own, served as
 * the list route serves it; his press goes through the list's own hook (useAckStay.tsx) and is filed in the store, and
 * the agent's words are its PATCH (threads-store.ts patchThread) or its turn's answer. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-while-held'))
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
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class {
    cb: (e: unknown[]) => void
    constructor(cb: (e: unknown[]) => void) { this.cb = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { WALNUT_HOME } = await import('../../src/constants.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')
const store = await import('../../src/core/org/threads-store.js')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Served = Thread & { status5: { thread: string; messages: Record<string, string> } }

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const NODE = 'task-garden-1', ID = 'th-000000000001', ASKED = 'tm-000000800001'
const FITS = 'All of it fits in one van.', DAY = 'The van is free on two days. My pick is Monday.', SOIL = 'The beds were dug on Tuesday.', RESULT = 'The van is booked for Monday at nine.', NEXT = 'The driver brings the bark as well.'
const QUESTION = 'Which day does the van come?', PICK = 'On Monday', OPTIONS = [{ id: 'o1', label: PICK, recommended: true }, { id: 'o2', label: 'On Friday' }]
const reply = (n: number, minAgo: number, text: string, more: object = {}) => ({ id: `rp-00000008000${n}`, name: `A${n}`, at: at(minAgo), filedAt: at(minAgo), kind: 'answer', text, from: 'answer', placed: true, ...more })
const acted = { acted: { how: 'ack', at: at(100) } }
const his = (replies: object[], last: { text: string; minAgo: number }) => ({ id: ASKED, at: at(130), text: 'Fewer trips please, put them in one van', via: 'follow-up', readsNothing: true, req: 1, round: 'A', answer: { text: last.text, at: at(last.minAgo), part: true }, replies })
const ask = (n: number) => reply(n, 110, DAY, { kind: 'ask', ask: QUESTION, askId: 'ask-8', options: OPTIONS.map((o) => o.label) })
const DECIDES = { state: 'needs', updatedAt: at(110), needsAt: at(110), ask: QUESTION, askId: 'ask-8', options: OPTIONS, reply: DAY, replyAt: at(110) }
/** A question of his the agent asked back on, alone or over an answer he has not read; and one with two answers he has not read. */
const CARDS = {
  decision: { ...DECIDES, messages: [his([reply(1, 125, FITS, acted), ask(2)], { text: DAY, minAgo: 110 })] },
  'decision over an unread answer': { ...DECIDES, messages: [his([reply(1, 125, FITS), ask(2)], { text: DAY, minAgo: 110 })] },
  'two unread answers': { state: 'answered', updatedAt: at(110), reply: SOIL, replyAt: at(110), messages: [his([reply(1, 125, FITS), reply(2, 110, SOIL)], { text: SOIL, minAgo: 110 })] },
} as const
type CardName = keyof typeof CARDS

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay> | null = null
let view: View = 'list'
type View = 'list' | 'by conversation' | 'above a chat'
const VIEWS: readonly View[] = ['list', 'by conversation', 'above a chat']
/** A letter or a Board choice the thread stands for: the server puts it on the row it serves, till it is answered. */
let stands: object | null = null
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = '' }
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(async () => {
  localStorage.clear()
  stands = null
  Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), {
    threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true,
    threads_ack_stays: true, threads_ack_clear: true, threads_keys_below: true, threads_request_response: true, threads_ack_every_card: true, threads_answer_before_ask: true, letters_as_threads: true, threads_time_view: true,
  })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } })
  await refreshPromptInputs()
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

/** The card as the list route serves it. */
const served = async (): Promise<Served> => (await store.readThreads(NODE)).threads.map((t) => ({ ...t, status5: status5Of(t as never, Date.now()), ...(stands ?? {}) }))[0] as never
/** His write as the server files it, its answer drawn. */
const update = async (_id: string, patch: object, _card?: string, opts?: { saved?: (t: unknown) => void; skipped?: (s: unknown[]) => void }) => {
  const skipped: unknown[] = []
  await store.patchThread(NODE, ID, { ...patch, ...('ack_answers' in patch ? { ack_skip_stale: true } : {}) } as never, 'human', undefined, { told: (s: unknown[]) => skipped.push(...s) } as never)
  if (skipped.length) opts?.skipped?.(skipped)
  opts?.saved?.(await served())
  return true
}
/** His words as the send files them: his press names no other box of the card (stay-seen.ts). */
const wrote = async (_id: string, text: string) => { await store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: new Date().toISOString() } as never); return true }
const NOBODY = new Set<string>()
function Drawn({ t }: { t: Served }) {
  const inPane = view !== 'above a chat'
  list = useAckStay({ threads: [t], error: null, update, split: async () => true, heard: () => {} } as never, NODE, inPane ? { every: true, placeTillInput: true } : { drawnOnly: true })
  const rows = list.state.threads!
  const item = (x: Thread, more: object) => createElement(ThreadItem, { key: x.id, t: x, all: rows, shared: NOBODY, tasks: [LEAD], state: list!.state, onFollowUp: wrote, name: 'Garden', now: Date.now(), snoozed: false, owner: LEAD, foldable: false, ...more } as never)
  return list.provide(view === 'by conversation'
    ? createElement(ConversationList, { threads: rows, root: { current: host }, handle: null, name: 'garden', shared: NOBODY, tasks: [LEAD], state: list.state, onFollowUp: wrote, now: Date.now(), owner: LEAD, toCard: () => {}, whole: () => null } as never)
    : createElement('ul', { className: 'org-threads is-keys-below-list' }, rows.map((x) => item(x, inPane ? { inList: true } : { compact: { onShowAll: () => {}, keysBelow: true } })))) as never
}
async function draw(t: Served) {
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
/** The clock has gone on: what comes next has a time of its own. */
const later = () => { const now = Date.now(); return vi.waitFor(() => { if (Date.now() <= now) throw new Error('the same millisecond') }, { interval: 1 }) }
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ')
/** The piece that says `text`: a Response of a Request, or a box, the innermost. */
const PIECES = '[data-testid="org-request-response"], [data-testid="org-thread-entry"], [data-testid="thread-time-item"]'
const saying = (text: string) => { const all = [...host.querySelectorAll(PIECES)].filter((e) => words(e).includes(text)); return all.filter((e) => !all.some((x) => x !== e && e.contains(x))) }
const KEYS = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]'
/** What he sees of the words `text`: how often they stand on the page, and whether they ask to be read, by a word and by a key of theirs. */
const sees = (text: string) => {
  const all = saying(text), box = all[0]?.closest('[data-testid="org-thread-entry"]') ?? all[0]
  // On a card greyed whole, and on a line he has to open, no key of it is in sight (thread-ack-stay.css); one the grey turned off is no key.
  const inSight = (e: Element | null | undefined) => !!e && e.getAttribute('aria-disabled') !== 'true' && !e.closest('.org-thread[data-ack-stay], .thread-time-item.is-greyed, .thread-time-item.is-line')
  return { times: words(host).split(text).length - 1, needsHim: /Needs you/.test(words(all[0])) || /Needs you/.test(words(box)), key: inSight(all[0]?.querySelector(KEYS) ?? box?.querySelector(KEYS)) }
}
const SEEN = { times: 1, needsHim: true, key: true }

/** One act of his: what it is pressed on, the press, and the word it leaves. */
type Act = [string, readonly CardName[], (t: Served) => Promise<void>, RegExp]
const hold = async (how: 'choice' | 'reply' | 'answer', text: string) => {
  let settle: ((ok?: boolean) => void) | undefined
  await act(async () => { settle = list!.state.hold!(ID, how, text) })
  stands = null
  await wrote(ID, text)
  await act(async () => { settle!(true) })
}
const patch = (p: object, box?: string) => act(async () => { await list!.state.update(ID, p as never, undefined, box ? { box } : undefined) })
const named = (t: Served, ...texts: string[]) => (t.messages[0] as unknown as { replies: Array<{ name: string; at: string; text: string }> }).replies.filter((r) => texts.includes(r.text)).map((r) => ({ id: `#1 ${r.name}`, at: r.at, words: r.text }))
const ON_DECISION: readonly CardName[] = ['decision', 'decision over an unread answer']
const ACTS: Act[] = [
  ['an option of the thread\'s own question', ON_DECISION, () => hold('choice', PICK), /Chose On Monday/],
  ['an option of a letter', ON_DECISION, () => hold('answer', PICK), /Chose On Monday/],
  ['an option of a Board choice', ON_DECISION, () => hold('answer', PICK), /Chose On Monday/],
  ['a typed reply', ON_DECISION, () => hold('reply', 'Monday, but after ten'), /Replied/],
  ['Acknowledge of one', ['two unread answers'], async (t) => { const [a] = named(t, FITS); await patch({ ack_answers: [a] }, a!.id) }, /Acknowledged/],
  ['Acknowledge all', ['two unread answers'], async (t) => { const all = named(t, SOIL, FITS); await patch({ ack_answers: all }, all[0]!.id) }, /Acknowledged/],
  ['Acknowledge of the card', ['two unread answers'], (t) => patch({ ack_answers: named(t, SOIL, FITS) }), /Acknowledged/],
  ['Snooze', ['two unread answers', ...ON_DECISION], () => patch({ snooze: new Date(Date.now() + 3_600_000).toISOString() }), /Snoozed/],
]
const LETTER = { letter: { id: 'lt-garden-1', task: NODE, options: OPTIONS } }, CHOICE = { choice: { board: NODE, id: 'van', options: OPTIONS.map((o) => ({ value: o.id, label: o.label })), recommended: 'o1' } }
/** How an agent's words come: its write on the thread, one of two in a row, and (`said`: his act sent words) its turn's answer to them. */
const result = (text: string) => store.patchThread(NODE, ID, { reply: text, state: 'answered' }, `task:${NODE}` as never)
const WRITES: Array<[string, boolean, () => Promise<unknown>]> = [
  ['its result', false, () => result(RESULT)],
  ['a result and the next one', false, async () => { await result(RESULT); await later(); await result(NEXT) }],
  ['its turn\'s answer', true, async () => { const last = (await served()).messages.at(-1)!; await store.setThreadAnswers(NODE, new Map([[last.id, { text: RESULT, at: new Date().toISOString() }]]) as never) }],
]
/** What of the card he had not read, that his act did not read, is unread after it too. */
const unreadOf = (t: Served): string[] => { const s = (t as unknown as { status5: { messages: Record<string, string> } }).status5.messages; return (t.messages as unknown as Array<{ replies?: Array<{ id: string; text: string }> }>).flatMap((m) => (m.replies ?? []).filter((r) => s[r.id] === 'read').map((r) => r.text)) }

const seed = (card: CardName, more: object = {}) => fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [{ id: ID, title: 'The plant order', titled: true, createdAt: at(130), latest: 'Pick a day for the van', description: 'Order the plants in as few trips as we can.', ...CARDS[card], ...more }] }))

describe.each(VIEWS)('%s: an answer that comes while his press holds the card', (where) => {
  const rows = ACTS.flatMap(([what, cards, press, word]) => cards.flatMap((card) => WRITES.filter(([, said]) => !said || ON_DECISION.includes(card) && what !== 'Snooze').map(([how, , write]) => [`${what} on ${card}, then ${how}`, what, card, press, word, write] as const)))
  it.each(rows)('%s', async (_name, what, card, press, word, write) => {
    view = where
    await seed(card)
    if (what.endsWith('letter')) stands = LETTER
    if (what.endsWith('Board choice')) stands = CHOICE
    const before = await served()
    await draw(before)
    await press(before)
    await draw(await served())
    await later()
    await write()
    const after = await served()
    expect(unreadOf(after), 'the server has it unread').toContain(RESULT)
    await draw(after)
    const drawn = where === 'above a chat' ? [unreadOf(after).at(-1)!] : unreadOf(after)
    // His own words settle no question: it still waits on him, and its keys are its options, no Acknowledge.
    expect(Object.fromEntries(drawn.map((x) => [x, sees(x)])), words(host)).toEqual(Object.fromEntries(drawn.map((x) => [x, x === DAY ? { ...SEEN, key: expect.any(Boolean) } : SEEN])))
    // A snooze is over once the thread is his again: no word of it is true then.
    if (where !== 'above a chat' && what !== 'Snooze') expect(words(host), 'his press still says itself').toMatch(word)
    expect(unreadOf(await served()), 'and nothing was read by it').toEqual(unreadOf(after))
  })
})

describe.each(['list', 'by conversation'] as const)('%s: what came after his choice is his to act on where it stands', (where) => {
  const chosen = async (more: object = {}) => {
    view = where
    await seed('decision over an unread answer', more)
    await draw(await served())
    await hold('choice', PICK)
    await draw(await served())
    await later()
  }

  it('its Acknowledge reads that one alone, with an Undo of its own, and his choice still says itself', async () => {
    await chosen()
    await result(RESULT)
    await draw(await served())
    if (where === 'list') expect(words(host).indexOf(RESULT), 'under the question he answered').toBeGreaterThan(words(host).indexOf(DAY))
    const keyOf = (x: string) => (saying(x)[0]!.querySelector(KEYS) ?? saying(x)[0]!.closest('[data-testid="org-thread-entry"]')!.querySelector(KEYS)) as HTMLElement
    await act(async () => { keyOf(RESULT).click() })
    await vi.waitFor(async () => expect(unreadOf(await served())).toEqual([FITS]))
    await draw(await served())
    expect(sees(FITS), words(host)).toEqual(SEEN)
    expect(words(host).split(RESULT)).toHaveLength(2)
    expect(words(host)).toMatch(/Chose On Monday/)
    expect(host.querySelectorAll('[data-testid="thread-ack-stay-undo"]').length, words(host)).toBeGreaterThan(0)
    await act(async () => { keyOf(FITS).click() })
    await vi.waitFor(async () => expect(unreadOf(await served())).toEqual([]))
    await draw(await served())
    expect(words(saying(FITS)[0]), 'nothing he acknowledged asks him again').not.toMatch(/Needs you/)
    expect(words(saying(RESULT)[0])).not.toMatch(/Needs you/)
  })

  it('the next question asked under the same message stands with its keys, and nothing is said twice', async () => {
    await chosen()
    await store.patchThread(NODE, ID, { reply: 'The van is booked, one thing is left.', state: 'needs', ask: 'Who opens the gate?', user_kind: 'user_own', user_kind_why: 'who is at home that day is his to say', options: [{ id: 'g1', label: 'The neighbour' }, { id: 'g2', label: 'I do' }] } as never, `task:${NODE}` as never)
    await draw(await served())
    // The reply field names the question it answers: that is no second one.
    const drawn = words(host).replace('Answers: Who opens the gate?', '')
    for (const x of ['Who opens the gate?', 'The van is booked, one thing is left.', DAY, FITS]) expect(drawn.split(x), `${x}: ${words(host)}`).toHaveLength(2)
    const keys = [...host.querySelectorAll('button')].filter((b) => /The neighbour/.test(words(b)))
    expect(keys, words(host)).toHaveLength(1)
    expect((keys[0] as HTMLButtonElement).disabled || keys[0]!.getAttribute('aria-disabled') === 'true').toBe(false)
    expect(words(host)).toMatch(/Chose On Monday/)
  })

  it('an answer to another message of the same Request stands beside it too', async () => {
    await chosen({ messages: [...CARDS['decision over an unread answer'].messages, { id: 'tm-000000800009', at: at(60), text: 'And who waters them on Sunday?', via: 'follow-up', readsNothing: true, req: 1, round: 'B' }] })
    await store.setThreadAnswers(NODE, new Map([['tm-000000800009', { text: 'The neighbour waters them.', at: new Date().toISOString() }]]) as never)
    await result(RESULT)
    const after = await served()
    await draw(after)
    expect(unreadOf(after)).toContain('The neighbour waters them.')
    for (const x of unreadOf(after)) expect(sees(x), `${x}: ${words(host)}`).toEqual(SEEN)
    expect(words(host)).toMatch(/Chose On Monday/)
  })
})
