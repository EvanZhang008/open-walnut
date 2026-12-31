/**
 * What the user is through with is a line the moment a card opens, whatever else in its Request keeps it whole (seen 2026-12-26:
 * a grey Request was drawn whole, with handled content that should be left out): beside a decision that waits in a
 * box of its own, words that only tell how the work goes, and a first post the thread keeps no record of. The line says
 * "Acknowledged" only of what he acknowledged. In every view, and nothing he looks at folds. Made-up garden threads.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

// Where a draft is kept: there before the page's modules read it.
vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  const g = globalThis as any; Object.defineProperty(g, 'Storage', { value: S, configurable: true, writable: true }); Object.defineProperty(g, 'localStorage', { value: new S(), configurable: true, writable: true }) })
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k], experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined) }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { byConversation } = await import('../../web/src/components/org/thread-time-model')
const { drawAnew, drawsOther } = await import('../../web/src/components/org/drawn-open')
const { requestSwitches } = await import('../helpers/request-page')

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack']
const NOBODY = new Set<string>()

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
const open = () => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) }
const shut = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  // What a card was drawn as goes a tick after the last one of its thread.
  await new Promise((r) => { setTimeout(r, 0) })
  document.body.innerHTML = ''
}
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))); open() })
afterEach(async () => { await shut(); requestSwitches(false); localStorage.clear(); for (const k of Object.keys(flags)) delete flags[k] })

type Row = Record<string, unknown>
type View = 'list' | 'conversation' | 'chat'
const serve = (t: Row): Row => ({ ...t, status5: status5Of({ ...t, status5: undefined } as never, NOW) })
async function draw(t: Row, view: View = 'list'): Promise<void> {
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }
  const node = view !== 'conversation'
    ? createElement(ThreadItem, { t, all: [t], shared: NOBODY, tasks: [], state, onFollowUp: () => {}, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false, ...(view === 'list' ? { inList: true } : { compact: { onShowAll: () => {}, keysBelow: true } }) } as never)
    : createElement(ConversationList, { threads: [t], root: { current: host }, handle: null, name: 'Garden', shared: NOBODY, tasks: [], state, onFollowUp: () => {}, now: NOW, owner: undefined, toCard: () => {}, whole: () => null, onNeeds: () => {} } as never)
  await act(async () => { root!.render(createElement(MemoryRouter, null, node)) })
}
const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
/** The lines of what he is done with, by what each says first, and how many stand behind it; a decision's own line is none of them. */
const folds = () => [...host.querySelectorAll('[data-testid="org-request-fold"][class]')].filter((el) => !el.querySelector('.is-answered')).map((el) => `${text(el.querySelector('.wn-disclosure-label')!)} (${el.getAttribute('data-holds')})`)
/** The messages that stand whole, by their words. */
const whole = () => [...host.querySelectorAll('[data-testid="org-request-response"] > .org-request-words')].map(text)
const click = (el: Element) => act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })

const ACK = { how: 'ack', at: at(3) }
const reply = (n: number, minAgo: number, words: string, more: Row = {}) => ({ name: `A${n}`, id: `rp-0a1b2c3d4e${String(n).padStart(2, '0')}`, at: at(minAgo), filedAt: at(minAgo), kind: 'answer', text: words, from: 'answer', placed: true, ...more })
const told = (n: number, minAgo: number, words: string) => reply(n, minAgo, words, { kind: 'update', from: 'summary', told: true, acted: { how: 'told', at: at(minAgo) } })
const his = (n: number, minAgo: number, words: string, more: Row = {}) => ({ id: `tm-0a1b2c3d4f0${n}`, at: at(minAgo), text: words, via: 'chat', by: 'human', ownAnswer: true, req: n, round: 'A', ...more })
const thread = (n: number, messages: Row[], more: Row = {}) => serve({ id: `th-0a1b2c3d6e0${n}`, title: 'Beds', titled: true, state: 'answered', createdAt: at(500), updatedAt: at(2), messages, ...more })

const ASK = 'Which bed gets the beans?'
const decision = () => thread(1, [his(1, 90, 'Dig both beds.', { asks: 'Both beds', replies: [
  reply(1, 80, 'The first bed is dug.', { acted: ACK }), reply(2, 70, 'The second bed is dug.', { acted: ACK }),
  reply(3, 60, ASK, { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1', options: ['East', 'West'] }),
] })], { state: 'needs', ask: ASK, askId: 'ask-1', needsAt: at(60), options: [{ id: 'o1', label: 'East' }, { id: 'o2', label: 'West' }] })

/** He asked twice in one Request: an answer to read, and words that only tell beside the question nobody answered. */
const waits = (more: Row[] = [], n = 2) => thread(n, [
  his(1, 90, 'Does the bed drain?', { asks: 'Drain', replies: [reply(1, 80, 'It drains by noon.'), reply(2, 75, 'The gravel is in.', { acted: ACK })] }),
  his(2, 50, 'and how deep is it', { sameAs: 'tm-0a1b2c3d4f01', replies: [told(4, 40, 'Still at it: the tape is out.'), told(5, 30, 'One side is measured.'), ...more] }),
], { state: 'working' })

const POST = 'The beds this winter.'
/** The agent opened the thread; the record of that first post is gone from a long one (`kept`: it is there). */
const posted = (replies: Row[], n = 3, read = true) => thread(n, [], { ...(read ? { entriesRead: { opener: at(400) } } : {}), opener: { id: 'rp-0a1b2c3d4eff', from: 'node', by: 'agent', at: at(400), text: POST, req: 9, round: 'A', replies } })

it('a Request that stands whole for a decision in its own box: what he handled in it is a line', async () => {
  await draw(decision())
  // His own words stand over the decision, which is a message of the Request like any other.
  expect(folds()).toEqual(['Acknowledged (2)'])
  expect(host.querySelector('[data-request]')!.textContent).not.toContain('The first bed is dug.')
  expect(host.querySelector('.is-decision')!.textContent).toContain(ASK)
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(whole()).toEqual(expect.arrayContaining(['The first bed is dug.', 'The second bed is dug.']))
})

it.each(['list', 'conversation'] as View[])('words that only tell how the work goes, beside a question nobody answered, are a line that claims nothing: %s', async (view) => {
  await draw(waits(), view)
  expect(whole()).toEqual(['It drains by noon.'])
  // One line for all of it but his second question: nobody answered that.
  expect(folds()).toEqual(['Acknowledged (3)'])
  expect(text(host)).toContain('and how deep is it')
  await click([...host.querySelectorAll('[data-testid="org-request-read"]')].pop()!)
  expect(whole()).toEqual(expect.arrayContaining(['Still at it: the tape is out.', 'One side is measured.']))
})

it('one that only tells is in the line as it comes, and when the card is drawn anew: it asks him to read nothing', async () => {
  await draw(waits())
  const more = waits([told(6, 1, 'Both sides are measured.')])
  await draw(more)
  expect([folds(), whole()]).toEqual([['Acknowledged (4)'], ['It drains by noon.']])
  await shut(); open()
  await draw(more)
  expect([folds(), whole()]).toEqual([['Acknowledged (4)'], ['It drains by noon.']])
})

it.each(['list', 'conversation'] as View[])('a first post the thread keeps no record of is a line where something else asks him: %s', async (view) => {
  await draw(posted([told(16, 90, 'The frost came early.'), reply(18, 50, 'The first bed is dug.', { kind: 'update', from: 'summary' })], view === 'list' ? 3 : 4), view)
  expect(whole()).toEqual(['The first bed is dug.'])
  expect(folds()).toEqual(['Acknowledged (2)'])
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(whole()).toContain(POST)
})

it.each(['list', 'conversation'] as View[])('a first post with no record that he has not read stands whole beside the news under it: %s', async (view) => {
  const n = view === 'list' ? 8 : 9, news = reply(18, 50, 'The first bed is dug.', { kind: 'update', from: 'summary' })
  await draw(posted([news], n, false), view)
  expect([folds(), whole()]).toEqual([[], [POST, 'The first bed is dug.']])
})

it('the line never turns into Acknowledged by an answer that comes: he pressed nothing', async () => {
  await draw(waits([], 10))
  expect(folds()).toEqual(['Acknowledged (3)'])
  await draw(waits([reply(7, 1, 'It is two feet deep.')], 10))
  expect([folds(), whole()]).toEqual([['Acknowledged (3)'], ['It drains by noon.', 'It is two feet deep.']])
})

it('what he presses in a Request that waits on a decision stays as it is till the card is drawn anew', async () => {
  const t = (read: boolean) => { const d = decision() as { messages: Array<{ replies: Row[] }> } & Row; d.id = 'th-0a1b2c3d6e05'; const [m] = d.messages; return serve({ ...d, messages: [{ ...m, replies: m!.replies.map((r) => (r.name === 'A2' && !read ? { ...r, acted: undefined } : r)) }] }) }
  await draw(t(false))
  expect([folds(), whole()]).toEqual([['Acknowledged (1)'], ['The second bed is dug.']])
  await draw(t(true))
  expect([folds(), whole()]).toEqual([['Acknowledged (1)'], ['The second bed is dug.']])
  await shut(); open()
  await draw(t(true))
  expect([folds(), whole()]).toEqual([['Acknowledged (2)'], []])
})

it('a first post he has not read stands whole, and the server asks nothing of him for one with no record', async () => {
  await draw(posted([reply(1, 400, POST, { kind: 'update', from: 'opener' })], 6))
  expect([folds(), whole()]).toEqual([[], [POST]])
  expect((posted([], 7).status5 as { thread: string }).thread).toBe('done')
})

it('the one box of the card above a chat brings back none of what he handled', async () => {
  for (const t of [decision(), waits()]) {
    await shut(); open()
    await draw(t, 'chat')
    expect(host.textContent).not.toMatch(/bed is dug|gravel|tape is out|measured/)
  }
})

/** An answer from before replies had records stands in the `answer` of his message; he asked on in that Request, and the newer answer is to read. `mark`: what says he read the old one. */
const oldAnswer = (n: number, mark: Row, last: Row = {}) => thread(n, [
  his(1, 90, 'Does the bed drain?', { asks: 'Drain', ownAnswer: undefined, answer: { text: 'It drains by noon.', at: at(80) }, ...('readAt' in mark ? mark : {}) }),
  his(2, 50, 'and how deep is it', { sameAs: 'tm-0a1b2c3d4f01', replies: [reply(2, 40, 'Two feet deep.', last)] }),
], 'readAt' in mark ? {} : mark)

it.each((['list', 'conversation'] as View[]).flatMap((view) => ([['the mark his words under it left', { readAt: at(50) }], ['his Acknowledge of the card', { ackedAt: at(60) }]] as Array<[string, Row]>).map(([by, mark]) => [view, by, mark] as const)))('an old answer no reply records is in the line, as an update, once the thread says he read it: %s, by %s', async (view, _by, mark) => {
  const t = oldAnswer(view === 'list' ? 11 : 12, mark)
  expect((t.status5 as { boxes: Row }).boxes['tm-0a1b2c3d4f01'], 'the server says that message is over').toBe('acknowledged')
  await draw(t, view)
  expect([folds(), whole()]).toEqual([['Acknowledged (2)'], ['Two feet deep.']])
  await click(host.querySelector('[data-testid="org-request-read"]')!)
  expect(whole()).toContain('It drains by noon.')
})

it.each(['list', 'conversation'] as View[])('an old answer the thread does not say he read stands whole: %s', async (view) => {
  // What he writes in one place reads nothing in another: his next question is no word that he read this answer.
  const t = oldAnswer(view === 'list' ? 13 : 14, {}) as { messages: Row[] } & Row
  await draw(serve({ ...t, messages: t.messages.map((m, i) => (i ? { ...m, readsNothing: true } : m)) }), view)
  expect([folds(), whole()]).toEqual([[], ['It drains by noon.', 'Two feet deep.']])
})

/** Requests he is through with; in the second he asked on twice, and only the later one was answered: nobody answered `and how deep is it`. */
const passedOver = (n: number, more: Row = {}, middle: Row = {}) => thread(n, [
  his(1, 200, 'Dig bed one.', { asks: 'Bed one', replies: [reply(1, 195, 'Bed one is dug.', { acted: ACK })] }),
  his(2, 190, 'Does bed two drain?', { asks: 'Drain', replies: [reply(2, 185, 'It drains by noon.', { acted: ACK })] }),
  his(3, 180, 'and how deep is it', { sameAs: 'tm-0a1b2c3d4f02', ownAnswer: undefined, ...middle }),
  his(4, 170, 'and who dug it', { sameAs: 'tm-0a1b2c3d4f02', replies: [reply(4, 165, 'The neighbour did.', { acted: ACK })] }),
  his(5, 160, 'Order the beans.', { asks: 'Beans', replies: [reply(5, 155, 'They are ordered.', { acted: ACK })] }),
  his(6, 150, 'Order the peas.', { asks: 'Peas', replies: [reply(6, 145, 'Those too.', { acted: ACK })] }),
], { state: 'working', ...more })
const requestRow = (id: string) => host.querySelector(`[data-testid="org-thread-entry"][data-request="${id}"]`)

it.each([['nothing said to it', {}], ['words that only tell', { replies: [told(3, 175, 'The tape is out.')] }]] as Array<[string, Row]>)('a Request with a question nobody answered, one he asked on after, stands with that question in the open and says WIP: %s', async (_how, middle) => {
  const t = passedOver('replies' in middle ? 15 : 16, {}, middle)
  expect((t.status5 as { unanswered?: string[] }).unanswered).toEqual(['tm-0a1b2c3d4f03'])
  await draw(t)
  // The rest of that Request is its own line, and the two after it are one.
  expect(folds()).toEqual([`Acknowledged (${'replies' in middle ? 5 : 4})`, 'Acknowledged (2)'])
  const said = () => text(requestRow('tm-0a1b2c3d4f02')!.querySelector('.org-request-title')!)
  expect(said()).toMatch(/^Request 2 Drain\s*WIP$/)
  expect(text(requestRow('tm-0a1b2c3d4f01')!)).toMatch(/Acknowledged$/)
  // With no press he reads the question nobody answered, none of what is handled around it, and no word on the sentence itself.
  const row = requestRow('tm-0a1b2c3d4f02')!
  expect(text(row)).toContain('and how deep is it')
  for (const words of ['It drains by noon.', 'and who dug it', 'The neighbour did.', 'The tape is out.']) expect(text(row)).not.toContain(words)
  expect(text(row)).not.toMatch(/no reply/i)
  expect(text(row).match(/WIP/g)).toHaveLength(1)
})

it.each((['list', 'conversation'] as View[]).flatMap((view) => [1, 2, 3].map((n) => [view, n] as const)))('no sentence says whether it is answered; those nobody answered stand in the open, whatever was said after them: %s, %i of them', async (view, n) => {
  const later = [his(3, 70, 'and how deep is it', { sameAs: 'tm-0a1b2c3d4f01' }), his(4, 60, 'and how wide', { sameAs: 'tm-0a1b2c3d4f01', replies: [told(6, 55, 'The tape is out.')] }), his(5, 50, 'and who dug it', { sameAs: 'tm-0a1b2c3d4f01', replies: [reply(7, 45, 'Both beds were measured.', { noAnswer: true })] })].slice(0, n)
  await draw(thread((view === 'list' ? 20 : 30) + n, [his(1, 90, 'Does the bed drain?', { asks: 'Drain', replies: [reply(1, 80, 'It drains by noon.')] }), ...later], { state: 'working' }), view)
  const box = requestRow('tm-0a1b2c3d4f01')!, stands = () => [...box.querySelectorAll('[data-message]')].map((el) => el.getAttribute('data-message'))
  // The tape only tells how it goes, and the measuring answers none of his.
  expect(stands()).toEqual(['tm-0a1b2c3d4f01', ...later.map((m) => m.id)])
  if (n > 1) await click(box.querySelector('[data-testid="org-request-read"]')!)
  expect(stands()).toEqual(['tm-0a1b2c3d4f01', ...later.map((m) => m.id)])
  expect(text(box)).not.toMatch(/no reply/i)
})

it('answered by the list the server keeps, that Request is in the line of the others again', async () => {
  const t = passedOver(17, { state: 'answered' })
  expect((t.status5 as { unanswered?: string[] }).unanswered).toBeUndefined()
  await draw(t)
  expect(folds()).toEqual(['Acknowledged (4)'])
})

it('by conversation a question nobody answered is not one he is done with, and asks nothing of him', async () => {
  const items = byConversation([passedOver(18)] as never, NOBODY, NOW, { everyAck: true, once: true, status: true, decision: (x: unknown) => ({ stored: x, decides: false }) } as never)
  const its = items.filter((c) => (c.run ?? [c.b!]).some((b) => b.messages.some((m) => m.id === 'tm-0a1b2c3d4f03')))
  expect(its.map((c) => [c.read, c.his])).toEqual([[false, true]])
  expect(items.filter((c) => !c.read)).toHaveLength(1)
})

it('a question with an old answer no reply records waits for nothing', async () => {
  const t = passedOver(19, {}, { readAt: at(170), answer: { text: 'Two feet deep.', at: at(175) } })
  expect((t.status5 as { unanswered?: string[] }).unanswered, 'the list reads replies alone').toEqual(['tm-0a1b2c3d4f03'])
  await draw(t)
  expect(text(requestRow('tm-0a1b2c3d4f02') ?? host.querySelector('[data-testid="org-request-fold"]')!)).not.toContain('WIP')
})

// An answer stored under his first message, said after his second one: the page asks the server's one list, never the place of the words.
it.each([
  ['stored before a reply had a place: it is for every message of its number', { placed: undefined }, []],
  ['written to his first message alone: his second one still waits', {}, ['tm-0a1b2c3d4f02']],
] as Array<[string, Row, string[]]>)('an answer under an earlier message of the Request, %s', async (_how, how, waiting) => {
  const t = thread(20, [
    his(1, 90, 'Does the bed drain?', { asks: 'Drain', replies: [reply(1, 40, 'It drains by noon, and it is a foot deep.', how)] }),
    his(2, 50, 'and how deep is it', { req: 1 }),
  ])
  expect((t.status5 as { unanswered?: string[] }).unanswered ?? []).toEqual(waiting)
  await draw(t)
  expect(whole()).toEqual(['It drains by noon, and it is a foot deep.'])
  expect(text(host)).not.toMatch(/no reply yet/i)
})

it.each(['list', 'conversation'] as View[])('a decision he answered is in the one line of what he handled beside it, what he chose said at its end, not what he wrote with it, and his sentence stands over the reply he has not read: %s', async (view) => {
  await draw(thread(view === 'list' ? 21 : 22, [
    his(1, 90, 'Dig both beds.', { asks: 'Both beds', replies: [
      reply(1, 80, 'The first bed is dug.', { acted: ACK }), reply(2, 70, 'The second bed is dug.', { acted: ACK }),
      reply(3, 60, 'Both beds are ready.', { kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1', options: ['East', 'West'], acted: { how: 'choice', at: at(50), pick: { label: 'East' } } }),
      reply(4, 40, 'They are sown.'),
    ] }),
    his(2, 50, 'East\n\nand a net over them', { req: undefined, answers: { ask_id: 'ask-1' }, onQuestion: { askId: 'ask-1' }, reactsTo: { req: 1 } }),
  ]), view)
  const line = host.querySelector('[data-testid="org-request-read"]')!
  // The line leaves out the text of his replies: on 2026-12-28 such a line ended in eight lines of them, far too long for a summary.
  expect([text(line).includes('a net over them'), folds(), whole()], text(host)).toEqual([false, ['Acknowledged (3)'], ['They are sown.']])
  await click(line)
  expect(whole()).toContain('They are sown.')
  expect(text(host)).toContain('Both beds are ready.')
  expect(host.querySelectorAll('[data-testid="org-thread-decided-options"]')).toHaveLength(1)
})

it('by conversation the line of a handled Request says its title, his words only where it has none, and nothing the thread is called already', async () => {
  const card = 'The rain barrel', SAID = 'uh so um that barrel thing can you like do it'
  const asked = (n: number, asks?: string): Row => ({ id: `tm-0a1b2c3d4e0${n}`, at: at(90 - n), text: `${SAID} ${n}`, via: 'chat', req: n, round: 'A', readsNothing: true, readAt: at(3), ...(asks ? { asks } : {}), replies: [reply(n, 60 - n, `Barrel ${n} stands.`, { acted: ACK })] })
  const lines = async (...messages: Row[]) => {
    await draw(serve({ id: `th-0a1b2c3d4e5${messages.length}`, title: card, titled: true, state: 'answered', createdAt: at(99), updatedAt: at(3), messages }), 'conversation')
    if (!host.querySelector('[data-testid="thread-time-line"]')) await click(host.querySelector('[data-testid="thread-time-rest"]')!)
    return [...host.querySelectorAll('[data-testid="thread-time-line"]')].map((l) => text(l.querySelector('.thread-time-line-words') ?? document.createElement('p'))).sort()
  }
  // The second has no title: it is in the Request before it, whose line stands for both.
  expect(await lines(asked(1, 'Set the barrel on bricks'), asked(2), asked(3, card))).toEqual(['', 'Set the barrel on bricks'])
  expect(await lines(asked(2))).toEqual([`${SAID} 2`])
})

// On 2026-12-28 "Acknowledged \u00b7 1", "\u00b7 3", "\u00b7 1" stood in a row with his own messages over them. Such neighbours fold
// into one line, and a message of his folds with them once everything under it is acknowledged. It stays visible only while
// something directly above or below it is not acknowledged.
describe.each(['list', 'conversation'] as View[])('what he is done with side by side in one Request is one line, his own words among it too: %s', (view) => {
  const said = (n: number, min: number, replies: Row[]) => his(n, min, `Word ${n} of mine.`, { ...(n === 1 ? { asks: 'The beds' } : { sameAs: 'tm-0a1b2c3d4f01' }), replies })
  const got = (n: number, min: number, read = true) => reply(n, min, `Said ${n}.`, read ? { acted: ACK } : {})
  const key = () => host.querySelectorAll('[data-testid="org-request-read"]')
  const stands = () => [...text(host).matchAll(/Word \d|Said \d/g)].map(([w]) => w)

  it('three boxes in a row, then what he has not read: one line, and the words of his over that', async () => {
    await draw(thread(view === 'list' ? 31 : 41, [said(1, 90, [got(1, 80)]), said(2, 79, [got(2, 78), got(3, 77), got(4, 76)]), said(3, 75, [got(5, 70)]), said(4, 60, [got(6, 50, false)])]), view)
    expect([key().length, folds(), stands()], text(host)).toEqual([1, ['Acknowledged (8)'], ['Word 4', 'Said 6']])
    await click(key()[0]!)
    expect(stands()).toEqual(['Word 1', 'Said 1', 'Word 2', 'Said 2', 'Said 3', 'Said 4', 'Word 3', 'Said 5', 'Word 4', 'Said 6'])
  })
  // 2026-12-29: in a Request with no title his first sentence stood between two such lines.
  it('his first words stand over the one he has not read under them, in a Request with no title too', async () => {
    const first = his(1, 90, 'Word 1 of mine.', { replies: [got(1, 80), got(2, 78), got(3, 50, false)] })
    await draw(thread(view === 'list' ? 36 : 46, [first]), view)
    expect([folds(), stands()], text(host)).toEqual([['Acknowledged (2)'], ['Word 1', 'Said 3']])
  })
  it('his words after what he has not read are in the line once the agent said anything after them', async () => {
    await draw(thread(view === 'list' ? 32 : 42, [said(1, 90, [got(1, 80, false)]), said(2, 70, [got(2, 60)])]), view)
    expect([folds(), stands()], text(host)).toEqual([['Acknowledged (2)'], ['Word 1', 'Said 1']])
  })
  it('what he says elsewhere while he looks, and asks nothing with, is in the line as it comes; what he asks stands', async () => {
    const n = view === 'list' ? 34 : 44, first = said(1, 90, [got(1, 80, false)]), more = said(2, 70, [got(2, 60)]), last = said(3, 1, [])
    const after = (min: number) => ({ ...last, at: at(min), reactsTo: { req: 1 } })
    await draw(thread(n, [first, more]), view)
    await draw(thread(n, [first, more, after(1)]), view)
    expect(stands(), text(host)).toEqual(['Word 1', 'Said 1'])
    await draw(thread(n, [first, more, { ...last, at: at(1) }]), view)
    expect(stands(), text(host)).toEqual(['Word 1', 'Said 1', 'Word 3'])
  })
  it('what comes unread right after his words in a line brings them back with it, as on a page just loaded', async () => {
    const n = view === 'list' ? 35 : 45, all = (read: boolean) => [said(1, 90, [got(1, 80)]), said(2, 70, [got(3, 60, read), got(4, 50)]), said(3, 40, [got(5, 30, false)])]
    await draw(thread(n, all(true)), view)
    expect(stands(), text(host)).toEqual(['Word 3', 'Said 5'])
    await draw(thread(n, all(false)), view)
    expect(stands(), text(host)).toEqual(['Word 2', 'Said 3', 'Word 3', 'Said 5'])
  })
  it('of his words in a row the one right before what he has not read stands, the others are in the line', async () => {
    await draw(thread(view === 'list' ? 33 : 43, [said(1, 90, []), said(2, 80, []), said(3, 70, [got(1, 60, false)])]), view)
    expect([folds(), stands()], text(host)).toEqual([['Acknowledged (2)'], ['Word 3', 'Said 1']])
  })
})
