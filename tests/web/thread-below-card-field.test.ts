/**
 * The one field of a card of a task below (web/src/components/org/PoppedThreadCard.tsx) sends as the node's own cards'
 * field does (thread-card-field.tsx): his answer while the card's decision is open, else a reply that names one box, the
 * newest that takes words, so the server reads that one alone. Sent with no box it read every message of the card, the
 * unread ones too. What he sends stands on the card once, his answer in the line under the field, any other line in its Request, and the
 * field stays his to type in. The card is mounted for real in a list that holds his presses; its composer and the send are played. Invented orchard data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { framesDone, timerFrames } from '../helpers/timer-frames.js'

/** The page's frames, counted, so a test waits for the one a press asked for. */
const frames = timerFrames()

const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_conversation_status', 'threads_requests', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_card_boxes', 'threads_box_input', 'threads_choice_reads_box', 'threads_leave_at_once', 'threads_pop_up']
const FLAGS = Object.fromEntries(ON.map((id) => [id, true]))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => FLAGS, useExperimental: (id: string) => ON.includes(id), experimentalOn: (id: string) => ON.includes(id) }))
vi.mock('../../web/src/hooks/useStableNavigate', () => ({ useStableNavigate: () => () => {} }))
vi.mock('../../web/src/components/common/AgentText', async (real) => ({ ...(await real<object>()), AgentText: (p: { text: string }) => h('span', null, p.text) }))
vi.mock('../../web/src/utils/markdown', async (real) => ({ ...(await real<object>()), renderMarkdownWithRefs: (text: string) => text }))
type Send = (text: string, images?: unknown[]) => Promise<boolean>
/** Each field of the card as last drawn, by its test id. */
const fields = new Map<string, { send: Send; typed: (v: string) => void }>()
vi.mock('../../web/src/components/chat/ReplyComposer', () => ({
  ReplyComposer: (p: { testId: string; onSend: Send; onValueChange?: (v: string) => void }) => { fields.set(p.testId, { send: p.onSend, typed: (v) => p.onValueChange?.(v) }); return h('div', { 'data-testid': p.testId }) },
}))
interface Went { text: string; askId?: string; box?: { re: string; at?: string } }
const went: Went[] = []
let answer: (w: Went) => Promise<unknown>
vi.mock('../../web/src/components/org/thread-follow-up-send', async (real) => ({
  ...(await real<object>()),
  replyBelow: (to: { askId?: string }, _k: unknown, text: string, _i: unknown, from: { box?: Went['box'] }) => { const w = { text, askId: from.box ? undefined : to.askId, box: from.box }; went.push(w); return answer(w) },
}))
const kept = new Map<string, unknown>()
vi.mock('../../web/src/utils/drafts', async (real) => ({ ...(await real<object>()), readDraftJson: (k: string) => kept.get(k), writeDraftJson: (k: string, v: unknown) => { kept.set(k, v) }, clearDraft: (k: string) => { kept.delete(k) } }))

const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
const { setReplyTag } = await import('../../src/core/org/reply-card-switch')
const { setOneMatter } = await import('../../src/core/org/one-matter-switch')
const { setAckEveryCard } = await import('../../web/src/components/org/ack-every-card')
const { PoppedThreadCard } = await import('../../web/src/components/org/PoppedThreadCard')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { DECISION_BOX, boxGreyed, cardGreyed } = await import('../../web/src/components/org/ack-stay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const now = Date.now()
const iso = (min: number) => new Date(now + min * 60_000).toISOString()
const PRUNED = 'tm-0c0000000001', WATERED = 'tm-0c0000000002', ID = 'th-0c0000000000'
const asked = (id: string, no: number, min: number, text: string, said: string) => ({
  id, at: iso(min - 1), text, via: 'follow-up', req: no, round: 'A', readsNothing: true, answer: { text: said, at: iso(min) },
  replies: [{ id: id.replace('tm-', 'rp-'), name: 'A1', at: iso(min), filedAt: iso(min), kind: 'answer', text: said, from: 'answer' }],
})
const MESSAGES = [asked(PRUNED, 1, -30, 'Is the row pruned?', 'Pruned, the cuttings are by the gate.'), asked(WATERED, 2, -20, 'And is it watered?', 'Watered, the butt is half empty.')]
const row = (more: object): Thread => ({ id: ID, title: 'Orchard row', titled: true, createdAt: iso(-60), updatedAt: iso(-10), owner: { task_id: 'task-below', title: 'Prune the pears', by: 'task' }, messages: MESSAGES, ...more }) as unknown as Thread
const READ = row({ state: 'answered' })
/** The task's own words ask: they are the decision's box, and both answers before it wait with their keys. */
const DECIDES = row({ messages: MESSAGES.map((m) => ({ ...m, via: 'chat' })), reply: 'The net is in the shed.', replyIs: 'reply', replyAt: iso(-10), state: 'needs', needsAt: iso(-10), askId: 'ask-0c1', ask: 'Net the row now?', options: [{ id: 'o-1', label: 'Net it' }, { id: 'o-2', label: 'Leave it' }] })

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let list: ReturnType<typeof useAckStay>
const BASE = { error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} }
function List({ t, drawing = 0 }: { t: Thread; drawing?: number }) {
  list = useAckStay({ ...BASE, threads: [t] } as unknown as State, 'node-orchard', { every: true })
  const drawn = list.state.threads![0]!
  return list.provide(h(PoppedThreadCard, { key: drawing, node: 'node-orchard', name: 'Orchard', t: drawn, state: list.state, now, snoozed: false, listed: true, foldable: false } as never)) as never
}
const draw = (t: Thread, drawing = 0) => act(async () => { root!.render(h(List, { t, drawing })) })
const FIELD = 'org-thread-popped-input'
const line = (text: string) => act(async () => { fields.get(FIELD)!.typed(text); await fields.get(FIELD)!.send(text) })
const times = (text: string) => host.textContent!.split(text).length - 1
/** The list hears of a press in the task after the frame that shows it (ack-stay-store.tsx press): that frame, then that task. */
const listHears = async () => { await framesDone(act, frames); await framesDone(act, frames) }
const pick = async (label: string) => {
  await act(async () => { [...host.querySelectorAll('[data-testid="org-answer-option"]')].find((x) => x.textContent!.includes(label))!.dispatchEvent(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('click', { bubbles: true })) })
  await listHears()
}

beforeAll(() => {
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setAckEveryCard(() => true)
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.Node = dom.window.Node; g.HTMLElement = dom.window.HTMLElement; g.Element = dom.window.Element; g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = frames.request; g.cancelAnimationFrame = frames.cancel
  g.getComputedStyle ??= () => ({})
})
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setAckEveryCard(() => false) })
beforeEach(() => {
  went.length = 0; kept.clear(); fields.clear()
  answer = async (w) => ({ thread: READ, message: { id: `tm-0c00000000a${went.length}`, at: iso(0), text: w.text, via: 'follow-up' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root!.unmount() }); document.body.innerHTML = '' })

describe('the field of a card of a task below', () => {
  it('two answers unread and no decision: his line names the newest box, which greys alone', async () => {
    await draw(READ)
    await line('Then mulch it')
    expect(went.map((w) => w.box)).toEqual([{ re: WATERED, at: iso(-20) }])
    expect(cardGreyed(list.greyed, ID)).toBe(false)
    expect(boxGreyed(list.greyed, ID, WATERED)).toBe(true)
    expect(boxGreyed(list.greyed, ID, PRUNED)).toBe(false)
  })
  it('a card with no line under its field, greyed whole by his send: his words stand on it once, and the field is empty for the next', async () => {
    const was = [...ON]
    ON.splice(0, ON.length, 'threads_ack_stays', 'threads_ack_clear')
    try {
      await draw(READ)
      await line('Then mulch it')
      await listHears()
      expect(cardGreyed(list.greyed, ID)).toBe(true)
      expect(times('Then mulch it'), host.innerHTML).toBe(1)
      expect(host.querySelectorAll('[data-testid="org-thread-popped-sent-words"]').length).toBe(1)
    } finally { ON.splice(0, ON.length, ...was) }
  })
  it('his answer in words, with the decision open: it is the decision\'s, and names no box', async () => {
    await draw(DECIDES)
    await line('Net it, but not the last tree')
    expect(went).toEqual([{ text: 'Net it, but not the last tree', askId: undefined, box: undefined }])
    expect(boxGreyed(list.greyed, ID, DECISION_BOX)).toBe(true)
    expect(cardGreyed(list.greyed, ID), 'two answers are unread').toBe(false)
  })
  it('a line after he picked an option is no answer to it: it names one box, and both stand on the card once', async () => {
    await draw(DECIDES)
    await pick('Net it')
    expect(boxGreyed(list.greyed, ID, DECISION_BOX)).toBe(true)
    await line('Mind the last tree')
    expect(went.find((w) => w.text === 'Mind the last tree')?.box).toEqual({ re: WATERED, at: iso(-20) })
    expect(cardGreyed(list.greyed, ID)).toBe(false)
    expect(boxGreyed(list.greyed, ID, PRUNED), 'the older answer is still his to read').toBe(false)
    expect(times('Mind the last tree'), 'his line is said once').toBe(1)
    expect(host.querySelectorAll('[data-chosen]').length, 'the option he picked stays marked').toBe(1)
  })
  it('his answer in words, with two answers still his to read: it is said under the field, and the field takes his next words', async () => {
    await draw(DECIDES)
    const field = () => host.querySelector(`[data-testid="${FIELD}"]`)!
    await line('Net it, but not the last tree')
    expect(times('Net it, but not the last tree')).toBe(1)
    expect(field().closest('[inert], [hidden], .thread-stay-field'), host.innerHTML).toBeNull()
  })
  it('two sends in a row, his answer and then a line: each stands on the card once', async () => {
    await draw(DECIDES)
    await line('Net it, but not the last tree')
    expect(times('Net it, but not the last tree')).toBe(1)
    await line('Mind the ladder')
    expect(times('Net it, but not the last tree'), 'the later line leaves his answer where it is').toBe(1)
    expect(times('Mind the ladder'), 'the later line stands too').toBe(1)
  })
  it('his answer greys the decision, never the field: the words stand under it, and the next line in the list, as a message of its Request', async () => {
    await draw(DECIDES)
    const field = host.querySelector(`[data-testid="${FIELD}"]`)!
    await line('Net it, but not the last tree')
    expect(host.querySelector(`[data-testid="${FIELD}"]`), 'the same field, never drawn anew').toBe(field)
    expect(field.closest('[inert], [aria-hidden="true"]'), 'his to type in').toBeNull()
    const said = () => [...host.querySelectorAll('.org-thread-field-line[data-said] .org-thread-sending-one')].map((x) => x.textContent)
    expect(said()).toEqual(['Net it, but not the last tree \u00b7 Sent'])
    await line('Mind the ladder')
    expect(said(), 'his answer stays').toEqual(['Net it, but not the last tree \u00b7 Sent'])
    expect([...host.querySelectorAll('[data-request] .org-request-said')].filter((x) => x.textContent!.includes('Mind the ladder')).length, 'the next line in the list').toBe(1)
    expect(boxGreyed(list.greyed, ID, WATERED), 'the newest answer, which the line follows up').toBe(true)
    expect(boxGreyed(list.greyed, ID, PRUNED)).toBe(false)
    expect(host.querySelectorAll('[data-testid="org-thread-popped-sent"]').length, 'nothing comes in under the card').toBe(0)
  })
  it('the answer to his words ends the decision as he types on: the field is the same one, so the focus and the caret stay', async () => {
    await draw(DECIDES)
    const field = host.querySelector(`[data-testid="${FIELD}"]`)!
    await line('Net it, but not the last tree')
    await draw(row({ state: 'answered', updatedAt: iso(1), messages: [...MESSAGES, { id: 'tm-0c00000000a1', at: iso(0), text: 'Net it, but not the last tree', via: 'follow-up', answer: { text: 'Netted, the last one left open.', at: iso(1) } }] }))
    expect(host.querySelector(`[data-testid="${FIELD}"]`)).toBe(field)
    expect(times('Net it, but not the last tree'), 'said once').toBe(1)
  })
  it('drawn anew while the decision is greyed (its group folded, then opened): the card still says what he sent, once', async () => {
    await draw(DECIDES)
    await line('Net it, but not the last tree')
    await draw(DECIDES, 1)
    expect(boxGreyed(list.greyed, ID, DECISION_BOX)).toBe(true)
    expect(times('Net it, but not the last tree')).toBe(1)
    expect(host.querySelector('.org-thread-field-line[data-said]')?.textContent).toContain('Net it, but not the last tree \u00b7 Sent')
  })
  it('an answer of pictures alone says how many went', async () => {
    await draw(DECIDES)
    await act(async () => { await fields.get(FIELD)!.send('', [{}, {}]) })
    expect(host.querySelector('[data-testid="org-thread-sending"]')?.textContent).toBe('2 pictures \u00b7 Sent')
  })
  it('an answer that did not go leaves no line of it', async () => {
    await draw(DECIDES)
    answer = async () => { throw new Error('Not sent') }
    await line('Net it')
    expect(host.querySelector('.org-thread-field-line')!.hasAttribute('data-said')).toBe(false)
  })
  it('his answer from the decision\'s own Reply is said there, and never again in the card\'s field', async () => {
    await draw(DECIDES)
    const before = new Set(fields.keys())
    const key = [...host.querySelectorAll('[data-testid="org-thread-box-reply"]')].at(-1)!
    await act(async () => { key.dispatchEvent(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('click', { bubbles: true })) })
    const opened = [...fields.keys()].filter((id) => !before.has(id))
    expect(opened, 'its own field opened').toHaveLength(1)
    await act(async () => { fields.get(opened[0]!)!.typed('Net it tonight'); await fields.get(opened[0]!)!.send('Net it tonight') })
    expect(boxGreyed(list.greyed, ID, DECISION_BOX)).toBe(true)
    expect(times('Net it tonight')).toBe(1)
  })
})
