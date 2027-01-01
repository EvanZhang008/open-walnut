/**
 * The words written for a question belong to that question. The free-text answer
 * is the last of a decision's options (thread-card-answer.tsx DecisionChoices), one field in every view, and it is kept by
 * the question it answers (thread-box-draft.ts decisionDraftKey):
 *
 *   - the next question's field never holds them (they would go as its answer: a "yes" meant for one question would approve another); once
 *     their question is asked no more they stand under the card, that said, and go as a plain reply;
 *   - a question the thread keeps open is answered as any other: the answer stays on the card, and its picture follows;
 *   - a card of a task below draws the same choices, and takes the keys typed on after the answer;
 *   - of two questions kept open, each has its own options and its own field;
 *   - what is sent from the card's own field, taken by the server, leaves no second field beside the question that comes next.
 *
 * Real React on a DOM, through the card every list draws (OrgThreads.tsx ThreadItem). Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { fieldsAsInABrowser } from './helpers/field-dom'

const flags: Record<string, boolean> = {}
// The server's drafts: none; a save is taken.
vi.mock('@/api/client', async (orig) => ({ ...(await orig<Record<string, unknown>>()), apiGet: vi.fn(async () => ({ drafts: {} })), apiPut: vi.fn(async () => ({})) }))
// The socket is never reached: a call waits for ever, a subscription hands back its own undo.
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

let focused: Element | null = null
// The page this DOM draws, set up before react-dom loads (it reads whether a document hears `input` as it loads).
const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
{
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement; g.HTMLTextAreaElement = (dom.window as any).HTMLTextAreaElement; g.HTMLInputElement = (dom.window as any).HTMLInputElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.window as unknown as Record<string, unknown>).localStorage = (g as { localStorage: unknown }).localStorage
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (focused?.isConnected ? focused : dom.document.body) })
  dom.window.HTMLElement.prototype.focus = function focus(this: Element) { focused = this }
  fieldsAsInABrowser(dom.window)
  ;(dom.window.HTMLElement.prototype as any).getBoundingClientRect ??= () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { GONE_LINE } = await import('../../web/src/components/org/card-field-target')
const { askReplyDraftKey, cardDraftKey, keepAsked } = await import('../../web/src/components/org/thread-box-draft')
const { initDraftSync, readDraft, writeDraft } = await import('../../web/src/utils/drafts')
const { wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
const { ID, NOW, at, baseThread, owner } = await import('./helpers/reply-place-walk')

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
const { initComposerCaretKeep } = await import('../../web/src/utils/composer-caret-keep')

type Went = { text: string; box?: { re: string; replies?: string[] } }
/** The question each send of `went` names, where it names one. */
let named: (string | undefined)[] = []
let went: Went[] = [], takes = true, saved: unknown
// What a card of a task below sends goes to that task by its own path: the server's answer is the thread as it is then.
vi.mock('../../web/src/components/org/thread-follow-up-send', async (real) => ({
  ...(await real<object>()),
  replyBelow: async (_to: unknown, _key: unknown, text: string, _images: unknown, from: { box?: Went['box']; press?: { ask?: string } }) => {
    named.push(from.press?.ask); went.push({ text, ...(from.box ? { box: from.box } : {}) })
    return { thread: saved, message: { id: 'tm-0c00000000a1', at: new Date().toISOString(), text, via: 'follow-up' } }
  },
}))

type Thread = Record<string, unknown>
type Root = { render: (n: unknown) => void; unmount: () => void }
let root: Root | null = null
let host: HTMLElement
beforeAll(async () => { wrapLocalStorageWrites(); await initDraftSync() })
beforeEach(() => {
  went = []; named = []; takes = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  for (const k of ['threads', 'threads_one_card', 'ask_threads', 'threads_choice_reads_box', 'threads_box_input', 'threads_card_boxes', 'threads_ack_stays', 'threads_reply_is_card',
    'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_conversation_status', 'threads_requests']) flags[k] = true
})
afterEach(async () => {
  await leave()
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  localStorage.clear()
})
async function leave() { focused = null; if (root) { const was = root; root = null; await act(async () => { was.unmount() }) } }
/** A reload: the card drawn from nothing. */
async function again() { await leave(); root = createRoot(host) }

const follow = async (_id: string, text: string, _images?: unknown, box?: Went['box'], _took?: unknown, _seen?: unknown, press?: { ask?: string }) => { named.push(press?.ask); went.push({ text, ...(box ? { box } : {}) }); return takes }
const source = (t: Thread) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} }) as never
function List({ t, alone, asks }: { t: Thread; alone: boolean; asks: boolean }) {
  const task = owner(asks), list = useAckStay(source(t), 'node-garden', { every: true } as never)
  const d = (list.state as unknown as { threads: Thread[] }).threads[0]!
  const all = { t: d as never, shared: new Set(), tasks: [task], state: list.state, onFollowUp: follow, now: NOW, owner: task }
  return createElement(MemoryRouter, null, list.provide((alone
    ? createElement(ThreadDecisionOnly, { ...all, said: '' } as never)
    : createElement(ThreadItem, { ...all, all: [d], name: 'Garden', snoozed: false, inList: true } as never)) as never) as never)
}
const draw = (t: Thread, alone = false, asks = false) => act(async () => { root!.render(createElement(List, { t, alone, asks })) })
const later = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

const event = (type: string, more: object = {}) => Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), more)
const fields = () => [...host.querySelectorAll<HTMLTextAreaElement>('textarea')]
/** Every field on the card with the words in it, in its order. */
const words = () => fields().map((f) => f.value)
/** His own answer to what the thread asks. */
const answer = () => host.querySelector<HTMLTextAreaElement>('.org-thread-box-choices textarea, .ask-card-answer textarea')
const holding = (text: string) => fields().find((f) => f.value === text)
const gone = () => host.querySelectorAll('[data-testid="org-thread-field-target"]:not([aria-hidden])').length
const options = () => [...host.querySelectorAll('[data-testid="org-answer-option"]')].map((x) => x.textContent)
async function type(el: HTMLTextAreaElement, text: string) {
  el.focus()
  let proto: object | null = Object.getPrototypeOf(el), set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
  while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
  await act(async () => { set!.call(el, text); el.dispatchEvent(event('input')) })
  await vi.waitFor(() => expect(readDraft(el.getAttribute('data-draft-key')!)).toBe(text))
}
async function send(el: HTMLTextAreaElement) {
  await act(async () => { el.closest('.wn-input, .reply-composer')!.querySelector('[data-testid$="-send"]')!.dispatchEvent(event('click')) })
  await later()
}

const BARK = { ask: 'Pine or oak bark?', askId: 'ask-1', options: [{ id: '1', label: 'Pine' }, { id: '2', label: 'Oak' }], needsAt: at(10) }
const BED = { ask: 'Delete the old rose bed?', askId: 'ask-2', options: [{ id: '1', label: 'Delete' }, { id: '2', label: 'Keep' }], needsAt: at(1), updatedAt: at(1) }
const asking = (q: Thread): Thread => ({ ...baseThread('needsAnswer'), ...q })
const BELOW = { owner: { task_id: 'task-below', title: 'Prune the pears', by: 'task' } }
const SAYS = 'Yes, the coarse one please'

/** A question stored under a message of his; `kept`: it stands though the thread waits on nothing. */
const question = (name: string, ask: string, choices: string[], minAgo: number, kept = true) =>
  ({ id: `rp-0c0000000${name}`, name, at: at(minAgo), filedAt: at(minAgo), kind: 'ask', text: `About it: ${ask}`, from: 'ask', ask, options: choices, placed: true, ...(kept ? { keptOpen: at(6) } : {}) })
const asked = (n: number, text: string, r: unknown) => ({ id: `tm-0c000000000${n}`, at: at(30 - n), text, via: 'chat', req: n, round: 'A', readsNothing: true, replies: [r] })
const NET = question('A20', 'Which net goes up?', ['The new one', 'The old one'], 8)
const SHED = question('B10', 'Paint the shed red?', ['Red', 'Green'], 7)
const keeping = (...messages: unknown[]): Thread => ({ ...baseThread('answer'), state: 'working', messages })

describe('words he wrote for one question', () => {
  it.each([['the card', false], ['the decision alone', true]])('are not in the next question\'s field: %s, drawn on and after a reload', async (_name, alone) => {
    await draw(asking(BARK), alone)
    await type(answer()!, SAYS)
    await draw(asking(BED), alone)
    expect(answer()!.value).toBe('')
    await again(); await draw(asking(BED), alone)
    expect(answer()!.value).toBe('')
    await type(answer()!, 'No, keep it'); await send(answer()!)
    expect(went.map((x) => x.text)).toEqual(['No, keep it'])
    expect(holding(SAYS)).toBeTruthy()
    expect(gone()).toBe(1)
  })

  it('stand under the card once it asks another, with that said, and go as a plain reply that names the question they were written for', async () => {
    await draw(asking(BARK))
    await type(answer()!, SAYS)
    await draw(asking(BED))
    expect(words()).toEqual(['', SAYS])
    expect(gone()).toBe(1)
    expect(host.textContent).toContain(GONE_LINE)
    await send(holding(SAYS)!)
    expect(went).toHaveLength(1)
    // A reply to a message, by its name, and the question they were for by its own: no answer to what is asked now.
    expect(went[0]).toMatchObject({ text: SAYS, box: { re: expect.any(String) } })
    expect(named[0]).toBe(BARK.askId)
    expect(options()).toEqual(['Delete', 'Keep'])
    expect(answer()!.value).toBe('')
  })

  it('stand under the card once it asks nothing, after a reload too, and are back in their field when it asks them again', async () => {
    await draw(asking(BARK))
    await type(answer()!, SAYS)
    await again(); await draw(baseThread('answer'))
    expect(words()).toEqual([SAYS])
    await again(); await draw(asking(BARK))
    expect(answer()!.value).toBe(SAYS)
    expect(words()).toEqual([SAYS])
    expect(gone()).toBe(0)
  })

  it('for an ask that holds its task are found once that is gone, a reload between', async () => {
    await draw(baseThread('held'), false, true)
    await type(answer()!, 'Mulch now please')
    await again(); await draw(baseThread('answer'))
    expect(holding('Mulch now please')).toBeTruthy()
    expect(gone()).toBe(1)
    expect(fields(), 'beside it the plain box of the last Request').toHaveLength(1)
    expect(host.querySelectorAll('.reply-open-plain').length).toBeGreaterThan(0)
  })

  it('two fields of one question held words: each stands in a field, the one its card does not draw under it, said as an answer to it', async () => {
    await draw(asking(BARK)); await type(answer()!, 'Mulch now'); await again()
    const other = askReplyDraftKey('s-other', BARK.askId)
    writeDraft(other, 'Mulch now, the long bed first'); keepAsked(ID, { id: `ask:${BARK.askId}`, ask: BARK.ask, question: BARK.ask }, other)
    await draw(asking(BARK))
    expect(words()).toEqual(['Mulch now', 'Mulch now, the long bed first'])
    expect(host.textContent).toContain('Answers: ')
  })

  it('held as drawn while he writes, the card says that another question waits on it', async () => {
    await draw({ ...baseThread('held'), waitsToo: 1 } as never, false, true)
    expect(host.querySelector('[data-testid="decision-waits-too"]')?.textContent).toBe('1 more waits on you')
    await draw(baseThread('held'), false, true)
    expect(host.querySelector('[data-testid="decision-waits-too"]')).toBeNull()
  })

  it('an older version kept with no question named answer none', async () => {
    writeDraft(`draft:thread-follow:${ID}:decision`, SAYS)
    await draw(asking(BED))
    expect(words()).toEqual(['', SAYS])
    expect(gone()).toBe(1)
  })
})

it('has one field once a question comes, though his last words went from the card\'s own', async () => {
  // Words kept in the card's own field bring it back.
  writeDraft(cardDraftKey(ID), 'And')
  await draw(baseThread('answer'))
  await type(fields().at(-1)!, 'And the hedge?'); await send(fields().at(-1)!)
  focused = null
  const base = asking(BED)
  await draw({ ...base, needsAt: new Date(Date.now() + 1000).toISOString(), messages: [...base.messages as unknown[], { id: 'tm-0c1d2e3f4a77', at: new Date().toISOString(), text: 'And the hedge?', via: 'follow-up' }] })
  expect(answer()).toBeTruthy()
  expect(fields()).toHaveLength(1)
})

// The Reply under an answered decision must not keep its words by the box's place, because the next question takes that place: the
// start of a sentence would appear in the next question's box, the rest would go on unseen, and a reload would draw neither.
describe('what is typed on under an answered decision', () => {
  const NEXT = 'And water it', soon = () => new Date(Date.now() + 1000).toISOString()
  const next = (): Thread => { const now = soon(); return { ...asking(BED), needsAt: now, updatedAt: now } }
  const asksNow = () => [...host.querySelectorAll('[data-decision-box]')].find((b) => b.textContent!.includes(BED.ask))!
  /** The first question is answered, and `begun` is typed on. */
  const answered = async (begun: string): Promise<HTMLTextAreaElement> => {
    await draw(asking(BARK))
    await type(answer()!, 'The coarse one'); await send(answer()!)
    const at = document.activeElement as HTMLTextAreaElement
    await type(at, begun)
    return at
  }
  const keeping = async (walk: () => Promise<void>) => {
    vi.stubGlobal('MutationObserver', (dom.window as unknown as { MutationObserver: unknown }).MutationObserver)
    const stop = initComposerCaretKeep({ doc: document })
    try { await walk() } finally { stop(); vi.unstubAllGlobals() }
  }

  it('answered in his words, and the next one too: each says its own answer, once', () => keeping(async () => {
    await draw(asking(BARK))
    await type(answer()!, 'The coarse one'); await send(answer()!)
    await draw(next()); await later()
    const field = asksNow().querySelector('textarea')!
    await type(field, 'The south one'); await send(field)
    const said = [...host.querySelectorAll('[data-decision-box]')].map((b) => [b.textContent!.includes(BARK.ask) ? 'bark' : 'bed', b.querySelector('[data-testid="thread-stay-said-words"]')?.textContent])
    expect(said.sort()).toEqual([['bark', 'The coarse one'], ['bed', 'The south one']])
    expect(host.textContent!.split('The coarse one').length - 1, 'the first is on the card once').toBe(1)
  }))

  it('stays whole in its field as the next question comes, and goes from there', () => keeping(async () => {
    const at = await answered('And wat')
    await draw(next()); await later()
    expect([at.isConnected, document.activeElement === at, at.value, !!at.closest('[inert], [hidden], [data-ready]')], 'the caret and what he typed').toEqual([true, true, 'And wat', false])
    expect(asksNow().contains(at), 'never in the next question').toBe(false)
    expect(words().filter(Boolean)).toEqual(['And wat'])
    await type(at, NEXT); await send(at)
    expect(went.map((x) => x.text)).toEqual(['The coarse one', NEXT])
    expect([...asksNow().querySelectorAll('textarea')].map((f) => f.value), 'the next question took nothing of it').toEqual([''])
  }))

  it.each([['before the next question', false], ['after it', true]])('is on the card after a reload, begun %s', (_name, late) => keeping(async () => {
    const at = await answered(late ? 'And wat' : NEXT)
    await draw(next()); await later()
    if (late) await type(at, NEXT)
    await again(); await draw(next()); await later()
    const field = holding(NEXT)!
    expect(field, 'drawn').toBeTruthy()
    expect([asksNow().contains(field), gone(), answer()!.value]).toEqual([false, 0, ''])
    await send(field)
    expect(went.at(-1), 'a plain reply to a message').toMatchObject({ text: NEXT, box: { re: expect.any(String) } })
  }))

  it.each(['decision', 'decision:decided', 'decision:1:decided'])('is found under the key an earlier version kept it by: %s', async (key) => {
    writeDraft(`draft:thread-follow:${ID}:reply:${key}`, NEXT)
    await draw(asking(BED)); await later()
    expect(words().filter((w) => w === NEXT)).toHaveLength(1)
    expect(answer()!.value, 'never as the answer').toBe('')
  })
})

describe('a question the thread keeps open', () => {
  it.each(['pick', 'words'])('stays on the card with his answer (%s), and the server\'s copy keeps it there', async (way) => {
    await draw(keeping(asked(1, 'Is the row netted?', NET)))
    expect(options()).toEqual(['The new one', 'The old one'])
    if (way === 'pick') await act(async () => { host.querySelector('[data-testid="org-answer-option"]')!.dispatchEvent(event('click')) })
    else { await type(answer()!, 'The new one, high'); await send(answer()!) }
    await later()
    const text = way === 'pick' ? 'The new one' : 'The new one, high', now = new Date().toISOString()
    expect(went).toEqual([{ text, box: { re: 'tm-0c0000000001', replies: ['A20'] } }])
    const done = { ...NET, keptOpen: undefined, acted: { how: 'choice', at: now, ...(way === 'pick' ? { pick: { label: 'The new one' } } : {}) } }
    await draw({ ...keeping(asked(1, 'Is the row netted?', done), { id: 'tm-0c0000000009', at: now, text, via: 'follow-up', re: 'tm-0c0000000001', reReplies: ['A20'], inBox: true, readsNothing: true, notLive: true, req: 1 }), updatedAt: now })
    await later()
    expect(host.textContent).toContain('Which net goes up?')
    expect(host.textContent).toContain(text)
    expect(options()).toEqual(['The new one', 'The old one'])
    // Said once, in the decision's last row: the server's copy ends the question, and the card's own row said it again (2 px at 1568, 14 px at 390).
    expect(host.textContent!.split('Hide all').length - 1).toBe(1)
    expect(host.querySelector('.org-thread-actions')).toBeNull()
  })

  // Each question has a decision id of its own, as the store writes them; one from before had none.
  it.each([['with ids of their own', 'ask-net', 'ask-shed'], ['with no id', undefined, undefined]])('beside another, words begun for the older are in its own field alone: %s', async (_name, net, shed) => {
    await draw(keeping(asked(1, 'Is the row netted?', { ...NET, ...(net ? { askId: net } : {}) }), asked(2, 'And the shed?', { ...SHED, ...(shed ? { askId: shed } : {}) })))
    await type(host.querySelector<HTMLTextAreaElement>('[data-testid="org-thread-kept-answer"] textarea')!, 'The green one')
    expect([words(), gone()]).toEqual([['The green one', ''], 0])
  })

  it('has its options and its field on a card of a task below', async () => {
    const t = { ...keeping(asked(1, 'Is the row netted?', NET)), ...BELOW }
    saved = t
    await draw(t)
    expect(options()).toEqual(['The new one', 'The old one'])
    await type(answer()!, 'Neither'); await send(answer()!)
    expect(went).toEqual([{ text: 'Neither', box: { re: 'tm-0c0000000001', replies: ['A20'] } }])
  })

  it('beside another: each has its options and its field, and is answered by its name', async () => {
    await draw(keeping(asked(1, 'Is the row netted?', NET), asked(2, 'And the shed?', SHED)))
    expect(options().sort()).toEqual(['Green', 'Red', 'The new one', 'The old one'])
    const older = host.querySelector<HTMLTextAreaElement>('[data-testid="org-thread-kept-answer"] textarea')!
    expect(answer()).toBeTruthy()
    await type(older, 'The green one'); await send(older)
    expect(went).toEqual([{ text: 'The green one', box: { re: 'tm-0c0000000001', replies: ['A20'] } }])
  })

  // 2026-12-30: the second answer taken back left the choices drawn and off, for as long as the page stood.
  it.each([['alone', 'pick'], ['alone', 'words'], ['beside another', 'pick'], ['beside another', 'words']])('%s, each answer he takes back (%s) gives him its choices again, the second and the third time too', async (where, way) => {
    const net = { ...NET, askId: 'ask-net' }, beside = where === 'alone' ? [] : [asked(2, 'And the shed?', { ...SHED, askId: 'ask-shed' })]
    const place = () => (where === 'alone' ? host : host.querySelector('[data-testid="org-thread-kept-answer"]')!)
    const his: Thread[] = []
    const now = (n: number) => new Date(Date.now() + n).toISOString()
    await draw(keeping(asked(1, 'Is the row netted?', net), ...beside))
    for (const n of [1, 2, 3]) {
      // One he picked stands marked, and another can be his pick still: that is his answer changed, not the question asked.
      const open = () => [...place().querySelectorAll('[data-testid="org-answer-option"]:not(:disabled):not([aria-pressed])')].map((x) => x.textContent)
      expect(open(), `before answer ${n}`).toEqual(['The new one', 'The old one'])
      const text = way === 'pick' ? 'The new one' : `The green one ${n}`
      if (way === 'pick') await act(async () => { place().querySelector('[data-testid="org-answer-option"]')!.dispatchEvent(event('click')) })
      else { const field = place().querySelector('textarea')!; await type(field, text); await send(field) }
      await later()
      expect(went).toHaveLength(n)
      expect(open(), `answer ${n} went`).toEqual([])
      const row = { id: `tm-0c00000000b${n}`, at: now(0), text, via: 'follow-up', re: 'tm-0c0000000001', reReplies: ['A20'], inBox: true, readsNothing: true, notLive: true, req: 1 }
      const done = { ...net, keptOpen: undefined, acted: { how: way === 'pick' ? 'choice' : 'reply', at: row.at, ...(way === 'pick' ? { pick: { label: 'The new one' } } : {}) } }
      await draw({ ...keeping(asked(1, 'Is the row netted?', done), ...beside, ...his, row), updatedAt: now(0) })
      await later()
      expect(open(), `answer ${n} is filed`).toEqual([])
      his.push({ ...row, delivery: { state: 'dropped', at: now(0), withdrawn: true } })
      await draw({ ...keeping(asked(1, 'Is the row netted?', net), ...beside, ...his), updatedAt: now(1) })
      await later()
    }
    expect([...place().querySelectorAll('[data-testid="org-answer-option"]:not(:disabled):not([aria-pressed])')]).toHaveLength(2)
  })

  // 2026-12-26: its field went at his send (the Request 50 px shorter) and his words came in as a message under it (then 15 px taller).
  it.each(['pick', 'words'])('beside another, the older one stays as he answered it (%s), his words in its field and once on the card, also as the server has them', async (way) => {
    const older = () => host.querySelector('[data-testid="org-thread-kept-answer"]')!, request = () => older().closest('[data-request]')!
    // The box of the Request: none while the question that waits is its last message, whose own field is the Request's then (request-stands.ts fieldRightOver).
    const reply = () => !!request().querySelector('[data-testid="org-thread-box-reply"] .reply-open-plain[role="textbox"]')
    await draw(keeping(asked(1, 'Is the row netted?', NET), asked(2, 'And the shed?', SHED)))
    expect(reply(), 'one field to write in while it waits').toBe(false)
    const field = older().querySelector('textarea')!, text = way === 'pick' ? 'The new one' : 'The green one'
    if (way === 'pick') await act(async () => { older().querySelector('[data-testid="org-answer-option"]')!.dispatchEvent(event('click')) })
    else { await type(field, text); await send(field) }
    const stands = (when: string) => {
      expect(older().querySelector('textarea'), `${when}: the same field, its room kept`).toBe(field)
      expect(older().querySelectorAll('[data-testid="org-answer-option"]:disabled').length, `${when}: its choices, once`).toBe(2)
      expect(request().querySelectorAll('[data-testid="org-answer-option"]').length, `${when}: no second drawing of them`).toBe(2)
      if (way === 'words') expect([older().querySelector('[data-testid="thread-stay-said-words"]')?.textContent, host.textContent!.split(text).length - 1], `${when}: his words, once`).toEqual([text, 1])
    }
    stands('at his press')
    await later()
    const now = new Date().toISOString(), done = { ...NET, keptOpen: undefined, acted: { how: way === 'pick' ? 'choice' : 'reply', at: now, ...(way === 'pick' ? { pick: { label: 'The new one' } } : {}) } }
    await draw({ ...keeping(asked(1, 'Is the row netted?', done), asked(2, 'And the shed?', SHED), { id: 'tm-0c0000000009', at: now, text, via: 'follow-up', re: 'tm-0c0000000001', reReplies: ['A20'], inBox: true, readsNothing: true, notLive: true, req: 1 }), updatedAt: now })
    await later()
    stands('as the server has it')
    expect(reply(), 'and it takes a Reply, as any message').toBe(true)
    const again = new Date(Date.now() + 1000).toISOString()
    await draw({ ...keeping(asked(1, 'Is the row netted?', { ...NET, at: again, filedAt: again, keptOpen: again }), asked(2, 'And the shed?', SHED)), updatedAt: again })
    const open = [...host.querySelectorAll('[data-testid="org-answer-option"]:not(:disabled)')].map((x) => x.textContent)
    expect(open.filter((x) => x === 'The new one'), 'asked again in the same words: his to answer, once').toHaveLength(1)
  })

  // As the server names it, his pick is a message of the same Request: told apart from its question it stood once more, behind a line of its own that took all under it down.
  it('beside another, his pick on the older one brings no line under it as it is filed in that Request', async () => {
    const [a, b, his] = ['tm-0c0000000001', 'tm-0c0000000002', 'tm-0c0000000009'], text = 'The new one'
    const served = (done: boolean, extra: object, ...more: unknown[]): Thread => ({ ...keeping(asked(1, 'Is the row netted?', { ...NET, askId: 'ask-net', ...extra }), asked(2, 'And the shed?', { ...SHED, askId: 'ask-shed' }), ...more),
      requests: [{ ids: [a, ...(done ? [his] : [])], title: 'Is the row netted?' }, { ids: [b], title: 'And the shed?' }],
      status5: { thread: 'decide', messages: { [a!]: 'acknowledged', [b!]: 'acknowledged', ...(done ? { [his!]: 'acknowledged' } : {}), [NET.id]: done ? 'acknowledged' : 'decide', [SHED.id]: 'decide' }, boxes: {}, ...(done ? { ended: { [NET.id]: 'replied' } } : {}) } })
    await draw(served(false, {}))
    const older = host.querySelector('[data-testid="org-thread-kept-answer"]')!, request = () => host.querySelector(`[data-request="${a}"]`)!
    const parts = () => [...request().querySelectorAll('[data-testid="org-request-fold"], [data-message], [data-testid="org-request-response"]')].map((x) => x.getAttribute('data-message') ?? x.getAttribute('data-testid'))
    const before = parts()
    await act(async () => { older.querySelector('[data-testid="org-answer-option"]')!.dispatchEvent(event('click')) })
    await later()
    expect(parts(), 'at his pick').toEqual(before)
    const now = new Date().toISOString()
    await draw({ ...served(true, { acted: { how: 'choice', at: now, pick: { label: text } } }, { id: his, at: now, text, via: 'follow-up', re: a, reReplies: ['A20'], ownAnswer: true, inBox: true, readsNothing: true, notLive: true, reactsTo: { req: 1 }, replyTo: { thread: 'th-0c0000000001', id: NET.id } }), updatedAt: now })
    await later()
    expect(parts(), 'as the server has it').toEqual(before)
  })

  it.each([['taken', true], ['refused', false]])('beside another, his answer to the older %s: the focus is where his next words go, never in the other question', async (_name, ok) => {
    vi.stubGlobal('MutationObserver', (dom.window as unknown as { MutationObserver: unknown }).MutationObserver)
    const stop = initComposerCaretKeep({ doc: document })
    try {
      takes = ok
      await draw(keeping(asked(1, 'Is the row netted?', NET), asked(2, 'And the shed?', SHED)))
      const older = host.querySelector<HTMLTextAreaElement>('[data-testid="org-thread-kept-answer"] textarea')!, request = older.closest('[data-request]')!
      await type(older, 'The green one')
      expect([words(), gone()], 'in its own field alone, and nothing says it is asked no more').toEqual([['The green one', ''], 0])
      await send(older)
      const at = document.activeElement as HTMLTextAreaElement
      if (!ok) { expect([at === older, older.value, !!request.querySelector('[data-ready]')]).toEqual([true, 'The green one', false]); return }
      expect([request.contains(at), !!at.closest('[data-ready]'), at.value]).toEqual([true, true, ''])
      await type(at, 'And tie it well'); await send(at)
      expect(went.map((x) => [x.text, x.box?.re])).toEqual([['The green one', 'tm-0c0000000001'], ['And tie it well', 'tm-0c0000000001']])
      expect(went[1]!.box!.replies ?? [], 'it names no open question').not.toContain('B10')
    } finally { stop(); vi.unstubAllGlobals() }
  })
})

it.each([['its own', {}], ['a task below', BELOW]])('a card of %s takes the keys he types on with after his answer', async (_name, more) => {
  vi.stubGlobal('MutationObserver', (dom.window as unknown as { MutationObserver: unknown }).MutationObserver)
  vi.stubGlobal('Node', (dom.window as unknown as { Node: unknown }).Node)
  const stop = initComposerCaretKeep({ doc: document })
  try {
    const t = { ...asking(BARK), ...more }
    saved = { ...t, state: 'working', ask: undefined, options: undefined, askId: undefined, needsAt: undefined }
    await draw(t)
    const his = answer()!
    await type(his, 'The coarse one'); await send(his)
    expect(went.map((x) => x.text)).toEqual(['The coarse one'])
    const at = document.activeElement!
    expect([at.tagName, at === his, !!at.closest('[inert]'), !!at.closest('[data-ready]')]).toEqual(['TEXTAREA', false, false, true])
    // A recording that began in it: he goes elsewhere, and it stays for the words to come.
    const voice = document.createElement('div')
    voice.className = 'mic-recording'
    at.parentElement!.appendChild(voice)
    const elsewhere = document.body.appendChild(document.createElement('textarea'))
    await act(async () => { focused = elsewhere; at.dispatchEvent(event('focusout')); elsewhere.dispatchEvent(event('focusin')) })
    await later(); await later()
    expect([at.isConnected, document.activeElement === elsewhere]).toEqual([true, true])
    elsewhere.remove()
  } finally { stop(); vi.unstubAllGlobals() }
})
