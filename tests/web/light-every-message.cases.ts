/**
 * The lighter card loses nothing the record holds (threads_light_card; web/src/components/org/light-card.ts), in every view that
 * draws one: the List, By thread, a card popped out, By conversation and the card in the chat. For many shapes of a thread:
 *
 *  1. What he has not read, and what he is asked, is drawn, with nothing opened by him.
 *  2. Every message of the record is drawn, or counted in a line he can open that draws it.
 *  3. The one line of a Request ("Acknowledged") opens as many as it holds.
 *  4. The foot's number, the answers drawn as his to read and the record's own statuses are one.
 *  5. Enter of the bar's walk, on a card with something to read, presses a key that reads all of it.
 *  6. No message of his has a word on whether it was answered, on this card and on today's: what is still to come, its Request says.
 *  7. After his Clear all nothing he is done with stands open, however it came to: the card is as a page just opened draws it.
 *  8. One message is drawn once and counted once, by its name, on both looks: the card's own last word is the answer it says.
 *
 *  9. What he has not read is grey nowhere and has a key wherever it is drawn, before he picks and after: never neither.
 *
 * Real React on a DOM, no store: the thread as stored and as served. Invented garden data. A new shape goes into SHAPES.
 */
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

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
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
/** The letter a card holds, still waiting in the inbox. */
const inbox = vi.hoisted(() => ({ snap: { letters: [] as object[] } }))
vi.mock('../../web/src/components/inbox/letter-store', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getLetterSnapshot: () => inbox.snap, subscribeLetters: () => () => {} }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
/** What the card in the chat reads: the list's own state. */
const chat: { state: unknown } = { state: null }
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useOrgThreads: () => chat.state }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.CSS = { escape: (x: string) => x.replace(/[^\w-]/g, '\\$&') }
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { ByTimeContext, InTimeContext, newVisit } = await import('../../web/src/components/org/thread-by-time')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { LIGHT_HERE, keysAt, sweepAckOf } = await import('../../web/src/components/org/thread-sweep-frame')
const { RouteShownSignalContext } = await import('../../web/src/contexts/RouteShownContext')
const { KEPT_ATTACHMENTS_PREFIX } = await import('../../web/src/utils/kept-attachments-key')
const { foldAll } = await import('../../web/src/components/org/ack-stay-release')
const { answerDraftKey, cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { stopsOf } = await import('../../web/src/components/org/light-bar-land')
const { asksOn } = await import('../../web/src/components/org/thread-light-count')
const { heardOn } = await import('../../web/src/components/org/thread-drawn-now')
const { status5Of, statusItemsOf, messageStatus } = await import('../../src/core/org/thread-status5')
const { clipTo } = await import('../../src/core/org/thread-answer-max')
const { named } = await import('../../src/core/org/which-message-name')
const { requestSwitches } = await import('../helpers/request-page')
type Raw = Record<string, any>

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
let serial = 0, NODE = '', ID = '', BY = ''
const LEAD = { get id() { return NODE }, title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const VIEWS = ['the List', 'By thread', 'popped out', 'By conversation', 'in the chat'] as const
type View = (typeof VIEWS)[number]

// ── The shapes of a thread ──
const READ = { acted: { how: 'ack', at: at(3) } }
/** One of the agent's. `text`: words found nowhere else, by which the page is searched. */
const reply = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ id: `rp-00000000000${n}`, name: `A${n}`, kind: 'answer', from: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
const his = (n: number, min: number, text: string, replies: Raw[], more: Raw = {}): Raw => {
  const last = replies.filter((r) => r.kind !== 'told').at(-1)
  return { id: `tm-00000000000${n}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks: `Title ${n}`, replies, ...(last ? { answer: { text: last.text, at: last.at, part: true } } : {}), ...more }
}
const again = (n: number, req: number, min: number, text: string, replies: Raw[], more: Raw = {}): Raw => his(n, min, text, replies, { req, asks: `Title ${req}`, ...more })
const card = (over: Raw): Raw => ({ id: ID, title: 'Raised bed', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(300), updatedAt: at(5), messages: [], watched: { by: 'human', at: at(290) }, ...over })
const OPTS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], ASK = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper; oak lasts longer.'
const asks = (n: number, min: number, more: Raw = {}) => reply(n, min, WHY, { kind: 'ask', from: 'ask', ask: ASK, askId: 'wood', options: OPTS.map((o) => o.label), choices: OPTS, ...more })
const DECIDES = { state: 'needs', ask: ASK, askId: 'wood', needsAt: at(20), options: OPTS, reply: WHY, replyAt: at(20) }
const post = (more: Raw = {}): Raw => ({ id: 'rp-0000000000f1', text: 'The beds are dug.', at: at(300), from: 'node', by: BY, req: 9, round: 'A', replies: [{ name: 'A1', at: at(300), filedAt: at(300), kind: 'update', text: 'The beds are dug.', from: 'opener' }], ...more })
/** The decision is its task's own, shown here: no message of the thread keeps it. */
const TASK_ASKS = { heldAsk: { id: 'wood', ask: ASK, more: WHY, was: 'working', at: at(20) } }
/** The agent's first words, and the decision it raised under them. */
const raised = (copy: Raw = {}): Raw => { const own = post(); return { ...own, replies: [{ ...own.replies[0], ...copy }, asks(2, 20)] } }
/** Other messages of the agent under its first post, no word of his on the card: one he read, one he did not. */
const CAME = (n: number, min: number) => reply(n, min, 'The boards came early.', { kind: 'update', from: 'summary', ...READ }), SHUT = (n: number, min: number) => reply(n, min, 'The gate is shut at night.', { kind: 'update', from: 'summary' })
const raisedWith = (...more: Raw[]): Raw => { const own = post(); return { ...own, replies: [{ ...own.replies[0], ...READ }, ...more] } }
/** The first post is the decision itself, or a question that is over: it has no box of its own, so what stands under it had only the decision's. */
const isAsk = (...more: Raw[]): Raw => post({ text: WHY, at: at(20), replies: [asks(1, 20), ...more] })
const wasOver = (...more: Raw[]): Raw => post({ text: 'Paint the fence first?', replies: [reply(1, 300, 'Paint the fence first?', { kind: 'ask', from: 'ask', ask: 'Paint the fence first?', askId: 'fence', options: ['Yes', 'No'], choices: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }], acted: { how: 'done', at: at(200) } }), ...more] })

const EARLIER = '**Earlier on this card:**' // as the store writes it (core/org/thread-reply-view.ts EARLIER_LABEL)
/** `n` paragraphs of about a hundred characters, found by `name`. */
const PARA = (name: string, n: number) => Array.from({ length: n }, (_, i) => `The ${name} part, ${i + 1}: the boards were sawn and stacked under the roof so that the rain of the week did not reach them.`).join('\n\n')
/** A first post he read, and an answer with older words at its end. */
const OLDER_AT_END = `${PARA('newest', 4)}\n\n${EARLIER} ${PARA('older', 2)}`
const lastWord = (): Raw => { const own = post(); return { ...own, replies: [{ ...own.replies[0], acted: { how: 'done', at: at(200) } }, reply(2, 60, OLDER_AT_END, { from: 'summary' })] } }

const LETTER = 'lt-00000000-0000-4000-8000-000000000001'
/** A thread as stored; `old`: served by a server of before the statuses. */
const SHAPES: Record<string, { t: () => Raw; old?: true }> = {
  'no answer yet': { t: () => card({ state: 'working', messages: [his(1, 100, 'Which day do the boards come?', [])] }) },
  'an answer he read, one he did not': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.', READ), reply(2, 60, 'The boards came early.')])] }) },
  'a question, its answer, and a decision in its own Request': { t: () => card({ ...DECIDES, messages: [his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.', READ), asks(2, 20)])] }) },
  'a decision under his first words, his follow-up answered and not read': { t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.', READ), asks(2, 20)]), again(2, 1, 80, 'And how thick?', [reply(3, 70, 'Four centimetres.')])] }) },
  'a decision under his follow-up, that has an answer he did not read': { t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.', READ)]), again(2, 1, 80, 'And how thick?', [reply(3, 70, 'Four centimetres.'), asks(4, 20)])] }) },
  'a decision between two of his follow-ups': { t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.')]), again(2, 1, 80, 'And how thick?', [reply(3, 70, 'Four centimetres.'), asks(4, 40)]), again(3, 1, 30, 'With a lid?', [reply(5, 25, 'A lid fits on both.')])] }) },
  'a decision and nothing else': { t: () => card({ ...DECIDES, messages: [his(1, 100, 'Which wood?', [asks(1, 20)])] }) },
  'two decisions': { t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'How wide is it?', [reply(1, 90, 'One of two widths fits.'), reply(2, 85, 'Narrow leaves a path.', { kind: 'ask', from: 'ask', ask: 'Narrow or wide?', askId: 'width', options: ['Narrow', 'Wide'], undecided: true, keptOpen: at(30) })]),
    his(2, 80, 'Which wood?', [reply(3, 70, 'Two kinds would do.'), asks(4, 20)])] }) },
  'two decisions in one Request': { t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'How wide is it?', [reply(1, 90, 'One of two widths fits.'), reply(2, 85, 'Narrow leaves a path.', { kind: 'ask', from: 'ask', ask: 'Narrow or wide?', askId: 'width', options: ['Narrow', 'Wide'], undecided: true, keptOpen: at(30) })]),
    again(2, 1, 80, 'And which wood?', [reply(3, 70, 'Two kinds would do.'), asks(4, 20)])] }) },
  'a question kept open while it works': { t: () => card({ state: 'working', messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.'), asks(2, 60, { keptOpen: at(50), undecided: true })]), again(2, 1, 50, 'And how thick?', [reply(3, 40, 'Four centimetres.')])] }) },
  'a decision he made, news after it': { t: () => card({ state: 'answered', messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.', READ), asks(2, 60, { acted: { how: 'choice', at: at(50), pick: { id: 'a', label: 'Larch' } } }), reply(3, 40, 'The larch is ordered.')])] }) },
  'a merged card': { t: () => card({ was: ['th-other-garden'], mergedIn: [{ id: 'th-other-garden', title: 'The other bed', at: at(55) }], messages: [
    his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')]), his(2, 80, 'Who cuts the lid?', [reply(2, 70, 'The neighbour does.')], { mergedFrom: 'th-other-garden' })] }) },
  'an answer he put aside, one he did not read': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.', { snoozed: { until: new Date(NOW + 3_600_000).toISOString(), at: at(2) } }), reply(2, 60, 'The boards came early.')])] }) },
  'an answer the agent corrected': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.'), reply(2, 60, 'No, it is Tuesday.', { corrects: true, replaces: 'A1' })])] }) },
  'an Update of the agent, no question of his': { t: () => card({ opener: post() }) },
  'an Update beside a Request': { t: () => card({ opener: post(), messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')])] }) },
  'an Update beside a Request with a decision': { t: () => card({ ...DECIDES, opener: post(), messages: [his(1, 100, 'Which wood?', [asks(1, 20)]), again(2, 1, 80, 'And how thick?', [reply(3, 70, 'Four centimetres.')])] }) },
  'a first post he read, and the last word an answer whose older words stand nowhere else': { t: () => card({ opener: lastWord(), reply: OLDER_AT_END, replyAt: at(30) }) },
  'the same, the last word kept without them': { t: () => card({ opener: lastWord(), reply: PARA('newest', 4), replyAt: at(60) }) },
  'a first post kept in fewer words, which are the last word too': { t: () => card({ opener: post({ text: 'The beds are dug.\n\nFive of them, along the wall.' }), reply: 'The beds are dug.', replyAt: at(300) }) },
  'a last word he read, of the moment of an answer he did not': { t: () => card({ known: { by: 'human', at: at(2) }, opener: lastWord(), reply: 'The boards came early.', replyAt: at(60) }) },
  'a decision that is the first post itself': { t: () => card({ ...DECIDES, opener: post({ text: WHY, at: at(20), replies: [asks(1, 20)] }) }) },
  'a decision its task asks, beside words of the agent': { t: () => card({ ...DECIDES, askId: undefined, ...TASK_ASKS, opener: post(), reply: 'The boards are sawn.', replyAt: at(60) }) },
  'a decision its task asks, on a card he opened': { t: () => card({ ...DECIDES, askId: undefined, ...TASK_ASKS, messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')])] }) },
  'the same, his words with no title': { t: () => card({ ...DECIDES, askId: undefined, ...TASK_ASKS, messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')], { asks: undefined })] }) },
  'the same, with a later Request of his': { t: () => card({ ...DECIDES, askId: undefined, ...TASK_ASKS, messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')]), his(2, 10, 'With a lid?', [reply(2, 5, 'A lid fits.')])] }) },
  'a decision the agent raised, under its first words': { t: () => card({ ...DECIDES, opener: raised() }) },
  'the same, those words read': { t: () => card({ ...DECIDES, opener: raised(READ) }) },
  'the same, beside a Request of his': { t: () => card({ ...DECIDES, opener: raised(READ), messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')])] }) },
  'a long opening of the agent, and two long answers under it': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: PARA('second', 23), replyAt: at(60) }) },
  'the same, the opening one of its replies': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [{ name: 'A1', at: at(200), filedAt: at(200), kind: 'update', from: 'opener', text: PARA('opening', 26), ...READ }, reply(2, 90, PARA('first', 8)), reply(3, 60, PARA('second', 23))] }), reply: PARA('second', 23), replyAt: at(60) }) },
  'the same, the first answer with older words at its end': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, `${PARA('first', 5)}\n\n${EARLIER} ${PARA('older', 3)}`), reply(2, 60, PARA('second', 23))] }), reply: PARA('second', 23), replyAt: at(60) }) },
  'the same, the last answer with the first at its end': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, `${PARA('second', 15)}\n\n${EARLIER} ${PARA('first', 8)}`)] }), reply: `${PARA('second', 15)}\n\n${EARLIER} ${PARA('first', 8)}`, replyAt: at(60) }) },
  'the same, the last answer with a part of the first at its end': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, `${PARA('second', 19)}\n\n${EARLIER} ${PARA('first', 3)}`)] }), reply: `${PARA('second', 19)}\n\n${EARLIER} ${PARA('first', 3)}`, replyAt: at(60) }) },
  'the same, the first answer the last words of the opening': { t: () => card({ opener: post({ text: `${PARA('opening', 18)}\n\n${PARA('first', 8)}`, at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: PARA('second', 23), replyAt: at(60) }) },
  'the same, its last word the last answer with the first at its end': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: `${PARA('second', 23)}\n\n${EARLIER} ${PARA('first', 8)}`, replyAt: at(30) }) },
  'the same, its last word the opening again': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: PARA('opening', 26), replyAt: at(30) }) },
  'the same, its last word the opening as the store cut it': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: clipTo(PARA('opening', 26), 2000), replyAt: at(200) }) },
  'the same, that cut written again later': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [reply(1, 90, PARA('first', 8)), reply(2, 60, PARA('second', 23))] }), reply: clipTo(PARA('opening', 26), 2000), replyAt: at(30) }) },
  'the same, the opening read long ago': { t: () => card({ ackedAt: at(150), opener: post({ text: PARA('opening', 26), at: at(200), replies: [] }), reply: clipTo(PARA('opening', 26), 2000), replyAt: at(200), messages: [his(1, 100, 'Which day?', [reply(1, 90, PARA('first', 8))]), his(2, 70, 'And the lid?', [reply(2, 60, PARA('second', 23))])] }) },
  'a long opening, its last word that opening cut, and two Requests': { t: () => card({ opener: post({ text: PARA('opening', 26), at: at(200), replies: [] }), reply: clipTo(PARA('opening', 26), 2000), replyAt: at(200), messages: [his(1, 100, 'Which day?', [reply(1, 90, PARA('first', 8))]), his(2, 70, 'And the lid?', [reply(2, 60, PARA('second', 23))])] }) },
  'two of his in a row, one later word for both': { t: () => card({ messages: [his(1, 100, 'Which day?', []), his(2, 95, 'And who brings them?', [reply(1, 60, 'Monday, and the neighbour does.', { kind: 'update' })])] }) },
  'two of his in one Request, one later word for both': { t: () => card({ messages: [his(1, 100, 'Which day?', []), again(2, 1, 95, 'And who brings them?', [reply(1, 60, 'Monday, and the neighbour does.', { kind: 'update' })])] }) },
  'two of his in a row, one later word for both that names none': { t: () => card({ messages: [his(1, 100, 'Which day?', []), again(2, 1, 95, 'And who brings them?', [reply(1, 60, 'Monday, and the neighbour does.', { kind: 'update', from: 'answer', noAnswer: true })])] }) },
  'an answer with no id of its own': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.', { id: undefined })])] }) },
  'words that name none of his': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.', READ), reply(2, 60, 'The shed has a new door.', { noAnswer: true })])] }) },
  'a letter': { t: () => card({ ...DECIDES, letter: { id: LETTER, task: NODE, options: OPTS }, opener: { id: 'rp-0000000000f2', from: 'letter', by: BY, at: at(20), text: WHY, req: 1, round: 'A', replies: [asks(1, 20)] } }) },
  'a letter, and a question of his': { t: () => card({ ...DECIDES, letter: { id: LETTER, task: NODE, options: OPTS }, opener: { id: 'rp-0000000000f2', from: 'letter', by: BY, at: at(120), text: WHY, req: 9, round: 'A', replies: [asks(1, 120)] },
    messages: [his(1, 100, 'Which day?', [reply(3, 90, 'On Monday, at noon.')])] }) },
  'words that name none of his, kept in the place of his answer': { t: () => { const m = his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.'), reply(2, 60, 'The shed has a new door.', { noAnswer: true })]); return card({ messages: [{ ...m, answer: { text: 'The shed has a new door.', at: at(60), part: true } }] }) } },
  'the same words twice, one of them naming none of his and read': { t: () => { const said = 'The ladder is in the shed.'; const m = his(1, 100, 'Where is the ladder?', [reply(1, 90, said), reply(2, 60, said, { noAnswer: true, ...READ })]); return card({ messages: [{ ...m, answer: { text: said, at: at(60), part: true } }] }) } },
  'the same words under two of his, one naming none': { t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')]), his(2, 80, 'And the lid?', [reply(2, 70, 'The lid is cut.'), reply(3, 60, 'On Monday, at noon.', { noAnswer: true })])] }) },
  'three answers of one moment, one the beginning of another': { t: () => card({ messages: [his(1, 100, 'What is left?', [reply(1, 90, 'The hose leaks near the tap.'), reply(2, 90, 'The hose leaks near the tap.\n\nThe ladder is in the shed.'), reply(3, 90, 'The gate sticks at the hinge.')])] }) },
  'an answer said again in a longer one': { t: () => card({ messages: [his(1, 100, 'What is left?', [reply(1, 90, 'The hose leaks near the tap.'), reply(2, 60, 'The hose leaks near the tap.\n\nThe ladder is in the shed.')])] }) },
  'four answers, two of them corrected': { t: () => card({ messages: [his(1, 100, 'What is left?', [reply(1, 90, 'The hose leaks near the tap.', READ), reply(2, 80, 'The hose is mended.', { corrects: true, replaces: 'A1' })]), again(2, 1, 70, 'And the gate?', [reply(3, 60, 'The gate sticks.'), reply(4, 50, 'The gate swings free now.', { corrects: true, replaces: 'A3' })])] }) },
  'a last word the store has under none of his': { t: () => card({ reply: 'The compost is turned.', replyAt: at(30), messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')])] }) },
  'as an older server serves it: an answer': { old: true, t: () => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.')])] }) },
  'as an older server serves it: a follow-up beside a decision': { old: true, t: () => card({ ...DECIDES, messages: [
    his(1, 100, 'Which wood?', [reply(1, 90, 'Two kinds would do.', READ), asks(2, 20)]), again(2, 1, 80, 'And how thick?', [reply(3, 70, 'Four centimetres.')])] }) },
  'as an older store kept it: no numbers': { t: () => card({ ...DECIDES, messages: [
    { id: 'tm-000000000001', at: at(100), text: 'Which wood?', via: 'chat', answer: { text: 'Two kinds would do.', at: at(90) } }, { id: 'tm-000000000002', at: at(80), text: 'And how thick?', via: 'chat', answer: { text: 'Four centimetres.', at: at(70) } }] }) },
  // No word of his on the card, so nothing but the first post holds them (2026-12-29: they were drawn nowhere, one of them not read).
  'a decision the agent raised, an update he read and one he did not under its first words': { t: () => card({ ...DECIDES, opener: raisedWith(CAME(3, 60), SHUT(4, 40), asks(5, 20)) }) },
  'a decision the agent raised as its first post, an update he read and one he did not after it': { t: () => card({ ...DECIDES, opener: isAsk(CAME(3, 15), SHUT(4, 10)) }) },
  'a decision the agent raised as its first post, an update he read after it': { t: () => card({ ...DECIDES, opener: isAsk(CAME(3, 15)) }) },
  'a decision the agent raised after a question that is over, an update he read and one he did not between': { t: () => card({ ...DECIDES, opener: wasOver(CAME(3, 60), SHUT(4, 40), asks(5, 20)) }) },
  'a decision the agent raised after a question that is over, an update he read between': { t: () => card({ ...DECIDES, opener: wasOver(CAME(3, 60), asks(5, 20)) }) },
  'a decision the agent raised, its first words the title, an update he read and one he did not': { t: () => card({ ...DECIDES, title: 'The beds are dug.', opener: raisedWith(CAME(3, 60), SHUT(4, 40), asks(5, 20)) }) },
}

// ── The page ──
/** Whether the page he is on is this one: he goes away and comes back by `leaveAndBack`. */
const watchers = new Set<(on: boolean) => void>(), page = { watch: (cb: (on: boolean) => void) => { watchers.add(cb); return () => { watchers.delete(cb) } } }
const leaveAndBack = async () => { for (const on of [false, true]) await act(async () => { for (const cb of [...watchers]) cb(on) }); await settle() }
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement, view: View = 'the List', visit = newVisit()
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const clear = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } document.body.innerHTML = ''; await new Promise((r) => setTimeout(r, 0)); visit = newVisit() }
beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))
beforeEach(() => {
  for (const k of ['threads', 'threads_card_boxes', 'threads_box_input', 'threads_one_card', 'threads_conversation_status', 'threads_requests', 'threads_fold_by_state', 'threads_ack_stays', 'threads_ack_clear', 'threads_keys_below', 'threads_request_response', 'threads_ack_every_card', 'threads_answer_before_ask', 'letters_as_threads', 'threads_time_view', 'threads_chat_cards', 'threads_sweep', 'threads_light_card']) flags[k] = true
})
afterEach(async () => { await clear(); for (const k of Object.keys(flags)) delete flags[k] })

/** The agent's words on `t`: each with the id its status is served by. */
const repliesOf = (t: Raw): Raw[] => [...(t.opener?.replies ?? []), ...t.messages.flatMap((m: Raw) => m.replies ?? (m.answer ? [{ ...m.answer, kind: 'answer' }] : []))]
function Drawn({ t }: { t: Raw }) {
  const list = useAckStay({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, subscribeLeft: () => () => {}, failureOf: () => null } as never, NODE, { every: true, placeTillInput: true })
  const rows = list.state.threads!.map((x) => (view === 'popped out' ? { ...x, owner: { task_id: 'task-beds-1', title: 'Beds' } } as never : x))
  const common = { shared: new Set<string>(), tasks: [LEAD], state: list.state, onFollowUp: async () => true, now: NOW, owner: LEAD }
  if (view === 'in the chat') {
    chat.state = list.state
    return createElement(ReplyThreadContext.Provider, { value: { chat: NODE, showOwn: () => {}, replyField: ChatCardReplyRow } as never }, repliesOf(t).map(({ text, at: rowAt }, i) => createElement(ChatThreadCard, { key: i, piece: { kind: 'card', thread: ID, text, closed: true }, rowAt, rowId: `msg-bed-${i}`, nth: 0, rowStreaming: false, scope: `card-${i}`, streaming: false, md: {} } as never))) as never
  }
  if (view === 'By conversation') return list.provide(createElement(RouteShownSignalContext.Provider, { value: page } as never, createElement(ConversationList, { ...common, threads: rows, root: { current: host }, handle: null, name: 'garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never))) as never
  const items = createElement('ul', { className: 'org-threads is-keys-below-list' }, rows.map((x) => createElement(ThreadItem, { ...common, key: x.id, t: x, all: rows, name: 'Garden', snoozed: !!(x as Raw).snoozed, foldable: true, inList: true } as never)))
  return list.provide(createElement(RouteShownSignalContext.Provider, { value: page } as never, view === 'By thread' ? createElement(InTimeContext.Provider, { value: visit }, createElement(ByTimeContext.Provider, { value: NOW }, items)) : items)) as never
}
async function draw(t: Raw): Promise<void> {
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Drawn, { t }))) })
  await settle()
}
/** As its server sends it: its words naming the messages they are, with each status. An older one sends neither. */
const served = (t: Raw, old?: boolean): Raw => { if (old) return t; const row = named(t as never) as Raw; return { ...row, status5: status5Of(row as never, NOW) } }
// A question asked under a sentence of his that itself answered an earlier question: it is of the Request that sentence is in (light-request.ts homeOf).
const UNDER_ANSWER = 'a decision under words of his that answered another question'
const D = (d: string) => `2026-12-${d}:00.000Z`
const rp = (name: string, when: string, kind: string, text: string, more: Raw = {}): Raw => ({ name, at: D(when), filedAt: D(when), kind, from: kind === 'ask' ? 'ask' : 'answer', placed: true, id: `rp-${name}`, by: BY, text, ...more })
const ack = (when: string, how = 'ack', more: Raw = {}) => ({ acted: { at: D(when), how, ...more } })
const opts = (...l: string[]) => ({ choices: l.map((label, i) => ({ id: `o${i + 1}`, label })), options: l })
SHAPES[UNDER_ANSWER] = { t: () => ({ id: ID, title: 'Garden seeds', titled: true, by: 'agent', state: 'needs', createdAt: D('01T21:42'), updatedAt: D('28T16:33'), latest: 'Waits', ask: 'Ask D?', askId: 'ask-d', needsAt: D('28T16:33'), reply: 'Four packets are left.', replyAt: D('28T16:33'),
  options: [{ id: 'o1', label: 'Agent asks' }, { id: 'o2', label: 'Do it later' }],
  messages: [
    { id: 'tm-1', at: D('01T21:42'), text: 'please update the seed list', via: 'chat', req: 35, round: 'A', n: 1, asks: 'Update the seed list', readAt: D('01T22:35'), replies: [rp('A1', '01T21:43', 'answer', 'It is planned.', ack('01T22:35', 'legacy')), rp('A2', '24T06:13', 'answer', 'This is what is left.', ack('24T17:08', 'reply'))] },
    { id: 'tm-2', at: D('24T17:08'), text: 'and what about the old seeds', via: 'follow-up', inBox: true, notLive: true, readsNothing: true, re: 'description', replyTo: { thread: ID, id: 'rp-A2' }, req: 692, round: 'B', n: 4, asks: 'Find the seeds to be sorted', readAt: D('24T17:29'), replies: [
      rp('B1', '24T17:09', 'update', 'I am looking.', { said: true, ...ack('28T16:32', 'done') }), rp('B2', '24T17:27', 'ask', 'Some packets are old.', { ask: 'Ask B?', askId: 'ask-b', ...opts('Sort later', 'Sort all now'), ...ack('24T17:28', 'legacy') })] },
    { id: 'tm-3', at: D('24T17:28'), text: 'please add the reason for sorting later', via: 'follow-up', took: { ask: 'Ask B?', askId: 'ask-b', options: ['Sort later', 'Sort all now'] }, chose: true, notLive: true, readsNothing: true, req: 700, round: 'C', n: 7, asks: 'Say why', readAt: D('24T17:29'), replies: [
      rp('C1', '24T17:29', 'update', 'I check each.', { told: true, said: true, ...ack('24T17:29') }), rp('C2', '24T17:35', 'ask', 'One can go.', { ask: 'Ask C?', askId: 'ask-c', ...opts('All but one', 'Only one', 'All'), ...ack('24T17:37', 'choice', { pick: { id: 'o2', label: 'Only one' } }) }),
      rp('C3', '24T17:38', 'update', 'Doing it.', { told: true, said: true, ...ack('24T18:20') }), rp('C4', '24T17:41', 'ask', 'It is frozen.', { ask: 'Ask C4?', askId: 'ask-c4', ...opts('None now', 'On the 28th'), ...ack('24T17:51', 'legacy') }), rp('C5', '24T17:44', 'answer', 'It is scheduled.', { replaces: 'C3', ...ack('24T18:20') })] },
    { id: 'tm-4', at: D('24T17:37'), text: 'Only one', via: 'follow-up', took: { ask: 'Ask C?', askId: 'ask-c', options: ['All but one', 'Only one', 'All'] }, reactsTo: { req: 700 }, picked: true, chose: true, notLive: true, readsNothing: true, n: 10, readAt: D('24T17:38'), replies: [] },
    { id: 'tm-5', at: D('24T17:51'), text: 'sow the seeds once the frost is over', via: 'follow-up', took: { ask: 'Ask C4?', askId: 'ask-c4', options: ['None now', 'On the 28th'] }, chose: true, notLive: true, readsNothing: true, req: 713, round: 'D', n: 14, asks: 'After the frost', readAt: D('24T17:52'), replies: [
      rp('D1', '24T17:52', 'update', 'I read the almanac.', { told: true, said: true, ...ack('24T19:56') }), rp('D2', '24T17:54', 'update', 'The frost ends on the 27th.', { told: true, said: true, ...ack('24T19:56') }), rp('D3', '24T18:23', 'answer', 'It goes on the 28th.', ack('24T19:56')),
      rp('D4', '28T16:33', 'ask', 'Four packets are left.', { ask: 'Ask D?', askId: 'ask-d', ...opts('Agent asks', 'Do it later') })] },
  ] }) } as never

// All five must be drawn or counted, the unread one among them.
for (const beside of ['a Request of his', 'nothing']) SHAPES[`the agent raised with a question that is over, five more kept with it, beside ${beside}`] = { t: () => ({ id: ID, title: 'Garden bench', titled: true, by: 'agent', state: 'needs', createdAt: D('01T21:42'), updatedAt: D('28T16:33'), latest: 'Waits', ask: 'Which bench goes?', askId: 'ask-d', needsAt: D('28T16:33'), reply: 'It stands in the way.', replyAt: D('28T16:33'),
  options: [{ id: 'o1', label: 'Agent asks' }, { id: 'o2', label: 'Do it later' }],
  opener: { id: 'op-1', text: 'Paint the fence?', at: D('01T21:42'), from: 'node', by: BY, req: 1, round: 'A', replies: [
    rp('A1', '01T21:42', 'ask', 'Paint the fence?', { ask: 'Paint the fence?', askId: 'ask-a', ...opts('Yes', 'No'), ...ack('02T21:42', 'done') }), rp('A2', '03T10:00', 'ask', 'The hedge is high.', { ask: 'Trim the hedge?', askId: 'ask-b', ...opts('Trim', 'Leave'), ...ack('04T21:42', 'done') }),
    rp('A3', '05T10:00', 'update', 'The gate has a new lock.'), rp('A4', '06T10:00', 'update', 'On my way to the shed.', { told: true, said: true, ...ack('06T10:00', 'told') }), rp('A5', '07T10:00', 'answer', 'The well is clean.', ack('08T10:00')),
    rp('A6', '28T16:33', 'ask', 'It stands in the way.', { ask: 'Which bench goes?', askId: 'ask-d', ...opts('Agent asks', 'Do it later') })] },
  messages: beside === 'nothing' ? [] : [{ id: 'tm-9', at: D('24T17:08'), text: 'and what about the shed', via: 'follow-up', inBox: true, notLive: true, readsNothing: true, req: 692, round: 'B', n: 9, asks: 'See to the shed', readAt: D('24T17:29'), replies: [rp('B1', '24T17:09', 'answer', 'The shed is dry.', ack('24T18:00'))] }] }) } as never

/** The shape `name` in view `v`, drawn for the first time. */
async function show(v: View, name: string, over: (t: Raw) => Raw = (t) => t, /** What this browser kept of his, once the thread has its id. */ kept?: () => void): Promise<Raw> {
  await clear(); localStorage.clear(); view = v
  serial += 1; NODE = `task-garden-${serial}`; ID = `th-${String(serial).padStart(12, '0')}`; BY = `task:${NODE}`
  inbox.snap = { letters: [{ id: LETTER, type: 'action_required', sender: { taskId: NODE }, actions: OPTS, createdAt: NOW - 3_600_000, read: true, thread: [] }] }
  const { t: make, old } = SHAPES[name]!, t = served(over(make()), old)
  kept?.()
  await draw(t)
  return t
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
/** Of a long answer, how it begins: the lighter card shows that much till he opens it, and says what is left. */
const says = (text: string) => words(host).split(text.split('\n')[0]!.replace(/\s+/g, ' ')).length - 1
const press = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await settle() }

/** What stands folded and says so: each a key he can press. */
const LINES = ['org-request-read', 'org-thread-handled', 'org-thread-box-line', 'thread-time-rest', 'thread-time-rest-wip', 'thread-time-rest-done', 'thread-time-line', 'thread-time-handled-key', 'org-thread-show'].map((id) => `[data-testid="${id}"]:not([aria-expanded="true"])`).join(', ')
async function openAll(): Promise<void> {
  for (let i = 0; i < 30; i++) { const el = host.querySelector(LINES); if (!el) return; await press(el) }
  throw new Error(`a line that never opens: ${host.querySelector(LINES)?.outerHTML.slice(0, 300)}`)
}

/** The messages of `t` by id: his and the agent's, less an answer he gave by a press alone. */
const messagesOf = (t: Raw): Array<{ id: string; text: string }> => [...t.messages.map((m: Raw) => ({ id: m.id, text: m.text })), ...repliesOf(t).map((r) => ({ id: r.id ?? `${r.name} ${r.at}`, text: r.text }))]
/** Those that wait for him, by the one judge (core/org/thread-status5.ts). */
const forHim = (t: Raw): Raw[] => statusItemsOf(t as never).filter((x) => ['read', 'decide'].includes(messageStatus(x.item, NOW)) && x.reply).map((x) => ({ ...x.reply!.r, status: messageStatus(x.item, NOW) }))

/** The answers and notes drawn as his to read. */
const toRead = () => [...host.querySelectorAll('[data-testid="org-request-response"][data-each="read"]')].map(words)
/** What the record holds for him to read, each once: words an answer says again whole are read with that one (core/org/thread-sweep.ts sweepAsks). */
const unreadOf = (t: Raw): string[] => { const all = statusItemsOf(t as never).filter((x) => messageStatus(x.item, NOW) === 'read').map((x) => (x.reply?.r ?? { text: `on ${x.boxes}`, at: '' }) as Raw); return all.filter((r) => !all.some((x) => x !== r && !!x.noAnswer === !!r.noAnswer && x.at >= r.at && x.text !== r.text && x.text.startsWith(r.text))).map((r) => r.text) }

/** The decisions that stand in no Request. */
const outside = () => [...host.querySelectorAll('.org-thread-box.is-decision')].filter((x) => !x.closest('[data-request]')).map(words)

/** A third of the shapes at a time: all of them, and half of them on a busy host, took one file past the CPU a quick test may use. */
export function everyMessageIsDrawn(part: 0 | 1 | 2): void {
const NAMES = Object.keys(SHAPES).filter((_name, i) => i % 3 === part)

describe.each(VIEWS)('%s', (v) => {
  it.each(NAMES)('%s: every message is drawn or in a line that opens it, and one not read is drawn', async (name) => {
    const t = await show(v, name)
    // A card in the chat is under one message of the agent: words the store kept beside its messages have none.
    const under = (r: Raw) => v !== 'in the chat' || repliesOf(t).some((x) => x.text === r.text)
    const hidden = forHim(t).filter((r) => under(r) && !says(r.text)).map((r) => `${r.status}: ${r.text}`)
    expect(hidden, `not drawn, and nobody told him\n${words(host)}`).toEqual([])
    if (v === 'in the chat') return
    await openAll()
    const lost = messagesOf(t).filter((m) => !says(m.text)).map((m) => `${m.id}: ${m.text}`)
    expect(lost, `in no line either\n${words(host)}`).toEqual([])
  })
})

describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, the switch turned while the page is open', (v) => {
  afterEach(() => { flags.threads_light_card = true })
  it.each(NAMES)('%s: off and on again, one not read is drawn each time', async (name) => {
    const t = await show(v, name)
    for (const light of [false, true]) {
      flags.threads_light_card = light
      await draw({ ...t })
      const hidden = forHim(t).filter((r) => !says(r.text)).map((r) => `${r.status}: ${r.text}`)
      expect(hidden, `${light ? 'on again' : 'off'}: not drawn\n${words(host)}`).toEqual([])
      if (SHAPES[name]!.old) continue
      expect(outside(), `${light ? 'on again' : 'off'}: a decision in no Request\n${words(host)}`).toEqual([])
      if (!t.messages.some((m: Raw) => m.asks) && (t.opener || t.letter)) expect(words(host), 'its Request has no name').toContain('Request 1')
    }
  })
})

describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, the first post', (v) => {
  afterEach(() => { flags.threads_light_card = true })
  it.each(NAMES.filter((x) => /the agent raised|the same, those words read|the same, beside a Request of his|an Update/.test(x)))('%s: its words, and all kept under it, stand once in both looks, what he read in a line that opens', async (name) => {
    for (const light of [true, false]) {
      flags.threads_light_card = light
      const t = await show(v, name), all = [...new Set([t.opener.text, ...t.opener.replies.map((r: Raw) => r.text)])] as string[]
      const unread = all.filter((x) => !t.opener.replies.some((r: Raw) => r.text === x && r.acted))
      const times = (of: string[]) => of.map((x) => `${says(x)}: ${x}`), once = (of: string[]) => of.map((x) => `1: ${x}`), look = light ? 'the lighter card' : "today's card"
      expect(times(unread), `${look}\n${words(host)}`).toEqual(once(unread))
      await openAll()
      expect(times(all), `${look}, all open\n${words(host)}`).toEqual(once(all))
    }
  })
})

describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, each message once, and no word on whether his were answered', (v) => {
  it.each(NAMES.filter((x) => !SHAPES[x]!.old))('%s: in both looks; no message drawn or counted twice', async (name) => {
    for (const light of [true, false]) {
      flags.threads_light_card = light
      const t = await show(v, name), look = light ? 'the lighter card' : "today's card"
      expect(toRead(), `${look}: one message to read is one\n${words(host)}`).toHaveLength(unreadOf(t).length)
      await openAll()
      const names = [...host.querySelectorAll('[data-testid="org-request-response"][data-reply]')].map((x) => x.getAttribute('data-reply')!)
      expect(names.filter((x, i) => names.indexOf(x) !== i), `${look}: one message drawn twice\n${words(host)}`).toEqual([])
      expect(words(host), look).not.toMatch(/no reply yet|waiting for an answer|answered with/i)
    }
  })
})

/** Drawn, his to read, and with no key that reads it: its own, or that of the row or the card it stands in. */
const keyless = (): string[] => {
  const cards = [...host.querySelectorAll('[data-testid="chat-thread-card"]')]
  if (cards.length) return cards.filter((c) => !c.hasAttribute('data-ack-stay-box') && !c.matches('[data-light], [data-folded]') && !c.querySelector('button[data-testid="chat-thread-card-ack"]')).map(words)
  return [...host.querySelectorAll('[data-testid="org-request-response"][data-each="read"]')].filter((x) => !(x.querySelector('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]') ?? x.closest('[data-testid="org-thread-entry"]')?.querySelector('[data-testid="org-thread-entry-ack"]'))).map(words)
}
describe.each(['the List', 'By conversation', 'in the chat'] as const)('%s, grey or with a key', (v) => {
  it.each(NAMES)('%s: each message he has not read has a key, in both looks, before and after he picks', async (name) => {
    for (const light of [true, false]) {
      flags.threads_light_card = light
      const look = light ? 'the lighter card' : "today's card", t = await show(v, name)
      expect(keyless(), `${look}\n${words(host)}`).toEqual([])
      if (t.state !== 'needs') continue
      await show(v, name, (x) => ({ ...heardOn(served(x) as never, undefined, x.options[0].label, at(0)), status5: undefined }) as never)
      expect(keyless(), `${look}, after his pick\n${words(host)}`).toEqual([])
    }
  })
})

// Read again by the page, a card he had snoozed said "Needs you" in red inside and "1 to decide" at its head, beside "Snoozed".
describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, put aside till tomorrow', (v) => {
  const asks = () => [...host.querySelectorAll('[data-needs], [data-needs-him], [data-each="read"], [data-each="decide"], [data-status="read"], [data-status="decide"], [data-testid="org-thread-to-decide"]')].map((x) => words(x).slice(0, 60))
  const keys = () => host.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-answer-option"]').length
  it.each(NAMES)('%s: asks him nothing, and keeps its keys', async (name) => {
    await show(v, name)
    await openAll()
    const before = asks().length, had = keys()
    await show(v, name, (t) => ({ ...t, snoozed: { until: new Date(Math.max(NOW, Date.now()) + 86_400_000).toISOString(), at: new Date(NOW).toISOString(), by: 'human' } }))
    // By conversation it is under the line of what he put aside.
    const aside = host.querySelector('[data-testid="thread-time-rest-wait"]')
    if (aside) await press(aside)
    await openAll()
    expect(asks(), words(host)).toEqual([])
    expect(keys(), words(host)).toBe(had)
    if (/a decision/.test(name) && had) expect(before, 'it asked before').toBeGreaterThan(0)
  })
})

describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, Enter on the card', (v) => {
  it.each(NAMES)('%s: reads the one it is on of what is drawn to read, and none where it is on none of several', async (name) => {
    await show(v, name)
    for (const card of host.querySelectorAll(':is(.org-thread, .thread-time-item).thread-light')) {
      const left = [...card.querySelectorAll('[data-testid="org-request-response"][data-each="read"]')]
      if (!keysAt(card)) expect(sweepAckOf(card), words(card)).toBeNull()
      else if (left.length) expect(sweepAckOf(card)?.keys, words(card)).toHaveLength(1)
      for (const one of left) {
        one.setAttribute(LIGHT_HERE, '')
        const keys = sweepAckOf(card)?.keys ?? []
        expect([keys.length, one.contains(keys[0]!)], words(card)).toEqual([1, true])
        one.removeAttribute(LIGHT_HERE)
      }
    }
  })
})

it.each(['the List', 'By conversation'] as const)('%s: a decision asked under words that answered another question is drawn in the Request those words asked, with what he handled there in one line', async (v) => {
  await show(v, UNDER_ANSWER)
  const box = [...host.querySelectorAll('[data-testid="org-thread-entry"]')].find((x) => words(x.querySelector('[data-testid="org-request-asks"]')) === 'After the frost')!
  expect(words(box), words(host)).toMatch(/Acknowledged.*Ask D\?.*Agent asks.*Do it later/)
  expect(says('I am looking.')).toBe(0)
  // They are his answer to the frozen one too, a question of the Request before: said once, in their own.
  await openAll()
  expect(['Ask C4?', 'It is scheduled.'].map(says), words(host)).toEqual([1, 1])
  const order = ['sow the seeds once the frost is over', 'It goes on the 28th.', 'Ask D?']
  expect(order.map(says), words(host)).toEqual([1, 1, 1])
  expect(order.map((x) => words(box).indexOf(x)), words(box)).toEqual(order.map((x) => words(box).indexOf(x)).filter((x) => x >= 0).sort((x, y) => x - y))
})

/** What he is done with that stands open: marked so (request-folds.tsx doneOpen), or a line's key turned. */
const standsOpen = () => [...host.querySelectorAll('[data-done-open], [data-done-in], [data-testid="org-thread-handled"][aria-expanded="true"], [data-testid="org-request-read"][aria-expanded="true"]')].map((x) => words(x).slice(0, 80))
/** Every answer of `t` he had not handled, handled by now: here, on his phone or by the agent. */
const allHandled = (t: Raw): Raw => ({ ...t, messages: t.messages.map((m: Raw) => ({ ...m, replies: (m.replies ?? []).map((r: Raw) => (r.kind === 'ask' || r.acted ? r : { ...r, ...READ })) })) })

describe.each(['the List', 'By conversation'] as const)('%s, his Hide all', (v) => {
  afterEach(() => { flags.threads_light_card = true })
  const clearAll = async () => { await act(async () => { foldAll() }); await settle(); expect(standsOpen(), words(host)).toEqual([]) }
  // Its one field stands where it stood, whatever is asked of him now.
  const drawn = () => words(host).replace('Reply to thread\u2026', '')
  const expandAll = async () => { const all = host.querySelector('[data-testid="org-request-all"]'); if (all && words(all) === 'Expand all') await press(all) }
  // Each way what he is done with comes to stand open; a new one goes here.
  it.each(NAMES)('%s: nothing he is done with stands open after it, in both looks, whether he opened it, pressed Expand all, or it was handled in front of him', async (name) => {
    for (const light of [true, false]) {
      flags.threads_light_card = light
      const old = !!SHAPES[name]!.old, look = light ? 'the lighter card' : "today's card"
      const t = await show(v, name), first = drawn()
      await openAll(); await clearAll()
      if (v === 'the List') expect(drawn(), `${look}: he opened every line`).toBe(first)
      await expandAll(); await clearAll()
      if (v === 'the List') expect(drawn(), `${look}: Expand all`).toBe(first)
      await draw(served(allHandled(t), old)); await openAll(); await clearAll()
      if (v !== 'the List') continue
      // As a page just opened draws it: whatever held it open, by any name, is over.
      const left = drawn()
      await show(v, name, allHandled)
      expect(left, `${look}: handled while he looks`).toBe(drawn())
    }
  })
})

// Whether a Request has a row of its own to write in is asked of what is drawn, never of what was.
it.each(['a decision between two of his follow-ups', 'a question kept open while it works'].filter((name) => NAMES.includes(name)))('%s, answered in front of him: its row to write in stays till his Hide all, and then the card is as a page just opened draws it', async (name) => {
  /** Where he can write in the Request: its own row, or the last row of a decision. */
  const rows = () => host.querySelectorAll('[data-testid="org-request-own-row"]').length + [...host.querySelectorAll('.is-decision')].filter((x) => x.querySelector('textarea, [data-testid="org-thread-box-reply"]')).length
  const answered = (t: Raw): Raw => { const { ask: _a, askId: _i, options: _o, needsAt: _n, ...rest } = allHandled(t); return { ...rest, state: 'answered', messages: rest.messages.map((m: Raw) => ({ ...m, replies: (m.replies ?? []).map((r: Raw) => { if (r.kind !== 'ask' || r.acted) return r; const { undecided: _u, keptOpen: _k, ...q } = r; return { ...q, acted: { how: 'choice', at: at(1), ended: true, pick: { id: 'a', label: 'Larch' } } } }) })) } }
  const t = await show('the List', name)
  expect(rows(), 'a decision waits').toBe(1)
  await draw(served(answered(t), !!SHAPES[name]!.old))
  expect(rows(), 'his answer takes no row from under his press').toBe(1)
  await act(async () => { foldAll() }); await settle()
  const left = words(host)
  await show('the List', name, answered)
  expect(left).toBe(words(host))
})

describe.each(['the List', 'By thread', 'popped out'] as const)('%s, its numbers', (v) => {
  it.each(NAMES)('%s: as many are drawn to read as the foot, the bar and the record count', async (name) => {
    const t = await show(v, name)
    if (!SHAPES[name]!.old) {
      const n = asksOn(t as never).read, foot = words(host.querySelector('[data-testid="org-thread-ack-all"]'))
      expect(toRead(), `the count says ${n}\n${words(host)}`).toHaveLength(n)
      expect(n, 'the record').toBe(unreadOf(t).length)
      if (/\d/.test(foot)) expect(foot).toBe(`Acknowledge all ${n}`)
    }
    for (const line of host.querySelectorAll('[data-testid="org-request-fold"]')) {
      const many = () => host.querySelectorAll('[data-testid="org-request-response"], .org-request-said, .org-request-decision').length
      const before = many(), holds = Number(line.getAttribute('data-holds'))
      await press(line.querySelector('[data-testid="org-request-read"]')!)
      expect(many() - before, words(line.closest('li'))).toBe(holds)
    }
  })
})

// What waits for his decision says so by its dot alone: an item with two open ones has two.
describe('By conversation, what waits for his decision', () => {
  it.each(NAMES)('%s: as many have a dot as on its card in the List', async (name) => {
    const dots = () => host.querySelectorAll(':is(.is-decision, [data-asks])[data-needs-him]').length
    await show('the List', name)
    const list = dots()
    await clear()
    await show('By conversation', name)
    expect(dots(), words(host)).toBe(list)
  })
})

// The rest goes over no list of shapes: once, with the first third.
if (part) return

const WROTE = 'About the boards', POST_1 = { key: 'tm-000000000001', at: at(90) }
const answer = (id: string) => host.querySelector(`[data-testid="org-request-response"][data-reply$="${id}"]`)
const fields = () => [...host.querySelectorAll('[data-testid="org-thread-box-reply-field"]:not([hidden])')]
const keep = (key: string) => localStorage.setItem(key, WROTE)
/** A picture beside no words, as the composer keeps one (composer-attachments.ts parseSavedAttachments). */
const PICTURE = JSON.stringify([{ id: 'pic-1', kind: 'image', name: 'bed.png', size: 9, mediaType: 'image/png', status: 'done', image: { url: '/api/images/bed.png', data: '', mediaType: 'image/png' } }])

describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, words he began under an answer', (v) => {
  const READ_ONE = 'an answer he read, one he did not', TWINS = 'three answers of one moment, one the beginning of another'
  /** An older version kept words under an answer; they are the Request's now, in its one field. */
  const inRequest = () => fields().map((x) => !!x.closest('[data-request]') && !x.closest('[data-testid="org-request-response"]'))
  it('stand in the one field of its Request', async () => {
    await show(v, READ_ONE)
    expect(says('On Monday, at noon.'), 'read, so behind the key').toBe(0)
    await show(v, READ_ONE, undefined, () => keep(answerDraftKey(ID, POST_1, { id: 'rp-000000000001' })))
    expect(inRequest(), words(host)).toEqual([true])
  })
  it('stand there still after he opened the key, wrote, and closed it', async () => {
    await show(v, READ_ONE)
    const key = () => host.querySelector('[data-testid="org-request-read"]')
    await press(key()!)
    await act(async () => { keep(answerDraftKey(ID, POST_1, { id: 'rp-000000000001' })) })
    expect(words(key()), 'it does not change under his hand').toBe('AcknowledgedCollapse')
    await press(key()!)
    expect(says('On Monday, at noon.')).toBe(1)
  })
  it('stand there once, though another was said at the same moment', async () => {
    await show(v, TWINS, undefined, () => keep(answerDraftKey(ID, POST_1, { id: 'rp-000000000003' })))
    expect(inRequest()).toEqual([true])
  })
  it('kept by the time of the answer, as an older version did, stand once and are kept by its id from then on', async () => {
    const old = () => answerDraftKey(ID, POST_1, undefined)
    await show(v, TWINS, undefined, () => keep(old()))
    expect(fields()).toHaveLength(1)
    expect(localStorage.getItem(old())).toBeNull()
    expect([1, 2, 3].map((n) => localStorage.getItem(answerDraftKey(ID, POST_1, { id: `rp-00000000000${n}` }))).filter(Boolean)).toEqual([WROTE])
  })
  it('an answer he put aside stands beside one he has not read, keeps its Acknowledge there, and Enter leaves it', async () => {
    const t = await show(v, 'an answer he put aside, one he did not read')
    expect(Object.values(t.status5.messages)).toContain('wait')
    expect(answer('A1')?.querySelector('[data-testid="org-response-ack"]')).toBeTruthy()
    expect(sweepAckOf(host.querySelector('.thread-light')!)!.keys.map((k) => answer('A2')!.contains(k))).toEqual([true])
  })
})

describe('By conversation, words he began for the thread', () => {
  const foot = () => [...host.querySelectorAll('.light-foot-field')], itemOf = (el: Element) => el.closest('.thread-time-item')!.getAttribute('data-group')
  it.each(['words', 'a picture alone'])('%s: stand in one item, go to another as that one becomes a line, and keep the last one whole', async (kind) => {
    const two = (one: Raw, other: Raw) => card({ messages: [his(1, 100, 'Which day?', [reply(1, 90, 'On Monday, at noon.', one)]), his(2, 80, 'Who cuts the lid?', [reply(2, 70, 'The neighbour does.', other)])] })
    SHAPES.two = { t: () => two({}, {}) }
    try { await show('By conversation', 'two', undefined, () => (kind === 'words' ? keep(cardDraftKey(ID)) : localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}${cardDraftKey(ID)}`, PICTURE))) } finally { delete SHAPES.two }
    expect(foot()).toHaveLength(1)
    const was = itemOf(foot()[0]!), first = foot()[0]!.closest('.thread-time-item')!.textContent!.includes('Which day?')
    await draw(served(two(first ? READ : {}, first ? {} : READ)))
    await leaveAndBack()
    expect(foot(), words(host)).toHaveLength(1)
    expect(itemOf(foot()[0]!)).not.toBe(was)
    await draw(served(two(READ, READ)))
    await leaveAndBack()
    expect(foot(), words(host)).toHaveLength(1)
    expect(foot()[0]!.closest('.thread-time-item')!.classList.contains('is-line')).toBe(false)
  })
})

describe.each(VIEWS)('%s, the words of a decision', (v) => {
  const MRS_ALICE = 'Hello Mrs. Alice, the boards came. Both kinds are dry.'
  it.each(['Hello Mrs. Alice, the boards came.', 'Hello Mrs.', MRS_ALICE, 'Both kinds are in the shed'])('stand whole in its box where the head says "%s"', async (latest) => {
    SHAPES.mrs_alice = { t: () => card({ ...DECIDES, latest, latest_at: at(20), reply: MRS_ALICE, messages: [his(1, 100, 'Which wood?', [asks(1, 20, { text: MRS_ALICE })])] }) }
    try { await show(v, 'mrs_alice') } finally { delete SHAPES.mrs_alice }
    expect(words(host.querySelector(v === 'in the chat' ? '.chat-thread-card-words' : '.org-thread-decision-words'))).toBe(MRS_ALICE)
  })
  // Questions put with one explanation are not told apart by it, or each would stand over the options of the last; and each keeps its own options beside a decision that has his message.
  afterEach(() => { flags.threads_light_card = true })
  it.skipIf(v === 'in the chat').each([true, false].flatMap((light) => [[light ? 'the lighter card' : 'today\'s card', 'the words of the others', () => WHY, light], [light ? 'the lighter card' : 'today\'s card', 'words of its own', (n: number) => `${WHY} That is ${n}.`, light]] as const))('%s, of three put under one message of his: each has its own options, with %s', async (_, _how, why, light) => {
    flags.threads_light_card = light
    const put = (n: number, ask: string, options: string[], own = false) => reply(n, 90 - n, why(n), { kind: 'ask', from: 'ask', ask, askId: `q${n}`, options, choices: options.map((label, i) => ({ id: `${i + 1}`, label })), ...(own ? {} : { undecided: true, keptOpen: at(30) }) })
    const ALL = { 'Which posts?': ['Round', 'Square'], 'Which paint?': ['Green', 'White'], 'Which gate?': ['Iron', 'Reed'] }
    SHAPES.same = { t: () => card({ ...DECIDES, reply: why(3), ask: 'Which gate?', askId: 'q3', needsAt: at(87), replyAt: at(87), options: ALL['Which gate?'].map((label, i) => ({ id: `${i + 1}`, label })), messages: [his(1, 100, 'What do we buy?', Object.entries(ALL).map(([q, options], i) => put(i + 1, q, options, i === 2)))] }) }
    try { await show(v, 'same') } finally { delete SHAPES.same }
    const all = words(host), of = Object.keys(ALL).map((q) => all.lastIndexOf(q)).concat(all.length)
    expect([...host.querySelectorAll('[data-testid="org-answer-option"]')].map((x) => words(x).replace(/^\d/, ''))).toEqual(Object.values(ALL).flat())
    Object.entries(ALL).forEach(([q, options], i) => expect(all.slice(of[i], of[i + 1]), q).toContain(options.join('')))
  })
})

describe.each(['the List', 'By thread'] as const)('%s, the head after his act', (v) => {
  const head = () => words(host.querySelector('.thread-light-head')), wip = () => words(host.querySelector('[data-testid="org-request-state"]'))
  const ONE = { t: () => card({ ...DECIDES, messages: [his(1, 100, 'Which wood?', [asks(1, 20)])] }) }
  /** The same card once the server wrote his choice. */
  const chosen = (t: Raw): Raw => { const { ask: _a, askId: _i, needsAt: _n, options: _o, status5: _s, ...rest } = t; return served({ ...rest, state: 'working', messages: [{ ...t.messages[0], replies: t.messages[0].replies.map((r: Raw) => ({ ...r, acted: { how: 'choice', at: at(0), pick: OPTS[0] } })) }, { id: 'tm-000000000009', at: at(0), text: 'Larch', via: 'choice', req: 1, round: 'A', replies: [] }] }) }
  const pick = async () => { SHAPES.one = ONE; try { return await show(v, 'one') } finally { delete SHAPES.one } }
  it('says no status: his pick changes no word of it, and its Request says that the answer is still to come', async () => {
    const t = await pick(), was = head()
    expect([wip(), was]).toEqual(['', expect.not.stringMatching(/decide|Needs you|WIP/)])
    await press(host.querySelector('[data-testid="org-answer-option"]')!)
    expect(head()).toBe(was)
    await clear()
    await draw(chosen(t))
    // At work it comes as its one line.
    const line = host.querySelector('[data-testid="org-thread-show"]')
    if (line) await press(line)
    await openAll()
    expect(head()).not.toMatch(/decide|Needs you|WIP/)
    expect(words(host)).toMatch(/WIP/)
  })
})

describe('where the keys of the bar go', () => {
  it('the page is asked for its cards once a read, however many there are', () => {
    const list = document.createElement('div'), ids = Array.from({ length: 60 }, (_, i) => `th-bed-${i}`)
    list.innerHTML = ids.map((id, i) => (i % 2 ? `<div data-sweep-frame="" data-thread-id="${id}"><div data-needs-him="" data-each="read"></div></div>` : `<div data-thread-id="${id}"></div>`)).join('')
    const asked = vi.spyOn(list, 'querySelectorAll'), one = vi.spyOn(list, 'querySelector')
    const stops = stopsOf(list, ids, new Set(ids), 'read')
    expect(stops.map((x) => x.card)).toEqual(ids)
    expect(stops.every((x) => !!x.el)).toBe(true)
    expect(asked.mock.calls.length + one.mock.calls.length).toBeLessThanOrEqual(2)
  })
})

describe('a card he answered, folded to its line', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 9, min)).toISOString(), WHY = 'Oak lasts longer, and larch is cheaper.'
  const wood = (acted: object, his: string) => ({
    id: 'th-wood', title: 'The gate', state: 'answered', createdAt: at(0), updatedAt: at(9), reply: WHY, replyAt: at(5),
    messages: [{ id: 'tm-w1', at: at(1), text: 'mend the gate', via: 'chat', replies: [{ id: 'rp-w1', name: 'A1', kind: 'ask', from: 'ask', at: at(5), filedAt: at(5), text: WHY, ask: 'Which wood?', askId: 'ask-w', options: ['Oak', 'Larch'], acted }] }, { id: 'tm-w2', at: at(9), text: his, via: 'follow-up' }],
  })
  const line = async (t: object) => {
    const { ThreadFoldedItem } = await import('../../web/src/components/org/thread-fold')
    const box = document.createElement('div'), r = createRoot(box as never)
    await act(async () => { r.render(createElement(MemoryRouter, null, createElement(ThreadFoldedItem, { t, badge: { group: 'working', label: 'WIP' }, onShow: () => {}, desc: { at: at(5) } } as never)) as never) })
    const out = words(box.querySelector('[data-testid="org-thread-latest"]'))
    await act(async () => { r.unmount() })
    return out
  }
  const PICKED = wood({ how: 'choice', at: at(9), pick: { label: 'Larch' } }, 'Larch')
  it('says what he answered, not why he was asked', async () => {
    expect(await line(PICKED)).toBe('Chose Larch')
    expect(await line(wood({ how: 'reply', at: at(9), ended: true }, 'Ask the joiner first'))).toBe('Replied: Ask the joiner first')
  })
  it('and today\'s card says what it said', async () => {
    flags.threads_light_card = false
    expect(await line(PICKED)).toBe(WHY)
  })
})
}

/** What comes to a card he looks at: a file of its own, for its time (light-every-message-news.test.ts). */
export function repliesComeAsHeLooks(): void {
// Once, a reply under a decision counted as unread and stood nowhere till he left the page and came back.
describe.each(['the List', 'By thread', 'popped out', 'By conversation'] as const)('%s, a reply that comes while he looks at a decision', (v) => {
  const NEWS = 'The larch came in the rain.', proto = () => (window as unknown as { HTMLElement: { prototype: Record<string, unknown> } }).HTMLElement.prototype
  const was: Record<string, unknown> = {}
  /** Whether he has the page and its cards in sight (useNewsLater.ts inSight). */
  const looks = (sight: boolean) => { Object.assign(document, { visibilityState: 'visible' }); Object.assign(window, { innerHeight: 900, innerWidth: 1400 }); Object.assign(document.documentElement, { clientHeight: 900, clientWidth: 1400 }); Object.assign(proto(), { getClientRects: () => (sight ? [{}] : []), getBoundingClientRect: () => ({ top: 10, bottom: 60, left: 0, right: 60, width: 60, height: 50, x: 0, y: 10 }) }) }
  beforeAll(() => { for (const k of ['getClientRects', 'getBoundingClientRect']) was[k] = proto()[k] })
  afterAll(() => { Object.assign(proto(), was) })
  const DECIDING = Object.keys(SHAPES).filter((name) => !SHAPES[name]!.old && SHAPES[name]!.t().state === 'needs' && repliesOf(SHAPES[name]!.t()).some((r) => r.kind === 'ask' && !r.acted))
  /** His pick on the open question of `t`, as the server files it. */
  const picked = (t: Raw): Raw => {
    const done = (r: Raw) => (r.kind === 'ask' && r.askId === t.askId && !r.acted ? { ...r, acted: { how: 'choice', at: at(-1), pick: { id: 'a', label: 'Larch' } } } : r), own = (h: Raw) => (h?.replies ? { ...h, replies: h.replies.map(done) } : h)
    const { ask: _a, askId: _i, needsAt: _n, options: _o, ...rest } = t
    // The letter it holds is answered with it (src/core/org/letter-thread.ts).
    return { ...rest, state: 'working', ...(t.letter ? { letter: { ...t.letter, done: true } } : {}), ...(t.opener ? { opener: own(t.opener) } : {}), messages: t.messages.map(own) }
  }
  /** `t` with one more reply under the thing `i` of it (-1: the first post), filed after he came to the page however long this run takes. `note`: it says it answers none of his words, so it is no answer of that message. */
  const come = (t: Raw, i: number, note: boolean): Raw => {
    const add = (h: Raw) => ({ ...h, replies: [...(h.replies ?? []), reply(8, -2, NEWS, { name: 'A8', filedAt: at(-600), ...(note ? { kind: 'update', noAnswer: true } : {}) })], ...(i < 0 || note ? {} : { answer: { text: NEWS, at: at(-2), part: true } }) })
    return { ...t, updatedAt: at(-2), ...(t.state === 'needs' || note ? {} : { reply: NEWS, replyAt: at(-2) }), ...(i < 0 ? { opener: add(t.opener) } : {}), messages: t.messages.map((m: Raw, k: number) => (k === i ? add(m) : m)) }
  }
  /** Each unread message of `t` that is neither drawn nor counted by a key he can press. */
  const lost = (t: Raw): string[] => {
    const hidden = forHim(t).filter((r) => !says(r.text)).map((r) => r.text), keys = [...host.querySelectorAll('[data-testid="thread-light-news"]')].map((k) => Number.parseInt(words(k), 10))
    return hidden.length <= keys.reduce((a, b) => a + b, 0) ? [] : hidden
  }
  // The rule of all of it: nothing he looks at moves.
  // Known gaps, each older than this: a second question kept open is drawn twice once the first is answered (in the old look too); and a reply to his own
  // words beside a Request he is done with folds that one (By conversation, under another question: it is drawn at once; beside a question that is over: the item folds).
  const LEFT = (name: string, mine: boolean) => name.startsWith('two decisions') || (mine && name === UNDER_ANSWER) || (name.startsWith('the agent raised with a question that is over') && (mine || v === 'By conversation'))
  it.each(DECIDING.filter((name) => !LEFT(name, false)))('%s: changes nothing of the card in his sight but the key that says it came', async (name) => {
    looks(true)
    const all: string[] = [], bare = ({ status5: _s, ...rest }: Raw): Raw => rest
    // What stands in the card under its head, whose one line says the latest; "no reply yet" goes as the reply is there, and "all" as one waits, each on the line it is on.
    const seen = () => [...host.querySelectorAll('[data-testid="org-thread-boxes"], [data-testid="org-thread-light-foot"]')].map(words).join('\n').replaceAll(' \u00b7 no reply yet', '').replace(/Acknowledge all (?=\d)/g, 'Acknowledge ')
      // By conversation his pick reads what stood with the decision, which the server files; the one made up here does not, and says so with the reply.
      .replace(v === 'By conversation' ? /Needs you|Undo|Acknowledged?(?! \d)/g : /$^/g, '')
    for (const mine of [false, true].filter((x) => !LEFT(name, x))) {
      const t = await show(v, name)
      await press(host.querySelector('[data-testid="org-answer-option"]')!)
      const own = { id: 'tm-000000000009', at: at(-1), text: 'Larch, and oil it twice', via: 'follow-up', chose: true, took: { ask: ASK, askId: 'wood', options: ['Larch', 'Oak'] }, readsNothing: true }
      const filed = (more: Raw): Raw => ({ ...picked(bare(t)), ...(mine ? { messages: [...picked(bare(t)).messages, { ...own, ...more }] } : {}) })
      await draw(served(filed({ replies: [] }))); await draw(served({ ...filed({ replies: [] }), updatedAt: at(-2) }))
      const was = seen()
      const i = filed({}).messages.length - 1
      await draw(served(mine || i >= 0 ? come(filed({ replies: [] }), i, false) : come(filed({}), -1, false))); await settle()
      if (seen() !== was) all.push(`${mine ? 'his own words' : 'a pick'}\n was ${was}\n now ${seen()}`)
    }
    expect(all).toEqual([])
  })
  // The agent puts its question again with new words: they move nothing in the question he looks at.
  it.each(['written over it', 'as a message of their own'])('new words for the question he looks at, %s: behind the key, his pick on it too, and the key goes once he opens them', async (how) => {
    looks(true)
    const bare = ({ status5: _s, ...rest }: Raw): Raw => rest, WORDS = 'The larch is wet.', name = 'a question, its answer, and a decision in its own Request'
    const own = how !== 'written over it'
    // A question with an explanation, asked again with another, is kept with both: the first is over, under the same id.
    const put = (r: Raw, text: string): Raw[] => (own && text === WORDS ? [{ ...r, acted: { how: 'legacy', at: at(-1) } }, { ...r, id: 'rp-000000000009', name: 'A9', text, filedAt: at(-600) }] : [{ ...r, text }])
    const say = (t: Raw, text: string): Raw => ({ ...t, messages: t.messages.map((m: Raw) => ({ ...m, replies: m.replies.flatMap((r: Raw) => (r.kind === 'ask' ? put(r, text) : [r])) })) })
    const t = bare(await show(v, name, (x) => say(x, own ? WHY : ASK))), again = { ...say(come(t, 0, true), WORDS), updatedAt: at(-600) }, key = () => host.querySelector('[data-testid="thread-light-news"]')
    await draw(served(come(t, 0, true))); await settle()
    await draw(served(again)); await settle()
    expect([words(key()!), says(WORDS)], 'as it came').toEqual(['2 new', 0])
    await press(host.querySelector('[data-testid="org-answer-option"]')!)
    await draw(served(picked(again))); await settle()
    expect([words(key()!), says(WORDS)], 'his pick filed').toEqual(['2 new', 0])
    // The key tells the card of its press by an event of the page's own.
    const g = globalThis as Raw, event = g.CustomEvent; g.CustomEvent = (window as unknown as Raw).CustomEvent
    try { await press(key()!); await settle() } finally { g.CustomEvent = event }
    // The question he answered stands as he left it till the card is drawn anew (thread-decided.ts), so its new words are not in it yet.
    expect([key(), says(NEWS)], 'opened').toEqual([null, 1])
  })
  // Known gap in both looks: By conversation, words that come under a letter he answered are in no item till the page is drawn anew (thread-time-model.ts withAnswered).
  it.each(DECIDING.filter((name) => !(name === 'a letter' && v === 'By conversation')))('%s: is on the page or behind "1 new", the decision open, answered a moment ago or filed', async (name) => {
    const gone: string[] = [], bare = ({ status5: _s, ...rest }: Raw): Raw => rest, made = SHAPES[name]!.t(), asksIn = (h: Raw) => !!h?.replies?.some((r: Raw) => r.kind === 'ask' && !r.acted)
    // Under each thing that asks him.
    const under = [...(asksIn(made.opener) ? [-1] : []), ...made.messages.flatMap((m: Raw, i: number) => (asksIn(m) ? [i] : []))] as number[]
    for (const [when, what, sight] of [['open', 'an answer', true], ['pressed', 'an answer', true], ['pressed', 'a note', true], ['filed', 'a note', true], ['filed', 'a note', false]] as const) for (const i of under) {
      looks(sight)
      let t = await show(v, name)
      if (when !== 'open') await press(host.querySelector('[data-testid="org-answer-option"]')!)
      if (when === 'filed') { t = served(picked(bare(t))); await draw(t) }
      t = served(come(when === 'pressed' ? picked(bare(t)) : bare(t), i, what === 'a note'))
      await draw(t); await settle()
      if (lost(t).length) gone.push(`${sight ? 'in' : 'out of'} his sight, ${when}, ${what} under ${i}: ${words(host)}`)
      // Out of his sight nothing waits: the note is there, with its own key, beside the one drawing of what he answered.
      if (!sight && v === 'By conversation') {
        const its = [...host.querySelectorAll('[data-testid="org-request-response"], [data-testid="org-thread-entry"]')].filter((el) => words(el).includes(NEWS)).pop()
        if (!its?.querySelector('[data-testid="org-response-ack"]')) gone.push(`no Acknowledge on the note under ${i}`)
        if (host.querySelectorAll('[data-decision-box] [data-chosen="true"]').length > 1) gone.push(`what he answered is drawn twice, a note under ${i}`)
      }
    }
    expect(gone).toEqual([])
  })
})
}
