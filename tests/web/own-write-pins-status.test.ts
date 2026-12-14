/**
 * The page's own write of a status input (a start date, a phase) puts the status it implies on
 * the row in its own update, queued after it, even when the row on screen reads that status
 * already.
 *
 * A server update is drawn as a transition (setTasksFromServer), and React draws a queued update
 * with the result it worked out as it came when nothing else was queued then (its eager state),
 * not with what its updater would judge when the transition is finally drawn. So no judgement an
 * updater makes from a ref (statusOlderThanEdit reads the page's edits) can keep out a status
 * that came just before the page's own write: only an update queued after it can.
 * 2026-12-13, keyboard-triage.spec.ts (the snooze's Undo): the snooze's status pass (Waiting)
 * came, was not drawn yet, the Undo was pressed, predicted nothing because the row on screen still
 * read Needs you, and the snooze's Waiting was drawn over the woken row: Needs you counted one less
 * until the Undo's own status pass came (clouddev, 3 runs in 5 at load 70 to 120).
 * Real React mounts over linkedom (same technique as task-list-event-tie).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act, startTransition, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { STATUS_EDIT_WINDOW_MS } from '../../web/src/hooks/task-list-merge'

const ws = vi.hoisted(() => ({
  state: 'connected' as string,
  onConnectionChange: () => {},
  offConnectionChange: () => {},
}))
vi.mock('@/api/ws', () => ({ wsClient: ws }))
const events = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }))
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (data: unknown) => void) => { events.handlers.set(name, fn) },
}))
const logMock = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('@/utils/log', () => ({ log: logMock }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))

type Row = Record<string, unknown> & { id: string }
const api = vi.hoisted(() => ({
  rows: [] as Row[],
  fetchTaskList: vi.fn(async (opts?: { onDispatch?: () => void }) => {
    opts?.onDispatch?.()
    return { tasks: api.rows.map((r) => ({ ...r })), completedHidden: 0 }
  }),
  RECENT_COMPLETED_DAYS: 7,
  fetchTasksByIds: vi.fn(async () => []),
  fetchTaskGroups: vi.fn(async () => []),
  updateTask: vi.fn(async () => ({})),
  reorderTasks: vi.fn(async () => {}),
}))
vi.mock('@/api/tasks', () => api)

const { useTasks } = await import('@/hooks/useTasks')

let latest: ReturnType<typeof useTasks> | null = null
function Probe() {
  latest = useTasks()
  return null
}

const AT = '2026-12-13T00:00:00.000Z'
const ASK = 'It was set to need you by hand: open it.'
const NEEDS = { state: 'needs', ask: ASK, category: 'decide' }
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, title: id.toUpperCase(), project: '', status: 'active', phase: 'NEED_ACTION', priority: 'none',
  created_at: AT, updated_at: AT, user_status: NEEDS, ...over,
})

let doc: Document
let root: { render: (el: unknown) => void; unmount: () => void } | null = null

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})

beforeEach(() => {
  vi.clearAllMocks()
  events.handlers.clear()
  api.rows = [row('d')]
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  latest = null
})

async function mount(ids = ['d']) {
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host as unknown as Element) as unknown as typeof root
  await act(async () => { root!.render(createElement(Probe)) })
  await act(async () => { await Promise.resolve() })
  expect(latest!.tasks.map((t) => t.id)).toEqual(ids)
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const rowOf = (id: string) => latest!.tasks.find((t) => t.id === id)! as unknown as Row & { user_status?: { state?: string } }
const d = () => rowOf('d')

describe('why an updater cannot keep out a status that came before the page wrote', () => {
  it('React draws a queued update with the result it worked out as it came', async () => {
    // The fact the store is built around (React 19): an update queued while nothing else waits
    // is worked out at once, and that result is what a later render draws, even after an update
    // queued behind it was drawn first.
    let judged = 'before the write'
    let set: ((f: (s: string) => string) => void) | null = null
    let shown = ''
    function Cell() { const [s, setS] = useState('start'); set = setS; shown = s; return null }
    const host = doc.createElement('div')
    const r = createRoot(host as unknown as Element)
    await act(async () => { r.render(createElement(Cell)) })
    await act(async () => {
      startTransition(() => { set!(() => judged) })
      judged = 'after the write'
      set!((s) => `${s} + own write`)
    })
    expect(shown).toBe('before the write + own write')
    await act(async () => { r.unmount() })
  })
})

describe('the page\'s own write after a server update not drawn yet', () => {
  it('an Undo of a snooze keeps the woken row under Needs you over the snooze\'s status pass', async () => {
    await mount()
    const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
    await act(async () => { await latest!.update('d', { start_date: until }) })
    expect(d().start_date).toBe(until)
    // The snooze's own echo (the status stored before it), which the page was waiting for.
    await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: until }), fields: ['start_date'] }) })
    const snoozed = {
      state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until,
      snoozed: { until, ask: ASK },
    }
    await act(async () => {
      // The snooze's status pass, drawn as a transition; nothing else is queued as it comes.
      events.handlers.get('task:updated')!({ task: row('d', { start_date: until, user_status: snoozed }) })
      // The Undo, pressed before that transition is drawn: the row on screen still reads Needs you.
      void latest!.update('d', { start_date: '' })
    })
    await flush()
    expect(d().start_date ?? '').toBe('')
    expect(d().user_status?.state).toBe('needs')
  })

  it('a phase set by hand keeps the status it implies over a status pass that came just before', async () => {
    api.rows = [row('d', { phase: 'IN_PROGRESS', user_status: { state: 'waiting', kind: 'not-started' } })]
    await mount()
    await act(async () => {
      // The server's pass for the row as it was (In progress), drawn as a transition.
      events.handlers.get('task:updated')!({ task: row('d', { phase: 'IN_PROGRESS', user_status: { state: 'waiting', kind: 'you', waitingOn: 'a reply' } }) })
      // Set to need the person by hand before that is drawn.
      void latest!.setPhase('d', 'NEED_ACTION')
    })
    await flush()
    expect(d().phase).toBe('NEED_ACTION')
    expect(d().user_status?.state).toBe('needs')
  })
})

describe('a newer server status is taken while the page\'s own write is held', () => {
  // The other side of statusOlderThanEdit: only a row that still holds what was there before the
  // write is older. 2026-12-14 review: a row that only differed from what the page wrote was held
  // out, so a task set to Waiting by hand never took the server's Waiting (its clock is the
  // server's, never the page's), and another device's write in the window was lost.
  it('set to Waiting by hand, the server\'s Waiting with its own clock is drawn', async () => {
    api.rows = [row('d', { phase: 'IN_PROGRESS', user_status: { state: 'waiting', kind: 'not-started' } })]
    await mount()
    await act(async () => { await latest!.setPhase('d', 'WAITING') })
    expect(d().phase).toBe('WAITING')
    const mine = d().wait_until
    const theirs = new Date(Date.parse(mine ?? new Date().toISOString()) + 3_120).toISOString()
    const stamp = new Date().toISOString()
    // The write's echo: the status stored before it.
    await act(async () => {
      events.handlers.get('task:updated')!({ task: row('d', { phase: 'WAITING', phase_changed_at: stamp, wait_until: theirs, user_status: { state: 'waiting', kind: 'not-started' } }), fields: ['phase', 'wait_until'] })
    })
    // The server's status pass after it, for the row it wrote.
    const waiting = { state: 'waiting', kind: 'time', waitingOn: 'a reply', until: theirs }
    await act(async () => {
      events.handlers.get('task:updated')!({ task: row('d', { phase: 'WAITING', phase_changed_at: stamp, wait_until: theirs, user_status: waiting }) })
    })
    await flush()
    expect(d().wait_until).toBe(theirs)
    expect(d().user_status).toMatchObject({ state: 'waiting', kind: 'time', until: theirs })
  })

  it('a start date another device wrote inside the window is drawn with its status', async () => {
    await mount()
    const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
    await act(async () => { await latest!.update('d', { start_date: until }) })
    await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: until }), fields: ['start_date'] }) })
    const later = new Date(Date.now() + 26 * 3_600_000).toISOString()
    const snoozed = { state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${later}`, until: later, snoozed: { until: later, ask: ASK } }
    await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: later, user_status: snoozed }) }) })
    await flush()
    expect(d().start_date).toBe(later)
    expect(d().user_status).toMatchObject({ state: 'waiting', until: later })
  })

  it('a status held out is read again from the server once the write\'s window is over', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
      const snoozed = { state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until, snoozed: { until, ask: ASK } }
      api.rows = [row('d', { start_date: until, user_status: snoozed })]
      await mount()
      // Woken by hand: the row held the snoozed date before the write.
      await act(async () => { await latest!.update('d', { start_date: '' }) })
      expect(d().user_status?.state).toBe('needs')
      // Another device snoozes it again to the same time: its row reads as the one from before
      // the write, so it is held out for now.
      await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: until, user_status: snoozed }) }) })
      expect(d().user_status?.state).toBe('needs')
      const fetched = api.fetchTasksByIds as unknown as { mockResolvedValueOnce: (v: unknown) => void; mock: { calls: unknown[][] } }
      fetched.mockResolvedValueOnce([row('d', { start_date: until, user_status: snoozed })])
      await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_EDIT_WINDOW_MS * 2 + 50) })
      expect(fetched.mock.calls.map((c) => c[0])).toContainEqual(['d'])
      expect(d().start_date).toBe(until)
      expect(d().user_status).toMatchObject({ state: 'waiting', until })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a phase set by hand away from Needs you keeps the status it implies over a pass that came just before', async () => {
    await mount()
    await act(async () => {
      // The server's pass for the row as it was (Needs you), drawn as a transition.
      events.handlers.get('task:updated')!({ task: row('d', { user_status: { ...NEEDS, ask: 'Still needs you.' } }) })
      void latest!.setPhase('d', 'IN_PROGRESS')
    })
    await flush()
    expect(d().phase).toBe('IN_PROGRESS')
    expect(d().user_status).toMatchObject({ state: 'waiting', kind: 'not-started' })
  })
})

describe('a status held out is read again only when needed, and at most once per batch', () => {
  // 2026-12-14 review: the echo of every phase or date write is held out (it carries the status
  // stored before the write), so every manual edit scheduled a read of its own row 10 to 20 s
  // later, even when the server's status pass for it had already come and been taken.
  const fetched = () => api.fetchTasksByIds as unknown as { mockResolvedValueOnce: (v: unknown) => void; mock: { calls: unknown[][] } }
  const snooze = async (id: string, until: string) => {
    await act(async () => { await latest!.update(id, { start_date: until }) })
    // The write's echo: the status stored before it, held out.
    await act(async () => { events.handlers.get('task:updated')!({ task: row(id, { start_date: until }), fields: ['start_date'] }) })
  }
  const snoozedFor = (until: string) => ({ state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until, snoozed: { until, ask: ASK } })

  it('a row that took the server\'s status after its echo was held out is not read again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      await mount()
      const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
      await snooze('d', until)
      // The server's status pass for the write: taken as it comes.
      await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: until, user_status: snoozedFor(until) }) }) })
      expect(d().user_status).toMatchObject({ state: 'waiting', until })
      await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_EDIT_WINDOW_MS * 3) })
      expect(fetched().mock.calls).toEqual([])
      expect(d().user_status).toMatchObject({ state: 'waiting', until })
    } finally {
      vi.useRealTimers()
    }
  })

  it('rows held out a moment apart are read again in one request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      api.rows = [row('d'), row('e'), row('f')]
      await mount(['d', 'e', 'f'])
      const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
      fetched().mockResolvedValueOnce([row('d', { start_date: until, user_status: snoozedFor(until) }), row('e', { start_date: until, user_status: snoozedFor(until) }), row('f', { start_date: until, user_status: snoozedFor(until) })])
      await snooze('d', until)
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      await snooze('e', until)
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      await snooze('f', until)
      await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_EDIT_WINDOW_MS * 3) })
      expect(fetched().mock.calls.map((c) => c[0])).toEqual([['d', 'e', 'f']])
      for (const id of ['d', 'e', 'f']) expect(rowOf(id).user_status, id).toMatchObject({ state: 'waiting', until })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the read of a held-out status never draws back a write made while it was out', () => {
  // 2026-12-14 review: the recheck looked for writes still out only as its timer fired. A write
  // made while its read was out was then deleted with the row's edits, and the answer, read
  // before that write landed, drew the old value back.
  it('a row written again while its recheck is out keeps the new value', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      await mount()
      const until = new Date(Date.now() + 2 * 3_600_000).toISOString()
      await act(async () => { await latest!.update('d', { start_date: until }) })
      // The write's echo, held out, and no status pass after it.
      await act(async () => { events.handlers.get('task:updated')!({ task: row('d', { start_date: until }), fields: ['start_date'] }) })
      let answer: (rows: unknown) => void = () => {}
      const fetched = api.fetchTasksByIds as unknown as { mockImplementationOnce: (f: () => Promise<unknown>) => void; mock: { calls: unknown[][] } }
      fetched.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_EDIT_WINDOW_MS + 50) })
      expect(fetched.mock.calls.map((c) => c[0])).toEqual([['d']])
      // Woken by hand while the read is out.
      await act(async () => { await latest!.update('d', { start_date: '' }) })
      expect(d().start_date ?? '').toBe('')
      // The read's answer: the row from before the new write.
      const snoozed = { state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${until}`, until, snoozed: { until, ask: ASK } }
      await act(async () => { answer([row('d', { start_date: until, user_status: snoozed })]) })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(d().start_date ?? '').toBe('')
      expect(d().user_status?.state).toBe('needs')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a prediction is laid on whenever the row is there', () => {
  it('predictStatus returns early only for a row the list does not hold', () => {
    // An early return when the prediction matches the row on screen is the gap above: the row on
    // screen is not yet what a queued server update will draw.
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/hooks/useTasks.ts'), 'utf8')
    const at = src.indexOf('const predictStatus = useLeanCallback(')
    expect(at, 'predictStatus').toBeGreaterThan(-1)
    const body = src.slice(at, src.indexOf('\n  }, [', at))
    const made = body.indexOf('const predicted = make(')
    expect(made, 'the prediction').toBeGreaterThan(-1)
    // Before it, only a row the list does not hold returns.
    expect([...body.slice(0, made).matchAll(/return \(\) => \{\};/g)]).toHaveLength(1)
    expect(body.slice(0, made)).toContain('if (!row) return () => {};')
    // After it, every way out lays the status on first.
    const after = body.slice(made)
    const outs = [...after.matchAll(/[^\n]*return (?:\(\) => \{\}|back);[^\n]*/g)].map((m) => m[0].trim())
    expect(outs.length).toBeGreaterThan(0)
    for (const out of outs) {
      if (out.startsWith('return back')) expect(after.slice(0, after.indexOf(out)).trimEnd().endsWith('pin();'), out).toBe(true)
      else expect(out, out).toMatch(/\{ pin\(\); return \(\) => \{\}; \}/)
    }
  })
})
