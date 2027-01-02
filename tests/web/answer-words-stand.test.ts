/**
 * Words typed to a decision stand in its field from the press on, whatever holds the decision: a letter, a Board choice, a task's
 * ask, as they do on the thread's own (web/src/components/org/stay-said.tsx HeldField). Without this, words sent to a decision
 * letter would leave the card on send and return only once the page is drawn anew.
 * Cards mounted for real in a list that holds the presses; the composer and the server are played. Invented orchard data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'

// Where a draft is kept: there before the page's modules read it.
vi.hoisted(() => {
  const m = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } } })
})
const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_conversation_status', 'threads_requests', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_card_boxes', 'threads_box_input', 'threads_choice_reads_box', 'threads_leave_at_once', 'ask_threads']
let light = false
const on = (id: string) => ON.includes(id) || (light && id === 'threads_light_card')
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => Object.fromEntries([...ON, ...(light ? ['threads_light_card'] : [])].map((id) => [id, true])), useExperimental: on, experimentalOn: on, experimentOnAt: () => undefined }))
vi.mock('../../web/src/hooks/useStableNavigate', () => ({ useStableNavigate: () => () => {} }))
vi.mock('../../web/src/components/common/AgentText', async (real) => ({ ...(await real<object>()), AgentText: (p: { text: string }) => h('span', null, p.text) }))
vi.mock('../../web/src/utils/markdown', async (real) => ({ ...(await real<object>()), renderMarkdownWithRefs: (text: string) => text }))
type Send = (text: string, images?: unknown[]) => Promise<boolean>
/** Each field as last drawn, by its draft key. */
const fields = new Map<string, Send>(), typed = new Map<string, (v: string) => void>()
vi.mock('../../web/src/components/chat/ReplyComposer', () => ({ ReplyComposer: (p: { draftKey: string; onSend: Send; onValueChange?: (v: string) => void }) => { fields.set(p.draftKey, p.onSend); typed.set(p.draftKey, (v) => p.onValueChange?.(v)); return h('textarea', { 'data-draft-key': p.draftKey, readOnly: true }) } }))
const ACTIONS = [{ id: 'net', label: 'Net it' }, { id: 'leave', label: 'Leave it' }]
let letters: { letters: unknown[] } = { letters: [] }
vi.mock('../../web/src/components/inbox/letter-store', () => ({ getLetterSnapshot: () => letters, loadLetters: async () => {}, subscribeLetters: () => () => {}, patchLetter: () => {} }))
/** The server's answer to his words, given when the case says. */
let answer: (ok: boolean) => void = () => {}
/** Each send that left the card, and `sent` waits for the next: it leaves once the card has painted. */
let sends = 0, before = 0
const sent = () => act(async () => { await vi.waitFor(() => { expect(sends, 'his send left the card').toBeGreaterThan(before) }, { interval: 1 }); before = sends })
const asked = () => new Promise<boolean>((done, fail) => { sends++; answer = (ok) => (ok ? done(true) : fail(new Error('offline'))) })
vi.mock('../../web/src/api/human-inbox', async (real) => ({ ...(await real<object>()), humanReplyToLetter: () => asked().then(() => ({})) }))
vi.mock('../../web/src/api/kept-writes', async (real) => ({ ...(await real<object>()), keepWrite: asked }))
vi.mock('../../web/src/hooks/useSessionSend', () => ({ useSessionSend: () => ({ send: asked }) }))
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>'), g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })
  g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0); g.cancelAnimationFrame ??= clearTimeout
  g.getComputedStyle ??= () => ({})
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const now = Date.now(), iso = (min: number) => new Date(now + min * 60_000).toISOString()
const WORDS = 'Only the far half, please', ASK = 'Net the row now?', TASK = 'node-orchard', HELD = 'ask-0d1'
const owner = (asks: boolean) => ({ id: TASK, title: 'Orchard', phase: 'AGENT_COMPLETE', session_id: 'sess-orchard-1', threads_on: true, org_role: 'lead', user_status: { state: asks ? 'needs' : 'working', actions: asks ? [{ id: HELD, kind: 'ask', summary: ASK, at: iso(-1), options: ACTIONS }] : [] } })
const KINDS = [
  ['a decision letter', { letter: { id: 'lt-orchard-1', task: TASK, options: ACTIONS } }, 'draft:letter-reply:lt-orchard-1'],
  ['a Board choice', { choice: { board: TASK, id: 'net', options: ACTIONS.map((a) => ({ value: a.id, label: a.label })) } }, `draft:choice-reply:${TASK}:net`],
  ['a task\'s ask', { heldAsk: { id: HELD, ask: ASK, was: 'working' } }, ''],
] as const
/** Beside the decision an answer he has not read, or nothing. */
const READ = { id: 'tm-0d0000000001', at: iso(-21), text: 'Is the row pruned?', asks: 'Asked: Is the row pruned?', via: 'follow-up', req: 1, round: 'A', readsNothing: true, answer: { text: 'Pruned, the cuttings are by the gate.', at: iso(-20) }, replies: [{ id: 'rp-0d0000000001', name: 'A1', at: iso(-20), filedAt: iso(-20), kind: 'answer', text: 'Pruned, the cuttings are by the gate.', from: 'answer' }] }

/** Each send, as the card made it: the question it answers is the seventh. */
const went: unknown[][] = []
let host: HTMLElement, root: { render: (n: unknown) => void; unmount: () => void }, no = 0
function List({ t, asks }: { t: Thread; asks: boolean }) {
  const list = useAckStay({ error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {}, threads: [t] } as unknown as State, TASK, { every: true })
  const drawn = list.state.threads![0]!, task = owner(asks)
  return h(MemoryRouter, null, list.provide(h(ThreadItem, { t: drawn, all: [drawn], shared: new Set(), tasks: [task], state: list.state, onFollowUp: async (...a: unknown[]) => { sends++; went.push(a); return true }, name: 'Orchard', now, snoozed: false, owner: task } as never)) as never)
}
const draw = (more: object, asks = false) => act(async () => { root.render(h(List, { asks, t: { id: `th-0d${String(no).padStart(10, '0')}`, title: 'Orchard row', titled: true, createdAt: iso(-60), updatedAt: iso(0), messages: [], ...more } as unknown as Thread })) })
const times = (text: string) => host.textContent!.split(text).length - 1
beforeEach(() => { no++; before = sends; localStorage.clear(); fields.clear(); letters = { letters: [{ id: 'lt-orchard-1', type: 'action_required', createdAt: 1, sender: { taskId: TASK }, actions: ACTIONS, thread: [] }] }; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { root.unmount() }); document.body.innerHTML = ''; light = false })

describe.each([['the card', false], ['the lighter card', true]] as const)('his own words to a decision, on %s', (_look, lighter) => {
  describe.each(KINDS)('%s', (kind, holds, key) => {
    const asks = kind === 'a task\'s ask'
    const waits = { ...holds, state: 'needs', needsAt: iso(-1), ask: ASK, reply: 'The net is in the shed.', replyIs: 'reply', replyAt: iso(-1) }
    const say = async () => {
      const send = key ? fields.get(key) : [...fields].find(([k]) => k.includes(HELD))?.[1]
      expect(send, [...fields.keys()].join()).toBeTruthy()
      await act(async () => { void send!(WORDS) })
      await sent()
    }
    it.each([['nothing else on the card', []], ['an answer he has not read beside it', [READ]]] as const)('with %s: once from his press on, taken, and filed', async (_what, messages) => {
      light = lighter
      await draw({ ...waits, messages }, asks)
      await say()
      expect(times(WORDS), `at his press: ${host.textContent}`).toBe(1)
      await act(async () => { answer(true) })
      expect(times(WORDS), `taken: ${host.textContent}`).toBe(1)
      letters = { letters: [] }
      const filed = { id: 'tm-0d0000000009', at: iso(0), text: WORDS, via: asks ? 'chat' : 'letter', readsNothing: true }
      await draw({ state: 'working', updatedAt: iso(1), messages: [...messages, filed], reply: waits.reply, replyIs: 'reply', replyAt: waits.replyAt }, false)
      expect(times(WORDS), `filed: ${host.textContent}`).toBe(1)
    })
    it('one that did not go stands nowhere: the field is his again', async () => {
      light = lighter
      await draw(waits, asks)
      await say()
      await act(async () => { answer(false) })
      expect(times(WORDS), host.textContent!).toBe(0)
      expect(host.querySelector('.thread-stay-field')).toBeNull()
    })
  })
})

// No sentence of his has a word on whether it is answered: words the agent said nothing after stand plain, and their Request says WIP.
describe('words he sends on the lighter card stand once and plain, from his press on', () => {
  beforeEach(() => { light = true })
  const click = (at: string) => act(async () => { const el = host.querySelector(at); expect(el, at).toBeTruthy(); el!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  const say = async (field: Element | null, text: string) => { const key = field?.getAttribute('data-draft-key'); expect(key, host.textContent!).toBeTruthy(); await act(async () => { typed.get(key!)!(text) }); await act(async () => { void fields.get(key!)!(text); typed.get(key!)!('') }); await sent() }
  const said = (text: string) => [times(text), times('no reply')]
  it('sent to the whole thread', async () => {
    const NEXT = { ...READ, id: 'tm-0d0000000002', text: 'And the plums?', asks: 'Asked: And the plums?', req: 2, answer: { text: 'The plums too.', at: iso(-10) }, replies: [{ ...READ.replies[0]!, id: 'rp-0d0000000002', at: iso(-10), filedAt: iso(-10), text: 'The plums too.' }] }
    const t = { state: 'answered', messages: [READ, NEXT] }
    await draw(t)
    await click('[data-testid="org-thread-reply-key"]')
    await say(host.querySelector('.light-foot-field [data-draft-key]'), WORDS)
    expect(said(WORDS), host.textContent!).toEqual([1, 0])
    await draw({ ...t, state: 'working', updatedAt: iso(1), messages: [READ, NEXT, { id: 'tm-0d0000000008', at: iso(0), text: WORDS, via: 'follow-up', req: 3, round: 'A', readsNothing: true }] })
    expect(said(WORDS), `filed: ${host.textContent}`).toEqual([1, 0])
    await say(host.querySelector('.light-foot-field [data-draft-key]'), 'ok, thanks')
    expect(said('ok, thanks'), host.textContent!).toEqual([1, 0])
  })
  it('sent under a decision he answered', async () => {
    await draw({ state: 'needs', needsAt: iso(-1), ask: ASK, askId: 'ask-0d2', options: ACTIONS, reply: 'The net is in the shed.', replyIs: 'reply', replyAt: iso(-1), messages: [READ] })
    await act(async () => { ([...host.querySelectorAll('[data-testid="org-answer-option"]')][0] as HTMLElement).dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    await sent()
    await click('[data-decision-box] [data-testid="org-thread-box-reply"]')
    await say(host.querySelector('[data-decision-box] [data-testid="org-thread-box-reply-field"] [data-draft-key]'), WORDS)
    expect(said(WORDS), host.textContent!).toEqual([1, 0])
  })
  // With an answer still to read on the card, words to the whole thread must not go as a second answer to the decision: that would clear the pick.
  it('sent to the thread once he answered its decision: about the thread, and his pick stands', async () => {
    went.length = 0
    await draw({ state: 'needs', needsAt: iso(-1), ask: ASK, askId: 'ask-0d3', options: ACTIONS, reply: 'The net is in the shed.', replyIs: 'reply', replyAt: iso(-1), messages: [READ] })
    await click('[data-testid="org-answer-option"]')
    await sent()
    // With one Request open the card's menu opens the field for the thread.
    await click('[data-testid="org-thread-menu-btn"]')
    await act(async () => { const item = [...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent!.includes('New request')); expect(item, document.body.textContent!).toBeTruthy(); item!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    await say(host.querySelector('.light-foot-field [data-draft-key]'), WORDS)
    expect(said(WORDS), host.textContent!).toEqual([1, 0])
    expect(host.querySelector('.light-foot-sent')?.textContent).toContain(WORDS)
    expect(host.querySelector('[data-decision-box] [data-chosen]')?.textContent).toContain('Net it')
    expect(went.map((x) => [x[1], !!x[6]]), 'the pick alone answers').toEqual([['Net it', true], [WORDS, false]])
  })
  it('sent from the field of its Request', async () => {
    await draw({ state: 'answered', messages: [READ] })
    await click('[data-request] [data-testid="org-thread-box-reply"]')
    await say(host.querySelector('[data-testid="org-thread-box-reply-field"] [data-draft-key]'), WORDS)
    expect(said(WORDS), host.textContent!).toEqual([1, 0])
  })
})
