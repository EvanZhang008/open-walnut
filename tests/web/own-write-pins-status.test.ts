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

async function mount() {
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host as unknown as Element) as unknown as typeof root
  await act(async () => { root!.render(createElement(Probe)) })
  await act(async () => { await Promise.resolve() })
  expect(latest!.tasks.map((t) => t.id)).toEqual(['d'])
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const d = () => latest!.tasks.find((t) => t.id === 'd')! as unknown as Row & { user_status?: { state?: string } }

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

describe('a prediction is laid on whenever the row is there', () => {
  it('predictStatus returns early only for a row the list does not hold', () => {
    // An early return when the prediction matches the row on screen is the gap above: the row on
    // screen is not yet what a queued server update will draw.
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/hooks/useTasks.ts'), 'utf8')
    const at = src.indexOf('const predictStatus = useLeanCallback(')
    expect(at, 'predictStatus').toBeGreaterThan(-1)
    const body = src.slice(at, src.indexOf('\n  }, [', at))
    const early = [...body.matchAll(/^\s*(?:if \([^\n]*\) )?return \(\) => \{\};/gm)].map((m) => m[0].trim())
    expect(early).toEqual(['if (!row) return () => {};'])
  })
})
