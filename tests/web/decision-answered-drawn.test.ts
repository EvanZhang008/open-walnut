/**
 * A decision he answered reads as his answer, whichever way it was asked: the task's own question, a decision letter, a
 * Board choice (bare, and with the task's words on it), once by an option and once in words of his own. Right after his
 * press and drawn anew: its options with what each said, his pick marked, "Replied" and never "Acknowledged" (that is
 * only for a message he pressed Acknowledge on), and the decision once. 2026-12-25, a walk of the three doors.
 *
 * The real store writes each answer as its door does; the real card draws it, on a DOM. Invented garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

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
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-decision-answered-drawn'))
/** The page's switches of daily use. */
const flags: Record<string, boolean> = {}
const on = (k: string) => !!flags[k]
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: on, experimentalOn: on, experimentOnAt: (k: string) => (on(k) ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
const inbox: { letters: unknown[] } = { letters: [] }
vi.mock('../../web/src/components/inbox/letter-store', () => ({ getLetterSnapshot: () => inbox, loadLetters: async () => {}, subscribeLetters: () => () => {}, patchLetter: () => {} }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}

const { WALNUT_HOME } = await import('../../src/constants.js')
const { updateConfig } = await import('../../src/core/config-manager.js')
const { choiceHisWords, choiceOutcome, choiceThreadId, openChoiceThread } = await import('../../src/core/org/choice-thread-model.js')
const { settleHeldInWords } = await import('../../src/core/org/held-his-words.js')
const { writeHeldThread } = await import('../../src/core/org/held-threads.js')
const { letterThreadId, openLetterThread } = await import('../../src/core/org/letter-thread-model.js')
const { letterHisWords, letterOutcome } = await import('../../src/core/human-inbox/letter-threads.js')
const { prepareThreadCapture } = await import('../../src/core/org/thread-capture.js')
const { status5Of } = await import('../../src/core/org/thread-status5.js')
const { _forgetNumberMarks } = await import('../../src/core/org/thread-numbers.js')
const { _resetThreadsBackendForTesting } = await import('../../src/core/org/threads-backend.js')
const store = await import('../../src/core/org/threads-store.js')
const { refreshPromptInputs } = await import('../../src/core/sessions/prompt-inputs.js')

const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { setAnswerBeforeAsk } = await import('../../src/core/org/answer-before-ask-switch.js')
const { setChoiceReads } = await import('../../src/core/org/choice-reads-switch.js')
await import('../../web/src/components/org/reads-nothing-switch')
await import('../../web/src/components/org/holding-ack-switch')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
type Row = import('../../web/src/api/org-threads').OrgThread

const ASK = 'Do we take the old bench away on Friday?', WHY = 'It stands in the way of the new path.'
const OPTIONS = [{ id: 'yes', label: 'Take the bench away', detail: 'Costs one trip', recommended: true as const }, { id: 'no', label: 'Leave the bench', detail: 'The path goes around it' }]
const PICK = OPTIONS[1]!, TYPED = 'Ask the neighbour first, she may want it'
const T0 = Date.now() - 60 * 60_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
let NODE = '', n = 0
const by = () => `task:${NODE}` as const

const KINDS = ['the task asks', 'a letter', 'a Board choice', 'a Board choice with words'] as const
type Kind = typeof KINDS[number]
const isBoard = (k: Kind) => k.startsWith('a Board')
const read = async (id: string): Promise<Row> => {
  const t = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
  return { ...t, status5: status5Of(t as never, Date.now()) } as unknown as Row
}
const CHOICE = () => ({ board: 'board-beds', id: 'bench', task: NODE, title: ASK, options: OPTIONS.map((o) => ({ value: o.id, label: o.label })), recommended: 'yes' })
const LETTER = () => ({ id: 'lt-bench-1', task: NODE, subject: 'The old bench', detail: `**${ASK}** ${WHY}`, preview: `**${ASK}** ${WHY}`, createdAt: T0, options: OPTIONS.map(({ detail, ...o }) => ({ ...o, description: detail })) })

/** The decision asked through its door; its thread. */
async function asked(kind: Kind): Promise<string> {
  const NEEDS = { state: 'needs', ask: ASK, reply: `**${ASK}** ${WHY}`, user_kind: 'user_own', user_kind_why: 'Only the user decides about the bench' }
  if (kind === 'the task asks') {
    const thread = await store.openNodeThread(NODE, { title: 'The old bench', from: 'node', text: `**${ASK}** ${WHY}`, ...NEEDS, options: OPTIONS } as never, by())
    return thread.id
  }
  if (kind === 'a letter') {
    const id = letterThreadId('lt-bench-1')
    await writeHeldThread(NODE, id, (cur) => openLetterThread(cur, { letter: LETTER(), by: by(), at: at(1) } as never))
    return id
  }
  const id = choiceThreadId('board-beds', 'bench')
  await writeHeldThread(NODE, id, (cur) => openChoiceThread(cur, { choice: CHOICE(), by: by(), at: at(1) } as never))
  if (kind === 'a Board choice with words') await store.patchThread(NODE, id, { ...NEEDS, decision: 'same' } as never, by())
  return id
}
/** His answer, as its door stores it. */
async function answered(kind: Kind, id: string, words: string | null): Promise<void> {
  if (kind === 'the task asks') { await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: words ?? PICK.label, inChat: true, threadId: id, key: `qm-${n}` }))!.commit({ told: false } as never); return }
  const min = new Date().toISOString(), now = Date.parse(min)
  const answer = { option: words ? '' : PICK.id, ...(words ? { text: words } : { label: PICK.label }), at: min }
  const letter = { id: 'lt-bench-1', subject: 'The old bench', thread: words ? [{ from: 'human', text: words, at: now }] : [], ...(words ? {} : { answered: { actionId: PICK.id, label: PICK.label, at: now } }) } as never
  const [outcome, his, what] = isBoard(kind)
    ? [choiceOutcome(answer as never), words ? choiceHisWords('board-beds', 'bench', answer as never) : undefined, 'choice'] as const
    : [letterOutcome(letter, 'withdrawn')!, letterHisWords(letter), 'letter'] as const
  await writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, what, outcome, his, min); return r && { file: r.file, changed: 'settled' as const } })
}

let root: { render: (n: unknown) => void; unmount: () => void }, host: HTMLElement
let list: ReturnType<typeof useAckStay>
function List({ t }: { t: Row }) {
  const owner = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
  list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never, NODE)
  const drawn = list.state.threads!
  return list.provide(createElement('ul', { className: 'org-threads is-keys-below-list' }, drawn.map((x) => createElement(ThreadItem, { key: x.id, t: x, all: drawn, shared: new Set(), tasks: [owner], state: list.state, onFollowUp: async () => true, name: 'Garden', now: Date.now(), snoozed: false, owner, foldable: false, inList: true } as never)))) as never
}
const clear = async () => { await act(async () => { root.unmount() }); document.body.innerHTML = '' }
const mount = () => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
async function draw(t: Row, anew = false): Promise<void> {
  // As a reload: what the page keeps of how a card stood goes a tick after its last one left (drawn-open.ts useDrawnOpen).
  if (anew) { await clear(); await new Promise((r) => setTimeout(r, 0)); mount() }
  await act(async () => { root.render(createElement(MemoryRouter, null, createElement(List, { t }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
/** Every line he can open, opened. */
async function openAll(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const shut = [...host.querySelectorAll('[aria-expanded="false"]')].filter((k) => /Acknowledged|Replied|Request|messages|answered|bench/.test(k.textContent ?? ''))
    if (!shut.length) return
    await act(async () => { shut[0]!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  }
}
const boxes = () => [...host.querySelectorAll('[data-testid="org-thread-entry"]')]

beforeAll(() => { setReadsNothingRead(() => true); setAnswerBeforeAsk(true); setChoiceReads(true) })
afterAll(() => { setReadsNothingRead(() => false); setAnswerBeforeAsk(false); setChoiceReads(false) })
beforeEach(async () => {
  localStorage.clear()
  Object.assign(flags, Object.fromEntries(['threads', 'threads_card_boxes', 'threads_box_input', 'threads_one_card', 'threads_conversation_status', 'threads_requests', 'threads_ack_stays', 'threads_ack_clear',
    'threads_keys_below', 'threads_request_response', 'threads_time_view', 'threads_choice_reads_box', 'threads_holding_ack', 'threads_leave_at_once', 'brief_off', 'letters_as_threads', 'ask_threads', 'threads_answer_before_ask'].map((k) => [k, true])))
  NODE = `node-bench-${++n}`
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: false, brief_off: true, letters_as_threads: true } } as never)
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks()
  await refreshPromptInputs()
  inbox.letters = [{ id: 'lt-bench-1', type: 'action_required', createdAt: T0, sender: { taskId: NODE }, actions: LETTER().options, thread: [] }]
  mount()
})
afterEach(clear)
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** What a server that says how each question ended adds (`status5.ended`): every question of `t` ended `how`. */
const withEnded = (t: Row, how: 'replied' | 'history'): Row => {
  const asks = [t.opener, ...t.messages].flatMap((m) => ((m as { replies?: Array<{ id?: string; kind?: string }> } | undefined)?.replies ?? [])).filter((r) => r.kind === 'ask')
  return { ...t, status5: { ...(t as never as { status5: object }).status5, ended: { opener: how, ...Object.fromEntries(asks.map((r) => [r.id, how])) } } } as never
}
/** What he reads of the decision: its choices and what each said, the marked one, the words it is told with, and its box's own word. */
function decision() {
  const keys = [...host.querySelectorAll('[data-testid="org-answer-option"]')]
  const box = keys[0]?.closest('[data-testid="org-thread-entry"]') ?? [...host.querySelectorAll('[data-testid="org-thread-entry"]')].find((b) => b.textContent!.includes(WHY))
  return {
    options: keys.map((k) => k.textContent), details: keys.map((k) => k.getAttribute('data-detail')), off: keys.every((k) => k.hasAttribute('disabled')),
    picked: [...host.querySelectorAll('[data-chosen]')].map((k) => k.textContent), whys: boxes().map((b) => b.textContent).join('\n').split(WHY).length - 1,
    word: box?.querySelector('[data-testid="org-conversation-status"]')?.textContent ?? '', boxes: boxes().length, box: box?.textContent ?? '',
  }
}

const LABELS = OPTIONS.map((o) => o.label), DETAILS = OPTIONS.map((o) => o.detail)

describe.each(KINDS)('%s', (kind) => {
  it.each([['an option', null], ['his own words', TYPED]] as const)('answered with %s: his answer, right after it and drawn anew', async (_how, words) => {
    const id = await asked(kind)
    const before = await read(id), details = isBoard(kind) ? [null, null] : DETAILS, picked = words ? [] : [PICK.label]
    await draw(before)
    const waits = decision()
    expect(waits, 'while it waits').toMatchObject({ options: LABELS, details, off: false, picked: [] })

    const how = kind === 'the task asks' ? (words ? 'reply' : 'choice') : 'answer', said = words ?? PICK.label
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = list.state.hold!(id, how, said) })
    const asPressed = { options: LABELS, details, off: true, picked, boxes: waits.boxes, whys: waits.whys, word: 'Replied' }
    expect(decision(), 'at his press').toMatchObject(asPressed)
    expect(host.textContent!.includes(`Chose ${PICK.label}`), 'the option he chose is said').toBe(!words)

    await answered(kind, id, words)
    const after = await read(id)
    await act(async () => { settle!(true) })
    await draw(after)
    // Another option of a task's own question is his to pick until its agent writes (thread-repick.ts).
    const off = !(kind === 'the task asks' && !words)
    expect(decision(), 'as his answer is filed: one box, nothing beside it').toMatchObject({ ...asPressed, off })

    await draw(withEnded(after, 'replied'), true)
    await openAll()
    const now = decision()
    // Whether an answer is owed is the record's to say (thread-status5.ts unanswered), the same through every door: his words to a letter's decision said nothing once the page asked the record alone (2026-12-28).
    const owed = !!words
    expect(after.status5?.unanswered?.length ?? 0, 'as served').toBe(owed ? 1 : 0)
    expect(now, 'drawn anew, the server says he answered').toMatchObject({ options: LABELS, details, off, picked, word: owed ? '' : 'Replied' })
    // The open one marks the option below; the line it folds to names it (withoutPick).
    // His own words stand in it, still waiting for the reply: that is said beside them, once, and the question says he replied.
    if (words) for (const [said, n] of [[words, 1], ['No reply yet', owed ? 1 : 0], ...(owed ? [['Replied', 1] as const] : [])] as const) expect(now.box.split(said).length - 1, `${said} in ${now.box}`).toBe(n)
    if (kind !== 'a Board choice') expect(now.box, 'the choices stand with the words they were asked in').toContain(WHY)
    expect(now.box.match(/\d:\d\d [AP]M/g)!.length, 'a time for the question and one for his answer, none over no words').toBeLessThanOrEqual(2)
    expect(now.whys, 'said once').toBe(kind === 'a Board choice' ? 0 : 1)

    // Withdrawn, or another took its place: history, with nothing he pressed.
    await draw(withEnded(after, 'history'), true)
    await openAll()
    // Said beside the question itself, or on the line it folds to over words of his that wait; a bare Board choice under his own words has nothing left to say.
    const over = decision()
    expect(over, 'history').toMatchObject({ options: [], picked: [] })
    expect(host.textContent!.match(/[AP]M \u00b7 No longer asked|No longer asked \u00b7 1/g)?.length ?? 0, `history: ${host.textContent}`).toBe(kind === 'a Board choice' && words ? 0 : 1)

    // The agent said it is void, and why: said under the question itself, and with his words yet to read too (then it is an answer of the agent's).
    const why = 'The bed was sold.', isAsk = (r: Record<string, unknown>) => r.kind === 'ask'
    const took = (h: Record<string, unknown>, as: Record<string, unknown>) => ({ ...h, ...(Array.isArray(h.replies) ? { replies: (h.replies as Array<Record<string, unknown>>).map((r) => (isAsk(r) ? { ...r, ...as } : r)) } : {}) })
    const taken = (as: Record<string, unknown>) => { const t = withEnded(after, 'history') as unknown as Record<string, unknown>; return { ...t, ...(t.opener ? { opener: took(t.opener as Record<string, unknown>, as) } : {}), messages: (t.messages as Array<Record<string, unknown>>).map((m) => took(m, as)) } as unknown as Row }
    // A Board choice ends by its own item, never so.
    if (!isBoard(kind)) {
      for (const [as, says] of [[{ voidWhy: why }, `Reason: ${why}`], [{ voidWhy: why, kind: 'answer' }, `No longer asked: ${why}`]] as const) {
        await draw(taken(as), true)
        await openAll()
        // Over words of his that wait it is a line of its own in their Request, and opens there.
        const line = [...host.querySelectorAll('[data-testid="org-request-fold"]:not([data-open]) > [data-testid="org-request-read"]')].find((el) => el.textContent!.startsWith('No longer asked'))
        if (line) await act(async () => { line.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
        expect([...document.querySelectorAll('[data-testid="org-thread-taken-back"]')].map((x) => x.textContent), says).toEqual([says])
      }
    }
  })
})

describe.each([['his words opened it', false], ['the agent opened it', true]] as const)('two messages he has not read stand over the decision in its Request, %s', (_how, own) => {
  const NEWS = ['The first load of gravel is here.', 'The edge is dug.']
  /** The Request with its news and then the decision, as the store keeps them. */
  async function withNews(): Promise<string> {
    const id = 'th-0c0000000001', askId = 'ak-0c0000000001', words = `**${ASK}** ${WHY}`
    const reply = (k: number, min: number, more: object) => ({ name: `A${k}`, id: `rp-0c000000000${k}`, at: at(min), filedAt: at(min), placed: true, ...more })
    const replies = [...NEWS.map((text, i) => reply(i + 1, 10 + i, { kind: 'update', from: 'summary', text })), reply(3, 30, { kind: 'ask', from: 'ask', text: words, ask: ASK, askId, options: OPTIONS.map((o) => o.label) })]
    const said = { at: at(0), req: 1, round: 'A', replies }
    const thread = { id, title: 'The new path', titled: true, state: 'needs', createdAt: at(0), updatedAt: at(30), latest: 'Which bench goes', by: by(), ask: ASK, askId, needsAt: at(30), reply: words, replyAt: at(30), replyIs: 'reply', options: OPTIONS,
      ...(own ? { opener: { ...said, id: 'rp-0c0000000000', from: 'node', by: by(), text: 'The new path is under way.' }, messages: [] } : { messages: [{ ...said, id: 'tm-0c0000000001', text: 'make the new path', via: 'chat', readsNothing: true, asks: 'Make the new path' }] }) }
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [thread] }))
    return id
  }
  /** What the card says at its head and at each Request's name. */
  const said = () => [...host.querySelectorAll('[data-testid="org-thread-state"], .org-request-title')].map((x) => x.textContent ?? '').join(' | ')

  // 2026-12-29: his choice reads the news, and the head said WIP while the Request's own name said "Needs you" until a reload, with nothing left to press.
  it('his choice reads them too, and nothing on the card says it needs him once it is filed', async () => {
    const id = await withNews()
    await draw(await read(id))
    expect(said(), 'before').toMatch(/Needs you.*Request 1.*Needs you/)
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = list.state.hold!(id, 'choice', PICK.label) })
    await answered('the task asks', id, null)
    const after = await read(id)
    expect(Object.values(after.status5!.messages ?? {}), 'as served').not.toContain('read')
    await act(async () => { settle!(true) })
    await draw(after)
    expect(said(), 'as it is filed').not.toContain('Needs you')
    expect([...host.querySelectorAll('button')].map((b) => b.textContent), 'and nothing to acknowledge').not.toContain('Acknowledge')
    await draw(after, true)
    expect(said(), 'drawn anew').not.toContain('Needs you')
  })
})

describe('By conversation, he picks on one card and others ask the same decision', () => {
  const POTS = 'May I throw away the old pots?', POTS_ID = 'ak-0d0000000001', SHELF = 'Which wall takes the shelf?', WORDS = 'Five are cracked, two are whole.', SWEPT = 'The path to the gate is swept.'
  const id = (k: number) => `th-0d000000000${k}`
  const pots = { ask: POTS, askId: POTS_ID, options: ['Yes', 'No'] }, shelf = (k: number) => ({ ask: SHELF, askId: `ak-0d00000000s${k}`, options: ['The east wall', 'The door'] })
  type Q = { ask: string; askId: string; options: string[] }
  const reply = (k: number, i: number, min: number, more: object) => ({ name: `A${i}`, id: `rp-0d00000000${k}${i}`, at: at(min), filedAt: at(min), placed: true, ...more })
  const asks = (k: number, i: number, min: number, q: Q, more: object = {}) => reply(k, i, min, { kind: 'ask', from: 'ask', text: WORDS, ...q, ...more })
  const his = (k: number, i: number, min: number, title: string, replies: object[]) => ({ id: `tm-0d00000000${k}${i}`, at: at(min), text: `matter ${i}`, via: 'chat', req: i, round: 'AB'[i - 1], readsNothing: true, asks: title, replies })
  const needs = (q: Q, min: number) => ({ state: 'needs', ...q, needsAt: at(min), reply: WORDS, replyAt: at(min), options: q.options.map((label, i) => ({ id: `o${i + 1}`, label })), user_kind: 'user_own', user_kind_why: 'Only the user knows which pots stay' })
  const thread = (k: number, more: object) => ({ id: id(k), title: `Old pots ${k}`, titled: true, createdAt: at(0), updatedAt: at(40), latest: 'The old pots', by: by(), state: 'answered', ...more })
  const left = { undecided: true, keptOpen: at(42) }
  /** The cards: the one he picks on, one that asks the same alone, one with news over it, and four that ask a second question, the shared one first or last. */
  const CARDS = () => [
    thread(1, { ...needs(pots, 30), messages: [his(1, 1, 20, 'The old pots', [asks(1, 1, 30, pots)])] }),
    thread(2, { ...needs(pots, 30), messages: [his(2, 1, 20, 'The old pots', [asks(2, 1, 30, pots)])] }),
    thread(3, { ...needs(pots, 30), messages: [his(3, 1, 20, 'The old pots', [reply(3, 1, 25, { kind: 'update', from: 'summary', text: SWEPT }), asks(3, 2, 30, pots)])] }),
    ...[[pots, shelf(4), false], [shelf(5), pots, false], [pots, shelf(6), true], [shelf(7), pots, true]].map(([a, b, plain], i) => { const k = i + 4; return thread(k, { ...(plain ? needs(b as Q, 26) : {}), messages: [his(k, 1, 16, 'First', [asks(k, 1, 18, a as Q, left)]), his(k, 2, 24, 'Second', [asks(k, 1, 26, b as Q, plain ? {} : left)])] }) }),
  ]
  function Time({ rows }: { rows: Row[] }) {
    const owner = { id: NODE, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
    list = useAckStay({ threads: rows, error: null, update: async () => true, split: async () => true, heard: () => {} } as never, NODE)
    const root = { current: host as never }
    return list.provide(createElement(ConversationList, { threads: list.state.threads!, root, handle: null, name: NODE, waiting: 0, onNeeds: () => {}, shared: SHARED, owner, state: list.state, onFollowUp: async () => true, tasks: [owner], now: Date.now(), whole: () => null, toCard: () => {} } as never)) as never
  }
  const SHARED = new Set<string>()
  const show = async (rows: Row[]) => {
    await act(async () => { root.render(createElement(MemoryRouter, null, createElement(Time, { rows }))) })
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  }
  const items = () => [...host.querySelectorAll('[data-testid="thread-time-item"]')].map((el) => `${el.getAttribute('data-thread-id')!.slice(-1)} ${el.getAttribute('data-group')!.split('/').pop()}${el.classList.contains('is-line') ? ' LINE' : ''}`)

  // 2026-12-29: those under the edge of the window folded to a line as his pick ended them, and all he had under them came up by 1,085 px. A browser
  // tells of every item it is asked to watch at once, so each here is out of his sight.
  const Seen = globalThis.IntersectionObserver
  beforeEach(() => {
    globalThis.IntersectionObserver = class {
      constructor(private told: (seen: object[]) => void) {}
      observe(target: Element) {
        if (target.getAttribute('data-testid') !== 'thread-time-item') return
        target.getClientRects ??= (() => [{}]) as never
        setTimeout(() => act(async () => this.told([{ target, isIntersecting: false }])), 0)
      }
      unobserve() {}
      disconnect() {}
    } as never
  })
  afterEach(() => { globalThis.IntersectionObserver = Seen })

  it('each stays whole where it stood, in his sight or out of it, and no item comes or goes', async () => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: CARDS() }))
    const rows = async () => Promise.all(CARDS().map((c) => read(c.id)))
    await show(await rows())
    const before = items()
    expect(before.filter((x) => x.endsWith('LINE'))).toEqual([])
    let settle: ((ok?: boolean) => void) | undefined
    await act(async () => { settle = list.state.hold!(id(1), 'choice', 'Yes') })
    expect(items(), 'at his press').toEqual(before)
    await (await prepareThreadCapture({ task: { id: NODE, threads_on: true } as never, message: 'Yes', inChat: true, threadId: id(1), key: `qm-pots-${n}` }))!.commit({ told: false } as never)
    const after = await rows()
    await act(async () => { settle!(true) })
    await show(after)
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    expect(items(), 'as it is filed').toEqual(before)
  })
})
