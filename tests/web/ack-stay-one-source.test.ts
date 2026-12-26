/**
 * Every part of a list's card that reads the greyed set reads the one source its data-ack-stay reads:
 * the list's store (web/src/components/org/ack-stay-store.tsx). The store is told a new set in the
 * layout phase of the commit after the list's own (AckStayContext); a part reading the context draws
 * one commit before the card's grey. 2026-12-17: the card's stay label read the context, so for one
 * commit its 42 px slot stood in the card's flow while the card had no data-ack-stay (its absolute
 * place in thread-ack-stay.css hangs on it); the scroll keeper read the 50 px taller card and the
 * Threads list scrolled 50 px at his press (thread-list-every-press-stays.spec.ts "view": 50).
 *
 * Four guards:
 * 1. a press through the real list hook (useAckStay provide): no commit draws the label or a grey
 *    hook's answer without the card's data-ack-stay, nor the other way round;
 * 2. a press on one card draws none of another card's readers (each reads its own part of the set:
 *    ack-stay-store.tsx useAckStaysFor, useAckStaysOf; 2026-12-17 review: a whole-set door drew them all);
 * 3. each card reader, drawn with the context and the store telling different sets, draws what the
 *    store tells (so it reads no other source than data-ack-stay);
 * 4. read from the source (TypeScript's parser): AckStayContext is read only in the list-level
 *    functions named here, no JSX prop carries the list's set into a card (2026-12-17 review: the
 *    fold's foldPlace.approval came from the list's `greyed`, a commit before the card's grey), and
 *    only the store's own hooks read the store.
 * Invented garden data.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { Profiler, createElement as h, act, memo } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const FLAGS: Record<string, boolean> = { threads_ack_stays: true, threads_one_card: true, threads_compact: true }
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => FLAGS, useExperimental: (id: string) => !!FLAGS[id], experimentalOn: () => false }))
// A popped card draws through the socket, the session stores and markdown: each a no-op here (as tests/web/thread-compact-render.test.ts).
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: (t: string) => `<p>${String(t ?? '')}</p>`, renderMarkdown: (t: string) => `<p>${String(t ?? '')}</p>` }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
/** One approval the tomato card's work waits on (ThreadApprovals reads the approvals store). */
const APPROVAL = { id: 'ap-tomato00001', what: 'Water the tomato bed', digest: 'd-tomato', mode: 'once', requester: { host: 'garden-host', taskId: 'task-tomato01' }, createdAt: '2026-12-17T08:58:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' }
vi.mock('../../web/src/components/approvals/approvals-store', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const s = { items: new Map([[APPROVAL.id, APPROVAL]]), busy: {}, done: {}, errors: {}, openId: null, stoppedAsking: null, stoppingId: null, listed: true }
  return { ...real, useApprovals: () => s }
})

const { AckStayContext, useAckStay, useCardGreyed, useChoiceHeld } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext, useAckStayAttrs, useAckStaysFor } = await import('../../web/src/components/org/ack-stay-store')
const { CardAckAll } = await import('../../web/src/components/org/CardAckAll')
const { ThreadOptions } = await import('../../web/src/components/org/OrgInlineAnswer')
const { ThreadApprovals } = await import('../../web/src/components/approvals/ThreadApprovals')
const { PoppedThreadCard } = await import('../../web/src/components/org/PoppedThreadCard')
const { useThreadCompact } = await import('../../web/src/components/org/useThreadCompact')
const { boxesOfCard } = await import('../../web/src/components/org/thread-card-boxes-model')
const { cardView, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
const { setReplyTag } = await import('../../src/core/org/reply-card-switch')
const { setOneMatter } = await import('../../src/core/org/one-matter-switch')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { useRef } = await import('../../web/node_modules/react/index.js')
const { CardStayLabel, CardStayTools, DecisionStayLabel, FoldStayHead, useBoxStay } = await import('../../web/src/components/org/stay-label')
const { HeldField } = await import('../../web/src/components/org/stay-said')
const { ThreadState } = await import('../../web/src/components/org/ThreadState')
const { NO_STAYS, boxPressAnswered, stayAcked, stayApproved, stayBoxes, stayChose, stayLastBox } = await import('../../web/src/components/org/ack-stay')
const { stayFolded } = await import('../../web/src/components/org/ack-stay-place')
const { withSent } = await import('../../web/src/components/org/stay-sent')
const { REPLIED_WORD, choseWord } = await import('../../web/src/components/org/stay-words')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type Stays = import('../../web/src/components/org/ack-stay').AckStays

const T0 = Date.parse('2026-12-17T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const BOX = 'tm-tomato00001'
const TOMATO: Thread = {
  id: 'th-tomato000001', title: 'tomato stakes', state: 'needs', createdAt: iso(-60), updatedAt: iso(-5), needsAt: iso(-5),
  messages: [{ id: BOX, at: iso(-10), text: 'How tall are the stakes?', via: 'chat', answer: { text: 'Six feet, cedar.', at: iso(-5) } }],
} as unknown as Thread
const ID = TOMATO.id
const BOX2 = 'tm-tomato00002'
/** A second card of the same list: a press on TOMATO must draw nothing of it. */
const BEAN: Thread = {
  id: 'th-bean00000001', title: 'bean trellis', state: 'needs', createdAt: iso(-50), updatedAt: iso(-4), needsAt: iso(-4),
  messages: [{ id: 'tm-bean0000001', at: iso(-9), text: 'Which twine?', via: 'chat', answer: { text: 'Jute.', at: iso(-4) } }],
} as unknown as Thread
/** TOMATO's two boxes, each with its own Acknowledge (CardAckAll draws its key for them). */
const TWO_BOXES = { open: [{ ack: { id: BOX, at: iso(-5) } }, { ack: { id: BOX2, at: iso(-3) } }] } as never
/** TOMATO as a decision asked in this list, with its own choices (ThreadOptions). */
const DECIDES = { ...TOMATO, above: ['his'], options: [{ id: 'op-cedar', label: 'Cedar' }, { id: 'op-bamboo', label: 'Bamboo' }] } as unknown as Thread
const fixed = (m: Stays) => ({ get: () => m, subscribe: () => () => {} })

/** What a hook reader answers, drawn as one mark (none while it answers no). */
const mark = (name: string, on: boolean) => (on ? h('i', { 'data-reader': name }) : null)
function AttrsProbe() { return mark('attrs', 'data-ack-stay' in useAckStayAttrs(ID)) }
function GreyedProbe() { return mark('useCardGreyed', useCardGreyed(ID)) }
function ChoiceProbe() { return mark('useChoiceHeld', useChoiceHeld(ID)) }
function BoxProbe() { return h('span', null, useBoxStay(ID, BOX, iso(-5)).label as never) }
/** The per-card door itself: what it hands the card, drawn as its own record's keys. */
/** The tomato card with three answers he has not read, the three combined by him (threads_compact). */
const CQ = ['tm-tomatoc0001', 'tm-tomatoc0002', 'tm-tomatoc0003']
const COMPACTED = {
  ...TOMATO, state: 'answered',
  messages: CQ.map((id, i) => ({ id, at: iso(-30 + i * 5), text: ['Which stakes?', 'How deep?', 'When to tie?'][i], via: 'chat', readsNothing: true, answer: { text: ['Cedar.', 'A foot.', 'At first flowers.'][i], at: iso(-28 + i * 5), part: true } })),
  compact: { text: 'Cedar stakes a foot deep, tied at first flowers.', parts: CQ.map((id, i) => ({ id, at: iso(-28 + i * 5) })), at: iso(-1), by: 'human' },
} as unknown as Thread
/** useThreadCompact as a card reads it: its combined box's key, or none. */
function CompactProbe() {
  const ground = useRef(null)
  const open = boxesOfCard(COMPACTED as never, cardView(COMPACTED as never, new Set(), { reply: true }), new Set(), false, T0).open
  const fold = useThreadCompact(COMPACTED, open as never, { ground })
  return h('i', { 'data-fold': fold ? fold.key : 'none' })
}
/** The tomato card as a task below's thread his list pops up, its work waiting on APPROVAL. */
const POPPED = { ...TOMATO, owner: { task_id: 'task-tomato01', title: 'Tomato bed' }, tasks: ['task-tomato01'] } as unknown as Thread
const LIST = { threads: [POPPED], error: null, update: async () => true, split: async () => true, heard: () => {} } as unknown as State
function PartProbe({ id = ID }: { id?: string }) { const m = useAckStaysFor(id); return h('i', { 'data-part': [...m.stays.keys()].join(','), 'data-until': String(m.deadline) }) }

/** A DOM for the two groups that draw through react-dom (linkedom). */
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  // linkedom lays nothing out: a held field (stay-said.tsx) reads no style of it.
  g.getComputedStyle = () => ({ getPropertyValue: () => '' })
})

describe('a press draws the card\'s label, its grey hooks and its data-ack-stay in one commit', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  let host: HTMLElement
  let out: { state: State } | null = null
  // One record per commit that drew anything of the card, read from the DOM in that commit.
  const commits: { attr: boolean; label: boolean; greyed: boolean }[] = []

  /** The card as a list draws it: its row reads data-ack-stay, its parts read the greyed set on their own (memo: the list's draws never reach it). */
  const Card = memo(function Card() {
    return h('li', { 'data-testid': 'garden-card', ...useAckStayAttrs(ID) }, h(CardStayLabel, { threadId: ID }), h(GreyedProbe))
  })
  function Harness({ given }: { given: State }) {
    const list = useAckStay(given, 'node-garden')
    out = list
    return list.provide(h(Profiler, { id: 'card', onRender: () => {
      const li = host.querySelector('[data-testid="garden-card"]')!
      commits.push({ attr: li.hasAttribute('data-ack-stay'), label: !!li.querySelector('[data-testid="thread-ack-stay-label"]'), greyed: !!li.querySelector('[data-reader="useCardGreyed"]') })
    } }, h(Card))) as never
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0 })
    host = document.createElement('div') as unknown as HTMLElement
    document.body.appendChild(host as never)
    root = createRoot(host)
    commits.length = 0
  })
  afterEach(async () => {
    await act(async () => { root!.unmount() })
    vi.useRealTimers()
  })

  it('his Acknowledge: every commit draws the label and the grey exactly when the row has data-ack-stay', async () => {
    const given = { threads: [TOMATO], error: null, update: vi.fn(async () => true), split: async () => true, heard: vi.fn() } as unknown as State
    await act(async () => { root!.render(h(Harness, { given })) })
    await act(async () => { await out!.state.update(ID, { close: 'acked' }, 'card-1') })
    expect(commits.some((c) => c.attr), 'the press greyed the card').toBe(true)
    for (const [i, c] of commits.entries()) {
      expect(c.label, `commit ${i}: the stay label drawn ${c.label ? 'without' : 'beside'} the card's data-ack-stay`).toBe(c.attr)
      expect(c.greyed, `commit ${i}: useCardGreyed answered ${c.greyed} beside data-ack-stay ${c.attr}`).toBe(c.attr)
    }
  })
})

describe('a press on one card draws none of another card\'s readers', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  let out: { state: State } | null = null
  const renders: Record<string, number> = {}
  /** Every reader of the greyed set a card holds, under one Profiler: it reports a commit only when one of them drew. */
  const Card = memo(function Card({ t }: { t: Thread }) {
    const id = t.id
    return h(Profiler, { id, onRender: () => { renders[id] = (renders[id] ?? 0) + 1 } }, h('li', { ...useAckStayAttrs(id) },
      h(CardStayLabel, { threadId: id }), h(DecisionStayLabel, { threadId: id }), h(CardStayTools, { threadId: id }), h(FoldStayHead, { threadId: id }),
      h(ThreadState, { badge: { group: 'needs', label: 'Needs you', dot: 'green' } as never, threadId: id }), h(HeldField, { t: { id, messages: [] }, field: h('textarea') }),
      h(CardAckAll, { t, boxes: TWO_BOXES, onAck: () => {} }), h(ThreadOptions, { thread: t, onAnswer: async () => true }), h(PartProbe, { id })))
  })
  function Harness({ given }: { given: State }) {
    const list = useAckStay(given, 'node-garden')
    out = list
    return list.provide(h('ul', null, h(Card, { t: TOMATO }), h(Card, { t: BEAN }))) as never
  }
  beforeEach(() => {
    vi.useFakeTimers({ now: T0 })
    const host = document.createElement('div') as unknown as HTMLElement
    document.body.appendChild(host as never)
    root = createRoot(host)
    for (const k of Object.keys(renders)) delete renders[k]
  })
  afterEach(async () => {
    await act(async () => { root!.unmount() })
    vi.useRealTimers()
  })

  it('his Acknowledge on TOMATO draws TOMATO\'s readers and none of BEAN\'s', async () => {
    const given = { threads: [TOMATO, BEAN], error: null, update: vi.fn(async () => true), split: async () => true, heard: vi.fn() } as unknown as State
    await act(async () => { root!.render(h(Harness, { given })) })
    for (const k of Object.keys(renders)) delete renders[k]
    await act(async () => { await out!.state.update(ID, { close: 'acked' }, 'card-1') })
    expect(renders[ID] ?? 0, 'the pressed card drew its grey').toBeGreaterThan(0)
    expect(renders[BEAN.id] ?? 0, 'BEAN\'s readers drew at a press on another card').toBe(0)
  })
})

describe('each reader on a card reads the store data-ack-stay reads, never the list\'s context', () => {
  const ackCard = () => stayAcked(NO_STAYS, TOMATO, T0)
  const ackPopped = () => stayAcked(NO_STAYS, POPPED, T0)
  const chose = () => stayChose(NO_STAYS, TOMATO, T0, choseWord('Cedar'), false)
  const replied = () => withSent(stayChose(NO_STAYS, TOMATO, T0, REPLIED_WORD, false), ID, { text: 'Tie them at the top.', pictures: 0 })
  const ackBox = () => boxPressAnswered(stayLastBox(NO_STAYS, TOMATO, BOX, T0, { [BOX]: iso(-5) }), ID, true, T0)
  const folded = () => stayFolded(NO_STAYS, TOMATO, T0)
  const badge = { group: 'needs', label: 'Needs you', dot: 'green' } as const

  /** Each reader, with a set it draws differently from none (`greyed`); `live`: drawn live first, as at his press (it greys from the picture it kept). */
  const READERS: Record<string, { draw: () => unknown; greyed: () => Stays; live?: true }> = {
    useAckStayAttrs: { draw: () => h(AttrsProbe), greyed: ackCard },
    CardStayLabel: { draw: () => h(CardStayLabel, { threadId: ID }), greyed: ackCard },
    useCardGreyed: { draw: () => h(GreyedProbe), greyed: ackCard },
    useChoiceHeld: { draw: () => h(ChoiceProbe), greyed: chose },
    DecisionStayLabel: { draw: () => h(DecisionStayLabel, { threadId: ID }), greyed: chose },
    CardStayTools: { draw: () => h(CardStayTools, { threadId: ID }), greyed: replied },
    FoldStayHead: { draw: () => h(FoldStayHead, { threadId: ID }), greyed: folded },
    useBoxStay: { draw: () => h(BoxProbe), greyed: ackBox },
    HeldField: { draw: () => h(HeldField, { t: { id: ID, messages: [] }, field: h('textarea', { 'data-testid': 'garden-field' }) }), greyed: chose },
    ThreadState: { draw: () => h(ThreadState, { badge, threadId: ID }), greyed: chose },
    useAckStaysFor: { draw: () => h(PartProbe), greyed: ackCard },
    CardAckAll: { draw: () => h(CardAckAll, { t: TOMATO, boxes: TWO_BOXES, onAck: () => {} }), greyed: () => stayBoxes(NO_STAYS, TOMATO, [BOX], T0, false, { [BOX]: iso(-5) }) },
    useThreadCompact: { draw: () => h(CompactProbe), greyed: () => stayBoxes(NO_STAYS, COMPACTED, [CQ[2]!], T0, false, { [CQ[2]!]: iso(-18) }) },
    ThreadApprovals: { draw: () => h(MemoryRouter, null, h(ThreadApprovals, { t: POPPED, all: [POPPED], tasks: [], state: LIST })), greyed: () => stayApproved(NO_STAYS, POPPED, T0, APPROVAL.id, 'Approved', true), live: true },
    PoppedThreadCard: { draw: () => h(MemoryRouter, null, h(PoppedThreadCard, { node: 'node-garden', name: 'Garden lead', t: POPPED, state: LIST, now: T0, snoozed: false, listed: true })), greyed: ackPopped },
    'OrgInlineAnswer ThreadOptions': { draw: () => h(ThreadOptions, { thread: DECIDES, onAnswer: async () => true }), greyed: () => stayChose(NO_STAYS, DECIDES, T0, choseWord('Cedar'), false) },
  }
  // The card's boxes as the compact render test draws them (tests/web/thread-compact-render.test.ts): its switches on for this group only.
  // The clock stands: an approval's time left turned a minute between two draws compared with each other (2026-12-24).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: T0 }); setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-12-01T00:00:00.000Z') })
  afterAll(() => { vi.useRealTimers(); setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })
  /** `draw` with the list's context telling `ctx` and its store telling `store`. */
  const drawn = (name: string, ctx: Stays, store: Stays): string => {
    // A client root, its effects run (a store read a server render refuses: useSyncExternalStore with no server snapshot).
    const host = document.createElement('div') as unknown as HTMLElement
    const r = createRoot(host)
    const tree = (c: Stays, m: Stays) => h(AckStaysStoreContext.Provider, { value: fixed(m) }, h(AckStayContext.Provider, { value: c }, h('li', null, READERS[name]!.draw() as never)))
    if (READERS[name]!.live) act(() => { r.render(tree(NO_STAYS, NO_STAYS)) })
    act(() => { r.render(tree(ctx, store)) })
    const html = host.innerHTML
    act(() => { r.unmount() })
    return html
  }

  it.each(Object.keys(READERS))('%s', (name) => {
    const g = READERS[name]!.greyed()
    const none = drawn(name, NO_STAYS, NO_STAYS)
    const grey = drawn(name, g, g)
    expect(grey, 'the set changes what it draws (else this row tests nothing)').not.toBe(none)
    expect(drawn(name, g, NO_STAYS), 'the context greyed, the store not: drawn as the store says').toBe(none)
    expect(drawn(name, NO_STAYS, g), 'the store greyed, the context not: drawn as the store says').toBe(grey)
  })
})

describe('only what is drawn with the list\'s rows reads the list\'s set', () => {
  const WEB = new URL('../../web/src/', import.meta.url).pathname
  /** The list-level readers of AckStayContext, by `file:function`: drawn with the rows the list drew from the same set in the same commit. */
  const LIST_READERS: Record<string, string> = {
    'components/org/ThreadGroupHead.tsx:GroupCount': 'a group head\'s count leaves out the greyed cards of the rows it heads',
    'components/org/OrgThreadsByState.tsx:OrgThreadsByState': 'the lines of cards that left the rows: a card his stay let go leaves none',
  }
  /** Props that carry the list's set (`file:Element.prop`) into a list-level part, never into a card. */
  const LIST_PROPS: Record<string, string> = {
    'components/org/OrgThreads.tsx:OrgThreadsByState.newsOf': 'a folded group\'s head says whether its rows hold news: drawn with the rows',
    'components/org/OrgThreads.tsx:OrgThreadsWatching.news': 'Watching\'s folded head says whether its rows hold news (newsOf)',
    'components/org/OrgThreads.tsx:ThreadTriageGroup.inside': 'Pending triage\'s folded head says whether its rows hold news (newsOf)',
  }
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [] })
  const all = files(WEB)
  const scanned = all.filter((p) => /\bgreyed\b|AckStayContext/.test(readFileSync(p, 'utf8')))
  // No lib, no imports: only the files' own bindings, which is what the taint follows (symbols, so two functions' `card` are two names).
  const program = ts.createProgram(scanned, { noLib: true, noResolve: true, types: [], jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest })
  const checker = program.getTypeChecker()
  const isCtxRead = (n: ts.Node): boolean => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^use(?:Context)?$/.test(n.expression.text) && n.arguments.length === 1 && ts.isIdentifier(n.arguments[0]!) && n.arguments[0]!.text === 'AckStayContext'
  /** The named function `n` is drawn in: a declaration's name, a named function expression's, or the variable it (or a call wrapping it) is put in. */
  const fnOf = (n: ts.Node): string => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (!ts.isFunctionLike(p)) continue
      if ((ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) && p.name) return p.name.text
      const up = ts.isCallExpression(p.parent) ? p.parent.parent : p.parent
      if (up && ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)) return up.name.text
    }
    return '(module)'
  }
  const handler = (a: ts.JsxAttribute): boolean => /^on[A-Z]/.test(a.name.getText())
  interface Found { reads: string[]; props: string[] }
  /**
   * In one file: each read of AckStayContext (by function), and each JSX prop whose value carries the
   * list's set: the context read, the `greyed` set useAckStay returns, a value rooted in either (a
   * member of it, a method call on it, a function reading it), followed through the file's own consts.
   * An on* prop's function reads at his click, not at the draw: left out.
   */
  const scan = (sf: ts.SourceFile): Found => {
    const set = new Set<ts.Symbol>()
    const sym = (id: ts.Identifier): ts.Symbol | undefined => (ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id))
    const isSet = (x: ts.Node): boolean => {
      if (isCtxRead(x) || (ts.isPropertyAccessExpression(x) && x.name.text === 'greyed')) return true
      if (!ts.isIdentifier(x) || (ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) || ts.isBindingElement(x.parent) || ts.isVariableDeclaration(x.parent)) return false
      const s = sym(x)
      return !!s && set.has(s)
    }
    const refs = (n: ts.Node): boolean => {
      let hit = false
      const walk = (x: ts.Node) => { if (hit || (ts.isJsxAttribute(x) && handler(x))) return; if (isSet(x)) { hit = true; return } ts.forEachChild(x, walk) }
      walk(n)
      return hit
    }
    const strip = (e: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) ? strip(e.expression) : e)
    const rooted = (e0: ts.Expression): boolean => {
      const e = strip(e0)
      if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return refs(e.body)
      if (isSet(e)) return true
      if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return rooted(e.expression)
      if (ts.isCallExpression(e) && (ts.isPropertyAccessExpression(e.expression) || ts.isElementAccessExpression(e.expression))) return rooted(e.expression.expression)
      if (ts.isBinaryExpression(e) || ts.isConditionalExpression(e) || ts.isPrefixUnaryExpression(e)) { let h = false; ts.forEachChild(e, (c) => { if (!h && ts.isExpression(c) && rooted(c)) h = true }); return h }
      return false
    }
    const names = (b: ts.BindingName, out: ts.Identifier[] = []): ts.Identifier[] => { if (ts.isIdentifier(b)) out.push(b); else for (const el of b.elements) if (!ts.isOmittedExpression(el)) names(el.name, out); return out }
    for (let grew = true; grew;) {
      grew = false
      const add = (ids: ts.Identifier[]) => { for (const id of ids) { const s = checker.getSymbolAtLocation(id); if (s && !set.has(s)) { set.add(s); grew = true } } }
      const visit = (n: ts.Node) => {
        // `const { greyed } = useAckStay(...)`, `const { stay: { greyed } } = old`: the set by its one name (a parameter of that name is a card's own prop).
        if (ts.isBindingElement(n) && ((n.propertyName ?? n.name).getText() === 'greyed')) {
          let p: ts.Node = n
          while (!ts.isVariableDeclaration(p) && !ts.isParameter(p) && p.parent) p = p.parent
          if (ts.isVariableDeclaration(p)) add(names(n.name))
        }
        if (ts.isVariableDeclaration(n) && n.initializer && rooted(n.initializer)) add(names(n.name))
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    /** The props a spread carries the set in: each object literal's property whose value mentions it (`...` for any other shape). */
    const spreadProps = (e0: ts.Expression): string[] => {
      const e = strip(e0)
      if (ts.isConditionalExpression(e)) return [...spreadProps(e.whenTrue), ...spreadProps(e.whenFalse)]
      if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken || e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) return [...(refs(e.left) && e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken ? ['...'] : []), ...spreadProps(e.right)]
      if (!ts.isObjectLiteralExpression(e)) return refs(e) ? ['...'] : []
      return e.properties.flatMap((p) => (ts.isSpreadAssignment(p) ? spreadProps(p.expression) : refs(p) ? [p.name && ts.isIdentifier(p.name) ? p.name.text : '...'] : []))
    }
    const found: Found = { reads: [], props: [] }
    const file = relative(WEB, sf.fileName)
    const visit = (n: ts.Node) => {
      if (isCtxRead(n)) found.reads.push(`${file}:${fnOf(n)}`)
      // A spread names each prop it carries: `{...(on ? { news: newsOf(...) } : {})}` carries `news`; one it cannot name is `...`.
      const attrs = ts.isJsxAttribute(n) ? (handler(n) || !n.initializer || !refs(n.initializer) ? [] : [n.name.getText()]) : ts.isJsxSpreadAttribute(n) && refs(n.expression) ? spreadProps(n.expression) : []
      if (attrs.length && !(`${file}:${fnOf(n)}` in LIST_READERS)) {
        const tag = (n.parent.parent as ts.JsxOpeningLikeElement).tagName.getText()
        for (const attr of attrs) if (!(`${file}:${tag}.${attr}` in LIST_PROPS)) found.props.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} <${tag} ${attr}> in ${fnOf(n)}`)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
    return found
  }
  const found = scanned.map((f) => scan(program.getSourceFile(f)!))
  const reads = found.flatMap((f) => f.reads)

  it('every read of AckStayContext is in a named list-level function (a card part reads useAckStaysFor or useAckStaysOf)', () => {
    expect(reads.filter((r) => !(r in LIST_READERS)), 'a card part reading the context draws a commit before data-ack-stay').toEqual([])
  })
  it('no prop carries the list\'s set into a card: a card reads its grey from the store itself', () => {
    expect(found.flatMap((f) => f.props), 'a card drawn from such a prop changes a commit before its data-ack-stay (2026-12-17: foldPlace.approval from `greyed` opened a folded card early)').toEqual([])
  })
  it('only the store\'s own hooks read the store (ack-stay-store.tsx); useAckStay.tsx provides it', () => {
    const STORE = /\buse(?:Context)?\(\s*AckStaysStoreContext\s*\)/
    expect(all.filter((p) => STORE.test(readFileSync(p, 'utf8'))).map((p) => relative(WEB, p))).toEqual(['components/org/ack-stay-store.tsx'])
  })
  it.each(Object.keys(LIST_READERS))('%s still reads it (else drop it from LIST_READERS)', (r) => {
    expect(reads, LIST_READERS[r]).toContain(r)
  })
})
