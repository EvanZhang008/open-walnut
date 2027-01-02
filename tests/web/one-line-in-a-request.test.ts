/**
 * THE rule of what stands open in a Request (web/src/components/org/request-stands.ts): a message he has not read, a decision that waits
 * for him, and words of his the server lists as unanswered with no answer of their own under them, wherever in the Request they are; over a message he has not read or a decision that waits, the words of his it is stored under or that came last before it.
 * Everything else is in one line, "Acknowledged" ("Earlier" where he did nothing with one in it), where the first of it stands by time. A Request with nothing open is one line itself.
 * What he put off until a time is never behind that line: it is drawn while its Request is, and else the Request's line says until when.
 * While a question of his waits for its answer, the Request says WIP, whatever else it says.
 *
 * Every mix of the kinds of message, in both looks of a card, in the List and By conversation, on a page just loaded and on one that was
 * open while things were handled. What should be drawn is worked out here from the made-up timeline alone, never by the page's own code.
 * Real React on a DOM; invented garden words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

vi.hoisted(() => { class S { m = new Map<string, string>(); getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null } setItem(k: string, v: string) { this.m.set(k, String(v)) } removeItem(k: string) { this.m.delete(k) } clear() { this.m.clear() } key(i: number) { return [...this.m.keys()][i] ?? null } get length() { return this.m.size } }
  const g = globalThis as any; Object.defineProperty(g, 'Storage', { value: S, configurable: true, writable: true }); Object.defineProperty(g, 'localStorage', { value: new S(), configurable: true, writable: true }) })
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k], experimentOnAt: (k: string) => (flags[k] ? '2025-12-01T00:00:00.000Z' : undefined) }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

// The page this DOM draws, there before react-dom loads: it reads whether a document hears `input` once, as it loads, and without that his typing reaches no field.
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = (el: Element) => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : k === 'overflowY' && layout && el.hasAttribute('data-pane') ? 'auto' : '') })
  g.requestAnimationFrame = (fn: () => void) => { if (layout) queueMicrotask(fn); return 1 }
  g.cancelAnimationFrame = () => {}
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  const plainRect = dom.window.Element.prototype.getBoundingClientRect
  dom.window.Element.prototype.getBoundingClientRect = function rect(this: Element) { const r = layout?.(this); return r ? ({ ...r, height: r.bottom - r.top, left: 0, right: 0, width: 0 } as DOMRect) : plainRect?.call(this) ?? ({ top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect) }
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { ConversationList } = await import('../../web/src/components/org/ThreadTimeList')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useListClear } = await import('../../web/src/components/org/stay-clear-all')
const { foldAll, noteCleared, noteReleased } = await import('../../web/src/components/org/ack-stay-release')
const { asksOf } = await import('../../web/src/components/org/request-pieces')
const { sayNotSent } = await import('../../web/src/components/org/not-sent')
const { answerDraftKey, boxReplyDraftKey, decisionDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { decisionOf } = await import('../../web/src/components/org/card-field-target')
const { asAsked, askedAs } = await import('../../web/src/components/org/kept-question')
const { readDraft, writeDraft } = await import('../../web/src/utils/drafts')
const { openLetterThread } = await import('../../src/core/org/letter-thread-model')
const { openChoiceThread } = await import('../../src/core/org/choice-thread-model')
const { requestSwitches } = await import('../helpers/request-page')

type Row = Record<string, any>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ON = ['threads', 'threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_box_input', 'threads_card_boxes', 'threads_one_card', 'threads_one_matter', 'threads_reply_is_card', 'threads_reply_tag', 'threads_conversation_status', 'threads_requests', 'threads_keys_below', 'threads_choice_reads_box', 'threads_request_response', 'threads_done_group', 'threads_holding_ack', 'threads_time_view']

/** Whether a card with nothing for him is one line with a Show key, as on the page. */
let folds = false
/** Where a pane's middle is, for the test of what he reads: none, and he reads nothing. */
let layout: ((el: Element) => { top: number; bottom: number } | undefined) | null = null
let root: { render: (n: unknown) => void; unmount: () => void } | null = null, host: HTMLElement, hideAll: () => void = () => {}
const shut = async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
  document.body.innerHTML = ''
}
beforeEach(() => { requestSwitches(true); Object.assign(flags, Object.fromEntries(ON.map((k) => [k, true]))) })
afterEach(async () => { layout = null; folds = false; await shut(); requestSwitches(false); localStorage.clear(); for (const k of Object.keys(flags)) delete flags[k] })

type View = 'the List' | 'By conversation'
const TASKS = [{ id: 'task-seeds', title: 'Seeds', phase: 'IN_PROGRESS', user_status: { state: 'working', actions: [] } }]
const Reads = () => { const c = useListClear() as { run: () => void } | null; hideAll = () => c?.run(); return null }
const List = ({ row, view }: { row: Row; view: View }) => {
  const list = useAckStay({ threads: [row], error: null, update: async () => true, split: async () => true, heard: () => {}, subscribeLeft: () => () => {} } as never, 'node-beds', { every: true } as never)
  const all = list.state.threads!, common = { shared: new Set(), tasks: TASKS, state: list.state, onFollowUp: async () => true, now: NOW, owner: undefined }
  return list.provide(view === 'By conversation'
    ? createElement('div', { 'data-pane': '' }, createElement(Reads), createElement(ConversationList, { ...common, threads: all, root: { current: host }, handle: null, name: 'Garden', toCard: () => {}, whole: () => null, onNeeds: () => {} } as never))
    : createElement('ul', { className: 'org-threads is-keys-below-list', 'data-pane': '' }, createElement(Reads), ...all.map((x) => createElement(ThreadItem, { ...common, key: x.id, t: x, all, name: 'Garden', snoozed: false, foldable: folds, inList: true } as never)))) as never
}
const draw = async (row: Row, view: View) => {
  if (!root) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(List, { row, view }))) })
  // The clocks of what he was through with stand at zero for the test; a write told after paint is out.
  await act(async () => { await new Promise((r) => { setTimeout(r, 0) }) })
}

// ── A timeline, in the order it was said ──
type Kind = 'his' | 'passed' | 'read' | 'unread' | 'none' | 'covered' | 'told' | 'asks' | 'free' | 'kept' | 'picked' | 'worded' | 'voided' | 'later' | 'askLater' | 'handed'
interface Said { kind: Kind; min: number; n: number }
const HIS = (k: Kind) => k === 'his'
/** What asks him: words he has not read (`none`: they answer none of his messages), and what he has to decide (`free`: in his own words; `kept`: beside another). */
const UNREAD = (k: Kind) => k === 'unread' || k === 'none', DECIDE = (k: Kind) => k === 'asks' || k === 'free' || k === 'kept'
/** Put off until a time: an answer, and a decision. */
const OFF = (k: Kind) => k === 'later' || k === 'askLater'
const WORDS: Record<Kind, string> = { his: 'Dig', read: 'Dug', unread: 'Fresh', none: 'Besides', covered: 'Older', told: 'Going', asks: 'Leeks or beans', free: 'How many rows', kept: 'Which gate', picked: 'Which spade', worded: 'Which hose', voided: 'Which net', later: 'Put off', askLater: 'Which shed', handed: 'Passed on', passed: 'With another' }
const say = (x: Said) => `${WORDS[x.kind]} w${x.n}x`
const ACK = { how: 'ack', at: at(1) }, ID = 'th-0a1b2c3d7f01'
/** His messages with what was said under each; an answer is filed under the last of his before it, or under his first (`first`). */
function thread(all: readonly Said[], handled: (x: Said) => boolean = () => false, first = false): Row {
  const messages: Row[] = [], top: Row = {}
  for (const x of all) {
    const text = say(x), when = at(x.min)
    if (HIS(x.kind)) { messages.push({ id: `tm-0a1b2c3d7f${10 + x.n}`, at: when, text, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', req: messages.length + 1, ...(messages.length ? { sameAs: 'tm-0a1b2c3d7f10' } : { asks: 'Plant the beds' }), replies: [] }); continue }
    const under = first ? messages[0]! : messages[messages.length - 1]!
    const reply: Row = { name: `A${x.n}`, id: `rp-0a1b2c3d7e${10 + x.n}`, n: x.n, at: when, filedAt: when, kind: 'answer', from: 'answer', placed: true, text }
    const ask = (id: string) => ({ kind: 'ask', from: 'ask', ask: `${text}?`, askId: id, options: ['One', 'Two'] })
    const kind = !handled(x) ? x.kind : UNREAD(x.kind) ? 'read' : x.kind === 'free' ? 'worded' : DECIDE(x.kind) ? 'picked' : x.kind
    // What the agent says after a question leaves that open beside the card's own.
    const last = !all.some((y) => y.n > x.n && !HIS(y.kind)), now = x.kind === 'asks' || x.kind === 'free' || (x.kind === 'askLater' && last), its = now ? 'ask-now' : `ask-${x.n}`, till = { snoozed: { until: new Date(NOW + 3_600_000).toISOString(), at: at(1) } }
    under.replies.push({ ...reply, ...({
      unread: {}, none: { noAnswer: true }, read: { acted: ACK }, covered: { acted: { how: 'done', at: at(1), in: at(1) } }, told: { kind: 'update', told: true, acted: { how: 'told', at: when } },
      asks: ask(its), free: { ...ask(its), options: undefined }, kept: { ...ask(its), undecided: true, keptOpen: when }, askLater: { ...ask(its), ...(last ? {} : { undecided: true, keptOpen: when }), ...till }, picked: { ...ask(its), acted: { how: 'choice', at: at(x.min - 0.2), ended: true, pick: { label: 'One' } } },
      worded: { ...ask(its), acted: { how: 'reply', at: at(x.min - 0.2), ended: true } }, voided: { ...ask(`ask-${x.n}`), acted: { how: 'legacy', at: at(1) } },
      later: till, handed: { kind: 'update', told: true, acted: { how: 'told', at: when } }, passed: { acted: ACK }, his: {},
    } as Record<Kind, Row>)[kind], ...(x.kind === 'none' ? { noAnswer: true } : {}) })
    if (x.kind === 'handed' || x.kind === 'passed') under.answer = { text, at: when, interim: true, handedTo: ['task-seeds'] }
    if (now && kind === x.kind) Object.assign(top, { state: 'needs', ask: `${text}?`, askId: 'ask-now', needsAt: when, ...(kind === 'free' ? {} : { options: ['One', 'Two'].map((label, i) => ({ id: `o${i}`, label })) }), reply: text, replyAt: when, replyIs: 'reply' })
  }
  const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'working', createdAt: at(900), updatedAt: at(1), entriesRead: { description: at(1) }, messages, ...top }
  return { ...t, status5: status5Of(t as never, NOW) }
}

/** Words that are no answer to his: they only tell how it goes, or answer none of his. */
const NO_ANSWER = (k: Kind) => k === 'told' || k === 'handed' || k === 'none'
const ASKS = (k: Kind) => ['asks', 'free', 'kept', 'picked', 'worded', 'voided', 'askLater'].includes(k)
/** He did nothing with the one at `i`: a question taken back, with no newer one under the same words of his in its place. Its line never says "Acknowledged". */
const untouched = (all: readonly Said[], i: number, first: boolean): boolean => { const next = first ? -1 : all.findIndex((x, j) => j > i && HIS(x.kind)); return all[i]!.kind === 'voided' && !all.slice(i + 1, next < 0 ? all.length : next).some((x) => ASKS(x.kind)) }
/** What the rule says is drawn, in order; `line`: nothing is open (a conversation he has in front of him keeps its name over that line). */
function drawnBy(all: readonly Said[], handled: (x: Said) => boolean = () => false, first = false): string[] | 'line' {
  const unread = (x: Said | undefined) => !!x && UNREAD(x.kind) && !handled(x), asks = (x: Said) => DECIDE(x.kind) && !handled(x)
  // What is filed under the words of his at `i`.
  const under = (i: number) => { if (first) return i ? [] : all.filter((x) => !HIS(x.kind)); const next = all.findIndex((x, j) => j > i && HIS(x.kind)); return all.slice(i + 1, next < 0 ? all.length : next) }
  const listed = new Set(thread(all, handled, first).status5.unanswered as string[] | undefined)
  const alone = (i: number) => listed.has(`tm-0a1b2c3d7f${10 + all[i]!.n}`) && under(i).every((x) => NO_ANSWER(x.kind))
  // The words of his over each thing that waits for him, a decision too: those it is filed under, and those right before it with nothing filed under them.
  const over = new Set(all.flatMap((x, i) => (!unread(x) && !asks(x) ? [] : first ? [0, ...(HIS(all[i - 1]!.kind) ? [i - 1] : [])] : [all.findLastIndex((y, j) => j < i && HIS(y.kind))])))
  const open = all.map((x, i) => (HIS(x.kind) ? alone(i) || over.has(i) : unread(x) || asks(x)))
  if (!open.includes(true)) return 'line'
  const stands = all.map((x, i) => open[i] || OFF(x.kind)), line = stands.indexOf(false)
  // On the lighter card the line stands over all of its Request; on today's, where the first thing in it was said.
  const top = !!flags.threads_light_card && line >= 0
  const word = all.some((x, i) => !stands[i] && untouched(all, i, first)) ? 'Earlier' : 'Acknowledged'
  return [...(top ? [word] : []), ...all.flatMap((x, i) => [...(!top && i === line ? [word] : []), ...(stands[i] ? [`${x.kind} ${x.n}`] : [])])]
}

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
const request = () => host.querySelector<HTMLElement>('li[data-request]')
const press = (what: string) => act(async () => { host.querySelector(what)?.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
/** Each thing drawn in the Request, in the page's order. */
function drawn(all: readonly Said[]): string[] | 'line' {
  const li = request()
  if (!li || li.classList.contains('is-line')) return 'line'
  const parts = [...li.querySelectorAll('[data-testid="org-request-read"], .org-request-response, .org-request-said, .is-decision')].filter((el) => !el.parentElement!.closest('.org-request-response, .is-decision'))
  return parts.map((el) => { if (el.matches('[data-testid="org-request-read"]')) return text(el); const x = all.find((y) => text(el).includes(`w${y.n}x`)); return x ? `${x.kind} ${x.n}` : `? ${text(el)}` })
}
/** A conversation he has in front of him with nothing open: its name, the line, what he put off, and whose result it waits for. */
const besideName = (got: unknown) => !!host.querySelector('[data-testid="thread-time-item"]') && Array.isArray(got) && got.filter((x) => x === 'Acknowledged' || x === 'Earlier').length === 1 && got.every((x) => /^(Acknowledged|Earlier|(later|askLater) \d+|\? Waiting for the result from Seeds)$/.test(x))
const same = (want: unknown, got: unknown) => JSON.stringify(want) === JSON.stringify(got) || (want === 'line' && request() !== null && besideName(got))
/** What holds whatever is drawn: one line at most, a key on all that asks him, nobody waited for twice, WIP over a question of his that waits, and until when over what he put off. */
function wrong(all: readonly Said[], row: Row): string[] {
  const li = request(), out: string[] = []
  if (!li) return out
  const says = text(li.closest('[data-testid="thread-time-item"]') ?? li)
  // The lighter card says it only while nothing in the Request asks him to read or to decide.
  if (row.status5.unanswered?.length && !(flags.threads_light_card && all.some((x) => UNREAD(x.kind) || DECIDE(x.kind))) && !/WIP/.test(says)) out.push('his question waits and nothing says WIP')
  if (all.some((x) => OFF(x.kind)) && !/Snoozed/.test(says)) out.push('nothing says that he put it off')
  if (li.classList.contains('is-line') && all.some((x) => OFF(x.kind)) && says.includes('Acknowledged')) out.push('put off, and the line says Acknowledged')
  if (li.querySelectorAll('[data-testid="org-request-fold"]').length > 1) out.push('more than one line')
  const told = /no reply|no answer|not answered|answered with|waiting for an answer/i.exec(text(li))
  if (told) out.push(`a word on whether it is answered: ${told[0]}`)
  for (const el of li.querySelectorAll('[data-testid="org-request-response"][data-needs-him]')) if (!el.querySelector(':is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-answer-option"])')) out.push(`no key on ${text(el)}`)
  for (const el of li.querySelectorAll('.is-decision')) if (!el.querySelector('[data-testid="org-answer-option"], textarea, [data-testid$="-input"]')) out.push(`no key on ${text(el)}`)
  const tasks = [...li.querySelectorAll('[data-testid="org-thread-entry-handed"]')].flatMap((el) => (el.getAttribute('data-task-ids') ?? '').split(' ').filter(Boolean))
  if (new Set(tasks).size < tasks.length) out.push(`waited for twice: ${tasks.join(', ')}`)
  return out
}

/** A small generator with a seed of its own, so a red mix is the same one tomorrow. */
function seeded(seed: number): () => number { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 } }
const AGENT: Kind[] = ['passed', 'read', 'unread', 'none', 'covered', 'told', 'picked', 'worded', 'voided', 'later', 'handed']
function mixes(count: number): Said[][] {
  const next = seeded(20261230), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
  return Array.from({ length: count }, () => {
    const kinds: Kind[] = ['his'], more = 1 + Math.floor(next() * 8)
    for (let i = 0; i < more; i++) kinds.push(next() < 0.35 ? 'his' : pick(AGENT))
    // The thread asks one decision now; another is kept open beside it.
    if (next() < 0.4) kinds.splice(1 + Math.floor(next() * kinds.length), 0, pick(['asks', 'free', 'askLater']))
    if (next() < 0.2) kinds.splice(1 + Math.floor(next() * kinds.length), 0, 'kept')
    return kinds.map((kind, n) => ({ kind, n, min: 400 - n * 10 }))
  })
}
const named = (all: readonly Said[]) => all.map((x) => x.kind).join(', ')
/** Each kind alone after his words, and each beside one he has not read, before the drawn mixes. */
const EACH = [...AGENT, 'asks' as const, 'free' as const, 'kept' as const, 'askLater' as const].flatMap((k) => [['his', k], ['his', 'his', k], ['his', k, 'his', 'unread'], ['his', 'unread', 'his', k], ['his', k, 'his']] as Kind[][]).concat([['his', 'asks', 'kept'], ['his', 'kept', 'his', 'asks'], ['his', 'kept', 'his', 'unread', 'askLater']]).map((kinds) => kinds.map((kind, n) => ({ kind, n, min: 400 - n * 10 })))
const EXAMPLE: Said[] = (['his', 'read', 'told', 'his', 'read', 'told', 'his', 'unread'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 }))
const ALL = [EXAMPLE, ...EACH, ...mixes(110)]
const LOOKS = [['today\'s look', false], ['the lighter look', true]] as const

describe.each(LOOKS)('%s', (_look, light) => {
  beforeEach(() => { flags.threads_light_card = light })
  /** `open` with the line of what is handled after it: over all of the Request on the lighter card, where it was said on today's. */
  const lined = (open: string[], line: unknown = 'Acknowledged') => (light ? [line, ...open] : [...open, line])
  it.each([['the List', false], ['the List', true], ['By conversation', false]] as const)('a page just loaded, %s, each answer under his first words: %s', async (view, first) => {
    const bad: string[] = []
    for (const all of ALL) {
      const row = thread(all, undefined, first)
      await draw(row, view)
      // A conversation with nothing for him is under the list's own line for those, and one that only waits for its result under WIP; one with anything for him never is.
      if (!request() && !all.some((x) => UNREAD(x.kind) || DECIDE(x.kind))) await press('[data-testid^="thread-time-rest"]')
      const want = drawnBy(all, undefined, first), got = drawn(all), also = wrong(all, row)
      if (!same(want, got) || also.length) bad.push(`${named(all)}\n  want ${want}\n  got  ${got}${also.length ? `\n  ${also.join('; ')}` : ''}`)
      await shut()
    }
    expect(bad, `${bad.length} of ${ALL.length}`).toEqual([])
  }, 120_000)

  it.each(['the List', 'By conversation'] as const)('a page open while things were handled, %s: each stays till its minute is over, and is as on a page just loaded then', async (view) => {
    const bad: string[] = [], done = () => true
    // A decision put aside stays drawn beside the line on a page kept open, and is a line on one just loaded: nothing is hidden, and a kept drawing goes with drawn-open.ts's `runs`.
    for (const all of ALL.filter((x) => x.some((y) => UNREAD(y.kind) || DECIDE(y.kind)) && !(view === 'the List' && x.some((y) => y.kind === 'askLater')))) {
      await draw(thread(all), view)
      const before = drawn(all)
      // The first of what he has open is handled, then all of it.
      const one = all.find((x) => UNREAD(x.kind) || DECIDE(x.kind))!
      for (const [how, handled] of [['one', (x: Said) => x === one], ['all', done]] as const) {
        await draw(thread(all, handled), view)
        const stood = drawn(all)
        if (JSON.stringify(stood) !== JSON.stringify(before)) bad.push(`${named(all)}, ${how} handled\n  stood ${before}\n  got   ${stood}`)
      }
      await act(async () => { noteReleased([ID]) })
      // His answer to a decision puts the card back to work, and the server lists again what it held answered by that decision: a sentence of his that waits
      // was in the line as he looked, and comes out of it as what he handled goes in.
      const want = drawnBy(all, done), got = drawn(all), also = wrong(all, thread(all, done))
      if (!same(want, got) || also.length) bad.push(`${named(all)}, after its minute\n  want ${want}\n  got  ${got}${also.length ? `\n  ${also.join('; ')}` : ''}`)
      await shut()
    }
    expect(bad, `${bad.length}`).toEqual([])
  }, 120_000)

  it.each((['the List', 'By conversation'] as const).flatMap((view) => (['his Hide all', 'its minute'] as const).map((end) => [view, end] as const)))('a sentence nobody answered, between others, is never in the line once the decision after it is handled: %s, after %s', async (view, end) => {
    const all: Said[] = (['his', 'read', 'his', 'his', 'read', 'asks'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), done = () => true
    await draw(thread(all), view)
    expect(drawn(all), 'while the decision waits, which stands under his last words').toEqual(['Acknowledged', 'his 3', 'asks 5'])
    await draw(thread(all, done), view)
    expect(drawn(all), 'nothing moves as he answers').toEqual(['Acknowledged', 'his 3', 'asks 5'])
    await act(async () => { if (end === 'his Hide all') hideAll(); else noteReleased([ID]) })
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2'])
    await shut()
    await draw(thread(all, done), view)
    // By conversation what only waits for the agent is under the list's own line for that.
    if (!request()) await press('[data-testid^="thread-time-rest"]')
    expect(drawn(all), 'as on a page just loaded').toEqual(['Acknowledged', 'his 2'])
  })

  it.each(['the List', 'By conversation'] as const)('the same where the server says that it waits only after his Hide all: %s', async (view) => {
    const all: Said[] = (['his', 'read', 'his', 'his', 'read', 'asks'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), done = () => true, listed = thread(all, done)
    const { unanswered, ...rest } = listed.status5 as Row
    expect(unanswered, 'the server lists it').toEqual(['tm-0a1b2c3d7f12'])
    await draw(thread(all), view)
    await draw({ ...listed, status5: rest }, view)
    // What the key does (stay-clear-all.ts), which the page has for the press that answered.
    await act(async () => { noteCleared([ID], [ID], []); foldAll() })
    await draw(listed, view)
    if (!request()) await press('[data-testid^="thread-time-rest"]')
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2'])
  })

  it.each((['the List', 'By conversation'] as const).flatMap((view) => (['before', 'after'] as const).map((when) => [view, when] as const)))('he picks, and his Hide all takes the decision and leaves the sentence nobody answered: %s, the server says so %s it', async (view, when) => {
    const all: Said[] = (['his', 'read', 'his', 'his', 'read', 'asks'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), chosen = thread(all, () => true)
    await draw(thread(all), view)
    expect(drawn(all), 'while the decision waits').toEqual(['Acknowledged', 'his 3', 'asks 5'])
    await press('[data-testid="org-answer-option"]')
    const { unanswered: _, ...rest } = chosen.status5 as Row
    await draw(when === 'before' ? chosen : { ...chosen, status5: rest }, view)
    expect(drawn(all), 'nothing moves at his pick').toEqual(['Acknowledged', 'his 3', 'asks 5'])
    await act(async () => { hideAll() })
    await draw(chosen, view)
    // By conversation what only waits for the agent may be under the list's own line for that.
    if (!request()) await press('[data-testid^="thread-time-rest"]')
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2'])
  })

  it.each(['the List', 'By conversation'] as const)('his sentence stands over a decision that waits, with an answer to it he has read between them: %s', async (view) => {
    const all: Said[] = (['his', 'read', 'asks'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 }))
    await draw(thread(all), view)
    expect(drawn(all), text(host)).toEqual(light ? ['Acknowledged', 'his 0', 'asks 2'] : ['his 0', 'Acknowledged', 'asks 2'])
  })
  it('the same, the decision kept with no message of his', async () => {
    const said = (['his', 'read'] as Kind[]).map((kind, n) => ({ kind, n, min: 340 - n * 10 })), options = [{ value: 'o0', label: 'One' }, { value: 'o1', label: 'Two' }]
    const opened = openChoiceThread({ version: 1, taskId: 'node-beds', threads: [] } as never, { choice: { board: 'node-beds', id: 'leeks', title: 'Leeks w9x?', options }, by: 'node-beds' as never, at: at(300) })
    const row = { ...opened.file.threads[0]!, id: ID, title: 'Beds by the wall', messages: thread(said).messages } as Row
    await draw({ ...row, status5: status5Of(row as never, NOW) }, 'the List')
    const shown = text(host)
    expect([shown.includes('Dig w0x'), shown.includes('Dug w1x'), shown.indexOf('Dig w0x') < shown.indexOf('Leeks w9x?')], shown).toEqual([true, false, true])
  })

  it('a card folded to one line, opened with its Show: the sentence nobody answered is in sight', async () => {
    folds = true
    flags.threads_fold_by_state = true
    const all: Said[] = (['his', 'read', 'his', 'his', 'read', 'asks'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), row = thread(all, () => true)
    await draw({ ...row, title: 'Beds by the wall' }, 'the List')
    // A lighter card that waits for the agent is not folded: it stands with its Requests.
    expect(!!host.querySelector('[data-testid="org-thread-show"]'), 'folded').toBe(!light)
    if (!light) await press('[data-testid="org-thread-show"]')
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2'])
  })

  it('his Hide all puts it in the line at once', async () => {
    await draw(thread(EXAMPLE), 'the List')
    const more: Said[] = [...EXAMPLE, { kind: 'unread', n: 8, min: 300 }]
    await draw(thread(more), 'the List')
    await draw(thread(more, (x) => x.n === 7), 'the List')
    expect(drawn(more)).toContain('unread 7')
    await act(async () => { hideAll() })
    expect(drawn(more), 'his words stand over the one still to read under them').toEqual(['Acknowledged', 'his 6', 'unread 8'])
  })

  it('what he opened with the line stays open till he shuts it, though something new is said', async () => {
    const more: Said[] = [...EXAMPLE, { kind: 'told', n: 8, min: 300 }, { kind: 'unread', n: 9, min: 290 }], open = () => press('[data-testid="org-request-read"]')
    await draw(thread(EXAMPLE), 'the List')
    await open()
    const all = (of: readonly Said[]) => of.map((x) => `${x.kind} ${x.n}`)
    expect(drawn(EXAMPLE)).toEqual(['AcknowledgedCollapse', ...all(EXAMPLE)])
    await draw(thread(more), 'the List')
    expect(drawn(more), 'each where it was said').toEqual(['AcknowledgedCollapse', ...all(more)])
    await open()
    expect(drawn(more)).toEqual(['Acknowledged', 'his 6', 'unread 7', 'unread 9'])
  })

  // The line of what he is through with came over the message he had marked unread, and took it down 49 px under his pointer.
  it('a Request he opened from its line stays whole as a message in it asks him again: no line comes over it, till he folds it', async () => {
    const quiet: Said[] = (['his', 'read', 'read'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), again: Said[] = quiet.map((x) => (x.n === 2 ? { ...x, kind: 'unread' } : x))
    await draw(thread(quiet), 'the List')
    expect(drawn(quiet)).toBe('line')
    await press(light ? '[data-testid="org-thread-handled"]' : '[data-testid="org-thread-box-line"]')
    const all = (of: readonly Said[]) => of.map((x) => `${x.kind} ${x.n}`)
    expect(drawn(quiet), 'opened').toEqual(all(quiet))
    await draw(thread(again), 'the List')
    expect(drawn(again), 'nothing came between').toEqual(all(again))
    if (light) return
    await press('[data-testid="org-request-all"]')
    expect(drawn(again), 'folded by him').toEqual(['his 0', 'Acknowledged', 'unread 2'])
    await press('[data-testid="org-request-read"]')
    expect(drawn(again), 'his line stays where he pressed it').toEqual(['his 0', 'AcknowledgedCollapse', 'read 1', 'unread 2'])
  })

  it('the line he opened stays where it stands as what it held asks him again, one and then all of it, till he folds it', async () => {
    const some: Said[] = (['his', 'read', 'read', 'unread'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), again = (...ns: number[]): Said[] => some.map((x) => (ns.includes(x.n) ? { ...x, kind: 'unread' } : x))
    await draw(thread(some), 'the List')
    await press('[data-testid="org-request-read"]')
    for (const now of [some, again(1), again(1, 2)]) {
      await draw(thread(now), 'the List')
      expect(drawn(now)).toEqual([...lined(['his 0'], 'AcknowledgedCollapse') as string[], ...now.slice(1).map((x) => `${x.kind} ${x.n}`)])
    }
    await press('[data-testid="org-request-read"]')
    expect(drawn(again(1, 2)), 'folded, there is nothing for a line to hold').toEqual(['his 0', 'unread 1', 'unread 2', 'unread 3'])
  })

  it('one he reads as its minute ends goes in the line once he has scrolled on', async () => {
    const more: Said[] = [...EXAMPLE, { kind: 'unread', n: 8, min: 300 }]
    let reads = 'w7x'
    layout = (el) => (el.hasAttribute('data-pane') ? { top: 0, bottom: 100 } : el.textContent!.includes(reads) && el.matches('.org-request-response') ? { top: 40, bottom: 60 } : { top: 200, bottom: 220 })
    await draw(thread(more), 'the List')
    Object.defineProperty(host.querySelector('[data-pane]')!, 'clientHeight', { value: 100 })
    await draw(thread(more, (x) => x.n === 7), 'the List')
    await act(async () => { noteReleased([ID]) })
    expect(drawn(more), 'he reads it').toEqual(['Acknowledged', 'his 6', 'unread 7', 'unread 8'])
    reads = 'w8x'
    await act(async () => { document.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('scroll')); await new Promise((r) => { setTimeout(r, 0) }) })
    expect(drawn(more), 'his words stand over the one still to read under them').toEqual(['Acknowledged', 'his 6', 'unread 8'])
  })

  it('words of his he reads as the minute of the answer under them ends keep both, till he has scrolled on', async () => {
    const more: Said[] = [...EXAMPLE, { kind: 'unread', n: 8, min: 300 }]
    let reads = 'w6x'
    layout = (el) => (el.hasAttribute('data-pane') ? { top: 0, bottom: 100 } : el.textContent!.includes(reads) && el.matches('.org-request-said, .org-request-response') ? { top: 40, bottom: 60 } : { top: 200, bottom: 220 })
    await draw(thread(more), 'the List')
    Object.defineProperty(host.querySelector('[data-pane]')!, 'clientHeight', { value: 100 })
    await draw(thread(more, (x) => x.n === 7), 'the List')
    await act(async () => { noteReleased([ID]) })
    expect(drawn(more), 'he reads his own words').toEqual(['Acknowledged', 'his 6', 'unread 7', 'unread 8'])
    reads = 'w8x'
    await act(async () => { document.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('scroll')); await new Promise((r) => { setTimeout(r, 0) }) })
    expect(drawn(more), 'his words stand over the one still to read under them').toEqual(['Acknowledged', 'his 6', 'unread 8'])
  })

  it.each([['an answer', 'later'], ['a decision', 'askLater']] as const)('put off, %s with nothing else open is a line of its own Request that says until when, beside others he is through with', async (_what, kind) => {
    const all = (['his', 'read', 'his', kind] as Kind[]).map((k, n) => ({ kind: k, n, min: 400 - n * 10 }))
    await draw(thread(all), 'the List')
    expect(drawn(all)).toBe('line')
    expect(text(request()!)).toMatch(/^Request 1 Plant the beds.*until/)
    expect(text(host)).not.toContain('Acknowledged')
  })

  it('a question of his that waits over an answer he has not read: the Request says both, once each; on the lighter card the answer says it by its dot', async () => {
    const all = (['his', 'his', 'none'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), row = thread(all)
    expect(row.status5.unanswered).toHaveLength(2)
    await draw(row, 'the List')
    expect(drawn(all)).toEqual(['his 0', 'his 1', 'none 2'])
    const title = text(request()!.querySelector('.org-request-title')!)
    if (light) { expect(title).toBe('Plant the beds'); expect(request()!.querySelectorAll('[data-needs-him]')).toHaveLength(1); return }
    expect(title.match(/WIP/g), title).toHaveLength(1)
    expect(title).toMatch(/Needs you\s*WIP$/)
  })

  it('his words stand open till an answer of their own stands under them, or one in another names them', async () => {
    const his = (n: number, min: number, more: Row) => ({ id: `tm-0a1b2c3d7f${10 + n}`, at: at(min), text: `Dig w${n}x`, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', req: n + 1, ...more })
    const dug = (n: number, min: number, more: Row = {}) => ({ name: `A${n}`, id: `rp-0a1b2c3d7e${10 + n}`, n, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text: `Dug w${n}x`, acted: ACK, ...more })
    const row = (more: Row = {}, first: Row[] = []) => { const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'working', createdAt: at(900), updatedAt: at(1), messages: [his(0, 90, { asks: 'Plant the beds', replies: first }), his(1, 80, { asks: 'Mend the fence', replies: [dug(5, 70, more)] })] }; return { ...t, status5: status5Of(t as never, NOW) } }
    const one = () => host.querySelector<HTMLElement>('[data-request="tm-0a1b2c3d7f10"]')
    await draw(row(), 'the List')
    expect([text(one()!).includes('Dig w0x'), text(one()!).match(/WIP/g)?.length], text(host)).toEqual([true, 1])
    await shut()
    // Words that only tell how it goes are no answer.
    await draw(row({}, [dug(6, 85, { kind: 'update', told: true, acted: { how: 'told', at: at(85) } })]), 'the List')
    expect([one()!.classList.contains('is-line'), text(one()!).includes('Dig w0x'), /WIP/.test(text(one()!))], text(host)).toEqual([false, true, true])
    await shut()
    await draw(row({ for: [1] }), 'the List')
    // A lighter card with nothing else on it has its line of what is handled open, each Request in it whole.
    expect(one() ? text(one()!) : '').not.toMatch(light ? /WIP/ : /w0x|WIP/)
  })

  it.each((['the List', 'By conversation'] as const).flatMap((view) => ([['choice', 0], ['choice', 1], ['reply', 0], ['reply', 1]] as const).map(([how, first]) => [view, how, first] as const)))('of three questions the last one waiting stays in the Request it was asked in, with its words and its choices, as the two of another Request are answered: %s, by %s, number %s first', async (view, how, first) => {
    const asked = (n: number, min: number, over: boolean, now: boolean) => ({ name: `A${n}`, id: `rp-0a1b2c3d7e${10 + n}`, n, at: at(min), filedAt: at(min), kind: 'ask', from: 'ask', placed: true, text: `Words w${n}x.`, ask: `Question q${n}x?`, askId: `ask-${n}`, options: ['One', 'Two'], ...(over ? { acted: { how, at: at(5), ended: true, ...(how === 'choice' ? { pick: { label: 'One' } } : {}) } } : now ? {} : { undecided: true, keptOpen: at(min) }) })
    // The card has been waiting on him since the first of them, whichever it asks now.
    const row = (done: readonly number[]) => {
      const now = [0, 1, 2].find((n) => !done.includes(n))!, his = (n: number, min: number, asks: string, replies: Row[]) => ({ id: `tm-0a1b2c3d7f${10 + n}`, at: at(min), text: `Dig w${5 + n}x`, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', req: n + 1, asks, replies })
      const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'needs', createdAt: at(900), updatedAt: at(1), messages: [his(0, 100, 'Plant the beds', [asked(0, 95, done.includes(0), now === 0), asked(1, 90, done.includes(1), now === 1)]), his(1, 80, 'Mend the fence', [asked(2, 70, false, now === 2)])], ask: `Question q${now}x?`, askId: `ask-${now}`, needsAt: at(95), options: ['One', 'Two'].map((label, i) => ({ id: `o${i}`, label })), reply: `Words w${now}x.`, replyAt: at(95), replyIs: 'reply' }
      return { ...t, status5: status5Of(t as never, NOW) }
    }
    // The one it asks now is a box of its own there, one kept open beside it a message with choices.
    const third = () => [...host.querySelectorAll('li[data-request] :is(.is-decision, .org-request-response)')].filter((el) => !el.parentElement!.closest('.is-decision, .org-request-response') && text(el).includes('q2x')).map((el) => [el.closest('li[data-request]')!.getAttribute('data-request'), text(el).includes('w2x'), el.querySelectorAll('[data-testid="org-answer-option"]').length])
    const its = [['tm-0a1b2c3d7f11', true, 2]]
    await draw(row([]), view)
    expect(third(), text(host)).toEqual(its)
    for (const done of [[first], [0, 1]]) { await draw(row(done), view); expect(third(), `${done.length} answered: ${text(host)}`).toEqual(its) }
    await shut()
    await draw(row([0, 1]), view)
    expect(third(), `loaded again: ${text(host)}`).toEqual(its)
  })

  // No agent has titled what he asked, so the card has no Request and no name to say it beside; its head says "Needs you" once there is anything to read.
  it('on a card with no Request, a question of his that waits says WIP once under its own words, beside words he has not read', async () => {
    const his = (n: number, min: number, replies: Row[]) => ({ id: `tm-0a1b2c3d7f${10 + n}`, at: at(min), text: `Dig w${n}x`, via: 'chat', by: 'human', ownAnswer: true, readsNothing: true, round: 'A', req: n + 1, replies })
    const t: Row = { id: ID, title: 'Beds by the wall', titled: true, state: 'answered', createdAt: at(900), updatedAt: at(1), messages: [his(0, 90, [{ name: 'A1', id: 'rp-0a1b2c3d7e11', n: 1, at: at(80), filedAt: at(80), kind: 'answer', from: 'answer', placed: true, text: 'Fresh w5x' }]), his(1, 70, []), his(2, 60, [])] }
    const row = { ...t, status5: status5Of(t as never, NOW) }
    expect(row.status5.unanswered).toHaveLength(2)
    await draw(row, 'the List')
    const items = [...host.querySelectorAll<HTMLElement>('li[data-request]')].map(text)
    expect(items.filter((x) => /Dig w0x/.test(x)).map((x) => /WIP/.test(x)), text(host)).toEqual([false])
    for (const n of [1, 2]) expect(items.filter((x) => x.includes(`Dig w${n}x`)).map((x) => x.match(/WIP/g)?.length), text(host)).toEqual([1])
  })

  it('something new on a thread that is closed stands open, and nothing is said to be still to come', async () => {
    const all = (['his', 'read', 'his', 'read', 'unread'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), t = { ...thread(all), state: 'answered', closed: { how: 'acked', by: 'human', at: at(365) } } as Row
    await draw({ ...t, status5: status5Of(t as never, NOW) }, 'the List')
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2', 'unread 4'])
    expect(text(host)).not.toContain('WIP')
  })

  // A letter's question and a Board's are kept on the thread itself, with no reply that asks them.
  it.each([['a letter that asks him', 'letter'], ['a choice on a Board', 'choice']] as const)('%s stands open with its choices, and his words before and after it follow the same rule', async (_what, item) => {
    const OPTIONS = [{ id: 'o0', label: 'One' }, { id: 'o1', label: 'Two' }], none = { version: 1, taskId: 'node-beds', threads: [] } as never
    const opened = item === 'letter' ? openLetterThread(none, { letter: { id: 'lt-00000000-0000-4000-8000-000000000001', task: 'node-beds', subject: 'Leeks w9x?', detail: 'Leeks w9x take less room.', preview: 'Leeks w9x take less room.', options: OPTIONS as never, createdAt: NOW - 390 * 60_000 }, by: 'node-beds' as never, at: at(390) })
      : openChoiceThread(none, { choice: { board: 'node-beds', id: 'leeks', title: 'Leeks w9x?', options: OPTIONS.map((o) => ({ value: o.id, label: o.label })) }, by: 'node-beds' as never, at: at(390) })
    const said = (['his', 'read', 'his', 'unread'] as Kind[]).map((kind, n) => ({ kind, n, min: 340 - n * 10 })), row = { ...opened.file.threads[0]!, id: ID, title: 'Beds by the wall', messages: thread(said).messages } as Row
    await draw({ ...row, status5: status5Of(row as never, NOW) }, 'the List')
    expect([...host.querySelectorAll('.is-decision')].map((x) => text(x).includes('Leeks w9x?')), text(host)).toEqual([true])
    // A letter's own buttons are read from the letter itself, which no page here has.
    if (item === 'choice') expect([...host.querySelectorAll('.is-decision [data-testid="org-answer-option"]')].map(text), text(host)).toEqual([expect.stringContaining('One'), expect.stringContaining('Two')])
    expect(host.querySelectorAll('[data-testid="org-request-read"]'), text(host)).toHaveLength(1)
    for (const [words, stands] of [['w0x', false], ['w1x', false], ['w2x', true], ['w3x', true]] as const) expect(text(host).includes(words), `${words}: ${text(host)}`).toBe(stands)
  })

  it('a thread the server says no status of is drawn by the same rule', async () => {
    const bad: string[] = []
    for (const all of [EXAMPLE, ...[['his', 'read', 'his', 'read'], ['his', 'unread', 'unread'], ['his', 'read', 'his']].map((kinds) => kinds.map((kind, n) => ({ kind: kind as Kind, n, min: 400 - n * 10 })))]) {
      // As a server that keeps no status has it: an answer beside his message, read or not by the mark on it.
      const { status5: _none, ...row } = thread(all), of = all.filter((x) => !HIS(x.kind))
      const plain = { ...row, messages: row.messages.map((m: Row) => { const last = m.replies.at(-1), is = of.find((x) => say(x) === last?.text); return last ? { ...m, answer: { text: last.text, at: last.at }, ...(is && UNREAD(is.kind) ? {} : { readAt: at(1) }) } : m }) }
      await draw(plain, 'the List')
      if (!same(drawnBy(all), drawn(all), all)) bad.push(`${named(all)}\n  want ${drawnBy(all)}\n  got  ${drawn(all)}`)
      await shut()
    }
    expect(bad).toEqual([])
  })

  /** He types on in the field of `draft`: a field tells what comes into it while it is drawn, and nothing of words it is drawn with. */
  const write = async (row: Row, view: View, draft: string) => {
    writeDraft(draft, 'And')
    await draw({ ...row }, view)
    const its = () => host.querySelector<HTMLTextAreaElement>(`textarea[data-draft-key="${draft}"]`)
    if (!its()) await press('li[data-request] [data-testid="org-thread-box-reply"]')
    const field = its()!
    let proto: object | null = Object.getPrototypeOf(field), set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
    while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
    await act(async () => { set!.call(field, 'And the far bed?'); field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true })) })
    writeDraft(draft, 'And the far bed?')
    await draw({ ...row }, view)
  }
  /** He begins words in the field of `draft` while the last answer, unread yet, stands over it, and leaves. */
  const begin = async (all: readonly Said[], view: View, draft: string) => {
    await write(thread(all.map((x, i) => (i === all.length - 1 && x.kind === 'read' ? { ...x, kind: 'unread' as const } : x))), view, draft)
    await shut()
  }
  it('words of his that did not go keep their Request open, in the field he wrote them in, with the answer he was writing on over it', async () => {
    const all = (['his', 'read', 'his', 'read'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 })), draft = boxReplyDraftKey(ID, 'tm-0a1b2c3d7f12')
    await begin(all, 'the List', draft)
    sayNotSent(draft, ID, 'Not sent. Your words are still here.')
    await draw(thread(all), 'the List')
    expect(drawn(all), text(host)).toEqual(['Acknowledged', 'his 2', 'read 3'])
    expect(request()!.querySelectorAll('textarea, [data-testid$="-input"]').length, text(host)).toBeGreaterThan(0)
  })

  // Words he has not sent, in each field of a Request: what they are on is never in the line, and the field never leaves (unsent-in.ts).
  const kinds = (of: string): Said[] => of.split(' ').map((kind, n) => ({ kind: kind as Kind, n, min: 400 - n * 10 }))
  const question = (row: Row, n?: number) => { const t = row as never, m = row.messages.find((x: Row) => x.replies.some((r: Row) => r.askId === `ask-${n}`)); return decisionDraftKey(ID, decisionOf(n === undefined ? asAsked(t) : askedAs(t, m.replies.find((r: Row) => r.askId === `ask-${n}`), m.id))) }
  /** The Reply of the first answer under message `i` of `row`. */
  const ownReply = (row: Row, i: number) => { const m = row.messages[i]; return answerDraftKey(ID, { key: m.id, at: '' }, m.replies[0]) }
  const FIELDS: Array<{ field: string; said: Said[]; key: (row: Row, all: Said[]) => string; keeps: string[]; only?: 'lighter' }> = [
    { field: 'the Request\'s own', said: kinds('his read his read'), key: () => boxReplyDraftKey(ID, 'tm-0a1b2c3d7f12'), keeps: ['his 2', 'read 3'] },
    { field: 'the Request\'s own, begun on an earlier message', said: kinds('his read his read'), key: () => boxReplyDraftKey(ID, 'tm-0a1b2c3d7f10'), keeps: ['his 2', 'read 3'] },
    { field: 'an answer\'s own', said: kinds('his read his read'), key: (row) => ownReply(row, 0), keeps: ['his 0', 'read 1'], only: 'lighter' },
    { field: 'a decision\'s, put off', said: kinds('his read askLater'), key: (row) => question(row), keeps: ['askLater 2'] },
    { field: 'a decision\'s, kept open and put off', said: kinds('his askLater his read'), key: (row) => question(row, 1), keeps: ['askLater 1'] },
    { field: 'a decision\'s that waits', said: kinds('his read asks'), key: (row) => question(row), keeps: ['asks 2'] },
  ]
  const ENDS: Array<[string, () => void]> = [['his Hide all', () => { hideAll() }], ['a minute that ends', () => noteReleased([ID])], ['a press that folds every line', () => { noteCleared([ID], [ID], []); foldAll() }]]
  const fieldsOf = (draft: string) => host.querySelectorAll(`textarea[data-draft-key="${draft}"]`).length
  it.each(FIELDS.filter((x) => light || !x.only).flatMap((x) => (['the List', 'By conversation'] as const).map((view) => [x.field, view, x] as const)))('words not sent in %s field stay with what they are on, %s', async (_field, view, { said, key, keeps }) => {
    const row = thread(said), draft = key(row, said)
    for (const [what, end] of [['the page just loaded', () => {}] as (typeof ENDS)[number], ...ENDS]) {
      await begin(said, view, draft)
      await draw(row, view)
      await act(async () => { end() })
      const got = drawn(said)
      expect(keeps.filter((x) => !got.includes(x)), `${what}: ${got}\n${text(host)}`).toEqual([])
      expect([fieldsOf(draft), readDraft(draft)], `${what}: his words, once`).toEqual([1, 'And the far bed?'])
      // All else of it is in its line: nothing is left for a Hide all to fold, so the card he writes in is not in its count (stay-clear-all.ts).
      expect([...host.querySelectorAll('[data-done-open], [data-done-in]')].map((x) => text(x as HTMLElement).slice(0, 80)), `${what}: nothing of it folds at a Hide all`).toEqual([])
      await shut()
      localStorage.clear()
    }
  })

  it('an answer he is writing on as it is handled stays past its minute, and goes a minute after his words are gone', async () => {
    const said = kinds('his unread his unread'), done = (n: number) => thread(said, (x) => x.n >= n), draft = light ? ownReply(thread(said), 1) : boxReplyDraftKey(ID, 'tm-0a1b2c3d7f12')
    await draw(done(9), 'the List')
    await act(async () => { writeDraft(draft, 'And the far bed?') })
    await draw(done(3), 'the List')
    await act(async () => { noteReleased([ID]) })
    expect(drawn(said), 'his words are there').toEqual(['his 0', 'unread 1', 'his 2', 'unread 3'])
    await act(async () => { writeDraft(draft, '') })
    await draw({ ...done(3) }, 'the List')
    expect(drawn(said), 'nothing moves as they go').toEqual(['his 0', 'unread 1', 'his 2', 'unread 3'])
    await act(async () => { noteReleased([ID]) })
    expect(drawn(said)).toEqual(lined(['his 0', 'unread 1']))
  })

  it('what is in the line stays there as he begins words in the Request\'s field', async () => {
    const said = kinds('his unread his read')
    await draw(thread(said), 'the List')
    const was = drawn(said)
    await act(async () => { writeDraft(boxReplyDraftKey(ID, 'tm-0a1b2c3d7f12'), 'And the far bed?') })
    await draw({ ...thread(said) }, 'the List')
    expect(drawn(said)).toEqual(was)
  })

  // What he was writing on is known after the card is drawn anew (another view, another task, a reload) by what is kept beside his words alone.
  const own = boxReplyDraftKey(ID, 'tm-0a1b2c3d7f12')
  it.each(['the List', 'By conversation'] as const)('what was in the line as he began words stays in it, drawn anew and after his Hide all: %s', async (view) => {
    const said = kinds('his unread his read')
    await draw(thread(said), view)
    const was = drawn(said)
    expect(was).toEqual(lined(['his 0', 'unread 1']))
    await write(thread(said), view, own)
    await shut()
    await draw(thread(said), view)
    expect([drawn(said), fieldsOf(own)], 'drawn anew').toEqual([was, 1])
    await act(async () => { hideAll() })
    expect([drawn(said), fieldsOf(own)], 'Hide all').toEqual([was, 1])
    await shut()
    await draw(thread(said), view)
    expect([drawn(said), fieldsOf(own)], 'drawn anew once more').toEqual([was, 1])
  })

  it.each(['the List', 'By conversation'] as const)('words kept with nothing on what they were written on open nothing: %s', async (view) => {
    const said = kinds('his unread his read')
    writeDraft(own, 'And the far bed?')
    await draw(thread(said), view)
    expect([drawn(said), fieldsOf(own)]).toEqual([lined(['his 0', 'unread 1']), 1])
  })

  it.each(['the List', 'By conversation'] as const)('what stood open as he began words stands again with them, drawn anew, though he acknowledged it since and another came: %s', async (view) => {
    const said = kinds('his read his unread'), more = [...said, ...kinds('his read his read his unread').slice(4).map((x) => ({ ...x, kind: x.n === 4 ? 'his' as const : 'unread' as const }))], read = (x: Said) => x.n === 3
    await draw(thread(said), view)
    await write(thread(said), view, own)
    await draw(thread(said, read), view)
    await shut()
    await draw(thread(said, read), view)
    expect(drawn(said)).toEqual(['Acknowledged', 'his 2', 'unread 3'])
    await draw(thread(more, read), view)
    await act(async () => { noteReleased([ID]) })
    expect(drawn(more), 'one more came').toEqual(['Acknowledged', 'his 2', 'unread 3', 'his 4', 'unread 5'])
    await shut()
    await draw(thread(more, read), view)
    expect(drawn(more), 'one more came, drawn anew').toEqual(['Acknowledged', 'his 2', 'unread 3', 'his 4', 'unread 5'])
    await act(async () => { writeDraft(own, '') })
    await shut()
    await draw(thread(more, read), view)
    expect(drawn(more), 'his words are gone').toEqual(['Acknowledged', 'his 4', 'unread 5'])
  })

  it('what he read in the line he opened as he began words: nothing moves as he types, and it stands with them drawn anew', async () => {
    const said = kinds('his unread his read')
    await draw(thread(said), 'the List')
    await press('li[data-request] [data-testid="org-request-read"]')
    const open = drawn(said)
    expect(open).toEqual([...lined(['his 0', 'unread 1'], expect.stringMatching(/^Acknowledged/)), 'his 2', 'read 3'])
    await write(thread(said), 'the List', own)
    expect(drawn(said), 'as he types').toEqual(open)
    await shut()
    await draw(thread(said), 'the List')
    expect(drawn(said), 'drawn anew').toEqual(['his 0', 'unread 1', 'his 2', 'read 3'])
  })

  it('a Request whose result is still to come is one line that says WIP', async () => {
    const all = (['his', 'passed', 'his', 'read'] as Kind[]).map((kind, n) => ({ kind, n, min: 400 - n * 10 }))
    await draw(thread(all), 'the List')
    expect(drawn(all)).toBe('line')
    expect(text(request()!)).toMatch(/^Request 1 Plant the beds\s*WIP( · .*)?$/)
    expect(text(request()!)).not.toMatch(/Acknowledged|No reply/)
  })
})

it('answers with no status in a box that says it is unread are his to read, each of them; read, or with no record, they are not', () => {
  const asks = (own: boolean, unread: boolean, each: Row = {}) => asksOf({ key: 'b', b: { ack: null, ...(unread ? { unread: true } : {}) }, p: { text: 'The bed is dug.', at: at(9) }, own, each: { acks: [], ...each } } as never, null)
  expect([asks(true, true), asks(false, true)], 'the newest, and the ones before it').toEqual([true, true])
  expect([asks(true, false), asks(false, false), asks(false, true, { unkept: true }), asks(false, true, { status: 'acknowledged' })]).toEqual([false, false, false, false])
})
