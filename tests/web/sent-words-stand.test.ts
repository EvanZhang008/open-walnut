/**
 * Sent words stand where they were sent, from the press on, on every card (web/src/components/org/sent-in-place.ts, the one
 * rule and the one record of each send). A Reply, with a picture or without, belongs to the Request it was written in: it must
 * not stand at the card's end as a Request of its own until a reload.
 * Both kinds of card, mounted for real in a list that holds the presses; the composer and the send are played. Invented orchard data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_conversation_status', 'threads_requests', 'threads_one_card', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_card_boxes', 'threads_box_input', 'threads_choice_reads_box', 'threads_leave_at_once', 'threads_pop_up']
const FLAGS = Object.fromEntries(ON.map((id) => [id, true]))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => FLAGS, useExperimental: (id: string) => ON.includes(id), experimentalOn: (id: string) => ON.includes(id), experimentOnAt: () => undefined }))
vi.mock('../../web/src/hooks/useStableNavigate', () => ({ useStableNavigate: () => () => {} }))
vi.mock('../../web/src/components/common/AgentText', async (real) => ({ ...(await real<object>()), AgentText: (p: { text: string }) => h('span', null, p.text) }))
vi.mock('../../web/src/utils/markdown', async (real) => ({ ...(await real<object>()), renderMarkdownWithRefs: (text: string) => text }))
type Send = (text: string, images?: unknown[]) => Promise<boolean>
/** Each field of the card as last drawn, by its test id. */
/** Whether each holds the height it had at his send. */
const tall = new Map<string, boolean>()
const fields = new Map<string, { send: Send; typed: (v: string) => void }>()
vi.mock('../../web/src/components/chat/ReplyComposer', () => ({
  ReplyComposer: (p: { testId: string; draftKey?: string; holdHeight?: boolean; onSend: Send; onValueChange?: (v: string) => void }) => { tall.set(p.testId, !!p.holdHeight); for (const k of [p.testId, p.draftKey]) if (k) fields.set(k, { send: p.onSend, typed: (v) => p.onValueChange?.(v) }); return h('textarea', { 'data-testid': p.testId, 'data-draft-key': p.draftKey, readOnly: true }) },
}))
interface Went { text: string; images?: unknown[]; askId?: string; box?: { re: string; at?: string } }
const went: Went[] = []
let answer: (w: Went) => Promise<unknown>
vi.mock('../../web/src/components/org/thread-follow-up-send', async (real) => ({
  ...(await real<object>()),
  replyBelow: (to: { askId?: string }, _k: unknown, text: string, images: unknown[] | undefined, from: { box?: Went['box'] }) => { const w = { text, ...(images ? { images } : {}), askId: from.box ? undefined : to.askId, box: from.box }; went.push(w); return answer(w) },
}))
const kept = new Map<string, unknown>()
// The words themselves wait in a store of its own (this DOM gives none), for the case that moves them to another field.
const words = new Map<string, string>()
;(globalThis as unknown as Record<string, unknown>).localStorage = { getItem: (k: string) => words.get(k) ?? null, setItem: (k: string, v: string) => { words.set(k, v) }, removeItem: (k: string) => { words.delete(k) }, key: (i: number) => [...words.keys()][i] ?? null, get length() { return words.size } }
vi.mock('../../web/src/utils/drafts', async (real) => ({ ...(await real<object>()), readDraftJson: (k: string) => kept.get(k), writeDraftJson: (k: string, v: unknown) => { kept.set(k, v) }, clearDraft: (k: string) => { kept.delete(k) } }))

const { setAckEveryCard } = await import('../../web/src/components/org/ack-every-card')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { writeDraft } = await import('../../web/src/utils/drafts')
const { cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { GONE_LINE } = await import('../../web/src/components/org/card-field-target')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const now = Date.now()
const iso = (min: number) => new Date(now + min * 60_000).toISOString()
const PRUNED = 'tm-0c0000000001', WATERED = 'tm-0c0000000002', ID = 'th-0c0000000000'
const asked = (id: string, no: number, min: number, text: string, said: string) => ({
  id, at: iso(min - 1), text, asks: `Asked: ${text}`, via: 'follow-up', req: no, round: 'A', readsNothing: true, answer: { text: said, at: iso(min) },
  replies: [{ id: id.replace('tm-', 'rp-'), name: 'A1', at: iso(min), filedAt: iso(min), kind: 'answer', text: said, from: 'answer' }],
})
const MESSAGES = [asked(PRUNED, 1, -30, 'Is the row pruned?', 'Pruned, the cuttings are by the gate.'), asked(WATERED, 2, -20, 'And is it watered?', 'Watered, the butt is half empty.')]
const row = (more: object): Thread => ({ id: ID, title: 'Orchard row', titled: true, createdAt: iso(-60), updatedAt: iso(-10), owner: { task_id: 'task-below', title: 'Prune the pears', by: 'task' }, messages: MESSAGES, ...more }) as unknown as Thread
const READ = row({ state: 'answered' })
/** The task's own words ask: they are the decision's box, and both answers before it wait with their keys. */
const OWNER = { id: 'node-orchard', title: 'Orchard', phase: 'AGENT_COMPLETE', session_id: 'sess-orchard-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const CARDS = ['the node\'s own card', 'a card of a task below'] as const
type Which = (typeof CARDS)[number]
let which: Which = CARDS[0]
/** The card is drawn in the Time view, by thread. */
let inTime = false, visit: unknown = null

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const BASE = { error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} }
/** The question the last send named, and the option of it. */
let pressed: { ask?: string; pick?: string } | undefined
const onFollowUp = async (_id: string, text: string, images?: unknown[], box?: Went['box'], _onAnswer?: unknown, _seen?: unknown, press?: typeof pressed) => { pressed = press; const w = { text, ...(images ? { images } : {}), box }; went.push(w); await answer(w); return true }
/** The card has its close key. */
let foldable = false
function List({ t }: { t: Thread }) {
  const list = useAckStay({ ...BASE, threads: [t] } as unknown as State, 'node-orchard', { every: true })
  const drawn = list.state.threads![0]!
  return h(MemoryRouter, null, h(InTimeContext.Provider, { value: inTime ? visit : null } as never, list.provide(h(ThreadItem, { t: drawn, all: [drawn], shared: new Set(), tasks: [OWNER], state: list.state, onFollowUp, name: 'Orchard', now, snoozed: false, owner: OWNER, foldable } as never)) as never) as never)
}
/** Each case has a thread of its own: what the list holds greyed is kept by thread. */
let no = 0
const threadNow = () => `th-0c${String(no).padStart(10, '0')}`
const draw = (row: Thread) => act(async () => { const t = { ...row, id: threadNow() } as Thread, { owner, ...own } = t; root!.render(h(List, { t: which === CARDS[1] ? { ...t, owner } : own as Thread })) })
const click = (el: Element) => act(async () => { el.dispatchEvent(new (globalThis as unknown as { window: { Event: typeof Event } }).window.Event('click', { bubbles: true })) })
const times = (text: string, el: Element = host) => el.textContent!.split(text).length - 1
const request = (n: number) => host.querySelector(`[data-request][data-n="${n}"]`)!
/** One with nothing open in it is a line: he opens it. */
const openLine = async (el: Element | null) => { const line = el?.querySelector('[data-testid="org-thread-box-line"]'); if (line) await click(line) }
/** He presses Reply in Request `n`, or in the part `el` of the card: the field it opens. */
const replyIn = async (n: number) => { await openLine(request(n)); await click(request(n).querySelector('[data-testid="org-thread-box-reply"]')!); return fieldIn(request(n)) }
const fieldIn = (el: Element) => sayIn(el.querySelector('[data-testid="org-thread-box-reply-field"] [data-testid$="-input"]')!.getAttribute('data-testid')!)
/** His own answer, the last of a decision's options: the field of the question asked now. */
const ownAnswer = () => host.querySelector('[data-decision-box] [data-draft-key]')!.getAttribute('data-draft-key')!
function sayIn(id: string) {
  return async (text: string, images?: unknown[]) => { await act(async () => { fields.get(id)!.typed(text); void fields.get(id)!.send(text, images).catch(() => {}); fields.get(id)!.typed('') }); await act(async () => {}) }
}
/** The same, open already or not: no press closes it. A decision that waits has his own answer in its box and no Reply. */
const openReply = async (el: () => Element) => {
  await openLine(el())
  if (!el().querySelector('[data-testid="org-thread-box-reply"]')) return sayIn(ownAnswer())
  if (!el().querySelector('[data-testid="org-thread-box-reply-field"] [data-testid$="-input"]')) await click(el().querySelector('[data-testid="org-thread-box-reply"]')!)
  return fieldIn(el())
}

beforeAll(() => {
  setAckEveryCard(() => true)
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.Node = dom.window.Node; g.HTMLElement = dom.window.HTMLElement; g.Element = dom.window.Element; g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0); g.cancelAnimationFrame ??= clearTimeout
  g.getComputedStyle ??= () => ({})
})
afterAll(() => { setAckEveryCard(() => false) })
beforeEach(() => {
  no++; went.length = 0; kept.clear(); words.clear(); fields.clear(); which = CARDS[0]; inTime = false; visit = newVisit()
  // The card's own field stands beside the last Request's box only with words of his kept in it.
  words.set(cardDraftKey(threadNow()), 'Take')
  answer = async (w) => ({ thread: READ, message: { id: `tm-0c00000000a${went.length}`, at: iso(0), text: w.text, via: 'follow-up' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root!.unmount() }); document.body.innerHTML = '' })

/** The card's own field, at its foot. */
const foot = () => fields.get(which === CARDS[1] ? 'org-thread-popped-input' : cardDraftKey(threadNow()))!
const type = (text: string) => act(async () => { foot().typed(text) })
/** He sends `text` from the foot; the composer empties as it does. */
const say = async (text: string, images?: unknown[]) => {
  await type(text)
  let broke: unknown
  const n = went.length
  await act(async () => {
    void foot().send(text, images).catch((e: unknown) => { broke = e })
    foot().typed('')
    // On its way once the card has painted (useLeaveCard.ts).
    for (let i = 0; i < 100 && went.length === n && !broke; i++) await new Promise((done) => { setTimeout(done, 1) })
  })
  await act(async () => {})
  if (broke) throw broke
}
/** The task's own words ask: the decision's box, and both answers before it wait with their keys. */
const ASKS = { reply: 'The net is in the shed.', replyIs: 'reply', replyAt: iso(0), state: 'needs', needsAt: iso(0), updatedAt: iso(0), askId: 'ask-0c1', ask: 'Net the row now?', options: [{ id: 'o-1', label: 'Net it' }, { id: 'o-2', label: 'Leave it' }] }

const PICTURE = { data: 'AAAA', mediaType: 'image/png', name: 'gate.png' }
const WORDS = 'And the one by this gate'
/** His words as the server files them: part of the Request he typed them in. */
const filed = (more: object = {}) => ({ id: 'tm-0c0000000009', at: iso(0), text: WORDS, via: 'follow-up', re: PRUNED, sameAs: PRUNED, req: 3, round: 'A', readsNothing: true, images: ['/tmp/images/gate.png'], ...more })

describe.each(CARDS)('words he sent from a Request stay in it, on %s', (card) => {
  beforeEach(() => { which = card })
  it.each([['with a picture', [PICTURE]], ['alone', undefined]] as const)('%s: at his press, once filed, and once answered', async (_what, images) => {
    await draw(READ)
    const requests = host.querySelectorAll('[data-request]').length
    const send = await replyIn(1)
    let take = () => {}
    const was = answer
    answer = (w) => new Promise((r) => { take = () => r(was(w)) })
    await send(WORDS, images as never)
    expect(went).toHaveLength(1)
    const stands = (when: string) => {
      expect(times(WORDS, request(1)), `${when}: in the Request he wrote in`).toBe(1)
      expect(times(WORDS), `${when}: once on the card`).toBe(1)
      expect(host.querySelectorAll('[data-request]').length, `${when}: no Request of its own`).toBe(requests)
      if (images) expect(request(1).querySelector('.chat-image-preview img')?.getAttribute('src'), `${when}: the picture he sent`).toBe('data:image/png;base64,AAAA')
    }
    stands('on its way')
    await act(async () => { take() })
    stands('taken')
    const m = filed(images ? {} : { images: undefined })
    await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, m] }))
    stands('filed')
    await draw(row({ state: 'answered', updatedAt: iso(1), messages: [...MESSAGES, { ...m, answer: { text: 'That one is pruned too.', at: iso(1) }, replies: [{ id: 'rp-0c0000000009', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'That one is pruned too.', from: 'answer' }] }] }))
    stands('answered')
    expect(times('That one is pruned too.', request(1)), 'its answer comes under it').toBe(1)
  })
  it('two in a row, then more words: each stays in the Request', async () => {
    await draw(READ)
    await (await replyIn(1))(WORDS, [PICTURE])
    await (await replyIn(1))('Both of them', [PICTURE])
    await replyIn(1)
    expect([times(WORDS, request(1)), times('Both of them', request(1))]).toEqual([1, 1])
    expect(request(1).querySelectorAll('.chat-image-preview')).toHaveLength(2)
  })
  it('one that did not go leaves nothing standing: its words are in the field again', async () => {
    await draw(READ)
    answer = async () => { throw new Error('Not sent') }
    const send = await replyIn(1)
    await send(WORDS, [PICTURE])
    expect(request(1).querySelector('[data-testid="org-thread-box-reply-sent"]')).toBeNull()
  })
})

// Words sent by a decision's Reply stand as the field comes back, without a reload. The same short words sent twice are two
// messages, each drawn once, and neither makes its Request wait for an answer.
describe.each([['List', false], ['Time', true]] as const)('short words on an answer, on the node\'s own card, in %s', (_view, time) => {
  beforeEach(() => { which = CARDS[0]; inTime = time })
  it('two in a row, the same words: each stands once in its Request, and nothing there waits for an answer', async () => {
    await draw(READ)
    const words = (n: number, re: string, req: number) => ({ id: `tm-0c00000000a${n}`, at: iso(n - 4), text: 'ok, thanks', via: 'follow-up', re, reReplies: ['A1'], reactsTo: { req }, inBox: true, readsNothing: true, act: true })
    const stand = (when: string, first: number, second: number) => {
      expect([times('ok, thanks', request(1)), times('ok, thanks', request(2)), times('ok, thanks')], `${when}: ${host.textContent}`).toEqual([first, second, first + second])
    }
    await (await openReply(() => request(1)))('ok, thanks')
    stand('at his press', 1, 0)
    await draw({ ...READ, messages: [...MESSAGES, words(1, PRUNED, 1)] } as never)
    stand('once filed', 1, 0)
    expect(host.textContent).not.toMatch(/No reply yet|WIP/)
    await (await openReply(() => request(2)))('ok, thanks')
    stand('the second, at his press', 1, 1)
    await draw({ ...READ, messages: [...MESSAGES, words(1, PRUNED, 1), words(2, WATERED, 2)] } as never)
    stand('the second, once filed', 1, 1)
    expect(host.textContent).not.toMatch(/No reply yet|WIP/)
    await (await openReply(() => request(1)))('ok, thanks')
    await draw({ ...READ, messages: [...MESSAGES, words(1, PRUNED, 1), words(2, WATERED, 2), words(3, PRUNED, 1)] } as never)
    stand('a third in the first', 2, 1)
    expect(host.textContent).not.toMatch(/No reply yet|WIP/)
  })
})

// What is still to come is said once, by the Request; a sentence of his is who, when and his words.
describe.each([['List', false], ['Time', true]] as const)('a sentence he sends in a Request with a message still to read, in %s', (_view, time) => {
  beforeEach(() => { which = CARDS[0]; inTime = time })
  it('its Request says WIP once from his press on, and no more once it is answered', async () => {
    const more = { id: 'rp-0c0000000007', name: 'A2', at: iso(-25), filedAt: iso(-25), kind: 'answer', text: 'The far end is tied up too.', from: 'answer', placed: true }
    const all = [{ ...MESSAGES[0]!, replies: [...MESSAGES[0]!.replies, more] }, MESSAGES[1]!]
    const t = row({ state: 'answered', messages: all })
    const served = (x: Thread) => ({ ...x, status5: status5Of({ ...x, id: threadNow() } as never, now) }) as Thread
    await draw(served(t))
    expect(times('WIP', request(1))).toBe(0)
    let take = () => {}
    const was = answer
    answer = (w) => new Promise((r) => { take = () => r(was(w)) })
    await (await openReply(() => request(1)))(WORDS)
    const says = (when: string, wip = 1) => { expect([times(WORDS, request(1)), times('WIP', request(1)), times('No reply yet', request(1))], `${when}: ${request(1).textContent}`).toEqual([1, wip, 0]) }
    says('at his press')
    // His field's room is his words' alone: a row beside them there presses them flat (2026-12-26).
    expect(request(1).querySelectorAll('[data-in-room] .org-request-response, [data-in-room] .empty-state').length).toBe(0)
    await act(async () => { take() })
    says('taken')
    const m = filed({ id: 'tm-0c00000000a1', images: undefined })
    await draw(served(row({ state: 'working', updatedAt: iso(0), messages: [...all, m] })))
    says('filed')
    const answered = { ...m, answer: { text: 'That one is pruned too.', at: iso(1) }, replies: [{ id: 'rp-0c0000000009', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'That one is pruned too.', from: 'answer', placed: true }] }
    await draw(served(row({ state: 'answered', updatedAt: iso(1), messages: [...all, answered] })))
    expect(times('WIP', request(1)), 'answered').toBe(0)
  })
  it('its Request says it once, and nothing beside his time, where his Reply read the last of it', async () => {
    const t = row({ state: 'answered', messages: MESSAGES })
    await draw({ ...t, status5: status5Of({ ...t, id: threadNow() } as never, now) } as Thread)
    await (await openReply(() => request(1)))(WORDS)
    expect([times(WORDS, request(1)), times('WIP', request(1))], request(1).textContent!).toEqual([1, 1])
    expect(request(1).querySelector('.org-request-sent-words .org-request-when')!.textContent).toMatch(/^\d+:\d\d [AP]M$/)
  })
  it('what the agent says after his sentence, naming none, stands under it at once, as a reload draws it; what was said before stays over it', async () => {
    const served = (messages: object[], min: number) => { const x = row({ state: 'working', updatedAt: iso(min), messages }); return { ...x, status5: status5Of({ ...x, id: threadNow() } as never, now) } as Thread }
    const LATER = 'All rows were counted.', OLDER = MESSAGES[0]!.answer.text
    const order = () => { const text = request(1).textContent!; return [OLDER, WORDS, LATER].map((x) => text.indexOf(x)).filter((x) => x >= 0) }
    await draw(served(MESSAGES, -10))
    await (await openReply(() => request(1)))(WORDS)
    const his = filed({ id: 'tm-0c00000000a1', at: iso(0), ownAnswer: true, images: undefined }), place = request(1).querySelector('.org-request-sent-words')!
    await draw(served([...MESSAGES, his], 0))
    const later = { ...MESSAGES[0]!, replies: [...MESSAGES[0]!.replies, { id: 'rp-0c0000000031', name: 'A2', at: iso(1), filedAt: iso(1), kind: 'answer', text: LATER, from: 'answer', noAnswer: true }] }
    await draw(served([later, MESSAGES[1]!, his], 1))
    expect(order(), request(1).textContent!).toHaveLength(3)
    expect(order(), request(1).textContent!).toEqual([...order()].sort((x, y) => x - y))
    expect(request(1).querySelector('.org-request-sent-words') === place, 'his words are not made anew as it comes').toBe(true)
  })
  it('two he sends: the Request says WIP once till the last is answered, the same at his press, once filed, when words that name none come, and loaded again', async () => {
    const served = (messages: object[], min: number) => { const x = row({ state: 'working', updatedAt: iso(min), messages }); return { ...x, status5: status5Of({ ...x, id: threadNow() } as never, now) } as Thread }
    const none = (n: number, min: number, more: object = {}) => ({ id: `rp-0c000000002${n}`, name: `A${n}`, at: iso(min), filedAt: iso(min), kind: 'answer', text: `All rows were counted, part ${n}.`, from: 'answer', noAnswer: true, ...more })
    const TWO = 'and how old is it', waits = [WORDS, TWO]
    const his = () => [...request(1).querySelectorAll('.org-request-said .org-thread-q')].flatMap((x) => waits.filter((w) => x.textContent!.startsWith(w))) // their time comes after them
    const says = (when: string) => { expect([his(), times('WIP', request(1)), times('No reply yet', request(1))], `${when}: ${request(1).textContent}`).toEqual([waits, 1, 0]) }
    await draw(served(MESSAGES, -10))
    await (await openReply(() => request(1)))(WORDS)
    const one = filed({ id: 'tm-0c00000000a1', ownAnswer: true, images: undefined }), two = filed({ id: 'tm-0c00000000a2', req: 4, text: TWO, at: iso(1), ownAnswer: true, images: undefined })
    await draw(served([...MESSAGES, one], 0))
    await (await openReply(() => request(1)))(TWO)
    says('at his press')
    await draw(served([...MESSAGES, one, two], 1))
    says('filed')
    // What the agent says on the thread and names no Request is kept under his newest sentence, as words that answer none.
    const said = [...MESSAGES, one, { ...two, replies: [none(1, 2)] }]
    await draw(served(said, 2))
    // They stand in this Request, to be read, and his two questions wait on. What he just sent stands for its minute.
    says('words that name none')
    const again = async (t: Thread) => { await act(async () => { root!.unmount() }); await new Promise((r) => { setTimeout(r, 0) }); root = createRoot(host); await draw(t) }
    await again(served(said, 2))
    // Nobody answered either, so both stand, whatever the agent said since.
    says('loaded again')
    const met = [...MESSAGES, { ...one, replies: [none(2, 3, { noAnswer: undefined, text: 'That one is pruned too.', placed: true })] }, said[3]!]
    await draw(served(met, 3))
    // It stands for its minute, on the page he has open.
    says('the first is answered')
    await again(served(met, 3))
    // The first stands over its answer, still to read; the second waits on.
    says('the first is answered, loaded again')
  })
})


describe.each(CARDS.flatMap((card) => [[card, 'List', false], [card, 'Time', true]] as const))('what he sends from a decision, his answer and then its Reply, on %s, in %s', (card, _view, time) => {
  beforeEach(() => { which = card; inTime = time })
  const SAID = ['Yes, net it now', 'Start at the gate', 'And leave the far row']
  it('each stands once, in order: from his press on, as he types the next, once filed, and once answered', async () => {
    const t = row({ ...ASKS, messages: MESSAGES } as never)
    await draw(t)
    const decision = () => host.querySelector('[data-decision-box]')!
    const stand = (n: number, when: string) => {
      expect(SAID.map((s) => times(s)), when).toEqual(SAID.map((_, i) => (i < n ? 1 : 0)))
      const text = host.textContent!, at = SAID.slice(0, n).map((s) => text.indexOf(s))
      expect(at, `${when}: in the order he sent them`).toEqual([...at].sort((a, b) => a - b))
    }
    for (const [i, words] of SAID.entries()) {
      await (await openReply(decision))(words)
      stand(i + 1, `${i + 1} sent`)
      await openReply(decision)
      stand(i + 1, 'as he types on')
    }
    // The ids the server answered his sends with.
    const mine = SAID.map((text, i) => ({ id: `tm-0c00000000a${i + 1}`, at: iso(0), text, via: 'follow-up', re: WATERED, req: 3, round: 'A', readsNothing: true }))
    await draw({ ...t, state: 'working', updatedAt: iso(0), messages: [...t.messages, ...mine] } as Thread)
    stand(3, 'filed')
    const answered = { answer: { text: 'The net is up.', at: iso(1) }, replies: [{ id: 'rp-0c00000000b2', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'The net is up.', from: 'answer', placed: true }] }
    await draw({ ...t, state: 'answered', updatedAt: iso(1), messages: [...t.messages, ...mine.map((m, i) => (i === 2 ? { ...m, ...answered } : m))] } as Thread)
    stand(3, 'answered')
  })
  // 2027-01-01: he picked, then wrote a sentence from the Reply beside the question, and the agent's emoji on it came only with a new load of the page.
  it('an emoji the agent puts on the sentence from its Reply stands on it as it comes, and on no other', async () => {
    const t = row({ ...ASKS, messages: MESSAGES } as never), decision = () => host.querySelector('[data-decision-box]')!, UP = '\u{1F44D}'
    await draw(t)
    for (const words of SAID.slice(0, 2)) await (await openReply(decision))(words)
    const mine = (marked: object) => SAID.slice(0, 2).map((text, i) => ({ id: `tm-0c00000000a${i + 1}`, at: iso(i / 10), text, via: 'follow-up', re: WATERED, req: 3, round: 'A', readsNothing: true, ...(i ? marked : {}) }))
    const now = (marked: object) => draw({ ...t, state: 'working', updatedAt: iso(1), messages: [...t.messages, ...mine(marked)] } as Thread)
    const marks = () => [...host.querySelectorAll('[data-testid="message-reactions"]')].map((x) => [x.textContent, x.parentElement!.textContent])
    await now({})
    expect(marks()).toEqual([])
    await now({ reactions: [{ emoji: UP, at: iso(1) }], asksNothing: { by: 'agent', at: iso(1) } })
    expect(marks()).toEqual([[UP, `${SAID[1]}${UP}`]])
    expect(SAID.map((s) => times(s))).toEqual([1, 1, 0])
  })
  // 2026-12-26: they were filed in no Request, and once answered the decision said "Sent, see below" twice over a box named "Message", empty in Time.
  it('they are the Request\'s the decision stands in: the lines after his answer name it, and the reply comes on one card with its name', async () => {
    const question = { id: 'rp-0c00000000c1', name: 'A2', at: iso(0), filedAt: iso(0), kind: 'ask', text: ASKS.reply, from: 'ask', ask: ASKS.ask, askId: ASKS.askId, options: ASKS.options.map((o) => o.label), placed: true }
    const messages = MESSAGES.map((m) => (m.id === WATERED ? { ...m, replies: [...m.replies, question] } : m))
    const t = row({ ...ASKS, messages } as never), decision = () => host.querySelector('[data-decision-box]')!
    await draw(t)
    const now = (more: object) => ({ ...t, state: 'working', ask: undefined, askId: undefined, options: undefined, needsAt: undefined, updatedAt: iso(1), ...more }) as unknown as Thread
    const past = messages.map((m) => (m.id === WATERED ? { ...m, replies: m.replies.map((r) => (r === question ? { ...r, acted: { how: 'reply', at: iso(1) } } : r)) } : m))
    const mine = SAID.slice(0, 2).map((text, i) => ({ id: `tm-0c00000000a${i + 1}`, at: iso(1 + i / 10), text, via: 'follow-up', sameAs: WATERED, req: 3 + i, round: 'C', readsNothing: true, ...(i ? { re: WATERED, inBox: true } : { chose: true, took: { ask: ASKS.ask, askId: ASKS.askId } }) }))
    await (await openReply(decision))(SAID[0]!)
    await draw(now({ messages: [...past, mine[0]] }))
    await (await openReply(decision))(SAID[1]!)
    expect(went.map((w) => w.box), 'his answer names no box, the line after it the Request and the question it is on, and no reply there to read').toEqual([undefined, { re: WATERED, replies: ['A0'], reply: question.id }])
    await draw(now({ messages: [...past, ...mine] }))
    const said = 'The net is up at the gate.', reply = { answer: { text: said, at: iso(2) }, replies: [{ id: 'rp-0c00000000b3', name: 'C1', at: iso(2), filedAt: iso(2), kind: 'answer', text: said, from: 'answer', placed: true }] }
    await draw(now({ state: 'answered', reply: said, replyAt: iso(2), updatedAt: iso(2), messages: [...past, mine[0], { ...mine[1], ...reply }] }))
    expect(SAID.slice(0, 2).map((x) => [times(x), times(x, decision())]), 'each once, where he wrote it').toEqual([[1, 1], [1, 1]])
    expect(times('Sent, see below')).toBe(0)
    const names = [...host.querySelectorAll('.org-request-name')].map((x) => x.textContent)
    expect(names, 'nothing of it is a message of no Request').not.toContain('Message')
    const on = [...host.querySelectorAll('[data-request]')].filter((x) => times(said, x))
    expect(on.map((x) => x.querySelector('.org-request-title')!.textContent)).toEqual([expect.stringContaining('Request 2')])
    expect(host.querySelectorAll('[data-request]').length, 'the two Requests, each one card').toBe(2)
    // Drawn anew: in Request 2, all of it.
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    // The page forgets how the card was drawn one timer turn after it left (drawn-open.ts): the turn after that one.
    await new Promise((done) => { setTimeout(done, 0) })
    await draw(now({ state: 'answered', reply: said, replyAt: iso(2), updatedAt: iso(2), messages: [...past, mine[0], { ...mine[1], ...reply }] }))
    expect(host.querySelectorAll('[data-request]').length).toBe(2)
    const drawn = () => [...SAID.slice(0, 2), said].map((x) => times(x, request(2)))
    expect(drawn(), 'only the words right before what he has not read stand beside it').toEqual([0, 1, 1])
    await click(request(2).querySelector('[data-testid="org-request-read"]')!)
    expect(drawn()).toEqual([1, 1, 1])
  })
})

// The field keeps its place when it comes back for the next sentence: any lower and the card's pinned last row would cover it.
describe.each(CARDS.flatMap((card) => [[card, 'while the server is asked', false], [card, 'once the server has it, the field closed', true]] as const))('the field he types on in after a send from a Reply, on %s, %s', (card, _when, taken) => {
  const LINE = 30, FIELD = 40, proto = () => (globalThis as unknown as { window: { HTMLElement: typeof HTMLElement } }).window.HTMLElement.prototype
  let rects: PropertyDescriptor | undefined, style: typeof getComputedStyle
  beforeEach(() => { which = card; if (!taken) answer = () => new Promise(() => {}); style = globalThis.getComputedStyle; rects = Object.getOwnPropertyDescriptor(proto(), 'getBoundingClientRect') })
  afterEach(() => { (globalThis as unknown as Record<string, unknown>).getComputedStyle = style; if (rects) Object.defineProperty(proto(), 'getBoundingClientRect', rects); else delete (proto() as Partial<HTMLElement>).getBoundingClientRect })
  it.each([['a Request', () => READ, () => request(1)], ['a decision', () => row({ ...ASKS, messages: MESSAGES } as never), () => host.querySelector('[data-decision-box]')!]] as const)('in %s: it stands where it stood, and the list goes up by his sentence', async (_what, thread, where) => {
    await draw(thread())
    await openLine(where())
    // A decision that waits has his own answer among its options, no Reply: once answered it has one, as any message.
    if (!where().querySelector('[data-testid="org-thread-box-reply"]')) await (await openReply(where))('The new one')
    await openReply(where)
    // A list 300 px tall that scrolls; the box he writes in is its lines and its field, from 200 px down.
    for (const [k, v] of [['scrollHeight', 2000], ['clientHeight', 300]] as const) Object.defineProperty(host, k, { value: v, configurable: true })
    host.scrollTop = 0
    ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = (el: Element) => (el === host ? { overflowY: 'auto', scrollPaddingTop: '0px' } : { marginTop: '0px', marginBottom: '0px' })
    const px = (el: Element) => parseFloat(/(?:min-)?height:\s*([\d.]+)/i.exec(el.getAttribute('style') ?? '')?.[1] ?? '0')
    const lines = () => [...where().querySelectorAll('[data-testid="org-thread-box-reply-sent"]')].filter((x) => !x.closest('[data-testid="org-thread-box-reply-field"]')).reduce((n, x) => n + Math.max(LINE, px(x), px(x.parentElement!)), 0)
    const open = () => { const x = where().querySelector('[data-testid="org-thread-box-reply-field"]'); return x && !x.hasAttribute('hidden') ? FIELD : 0 }
    const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top })
    proto().getBoundingClientRect = function (this: HTMLElement) {
      const top = 200 - host.scrollTop
      if (this === host) return rect(0, 300) as DOMRect
      if (this === where()) return rect(top, lines() + open()) as DOMRect
      if (where().contains(this) && this.closest('[data-testid="org-thread-box-reply-field"]')) return rect(top + lines(), FIELD) as DOMRect
      return rect(-500, 10) as DOMRect
    }
    const field = () => where().querySelector('[data-testid="org-thread-box-reply-field"] textarea')!.getBoundingClientRect().top
    const at = field()
    for (const [n, words] of ['Net it now', 'From the gate on'].entries()) {
      await fieldIn(where())(words)
      if (taken) await vi.waitFor(async () => { await act(async () => { await new Promise((done) => { setTimeout(done, 5) }) }); expect(open(), 'closed once the server has it').toBe(0); expect(where().querySelector('[data-testid="org-thread-box-reply-field"]')).toBeNull() })
      await click(where().querySelector('[data-testid="org-thread-box-reply"]')!)
      expect(lines(), 'his sentences stand over the field').toBe(LINE * (n + 1))
      expect([field(), host.scrollTop], `after ${n + 1}`).toEqual([at, LINE * (n + 1)])
    }
  })
})

describe.each([['a decision', () => row({ ...ASKS, messages: MESSAGES } as never), () => host.querySelector('[data-decision-box]')!], ['a Request', () => READ, () => request(1)]] as const)('the server takes them late, sent from %s', (_what, thread, where) => {
  it('the first taken only after the next went: both stand, in the order he sent them', async () => {
    await draw(thread())
    const takes: (() => void)[] = []
    const was = answer
    answer = (w) => new Promise((r) => { takes.push(() => r(was(w))) })
    const both = (when: string) => { expect([times('Net it now'), times('From the gate on')], when).toEqual([1, 1]); expect(host.textContent!.indexOf('Net it now'), `${when}: in order`).toBeLessThan(host.textContent!.indexOf('From the gate on')) }
    await (await openReply(where))('Net it now')
    if (where().querySelector('[data-testid="org-thread-box-reply-field"]')) await click(where().querySelector('[data-testid="org-thread-box-reply"]')!)
    await (await openReply(where))('From the gate on')
    both('both on their way')
    await act(async () => { takes[0]!() })
    both('the first taken')
    await act(async () => { takes[1]!() })
    both('both taken')
  })
})

describe.each(CARDS)('a sentence from the foot of %s stands at once where a reload puts it', (card) => {
  beforeEach(() => { which = card })
  const SAID = 'Bring the ladder too'
  const mine = (more: object = {}) => ({ id: 'tm-0c0000000021', at: iso(0), text: SAID, via: 'follow-up', re: WATERED, sameAs: WATERED, req: 3, round: 'A', readsNothing: true, ...more })
  it.each([['alone', undefined], ['with a picture', [PICTURE]]] as const)('in the Request of the newest message, %s: from his press, as he types on, filed and answered', async (_what, images) => {
    await draw(READ)
    const requests = host.querySelectorAll('[data-request]').length
    const stands = (when: string, n = requests) => {
      expect(times(SAID, request(2)), `${when}: in its Request`).toBe(1)
      expect(times(SAID), `${when}: once on the card`).toBe(1)
      expect(host.querySelectorAll('[data-request]').length, `${when}: no Request more`).toBe(n)
      expect(request(2).querySelectorAll('.org-request-name').length, `${when}: under its Request's one name`).toBe(1)
      if (images) expect(request(2).querySelector('.chat-image-preview img')?.getAttribute('src'), when).toBe('data:image/png;base64,AAAA')
    }
    let take = () => {}
    const was = answer
    answer = (w) => new Promise((r) => { take = () => r(was(w)) })
    await say(SAID, images as never)
    stands('on its way')
    expect(host.querySelector('[data-testid="org-thread-sending"]'), 'no second line of it under the field').toBeNull()
    await act(async () => { take() })
    stands('taken')
    await type('And')
    stands('as he types on')
    const pics = images ? { images: ['/tmp/images/gate.png'] } : {}
    await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, mine(pics)] }))
    stands('filed')
    await draw(row({ state: 'answered', updatedAt: iso(1), messages: [...MESSAGES, mine({ ...pics, answer: { text: 'It is by the shed.', at: iso(1) }, replies: [{ id: 'rp-0c0000000021', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'It is by the shed.', from: 'answer' }] })] }))
    stands('answered')
    expect(times('It is by the shed.', request(2))).toBe(1)
  })
  // 2026-12-26: the record of a send went with the field, and the page's own copy of his words stood beside the stored one for good.
  it('folded before the server has filed it, then opened: once, answered too', async () => {
    foldable = true
    await draw(READ)
    let take = () => {}
    const was = answer
    answer = (w) => new Promise((r) => { take = () => r(was(w)) })
    try {
      await say(SAID)
      await click(host.querySelector('[data-testid="org-thread-close"]')!)
      await act(async () => { take() })
      await draw(row({ state: 'working', updatedAt: iso(1), messages: [...MESSAGES, mine()] }))
      await click(host.querySelector('[data-testid="org-thread-show"]')!)
      await draw(row({ state: 'answered', updatedAt: iso(2), messages: [...MESSAGES, mine({ answer: { text: 'It is by the shed.', at: iso(2) }, replies: [{ id: 'rp-0c0000000021', name: 'A1', at: iso(2), filedAt: iso(2), kind: 'answer', text: 'It is by the shed.', from: 'answer' }] })] }))
      expect([times(SAID), times('It is by the shed.')]).toEqual([1, 1])
      expect(host.querySelectorAll('[data-request][data-n="2"]')).toHaveLength(1)
    } finally { answer = was; foldable = false }
  })
  it('with no message of his to reply to: a box of its own with no Request number, the same one once filed', async () => {
    const own = () => [...host.querySelectorAll('[data-request]:not([data-n])')].find((x) => x.textContent!.includes(SAID))!
    const news = { messages: [MESSAGES[0]], reply: 'The net came today.', replyIs: 'reply', replyAt: iso(-5) } as object
    await draw(row({ state: 'answered', ...news }))
    await say(SAID)
    expect(went[0]!.box?.re).toBe('description')
    expect(times(SAID, own())).toBe(1)
    const at = own()
    await draw(row({ state: 'working', ...news, updatedAt: iso(1), messages: [MESSAGES[0], mine({ re: 'description', sameAs: undefined })] as never }))
    expect(own(), 'never drawn anew').toBe(at)
    expect([times(SAID, at), times(SAID)]).toEqual([1, 1])
  })
  // its Request was one line as he sent from the foot, and his sentence went in behind it.
  it('the newest message of its Request still waits: that Request stands whole as drawn, the other stays its one line, and his sentence goes in it', async () => {
  const waits = { id: 'tm-0c0000000019', at: iso(-1), text: 'And the far row?', via: 'follow-up', re: WATERED, sameAs: WATERED, req: 2, round: 'A', readsNothing: true }
  const read = row({ state: 'answered', messages: MESSAGES.map((m) => ({ ...m, ackedAt: iso(-1), replies: (m as unknown as { replies: object[] }).replies.map((r) => ({ ...r, acted: { how: 'ack', at: iso(-1) } })) })).concat(waits as never) } as never)
  await draw({ ...read, status5: status5Of({ ...read, id: threadNow() } as never, now) } as Thread)
  // a Request whose last words of his wait stands whole (request-stands.ts); the one he is done with is a line.
    const whole = (n: number) => host.querySelectorAll(`[data-request][data-n="${n}"]:not([data-folded])`).length
  expect([whole(1), whole(2)], 'as drawn').toEqual([0, 1])
  // Grey marks a Request that is done with, so one that still waits is whole and not grey.
  expect(request(2).hasAttribute('data-grey'), 'it waits for an answer').toBe(false)
  await say(SAID)
  expect([whole(1), whole(2)], 'the other has not opened').toEqual([0, 1])
  expect(times(SAID, request(2)), 'whole, with his sentence').toBe(1)
})
  it('one that did not go is no message of the card', async () => {
    await draw(READ)
    answer = async () => { throw new Error('Not sent') }
    await say(SAID)
    expect(times(SAID)).toBe(0)
  })
  it('two in a row: both in it, and the second names a message the server has', async () => {
    await draw(READ)
    await say(SAID)
    await say('And the rope')
    expect([times(SAID, request(2)), times('And the rope', request(2))]).toEqual([1, 1])
    // The server puts lines sent with no answer between them in one request: drawn as two, the list went up by a height that then left.
    expect([request(2).querySelectorAll('.org-request-name').length, times('WIP', request(2))], 'its Request says it, once').toEqual([1, 1])
    expect(went.map((w) => w.box?.re)).toEqual([WATERED, WATERED])
  })
  it('one moved to another card later never comes back from here', async () => {
    await draw(READ)
    await say(SAID)
    await draw(row({ state: 'working', updatedAt: iso(1), messages: [...MESSAGES, mine()] }))
    await draw(row({ state: 'working', updatedAt: iso(2), messages: MESSAGES }))
    expect(times(SAID)).toBe(0)
  })
})

describe.each(CARDS)('words he sent from the foot of %s', (card) => {
  beforeEach(() => { which = card })
  // Sent words stay on the card while more are typed, also when the server already has them.
  it('two in a row, then more words: both read on the card all the while', async () => {
    const t = READ
    await draw(t)
    const both = (when: string) => expect([times('First, the ladder'), times('Then the net')], when).toEqual([1, 1])
    await say('First, the ladder')
    await say('Then the net')
    both('sent')
    await type('And')
    both('as he types on')
    const mine = (id: string, text: string) => ({ id, at: iso(0), text, via: 'follow-up', re: WATERED, sameAs: WATERED, req: 2, round: 'A', readsNothing: true })
    await draw({ ...t, state: 'working', updatedAt: iso(1), messages: [...t.messages, mine('tm-0c00000000a1', 'First, the ladder'), mine('tm-0c00000000a2', 'Then the net')] } as Thread)
    both('filed')
    await type('')
    both('the field empty again')
  })
})

describe.each(CARDS)('a line he began before a question came, on %s', (card) => {
  beforeEach(() => { which = card })
  it.each([['two answers to read', MESSAGES.map((m) => ({ ...m, via: 'chat' }))], ['nothing else on the card', []]] as const)('with %s: it goes as a reply that names its box, and the question stays open', async (_what, messages) => {
    await draw(row({ state: 'working', messages: messages as never }))
    await type('And the ladd')
    await draw(row({ ...ASKS, messages: messages as never }))
    expect(host.textContent, 'the question is on the card').toContain('Net the row now?')
    await say('And the ladder')
    expect(went).toHaveLength(1)
    expect(went[0]!.box?.re, 'the server takes words that name no box as the answer').toBeTruthy()
    if (!messages.length) expect(went[0]!.box?.at, 'and none of the question is read').toBeUndefined()
    expect(host.querySelectorAll('[data-testid="org-answer-option"]:not(:disabled)').length, 'the question is his to answer yet').toBe(2)
    // His answer is the question's own field.
    await sayIn(ownAnswer())('Net it tonight')
    await vi.waitFor(() => expect(went).toHaveLength(2))
    expect(went[1]!.box, 'the answer names no box').toBeUndefined()
  })
  const NEXT = { ...ASKS, updatedAt: iso(2), needsAt: iso(2), askId: 'ask-0c2', ask: 'Sell the pears at the gate?', options: [{ id: 'o-3', label: 'Sell them' }], reply: 'The crates are full.', replyAt: iso(2) }
  const chat = MESSAGES.map((m) => ({ ...m, via: 'chat' }))
  it('the question he began to answer is replaced by another as he types: the line under the field says his words go as a reply, and so they do', async () => {
    const says = () => host.querySelector('[data-testid="org-thread-field-target"]:not([aria-hidden])')?.textContent ?? null
    await draw(row({ ...ASKS, messages: chat as never }))
    const first = ownAnswer()
    await act(async () => { fields.get(first)!.typed('Net it, but') })
    // Its composer keeps the words beside it (utils/drafts.ts), as the real one does.
    writeDraft(first, 'Net it, but')
    expect(says()).not.toBe(GONE_LINE)
    await draw(row({ ...NEXT, messages: chat as never }))
    expect(host.textContent, 'the new question is on the card').toContain('Sell the pears at the gate?')
    expect(ownAnswer(), 'with a field of its own').not.toBe(first)
    expect(says()).toBe(GONE_LINE)
    await sayIn(first)('Net it, but leave the last tree')
    await vi.waitFor(() => expect(went).toHaveLength(1))
    expect(went.map((w) => !!w.box), 'a reply, never the answer to the new one').toEqual([true])
  })
  it('his answer and the line after it both did not go: sent again from the field of the question, they are his answer', async () => {
    await draw(row({ ...ASKS, messages: chat as never }))
    const settles: Array<() => void> = []
    answer = () => new Promise((_done, fail) => { settles.push(() => fail(new Error('Not sent'))) })
    await sayIn(ownAnswer())('Net it')
    await vi.waitFor(() => expect(settles).toHaveLength(1))
    await (await openReply(() => host.querySelector('[data-decision-box]')!))('Mind the ladder')
    await vi.waitFor(() => expect(settles).toHaveLength(2))
    expect(went.map((w) => !!w.box), 'his answer, then a line that names a box').toEqual([false, true])
    await act(async () => { settles[1]!(); await Promise.resolve() })
    await act(async () => { settles[0]!(); await Promise.resolve() })
    // The question waits again, and so does its own field.
    await sayIn(ownAnswer())('Net it, and mind the ladder')
    await vi.waitFor(() => expect(went).toHaveLength(3))
    expect(went[2]!.box, 'still his answer to the open question').toBeUndefined()
  })
  it('a reload in the middle keeps what it was begun for', async () => {
    const messages = MESSAGES.map((m) => ({ ...m, via: 'chat' })) as never
    await draw(row({ state: 'working', messages }))
    await type('And the ladd')
    // Its composer keeps the words beside it (utils/drafts.ts), as the real one does.
    writeDraft(cardDraftKey(threadNow()), 'And the ladd')
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    await draw(row({ ...ASKS, messages }))
    await say('And the ladder')
    expect(went[0]!.box?.re).toBeTruthy()
  })
})

// 2026-12-26: his sentence was found again by its words in five places, and the same words sent twice were one send to some of them.
describe.each(CARDS)('the same words, or none, sent twice are two sends, on %s', (card) => {
  beforeEach(() => { which = card })
  const rep = (id: string, re: string, text: string, min: number, more: object = {}) => ({ id, at: iso(min), text, via: 'follow-up', re, sameAs: re, req: re === PRUNED ? 3 : 4, round: 'A', readsNothing: true, ...more })
  const said = (text: string, min: number) => ({ answer: { text, at: iso(min) }, replies: [{ id: `rp-0c000000${1000 + min * 10}`, name: 'A1', at: iso(min), filedAt: iso(min), kind: 'answer', text, from: 'answer' }] })
  const pictures = () => [...host.querySelectorAll('.chat-image-preview img')].map((x) => x.getAttribute('src')!.slice(-4))
  const never = () => { answer = () => new Promise(() => {}) }
  const OTHER = { data: 'BBBB', mediaType: 'image/png', name: 'net.png' }
  it('in two Requests: each answer comes in the Request he asked it in', async () => {
    await draw(READ)
    await (await replyIn(1))('Do it')
    const a = rep('tm-0c0000000031', PRUNED, 'Do it', 0)
    await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, a] }))
    await (await replyIn(2))('Do it')
    const b = rep('tm-0c0000000032', WATERED, 'Do it', 1, said('The second is done.', 2))
    await draw(row({ state: 'answered', updatedAt: iso(2), messages: [...MESSAGES, a, b] }))
    expect([1, 2].map((n) => [times('Do it', request(n)), times('The second is done.', request(n))])).toEqual([[1, 0], [1, 1]])
  })
  it('two pictures alone from the foot: each once, in order, the first filed while the second is on its way', async () => {
    await draw(READ)
    never()
    await say('', [PICTURE])
    await say('', [OTHER])
    expect(pictures()).toEqual(['AAAA', 'BBBB'])
    await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, rep('tm-0c0000000031', WATERED, '', 0, { images: ['/tmp/images/a.png'] })] }))
    expect(pictures()).toEqual(['AAAA', 'BBBB'])
  })
  it('the same word twice from the foot, the first filed while the second is on its way: both stand', async () => {
    await draw(READ)
    never()
    await say('Hurry')
    await say('Hurry')
    expect(times('Hurry', request(2))).toBe(2)
    await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, rep('tm-0c0000000031', WATERED, 'Hurry', 0)] }))
    expect([times('Hurry', request(2)), times('Hurry')]).toEqual([2, 2])
  })
})

describe.each(CARDS)('after a sentence from the foot of %s', (card) => {
  beforeEach(() => { which = card })
  const field = () => tall.get(card === CARDS[1] ? 'org-thread-popped-input' : 'org-thread-follow-input')
  const mine = (text: string, more: object = {}) => ({ id: 'tm-0c0000000041', at: iso(0), text, via: 'follow-up', re: WATERED, sameAs: WATERED, req: 3, round: 'A', readsNothing: true, ...more })
  const line = (el: Element = host) => el.querySelector('[data-testid="org-thread-sending"]')?.textContent ?? null
  it('the card on the page twice: the one he typed in says it once, and nothing of the other is read', async () => {
    await draw(READ)
    const two = document.createElement('div'), other = createRoot(two)
    document.body.appendChild(two)
    await act(async () => { const { owner, ...own } = { ...READ, id: threadNow() } as Thread; other.render(h(List, { t: (card === CARDS[1] ? { ...own, owner } : own) as Thread })) })
    const typed = foot()
    await act(async () => { typed.typed('Take the ladder'); void typed.send('Take the ladder').catch(() => {}); typed.typed(''); await new Promise((done) => { setTimeout(done, 60) }) })
    expect([times('Take the ladder', two), line(two)]).toEqual([1, null])
    await act(async () => { other.unmount() })
  })
  it('its Request is his to fold once he is done with it', async () => {
    const ack = (m: { replies?: object[] }) => ({ ...m, ackedAt: iso(3), readAt: iso(3), replies: m.replies?.map((r) => ({ ...r, acted: { how: 'ack', at: iso(3) } })) })
    const read = MESSAGES.map((m) => ack(m as never))
    await draw(row({ state: 'answered', messages: read as never }))
    // One message, one id: what the server answers his send with is what the thread holds. With two, both copies stand, and the one with no reply keeps its Request open.
    answer = async (w) => ({ thread: READ, message: mine(w.text, { id: 'tm-0c00000000a1' }) })
    await say('One more')
    const more = ack(mine('One more', { id: 'tm-0c00000000a1', answer: { text: 'One more done.', at: iso(1) }, replies: [{ id: 'rp-0c0000000041', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'One more done.', from: 'answer' }] }) as never)
    await draw(row({ state: 'answered', updatedAt: iso(4), messages: [...read, more] as never }))
    expect(request(2).hasAttribute('data-folded'), 'open for his sentence').toBe(false)
    await click(request(2).querySelector('[data-testid="org-thread-box-less"]')!)
    expect(request(2).hasAttribute('data-folded')).toBe(true)
  })
  it('the field lets its height go once the send is taken with nothing holding the card, and at once when it did not go', async () => {
    await draw(READ)
    let take = () => {}
    const was = answer
    answer = (w) => new Promise((r) => { take = () => r(was(w)) })
    await say('Ten lines of it')
    expect(field(), 'on its way').toBe(true)
    await act(async () => { take() })
    await act(async () => {})
    expect(field(), 'taken').toBe(false)
    answer = async () => { throw new Error('Not sent') }
    await say('Ten lines more').catch(() => {})
    expect(field(), 'not sent').toBe(false)
  })
  describe('its Request out of his sight, so the line under the field says it', () => {
    let was: typeof globalThis.getComputedStyle
    beforeEach(() => {
      was = globalThis.getComputedStyle
      for (const [k, v] of [['scrollHeight', 900], ['clientHeight', 300]] as const) Object.defineProperty(host, k, { value: v, configurable: true })
      ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = (el: Element) => (el === host ? { overflowY: 'auto', scrollPaddingTop: '0px' } : {})
    })
    afterEach(() => { (globalThis as unknown as Record<string, unknown>).getComputedStyle = was })
    it('over once it is answered', async () => {
      await draw(READ)
      await say('Take the ladder')
      expect(line()).toContain('Take the ladder')
      await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, mine('Take the ladder')] as never }))
      expect(line(), 'filed: still out of his sight').toContain('Sent')
      await draw(row({ state: 'answered', updatedAt: iso(1), messages: [...MESSAGES, mine('Take the ladder', { answer: { text: 'Taken.', at: iso(1) }, replies: [{ id: 'rp-0c0000000041', name: 'A1', at: iso(1), filedAt: iso(1), kind: 'answer', text: 'Taken.', from: 'answer' }] })] as never }))
      expect(line()).toBeNull()
    })
    it('over once the card has it no more: moved to another one', async () => {
      await draw(READ)
      await say('Take the ladder')
      await draw(row({ state: 'working', updatedAt: iso(0), messages: [...MESSAGES, mine('Take the ladder')] as never }))
      await draw(row({ state: 'working', updatedAt: iso(1) }))
      expect(line()).toBeNull()
    })
    it('the question he types an answer to is gone: that is said, not what he sent before', async () => {
      const chat = MESSAGES.map((m) => ({ ...m, via: 'chat' }))
      const asks = (more: object) => row({ ...ASKS, messages: [...chat, mine('Take the ladder')] as never, ...more })
      await draw(row({ state: 'answered', messages: chat as never }))
      await say('Take the ladder')
      writeDraft(cardDraftKey(threadNow()), '')
      await draw(asks({}))
      await act(async () => { fields.get(ownAnswer())!.typed('Net it, but') })
      writeDraft(ownAnswer(), 'Net it, but')
      await draw(asks({ updatedAt: iso(2), needsAt: iso(2), askId: 'ask-0c2', ask: 'Sell the pears at the gate?', options: [{ id: 'o-3', label: 'Sell them' }], reply: 'The crates are full.', replyAt: iso(2) }))
      expect([times(GONE_LINE), line()]).toEqual([1, null])
    })
  })
})
describe('a sentence from the foot of a card of a task below that never reached it', () => {
  it('the card says so, his words once, as he looks and after a reload', async () => {
    which = CARDS[1]
    const lost = () => row({ state: 'working', updatedAt: iso(1), messages: [...MESSAGES, { id: 'tm-0c0000000051', at: iso(0), text: 'Take the ladder', via: 'follow-up', re: WATERED, sameAs: WATERED, req: 3, round: 'A', readsNothing: true, delivery: { state: 'dropped', at: iso(1), by: 'human' } }] as never })
    const says = () => [times('Take the ladder'), times('Not delivered')]
    await draw(READ)
    await say('Take the ladder')
    await draw(lost())
    expect(says()).toEqual([1, 1])
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    await draw(lost())
    expect(says(), 'after a reload').toEqual([1, 1])
  })
})

// A message about something else puts the agent back to work while a question still waits: the question must keep its options
// to pick from, not a Reply alone, since it still needs an answer.
describe.each([['List', false], ['Time', true]] as const)('a question kept open while the agent is at work again, in %s', (_view, time) => {
  beforeEach(() => { inTime = time; words.clear() })
  const ASK = 'Which net goes up?', WHY = 'Both are in the shed.'
  const question = { id: 'rp-0c00000000c1', name: 'A2', at: iso(-25), filedAt: iso(-25), kind: 'ask', text: WHY, from: 'ask', ask: ASK, askId: 'ask-0c1', options: ['The new one', 'The old one'], placed: true, keptOpen: iso(-20) }
  const kept = () => { const t = row({ state: 'working', updatedAt: iso(-15), askId: 'ask-0c1', latest: 'The far row is half netted.', latest_at: iso(-15), messages: [{ ...MESSAGES[0]!, replies: [...MESSAGES[0]!.replies, question] }, MESSAGES[1]] }); return { ...t, status5: status5Of(t as never, now) } as Thread }
  const decision = () => host.querySelector('[data-decision-box]')!
  // Once the card has painted (useLeaveCard.ts).
  const onItsWay = async () => { for (let i = 0; i < 100 && !went.length; i++) await act(async () => { await new Promise((done) => { setTimeout(done, 1) }) }) }

  it('is drawn as any decision that waits: its words once, its choices, and his own answer the last of them', async () => {
    await draw(kept())
    expect([times(ASK), times(WHY)]).toEqual([1, 1])
    expect([...decision().querySelectorAll('[data-testid="org-answer-option"]')].map((x) => x.textContent)).toEqual([expect.stringContaining('The new one'), expect.stringContaining('The old one')])
    expect(decision().querySelectorAll('[data-draft-key]').length, 'his own answer').toBe(1)
    expect(decision().querySelector('[data-testid="org-thread-box-reply"]'), 'no Reply of its own while it waits').toBeNull()
    expect(host.querySelector(`[data-draft-key="${cardDraftKey(threadNow())}"]`), 'no second field at the foot').toBeNull()
  })
  it('his pick names that question, which the server ends by it, and it stands where he answered', async () => {
    await draw(kept())
    await click(decision().querySelector('[data-testid="org-answer-option"]')!)
    await onItsWay()
    expect(went).toEqual([{ text: 'The new one', box: undefined }])
    expect(pressed).toMatchObject({ ask: 'ask-0c1', pick: 'The new one' })
    expect(times(ASK), 'the question stands').toBe(1)
  })
  it('his own words are its answer too', async () => {
    await draw(kept())
    await sayIn(ownAnswer())('Neither, buy one')
    await onItsWay()
    expect(went).toEqual([{ text: 'Neither, buy one', box: undefined }])
    expect([pressed?.ask, pressed?.pick]).toEqual(['ask-0c1', undefined])
    expect([times(ASK), times('Neither, buy one')]).toEqual([1, 1])
  })
  it('one he answered, or whose thread the agent took on without it, asks nothing', async () => {
    const t = kept(), done = (more: object) => ({ ...t, messages: [{ ...t.messages[0]!, replies: [MESSAGES[0]!.replies[0], { ...question, ...more }] }, t.messages[1]] }) as unknown as Thread
    for (const more of [{ acted: { how: 'choice', at: iso(-1), pick: { label: 'The new one' } } }, { keptOpen: undefined }]) {
      await draw(done(more))
      expect(host.querySelector('[data-decision-box] [data-draft-key]')).toBeNull()
    }
  })
})
