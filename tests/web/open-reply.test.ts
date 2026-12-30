/**
 * The reply field that stands open in the row of the keys (web/src/components/org/open-reply.tsx): one in the last row of
 * every Request of a thread that stands open and of every thread card of a chat, a plain box until it is used, none on a
 * folded one and none beside the field of a decision that waits. Real React on a DOM; invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hold = vi.hoisted(() => {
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
  // The threads both surfaces read (useOrgThreads), and his writes to them.
  return { threads: [] as unknown[], writes: [] as Array<{ id: string; patch: unknown }> }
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
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))
// The threads as the server serves them; a write is taken (recorded) and changes nothing served.
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useOrgThreads: () => ({
    threads: hold.threads, error: null, split: async () => true, heard: () => {},
    update: async (id: string, patch: unknown) => { hold.writes.push({ id, patch }); return true },
  }),
}))
vi.mock('@/contexts/TasksContext', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useStoreTask: (id?: string) => (id ? { id, title: 'Garden', session_id: 'session-garden-1' } : null) }))
// His session takes words: a send is taken.
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async () => true }) }))

// The page, before react-dom loads.
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  // The stay's own listeners read the event's target by these (stay-label.tsx).
  for (const k of ['Element', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent']) if (!(k in g)) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  const none = { anchorNode: null, focusNode: null, rangeCount: 0, removeAllRanges() {}, addRange() {} }
  g.getSelection = () => none
  ;(dom.window as unknown as Record<string, unknown>).getSelection = () => none
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  // React asks once, as it loads, whether a document hears `input`; a textarea keeps its default words until a value is set.
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
  const area = Object.getPrototypeOf(dom.document.createElement('textarea')) as object, set = new WeakSet<object>()
  Object.assign(g, { HTMLTextAreaElement: area.constructor })
  Object.defineProperty(area, 'value', { configurable: true, get(this: Element) { return this.textContent }, set(this: Element, v: string) { set.add(this); this.textContent = v } })
  Object.defineProperty(area, 'defaultValue', { configurable: true, get(this: Element) { return this.textContent }, set(this: Element, v: string) { if (!set.has(this)) this.textContent = v } })
  Object.defineProperty(area, 'setSelectionRange', { configurable: true, value: () => {} })
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { boxReplyDraftKey, cardDraftKey, chatCardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { draftKeysChanged, writeDraft } = await import('../../web/src/utils/drafts')
const { NOW, TASK, at, owner } = await import('./helpers/reply-place-walk')


let active: Element | null = null
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  // The next test is a visit of its own: what the page keeps of this one goes a while after it left.
  if (root) { await act(async () => { root!.unmount() }); root = null; await act(async () => { vi.advanceTimersByTime(60_000) }) }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  hold.threads = []
  active = null
  hold.writes = []
  localStorage.clear()
  vi.useRealTimers()
})


const PLAIN = '.reply-open-plain', FIELD = 'textarea'
const act2 = (f: () => void) => act(async () => { f() })
const fire = (el: Element, type: string, more: object = {}) => act2(() => { el.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), more)) })
const later = () => act(async () => { vi.advanceTimersByTime(20) })
/** The focus as a browser tells React of it: out of the one that had it, into `el`. */
const focusOn = async (el: HTMLElement | null) => {
  const was = active
  active = el
  if (was?.isConnected) await fire(was, 'focusout')
  if (el) await fire(el, 'focusin')
  await later()
}
beforeEach(() => {
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (active?.isConnected ? active : document.body) })
  ;(window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement.prototype.focus = function focus(this: HTMLElement) { active = this; this.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('focusin', { bubbles: true })) }
  Object.assign(flags, Object.fromEntries(['threads', 'threads_one_card', 'ask_threads', 'threads_chat_cards', 'threads_box_input', 'threads_card_boxes', 'threads_ack_stays', 'threads_reply_is_card', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_request_response'].map((k) => [k, true])))
})

const ID = 'th-0a0b0c0d0e01'
const said = (n: number, minAgo: number, text: string, answer: string, read = false) => ({
  id: `tm-0a0b0c0d0e0${n}`, at: at(minAgo), text, via: 'chat', req: n, round: 'A', readsNothing: true, asks: text,
  replies: [{ name: 'A1', id: `rp-0a0b0c0d0e0${n}`, at: at(minAgo - 5), filedAt: at(minAgo - 5), kind: 'answer', from: 'answer', placed: true, text: answer, ...(read ? { acted: { how: 'ack', at: at(minAgo - 6) } } : {}) }],
})
const beds = (more: object = {}, read = false) => ({ id: ID, title: 'The beds', titled: true, state: 'answered', createdAt: at(200), updatedAt: at(20), messages: [said(1, 90, 'Is bed one dry?', 'It is dry.', read), said(2, 60, 'Is bed two weeded?', 'Weeded to the fence.')], ...more })
async function drawThread(row: Record<string, unknown>, taken: () => Promise<boolean> = async () => true): Promise<void> {
  const t = { ...row, status5: status5Of(row as never, NOW) }
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [owner(false)], state, onFollowUp: taken, name: 'Garden', now: NOW, snoozed: false, owner: owner(false), foldable: false } as never))) })
}
const request = (n: number) => host.querySelector(`[data-request][data-n="${n}"]`)!
const count = (el: Element, q: string) => el.querySelectorAll(q).length

const type = async (el: Element, words: string) => { const field = el.querySelector<HTMLTextAreaElement>(FIELD)!; field.value = words; const k = Object.keys(field).find((x) => x.startsWith('__reactProps$'))!; await act2(() => (field as unknown as Record<string, { onChange: (e: unknown) => void }>)[k]!.onChange({ target: field, currentTarget: field })) }
/** A key pressed in `el`, and whether what is round the card heard it. */
const heardRound = async (el: Element, key: string, more: object = {}): Promise<boolean> => {
  let heard = false
  const hear = () => { heard = true }
  document.body.addEventListener('keydown', hear)
  await fire(el, 'keydown', { key, ...more })
  document.body.removeEventListener('keydown', hear)
  return heard
}

describe('a Request of a thread', () => {
  it('has one open box in its last row, a plain one, and the card none of its own under the last', async () => {
    await drawThread(beds())
    for (const n of [1, 2]) {
      expect(count(request(n), PLAIN), `Request ${n}`).toBe(1)
      expect(request(n).querySelector('.org-thread-entry-meta')!.querySelector(PLAIN)!.getAttribute('aria-label')).toMatch(/^Reply to \u201cIs bed/)
    }
    expect(count(host, FIELD), 'no composer').toBe(0)
  })
  it('is the card\'s one box at its end, its own field beside it only while words wait in that', async () => {
    await drawThread(beds())
    expect(count(host, '.is-card-field')).toBe(0)
    await act2(() => { writeDraft(cardDraftKey(ID), 'And the gate'); draftKeysChanged() })
    expect(host.querySelector<HTMLTextAreaElement>('.is-card-field textarea')?.value).toBe('And the gate')
  })
  it('has none folded to its line', async () => {
    await drawThread(beds({}, true))
    expect(request(1) === null || count(request(1), PLAIN) === 0).toBe(true)
    expect(count(request(2), PLAIN)).toBe(1)
  })
  it('has none beside the field of a decision that waits in it', async () => {
    await drawThread(beds({ state: 'needs', needsAt: at(10), askId: 'ask-bed-1', ask: 'Water bed two now?', options: [{ id: 'y', label: 'Now' }, { id: 'n', label: 'Later' }] }))
    const box = host.querySelector('[data-decision-box]')!
    expect(count(box, FIELD), 'its own answer').toBe(1)
    const around = box.closest('[data-request]')
    expect(around ? count(around, `${PLAIN}[role="textbox"]`) : 0).toBe(0)
  })
  it('takes the caret at a click and at the Tab key, and is the plain box again once left empty', async () => {
    await drawThread(beds())
    await fire(request(2).querySelector('[data-testid="org-thread-box-reply"]')!, 'click')
    expect(document.activeElement).toBe(request(2).querySelector(FIELD))
    expect(count(request(2), PLAIN)).toBe(0)
    await focusOn(null)
    expect([count(request(2), PLAIN), count(request(2), FIELD)]).toEqual([1, 0])
    await focusOn(request(1).querySelector<HTMLElement>(PLAIN))
    expect(document.activeElement).toBe(request(1).querySelector(FIELD))
  })
  it('after Escape is plain with the focus on it, and opens at the next key', async () => {
    await drawThread(beds())
    await fire(request(2).querySelector('[data-testid="org-thread-box-reply"]')!, 'click')
    await fire(request(2).querySelector(FIELD)!, 'keydown', { key: 'Escape' })
    expect(document.activeElement).toBe(request(2).querySelector(PLAIN))
    await fire(request(2).querySelector(PLAIN)!, 'keydown', { key: 'W' })
    expect(document.activeElement).toBe(request(2).querySelector(FIELD))
  })
  it('takes the keys that write for itself, so no shortcut of its card runs, and leaves those with a command key alone', async () => {
    await drawThread(beds())
    const box = request(2).querySelector(PLAIN)!
    expect([await heardRound(box, 'z', { metaKey: true }), await heardRound(box, '1', { ctrlKey: true }), await heardRound(box, 'v', { altKey: true }), count(request(2), FIELD)]).toEqual([true, true, true, 0])
    expect([await heardRound(box, 'z'), count(request(2), FIELD)]).toEqual([false, 1])
  })
  it('stands at the end of each of two hundred cards with no composer put up for a moment first', async () => {
    const made = vi.spyOn(document, 'createElement'), all = Array.from({ length: 200 }, (_, i) => { const row = beds({ id: `th-0a0b0c1d${String(i).padStart(4, '0')}` }); return { ...row, status5: status5Of(row as never, NOW) } })
    const state = { threads: all, error: null, update: async () => true, split: async () => true, heard: () => {} }
    await act(async () => { root!.render(createElement(MemoryRouter, null, all.map((t) => createElement(ThreadItem, { key: t.id, t, all, shared: new Set(), tasks: [owner(false)], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: owner(false), foldable: false } as never)))) })
    const composers = made.mock.calls.filter(([tag]) => tag === 'textarea').length
    made.mockRestore()
    expect([count(host, '[data-testid="org-thread"]'), composers]).toEqual([200, 0])
  }, 120_000)
  it('has the words he began in it as it is drawn, and takes no caret for them', async () => {
    await drawThread(beds())
    const key = request(2).getAttribute('data-entry')!
    await act2(() => writeDraft(boxReplyDraftKey(ID, key), 'Weed the path too'))
    await act(async () => { root!.render(null) })
    await drawThread(beds())
    expect(request(2).querySelector<HTMLTextAreaElement>(FIELD)?.value).toBe('Weed the path too')
    expect(document.activeElement).toBe(document.body)
  })
})

describe('a thread\'s card in the chat', () => {
  const cardOf = (n: number) => ({ ...beds(), id: `th-0a0b0c0d${String(n).padStart(4, '0')}`, reply: 'Weeded to the fence.', messages: [{ id: `tm-0a0b0c0d${String(n).padStart(4, '0')}`, at: at(20), text: 'Is it weeded?', via: 'chat', answer: { text: 'Weeded to the fence.', at: at(10) } }] })
  async function drawCards(n: number, row: (i: number) => object = cardOf): Promise<void> {
    hold.threads = Array.from({ length: n }, (_, i) => row(i))
    const value = { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow }
    const cards = (hold.threads as Array<{ id: string }>).map(({ id }) => createElement(ChatThreadCard, { key: id, piece: { kind: 'card' as const, thread: id, text: 'Weeded to the fence.', closed: true }, rowAt: at(10), rowId: `row-${id}`, rowStreaming: false, scope: id, streaming: false, md: {} } as never))
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value: value as never }, cards))) })
  }
  it('two hundred of them have one open box each and draw no composer', async () => {
    await drawCards(200)
    expect([count(host, '[data-testid="chat-thread-card"]'), count(host, PLAIN), count(host, FIELD)]).toEqual([200, 200, 0])
  }, 60_000)
  it('takes the caret at a click, in the row of its keys, and is plain again once left empty', async () => {
    await drawCards(2)
    const card = host.querySelector('[data-testid="chat-thread-card"]')!
    await fire(card.querySelector('[data-testid="chat-thread-card-reply"]')!, 'click')
    const field = card.querySelector(FIELD)!
    expect(document.activeElement).toBe(field)
    expect(field.closest('.org-thread-box-end, .org-request-foot-end')).toBeTruthy()
    expect(count(host, FIELD)).toBe(1)
    await focusOn(null)
    expect([count(card, PLAIN), count(card, FIELD)]).toEqual([1, 0])
  })

  const first = () => host.querySelector('[data-testid="chat-thread-card"]')!, reply = () => first().querySelector('[data-testid="chat-thread-card-reply"]')!
  /** The answer of each is rewritten: the card's last row is another one then. */
  const rewritten = (n: number) => { const c = cardOf(n), said = 'Weeded, and the gate is shut.'; return { ...c, reply: said, updatedAt: at(1), messages: c.messages.map((m) => ({ ...m, answer: { text: said, at: at(1) } })) } }
  /** The chat's own message box, which he types in. */
  const elsewhere = async () => { const box = document.createElement('textarea') as unknown as HTMLElement; box.id = 'composer'; document.body.appendChild(box); await focusOn(box); return box }

  it('keeps its field, and takes no focus, as news change what stands in its last row while he types elsewhere', async () => {
    await drawCards(1)
    await fire(reply(), 'click')
    await type(first(), 'And the gate')
    const field = first().querySelector(FIELD), row = first().querySelector('.chat-thread-card-foot')!.getAttribute('data-testid')
    const composer = await elsewhere()
    await drawCards(1, rewritten)
    expect(first().querySelector('.chat-thread-card-foot')!.getAttribute('data-testid'), 'another row than before').not.toBe(row)
    expect(first().querySelector<HTMLTextAreaElement>(FIELD)?.value).toBe('And the gate')
    expect(document.activeElement).toBe(composer)
    expect(first().querySelector(FIELD), 'the same field: what an input method or a recording has in it lives on').toBe(field)
  })
  it('keeps Escape for itself with words in it: they stay, and nothing round the card closes', async () => {
    await drawCards(1)
    await fire(reply(), 'click')
    await type(first(), 'And the gate')
    expect(await heardRound(first().querySelector(FIELD)!, 'Escape')).toBe(false)
    expect(first().querySelector<HTMLTextAreaElement>(FIELD)?.value).toBe('And the gate')
  })
  it('takes no focus for words another window wrote', async () => {
    await drawCards(1)
    const composer = await elsewhere()
    await act2(() => { writeDraft(chatCardDraftKey((hold.threads as Array<{ id: string }>)[0]!.id, at(10)), 'From the other window'); draftKeysChanged() })
    await later()
    expect(first().querySelector<HTMLTextAreaElement>(FIELD)?.value).toBe('From the other window')
    expect(document.activeElement).toBe(composer)
  })
})

describe('what is dragged, recorded or added', () => {
  const box = () => request(2).querySelector('[data-testid="org-thread-box-reply"]')!
  it('opens under something dragged over it and takes no focus; once that went on it is plain again, and a drop into it takes the focus', async () => {
    await drawThread(beds())
    await fire(box().querySelector(PLAIN)!, 'dragenter')
    expect([count(box(), FIELD), document.activeElement]).toEqual([1, document.body])
    await fire(box(), 'dragleave')
    await act(async () => { vi.advanceTimersByTime(500) })
    expect([count(box(), PLAIN), document.activeElement]).toEqual([1, document.body])
    await fire(box().querySelector(PLAIN)!, 'dragenter')
    await fire(box(), 'drop')
    expect(document.activeElement).toBe(box().querySelector(FIELD))
  })
  it.each([['a microphone that starts', 'mic-starting'], ['a file that is no picture', 'chat-attachment-list']])('stays the composer he left with %s in it', async (_what, mark) => {
    await drawThread(beds())
    await fire(box(), 'click')
    const has = document.createElement('div')
    has.className = mark
    box().querySelector('[data-testid="org-thread-box-reply-field"]')!.appendChild(has)
    await fire(box().querySelector(FIELD)!, 'keydown', { key: 'Escape' })
    expect(count(box(), FIELD), 'Escape').toBe(1)
    await focusOn(null)
    expect(count(box(), FIELD), 'he went elsewhere').toBe(1)
  })
  it.each([['a Request', () => drawThread(beds()), () => box()], ['a chat card', async () => { hold.threads = [beds()]; await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value: { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow } as never }, createElement(ChatThreadCard, { piece: { kind: 'card', thread: ID, text: 'Weeded to the fence.', closed: true }, rowAt: at(55), rowId: 'row-1', rowStreaming: false, scope: ID, streaming: false, md: {} } as never)))) }) }, () => host.querySelector('[data-testid="chat-thread-card-reply"]')!]] as Array<[string, () => Promise<void>, () => Element]>)('keeps a recording that began after a send from %s, though he goes elsewhere', async (_what, draw, reply) => {
    await draw()
    await fire(reply(), 'click')
    await type(reply(), 'And the gate')
    await fire(reply().querySelector(FIELD)!, 'keydown', { key: 'Enter' })
    await later()
    expect(reply().querySelector<HTMLTextAreaElement>(FIELD)?.value, 'sent').toBe('')
    const field = reply().querySelector(FIELD)!, voice = document.createElement('div')
    voice.className = 'mic-recording'
    field.parentElement!.appendChild(voice)
    await focusOn(null)
    for (let i = 0; i < 4; i++) await later()
    expect(reply().querySelector(FIELD)).toBe(field)
    // Nothing recorded, and he is not in it: with the next word from elsewhere it may go, never before.
    voice.remove()
  })
  it('is back at the height of an empty field in the draw that brings his words in, never a step after it', async () => {
    // On its way yet: a send that settled lets the box go too.
    await drawThread(beds(), () => new Promise(() => {}))
    await fire(box(), 'click')
    await type(box(), 'And the gate')
    // Nine lines of words, as a browser would draw them: the composer keeps that height from his press on.
    const words = box().querySelector<HTMLElement>('[data-testid="reply-composer"]')!
    words.getBoundingClientRect = () => ({ height: 114, width: 300, top: 0, left: 0, right: 300, bottom: 114, x: 0, y: 0 }) as DOMRect
    // The composer hears the key on its way in, the field on its way out. This DOM calls them the other way round, so each is given it in a browser's order.
    const heard = (el: Element, on: 'onKeyDownCapture' | 'onKeyDown') => act2(() => (el as unknown as Record<string, Record<string, (e: unknown) => void>>)[Object.keys(el).find((x) => x.startsWith('__reactProps$'))!]![on]!({ key: 'Enter', target: el, currentTarget: el, nativeEvent: {}, preventDefault() {}, stopPropagation() {} }))
    await heard(words, 'onKeyDownCapture')
    expect(words.style.minHeight, 'held from his press').toBe('114px')
    await heard(box().querySelector(FIELD)!, 'onKeyDown')
    expect(count(request(2), '.org-request-sent'), 'his words are drawn').toBe(1)
    expect(words.isConnected).toBe(true)
    expect(words.style.minHeight).toBe('')
    await later()
  })
})
