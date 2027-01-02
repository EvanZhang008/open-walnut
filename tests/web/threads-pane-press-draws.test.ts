/**
 * What one press in a task's Threads pane draws, counted by component: the card pressed, every
 * other card, the list around them, and the chat beside the pane.
 *
 * 2026-12-22, the heavy page of tests/e2e/browser/click-draws-heavy.spec.ts with a task's Threads
 * open beside a long chat: one Acknowledge drew most of the chat's messages (each read the list of
 * the node's threads from a context, and the list is a new one at every write), the list six times,
 * and every component of each card that held a greyed box. Each of those is fan-out: work for
 * things the press did not change. A count of draws does not move with the machine's load, so it
 * is held here, step by step, and only goes down.
 *
 * Mounted with real React on a DOM (linkedom), every experiment on: the pane's list (OrgThreads,
 * place chat-pane) over the node's store (useOrgThreads) with 80 made-up threads, and beside it the
 * leaves of a chat's messages that read the node's threads (ThreadsOfChat over a thread line, a
 * hidden card line, a filed line and the messages' question of which threads their cards draw).
 * Those leaves ask through one selector (reply-thread-line.tsx useThreadsOf) and draw when their
 * answer changed: a press draws none of them, which each step holds apart from its line, and the
 * last tests hold that every reader of the chat's threads is such a leaf and is mounted here.
 * The server is this file's: it files his action as the page predicts it, a moment later, by its own
 * clock. Counted from the tree React commits (helpers/commit-read.ts).
 *
 * Each step's line of tests/web/threads-pane-press-draws.counts.json is the whole of what the step
 * may draw:
 *   "card": the card the step is about, its own component and every component under it;
 *   "others": every other card, by component, summed, and "otherCards": how many of them drew;
 *   "page": everything outside the cards (the list, the chat's leaves).
 * More than the line says is the regression; fewer means the file is behind: lower it. Against the
 * file where this change started (tests/helpers/key-draws-scan.ts atBase) a number only goes down:
 * a higher one, or one newly named in a step the main line has, needs an entry under "raised"
 * ({"at": "<step> > card|others|page > <component>" or "<step> > otherCards", "from", "to", "why"});
 * a step the main line has and this file has not needs one under "retired" ({"at": "<step>", "why"}).
 * A place raised twice has an entry for each raise, the second from where the first ended. A count
 * lowered under what its entry names has that entry rewritten to the count it has now, or taken out
 * once nothing of the raise is left: the land compares with the commit before it, the deep test with
 * an older one, and an entry that ends above the count answered the first and failed the second
 * (2026-12-29: two bar parts lowered from 3 to 2, their entries left at 3).
 *
 * Not here (no layout on this DOM): what a draw costs in style, layout and paint; the browser member
 * is tests/e2e/browser/click-draws-heavy.spec.ts. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { OrgThread, OrgThreadPatch } from '../../web/src/api/org-threads'
import type { ChatCards } from '../../src/lib/card-chat-pieces'
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../src/core/experimental'
import { click, installPanelDom, reactProps } from './helpers/panel-dom'
import { countBodyRuns, type BodyRuns } from './helpers/commit-read'
import { atBase, baseLine } from '../helpers/key-draws-scan'
import { landReach } from '../helpers/land-reach'

const REPO = path.resolve(import.meta.dirname, '../..')
const COUNTS_FILE = 'tests/web/threads-pane-press-draws.counts.json'
/** The tree whose every change this file is run for at a land (tests/helpers/land-reach.ts reads the quoted path). */
const WATCHED = 'web/src'

const flags: Record<string, boolean> = Object.fromEntries(EXPERIMENTAL_FEATURES.map((f) => [f.id, true]))
const api = vi.hoisted(() => ({ list: [] as unknown[], patches: [] as unknown[] }))
const fresh = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
vi.mock('@/api/org-threads', () => ({
  // Every read answers fresh objects, as a JSON body does.
  // In the order the server lists them (node-view.ts nodeView).
  fetchOrgThreads: async () => fresh((await import('../../src/core/org/thread-order')).sortedThreads(api.list as never)),
  forgetHeldThreads: () => undefined,
  fetchOrgThread: async () => null,
  // The server files his action as the page predicts it (thread-drawn-now.ts optimistic), by its own clock.
  patchOrgThread: async (_node: string, id: string, patch: OrgThreadPatch) => {
    api.patches.push(patch)
    const { optimistic } = await import('../../web/src/components/org/thread-drawn-now')
    const rows = api.list as OrgThread[]
    api.list = rows.map((t) => (t.id === id ? optimistic(t, patch, rows) : t))
    return { thread: fresh((api.list as OrgThread[]).find((t) => t.id === id)) }
  },
  replyOnOrgThread: async (_node: string, id: string) => ({ thread: fresh((api.list as OrgThread[]).find((t) => t.id === id)) }),
  splitOrgThread: async () => undefined,
  fetchWatchedBelow: async () => [],
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  return {
    useEvent: (name: string, fn: (d: unknown) => void) => {
      const ref = useRef(fn)
      ref.current = fn
      useEffect(() => {
        const heard = (d: unknown) => ref.current(d)
        if (!bus.has(name)) bus.set(name, new Set())
        bus.get(name)!.add(heard)
        return () => { bus.get(name)!.delete(heard) }
      }, [name])
    },
    useWebSocket: () => ({}),
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags,
  useExperimental: (k: string) => experimentalEnabled(flags, k as never),
  experimentalOn: (k: string) => experimentalEnabled(flags, k as never),
}))
// The developer's switch that shows where Walnut filed a message (FiledThreadLine) and the hidden lines: on.
vi.mock('@/hooks/useShowHiddenLines', () => ({ useShowHiddenLines: () => true, setShowHiddenLines: () => {} }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

/** A fixed moment, 5 s into a minute: a mount's and a step's seconds of app time never cross a minute by themselves. */
const AT = Date.parse('2026-11-06T09:30:05.000Z')
const STEP_MS = 1_000
const REST_WITHIN_S = 5

// The document and the clock first, then the commit read, then React and the app, while the file is collected.
installPanelDom()
// Every answer has been on screen to its end (threads_keys_below: "Acknowledge n replies" waits for that): its marks are in sight as soon as they are watched.
;(globalThis as unknown as Record<string, unknown>).IntersectionObserver = class {
  constructor(private cb: (hits: Array<{ target: Element; isIntersecting: boolean }>, o: unknown) => void) {}
  observe(el: Element) { if (/^org-thread-box-(first|last)$/.test(el.getAttribute('class') ?? '')) setTimeout(() => this.cb([{ target: el, isIntersecting: true }], this), 0) }
  unobserve() {}
  disconnect() {}
  takeRecords() { return [] }
}
vi.useFakeTimers({ now: AT, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
const g = globalThis as unknown as Record<string, unknown>
g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
/** A card's instance: its thread. Every component under a card is counted in it. */
const bodies = countBodyRuns((name, props) => (name === 'ThreadItem' ? (props.t as { id?: string } | undefined)?.id : undefined))

const { act, createElement: h, useState } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
const { useOrgThreads, useThreadsSource, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { CHAT_IN_VIEW, ChatBeside } = await import('../../web/src/components/org/thread-chat-beside')
const { ThreadsOfChat } = await import('../../web/src/components/sessions/threads-of-chat')
const { ReplyThreadContext, ReplyThreadsContext, ReplyThreadLine } = await import('../../web/src/components/sessions/reply-thread-line')
const { FiledThreadLine, HiddenCardLines } = await import('../../web/src/components/sessions/hidden-card-lines')
const { useCardThreadIds } = await import('../../web/src/components/sessions/chat-cards')
const { useCardRows } = await import('../../web/src/components/sessions/card-rows')

const NODE = 'task-garden-node'
const OWNER = { id: NODE, title: 'Garden', status: 'todo', phase: 'IN_PROGRESS', session_id: 'sess-garden-1', user_status: { threads: { needs: 0, answered: 50 } } } as Record<string, unknown>
const hex = (n: number, width: number) => n.toString(16).padStart(width, '0')
const tid = (k: number) => `th-d${hex(k, 3)}`.padEnd(15, '0')
const mid = (k: number, i: number) => `tm-d${hex(k, 3)}${i}`.padEnd(15, '0')
const PLANTS = ['runner bean', 'broad bean', 'pea', 'leek', 'chard', 'kale']
const ago = (min: number) => new Date(AT - min * 60_000).toISOString()

/** A card of `n` answers he has not read, each asked before any was answered. */
function card(k: number, title: string, n: number, minAgo: number, extra: { state?: string; update?: string; closed?: boolean } = {}): OrgThread {
  return {
    id: tid(k), title: `${title} ${k}`, titled: true, state: extra.state ?? 'answered', createdAt: ago(minAgo + 90), updatedAt: ago(minAgo),
    ...(extra.update ? { reply: extra.update, replyAt: ago(minAgo - 1) } : {}),
    ...(extra.closed ? { closed: { how: 'acked', at: ago(minAgo - 2), by: 'user' } } : {}),
    messages: Array.from({ length: n }, (_, i) => ({
      id: mid(k, i + 1), at: ago(minAgo + 60 - i), text: `How does the ${PLANTS[(k + i) % PLANTS.length]} row look this week?`, via: 'chat', readsNothing: true,
      ...(extra.closed ? { readAt: ago(minAgo - 2) } : {}),
      answer: { text: `The ${PLANTS[(k + i) % PLANTS.length]} row is staked and watered; the netting is back on after the wind.`, at: ago(minAgo - i * 0.1), part: true },
    })),
  } as unknown as OrgThread
}
/** The 80 threads: 20 of one answer, 15 of two, 15 of three, 10 that wait with an update, 20 closed. */
function threads(): { list: OrgThread[]; one: string[]; three: string[] } {
  const list: OrgThread[] = []
  const one: string[] = []
  const three: string[] = []
  let k = 1
  for (let i = 0; i < 20; i++, k++) { list.push(card(k, 'One answer', 1, 20 + i)); one.push(tid(k)) }
  for (let i = 0; i < 15; i++, k++) list.push(card(k, 'Two answers', 2, 45 + i))
  for (let i = 0; i < 15; i++, k++) { list.push(card(k, 'Three answers', 3, 5 + i)); three.push(tid(k)) }
  for (let i = 0; i < 10; i++, k++) list.push(card(k, 'Waiting with an update', 2, 70 + i, { state: 'pending', update: 'The row waits for the new canes from the shed.' }))
  for (let i = 0; i < 20; i++, k++) list.push(card(k, 'Closed', 1, 200 + i, { closed: true }))
  return { list, one, three }
}
const MADE = threads()
/** The card the presses are made on (one answer), and the thread the chat's leaves name beside it. */
const PRESSED = MADE.one[4]!
const NAMED = MADE.one[9]!

// The chat beside the pane: the leaves of its messages that read the node's threads.
const cardsOf = (thread: string): ChatCards => ({ pieces: [{ kind: 'card', thread, text: 'The row is staked.', closed: true }], tail: 0 } as unknown as ChatCards)
/** A message as far as it reads the threads: which of them its cards draw (SessionMessage asks this in every bubble). */
function MessageCards({ cards }: { cards: ChatCards | null }) {
  const ids = useCardThreadIds(cards)
  return h('i', { 'data-testid': 'bubble', 'data-card-ids': ids ? [...ids].join(' ') : '' })
}
/** The history as far as it reads the threads: which older card he has not read, so no fold takes it (SessionChatHistory). */
const NO_BOX = { current: null }
function HistoryCards({ rows }: { rows: { cards: Parameters<typeof useCardRows>[1]; messages: Parameters<typeof useCardRows>[2]; stay: Set<string> } }) {
  return h('i', { 'data-testid': 'history-cards', 'data-rows': [...useCardRows(NODE, rows.cards, rows.messages, rows.stay, NO_BOX, null)].join(' ') })
}
const ROWS = { cards: { newest: new Set([1]), older: [{ key: 0, thread: PRESSED, words: 'Stake them on Friday.', span: { from: 0, to: 0 }, again: [], oneTurn: false }] }, messages: [0, 1].map((i) => ({ role: 'assistant' as const, msgId: `m${i}`, text: 'Stake them.', timestamp: ago(20 - i) })) as never, stay: new Set<string>() }
const BUBBLES_WITHOUT_CARDS = 20
const LEAVES = [
  h(ReplyThreadLine, { key: 'line-pressed', thread: { id: PRESSED, title: 'As the row held it' }, side: 'answer' }),
  h(ReplyThreadLine, { key: 'line-named', thread: { id: NAMED, title: 'As the row held it' }, side: 'user' }),
  h(HiddenCardLines, { key: 'hidden', text: `FOR_USER_STATE: answered\n<walnut-card thread="${PRESSED}" state="answered" title="Staked rows"/>\n<walnut-card thread="${NAMED}" state="answered" title="Netted rows"/>` }),
  h(FiledThreadLine, { key: 'filed', hints: [{ kind: 'threads', text: `filed as new thread ${NAMED}.` }], sentAt: ago(600) }),
  h(MessageCards, { key: 'cards-pressed', cards: cardsOf(PRESSED) }),
  h(MessageCards, { key: 'cards-named', cards: cardsOf(NAMED) }),
  h(HistoryCards, { key: 'history-cards', rows: ROWS }),
  ...Array.from({ length: BUBBLES_WITHOUT_CARDS }, (_, i) => h(MessageCards, { key: `plain-${i}`, cards: null })),
]
/** The leaves by their component: each must be seen to mount, or a "drew nothing" would say nothing. */
const LEAF_PARTS = ['ReplyThreadLine', 'HiddenPieces', 'FiledThreadLine', 'MessageCards', 'HistoryCards'] as const
const HOST = { chat: NODE, showOwn: () => {} }
function Chat() {
  return h('div', { 'data-testid': 'chat' }, h(ReplyThreadContext.Provider, { value: HOST }, h(ThreadsOfChat, { taskId: NODE }, LEAVES)))
}
/**
 * The same chat as an Org node shows it (OrgNodeDetail): the node hands down where its threads are
 * kept, and the panel's ThreadsOfChat, given no task there, hands that on to the leaves. It starts
 * no read: the node's own list beside it does (Pane).
 */
function NodeChat() {
  const kept = useThreadsSource(NODE, true)
  return h('div', { 'data-testid': 'chat' }, h(ReplyThreadsContext.Provider, { value: kept }, h(ReplyThreadContext.Provider, { value: HOST }, h(ThreadsOfChat, { taskId: undefined }, LEAVES))))
}

const page: { state: ReturnType<typeof useOrgThreads> | null; setOwner: ((o: Record<string, unknown>) => void) | null } = { state: null, setOwner: null }
const followUp = async () => true
/** The pane as the session panel mounts it (SessionThreadsPane): it reads the node's threads itself. */
function Pane() {
  const [owner, setOwner] = useState(OWNER)
  page.setOwner = setOwner
  const state = useOrgThreads(NODE, true)
  page.state = state
  return h(ChatBeside.Provider, { value: CHAT_IN_VIEW }, h(OrgThreads, { name: 'Garden', owner: owner as never, state, onFollowUp: followUp, place: 'chat-pane' }))
}

/** A step's line: the card it is about, every other card (summed, and how many), and what is drawn outside the cards. */
interface Line { card?: Record<string, number>; others?: Record<string, number>; otherCards?: number; page?: Record<string, number> }
interface Raised { at: string; from: number; to: number; why: string }
interface Retired { at: string; why: string }
interface CountsFile { steps: Record<string, Line>; raised?: Raised[]; retired?: Retired[] }
const COUNTS = JSON.parse(fs.readFileSync(path.join(REPO, COUNTS_FILE), 'utf8')) as CountsFile
/** Every step this file runs: the counts file holds a line for each and for nothing else. */
const STEPS = [
  'acknowledge a card\'s last box',
  'acknowledge a card\'s last box, five cards greyed',
  'acknowledge a card\'s last box, five cards greyed whole',
  'acknowledge all of a card',
  'the node\'s task is replaced, its thread counts alone changed',
  'the rows arrive again, equal',
  'a thread the chat names is renamed',
  'one thread changes while the Tree shows',
] as const
type StepName = (typeof STEPS)[number]
const tested: string[] = []
const SEP = ' > '

/** The page's own time moves on by `ms`, in five parts, with a turn of the real event loop after each (a request's answer is not this file's timer). */
async function settle(ms: number): Promise<void> {
  for (let part = 0; part < 5; part++) {
    await vi.advanceTimersByTimeAsync(ms / 5)
    await new Promise<void>((done) => setImmediate(done))
  }
}
/** Run one step inside act, give the page a second of its own time, and read what was drawn. */
async function step(what: () => void | Promise<void>, ms = STEP_MS): Promise<BodyRuns> {
  bodies.take()
  await act(async () => { await what(); await settle(ms) })
  return bodies.take()
}
const emit = (name: string, data: unknown) => { for (const heard of [...(bus.get(name) ?? [])]) heard(data) }

/** What a step drew, as its line is written. */
function lineOf({ within, apart }: Pick<BodyRuns, 'within' | 'apart'>, about: string | undefined): Line {
  const others: Record<string, number> = {}
  let otherCards = 0
  for (const [key, parts] of Object.entries(within)) {
    if (key === about) continue
    otherCards++
    for (const [name, n] of Object.entries(parts)) others[name] = (others[name] ?? 0) + n
  }
  const sorted = (parts: Record<string, number>) => Object.fromEntries(Object.entries(parts).sort(([a], [b]) => a.localeCompare(b)))
  return { card: sorted(about ? within[about] ?? {} : {}), others: sorted(others), otherCards, page: sorted(apart) }
}
/** A line with every part it may leave out: an empty part and a part left out say the same. */
const whole = (line: Line | undefined): Required<Line> => ({ card: line?.card ?? {}, others: line?.others ?? {}, otherCards: line?.otherCards ?? 0, page: line?.page ?? {} })
/** Every number of a line by its place: `card|others|page > <component>`, or `otherCards`. */
function numbersOf(line: Line): Map<string, number> {
  const out = new Map<string, number>()
  for (const group of ['card', 'others', 'page'] as const) for (const [name, n] of Object.entries(line[group] ?? {})) out.set(`${group}${SEP}${name}`, n)
  out.set('otherCards', line.otherCards ?? 0)
  return out
}
const MIN_WHY = 20
const reasoned = (why: unknown): boolean => typeof why === 'string' && why.trim().length >= MIN_WHY
/** Every count of the file by its place, `<step> > card|others|page > <component>` or `<step> > otherCards`. */
function placesOf(file: CountsFile): Map<string, number> {
  const out = new Map<string, number>()
  for (const [stepName, line] of Object.entries(file.steps)) for (const [place, n] of numbersOf(line)) out.set(`${stepName}${SEP}${place}`, n)
  return out
}
/** Is the way from `had` up to `n` named at `at`: one entry, or several, each from where the last ended. */
function named(raised: readonly Raised[], at: string, had: number, n: number): boolean {
  let reach = had
  while (reach < n) {
    const next = raised.find((e) => e.at === at && e.from === reach && e.to > reach && reasoned(e.why))
    if (!next) return false
    reach = next.to
  }
  return reach === n
}
/**
 * The entries under "raised" that say more than the file holds, with no base to compare with: one that
 * ends above the count its place has now. Such an entry is true against the commit before the change
 * that lowered the count and false against any older one, so the land passed and the deep test failed.
 */
function saysMore(now: CountsFile): string[] {
  const has = placesOf(now)
  const top = new Map<string, Raised>()
  for (const e of now.raised ?? []) if (typeof e.at === 'string' && (top.get(e.at)?.to ?? -1) < e.to) top.set(e.at, e)
  const faults: string[] = []
  for (const [at, e] of top) {
    const n = has.get(at) ?? 0
    if (n < e.to) faults.push(`${at}: ${n} now, and its entry under "raised" ends at ${e.to}. A count lowered since it was named: ${n > e.from ? `write ${n} as the entry's "to"` : `take the entry out, nothing of the raise from ${e.from} is left`}`)
  }
  return faults
}
/** `now` against `base` (the file where this change started): the numbers that went up and the steps that are gone, each with no entry that says why. */
function wentUp(base: CountsFile | null, now: CountsFile): string[] {
  const faults: string[] = []
  for (const entry of [...(now.raised ?? []), ...(now.retired ?? [])]) {
    if (typeof entry.at !== 'string' || !reasoned(entry.why)) faults.push(`an entry under "raised" or "retired" names its place ("at") and gives a reason of ${MIN_WHY} letters or more ("why"): ${JSON.stringify(entry)}`)
  }
  faults.push(...saysMore(now))
  if (!base) return faults
  for (const [stepName, line] of Object.entries(now.steps)) {
    const was = base.steps[stepName]
    // A step the main line does not have is new: free.
    if (!was) continue
    const before = numbersOf(was)
    for (const [place, n] of numbersOf(line)) {
      const had = before.get(place) ?? 0
      const at = `${stepName}${SEP}${place}`
      if (n > had && !named(now.raised ?? [], at, had, n)) faults.push(`${at}: ${n}, ${had} on the main line. A count only goes down: find what draws it again, or name it under "raised" (from ${had}, to ${n}) with why`)
    }
  }
  for (const stepName of Object.keys(base.steps)) {
    if (!(stepName in now.steps) && !(now.retired ?? []).some((e) => e.at === stepName && reasoned(e.why))) faults.push(`${stepName}: a step of the main line, and not in this file. Put it back, or name it under "retired" with why`)
  }
  return faults
}

let mounted: { unmount: () => void } | null = null
let host: HTMLElement
const cardOf = (id: string) => host.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]`) as HTMLElement | null
const keysOf = (id: string): string => [...(cardOf(id)?.querySelectorAll('button[data-testid]') ?? [])].map((b) => `${b.getAttribute('data-testid')}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`).join(', ')
/** A box's Acknowledge and the card's Acknowledge all, the first that can be pressed. */
const BOX_KEY = 'button.org-thread-entry-ack:not([disabled])'
const ALL_KEY = '[data-testid="org-thread-ack-all"]:not([disabled])'
function keyOf(id: string, key: string): Element {
  const el = cardOf(id)?.querySelector(key)
  expect(el, `card ${id} has the key ${key}; its keys: ${keysOf(id)}`).toBeTruthy()
  return el!
}

/** Mount the pane and the chat (`chat`: as which host shows it) and wait until they are at rest: a second of app time at a go, until one passes with nothing drawn. */
async function open(chat: typeof Chat = Chat): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  bodies.take()
  await act(async () => { root.render(h(MemoryRouter, null, h(Pane), h(chat))); await settle(STEP_MS) })
  // Everything the mount draws until the page rests (the list mounts its cards over a few frames).
  const seen = { cards: new Set<string>(), all: {} as Record<string, number> }
  const note = (runs: BodyRuns) => {
    for (const [key, parts] of Object.entries(runs.within)) if ((parts.ThreadCard ?? 0) > 0) seen.cards.add(key)
    for (const [name, n] of Object.entries(runs.all)) seen.all[name] = (seen.all[name] ?? 0) + n
  }
  note(bodies.take())
  const late: string[] = []
  for (let seconds = 1; seconds <= REST_WITHIN_S; seconds++) {
    await act(async () => { await settle(STEP_MS) })
    const runs = bodies.take()
    if (runs.commits.length === 0) break
    note(runs)
    late.push(`second ${seconds}: ${runs.commits.map((c) => c.slice(0, 8).join(', ')).join(' | ')}`)
  }
  expect(late.length, `the page came to rest within ${REST_WITHIN_S} s of its mount. Drawn after it: ${late.join('; ')}`).toBeLessThan(REST_WITHIN_S)
  // The commit read saw what the steps then judge: every card on the page by its thread, and each leaf of the chat.
  const onPage = [...host.querySelectorAll('[data-testid="org-thread"]')].map((el) => el.getAttribute('data-thread-id')!)
  expect(onPage.length, 'the pane draws its cards').toBeGreaterThan(40)
  expect(onPage.filter((id) => !seen.cards.has(id)), 'cards on the page whose mount the commit read did not see, by thread').toEqual([])
  for (const part of LEAF_PARTS) expect(seen.all[part] ?? 0, `the commit read saw ${part} mount`).toBeGreaterThan(0)
  expect(host.querySelectorAll('[data-testid="bubble"]').length).toBe(BUBBLES_WITHOUT_CARDS + 2)
  expect(cardOf(PRESSED), 'the card the presses are made on is drawn').toBeTruthy()
  const hidden = host.querySelector('[data-testid="chat"] [data-testid="hidden-lines-text"]')!
  expect([...hidden.querySelectorAll('[data-testid="hidden-card-id"]')].map((el) => el.textContent), `the hidden lines link the ids of their two card lines: ${hidden.innerHTML}`).toEqual([PRESSED, NAMED])
}

beforeEach(() => {
  resetOrgThreadsForTest()
  bus.clear()
  api.list = fresh(MADE.list)
  api.patches = []
})
afterEach(async () => {
  await act(async () => { mounted?.unmount(); await settle(STEP_MS) })
  mounted = null
  page.state = null
  page.setOwner = null
  while (document.body.firstChild) document.body.firstChild.remove()
  vi.setSystemTime(AT)
})
afterAll(() => { bodies.stop(); vi.useRealTimers() })

/** The leaves of the chat a step drew, by component. */
const leavesDrawn = (drawn: BodyRuns): Record<string, number> => Object.fromEntries(LEAF_PARTS.filter((part) => (drawn.all[part] ?? 0) > 0).map((part) => [part, drawn.all[part]!]))

const RENAMED = 'Net the strawberry rows'
/** What a rename of NAMED draws of the chat: the two lines that print its title, once each. No other line, no hidden line, no message. */
const RENAME_DRAWS = { ReplyThreadLine: 1, FiledThreadLine: 1 }
/** The node renames the thread the chat's lines name: both lines print the title the node held, then the new one. Answers what the page drew for it. */
async function renameNamed(): Promise<BodyRuns> {
  const line = () => host.querySelector(`[data-testid="chat"] [data-testid="msg-reply-thread"][data-thread-id="${NAMED}"]`)?.textContent
  const filed = () => host.querySelector('[data-testid="chat"] [data-testid="msg-filed-thread"]')?.textContent
  expect(line(), 'the line prints the title the node holds, not the row\'s').toContain('One answer')
  const drawn = await step(() => {
    api.list = (api.list as OrgThread[]).map((t) => (t.id === NAMED ? { ...t, title: RENAMED, updatedAt: new Date().toISOString() } as OrgThread : t))
    emit('org-threads:changed', { taskId: NODE })
  })
  expect(line()).toContain(RENAMED)
  expect(filed()).toContain(RENAMED)
  return drawn
}

/**
 * The test of one step: `run` mounts, takes the step, and what it drew is held to the step's line
 * (`about`: the card the step is about). `leaves`: the chat's leaves the step may draw; none unless
 * said, whatever the line holds: a write of the node's threads that changes no title and leads no
 * id elsewhere draws no message of the chat.
 */
function stepIt(stepName: StepName, title: string, run: () => Promise<{ drawn: BodyRuns; about?: string; leaves?: Record<string, number> }>): void {
  tested.push(stepName)
  it(title, async () => {
    const { drawn, about, leaves = {} } = await run()
    expect(leavesDrawn(drawn), 'the leaves of the chat\'s messages this step drew').toEqual(leaves)
    const got = lineOf(drawn, about)
    expect(got, `the step drew ${JSON.stringify(got)}. More than its line of ${COUNTS_FILE} says: find what draws it. Fewer: the file is behind, lower it`).toEqual(whole(COUNTS.steps[stepName]))
  })
}

// 2026-12-25: his Acknowledge took a median of 235 ms to show in his browser, the counts, the groups and the other cards
// being drawn before the frame that shows it. The list and the write come once that frame is painted (ack-stay-store.tsx press).
describe('the frame after a press on a card', () => {
  const presses: Array<[string, string, () => string, string]> = [
    ['Acknowledge on its last box', BOX_KEY, () => PRESSED, 'a box'],
    ['Acknowledge all', ALL_KEY, () => MADE.three[7]!, 'the card'],
  ]
  it.each(presses)('%s: draws the pressed card and nothing else of the page', async (_name, key, card) => {
    await open()
    const id = card()
    bodies.take()
    await act(async () => { click(keyOf(id, key)) })
    const first = bodies.take().commits.find((c) => c.length)!
    expect(first.filter((name) => !name.endsWith(`@${id}`)), 'drawn before his press shows').toEqual([])
    expect(first.length, 'the card itself is drawn').toBeGreaterThan(0)
    expect(api.patches.length, 'the write waits for that frame').toBe(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(api.patches.length, 'and goes right after it').toBeGreaterThan(0)
  })
})

describe('a press in the Threads pane beside a chat, 80 threads', () => {
  stepIt('acknowledge a card\'s last box', 'an Acknowledge of a card\'s last answer', async () => {
    await open()
    const drawn = await step(() => click(keyOf(PRESSED, BOX_KEY)))
    expect(api.patches.length, 'his Acknowledge was sent').toBeGreaterThan(0)
    return { drawn, about: PRESSED }
  })

  stepIt('acknowledge a card\'s last box, five cards greyed', 'the same with five cards that each hold a greyed answer', async () => {
    await open()
    // One answer of each of five cards of three is acknowledged first: it stays, greyed, with its Undo.
    for (const id of MADE.three.slice(0, 5)) await step(() => click(keyOf(id, BOX_KEY)))
    expect(host.querySelectorAll('[data-ack-stay-box], .org-request-response[data-read]').length, 'five answers stay greyed').toBeGreaterThanOrEqual(5)
    const sent = api.patches.length
    const drawn = await step(() => click(keyOf(PRESSED, BOX_KEY)))
    expect(api.patches.length, 'his Acknowledge was sent').toBeGreaterThan(sent)
    return { drawn, about: PRESSED }
  })

  // A press on one card draws no card greyed before it, but the one pressed last: its Undo and Hide all go to this press.
  stepIt('acknowledge a card\'s last box, five cards greyed whole', 'the same with five cards greyed whole by Acknowledge all', async () => {
    await open()
    const five = MADE.three.slice(0, 5)
    // The test moves the clock a second a press, so the five are inside their minute (ACK_STAY_MS) and none has hidden itself.
    const greyed = () => five.filter((id) => cardOf(id)?.hasAttribute('data-ack-stay'))
    for (const id of five) await step(() => click(keyOf(id, ALL_KEY)))
    expect(greyed(), 'the five stand greyed whole').toEqual(five)
    const sent = api.patches.length
    const drawn = await step(() => click(keyOf(PRESSED, BOX_KEY)))
    expect(api.patches.length, 'his Acknowledge was sent').toBeGreaterThan(sent)
    expect(greyed(), 'and stand greyed after the press').toEqual(five)
    expect(Object.keys(drawn.within).filter((id) => id !== PRESSED), 'the one other card drawn is the one pressed last before').toEqual(five.slice(-1))
    return { drawn, about: PRESSED }
  })

  stepIt('acknowledge all of a card', 'Acknowledge all on a card of three answers', async () => {
    await open()
    const target = MADE.three[7]!
    const drawn = await step(() => click(keyOf(target, ALL_KEY)))
    expect(api.patches.length, 'his Acknowledge all was sent').toBeGreaterThan(0)
    return { drawn, about: target }
  })

  stepIt('the node\'s task is replaced, its thread counts alone changed', 'a status write of the node\'s own task (a new task object, other thread counts)', async () => {
    await open()
    const drawn = await step(() => page.setOwner!({ ...OWNER, updated_at: new Date().toISOString(), user_status: { threads: { needs: 0, answered: 49 } } }))
    return { drawn }
  })

  stepIt('the rows arrive again, equal', 'a read that brings every thread as it was draws nothing', async () => {
    await open()
    const before = page.state!.threads
    const drawn = await step(() => emit('_ws:reconnected', {}))
    expect(page.state!.threads, 'the list is the one held before').toBe(before)
    return { drawn }
  })

  stepIt('a thread the chat names is renamed', 'a thread renamed by its node shows its new title on the chat\'s lines that print it', async () => {
    await open()
    const drawn = await renameNamed()
    return { drawn, about: NAMED, leaves: RENAME_DRAWS }
  })
})

/**
 * The Tree draws every thread as a row (thread-cards-tree.tsx TreeFrame, thread-tree-row.ts): the rows
 * read one store that stays the same object, so one thread's change draws its own row and no other.
 * Counted here, never read from the source: a context value made new on each read of the node drew
 * every row again for one thread's change (2026-12-23).
 */
describe('one thread changes while the Tree shows, 80 threads', () => {
  stepIt('one thread changes while the Tree shows', 'a thread renamed by its node draws its own row, and no other row', async () => {
    await open()
    // The switch's Tree segment wraps a native radio: its change, as React holds it (linkedom sends no change a tracker reads).
    await step(() => (reactProps(host.querySelector('[data-testid="org-threads-view-tree"] input')!).onChange as () => void)())
    await step(() => {})
    const tree = host.querySelector('[data-testid="org-threads-tree"]')
    expect(tree, 'the Tree shows').toBeTruthy()
    const rows = [...tree!.querySelectorAll('li.org-thread-folded[data-thread-id]')]
    expect(rows.length, 'every open thread is a row of the Tree').toBeGreaterThan(40)
    expect(tree!.querySelectorAll('li.org-thread:not(.org-thread-folded)').length, 'no card is drawn whole in the Tree').toBe(0)
    const target = MADE.three[7]!
    const drawn = await step(() => {
      api.list = (api.list as OrgThread[]).map((t) => (t.id === target ? { ...t, title: RENAMED, updatedAt: new Date().toISOString() } as OrgThread : t))
      emit('org-threads:changed', { taskId: NODE })
    })
    expect(host.querySelector(`[data-testid="org-threads-tree"] li[data-thread-id="${target}"] [data-testid="org-thread-title"]`)?.textContent, 'its row shows the new title').toContain(RENAMED)
    // The claim itself, whatever the line holds: its own row drew, and no other row did.
    const line = lineOf(drawn, target)
    expect(line.card?.ThreadFoldedItem ?? 0, 'its own row drew').toBeGreaterThan(0)
    expect(line.otherCards, `rows of other threads that drew: ${JSON.stringify(line.others)}`).toBe(0)
    return { drawn, about: target }
  })
})

describe('the chat\'s leaves follow the node\'s threads', () => {
  it('a thread merged into another: the hidden line\'s id and the message\'s cards lead to the thread it lives in now', async () => {
    await open()
    const into = MADE.one[12]!
    const ids = () => host.querySelector(`[data-testid="chat"] [data-testid="bubble"][data-card-ids^="${NAMED}"]`)?.getAttribute('data-card-ids')
    expect(ids()).toBe(NAMED)
    const drawn = await step(() => {
      api.list = (api.list as OrgThread[]).filter((t) => t.id !== NAMED).map((t) => (t.id === into ? { ...t, was: [NAMED] } as OrgThread : t))
      emit('org-threads:changed', { taskId: NODE })
    })
    expect(ids(), 'the message asks again and holds both ids').toBe(`${NAMED} ${into}`)
    // The message whose cards moved and the hidden lines that hold the id drew; no message without cards did.
    expect(drawn.all.MessageCards, 'only the message whose card moved drew').toBe(1)
    expect(drawn.all.HiddenPieces).toBe(1)
  })

  it('a chat with no task of its own under an Org node reads the node\'s threads the host hands down: a renamed thread shows its new title on its lines', async () => {
    await open(NodeChat)
    const drawn = await renameNamed()
    expect(leavesDrawn(drawn), 'the leaves of the chat\'s messages the rename drew').toEqual(RENAME_DRAWS)
  })
})

describe('the chat reads the node\'s threads through one selector', () => {
  const SRC = path.join(REPO, 'web/src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
  const named = files(SRC).map((f) => ({ file: path.relative(REPO, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') })).filter((f) => /\bReplyThreadsContext\b/.test(f.text))

  it('the context is named by the file that makes it and the two that hand it down, and read in useThreadsOf alone', () => {
    // A new reader asks through useThreadsOf (it draws when its answer changed), never the context: a
    // reader of the context itself draws at every write of a thread, with every message that holds it.
    expect(named.map((f) => f.file).sort()).toEqual([
      'web/src/components/org/OrgNodeDetail.tsx',
      'web/src/components/sessions/reply-thread-line.tsx',
      'web/src/components/sessions/threads-of-chat.tsx',
    ])
    const reads = named.flatMap((f) => [...f.text.matchAll(/useContext\(ReplyThreadsContext\)/g)].map(() => f.file))
    // useThreadsOf, and the pane's own pass of the host's value (ThreadsOfChat with no task).
    expect(reads.sort()).toEqual(['web/src/components/sessions/reply-thread-line.tsx', 'web/src/components/sessions/threads-of-chat.tsx'])
  })

  it('what is handed down is where the threads are kept (useThreadsSource), never the list', () => {
    const given = named.flatMap((f) => [...f.text.matchAll(/<ReplyThreadsContext\.Provider value=\{([^}]*)\}/g)].map((m) => `${f.file}: ${m[1]}`))
    expect(given.sort()).toEqual(['web/src/components/org/OrgNodeDetail.tsx: chatThreads', 'web/src/components/sessions/threads-of-chat.tsx: taskId ? own : outer'])
    for (const f of named.filter((x) => !x.file.endsWith('reply-thread-line.tsx'))) expect(f.text, f.file).toMatch(/= useThreadsSource\(/)
  })

  it('the Org node hands down the threads it reads: its source is asked for the node and the switch its own read is', () => {
    // Its chat is not mounted here (NodeChat stands in for it), so what it passes is held by its text.
    const node = named.find((f) => f.file.endsWith('/OrgNodeDetail.tsx'))!.text
    const read = /= useOrgThreads\((\w+, \w+)/.exec(node)?.[1]
    expect(read, 'the node reads its threads').toBeTruthy()
    expect(/const chatThreads = useThreadsSource\(([^)]*)\)/.exec(node)?.[1]).toBe(read)
  })

  it('every leaf that asks is one of this file\'s chat: a new one joins LEAVES above', () => {
    const askers = files(SRC).map((f) => ({ file: path.relative(REPO, f).split(path.sep).join('/'), n: (fs.readFileSync(f, 'utf8').match(/\buseThreadsOf\(/g) ?? []).length })).filter((f) => f.n > 0)
    expect(Object.fromEntries(askers.map((f) => [f.file, f.n]))).toEqual({
      'web/src/components/sessions/card-rows.ts': 1,
      'web/src/components/sessions/chat-cards.tsx': 1,
      'web/src/components/sessions/hidden-card-lines.tsx': 2,
      'web/src/components/sessions/reply-thread-line.tsx': 1,
    })
  })
})

describe('the counts', () => {
  it('hold a line for every step of this file and for nothing else, and every step has its test', () => {
    expect(Object.keys(COUNTS.steps).sort()).toEqual([...STEPS].sort())
    expect([...tested].sort()).toEqual([...STEPS].sort())
    for (const line of Object.values(COUNTS.steps)) for (const [place, n] of numbersOf(line)) expect(Number.isInteger(n) && n >= 0, place).toBe(true)
  })

  it('only go down, against the main line: a higher number or a step that is gone has an entry that says why', () => {
    const at = atBase(COUNTS_FILE)
    console.info(`[threads-pane-press-draws] ${baseLine(COUNTS_FILE, at)}`)
    expect(at.unreadable, 'the ratchet would compare nothing: the base this run was named is not here, or git gave no text for its counts').toBeNull()
    expect(wentUp(at.text ? JSON.parse(at.text) as CountsFile : null, COUNTS)).toEqual([])
  })

  it('the rule catches a number raised, one newly named and a step dropped, and lets a lowered one, a new step and a reasoned entry through', () => {
    const WHY = 'the head was split out of the list: the same work under two names'
    const base: CountsFile = { steps: { press: { card: { Card: 2 }, others: {}, otherCards: 0, page: { List: 3 } }, read: {} } }
    expect(wentUp(base, { steps: { press: { card: { Card: 1 }, page: { List: 3 } }, read: {}, 'a new step': { page: { List: 9 } } } })).toEqual([])
    expect(wentUp(base, { steps: { press: { card: { Card: 3 }, others: { Label: 5 }, otherCards: 5, page: { List: 3 } }, read: {} } })).toEqual([
      'press > card > Card: 3, 2 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 2, to 3) with why',
      'press > others > Label: 5, 0 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 0, to 5) with why',
      'press > otherCards: 5, 0 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 0, to 5) with why',
    ])
    expect(wentUp(base, { steps: { press: { card: { Card: 3 }, page: { List: 3 } }, read: {} }, raised: [{ at: 'press > card > Card', from: 2, to: 3, why: WHY }] })).toEqual([])
    expect(wentUp(base, { steps: { press: base.steps.press! } })).toEqual(['read: a step of the main line, and not in this file. Put it back, or name it under "retired" with why'])
    expect(wentUp(base, { steps: { press: base.steps.press! }, retired: [{ at: 'read', why: WHY }] })).toEqual([])
    expect(wentUp(null, { steps: { press: { card: { Card: 9 } } } }), 'nothing to compare with').toEqual([])
  })

  it('the rule catches an entry that ends above the count its place has now, with any base or none, and follows two raises of one place', () => {
    const WHY = 'the head was split out of the list: the same work under two names'
    const base: CountsFile = { steps: { press: { card: { Card: 2 }, others: {}, otherCards: 0, page: { List: 3 } } } }
    const raised = (from: number, to: number) => ({ at: 'press > card > Card', from, to, why: WHY })
    // Lowered from 5 to 4 after the raise to 5 was named: green against the commit before, red against the base of the raise.
    const lowered: CountsFile = { steps: { press: { card: { Card: 4 }, page: { List: 3 } } }, raised: [raised(2, 5)] }
    const said = 'press > card > Card: 4 now, and its entry under "raised" ends at 5. A count lowered since it was named: write 4 as the entry\'s "to"'
    expect(wentUp({ steps: { press: { card: { Card: 5 }, page: { List: 3 } } } }, lowered), 'against the commit before').toEqual([said])
    expect(wentUp(null, lowered), 'with nothing to compare with').toEqual([said])
    expect(wentUp(base, lowered), 'against the base of the raise').toEqual([said, 'press > card > Card: 4, 2 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 2, to 4) with why'])
    expect(wentUp(base, { ...lowered, raised: [raised(2, 4)] }), 'its entry rewritten').toEqual([])
    // Lowered to where it was, or gone: nothing of the raise is left.
    for (const card of [{ Card: 2 }, {}]) {
      expect(wentUp(base, { steps: { press: { card, page: { List: 3 } } }, raised: [raised(2, 5)] })).toEqual([`press > card > Card: ${'Card' in card ? 2 : 0} now, and its entry under "raised" ends at 5. A count lowered since it was named: take the entry out, nothing of the raise from 2 is left`])
    }
    // Raised twice: an entry for each, the second from where the first ended, read against either base.
    const twice: CountsFile = { steps: { press: { card: { Card: 5 }, page: { List: 3 } } }, raised: [raised(2, 3), raised(3, 5)] }
    expect(wentUp(base, twice), 'against the older base').toEqual([])
    expect(wentUp({ steps: { press: { card: { Card: 3 }, page: { List: 3 } } } }, twice), 'against the commit before the second').toEqual([])
    expect(wentUp(base, { ...twice, raised: [raised(2, 3), raised(4, 5)] }), 'a raise from 3 to 4 nobody named').toEqual(['press > card > Card: 5, 2 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 2, to 5) with why'])
    // A count back up after it was lowered needs its own entry: the first raise does not cover it.
    expect(wentUp({ steps: { press: { card: { Card: 4 }, page: { List: 3 } } } }, { steps: { press: { card: { Card: 5 }, page: { List: 3 } } }, raised: [raised(2, 4)] })).toEqual(['press > card > Card: 5, 4 on the main line. A count only goes down: find what draws it again, or name it under "raised" (from 4, to 5) with why'])
  })
})

describe('a land that changes the app runs this file', () => {
  it('for any file under the watched tree', () => {
    for (const changed of [`${WATCHED}/components/a-leaf-added-tomorrow.tsx`, `${WATCHED}/App.tsx`]) expect(landReach(import.meta.filename, changed), changed).not.toBeNull()
  })
})
