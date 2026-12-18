/**
 * Every thread card that shows words for him has a place to reply, and never two of the card's own
 * (2026-12-17, the user, on a task's Threads pane: "there is not even a reply for this why???"). The
 * card hid its own Follow up field because it counted a box with a field of its own (inputBoxes over
 * the boxes it built), while the boxes as drawn gave that box none; now one rule (drawsBoxField)
 * decides over the boxes as drawn, and the boxes tell the card whether any drew one
 * (thread-card-boxes.tsx, OrgThreads.tsx).
 *
 * Rendered with real React on a DOM, through the card every list draws (OrgThreads.tsx ThreadItem):
 * every card shape (each box kind, each decision kind, each gate of the card, several boxes, Earlier
 * only, closed) drawn every way a surface draws it (in a Threads list, compact above a chat, greyed
 * whole, one box greyed, with a reply being written, with a stored compact, a decision press held with
 * new words above it, a thread of a task below), with threads_box_input, threads_card_boxes,
 * threads_ack_stays and threads_reply_is_card each on and off. A card's places to reply:
 *   - the card's own: its Follow up field, the decision's own field, a letter's or a Board choice's
 *     answer, a held ask's answer row, the field of a thread of a task below; on a closed card, Reopen;
 *   - the boxes' own: one field per box that draws one, never two in one box.
 * Each card has one of the card's own or some box fields, never none; never two of the card's own;
 * and never the card's Follow up beside a box's field. A card waiting on his decision has the
 * decision's place, its follow-up boxes their fields too (2026-12-07). The kinds drawn across the walk
 * must cover every box kind (BOX_KINDS), every decision kind (DECISION_KINDS) and every gate
 * (CARD_GATES): a new one fails here until a shape draws it. Invented garden data.
 *
 * A place counts only where he can use it now (2026-12-18 review, finding 1: a greyed card's fields were
 * all counted, inert and hidden ones too): not inert or hidden, not taken out of the keyboard's way, and on
 * a greyed card marked live, by the class rules the stay's sheets use (stayHides, read from the sheets).
 * After his Acknowledge he can still reply (the task owner, 2026-12-18): a card greyed in its stay keeps
 * its place. A card of a task with no session says why and opens it (`bare`). A card waiting on his
 * decision held by his own answer to it shows that answer where its place was, for the stay (wrongOf).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Drafts wait in localStorage: a store of its own here, as the box input test has (this DOM gives none).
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
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
// The socket is never reached: a call waits for ever, a subscription hands back its own undo.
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
// An approval arriving raises no system notice here, and this window is no test run's.
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { DECISION_KINDS } = await import('../../web/src/components/org/thread-card-decision')
const { CARD_GATES } = await import('../../web/src/components/org/thread-card-ack')
const { BOX_KINDS } = await import('../../web/src/components/org/thread-card-boxes-model')
const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS, stayAcked, stayBoxes, stayChose } = await import('../../web/src/components/org/ack-stay')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { answersTakeCard } = await import('../../web/src/components/org/thread-left')
const { boxDraftKey, cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { readDraft, writeDraft } = await import('../../web/src/utils/drafts')

const NOW = Date.parse('2026-12-17T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ID = 'th-0c1d2e3f4a01'
const TASK = 'task-mulch-1'
const BELOW = 'task-bed-2'
const ASK_ID = 'ask-mulch-1'
const ASK = 'Mulch the roses now, or after the rain?'
const OPTIONS = [{ id: 'now', label: 'Mulch now', recommended: true }, { id: 'rain', label: 'After the rain' }]

const mine = (id: string, minAgo: number, text: string, answer?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ({ id, at: at(minAgo), text, via: 'follow-up', ...more, ...(answer ? { answer: { at: at(minAgo - 3), ...answer } } : {}) })
const answered = mine('tm-0c1d2e3f4a01', 30, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.' })
const answeredRead = mine('tm-0c1d2e3f4a02', 50, 'Which bark?', { text: 'Pine bark, the coarse kind.' }, { readAt: at(40) })
const needs = { state: 'needs', needsAt: at(10) }

/** Every card shape: its thread, whether its task holds the ask, and whether its words are for him at all. */
const SHAPES: Record<string, { thread: Record<string, unknown>; asks?: boolean }> = {
  answer: { thread: { state: 'answered', messages: [answered] } },
  interimAnswer: { thread: { state: 'answered', messages: [mine('tm-0c1d2e3f4a03', 30, 'How thick a layer?', { text: 'Five centimetres.', part: true }, { readsNothing: true })] } },
  holding: { thread: { state: 'working', messages: [mine('tm-0c1d2e3f4a04', 30, 'Is the bark here yet?', { text: 'Still waiting on the delivery.', interim: true })] } },
  waiting: { thread: { state: 'pending', messages: [mine('tm-0c1d2e3f4a05', 20, 'Is the bark here yet?')] } },
  update: { thread: { state: 'answered', reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5), messages: [mine('tm-0c1d2e3f4a06', 30, 'Thanks')] } },
  opener: { thread: { state: 'answered', messages: [], opener: { text: 'The roses need mulch before the frost.', at: at(30) } } },
  several: { thread: { state: 'answered', reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5), messages: [answered] } },
  // Two replies he has not read, as a turn files them (each a part of its reply): what a stored compact combines.
  twoAnswers: { thread: { state: 'answered', messages: [
    mine('tm-0c1d2e3f4a08', 30, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.', part: true }, { via: 'chat', readsNothing: true }),
    mine('tm-0c1d2e3f4a09', 25, 'And for the hedge?', { text: 'Three centimetres under the hedge.', part: true }, { via: 'chat', readsNothing: true }),
  ] } },
  boxFollowUp: { thread: { state: 'answered', messages: [answeredRead, mine('tm-0c1d2e3f4a07', 20, 'And under the hedge?', { text: 'The same layer there.' }, { re: answeredRead.id })] } },
  earlierOnly: { thread: { state: 'answered', messages: [answeredRead] } },
  closed: { thread: { state: 'answered', closed: { at: at(1), by: 'node', why: 'done' }, messages: [answered] } },
  needs: { thread: { ...needs, ask: ASK, options: OPTIONS, messages: [answered] } },
  needsNoDecision: { thread: { ...needs, reply: 'Shall I order more bark?', replyIs: 'reply', replyAt: at(10), messages: [answered] } },
  // A thread holding its task's ask stands in needs, its own state kept in `was` (core/org/thread-report-ask.ts withHeldAsk).
  held: { thread: { ...needs, heldAsk: { id: ASK_ID, ask: ASK, was: 'answered' }, messages: [answered] }, asks: true },
  behind: { thread: { ...needs, heldAsk: { id: ASK_ID, ask: ASK, was: 'working' }, messages: [answered] } },
  letter: { thread: { ...needs, letter: { id: 'letter-mulch-1', task: TASK, options: [{ id: 'now', label: 'Mulch now' }, { id: 'rain', label: 'After the rain' }] }, messages: [answered] } },
  choice: { thread: { ...needs, choice: { board: 'board-mulch', id: 'choice-mulch-1', options: [{ value: 'now', label: 'Mulch now' }, { value: 'rain', label: 'After the rain' }] }, messages: [answered] } },
  asked: { thread: { state: 'answered', askedIn: { task: 'task-hedge-3', title: 'Trim the hedge', ask: 'Before or after the mulch?', via: 'owner' }, messages: [answered] } },
  known: { thread: { state: 'pending', ackedAt: at(2), messages: [answered] } },
}
/** Each way a surface draws a card. */
// `greyed`: greyed whole in its stay, as his Acknowledge leaves it (the `known` shape is the card after the stay);
// `unfolded`: started folded by its word in a list (threads_fold_by_state, a read card in the read fold), then opened.
// `bare`, `bareGreyed`: the card of a task with no session yet, so no words can go to it (a task's ask
// card, ThreadAskCard.tsx, and a node's rail, OrgNodeDetail.tsx: onFollowUp null): it says why and opens the task.
const WAYS = ['list', 'compact', 'greyed', 'boxGreyed', 'live', 'compactRecord', 'heldAbove', 'below', 'belowGreyed', 'bare', 'bareGreyed', 'unfolded'] as const
const BARE_WAYS: ReadonlySet<Way> = new Set(['bare', 'bareGreyed'])
/** The ways that draw a card greyed whole by his Acknowledge. */
const WHOLE_ACK: ReadonlySet<Way> = new Set(['greyed', 'belowGreyed', 'bareGreyed'])
type Way = (typeof WAYS)[number]
/**
 * The other thread experiments, all on at once as a long-time user has them (`many`), or none but what
 * the card needs (`few`). The new screen (threads_request_view) draws no thread card: left out.
 */
const MANY = ['threads_modes', 'threads_pop_up', 'threads_kept_by_walnut', 'threads_each_question', 'threads_chat_first', 'threads_seen_check', 'threads_related', 'threads_one_id',
  'threads_hand_quoted', 'threads_card_whole', 'threads_card_full', 'threads_ask_is_needs', 'threads_card_reasons', 'threads_card_check', 'threads_merge_lossless', 'threads_join_later',
  'threads_decision_one_card', 'threads_line_words_current', 'threads_close_settled', 'threads_done_group', 'threads_layers', 'threads_followup_joins', 'threads_matter_home',
  'threads_branch_keeps_parent', 'threads_settle_seen_own', 'threads_apart_own_card', 'threads_layers_auto', 'threads_done_has_result', 'threads_working_by_task', 'threads_leave_at_once',
  'threads_close_motion', 'threads_ack_clear', 'threads_compact_ask', 'threads_organize', 'threads_work_ended_tell', 'brief_off', 'threads_fold_by_state', 'threads_feed_stable',
  'threads_holding_ack', 'threads_ack_every_card', 'threads_requests', 'threads_reply_said', 'threads_below', 'threads_node_closes_finished', 'threads_complete_task_closes',
  'threads_request_readable', 'threads_one_matter_open', 'threads_search', 'threads_conversation_status', 'threads_chat_cards', 'threads_reminder_quiet', 'threads_list_hidden', 'threads_sweep']
const EXTRAS = { few: {}, many: Object.fromEntries(MANY.map((k) => [k, true])) } as const
/** The four switches, every combination. */
const SWITCHES = ['threads_box_input', 'threads_card_boxes', 'threads_ack_stays', 'threads_reply_is_card'] as const
const COMBOS = Array.from({ length: 1 << SWITCHES.length }, (_, n) => Object.fromEntries(SWITCHES.map((k, i) => [k, !!(n & (1 << i))])) as Record<(typeof SWITCHES)[number], boolean>)

function owner(asks: boolean) {
  return {
    id: TASK, title: 'Roses', phase: 'AGENT_COMPLETE', session_id: 'sess-mulch-1', threads_on: true,
    user_status: { state: asks ? 'needs' : 'working', actions: asks ? [{ kind: 'ask', id: ASK_ID, summary: ASK, at: at(10), options: OPTIONS }] : [] },
  } as never
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
afterAll(() => { for (const k of Object.keys(flags)) delete flags[k] })
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
const underStays = (stays: unknown, tree: ReturnType<typeof createElement>) =>
  createElement(AckStaysStoreContext.Provider, { value: { get: () => stays as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: stays as never }, tree))

/** The thread as `way` draws it. */
function threadOf(shape: string, way: Way): Record<string, unknown> {
  const base = { id: ID, title: 'Mulch for the roses', titled: true, createdAt: at(90), updatedAt: at(5), ...SHAPES[shape]!.thread }
  if (way === 'below' || way === 'belowGreyed') return { ...base, owner: { task_id: BELOW, title: 'Bed two' } }
  // A stored compact naming his unread answers (threads_compact): one combined box where they stood.
  if (way === 'compactRecord') {
    const parts = (base.messages as Array<{ id: string; answer?: { at: string } }>).filter((m) => m.answer).map((m) => ({ id: m.id, at: m.answer!.at }))
    return parts.length ? { ...base, compact: { text: 'Five centimetres of pine bark, clear of the stems.', parts, at: at(1), by: 'human' } } : base
  }
  return base
}

async function render(t: Record<string, unknown>, shape: string, way: Way, stays: unknown) {
  const task = owner(!!SHAPES[shape]!.asks)
  const store = way === 'live' ? new LiveStore() : null
  if (store) { store.begin(NOW - 30_000); store.put(new Map([[ID, { thread: ID, words: 'Spreading the bark now.', writing: true }]])) }
  const card = createElement(ThreadItem, {
    t: t as never, all: [t as never], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: BARE_WAYS.has(way) ? null : async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: way === 'unfolded',
    inList: way !== 'compact', ...(way === 'compact' ? { compact: { onShowAll: () => {} } } : {}),
  })
  const tree = store ? createElement(CardStreamContext.Provider, { value: { sid: 'sess-mulch-1', store } }, card) : card
  await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(stays, tree))) })
  // Folded to its line: he opens it, as he does a card of the read fold.
  const show = way === 'unfolded' ? host.querySelector('[data-testid="org-thread-show"]') : null
  if (show) await act(async () => { show.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
}

/** The card drawn as `way` draws it, for `shape`. */
async function draw(shape: string, way: Way) {
  const t = threadOf(shape, way)
  const ack = (t.messages as Array<{ id: string; answer?: { at: string } }>).find((m) => m.answer)
  if (way === 'greyed' || way === 'belowGreyed' || way === 'bareGreyed') return render(t, shape, way, stayAcked(NO_STAYS, t as never, NOW))
  if (way === 'boxGreyed') return render(t, shape, way, ack ? stayBoxes(NO_STAYS, t as never, [ack.id], NOW, false, { [ack.id]: ack.answer!.at }) : NO_STAYS)
  if (way === 'heldAbove') {
    // His choice on the decision holds the card; then the words of a box above it change (thread-box-held-above.ts newPartOf).
    const stays = stayChose(NO_STAYS, t as never, NOW, 'Chose Mulch now', false)
    await render(t, shape, way, stays)
    const messages = (t.messages as Array<{ answer?: { text: string } }>).map((m) => (m.answer ? { ...m, answer: { ...m.answer, text: `${m.answer.text} Water it in after.` } } : m))
    return render({ ...t, messages, updatedAt: at(1) }, shape, way, stays)
  }
  return render(t, shape, way, NO_STAYS)
}

const inside = (el: Element, sel: string) => Array.from(el.querySelectorAll(sel))
/**
 * What a greyed card hides, by the class rules the stay's sheets use (this DOM has no CSS): every part of
 * its answer row and the parts named here (thread-ack-stay.css "What he could do on it is gone"; org-threads.css
 * each part of a greyed card's row), and in a box greyed alone its choices (thread-ack-stay.css). Brought back:
 * a field marked live in the row (thread-ack-stay.css "Its one reply place stays") or in a box
 * (thread-card-boxes.css). The sheets are read below, so a rule changed there fails here until this is too.
 */
const HIDES_WHOLE = '.org-thread-actions, .ask-card-answer, .org-thread-box-end, .org-thread-follow, .org-thread-close, .ask-card-close'
const SHOWS_WHOLE = ':is(.org-thread-actions, .ask-card-answer) > :is(.org-thread-follow, .org-answer-words, .org-thread-reopen, .org-thread-no-session)[data-stay-live], .org-thread-box-field[data-stay-live] .org-thread-follow'
const HIDES_BOX = '.org-thread-entry-ack, .org-thread-box-menu, .org-thread-box-choices'
/** Hidden on a greyed card or box as the stay draws it: inside a part it hides, and not inside a part it brings back. */
function stayHides(el: Element): boolean {
  if (el.closest('.thread-stay-under')) return true
  const whole = el.closest('.org-thread[data-ack-stay]')
  if (whole) {
    const hid = el.closest(HIDES_WHOLE)
    if (hid && whole.contains(hid) && !el.closest(SHOWS_WHOLE)) return true
  }
  const box = el.closest('[data-ack-stay-box]')
  if (box) { const hid = el.closest(HIDES_BOX); if (hid && box.contains(hid)) return true }
  return false
}
/**
 * A place he can use now: drawn (no hidden or inert part around it, in the accessibility tree), not taken out
 * of the keyboard's way (stay-label.tsx quietControls: tabindex -1, aria-disabled), and on a greyed card or box
 * marked live, as the stay's pointer rule reads it (thread-ack-stay.css: everything else takes no pointer).
 */
function usable(el: Element): boolean {
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  if (el.getAttribute('tabindex') === '-1' || el.closest('[aria-disabled="true"]')) return false
  if (el.closest('.org-thread[data-ack-stay], [data-ack-stay-box]') && (!el.closest('[data-stay-live]') || el.closest('[data-stay-quiet]'))) return false
  return !stayHides(el)
}
/** The fields he can type in now under `el`. */
const fieldsIn = (el: Element) => inside(el, 'textarea').filter(usable)
/** The places to reply the drawn card has, read off the screen: only those he can use. */
function placesOf() {
  const cards = inside(host, '[data-testid="org-thread"]')
  const card = cards[0]
  if (cards.length !== 1 || !card) return null
  return placesIn(card)
}
function placesIn(card: Element) {
  const boxes = inside(card, '[data-testid="org-thread-entry"]:not([data-kind="decision"])')
  const perBox = boxes.map((b) => fieldsIn(b).length)
  const inABox = new Set(boxes.flatMap((b) => fieldsIn(b)))
  const cardFields = fieldsIn(card).filter((x) => !inABox.has(x))
  // A letter's or a Board choice's own answer, drawn whether or not it has a field (a letter gone: its own word for it);
  // a card whose task has no session to take words: why, and the task to open (thread-card-answer.tsx NoSessionReply).
  const answers = inside(card, '[data-testid="org-thread-letter"], [data-testid="org-thread-letter-gone"], [data-testid="org-thread-choice"], [data-testid="org-thread-no-session"]')
    .filter((a) => !a.querySelector('textarea') && !stayHides(a) && !a.closest('[inert], [hidden], [aria-hidden="true"]'))
  const reopen = inside(card, '[data-testid="org-thread-reopen"]').filter(usable).length
  const follow = inside(card, '[data-testid="org-thread-follow-input"]').filter((x) => !x.closest('[data-kind="decision"]') && usable(x)).length
  const drew = [
    ...(card.querySelector('[data-entry$=":below"]') ? ['part'] : []),
    ...(card.querySelector('[data-combined]') ? ['combined'] : []),
    ...(card.querySelector('[data-testid="org-thread-live"], .org-thread-box [data-live]') || /Spreading the bark now/.test(card.textContent ?? '') ? ['live'] : []),
    ...(card.querySelector('[data-testid="org-thread-history"]') ? ['earlier'] : []),
  ]
  return {
    drew, perBox, boxFields: perBox.reduce((a, b) => a + b, 0), own: cardFields.length + answers.length + reopen, follow,
    kinds: boxes.map((b) => b.getAttribute('data-kind') ?? '').concat(card.querySelector('[data-kind="decision"]') ? ['decision'] : []),
    decision: !!card.querySelector('[data-kind="decision"]'),
  }
}

/**
 * What is wrong with the card's places, or null. `heldByChoice`: a card waiting on his decision, held greyed
 * by his own answer to it, draws that answer where its place was for the stay (stay-said.tsx HeldField, its
 * own design): the one card that may show no place, and only for its stay. The 2026-12-18 ruling is about
 * his Acknowledge; every other greyed card keeps its place.
 */
function wrongOf(p: NonNullable<ReturnType<typeof placesOf>>, heldByChoice = false): string | null {
  if (p.perBox.some((n) => n > 1)) return `a box with ${Math.max(...p.perBox)} fields`
  if (p.own > 1) return `${p.own} places of the card's own`
  if (p.own === 0 && p.boxFields === 0 && !heldByChoice) return 'no place to reply'
  if (p.follow > 0 && p.boxFields > 0) return 'the card\'s Follow up beside a box\'s field'
  return null
}

describe('every thread card has one place to reply', () => {
  // Each shape under each combination of the four switches, drawn every way: one test each, so a failure names both.
  const seen = { kinds: new Set<string>(), drew: new Set<string>() }
  const cases = Object.keys(SHAPES).flatMap((shape) => (Object.keys(EXTRAS) as Array<keyof typeof EXTRAS>).flatMap((extra) => COMBOS.map((c) => [shape, extra, Object.entries(c).map(([k, v]) => `${k.replace('threads_', '')} ${v ? 'on' : 'off'}`).join(', '), c] as const)))
  it.each(cases)('%s, %s other experiments, %s', async (shape, extra, _name, combo) => {
    const wrong: string[] = []
    {
      for (const way of WAYS) {
        for (const k of Object.keys(flags)) delete flags[k]
        Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), {
          threads_one_card: true, ask_threads: true, threads_card_stream: way === 'live', threads_compact: way === 'compactRecord', threads_choice_reads_box: true, threads_fold_by_state: way === 'unfolded',
        }, EXTRAS[extra], combo)
        const needsHim = SHAPES[shape]!.thread.state === 'needs'
        if (needsHim && WHOLE_ACK.has(way)) {
          // Never drawn: reading its words leaves a card waiting on his decision in Needs you, so his
          // Acknowledge greys its boxes (boxGreyed), never the card whole (useAckStay.tsx `whole`).
          const t = threadOf(shape, way) as unknown as { messages: Array<{ id: string; answer?: { at: string } }> }
          const seen = t.messages.filter((m) => m.answer).map((m) => ({ id: m.id, at: m.answer!.at }))
          if (seen.length && answersTakeCard(t as never, seen, [t as never], NOW)) wrong.push(`${shape} / ${way}: a card waiting on his decision that his Acknowledge greys whole: draw it`)
          continue
        }
        await draw(shape, way)
        const p = placesOf()
        if (!p) { wrong.push(`${shape} / ${way}: not one card drawn`); continue }
        for (const k of p.kinds) seen.kinds.add(k)
        for (const k of p.drew) seen.drew.add(k)
        const w = wrongOf(p, needsHim && way === 'heldAbove')
        if (w) wrong.push(`${shape} / ${way}: ${w} (${JSON.stringify(p)})`)
        await act(async () => { root!.render(null) })
      }
    }
    expect(wrong).toEqual([])
  })

  it('the chat card of every shape, acknowledged or greyed too, takes a Reply: its target is always found, and its gate reads no read state', async () => {
    const { replyTargetOf } = await import('../../web/src/components/sessions/chat-card-reply-model')
    Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true })
    for (const shape of Object.keys(SHAPES)) {
      const t = threadOf(shape, 'list') as never
      expect(replyTargetOf(t, new Set(), NOW, null).threadId, shape).toBe(ID)
    }
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../web/src/components/sessions/chat-thread-card.tsx', import.meta.url), 'utf8')
    const gate = /const target = useMemo\(\(\) => \((.*?) \? replyTargetOf\(/.exec(src)?.[1]?.trim()
    // Every finished card of a thread the chat reads takes a Reply, greyed or not: only that it is finished (its foot) gates it.
    expect(gate).toBe('t && standing?.foot')
  })

  it('his words in a box\'s field go on to the field that remains when that box stops drawing one under his typing (review finding 4)', async () => {
    Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_one_card: true, ask_threads: true, threads_choice_reads_box: true }, Object.fromEntries(SWITCHES.map((k) => [k, true])))
    const t = threadOf('answer', 'list') as { messages: Array<Record<string, unknown> & { answer?: Record<string, unknown> }> }
    await render(t, 'answer', 'list', NO_STAYS)
    const entry = host.querySelector('[data-testid="org-thread-entry"]:has(.org-thread-box-field)') ?? inside(host, '[data-testid="org-thread-entry"]').find((e) => e.querySelector('.org-thread-box-field'))
    const key = entry?.getAttribute('data-entry')
    expect(key, 'the answer\'s box draws its own field').toBeTruthy()
    expect(host.querySelector('[data-testid="org-thread-follow-input"]')).toBeNull()
    writeDraft(boxDraftKey(ID, key!), 'Pine bark or cedar chips?')
    // The report flips: that answer was read elsewhere (the chat, another device), its box goes behind Earlier and draws no field; the card's own does.
    const flipped = { ...t, messages: t.messages.map((m) => (m.answer ? { ...m, readAt: at(1) } : m)) }
    await render(flipped, 'answer', 'list', NO_STAYS)
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-testid="org-thread-follow-input"]'), 'the card\'s own field is the one that remains').toBeTruthy()
    // Moved once its box's field went (after its composer's last save): in the card's key, gone from the box's.
    expect(readDraft(cardDraftKey(ID))).toBe('Pine bark or cedar chips?')
    expect(readDraft(boxDraftKey(ID, key!))).toBe('')
    // The card's field reads that key (thread-box-draft.ts cardDraftKey): in the page the move lands before the
    // field is first drawn, and the draft mirror tells an open field of its key too. This DOM draws no composer's
    // text, so what the field shows is read in the browser, not here.
    // A card that goes whole (he left the page) takes nothing: the box's words wait in their own box.
    for (const k of [cardDraftKey(ID), boxDraftKey(ID, key!)]) writeDraft(k, '')
    await act(async () => { root!.render(null) })
    await render(t, 'answer', 'list', NO_STAYS)
    writeDraft(boxDraftKey(ID, key!), 'Mulch the hedge too?')
    await act(async () => { root!.render(null) })
    await act(async () => { await Promise.resolve() })
    expect(readDraft(boxDraftKey(ID, key!))).toBe('Mulch the hedge too?')
    expect(readDraft(cardDraftKey(ID))).toBe('')
  })

  it('the stay\'s sheets still hide and bring back what the walk reads as hidden and shown (stayHides)', async () => {
    const fs = await import('node:fs')
    const css = (f: string) => fs.readFileSync(new URL(`../../web/src/styles/${f}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')
    const stay = css('thread-ack-stay.css')
    expect(stay).toContain(`.org-thread[data-ack-stay] :is(${HIDES_WHOLE}) { visibility: hidden; }`)
    expect(stay).toContain(`.org-thread[data-ack-stay] ${SHOWS_WHOLE.split(', .org-thread-box-field')[0]} { visibility: visible; }`)
    expect(stay).toContain(`[data-ack-stay-box] :is(${HIDES_BOX}) { visibility: hidden; }`)
    expect(stay).toMatch(/:not\(\[data-stay-live\], \[data-stay-live\] \*, \.thread-ack-stay-label, \.thread-ack-stay-label \*\) \{ pointer-events: none;/)
    expect(css('org-threads.css')).toContain('.org-thread[data-ack-stay] :is(.org-thread-actions, .ask-card-answer) > :not(.thread-ack-stay-label) { visibility: hidden; }')
    expect(css('thread-card-boxes.css')).toContain('.org-thread[data-ack-stay] .org-thread-box-field[data-stay-live] .org-thread-follow { visibility: visible; }')
  })

  it('the walk draws every box kind, and has a shape for every decision kind and every gate of the card', () => {
    expect([...BOX_KINDS].filter((k) => !seen.kinds.has(k))).toEqual([])
    // The ways that draw a box apart: the new words of a box held above his press, a combined box, a reply being written, Earlier.
    expect(['part', 'combined', 'live', 'earlier'].filter((k) => !seen.drew.has(k))).toEqual([])
    expect([...DECISION_KINDS].filter((k) => !(k in SHAPES))).toEqual([])
    expect([...CARD_GATES].filter((k) => !(k in SHAPES))).toEqual([])
  })
})
