/**
 * The task store mounted with real React for the typing-hold tests: the real useTasks and
 * TasksProvider over a made-up server, a page that reads the whole list as MainPage does (and
 * counts its draws), a memo list under it as TodoPanel is, and a text box with its own state.
 *
 * Each call of `loadTypingStore` takes a fresh copy of every module (the store, the typing watch,
 * React), so two runs of one script never share a write, an echo guard or a burst. The test file
 * registers the mocks itself (vi.mock is per file): the list is at the head of tests/web/typing-holds-list-writes.test.ts.
 */
import { parseHTML } from 'linkedom'
import { vi } from 'vitest'

export type Row = Record<string, unknown> & { id: string }

const AT = Date.parse('2026-11-06T00:00:00.000Z')
export const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, title: id.toUpperCase(), project: '', status: 'active', phase: 'IN_PROGRESS', priority: 'none',
  created_at: new Date(AT).toISOString(), updated_at: new Date(AT).toISOString(), ...over,
})
export const stamp = (n: number) => new Date(AT + n * 1000).toISOString()

/**
 * What an order written from `drawn` (the rows a surface drew, in their new order) did wrong, of
 * `before`, the store's own order when it was written: a row it did not draw left out or moved,
 * a row the store did not hold named, the drawn rows not in the order he gave them. `after`: the
 * order written (the one sent, or the store's own afterwards).
 */
export function orderFaults(what: string, before: readonly string[], drawn: readonly string[], after: readonly string[]): string[] {
  const wrong: string[] = []
  const seen = new Set(drawn)
  for (const id of after) if (!before.includes(id)) wrong.push(`${what}: names ${id}, which the store does not hold`)
  if (new Set(after).size !== after.length) wrong.push(`${what}: names a row twice`)
  for (const id of before) {
    if (seen.has(id)) { if (!after.includes(id)) wrong.push(`${what}: ${id}, which he drew, is left out`); continue }
    if (!after.includes(id)) wrong.push(`${what}: ${id}, which the surface did not draw, is left out`)
    else if (after.indexOf(id) !== before.indexOf(id)) wrong.push(`${what}: ${id}, which the surface did not draw, moved from place ${before.indexOf(id)} to ${after.indexOf(id)}`)
  }
  const kept = after.filter((id) => seen.has(id))
  if (kept.join() !== drawn.filter((id) => before.includes(id)).join()) wrong.push(`${what}: the drawn rows are not in the order he gave them`)
  return wrong
}

/** The made-up server: the rows a list read answers, and what the page's writes did to them. */
export interface FakeServer {
  rows: Row[]
  ids: number
  /** A list read waits for this before it answers. */
  hold?: Promise<void> | null
  /** A create answers this long after it was sent (0: at once). */
  createMs?: number
  /** The same for an update of a task. */
  updateMs?: number
  /** How many completed rows a list read says it left out (none when not set). */
  completedHidden?: number
}

/** What the mocks of a test file hand the store (made with vi.hoisted in that file). */
export interface TypingStoreMocks {
  server: FakeServer
  handlers: Map<string, (data: unknown) => void>
}

export function tasksApiMock(m: TypingStoreMocks) {
  const patch = (id: string, fields: Record<string, unknown>) => {
    const i = m.server.rows.findIndex((r) => r.id === id)
    if (i >= 0) m.server.rows[i] = { ...m.server.rows[i]!, ...fields }
    return m.server.rows[i]
  }
  return {
    RECENT_COMPLETED_DAYS: 7,
    fetchTaskList: vi.fn(async (opts?: { onDispatch?: () => void }) => {
      opts?.onDispatch?.()
      if (m.server.hold) await m.server.hold
      return { tasks: m.server.rows.map((r) => ({ ...r })), completedHidden: m.server.completedHidden ?? 0 }
    }),
    fetchTasksByIds: vi.fn(async (ids: string[]) => m.server.rows.filter((r) => ids.includes(r.id)).map((r) => ({ ...r }))),
    fetchTasksBulk: vi.fn(async () => []),
    fetchTaskGroups: vi.fn(async () => []),
    updateTask: vi.fn(async (id: string, updates: Record<string, unknown>) => {
      if (m.server.updateMs) await new Promise((r) => setTimeout(r, m.server.updateMs))
      return { ...patch(id, updates) }
    }),
    createTask: vi.fn(async (input: Record<string, unknown>) => {
      if (m.server.createMs) await new Promise((r) => setTimeout(r, m.server.createMs))
      const made = row(`made-${++m.server.ids}`, { title: String(input.title ?? ''), project: String(input.project ?? ''), phase: 'TODO' })
      m.server.rows = [made, ...m.server.rows]
      return { ...made }
    }),
    deleteTask: vi.fn(async (id: string) => { m.server.rows = m.server.rows.filter((r) => r.id !== id) }),
    reorderTasks: vi.fn(async () => {}),
    completeTask: vi.fn(async (id: string) => ({ ...patch(id, { phase: 'COMPLETE', status: 'done' }) })),
    // The server's toggle: whichever side its own row is on, the other.
    toggleCompleteTask: vi.fn(async (id: string) => {
      const done = m.server.rows.find((r) => r.id === id)?.phase === 'COMPLETE'
      return { ...patch(id, done ? { phase: 'TODO', status: 'todo' } : { phase: 'COMPLETE', status: 'done' }) }
    }),
  }
}

type ReactModule = typeof import('../../web/node_modules/react/index.js')
type TasksContextModule = typeof import('../../web/src/contexts/TasksContext')
type TypingModule = typeof import('../../web/src/utils/typing-now')

export interface TypingStore {
  React: ReactModule
  typing: TypingModule
  ctx: () => ReturnType<TasksContextModule['useTasksContext']>
  /** How often the page and the list under it ran, the box, and the provider's own body (the store's hook). */
  draws: { page: number; list: number; box: number; readonly provider: number }
  /** The list the page shows now. */
  shown: () => Row[]
  /** A server event, as the socket hands it to the store. */
  emit: (name: string, data: unknown) => void
  /** A key in the box: the typing watch hears it first, then the box's own handler sets its state. */
  key: () => void
  /** A keydown as the page's engine sends it, through the document: only the listeners that
   *  `installTypingWatch` put there tell the watch of it, then the box takes it. `init`: the
   *  event's own fields. */
  realKey: (init?: Record<string, unknown>) => void
  /** The pointer going down on `target` (the page's body when none is given), coming up, taken
   *  away or opening a menu, the same way: through the listeners the watch put on the document. */
  realPointer: (type: 'pointerdown' | 'pointerup' | 'pointercancel' | 'contextmenu', target?: unknown) => void
  /** Every listener put on the document since the store was loaded, and whether it captures. */
  docListeners: () => Array<{ type: string; capture: boolean }>
  doc: Document
  boxText: () => string
  act: (fn: () => void | Promise<void>) => Promise<void>
  /** From here React runs on its own scheduler, as in the page (no act). */
  ownScheduler: () => void
  unmount: () => Promise<void>
}

const g = globalThis as unknown as Record<string, unknown>

/**
 * `burnMs`: what the page's and the list's bodies each cost (a busy wait), so a draw of them is
 * more than one of the scheduler's 5 ms slices, as a heavy page's are.
 */
export async function loadTypingStore(m: TypingStoreMocks, opts: { burnMs?: number } = {}): Promise<TypingStore> {
  vi.resetModules()
  m.handlers.clear()
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  const React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { TasksProvider, useTasksContext } = await import('../../web/src/contexts/TasksContext')
  const typing = await import('../../web/src/utils/typing-now')
  const { createElement, memo, useLayoutEffect, useState, act } = React

  const burn = () => { if (!opts.burnMs) return; const t = performance.now(); while (performance.now() - t < opts.burnMs) { /* a heavy body */ } }
  // The app's own draw counter (utils/render-count.ts) counts the provider's body for a page that asks.
  const counts: Record<string, number> = {}
  g.__walnutRenderCounts = counts
  const draws = { page: 0, list: 0, box: 0, get provider() { return counts.TasksProvider ?? 0 } }
  let latest: ReturnType<typeof useTasksContext> | null = null
  const List = memo(function List({ tasks }: { tasks: readonly unknown[] }) { draws.list++; burn(); return createElement('ul', null, String(tasks.length)) })
  // What the page shows is what it committed: a draw React drops leaves nothing behind.
  function Page() {
    const ctx = useTasksContext()
    draws.page++
    burn()
    useLayoutEffect(() => { latest = ctx })
    return createElement(List, { tasks: ctx.tasks })
  }
  function Box() {
    const [text, setText] = useState('')
    draws.box++
    return createElement('input', { id: 'box', 'data-text': text, onKeyDown: () => setText((t: string) => t + 'x') })
  }

  const doc = dom.document as unknown as Document
  const onDoc: Array<{ type: string; fn: (e: unknown) => void; capture: boolean }> = []
  const add = doc.addEventListener.bind(doc)
  doc.addEventListener = ((type: string, fn: (e: unknown) => void, opts?: boolean | { capture?: boolean }) => {
    onDoc.push({ type, fn, capture: opts === true || (typeof opts === 'object' && opts?.capture === true) })
    add(type, fn as EventListener, opts)
  }) as typeof doc.addEventListener
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  await act(async () => { root.render(createElement(TasksProvider, null, createElement(Page), createElement(Box))) })
  await act(async () => { await Promise.resolve() })

  return {
    React, typing, draws,
    ctx: () => latest!,
    shown: () => latest!.tasks as unknown as Row[],
    emit: (name, data) => { m.handlers.get(name)!(data) },
    key: () => {
      // The page's engines name the event being handled (window.event), which is how React knows a
      // write made in a plain listener came from a key.
      const win = dom.window as unknown as { event?: unknown; Event: typeof Event }
      win.event = { type: 'keydown' }
      try { typing.typed() } finally { win.event = undefined }
      doc.getElementById('box')!.dispatchEvent(new win.Event('keydown', { bubbles: true }))
    },
    realKey: (init = {}) => {
      const win = dom.window as unknown as { event?: unknown; Event: typeof Event }
      const box = doc.getElementById('box')!
      // What an engine hands a listener for a key the person pressed. An event made here can
      // never be trusted, so the document's own keydown listeners are called with it by hand:
      // they are the ones installTypingWatch registered, or none.
      const e = { type: 'keydown', isTrusted: true, key: 'a', keyCode: 65, target: box, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, defaultPrevented: false, ...init }
      win.event = e
      try { for (const l of onDoc) if (l.type === 'keydown') l.fn(e) } finally { win.event = undefined }
      box.dispatchEvent(new win.Event('keydown', { bubbles: true }))
    },
    realPointer: (type, target = doc.body) => { for (const l of onDoc) if (l.type === type) l.fn({ type, isTrusted: true, target }) },
    docListeners: () => onDoc.map(({ type, capture }) => ({ type, capture })),
    doc,
    boxText: () => doc.getElementById('box')!.getAttribute('data-text') ?? '',
    act: (fn) => act(async () => { await fn() }),
    ownScheduler: () => { g.IS_REACT_ACT_ENVIRONMENT = false },
    unmount: async () => { g.IS_REACT_ACT_ENVIRONMENT = true; await act(async () => { root.unmount() }); typing.resetTypingForTests() },
  }
}
