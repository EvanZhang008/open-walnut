/**
 * A value worked out from the whole task list is worked out once per list (TasksContext.tsx
 * useTaskListSelect, readKept; workers-working.ts).
 *
 * React asks a useSyncExternalStore selector on every draw of its component, and on the user's
 * machine (8,856 tasks) the working line under each open chat walked the whole list twice on every
 * draw of every chat: 35 ms of one Home to Org, and every task write drew every open chat
 * (2026-12-10, a profile of his data). Now a select keeps its answer while the list, its state and
 * its deps are the same, and the workers' lookup walks a list once for every chat on the page.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import type { Task } from '@open-walnut/core'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { makeTaskRowsForTests, readKept, TaskRowsProviderForTests, useTaskListSelect, type KeptSelect } from '../../web/src/contexts/TasksContext'
import { workersWorkingOf } from '../../web/src/components/sessions/workers-working'

const row = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', status: 'todo', session_ids: [], ...extra }) as Task

describe('readKept (useTaskListSelect)', () => {
  const list = (tasks: readonly Task[], loading = false) => ({ latest: tasks, loading, error: null })

  it('asks the select once while the list and the deps are the same, however often it is read', () => {
    const kept: { current: KeptSelect<number> | null } = { current: null }
    let asked = 0
    const select = ({ tasks }: { tasks: readonly Task[] }) => { asked += 1; return tasks.length }
    const rows = list([row('a'), row('b')])
    for (let draw = 0; draw < 20; draw++) expect(readKept(kept, rows, select, ['sid-1'])).toBe(2)
    expect(asked).toBe(1)
  })

  it('asks again for a new list, new deps, or a list whose loading or error moved', () => {
    const kept: { current: KeptSelect<number> | null } = { current: null }
    let asked = 0
    const select = ({ tasks, loading }: { tasks: readonly Task[]; loading: boolean }) => { asked += 1; return tasks.length + (loading ? 100 : 0) }
    const tasks = [row('a')]
    expect(readKept(kept, list(tasks), select, ['x'])).toBe(1)
    expect(readKept(kept, list(tasks), select, ['y'])).toBe(1)
    expect(readKept(kept, list(tasks, true), select, ['y'])).toBe(101)
    expect(readKept(kept, list([...tasks, row('b')], true), select, ['y'])).toBe(102)
    expect(asked).toBe(4)
  })
})

describe('workersWorkingOf on the user\'s list', () => {
  /** His list's size, every element read counted. */
  function counted(n: number) {
    const tasks: Task[] = []
    for (let i = 0; i < n; i++) tasks.push(row(`t${i}`, i < 7 ? { session_id: `sid-${i}` } : { parent_task_id: `t${i % 7}`, user_status: { state: i % 3 ? 'working' : 'waiting' } as never }))
    let reads = 0
    const proxy = new Proxy(tasks, { get(target, key, recv) { if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1; return Reflect.get(target, key, recv) } })
    return { tasks: proxy as readonly Task[], reads: () => reads }
  }

  it('walks a list once for every chat on the page, however often each asks', () => {
    const { tasks, reads } = counted(8_856)
    const answers: number[] = []
    // Seven chats open, each asking on twenty draws.
    for (let draw = 0; draw < 20; draw++) for (let chat = 0; chat < 7; chat++) answers.push(workersWorkingOf(tasks, `sid-${chat}`).length)
    // A few walks of the list for the page (the session owners, the store's subtask index), not two
    // for every chat on every draw (140 walks here before).
    expect(reads()).toBeLessThanOrEqual(6 * 8_856)
    expect(answers.slice(0, 7).every((n) => n > 800)).toBe(true)
  })

  it('answers from a new list once it is replaced', () => {
    const first = [row('lead', { session_id: 'sid' }), row('w1', { parent_task_id: 'lead', user_status: { state: 'working' } as never })]
    expect(workersWorkingOf(first, 'sid').map((w) => w.id)).toEqual(['w1'])
    const next = [...first, row('w2', { parent_task_id: 'lead', user_status: { state: 'working' } as never })]
    expect(workersWorkingOf(next, 'sid').map((w) => w.id)).toEqual(['w1', 'w2'])
    expect(workersWorkingOf(first, 'sid').map((w) => w.id)).toEqual(['w1'])
  })
})

describe('useTaskListSelect in a component', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.Node = dom.window.Node
    g.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => { if (root) { await act(async () => { root!.unmount() }); root = null } })

  it('asks its select once for twenty draws of one list, and again when the list or the deps move', async () => {
    const rows = makeTaskRowsForTests([row('a', { session_id: 's1' }), row('b')], false, null)
    let asked = 0
    let redraw: (n: number) => void = () => {}
    let shown: unknown = null
    function Chat({ sid }: { sid: string }) {
      const [, set] = useState(0)
      redraw = set
      shown = useTaskListSelect(({ tasks }) => { asked += 1; return tasks.filter((t) => t.session_id === sid).length }, [sid])
      return null
    }
    root = createRoot(document.createElement('div'))
    const draw = (sid: string) => act(async () => { root!.render(createElement(TaskRowsProviderForTests, { value: rows }, createElement(Chat, { sid }))) })
    await draw('s1')
    const first = asked
    for (let i = 1; i <= 20; i++) await act(async () => { redraw(i) })
    expect(asked).toBe(first)
    expect(shown).toBe(1)
    await draw('s2')
    expect(shown).toBe(0)
    const afterDeps = asked
    expect(afterDeps).toBeGreaterThan(first)
    await act(async () => { rows.latest = [...rows.latest, row('c', { session_id: 's2' })]; for (const l of rows.listeners) l() })
    expect(shown).toBe(1)
    expect(asked).toBeGreaterThan(afterDeps)
  })
})

describe('every list select names what it reads', () => {
  const WEB = path.join(__dirname, '../../web/src')
  function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
  }
  /** The text of each `useTaskListSelect(select, deps)` call (and `useTaskRowsSelect`, the same for rows): its select and its deps. */
  function calls(src: string): Array<{ select: string; deps: string }> {
    return [...callsOf(src, 'useTaskListSelect'), ...callsOf(src, 'useTaskRowsSelect')]
  }
  function callsOf(src: string, name: string): Array<{ select: string; deps: string }> {
    const out: Array<{ select: string; deps: string }> = []
    let at = src.indexOf(`${name}(`)
    while (at >= 0) {
      let depth = 0
      let i = at + name.length
      let comma = -1
      for (; i < src.length; i++) {
        const c = src[i]
        if (c === '(' || c === '[' || c === '{') depth++
        else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) break }
        else if (c === ',' && depth === 1) comma = i
      }
      if (!src.slice(Math.max(0, at - 16), at).includes('function ')) out.push({ select: src.slice(at, comma < 0 ? i : comma), deps: comma < 0 ? '' : src.slice(comma + 1, i).trim() })
      at = src.indexOf(`${name}(`, i)
    }
    return out
  }

  it('reads no clock in a select (its answer is kept while the list is the same) and keys no value made on each draw', () => {
    const bad: string[] = []
    for (const f of files(WEB)) {
      const src = fs.readFileSync(f, 'utf8')
      for (const c of calls(src)) {
        const where = `${path.relative(WEB, f)}: ${c.select.slice(0, 80)}`
        if (!c.deps.startsWith('[')) bad.push(`${where} (no deps array)`)
        if (/Date\.now\(|new Date\(\)|performance\.now\(/.test(c.select)) bad.push(`${where} (reads the clock)`)
        if (/=>|\bto[A-Z]\w*\(|\bnew\s|\{/.test(c.deps)) bad.push(`${where} (deps ${c.deps}: made on each draw)`)
      }
    }
    expect(bad).toEqual([])
  })
})
