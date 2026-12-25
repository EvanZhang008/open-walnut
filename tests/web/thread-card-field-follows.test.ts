/**
 * The card's one reply field (threads_box_input, web/src/components/org/thread-card-field.tsx) follows its
 * words and what they were begun for however they come, not only through his keys (2026-12-20, review r3):
 *
 *   1. words another tab, window or device wrote under the card's key (the drafts store mirrors it, and the
 *      server's copy can land after the card mounts) show with a lock and a line: the lock that window
 *      took, followed under the card's target key, else one taken as they appear; a keystroke while a send
 *      is on its way keeps its words with a lock and a line once the send is taken (finding 1);
 *   4. a reply he began in the Inbox moves into the card once per decision, never again after he empties
 *      the card's field, and never while he types in the Inbox's field in this window (finding 4);
 *   5. the hidden room of the last send's line stays only while the card is greyed whole: a send that greys
 *      only a box, or none (threads_ack_stays off), leaves no empty line under the field (finding 5).
 *
 * Real React on a DOM, through the card every list draws (OrgThreads.tsx ThreadItem), with the drafts
 * store's mirror started as the console starts it. Invented garden data.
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
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS, stayAcked } = await import('../../web/src/components/org/ack-stay')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { cardDraftKey, cardTargetKey } = await import('../../web/src/components/org/thread-box-draft')
const { REPLY_LINE, GONE_LINE } = await import('../../web/src/components/org/card-field-target')
const { initDraftSync, readDraft, writeDraft } = await import('../../web/src/utils/drafts')
const { rawLocalStorage, wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
const { ID, NOW, SESSION, ASK_ID, at, baseThread, owner, SHAPES } = await import('./helpers/reply-place-walk')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const ASK_KEY = `draft:ask-reply:${SESSION}:${ASK_ID}`
const KEYS = [cardDraftKey(ID), cardTargetKey(ID), ASK_KEY, `draft:thread-follow:${ID}:moved`]

// As the console boots: every write of this window reaches the boxes of its key (drafts.ts initDraftSync).
beforeAll(async () => { wrapLocalStorageWrites(); await initDraftSync() })
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_one_card: true, ask_threads: true, threads_choice_reads_box: true },
    { threads_box_input: true, threads_card_boxes: true, threads_ack_stays: true, threads_reply_is_card: true })
})
afterEach(async () => {
  focused = null
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  for (const k of KEYS) rawLocalStorage.remove(k)
})

type Sent = { text: string; box?: { re: string } }
type Follow = (threadId: string, text: string, images?: unknown, box?: { re: string }) => Promise<boolean>
const recorder = (sent: Sent[]): Follow => async (_id, text, _images, box) => { sent.push({ text, ...(box ? { box } : {}) }); return true }
const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never

async function render(shape: string, follow: Follow, stays: unknown = NO_STAYS, extra: Record<string, unknown> = {}) {
  const t = { ...baseThread(shape), ...extra }
  const task = owner(!!SHAPES[shape]!.asks)
  const card = createElement(ThreadItem, {
    t: t as never, all: [t as never], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: follow, name: 'Garden', now: NOW, snoozed: false, owner: task, inList: true,
  })
  const tree = createElement(AckStaysStoreContext.Provider, { value: { get: () => stays as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: stays as never }, card))
  await act(async () => { root!.render(createElement(MemoryRouter, null, tree)) })
  return t
}

const field = () => host.querySelector<HTMLTextAreaElement>('.org-thread-follow.is-card-field textarea')
const filesUnder = () => host.querySelector('.org-thread-follow.is-card-field')?.getAttribute('data-files-under')
const targetLine = () => host.querySelector('[data-testid="org-thread-field-target"]:not([aria-hidden])')?.textContent ?? null
const keptRoom = () => host.querySelector('[data-testid="org-thread-field-target"][aria-hidden]')
const sendingLine = () => host.querySelector('[data-testid="org-thread-sending"]')
const lockStored = () => { const v = readDraft(cardTargetKey(ID)); return v ? JSON.parse(v) as Record<string, unknown> : null }
async function typeIn(el: HTMLTextAreaElement, text: string) {
  let proto: object | null = Object.getPrototypeOf(el)
  let set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
  while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
  await act(async () => { set!.call(el, text); el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true })) })
}
async function pressSend() {
  const key = host.querySelector<HTMLElement>('.org-thread-follow.is-card-field [data-testid="org-thread-follow-send"]')!
  await act(async () => { key.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  await act(async () => { await Promise.resolve() })
}
/** A write another tab of this browser made: in the store, and its `storage` event here. */
async function otherTab(key: string, value: string | null) {
  const oldValue = rawLocalStorage.get(key)
  if (value === null) rawLocalStorage.remove(key); else rawLocalStorage.set(key, value)
  const e = Object.assign(new (window as unknown as { Event: typeof Event }).Event('storage'), { key, newValue: value, oldValue })
  await act(async () => { window.dispatchEvent(e) })
}

describe('the card field follows words that come any way (review r3 finding 1)', () => {
  it('words and their reply lock typed in another tab: shown with their line, and a question that opens later never takes them as its answer', async () => {
    const sent: Sent[] = []
    await render('answer', recorder(sent))
    expect(targetLine(), 'empty: no line').toBeNull()
    // Chrome: he types "also check the hedge" with no question open (the lock at his first key, the words after the composer's pause).
    await otherTab(cardTargetKey(ID), JSON.stringify({ to: 'reply' }))
    await otherTab(cardDraftKey(ID), 'Also check the hedge')
    expect(field()!.value, 'the words show here').toBe('Also check the hedge')
    expect(targetLine(), 'with the line saying where they go').toBe(REPLY_LINE)
    // A question opens on the card here.
    await render('needsAnswer', recorder(sent), NO_STAYS, { updatedAt: at(1) })
    expect(filesUnder(), 'still a reply').not.toBe('decision')
    expect(targetLine()).toBe(REPLY_LINE)
    expect(lockStored(), 'the reply lock kept').toEqual({ to: 'reply' })
    // One more key here keeps that lock: it is not replaced by the open decision's.
    field()!.focus()
    await typeIn(field()!, 'Also check the hedge and the gate')
    expect(lockStored()).toEqual({ to: 'reply' })
    await pressSend()
    expect(sent.map((x) => x.text)).toEqual(['Also check the hedge and the gate'])
    expect(sent[0]!.box?.re, 'filed under the newest box, never as the decision\'s answer').toBeTruthy()
  })

  it('words that land with no lock (the server\'s copy after mount, dictation) take one as they appear, with a line', async () => {
    const sent: Sent[] = []
    await render('needsAnswer', recorder(sent))
    expect(filesUnder()).toBe('decision')
    // Written into the card's key after it mounted, by no key of his here.
    await act(async () => { writeDraft(cardDraftKey(ID), 'Mulch now, keep it off the stems') })
    expect(field()!.value).toBe('Mulch now, keep it off the stems')
    expect(targetLine(), 'a line under them').toMatch(/^Answers: Mulch the roses now/)
    expect(lockStored(), 'and a lock beside them').toMatchObject({ to: 'decision', id: `own` })
    // The question is answered elsewhere: the line says so, and they go as a reply.
    await render('answer', recorder(sent), NO_STAYS, { updatedAt: at(1) })
    expect(targetLine()).toBe(GONE_LINE)
    await pressSend()
    expect(sent[0]!.box?.re, 'a reply under the newest box').toBeTruthy()
  })

  it('a lock another window takes later is followed here while the field shows words', async () => {
    await render('needsAnswer', recorder([]))
    await otherTab(cardDraftKey(ID), 'Bark or chips?')
    expect(lockStored()).toMatchObject({ to: 'decision' })
    // That window's own lock lands after its words: this field follows it.
    await otherTab(cardTargetKey(ID), JSON.stringify({ to: 'reply' }))
    expect(targetLine()).toBe(REPLY_LINE)
    expect(filesUnder()).not.toBe('decision')
    // Taken away there while the words stay here: they keep a lock.
    await otherTab(cardTargetKey(ID), null)
    expect(lockStored(), 'words keep a lock').toEqual({ to: 'reply' })
    expect(targetLine()).toBe(REPLY_LINE)
  })

  it('a keystroke while a send is on its way: once it is taken, the new words keep a lock, and the line still says what he sent', async () => {
    let release!: (ok: boolean) => void
    const sent: string[] = []
    const follow: Follow = (_id, text) => { sent.push(text); return new Promise<boolean>((r) => { release = r }) }
    await render('answer', follow)
    field()!.focus()
    await typeIn(field()!, 'How deep around the stems?')
    await vi.waitFor(() => expect(readDraft(cardDraftKey(ID))).toBe('How deep around the stems?'))
    await pressSend()
    expect(sent).toEqual(['How deep around the stems?'])
    // He types again before the server answers.
    await typeIn(field()!, 'And the hedge?')
    await act(async () => { release(true) })
    await vi.waitFor(() => expect(lockStored(), 'the new words take a lock').toEqual({ to: 'reply' }))
    expect(field()!.value, 'his new words stay in the field').toBe('And the hedge?')
    expect(sendingLine()?.textContent, 'what he sent stays in sight under them').toContain('How deep around the stems?')
    expect(lockStored(), 'and the lock stays').toEqual({ to: 'reply' })
  })
})

describe('a reply begun in the Inbox moves into the card once per decision (review r3 finding 4)', () => {
  it('moved once; after he empties the card\'s field, words he types in the Inbox again stay there', async () => {
    writeDraft(ASK_KEY, 'Mulch now, the rain can wait')
    await render('held', recorder([]))
    expect(readDraft(cardDraftKey(ID)), 'moved into the card').toBe('Mulch now, the rain can wait')
    expect(readDraft(ASK_KEY)).toBe('')
    // He empties the card's field, goes to the Inbox and types there, then comes back.
    field()!.focus()
    await typeIn(field()!, '')
    await vi.waitFor(() => expect(readDraft(cardDraftKey(ID))).toBe(''))
    await act(async () => { root!.render(null) })
    focused = null
    writeDraft(ASK_KEY, 'After the rain, then')
    await render('held', recorder([]))
    expect(readDraft(cardDraftKey(ID)), 'not moved a second time').toBe('')
    expect(readDraft(ASK_KEY), 'the Inbox keeps its own words').toBe('After the rain, then')
  })

  it('never while he types in the Inbox\'s field drawn in this window: the same words never sit in two fields', async () => {
    writeDraft(ASK_KEY, 'Mulch now')
    const inbox = document.createElement('textarea')
    inbox.setAttribute('data-draft-key', ASK_KEY)
    document.body.appendChild(inbox)
    inbox.focus()
    await render('held', recorder([]))
    expect(readDraft(cardDraftKey(ID)), 'the card\'s field stays empty').toBe('')
    expect(readDraft(ASK_KEY), 'his words stay where he types them').toBe('Mulch now')
  })
})

describe('the note\'s room under the field: always there, hidden while there is nothing to say (review r3 finding 5; the first word moves nothing below)', () => {
  it('an empty field keeps the room of the line its first word brings: the same words, hidden', async () => {
    await render('answer', recorder([]))
    expect(targetLine(), 'nothing to read yet').toBeNull()
    const room = keptRoom()
    expect(room, 'the room is there before any word').toBeTruthy()
    expect((room as HTMLElement).style.visibility).toBe('hidden')
    const reserved = room!.textContent
    field()!.focus()
    await typeIn(field()!, 'Pine')
    expect(targetLine(), 'the first word fills the room in with the words it reserved').toBe(reserved)
    expect(host.querySelectorAll('[data-testid="org-thread-field-target"]').length, 'one slot, never a second row').toBe(1)
  })

  it('a follow-up that greys only its box: the line goes, its room stays, hidden', async () => {
    await render('answer', recorder([]))
    field()!.focus()
    await typeIn(field()!, 'Pine bark around the hedge too?')
    await pressSend()
    expect(targetLine()).toBeNull()
    // Hidden, or holding his reply on its way (thread-sending.tsx, the one-card switch): the slot is never gone.
    expect(keptRoom() ?? sendingLine(), 'the room under the field stays').toBeTruthy()
  })

  it('with threads_ack_stays off the room stays after a send too', async () => {
    flags.threads_ack_stays = false
    await render('answer', recorder([]))
    field()!.focus()
    await typeIn(field()!, 'Pine bark around the hedge too?')
    await pressSend()
    expect(targetLine()).toBeNull()
    expect(keptRoom() ?? sendingLine()).toBeTruthy()
  })

  it('kept while the card is greyed whole for its stay, and when it turns white: the end of a stay takes no room away', async () => {
    const t = baseThread('answer')
    const greyed = stayAcked(NO_STAYS, t as never, NOW)
    await render('answer', recorder([]), greyed)
    field()!.focus()
    await typeIn(field()!, 'Pine bark around the hedge too?')
    await pressSend()
    // The room is kept: hidden, or holding his reply on its way (thread-sending.tsx, the one-card switch).
    const sending = () => host.querySelector('[data-testid="org-thread-sending"]')
    expect(keptRoom() ?? sending(), 'its room kept while greyed').toBeTruthy()
    await render('answer', recorder([]), NO_STAYS)
    expect(keptRoom(), 'white again: the room is still there, hidden').toBeTruthy()
    expect(targetLine(), 'white again: nothing to read in it').toBeNull()
    expect(sending(), 'white again: no reply line either').toBeNull()
  })
})
