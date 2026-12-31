/**
 * One row per message of a thread card (web/src/components/org/thread-message-rows.ts). Seen on
 * 2026-12-21: a For your information card whose boxes read "For your information", "Done", "In progress"
 * under a head that said it once, its first box empty but for "opened this" and an Acknowledge; and an
 * Acknowledge on the user's own message, where there is nothing for him to acknowledge.
 * Walked with real React on a DOM through the card every list draws (OrgThreads.tsx
 * ThreadItem), every way a list draws it (a Threads list, compact above a chat, a task below's card
 * (PoppedThreadCard.tsx), folded to its row), over every box shape: an empty opener, an opener that is
 * only the title, one that is only the Description, an opener he wrote, his message alone, his message
 * and a reply, AI words alone, a holding line, two replies, with numbered requests in every state. Fails
 * when a drawn box does not say its own status in exactly one word (required of every message since
 * 2026-12-22), over every message status and on the chat card too, or when a thread served
 * without the five-status leaves main's four words; when a box with no words of its own is drawn, when an Acknowledge
 * stands over no AI words for him, when the card's "Acknowledge n replies" counts other than its boxes'
 * Acknowledges. The chat card reads the same rule (its Acknowledge only over words of its own): its
 * source, read here. Invented garden data.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Drafts wait in localStorage: a store of its own here (this DOM gives none).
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
import { createElement, act } from '../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
// The threads the chat card reads (useOrgThreads); a card of a list is given its own.
const hold = { threads: [] as unknown[] }
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useOrgThreads: () => stateOf(...hold.threads) }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS } = await import('../../web/src/components/org/ack-stay')
const { NOW, BELOW, ID, TASK, at, owner } = await import('./helpers/reply-place-walk')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { conversationsOf } = await import('../../web/src/components/org/conversation-status')
const { status5Of, STATUS5_WORDS } = await import('../../src/core/org/thread-status5')
const { REQUEST_GROUP_LABEL } = await import('../../web/src/components/org/request-view-model')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  hold.threads = []
  vi.useRealTimers()
  for (const k of Object.keys(flags)) delete flags[k]
})

const stateOf = (...threads: unknown[]) => ({ threads, error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
const underStays = (tree: ReturnType<typeof createElement>) =>
  createElement(AckStaysStoreContext.Provider, { value: { get: () => NO_STAYS as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: NO_STAYS as never }, tree))


const WAYS = ['list', 'compact', 'below', 'folded'] as const
type Way = (typeof WAYS)[number]
async function draw(t: Record<string, unknown>, way: Way): Promise<Element> {
  const task = owner(false)
  const row = way === 'below' ? { ...t, owner: { task_id: BELOW, title: 'Bed two' } } : t
  const card = createElement(ThreadItem, {
    t: row as never, all: [row as never], shared: new Set(), tasks: [task], state: stateOf(row), onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task,
    foldable: way === 'folded', inList: way !== 'compact', ...(way === 'compact' ? { compact: { onShowAll: () => {} } } : {}),
  })
  await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(card))) })
  const close = way === 'folded' ? host.querySelector('[data-testid="org-thread-close"]') : null
  if (close) await act(async () => { close.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  return host
}
/** The chat card of the reply `text` of the one thread `t`, as the chat draws it. */
async function drawChat(t: Record<string, unknown>, text: string): Promise<Element> {
  hold.threads = [t]
  const card = createElement(ChatThreadCard, { piece: { kind: 'card' as const, thread: ID, text, closed: true }, rowAt: at(27), rowId: 'msg-mulch-1', rowStreaming: false, scope: 'card-0', streaming: false, md: {} })
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value: { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow } as never }, card))) })
  return host
}
/** The thread as the server serves it with threads_conversation_status on. */
const served = (t: Record<string, unknown>) => ({ ...t, status5: status5Of(t as never, NOW) })
const threadOf = (shape: Record<string, unknown>) => {
  const messages = (shape.messages as unknown[]) ?? []
  return { id: ID, title: TITLE, titled: true, createdAt: at(90), updatedAt: at(5), state: 'answered', tno: messages.length + 1, ...shape }
}
const turnOn = () => { for (const k of Object.keys(flags)) delete flags[k]; for (const k of ON) flags[k] = true }

const TITLE = 'Mulch for the roses'
const DESC = 'Which mulch the roses get before the frost, and how deep.'
const reply = (name: string, min: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(min), filedAt: at(min), kind, text, from: 'answer', ...more })
const numbered = (id: string, n: number, min: number, text: string, answer?: string, more: Record<string, unknown> = {}) => ({
  id, at: at(min), text, via: 'chat', req: n, round: String.fromCharCode(64 + n),
  ...(answer ? { answer: { text: answer, at: at(min - 3) }, replies: [reply(`${String.fromCharCode(64 + n)}1`, min - 3, 'answer', answer)] } : { replies: [] }), ...more,
})
const opener = (text: string, by = 'agent') => ({ text, at: at(80), from: 'node', by })
const done = { readAt: at(4) }
const A1 = 'The beds are mulched; the roses take pine bark next week.'
const NINE = [reply('A1', 60, 'update', A1, { from: 'opener' }), ...Array.from({ length: 8 }, (_, i) => reply(`A${i + 2}`, 59 - i, 'answer', `Step ${i + 2} of the mulching is done.`, { acted: { at: at(50 - i), how: 'ack' } }))]
/** Every box shape, as one thread each. */
const SHAPES: Record<string, Record<string, unknown>> = {
  emptyOpener: { opener: opener(''), messages: [numbered('tm-0c1d2e3f5c01', 1, 30, 'How thick a layer?', 'Five centimetres.')] },
  titleOpener: { opener: opener(TITLE), messages: [numbered('tm-0c1d2e3f5c02', 1, 30, 'How thick a layer?', 'Five centimetres.')] },
  descriptionOpener: { description: DESC, opener: opener(DESC), messages: [numbered('tm-0c1d2e3f5c03', 1, 30, 'How thick a layer?', 'Five centimetres.')] },
  hisOpener: { opener: opener('Please find out which mulch suits the roses.', 'human'), messages: [] },
  hisOnly: { state: 'working', messages: [numbered('tm-0c1d2e3f5c04', 1, 30, 'Is the bark here yet?')] },
  hisAndReply: { messages: [numbered('tm-0c1d2e3f5c05', 1, 30, 'How thick a layer?', 'Five centimetres, clear of the stems.')] },
  aiOnly: { opener: opener('The roses need mulch before the frost: pine bark, five centimetres.'), messages: [] },
  holding: { state: 'working', messages: [{ id: 'tm-0c1d2e3f5c06', at: at(30), text: 'Is the bark here yet?', via: 'chat', answer: { text: 'Still waiting on the delivery.', at: at(27), interim: true } }] },
  twoReplies: { opener: opener(TITLE), messages: [numbered('tm-0c1d2e3f5c07', 1, 40, 'How thick a layer?', 'Five centimetres.'), numbered('tm-0c1d2e3f5c08', 2, 30, 'And for the hedge?', 'Three centimetres.'), numbered('tm-0c1d2e3f5c09', 3, 20, 'Thanks, that is all.', 'Glad it helped.', done)] },
  // The real card's shape (2026-12-21, counts and kinds only): its opener says only the title and carries nine
  // replies, A1 an update he has not acted on, A2..A9 acted; once with the summary saying A1's words, once without.
  nineReplies: { tno: 2, opener: { ...opener(TITLE), req: 1, round: 'A', replies: NINE }, messages: [] },
  nineRepliesSummary: { tno: 2, reply: A1, replyIs: 'reply', replyAt: at(60), opener: { ...opener(TITLE), req: 1, round: 'A', replies: NINE }, messages: [] },
  // An unread answer that only repeats the title, and an unread update that only repeats the Description beside two
  // answers (review r2, M1): never dropped, never left without its Acknowledge, counted by the card's key.
  answerRepeatsTitle: { messages: [numbered('tm-0c1d2e3f5c0b', 1, 30, 'Mulch now?', TITLE)] },
  updateRepeatsDescription: { description: DESC, reply: DESC, replyIs: 'reply', replyAt: at(10), messages: [numbered('tm-0c1d2e3f5c0c', 1, 40, 'How thick a layer?', 'Five centimetres.'), numbered('tm-0c1d2e3f5c0d', 2, 30, 'And for the hedge?', 'Three centimetres.')] },
  // A task below's card that carries a result to his thread, its words all his (review r2, M2).
  hisCarried: { opener: opener('Please find out which mulch suits the roses.', 'human'), messages: [], carries: 'task-bed-2' },
  needs: { state: 'needs', messages: [numbered('tm-0c1d2e3f5c0a', 1, 30, 'Mulch now or after the rain?', undefined, { replies: [reply('A1', 27, 'ask', 'Now, or after the rain?', { from: 'ask', options: ['Now', 'After'] })] })] },
}
/** The shapes whose words are all his: no Acknowledge anywhere on them. */
const HIS = ['hisOpener', 'hisOnly', 'hisCarried']
/** The shapes with unread answers: how many Acknowledges a Threads list card draws for them at least. */
// The update's: its first answer is read by the later message after it (thread-view.ts exchangesOf `later`).
const UNREAD: Record<string, number> = { answerRepeatsTitle: 1, updateRepeatsDescription: 2 }
const ON = ['threads_reply_is_card', 'threads_one_card', 'threads_ack_stays', 'threads_holding_ack', 'threads_fold_by_state', 'threads_card_boxes', 'threads_conversation_status', 'threads_box_input', 'threads_ack_every_card', 'ask_threads', 'threads_chat_cards', 'threads_choice_reads_box']

/** A message's own status, in his words, never WIP (its Request's or thread's word, 2026-12-24); and main's four, on a thread served without the five-status. */
const FIVE = new RegExp(`^(${STATUS5_WORDS.decide}|${STATUS5_WORDS.read}|${STATUS5_WORDS.wait}( until .+)?|${STATUS5_WORDS.acknowledged})$`)
const FOUR = new RegExp(`^(${Object.entries(REQUEST_GROUP_LABEL).filter(([s]) => s !== 'working').map(([, w]) => w).join('|')})$`)
const wordsIn = (el: Element) => Array.from(el.querySelectorAll('[data-testid="org-conversation-status"]')).map((x) => (x.textContent ?? '').trim())
/** What is wrong with one drawn card, in words. */
function wrongOf(card: Element, name: string, way: string, t: Record<string, unknown>): string[] {
  const out: string[] = []
  const boxes = Array.from(card.querySelectorAll('[data-testid="org-thread-entry"]'))
  let acks = 0
  for (const b of boxes) {
    const at = `${name} box ${b.getAttribute('data-entry')}`
    const said = wordsIn(b)
    // Served the five-status, a box says one, or none while its work runs; without it, a thread with request data keeps main's words,
    // WIP among them no more, and one with none says none.
    const older = conversationsOf(t as never) && !b.classList.contains('is-combined')
    if (t.status5 ? said.length > 1 || said.some((w) => !FIVE.test(w)) : older ? said.length > 1 || said.some((w) => !FOUR.test(w)) : said.length) out.push(`${at}: says ${JSON.stringify(said)} for its status`)
    const ai = !!b.querySelector('[data-testid="org-thread-reply"], [data-testid="org-thread-live"]')
    const his = !!b.querySelector('[data-testid="org-thread-bubble"]')
    // A decision speaks by its question and its choices (it asks him to decide).
    const decides = b.getAttribute('data-kind') === 'decision' || b.getAttribute('data-entry') === 'decision'
    if (!ai && !his && !decides && !b.querySelector('.org-thread-box-handed')) out.push(`${at}: drawn with no words of its own`)
    const ack = b.querySelector('[data-testid="org-thread-entry-ack"]')
    if (ack) acks++
    if (ack && t.status5 && said[0] !== STATUS5_WORDS.read) out.push(`${at}: an Acknowledge beside "${said[0]}"`)
    if (ack && (!ai || HIS.includes(name))) out.push(`${at}: an Acknowledge over no AI words for him`)
  }
  // The card's own Acknowledge reads the words its head draws (an opener that is only the title is the AI's words for
  // him there): none on a card whose words are all his.
  if (HIS.includes(name) && card.querySelector('[data-testid="org-thread-ack"]')) out.push(`${name}: the card's Acknowledge over none of the AI's words`)
  const all = card.querySelector('[data-testid="org-thread-ack-all"]')
  const keys = acks + card.querySelectorAll('[data-testid="org-thread-ack"]').length
  if (way === 'list' && UNREAD[name] && keys < UNREAD[name]!) out.push(`${name}: ${keys} Acknowledges for ${UNREAD[name]} unread answers`)
  if (way === 'list' && name === 'updateRepeatsDescription' && !card.querySelector('[data-testid="org-thread-entry"][data-kind="update"] [data-testid="org-thread-entry-ack"]')) out.push(`${name}: the unread update is not drawn with its Acknowledge`)
  if (all && card.querySelector('[data-testid="org-thread-ack"]')) out.push(`${name}: a plain Acknowledge beside "Acknowledge n replies"`)
  if (all && Number(all.getAttribute('data-n')) !== acks) out.push(`${name}: "Acknowledge ${all.getAttribute('data-n')} replies" over ${acks} box Acknowledges`)
  return out
}

describe('one row per message: its own status on every box, no empty box, an Acknowledge only over AI words for him', () => {
  for (const way of WAYS) {
    it(`${way}: every box shape, served the five-status or not`, async () => {
      const wrong: string[] = []
      for (const [name, shape] of Object.entries(SHAPES)) for (const t of [served(threadOf(shape)), threadOf(shape)]) {
        turnOn()
        const el = await draw(t, way)
        const card = el.querySelector('[data-testid="org-thread"], [data-testid="org-thread-popped"]')
        if (card) wrong.push(...wrongOf(card, 'status5' in t ? name : `${name} (not served)`, way, t))
        await act(async () => { root!.render(null) })
      }
      expect(wrong).toEqual([])
    })
  }

  // One thread per message status: his ask and what the node said to it.
  const UNTIL = new Date(NOW + 3 * 3_600_000).toISOString()
  const SAID = 'Five centimetres, clear of the stems.'
  const asked = (replies: unknown[], more: Record<string, unknown> = {}, answer?: Record<string, unknown>) =>
    threadOf({ messages: [numbered('tm-0c1d2e3f5c0e', 1, 30, 'How thick a layer?', undefined, { replies, ...(answer ? { answer: { text: SAID, at: at(27), ...answer } } : {}) })], ...more })
  const STATUSES: Array<[string, Record<string, unknown>, RegExp | null]> = [
    ['decide', asked([reply('A1', 27, 'ask', SAID, { id: 'rp-1', from: 'ask', options: ['Now', 'After'] })], { state: 'needs', ask: SAID, options: [{ id: 'now', label: 'Now' }, { id: 'after', label: 'After' }] }), /^Needs you$/],
    ['read', asked([reply('A1', 27, 'answer', SAID, { id: 'rp-1' })], {}, {}), /^Needs you$/],
    ['wait', asked([reply('A1', 27, 'answer', SAID, { id: 'rp-1', snoozed: { until: UNTIL, by: 'person', at: at(5) } })], {}, {}), /^Snoozed until \S/],
    ['acknowledged', asked([reply('A1', 27, 'answer', SAID, { id: 'rp-1', acted: { at: at(5), how: 'ack' } })], { messages: [{ ...numbered('tm-0c1d2e3f5c0e', 1, 30, 'How thick a layer?', SAID, done), replies: [reply('A1', 27, 'answer', SAID, { id: 'rp-1', acted: { at: at(5), how: 'ack' } })] }] }), /^Acknowledged$/],
    ['wip', asked([], { state: 'working' }), null],
    ['wip on a holding reply', asked([reply('A1', 27, 'working', SAID, { id: 'rp-1' })], { state: 'working' }, { interim: true }), null],
  ]
  for (const way of ['list', 'below'] as const) for (const [name, t, word] of STATUSES) {
    it(`${way}: a box whose message is ${name} says ${word ? 'so' : 'nothing: WIP is its Request\'s or its thread\'s'}`, async () => {
      turnOn()
      const card = await draw(served(t), way)
      // One he has read is behind Earlier: opened as he opens it.
      const earlier = card.querySelector('[data-testid="org-thread-history"]')
      if (earlier && earlier.getAttribute('aria-expanded') !== 'true') await act(async () => { earlier.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
      const said = wordsIn(card)
      if (!word) { expect(said).toEqual([]); return }
      expect(said.length, 'a drawn status').toBeGreaterThan(0)
      // The open decision stands in a box of its own: one box alone asks him, and his question it was filed under says nothing.
      if (name === 'decide') { expect(said.map((w) => w.trim())).toEqual(['Needs you']); return }
      for (const w of said) expect(w).toMatch(word)
    })
  }
  for (const [name, t, word] of STATUSES.filter(([n]) => n !== 'wip')) {
    it(`the chat card: a reply that is ${name} says ${word ? 'so' : 'no WIP of its own'}`, async () => {
      turnOn()
      const el = await drawChat(served(t), SAID)
      // One message, one status: in the head where the thread's says that very word, else in the row of its keys, or on the label of one he greyed.
      const said = Array.from(el.querySelectorAll('[data-testid="org-thread-state"], [data-testid="chat-thread-card-conversation"], [data-testid="thread-ack-stay-label"]')).map((e) => (e.textContent ?? '').trim())
      if (!word) { expect(el.querySelector('[data-testid="chat-thread-card-conversation"]')?.textContent ?? '').not.toMatch(/WIP/); return }
      // A read the store records with no press of his says "Read" on the greyed card (chat-thread-card-grey.ts).
      expect(said.filter((w) => word.test(w) || (name === 'acknowledged' && w === 'Read')), said.join(' | ')).toHaveLength(1)
    })
  }

  it('a Request card never says WIP: no answer, only holding words, or an answer elsewhere', async () => {
    for (const [name, t] of STATUSES.filter(([, , w]) => !w)) {
      turnOn()
      for (const k of ['threads_request_response', 'threads_keys_below']) flags[k] = true
      const card = await draw(served(t), 'below')
      expect(card.querySelector('[data-request]'), name).toBeTruthy()
      expect(wordsIn(card), name).toEqual([])
      expect(card.querySelector('[data-testid="org-thread-state"]')?.textContent, `${name}: the thread's head`).toMatch(/WIP/)
    }
  })

  it('the chat card: its one answer keeps its Acknowledge whatever it repeats, and its status is the one rule\'s', () => {
    const src = fs.readFileSync('web/src/components/sessions/chat-thread-card.tsx', 'utf8')
    expect(src).toMatch(/const boxAck = asks\.ack && !bare \? ack : null;/)
    expect(src).toMatch(/const markKey = markAck && asks\.ack \?/)
    expect(src).toMatch(/onMessage\(standing\?\.said \?\? \(answer \? boxStatusOf\(conv, \{ key: answer\.box, ack: answer\.ack \}\) : null\)\)/)
    expect(src).toMatch(/<ConversationWord \{\.\.\.says\}/)
  })
  it('a stuck field keeps an opaque ground while the card is greyed (review r2, M3: the stay clears every ground inside it)', () => {
    const css = fs.readFileSync('web/src/styles/thread-card-boxes.css', 'utf8')
    expect(css).toMatch(/\.org-thread\[data-ack-stay\] > \.org-thread-follow\.is-card-field \{ background-color: var\(--ack-stay-ground\) !important; \}/)
    // It outranks the stay's clearing rule (thread-ack-stay.css: .org-thread[data-ack-stay] *:not(...), three classes).
    expect(fs.readFileSync('web/src/styles/thread-ack-stay.css', 'utf8')).toMatch(/\.org-thread\[data-ack-stay\] \*:not\(\.thread-ack-stay-key\)[^{]*\{\s*background-color: transparent !important;/)
  })
})

describe('the model itself (pure)', async () => {
  const { messageRowOf, messageRowsOf, saysToHim } = await import('../../web/src/components/org/thread-message-rows')
  const card = { title: TITLE, description: DESC, hisOpener: false }
  const box = (more: Record<string, unknown>) => ({ key: 'k', ackId: 'k', kind: 'answer', messages: [], at: at(5), ack: { id: 'k', at: at(5) }, ...more }) as never
  it('who and what each row asks', () => {
    expect(messageRowOf(box({ kind: 'decision', ack: null }), card)).toEqual({ who: 'ai', asks: 'decide', drawn: true })
    expect(messageRowOf(box({ text: 'Five centimetres.' }), card)).toEqual({ who: 'ai', asks: 'read', drawn: true })
    expect(messageRowOf(box({ kind: 'opener', text: TITLE }), card)).toEqual({ who: 'ai', asks: null, drawn: false })
    expect(messageRowOf(box({ kind: 'opener', text: ` ${DESC} ` }), card)).toEqual({ who: 'ai', asks: null, drawn: false })
    // Any other message that says those words is one of its own, read or not.
    expect(messageRowOf(box({ kind: 'update', text: DESC, ack: null }), card)).toEqual({ who: 'ai', asks: null, drawn: true })
    expect(messageRowOf(box({ kind: 'opener', text: 'Find the mulch.' }), { ...card, hisOpener: true })).toEqual({ who: 'him', asks: null, drawn: true })
    expect(messageRowOf(box({ kind: 'waiting', messages: [{ id: 'tm-1' }] }), card)).toEqual({ who: 'him', asks: null, drawn: true })
    expect(messageRowOf(box({ live: true }), card)).toEqual({ who: 'ai', asks: 'read', drawn: true })
  })
  it('the boxes as drawn: an empty row gone, an Acknowledge only where it asks a read, the same object when nothing changes', () => {
    const kept = { decision: null, open: [box({ text: 'Five centimetres.' })], earlier: [] }
    expect(messageRowsOf(kept, card)).toBe(kept)
    const b = messageRowsOf({ decision: null, open: [box({ kind: 'opener', text: '' }), box({ kind: 'waiting', messages: [{ id: 'tm-1' }] })], earlier: [] }, card)
    expect(b.open.map((x: { kind: string; ack: unknown }) => [x.kind, x.ack])).toEqual([['waiting', null]])
  })
  it('the card\'s own Acknowledge has AI words to read: an opener that is only the title is the AI\'s (the head says it), his words alone are not', () => {
    expect(saysToHim({ decision: null, open: [box({ kind: 'opener', text: TITLE })], earlier: [] }, card)).toBe(true)
    expect(saysToHim({ decision: null, open: [box({ kind: 'opener', text: 'Find the mulch.' }), box({ kind: 'waiting', messages: [{ id: 'tm-1' }] })], earlier: [] }, { ...card, hisOpener: true })).toBe(false)
  })
})
