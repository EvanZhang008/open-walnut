/**
 * A card closed past its week is in no list of its node, and a surface that names it by its id draws it
 * (web/src/components/org/named-threads.ts): read by that id once, kept beside the node's rows. Every other surface of
 * the node keeps the very list it had; reopened, the card is in that list in the same frame. A card the list holds is
 * never read by its id. The id of a card merged into another names that other card: never a second copy of it.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const api = vi.hoisted(() => ({ list: [] as unknown[], one: new Map<string, unknown>(), asked: [] as string[], fails: false, holdOne: null as Promise<void> | null, holdPatch: null as Promise<void> | null, patched: null as unknown }))
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: async () => copy(api.list),
  fetchOrgThread: async (_node: string, id: string) => { api.asked.push(id); await api.holdOne; if (api.fails) return undefined; return api.one.has(id) ? copy(api.one.get(id)) : null },
  patchOrgThread: async () => { await api.holdPatch; return { thread: copy(api.patched) } },
  forgetHeldThreads: () => undefined,
}))
const bus = vi.hoisted(() => ({ on: new Map<string, (d: unknown) => void>() }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (d: unknown) => void) => { bus.on.set(name, fn) } }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: () => false, experimentalOn: () => false }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

// The topic's side panel: its host's thread alone is drawn here.
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/common/AgentText', () => ({ AgentText: ({ text }: { text: string }) => text }))
vi.mock('../../web/src/components/topics/MemberPicker', () => ({ MemberPicker: () => null }))
vi.mock('../../web/src/components/topics/TopicMailFrom', () => ({ TopicMailFrom: () => null }))
vi.mock('../../web/src/components/topics/TopicAvatars', () => ({ MemberAvatar: () => null }))
vi.mock('../../web/src/components/topics/useMailAccounts', () => ({ useMailAccounts: () => ({ accounts: [] }), mailboxWords: () => '' }))

const { TopicSidePanel } = await import('../../web/src/components/topics/TopicSidePanel')
const { useOrgThreads, useThreadsNamed, orgThreadsNow, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { askThreadFocus, endThreadFocus, useThreadAsked } = await import('../../web/src/components/org/thread-focus')

const NODE = 'garden-1', OPEN = 'th-00000000aa01', OLD = 'th-00000000aa02', NONE = 'th-00000000aa03', INTO = 'th-00000000aa05', THIRD = 'th-00000000aa06'
const card = (id: string, more: object = {}) => ({ id, title: `Bed ${id.slice(-1)}`, state: 'answered', messages: [], createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z', ...more }) as unknown as OrgThread
const old = (more: object = {}) => card(OLD, { closed: { how: 'acked', at: '2026-01-05T00:00:00.000Z', by: 'human' }, ...more })
const closed = (id: string, more: object = {}) => ({ ...old(), id, title: `Bed ${id.slice(-1)}`, ...more }) as unknown as OrgThread
/** The record a merge left of OLD, as it is stored and served while the card it went into is out of sight too. */
const record = (into: string, more: object = {}) => old({ messages: [], mergedInto: { id: into, title: 'Bed 5', at: '2026-01-05T00:00:00.000Z', by: 'human', ...more } })
type State = ReturnType<typeof useOrgThreads>
let list: State, one: State | null, drew: number, rows: ReturnType<typeof useThreadsNamed> | null
function List({ asked }: { asked?: string }) { drew++; list = useOrgThreads(NODE, true, { asked }); return null }
function Card({ id }: { id: string }) { one = useOrgThreads(NODE, true, { card: id }); return null }
function Hits({ ids }: { ids: string[] }) { rows = useThreadsNamed(NODE, ids); return null }
let root: ReturnType<typeof createRoot>
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const draw = async (...els: Parameters<typeof createElement>[]) => { await act(async () => { root.render(createElement('div', null, ...els.map((e, i) => createElement(e[0], { key: i, ...e[1] as object })))) }); await settle() }
/** A change of the node is told, of the card `threadId` or of several (none), and the list is read for it. */
const changes = async (threadId?: string, kind = 'updated') => { await act(async () => { bus.on.get('org-threads:changed')!({ taskId: NODE, kind, ...(threadId ? { threadId } : {}) }) }); await settle() }
/** The node's list read once more, as after a reconnect. */
const readAgain = async () => { await act(async () => { bus.on.get('_ws:reconnected')!(undefined) }); await settle() }
const ids = (s: State | null) => s?.threads?.map((t) => t.id) ?? null

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => {
  resetOrgThreadsForTest()
  Object.assign(api, { list: [card(OPEN)], one: new Map([[OLD, old()]]), asked: [], fails: false, holdOne: null, holdPatch: null, patched: null })
  one = null; rows = null; drew = 0
  const box = document.createElement('div')
  document.body.replaceChildren(box)
  root = createRoot(box)
})
afterEach(async () => { await act(async () => { root.unmount() }) })

it('who names it draws it; the list beside it and its draws are as they were', async () => {
  await draw([List as never, {}])
  const was = list.threads, count = drew
  let answered!: () => void
  api.holdOne = new Promise((r) => { answered = r })
  await draw([List as never, {}], [Card as never, { id: OLD }])
  expect(one!.threads, 'looked for: not read yet, never "not there"').toBeNull()
  answered(); await settle()
  expect(ids(one)).toEqual([OPEN, OLD])
  expect(list.threads).toBe(was)
  expect(orgThreadsNow(NODE)).toBe(was)
  // One draw for the parent's own, none for the card read beside it.
  expect(drew - count).toBe(1)
  expect(api.asked).toEqual([OLD])
  // The list read again: the card stays, read no second time.
  await readAgain()
  expect(ids(one)).toEqual([OPEN, OLD])
  expect(list.threads).toBe(was)
  expect(api.asked).toEqual([OLD])
})

it('a card the list holds is never read by its id, and an id no card has ends as not there, asked for once', async () => {
  await draw([Card as never, { id: OPEN }])
  expect([ids(one), api.asked]).toEqual([[OPEN], []])
  await draw([Card as never, { id: NONE }])
  expect(ids(one)).toEqual([OPEN])
  await readAgain(); await readAgain()
  expect(api.asked).toEqual([NONE])
  expect(ids(one)).toEqual([OPEN])
})

it('a read by id that failed says nothing of the card: the next read of the list asks once more', async () => {
  api.fails = true
  await draw([Card as never, { id: OLD }])
  expect([ids(one), api.asked.length]).toEqual([[OPEN], 1])
  await readAgain()
  expect([ids(one), api.asked.length]).toEqual([[OPEN], 2])
  api.fails = false
  await readAgain()
  expect([ids(one), api.asked.length]).toEqual([[OPEN, OLD], 3])
  await readAgain()
  expect(api.asked.length).toBe(3)
})

it('reopened it is in the list in the same frame, and the next read keeps it there as one card', async () => {
  await draw([List as never, {}], [Card as never, { id: OLD }])
  let saved!: () => void
  api.holdPatch = new Promise((r) => { saved = r })
  api.patched = card(OLD)
  await act(async () => { void one!.update(OLD, { reopen: true }) }); await settle()
  expect(ids(list)).toEqual([OPEN, OLD])
  expect(ids(one)).toEqual([OPEN, OLD])
  expect(list.threads!.find((t) => t.id === OLD)!.closed).toBeFalsy()
  api.list = [card(OLD), card(OPEN)]
  saved(); await settle()
  expect(ids(list)!.filter((id) => id === OLD)).toEqual([OLD])
  expect(ids(one)!.filter((id) => id === OLD)).toEqual([OLD])
})

it('a list asked for it draws its cards meanwhile and has it until another is asked for', async () => {
  let answered!: () => void
  await draw([List as never, {}])
  api.holdOne = new Promise((r) => { answered = r })
  await draw([List as never, { asked: OLD }])
  expect(ids(list)).toEqual([OPEN])
  answered(); await settle()
  expect(ids(list)).toEqual([OPEN, OLD])
  await draw([List as never, { asked: OPEN }])
  expect(ids(list)).toEqual([OPEN])
})

it('what a view was asked for: nothing with no node yet, then the last ask on its node, kept past the ask, never another node\'s', async () => {
  let asked: string | null | undefined
  const View = ({ node }: { node?: string }) => { asked = useThreadAsked(node); return null }
  await draw([View as never, {}])
  expect(asked).toBeNull()
  await draw([View as never, { node: NODE }])
  expect(asked).toBeNull()
  await act(async () => { askThreadFocus(NODE, OLD) })
  expect(asked).toBe(OLD)
  endThreadFocus(NODE)
  await draw([View as never, { node: NODE }])
  expect(asked).toBe(OLD)
  await act(async () => { askThreadFocus(NODE, OPEN) })
  expect(asked).toBe(OPEN)
  await draw([View as never, { node: 'garden-2' }])
  expect(asked).toBeNull()
  await draw([View as never, {}])
  expect(asked).toBeNull()
})

it('hits name several at once, and the list keeps the very rows it had', async () => {
  const more = 'th-00000000aa04'
  api.one.set(more, { ...old(), id: more })
  await draw([List as never, {}])
  const was = list.threads
  await draw([List as never, {}], [Hits as never, { ids: [OLD, more] }])
  expect(rows!.rows.map((t) => t.id).sort()).toEqual([OLD, more])
  expect(rows!.looking).toBe(false)
  expect(list.threads).toBe(was)
})

it('the id of a card merged into one the list holds names that one: there once, asked for once, and so is another old card beside it', async () => {
  api.list = [card(OPEN), closed(INTO)]
  api.one = new Map([[OLD, closed(INTO)], [THIRD, closed(THIRD)]])
  await draw([List as never, { asked: OLD }], [Card as never, { id: OLD }])
  expect([ids(list), ids(one)]).toEqual([[OPEN, INTO], [OPEN, INTO]])
  expect([list.went, one!.went]).toEqual([{ from: OLD, to: INTO }, { from: OLD, to: INTO }])
  const went = list.went
  for (let i = 0; i < 5; i++) { api.list = [card(OPEN, { title: `Bed by wall ${i}` }), closed(INTO)]; await readAgain(); await changes(INTO) }
  expect(ids(list)).toEqual([OPEN, INTO])
  expect(list.went).toBe(went)
  expect(api.asked).toEqual([OLD])
  await draw([List as never, { asked: THIRD }])
  expect(ids(list)).toEqual([OPEN, INTO, THIRD])
  expect(list.went).toBeUndefined()
  await readAgain()
  expect([ids(list), api.asked]).toEqual([[OPEN, INTO, THIRD], [OLD, THIRD]])
})

it.each([['the card it went into', () => closed(INTO)], ['the record its merge left', () => record(INTO)]])('merged into a card that is an old one itself, answered with %s: that card is drawn, never the record', async (_what, answer) => {
  api.one = new Map([[OLD, answer()], [INTO, closed(INTO)]])
  await draw([List as never, {}], [Card as never, { id: OLD }])
  expect([ids(list), ids(one), one!.went]).toEqual([[OPEN], [OPEN, INTO], { from: OLD, to: INTO }])
  const asked = [...api.asked]
  await readAgain(); await readAgain()
  expect([ids(one), api.asked]).toEqual([[OPEN, INTO], asked])
  // Named no more: nothing of it stays with the node's rows.
  await draw([List as never, {}])
  await draw([List as never, {}], [Card as never, { id: OPEN }])
  await readAgain()
  expect(ids(one)).toEqual([OPEN])
})

it('until the card it went into is read, it is looked for, never "not there"', async () => {
  let answered!: () => void
  api.one = new Map([[OLD, record(INTO)], [INTO, closed(INTO)]])
  const seen: (string[] | null)[] = []
  const Seen = () => { const s = useOrgThreads(NODE, true, { card: OLD }); seen.push(s.threads?.map((t) => t.id) ?? null); return null }
  api.holdOne = new Promise((r) => { answered = r })
  await draw([List as never, {}])
  await draw([List as never, {}], [Seen as never, {}])
  answered(); await settle()
  expect(seen.at(-1)).toEqual([OPEN, INTO])
  expect(seen.slice(0, -1).every((x) => x === null)).toBe(true)
})

it('merged into a card of another task, its record here says so, as before', async () => {
  api.one = new Map([[OLD, record(INTO, { task: 'garden-2', taskTitle: 'Shed' })]])
  await draw([Card as never, { id: OLD }])
  expect([ids(one), one!.went, api.asked]).toEqual([[OPEN, OLD], undefined, [OLD]])
})

it('an old card on the page is read again when a change names it, and no other change reads it', async () => {
  await draw([List as never, {}], [Card as never, { id: OLD }])
  const shown = () => one!.threads!.find((t) => t.id === OLD)
  api.one.set(OLD, old({ title: 'Bed by the gate' }))
  await changes(OPEN)
  expect([shown()!.title, api.asked.length]).toEqual(['Bed 2', 1])
  await changes(OLD)
  expect([shown()!.title, api.asked.length]).toEqual(['Bed by the gate', 2])
  // One write on several cards names none.
  api.one.set(OLD, old({ title: 'Bed by the pond' }))
  await changes()
  expect([shown()!.title, api.asked.length]).toEqual(['Bed by the pond', 3])
  await changes(undefined, 'cards-read'); await changes(OLD, 'marked')
  expect(api.asked.length).toBe(3)
  // Merged elsewhere: it names the card it went into from then on.
  api.one.set(OLD, closed(INTO))
  await changes(OLD)
  expect([ids(one), one!.went]).toEqual([[OPEN, INTO], { from: OLD, to: INTO }])
  // That one deleted: gone.
  api.one.delete(OLD); api.one.delete(INTO)
  await changes(INTO)
  expect(ids(one)).toEqual([OPEN])
  expect(ids(list)).toEqual([OPEN])
})

it('a change told of while its read is out is read after it', async () => {
  let answered!: () => void
  await draw([Card as never, { id: OLD }])
  api.holdOne = new Promise((r) => { answered = r })
  await changes(OLD)
  await changes(OLD)
  expect(api.asked.length).toBe(2)
  answered(); await settle()
  expect(api.asked.length).toBe(3)
  await readAgain()
  expect(api.asked.length).toBe(3)
})

it('a topic whose host thread was merged into another says where that one stands', async () => {
  const into = closed(INTO, { reply: 'Straw on every bed.' })
  api.list = [card(OPEN), into]
  api.one = new Map([[OLD, into]])
  await draw([TopicSidePanel as never, { topic: { id: 'topic-1', title: 'Mulch', members: [], thread: { node: NODE, threadId: OLD } }, actions: {} }])
  expect(document.querySelector('[data-testid="topic-host-thread"]')!.textContent).toContain('Straw on every bed.')
  expect(document.querySelector('[data-testid="topic-host-thread-state"]')!.textContent).toBe('State: closed')
})
