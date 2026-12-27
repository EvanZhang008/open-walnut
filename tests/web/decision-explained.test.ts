/**
 * A decision that waits on him is drawn with its explanation (2026-12-26: on two of 88 waiting cards the question and its
 * options stood there and the words he chooses by were nowhere). Its message is known by its id or by the question it asks
 * (choice-reads.ts questionMessage), so the words are its own whatever the thread was told since; they are left out of its
 * box only where the same card draws them whole. The store's own writes make the cards at random: asked again under
 * another id, named anew, with updates and a merge between, the explanation beginning with the question in bold. Every
 * card is drawn by real React, as each view draws it. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { heldDecisionOf } = await import('../../web/src/components/org/thread-decision-words')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { fileMessage, mergeThreads } = await import('../../src/core/org/threads-model')
const { withRequests } = await import('../../src/core/org/thread-requests-write')
const { requestSwitches } = await import('../helpers/request-page')
const { seeded } = await import('../helpers/made-up-threads')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ASK = 'Your call: send the two drafts below to Rosa for review?', PICKS = ['Send both', 'Beds only', 'Neither']
const ON = ['threads_ack_stays', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_ack_every_card']

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as Loose).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  requestSwitches(true)
  for (const k of ON) flags[k] = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  requestSwitches(false)
  for (const k of Object.keys(flags)) delete flags[k]
})


const ID = 'th-0c1b2c3d9001', OTHER = 'th-0c1b2c3d9002'
/** One card as the store's own writes leave it */
class Card {
  file: Loose = { version: 1, taskId: 'garden', threads: [] }
  marks: Loose = { req: 1, thread: 1 }
  min = 12_000
  asks = 0
  did: string[] = []
  get t(): Loose { return this.file.threads.find((x: Loose) => x.id === ID) }
  put(threads: Loose[]): void { const r = withRequests(this.file, { ...this.file, threads }, { node: 'garden', marks: this.marks, at: at(this.min) } as never) as Loose; this.file = r.file; this.marks = r.marks }
  set(id: string, f: Loose): void { this.put(this.file.threads.map((x: Loose) => (x.id === id ? { ...x, ...f, updatedAt: at(this.min) } : x))) }
  step(what: string, by = 60): void { this.did.push(what); this.min -= by }
  question(why: string, askId?: string): Loose {
    return { state: 'needs', needsAt: at(this.min), ask: ASK, askId: askId ?? `ask-0c1b2c3d${++this.asks}`, options: PICKS.map((label, i) => ({ id: `o${i + 1}`, label, ...(i ? {} : { recommended: true }) })), reply: why, replyAt: at(this.min), reply_by: 'agent' }
  }
  /** The agent of a task opens it with the question. */
  opens(why: string): this {
    this.step('open')
    this.put([{ id: ID, title: 'Drafts for Rosa', titled: true, createdAt: at(this.min), updatedAt: at(this.min), by: 'agent', messages: [], opener: { text: why, at: at(this.min), from: 'task', by: 'agent' }, ...this.question(why) }, ...this.file.threads])
    return this
  }
  /** It asks the same question once more: as the same decision, or as a new one. */
  again(why: string, same = false): this { this.step(same ? 'again, same id' : 'again'); this.set(ID, this.question(why, same ? this.t.askId : undefined)); return this }
  /** The question it asks gets another id, and the time it was put with it (a task's report that asks it still). */
  renamed(): this { this.step('renamed'); this.set(ID, { askId: `ask-0c1b2c3d${++this.asks}`, needsAt: at(this.min) }); return this }
  says(text: string): this { this.step('update'); this.set(ID, { state: 'answered', reply: text, replyAt: at(this.min), reply_by: 'agent' }); return this }
  /** Something it says while the question stands. */
  adds(text: string): this { this.step('said since'); this.set(ID, { reply: text, replyAt: at(this.min), reply_by: 'agent' }); return this }
  /** Another thread with news of its own, and words of his, joins it. */
  other(his: boolean): this {
    this.step('other')
    this.put([...this.file.threads, { id: OTHER, title: 'Draft folder', titled: true, createdAt: at(this.min), updatedAt: at(this.min), by: 'agent', state: 'answered', messages: [], opener: { text: 'The draft folder is closed.', at: at(this.min), from: 'task', by: 'agent' }, reply: 'The draft folder is closed.', replyAt: at(this.min), reply_by: 'agent' }])
    if (his) { this.step('his'); this.put((fileMessage(this.file, { text: 'open the folder', via: 'follow-up', at: at(this.min), threadId: OTHER } as never) as Loose).file.threads) }
    for (const n of [1, 2, 3]) { this.step('its news'); this.set(OTHER, { state: 'answered', reply: `Folder step ${n} is through.`, replyAt: at(this.min), reply_by: 'agent' }) }
    return this
  }
  merged(): this { this.step('merge'); this.put(mergeThreads(this.file, OTHER, ID, 'human' as never, at(this.min)).file.threads as never); return this }
  /** He read what is on it, its question too, and chose nothing. */
  read(): this {
    this.step('read')
    const done = (h: Loose) => (h?.replies ? { ...h, replies: h.replies.map((r: Loose) => (r.acted ? r : { ...r, acted: { at: at(this.min), how: 'ack' } })) } : h)
    this.file = { ...this.file, threads: this.file.threads.map((t: Loose) => ({ ...t, opener: done(t.opener), messages: t.messages.map(done) })) }
    return this
  }
  /** He answers it in his own words. */
  answered(): this { this.step('answered'); this.put((fileMessage(this.file, { text: 'ask me next week', via: 'follow-up', at: at(this.min), threadId: ID, answers: { ask_id: this.t.askId } } as never) as Loose).file.threads); return this }
  /** The same question is put to him again with nothing said under it. */
  bare(): this { this.step('bare'); this.set(ID, { state: 'needs', needsAt: at(this.min), ask: ASK, askId: `ask-0c1b2c3d${++this.asks}`, options: PICKS.map((label, i) => ({ id: `o${i + 1}`, label })) }); return this }
  /** The ids the thread and its question carry no longer agree, as an earlier release left them. */
  drift(way: number): this {
    this.did.push(`drift ${way}`)
    const asks = [this.t.opener, ...this.t.messages].flatMap((h: Loose) => h?.replies ?? []).filter((r: Loose) => r.kind === 'ask'), last = asks[asks.length - 1]
    if (way === 1) this.t.askId = 'ask-0c1b2c3d99'
    if (way === 2) delete last.askId
    if (way === 3) delete this.t.askId
    if (way === 4) { this.t.askId = 'ask-0c1b2c3d99'; this.t.needsAt = at(this.min + 5000) }
    return this
  }
  /** What its newest asking says, as the store keeps it. */
  get asked(): string { const asks = [this.t.opener, ...this.t.messages].flatMap((h: Loose) => h?.replies ?? []).filter((r: Loose) => r.kind === 'ask').sort((a: Loose, b: Loose) => a.at.localeCompare(b.at)); return asks[asks.length - 1].text }
  get page(): Loose { return { ...this.t, status5: status5Of(this.t as never, NOW) } }
}

const VIEWS = ['its card in the list', 'by conversation', 'the decision alone, as in the chat', 'the card of a task below'] as const
/** The task whose list draws a card of a task below it. */
const LEAD = { id: 'garden', title: 'Garden', status: 'todo', phase: 'TODO' }
async function draw(view: typeof VIEWS[number], own: Loose): Promise<string> {
  const below = view === VIEWS[3], t = below ? { ...own, owner: { task_id: 'task-beds', title: 'Beds' } } : own
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }
  const all = { t, shared: new Set(), tasks: [], state, onFollowUp: () => {}, now: NOW, owner: below ? LEAD : undefined }
  const el = view === VIEWS[0] || below ? createElement(ThreadItem, { ...all, all: [t], name: 'Garden', snoozed: false, foldable: false } as never)
    : view === VIEWS[1] ? createElement(ConversationList, { ...all, threads: [t], root: { current: host }, handle: null, name: 'Garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
      : createElement(ThreadDecisionOnly, { ...all, said: '' } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, el)) })
  const text = host.textContent ?? ''
  await act(async () => { root!.unmount() })
  root = createRoot(host)
  return text
}

const END = 'so Rosa reads that one last.'
/** An explanation as agents write one: the question first, in bold or not, or no question at all. */
const why = (n: number, how: number): string => `${how < 0.6 ? `**${ASK}** ` : how < 0.8 ? `${ASK}\n\n` : ''}I suggest both, round ${n}.\n\n| Draft | Length |\n|---|---|\n| Beds | 2 pages |\n\nThe path one waits for the gravel price, ${END}`

const times = (words: string, text: string): number => text.split(words).length - 1
const FIRST = 'Two drafts are ready, and Rosa saw neither.', NEWS = 'The gravel price came in today.'

describe.each(VIEWS)('%s', (view) => {
  it.each<[string, () => Card, string]>([
    ['begins with the question in bold, after a merge and an unread update, the thread naming it by another id', () => new Card().other(true).opens(FIRST).merged().says(NEWS).again(why(1, 0)).drift(1), END],
    ['is of the same question asked again a week later, without its words', () => new Card().opens(FIRST).again(why(1, 1)).drift(2), END],
    ['is of an asking that has the id of the older one it took the place of no more', () => new Card().opens(FIRST).again(why(1, 0), true).drift(4), END],
    ['is of the newest asking, an older one left open by its mark', () => new Card().opens(FIRST).says(NEWS).again(why(1, 0)).drift(1), END],
    ['is of an asking the thread names as it should', () => new Card().opens(FIRST).again(why(1, 0)), END],
  ])('the explanation %s: with the question and its options, once', async (_what, make, words) => {
    const text = await draw(view, make().page)
    expect(PICKS.every((p) => text.includes(p)), text).toBe(true)
    expect(times(words, text), text).toBe(1)
  })
})

it('the decision alone says the newest explanation, never the one of an asking it took the place of', async () => {
  const text = await draw(VIEWS[2], new Card().opens(FIRST).says(NEWS).again(why(1, 0)).drift(1).page)
  expect([times(END, text), times(FIRST, text), times(NEWS, text)], text).toEqual([1, 0, 0])
})

it('a task\'s own ask on the thread, put again under another id: its words are what it is explained by', () => {
  const c = new Card().opens(FIRST).again(why(1, 0)), held = { id: 'ask-0c1b2c3d77', ask: ASK, was: 'answered' }
  const t = { ...c.t, heldAsk: held, reportAsk: { id: held.id, ask: ASK, at: at(12_000) } }
  expect(heldDecisionOf(t as never, ASK)).toMatchObject({ detail: why(1, 0), summaryHere: true })
  // No message of its own is left on it: a summary that holds the question, in bold, is no other message's words.
  expect(heldDecisionOf({ ...t, opener: { ...t.opener, replies: [{ name: 'A1', id: 'rp-1', at: at(9000), filedAt: at(9000), kind: 'update', from: 'summary', text: NEWS }] } } as never, ASK)).toMatchObject({ detail: why(1, 0), summaryHere: true })
})

it('cards made at random by the store\'s writers: whatever came between, each view explains the decision that waits', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = seeded(seed), c = new Card(), merges = r() < 0.5
    if (merges) c.other(r() < 0.5)
    c.opens(r() < 0.5 ? FIRST : why(0, r()))
    if (merges) c.merged()
    for (let i = 0, k = Math.floor(r() * 4); i < k; i++) {
      const what = r()
      if (what < 0.35) c.says(`The gravel price came in, try ${i}.`)
      else if (what < 0.42) c.read()
      else if (what < 0.5) c.answered()
      else if (what < 0.65) c.renamed()
      else c.again(why(i + 1, r()), what < 0.8)
    }
    c.again(why(9, r()), r() < 0.4)
    if (r() < 0.4) c.renamed()
    if (r() < 0.25) c.answered().bare()
    else if (r() < 0.15) c.bare()
    if (r() < 0.3) c.adds('The post office is open till six.')
    if (r() < 0.3) c.read()
    if (r() < 0.4) c.drift(1 + Math.floor(r() * 4))
    const t = c.page, words = c.asked.includes(END) ? END : c.asked
    for (const view of VIEWS) {
      const text = await draw(view, t)
      expect(PICKS.every((p) => text.includes(p)) && text.includes(words), `${seed}, ${view}, after ${c.did.join(', ')}: ${text}`).toBe(true)
    }
  }
}, 60_000)

// The two cards of 2026-12-26, as the store holds them: the question the card asks now has an id of its own, and the task's report still
// names the older one, in other words.
describe.each(VIEWS)('%s, as two real cards are stored', (view) => {
  const OLD = 'Shall Rosa see the two drafts?', oldAsk = (c: Card, late: boolean) => ({ id: 'ask-0c1b2c3d1', at: late ? at(c.min - 1) : at(11_940), ask: OLD, ...(late ? {} : { options: ['Both', 'Beds', 'None'] }) })
  const opened = (c: Card) => { c.opens(FIRST); c.t.ask = OLD; c.t.opener.replies.find((r: Loose) => r.kind === 'ask').ask = OLD; return c }
  it('the explanation begins with the question, after a merge and an unread update', async () => {
    const c = opened(new Card().other(true)).merged().says(NEWS).again(why(1, 0))
    const text = await draw(view, { ...c.page, reportAsk: oldAsk(c, false), askThread: { id: 'ask-0c1b2c3d1', at: at(11_940) } })
    expect(PICKS.every((p) => text.includes(p)), text).toBe(true)
    expect(times(END, text), text).toBe(1)
  })
  it('it was put first a week ago, and the report names the older question after it', async () => {
    const c = opened(new Card()).says('Rosa is away.'), first = at(c.min - 60)
    c.again(FIRST); c.step('a week', 9000); c.again(why(1, 1)); c.t.needsAt = first
    const text = await draw(view, { ...c.page, reportAsk: oldAsk(c, true), askThread: { id: 'ask-0c1b2c3d1', at: at(11_940) } })
    expect(PICKS.every((p) => text.includes(p)), text).toBe(true)
    expect(times(END, text), text).toBe(1)
  })
})
