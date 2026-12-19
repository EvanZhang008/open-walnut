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
 * its place. A card of a task with no session says why and opens it (`bare`), with threads_ack_stays on; off, it
 * is drawn as before, with no such line (review r2, finding 3). A card waiting on his
 * decision held by his own answer to it shows that answer where its place was, for the stay (wrongOf).
 *
 * The shapes and the place reader are shared (helpers/reply-place-walk.ts) with the walk of the chat card
 * and of a task's own Threads pane (thread-card-one-reply-place-surfaces.test.ts).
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

const { ID, NOW, SHAPES, BELOW, at, baseThread, fieldsIn, inside, owner, placesIn, wrongOf, HIDES_WHOLE, SHOWS_WHOLE, HIDES_BOX } = await import('./helpers/reply-place-walk')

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
 * the card needs (`few`). A few retired ids stay in the list, as an old config keeps them.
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
  const base = baseThread(shape)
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

/** The places to reply the one drawn card has (helpers/reply-place-walk.ts placesIn), or null when not one card is drawn. */
function placesOf() {
  const cards = inside(host, '[data-testid="org-thread"]')
  const card = cards[0]
  if (cards.length !== 1 || !card) return null
  return placesIn(card)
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
        // With threads_ack_stays off a card of a task with no session is drawn as before: no line saying why
        // (2026-12-18 review r2, finding 3: the old view unchanged); its reply place is that switch's.
        if (BARE_WAYS.has(way) && !combo.threads_ack_stays) {
          if (host.querySelector('[data-testid="org-thread-no-session"]')) wrong.push(`${shape} / ${way}: the no-session line drawn with threads_ack_stays off`)
          await act(async () => { root!.render(null) })
          continue
        }
        const w = wrongOf(p, needsHim && way === 'heldAbove')
        if (w) wrong.push(`${shape} / ${way}: ${w} (${JSON.stringify(p)})`)
        await act(async () => { root!.render(null) })
      }
    }
    expect(wrong).toEqual([])
  })

  // 2026-12-19, QA on a needs card: an answer box's Follow up field and the decision's field both drew.
  // Every box mix has ONE field he can type in: beside a decision box the decision's own, else the newest box's.
  it.each([
    ['needsAnswer', 'answer', true], ['needsWaiting', 'waiting', true], ['needsUpdate', 'update', true], ['needsSeveral', 'answer', true],
    ['answer', 'answer', false], ['several', 'answer', false], ['twoAnswers', 'answer', false],
  ] as const)('one field on a card of %s: a %s box, decision %s', async (shape, kind, decision) => {
    Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_one_card: true, ask_threads: true, threads_choice_reads_box: true }, EXTRAS.many, Object.fromEntries(SWITCHES.map((k) => [k, true])))
    await draw(shape, 'list')
    const p = placesOf()!
    expect(p.kinds, 'the mix is drawn').toContain(kind)
    expect(p.decision).toBe(decision)
    expect(p.fields, JSON.stringify(p)).toBe(1)
    const field = fieldsIn(host.querySelector('[data-testid="org-thread"]')!)[0]!
    if (decision) expect(field.closest('[data-kind="decision"] [data-testid="org-thread-decision-answer"]'), 'the decision\'s answer area holds it').toBeTruthy()
    else expect(field.closest('[data-testid="org-thread-entry"]'), 'the newest box holds it').toBe(inside(host, '[data-testid="org-thread-boxes"] > ol.org-thread-boxes > [data-testid="org-thread-entry"]').at(-1))
  })

  // The chat card itself and a task's own Threads pane are rendered in thread-card-one-reply-place-surfaces.test.ts.
  it('the chat card of every shape finds the thread its Reply goes to', async () => {
    const { replyTargetOf } = await import('../../web/src/components/sessions/chat-card-reply-model')
    Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true })
    for (const shape of Object.keys(SHAPES)) {
      const t = threadOf(shape, 'list') as never
      expect(replyTargetOf(t, new Set(), NOW, null).threadId, shape).toBe(ID)
    }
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

  it('his words in a box\'s field stay in that box when the card draws its field anew, the card staying (review r2, finding 4)', async () => {
    Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_one_card: true, ask_threads: true, threads_choice_reads_box: true, threads_compact: true }, Object.fromEntries(SWITCHES.map((k) => [k, true])))
    const fieldOf = (key: string) => host.querySelector(`[data-entry="${key}"] .org-thread-box-field`)
    // Two replies he has not read, each its own field; then a stored compact combines them: the newest box is
    // drawn by the compact row, its field drawn anew there, in the same card.
    await draw('twoAnswers', 'list')
    const newest = 'tm-0c1d2e3f4a09'
    const card = host.querySelector('[data-testid="org-thread"]')
    const field = fieldOf(newest)
    expect(field, 'the newest box draws its own field').toBeTruthy()
    writeDraft(boxDraftKey(ID, newest), 'Pine bark or cedar chips?')
    await draw('twoAnswers', 'compactRecord')
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-testid="org-thread"]'), 'the same card').toBe(card)
    expect(fieldOf(newest), 'its field drawn anew').toBeTruthy()
    expect(fieldOf(newest), 'its field drawn anew').not.toBe(field)
    // Its words stay in its own key, read by its field there: never handed to the card's key on the way.
    expect(readDraft(boxDraftKey(ID, newest))).toBe('Pine bark or cedar chips?')
    expect(readDraft(cardDraftKey(ID))).toBe('')
    for (const k of [cardDraftKey(ID), boxDraftKey(ID, newest)]) writeDraft(k, '')
  })

  it('a box\'s words move to the card\'s key only once no field of that box is drawn (boxFieldDrawn, review r2 finding 4)', async () => {
    const { boxFieldDrawn, moveBoxDraftToCard } = await import('../../web/src/components/org/thread-box-draft')
    const box = (SHAPES.answer!.thread.messages as Array<{ id: string }>)[0]!.id
    writeDraft(cardDraftKey(ID), '')
    writeDraft(boxDraftKey(ID, box), 'Three centimetres?')
    const first = boxFieldDrawn(ID, box)
    const again = boxFieldDrawn(ID, box)
    first()
    moveBoxDraftToCard(ID, box)
    expect(readDraft(boxDraftKey(ID, box)), 'a field of it still drawn').toBe('Three centimetres?')
    again()
    moveBoxDraftToCard(ID, box)
    expect(readDraft(cardDraftKey(ID)), 'none drawn: on to the card').toBe('Three centimetres?')
    for (const k of [cardDraftKey(ID), boxDraftKey(ID, box)]) writeDraft(k, '')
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
