/**
 * Every part of a list's card that reads the greyed set reads the one source its data-ack-stay reads:
 * the list's store (web/src/components/org/ack-stay-store.tsx). The store is told a new set in the
 * layout phase of the commit after the list's own (AckStayContext); a part reading the context draws
 * one commit before the card's grey. 2026-12-17: the card's stay label read the context, so for one
 * commit its 42 px slot stood in the card's flow while the card had no data-ack-stay (its absolute
 * place in thread-ack-stay.css hangs on it); the scroll keeper read the 50 px taller card and the
 * Threads list scrolled 50 px at his press (thread-list-every-press-stays.spec.ts "view": 50).
 *
 * Three guards:
 * 1. a press through the real list hook (useAckStay provide): no commit draws the label or a grey
 *    hook's answer without the card's data-ack-stay, nor the other way round;
 * 2. each card reader, drawn with the context and the store telling different sets, draws what the
 *    store tells (so it reads no other source than data-ack-stay);
 * 3. a file under web/src reading AckStayContext is one of the list-level readers named here (drawn
 *    with the list's rows, not inside a card), and each named one still reads it.
 * Invented garden data.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { Profiler, createElement as h, act, memo } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { AckStayContext, useAckStay, useCardGreyed, useChoiceHeld } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext, useAckStayAttrs } = await import('../../web/src/components/org/ack-stay-store')
const { CardStayLabel, CardStayTools, DecisionStayLabel, FoldStayHead, useBoxStay } = await import('../../web/src/components/org/stay-label')
const { HeldField } = await import('../../web/src/components/org/stay-said')
const { ThreadState } = await import('../../web/src/components/org/ThreadState')
const { NO_STAYS, boxPressAnswered, stayAcked, stayChose, stayLastBox } = await import('../../web/src/components/org/ack-stay')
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
const fixed = (m: Stays) => ({ get: () => m, subscribe: () => () => {} })

/** What a hook reader answers, drawn as one mark (none while it answers no). */
const mark = (name: string, on: boolean) => (on ? h('i', { 'data-reader': name }) : null)
function AttrsProbe() { return mark('attrs', 'data-ack-stay' in useAckStayAttrs(ID)) }
function GreyedProbe() { return mark('useCardGreyed', useCardGreyed(ID)) }
function ChoiceProbe() { return mark('useChoiceHeld', useChoiceHeld(ID)) }
function BoxProbe() { return h('span', null, useBoxStay(ID, BOX, iso(-5)).label as never) }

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

  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.Node = dom.window.Node
    g.IS_REACT_ACT_ENVIRONMENT = true
  })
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

describe('each reader on a card reads the store data-ack-stay reads, never the list\'s context', () => {
  const ackCard = () => stayAcked(NO_STAYS, TOMATO, T0)
  const chose = () => stayChose(NO_STAYS, TOMATO, T0, choseWord('Cedar'), false)
  const replied = () => withSent(stayChose(NO_STAYS, TOMATO, T0, REPLIED_WORD, false), ID, { text: 'Tie them at the top.', pictures: 0 })
  const ackBox = () => boxPressAnswered(stayLastBox(NO_STAYS, TOMATO, BOX, T0, { [BOX]: iso(-5) }), ID, true, T0)
  const folded = () => stayFolded(NO_STAYS, TOMATO, T0)
  const badge = { group: 'needs', label: 'Needs you', dot: 'green' } as const

  /** Each reader, with a set it draws differently from none (`greyed`). */
  const READERS: Record<string, { draw: () => unknown; greyed: () => Stays }> = {
    useAckStayAttrs: { draw: () => h(AttrsProbe), greyed: ackCard },
    CardStayLabel: { draw: () => h(CardStayLabel, { threadId: ID }), greyed: ackCard },
    useCardGreyed: { draw: () => h(GreyedProbe), greyed: ackCard },
    useChoiceHeld: { draw: () => h(ChoiceProbe), greyed: chose },
    DecisionStayLabel: { draw: () => h(DecisionStayLabel, { threadId: ID }), greyed: chose },
    CardStayTools: { draw: () => h(CardStayTools, { threadId: ID }), greyed: replied },
    FoldStayHead: { draw: () => h(FoldStayHead, { threadId: ID }), greyed: folded },
    useBoxStay: { draw: () => h(BoxProbe), greyed: ackBox },
    HeldField: { draw: () => h(HeldField, { threadId: ID, field: h('textarea', { 'data-testid': 'garden-field' }) }), greyed: chose },
    ThreadState: { draw: () => h(ThreadState, { badge, threadId: ID }), greyed: chose },
  }
  /** `draw` with the list's context telling `ctx` and its store telling `store`. */
  const drawn = (name: string, ctx: Stays, store: Stays): string =>
    renderToStaticMarkup(h(AckStaysStoreContext.Provider, { value: fixed(store) }, h(AckStayContext.Provider, { value: ctx }, h('li', null, READERS[name]!.draw() as never))))

  it.each(Object.keys(READERS))('%s', (name) => {
    const g = READERS[name]!.greyed()
    const none = drawn(name, NO_STAYS, NO_STAYS)
    const grey = drawn(name, g, g)
    expect(grey, 'the set changes what it draws (else this row tests nothing)').not.toBe(none)
    expect(drawn(name, g, NO_STAYS), 'the context greyed, the store not: drawn as the store says').toBe(none)
    expect(drawn(name, NO_STAYS, g), 'the store greyed, the context not: drawn as the store says').toBe(grey)
  })
})

describe('only what is drawn with the list\'s rows reads AckStayContext', () => {
  const WEB = new URL('../../web/src/', import.meta.url).pathname
  /** The list-level readers: drawn with the rows the list drew from the same set in the same commit. */
  const LIST_READERS: Record<string, string> = {
    'components/org/ThreadGroupHead.tsx': 'GroupCount: a group head\'s count leaves out the greyed cards of the rows it heads',
    'components/org/OrgThreadsByState.tsx': 'the lines of cards that left the rows: a card his stay let go leaves none',
  }
  const PROVIDER = 'components/org/useAckStay.tsx'
  const READ = /\buse(?:Context)?\(\s*AckStayContext\s*\)/
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [] })
  const readers = files(WEB).filter((p) => READ.test(readFileSync(p, 'utf8'))).map((p) => relative(WEB, p))

  it('every file reading it is a named list-level reader (a card part reads useAckStays or useAckStaysOf)', () => {
    expect(readers.filter((f) => !(f in LIST_READERS)), 'a card part reading the context draws a commit before data-ack-stay').toEqual([])
  })
  it('the list provides it and reads none of it for a card', () => {
    expect(READ.test(readFileSync(join(WEB, PROVIDER), 'utf8')), `${PROVIDER}: its card hooks read the store`).toBe(false)
  })
  it.each(Object.keys(LIST_READERS))('%s still reads it (else drop it from LIST_READERS)', (f) => {
    expect(readers, LIST_READERS[f]).toContain(f)
  })
})
