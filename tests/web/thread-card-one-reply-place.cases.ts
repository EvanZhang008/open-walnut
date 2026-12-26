/**
 * Every thread card that shows words for him has exactly one place to reply (2026-12-17, the user, on a
 * task's Threads pane: "there is not even a reply for this why???"; 2026-12-19: "every card has exactly
 * one usable reply place"). With threads_box_input on a boxed card that place is the card's ONE field at
 * its end (thread-card-field.tsx; 2026-12-20, the task owner after review r1: a field that moved to the
 * newest box lost his focus and words when a newer box came, A1), whose send files under the newest box, read
 * at his send. On a card that waits on his decision it is his own answer, the last of the decision's options, in
 * its box (2026-12-26, the user), and once he answered it that decision's Reply.
 *
 * Rendered with real React on a DOM, through the card every list draws (OrgThreads.tsx ThreadItem):
 * every card shape (each box kind, each decision kind, each gate of the card, several boxes, Earlier
 * only, closed) drawn every way a surface draws it (in a Threads list, compact above a chat, greyed
 * whole, one box greyed, with a reply being written, with a stored compact, a decision press held with
 * new words above it, a thread of a task below), with threads_box_input, threads_card_boxes,
 * threads_ack_stays and threads_reply_is_card each on and off. A card's places to reply:
 *   - the card's own: its Follow up field, the decision's own field, a letter's or a Board choice's
 *     answer, a held ask's answer row, the field of a thread of a task below; on a closed card, Reopen;
 *   - with threads_box_input on a boxed card: the card's one field, or the decision's own answer, and nothing else.
 * Each card has exactly one, never none and never two, greyed and in his stay too (no card is let off:
 * review r1 A2). The kinds drawn across the walk
 * must cover every box kind (BOX_KINDS), every decision kind (DECISION_KINDS) and every gate
 * (CARD_GATES): a new one fails here until a shape draws it. Invented garden data.
 *
 * A place counts only where he can use it now (2026-12-18 review, finding 1: a greyed card's fields were
 * all counted, inert and hidden ones too): not inert or hidden, not taken out of the keyboard's way, and on
 * a greyed card marked live, by the class rules the stay's sheets use (stayHides, read from the sheets).
 * After his Acknowledge he can still reply (the task owner, 2026-12-18): a card greyed in its stay keeps
 * its place. A card of a task with no session says why and opens it (`bare`), with threads_ack_stays on; off, it
 * is drawn as before, with no such line (review r2, finding 3). A card waiting on his decision held by his
 * own answer to it has that decision's Reply (review r1 A2).
 *
 * The shapes and the place reader are shared (helpers/reply-place-walk.ts) with the walk of the chat card
 * and of a task's own Threads pane (thread-card-one-reply-place-surfaces.test.ts).
 *
 * The cases, for the two test files that draw them: one with the other thread experiments on
 * (thread-card-one-reply-place.test.ts, which holds the single cards' tests too) and one with none but
 * what the switches need (thread-card-one-reply-place-few.test.ts). Together they draw about 8,700 cards,
 * 150 s of CPU in one file, all of it React drawing (profiled 2026-12-25).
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
import { fieldsAsInABrowser } from './helpers/field-dom'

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

// The page this DOM draws, set up before react-dom loads: it reads whether a document hears `input` once, as it
// loads, and without that his typing never reaches a field's onChange (the drafts store would get nothing).
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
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
  // The focus as a browser keeps it: on the element focused while it is on the page, else on the body.
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (focused?.isConnected ? focused : dom.document.body) })
  g.HTMLElement = dom.window.HTMLElement
  g.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  g.HTMLInputElement = dom.window.HTMLInputElement
  dom.window.HTMLElement.prototype.focus = function focus(this: Element) { focused = this }
  dom.window.HTMLElement.prototype.blur = function blur(this: Element) { if (focused === this) focused = null }
  fieldsAsInABrowser(dom.window)
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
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
const { boxDraftKey, cardDraftKey, cardTargetKey } = await import('../../web/src/components/org/thread-box-draft')
const { GONE_LINE, REPLY_LINE } = await import('../../web/src/components/org/card-field-target')
const { initDraftSync, readDraft, writeDraft } = await import('../../web/src/utils/drafts')
// As the console boots: his caret goes with his words to the field that has them now.
;(await import('../../web/src/utils/composer-caret-keep')).initComposerCaretKeep({ doc: document })
const { wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')

const { ID, NOW, SHAPES, BELOW, SESSION, ASK_ID, at, baseThread, fieldsIn, inside, mine, owner, placesIn, wrongOf, HIDES_WHOLE, SHOWS_WHOLE, HIDES_BOX, ASK } = await import('./helpers/reply-place-walk')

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
  'threads_hand_quoted', 'threads_card_whole', 'threads_card_full', 'threads_ask_is_needs', 'threads_card_reasons', 'threads_card_check', 'threads_merge_lossless',
  'threads_line_words_current', 'threads_close_settled', 'threads_done_group', 'threads_layers', 'threads_followup_joins', 'threads_matter_home',
  'threads_branch_keeps_parent', 'threads_apart_own_card', 'threads_layers_auto', 'threads_done_has_result', 'threads_working_by_task', 'threads_leave_at_once',
  'threads_close_motion', 'threads_ack_clear', 'threads_organize', 'threads_work_ended_tell', 'brief_off', 'threads_fold_by_state', 'threads_feed_stable',
  'threads_holding_ack', 'threads_ack_every_card', 'threads_requests', 'threads_reply_said', 'threads_below', 'threads_node_closes_finished', 'threads_complete_task_closes',
  'threads_request_readable', 'threads_one_matter_open', 'threads_search', 'threads_conversation_status', 'threads_chat_cards', 'threads_reminder_quiet', 'threads_list_hidden', 'threads_sweep']
const EXTRAS = { few: {}, many: Object.fromEntries(MANY.map((k) => [k, true])) } as const
/** The four switches, every combination. */
const SWITCHES = ['threads_box_input', 'threads_card_boxes', 'threads_ack_stays', 'threads_reply_is_card'] as const
const COMBOS = Array.from({ length: 1 << SWITCHES.length }, (_, n) => Object.fromEntries(SWITCHES.map((k, i) => [k, !!(n & (1 << i))])) as Record<(typeof SWITCHES)[number], boolean>)

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let focused: Element | null = null
afterAll(() => { for (const k of Object.keys(flags)) delete flags[k] })
// As the console boots: every write of this window reaches the boxes of its key (drafts.ts initDraftSync).
beforeAll(async () => { wrapLocalStorageWrites(); await initDraftSync() })
beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  focused = null
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  // The field's words are the thread's, kept while it is drawn anew in the same moment (card-field-lock.ts): every case
  // draws the same thread, so the next one begins once this field is over.
  await new Promise((done) => setTimeout(done, 0))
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

type Follow = (threadId: string, text: string, images?: unknown, box?: { re: string }) => Promise<boolean>
async function render(t: Record<string, unknown>, shape: string, way: Way, stays: unknown, follow: Follow = async () => true) {
  const task = owner(!!SHAPES[shape]!.asks)
  const store = way === 'live' ? new LiveStore() : null
  if (store) { store.begin(NOW - 30_000); store.put(new Map([[ID, { thread: ID, words: 'Spreading the bark now.', writing: true }]])) }
  const card = createElement(ThreadItem, {
    t: t as never, all: [t as never], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: BARE_WAYS.has(way) ? null : follow, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: way === 'unfolded',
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

/** Every shape drawn every way under each combination of the four switches, with the other experiments as `extra` says. */
export function defineOneReplyPlaceWalk(extra: keyof typeof EXTRAS): void {
  describe('every thread card has one place to reply', () => {
    // Each shape under each combination of the four switches, drawn every way: one test each, so a failure names both.
    const seen = { kinds: new Set<string>(), drew: new Set<string>() }
    const cases = Object.keys(SHAPES).flatMap((shape) => COMBOS.map((c) => [shape, extra, Object.entries(c).map(([k, v]) => `${k.replace('threads_', '')} ${v ? 'on' : 'off'}`).join(', '), c] as const))
    it.each(cases)('%s, %s other experiments, %s', async (shape, _extra, _name, combo) => {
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
          // The card's one field at its end: a boxed card (threads_card_boxes on a reply card) that takes words (not closed), with a session to take them.
          const cardField = combo.threads_box_input && combo.threads_card_boxes && combo.threads_reply_is_card && shape !== 'closed' && !BARE_WAYS.has(way)
          const w = wrongOf(p, cardField, needsHim && way === 'heldAbove', needsHim)
          if (w) wrong.push(`${shape} / ${way}: ${w} (${JSON.stringify(p)})`)
          await act(async () => { root!.render(null) })
        }
      }
      expect(wrong).toEqual([])
    })

    it('the walk draws every box kind, and has a shape for every decision kind and every gate of the card', () => {
      expect([...BOX_KINDS].filter((k) => !seen.kinds.has(k))).toEqual([])
      // The ways that draw a box apart: the new words of a box held above his press, a combined box, a reply being written, Earlier.
      expect(['part', 'combined', 'live', 'earlier'].filter((k) => !seen.drew.has(k))).toEqual([])
      expect([...DECISION_KINDS].filter((k) => !(k in SHAPES))).toEqual([])
      expect([...CARD_GATES].filter((k) => !(k in SHAPES))).toEqual([])
    })
  })
}

/** Single cards: which field he types in, where his send files, and what his words do as the card changes. */
export function defineOneReplyPlaceCards(): void {
  describe('the one place to reply on a card', () => {
    // 2026-12-19, QA on a needs card: an answer box's Follow up field and the decision's field both drew.
    // Every box mix has ONE field he can type in: the decision's own answer, else the card's at its end, whose
    // send files under the newest box (card-field-target.ts sendTargetOf, thread-card-field.tsx).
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
      expect(p.cardField, 'the card\'s one field, on a card that asks him nothing').toBe(decision ? 0 : 1)
      const card = host.querySelector('[data-testid="org-thread"]')!
      const field = fieldsIn(card)[0]!
      if (decision) { expect(field, 'the last of the options, in the decision\'s box').toBe(ownAnswer()); return }
      expect(field.closest('[data-testid="org-thread-entry"]'), 'in no box').toBeNull()
      // Drawn after the boxes, at the card's end.
      const ground = card.querySelector('[data-testid="org-thread-boxes"]')!
      expect(ground.compareDocumentPosition(field) & 4, 'after its last box').toBe(4)
      const newest = inside(host, '[data-testid="org-thread-boxes"] > ol.org-thread-boxes > [data-testid="org-thread-entry"]:not([data-kind="decision"])').at(-1)
      expect(p.filesUnder).toBe(newest?.getAttribute('data-entry'))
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

    /** His typing as the browser hands it to React: the textarea's own value setter, then an input event (review r1 A4: a value set through React's own tracker never reached its onChange). */
    async function typeIn(el: HTMLTextAreaElement, text: string) {
      let proto: object | null = Object.getPrototypeOf(el)
      let set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
      while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
      const w = window as unknown as { Event: typeof Event }
      await act(async () => { set!.call(el, text); el.dispatchEvent(new w.Event('input', { bubbles: true })) })
    }
    const cardField = () => host.querySelector<HTMLTextAreaElement>('.org-thread-follow.is-card-field textarea')
    /** His own answer, the last of the decision's options. */
    const ownAnswer = () => inside(host, '[data-kind="decision"] [data-testid="org-thread-decision-answer"] textarea')[0] as HTMLTextAreaElement | undefined ?? null
    /** Words for a question asked no more: a field of their own under the card (thread-box-reply.tsx WordsAtEnd). */
    const leftField = () => host.querySelector<HTMLTextAreaElement>('[data-testid="org-thread-box-reply-field"] textarea')
    const filesUnder = () => host.querySelector('.org-thread-follow.is-card-field')?.getAttribute('data-files-under')
    const send = async (from: Element = cardField()!) => {
      const w = window as unknown as { Event: typeof Event }
      const key = from.closest('.org-thread-follow')!.querySelector<HTMLElement>('[data-testid$="-send"]')!
      await act(async () => { key.dispatchEvent(new w.Event('click', { bubbles: true })) })
      await act(async () => { await Promise.resolve() })
    }
    const allOn = () => Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_one_card: true, ask_threads: true, threads_choice_reads_box: true }, Object.fromEntries(SWITCHES.map((k) => [k, true])))

    it('a newer box comes while he types: the same field keeps its focus, caret, words and draft key, and his send files under the newest box, read at his send (review r1 A1, A4)', async () => {
      allOn()
      const sent: Array<{ text: string; re?: string }> = []
      const follow: Follow = async (_id, text, _images, box) => { sent.push({ text, ...(box ? { re: box.re } : {}) }); return true }
      const t = threadOf('answer', 'list') as { messages: unknown[] }
      await render(t, 'answer', 'list', NO_STAYS, follow)
      const field = cardField()!
      expect(field, 'the card\'s one field').toBeTruthy()
      const key = field.getAttribute('data-draft-key')
      expect(key).toBe(cardDraftKey(ID))
      const first = inside(host, '[data-testid="org-thread-entry"]').at(-1)!.getAttribute('data-entry')
      expect(filesUnder()).toBe(first)
      field.focus()
      await typeIn(field, 'Pine bark or ce')
      field.setSelectionRange?.(8, 8)
      const caret = field.selectionStart
      // The node answers a question of his asked in the chat meanwhile: a newer box at the card's end.
      const newer = mine('tm-0c1d2e3f4a0e', 6, 'And the roses by the gate?', { text: 'The same, five centimetres.' })
      await render({ ...t, messages: [...t.messages, newer], updatedAt: at(1) }, 'answer', 'list', NO_STAYS, follow)
      expect(cardField(), 'the same field, never drawn anew').toBe(field)
      expect(document.activeElement, 'his focus stays in it').toBe(field)
      expect(field.value).toBe('Pine bark or ce')
      if (caret != null) expect(field.selectionStart, 'his caret where it was').toBe(caret)
      expect(field.getAttribute('data-draft-key'), 'one draft key').toBe(key)
      const newest = inside(host, '[data-testid="org-thread-entry"]').at(-1)!
      expect(newest.getAttribute('data-entry'), 'the newer box is drawn').not.toBe(first)
      expect(filesUnder(), 'its send now files under the newer box').toBe(newest.getAttribute('data-entry'))
      await typeIn(field, 'Pine bark or cedar chips?')
      await vi.waitFor(() => expect(readDraft(cardDraftKey(ID)), 'his words in the drafts store, through React').toBe('Pine bark or cedar chips?'), { timeout: 15_000 })
      await send()
      expect(sent.map((x) => x.text)).toEqual(['Pine bark or cedar chips?'])
      expect(sent[0]!.re, 'under the newest box').toBe(newest.getAttribute('data-ack-id'))
    })

    it('he picks an option, then has more to say in the stay: the decision\'s Reply is his place, and no field comes in at the card\'s end (review r1 A2)', async () => {
      allOn()
      const sent: Array<{ text: string; re?: string }> = []
      const follow: Follow = async (_id, text, _images, box) => { sent.push({ text, ...(box ? { re: box.re } : {}) }); return true }
      const t = threadOf('needsAnswer', 'list')
      await render(t, 'needsAnswer', 'list', NO_STAYS, follow)
      expect(ownAnswer(), 'his own answer, the last of the options').toBeTruthy()
      expect(cardField()).toBeNull()
      // His choice holds the card greyed for the stay.
      await render(t, 'needsAnswer', 'list', stayChose(NO_STAYS, t as never, NOW, 'Chose Mulch now', false), follow)
      const p = placesOf()!
      expect(wrongOf(p, true, true, true), JSON.stringify(p)).toBeNull()
      expect(cardField(), 'nothing under his press moves').toBeNull()
      const key = host.querySelector('[data-kind="decision"] [data-testid="org-thread-box-reply"]')!
      await act(async () => { key.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
      const field = host.querySelector<HTMLTextAreaElement>('[data-kind="decision"] [data-testid="org-thread-box-reply-field"] textarea')!
      await typeIn(field, 'Water it in after?')
      const press = field.closest('[data-testid="org-thread-box-reply-field"]')!.querySelector('[data-testid="org-thread-box-follow-send"]')!
      await act(async () => { press.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
      await vi.waitFor(() => expect(sent.map((x) => x.text)).toEqual(['Water it in after?']))
      expect(sent[0]!.re, 'filed under a box, not as an answer to the decision').toBeTruthy()
    })

    it('words an earlier version left under a box\'s or the decision\'s own key come into the card\'s one field, once', async () => {
      allOn()
      const box = (SHAPES.answer!.thread.messages as Array<{ id: string }>)[0]!.id
      for (const [k, words] of [[boxDraftKey(ID, box), 'Three centimetres?'], [cardDraftKey(ID), '']] as const) writeDraft(k, words)
      await draw('answer', 'list')
      expect(readDraft(cardDraftKey(ID)), 'in the card\'s key').toBe('Three centimetres?')
      expect(readDraft(boxDraftKey(ID, box)), 'gone from the box\'s').toBe('')
      // Words of the card's own stay: nothing is written over them, not even his answer to a question that is no longer asked.
      await act(async () => { root!.render(null) })
      // One an earlier version kept for a question it did not name stands in a field of its own.
      const left = `draft:thread-follow:${ID}:decision`
      writeDraft(left, 'Mulch the hedge too?')
      await draw('answer', 'list')
      expect(readDraft(cardDraftKey(ID))).toBe('Three centimetres?')
      expect(leftField()?.value).toBe('Mulch the hedge too?')
      await act(async () => { root!.render(null) })
      for (const k of [cardDraftKey(ID), cardTargetKey(ID), boxDraftKey(ID, box), left]) writeDraft(k, '')
    })

    // 2026-12-20, review r2 finding 1: where his words go is fixed at his first keystroke (card-field-target.ts), and a quiet line says it.
    // The line as he reads it: after a send that greys the card whole its room stays, hidden, so nothing below the field moves.
    const targetLine = () => host.querySelector('[data-testid="org-thread-field-target"]:not([aria-hidden])')?.textContent ?? null
    type Sent = { text: string; box?: { re: string; at?: string } }
    const recorder = (sent: Sent[]): Follow => async (_id, text, _images, box) => { sent.push({ text, ...(box ? { box: box as Sent['box'] } : {}) }); return true }

    it('a question opens while he types a follow-up: his words still go as a reply to the newest message, and the line says so', async () => {
      allOn()
      const sent: Sent[] = []
      const t = threadOf('answer', 'list')
      await render(t, 'answer', 'list', NO_STAYS, recorder(sent))
      const field = cardField()!
      expect(targetLine(), 'no line while the field is empty').toBeNull()
      field.focus()
      await typeIn(field, 'Pine bark around the hedge too?')
      expect(targetLine()).toBe(REPLY_LINE)
      // The node's turn ends with a question the thread holds: the decision opens on the card under his typing.
      await render({ ...threadOf('needsAnswer', 'list'), updatedAt: at(1) }, 'needsAnswer', 'list', NO_STAYS, recorder(sent))
      expect(cardField(), 'the same field').toBe(field)
      expect(host.querySelector('[data-testid="org-thread-decision-answer"]'), 'the decision is drawn').toBeTruthy()
      expect(ownAnswer()?.value, 'and its own answer is empty').toBe('')
      expect(targetLine()).toBe(REPLY_LINE)
      await send()
      expect(sent.map((x) => x.text)).toEqual(['Pine bark around the hedge too?'])
      expect(sent[0]!.box?.re, 'filed under the newest box, not as the decision\'s answer').toBeTruthy()
      expect(targetLine(), 'sent: no words, no line to read').toBeNull()
      // The line goes and its room stays, hidden or holding his reply on its way (thread-sending.tsx): the slot is
      // always there, so neither the first word nor a send moves what is below (guarded in thread-card-field-follows.test.ts).
      expect(host.querySelector('[data-testid="org-thread-field-target"][aria-hidden], [data-testid="org-thread-sending"]'), 'the slot stays').toBeTruthy()
      expect(readDraft(cardTargetKey(ID)), 'the lock goes with the words').toBe('')
    })

    it('the question he began answering is answered elsewhere while he types: the line says so and his words go as a reply', async () => {
      allOn()
      const sent: Sent[] = []
      const t = threadOf('needsAnswer', 'list')
      await render(t, 'needsAnswer', 'list', NO_STAYS, recorder(sent))
      const field = ownAnswer()!
      field.focus()
      await typeIn(field, 'Mulch now, but keep it off the stems')
      // He answers it in the Inbox meanwhile: the card holds no decision any more.
      await render({ ...threadOf('answer', 'list'), updatedAt: at(1) }, 'answer', 'list', NO_STAYS, recorder(sent))
      expect(leftField()?.value, 'his last letters too').toBe('Mulch now, but keep it off the stems')
      expect(document.activeElement, 'his caret goes with them').toBe(leftField())
      expect(cardField()?.value, 'the card\'s own field, for anything else').toBe('')
      expect(targetLine()).toBe(GONE_LINE)
      await send(leftField()!)
      expect(sent.map((x) => x.text)).toEqual(['Mulch now, but keep it off the stems'])
      expect(sent[0]!.box?.re, 'a reply under the newest box').toBeTruthy()
    })

    it('a decision that opens anew in the same card with another question is not the one he began answering', async () => {
      allOn()
      const sent: Sent[] = []
      const t = threadOf('needsAnswer', 'list')
      await render(t, 'needsAnswer', 'list', NO_STAYS, recorder(sent))
      const field = ownAnswer()!
      field.focus()
      await typeIn(field, 'After the rain')
      await render({ ...t, ask: 'Prune the hedge now or in March?', updatedAt: at(1) }, 'needsAnswer', 'list', NO_STAYS, recorder(sent))
      expect(ownAnswer()?.value, 'the new question\'s own answer is empty').toBe('')
      expect(leftField()?.value).toBe('After the rain')
      expect(document.activeElement).toBe(leftField())
      expect(cardField(), 'no third field').toBeNull()
      expect(targetLine()).toBe(GONE_LINE)
      await send(leftField()!)
      expect(sent[0]!.box?.re, 'a reply, never an answer to the new question').toBeTruthy()
    })

    it('words he began for the question elsewhere are in its own answer: in the Inbox (its own key), at the card\'s end or in its Reply (an earlier version)', async () => {
      const lock = { to: 'decision', id: `ask:${ASK_ID}`, ask: ASK, question: ASK }
      const box = `draft:thread-follow:${ID}:reply`
      for (const [from, beside] of [[`draft:ask-reply:${SESSION}:${ASK_ID}`, ''], [cardDraftKey(ID), cardTargetKey(ID)], ['reply', 'for']] as const) {
        allOn()
        await draw('held', 'list')
        const key = from === 'reply' ? `${box}:${host.querySelector<HTMLElement>('[data-kind="decision"]')!.dataset.entry}` : from
        const of = from === 'reply' ? host.querySelector('[data-kind="decision"]')!.getAttribute('data-entry') : ''
        await act(async () => { root!.render(null) })
        if (beside) writeDraft(beside === 'for' ? `${key}:for` : beside, JSON.stringify(lock))
        writeDraft(key, 'Mulch now, the rain can wait')
        await draw('held', 'list')
        await vi.waitFor(() => expect(ownAnswer()?.value, `${from} ${of}`).toBe('Mulch now, the rain can wait'))
        expect(inside(host, 'textarea').map((x) => x.getAttribute('data-draft-key')), `${from}: in one place`).toHaveLength(1)
        await act(async () => { root!.render(null) })
        for (const k of [key, `draft:ask-reply:${SESSION}:${ASK_ID}`, cardDraftKey(ID), cardTargetKey(ID)]) writeDraft(k, '')
      }
    })

    it('a reply he left in the card\'s own field stays in sight beside a question, and is never its answer', async () => {
      allOn()
      writeDraft(cardTargetKey(ID), JSON.stringify({ to: 'reply' }))
      writeDraft(cardDraftKey(ID), 'Is there any bark left?')
      await draw('needsAnswer', 'list')
      expect(cardField()?.value).toBe('Is there any bark left?')
      expect(ownAnswer()?.value).toBe('')
      for (const k of [cardDraftKey(ID), cardTargetKey(ID)]) writeDraft(k, '')
    })

    it('the stay\'s sheets still hide and bring back what the walk reads as hidden and shown (stayHides)', async () => {
      const fs = await import('node:fs')
      const css = (f: string) => fs.readFileSync(new URL(`../../web/src/styles/${f}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')
      const stay = css('thread-ack-stay.css')
      expect(stay).toContain(`.org-thread[data-ack-stay] :is(${HIDES_WHOLE}) { visibility: hidden; }`)
      expect(stay).toContain(`.org-thread[data-ack-stay] ${SHOWS_WHOLE.split(', .org-thread > ')[0]} { visibility: visible; }`)
      expect(stay).toContain(`[data-ack-stay-box] :is(${HIDES_BOX}) { visibility: hidden; }`)
      expect(stay).toMatch(/:not\(\[data-stay-live\], \[data-stay-live\] \*, \[data-ack-stay-box\] \[data-needs-him\] \*, \.thread-ack-stay-label, \.thread-ack-stay-label \*\) \{ pointer-events: none;/)
      expect(css('org-threads.css')).toContain('.org-thread[data-ack-stay] :is(.org-thread-actions, .ask-card-answer) > :not(.thread-ack-stay-label) { visibility: hidden; }')
      expect(css('thread-card-boxes.css')).toContain(`.org-thread[data-ack-stay] > ${SHOWS_WHOLE.split(', .org-thread > ')[1]} { visibility: visible; }`)
    })
  })
}
