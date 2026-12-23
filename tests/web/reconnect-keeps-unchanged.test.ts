/**
 * A reconnect that brought nothing new redraws no reader of the task store.
 *
 * Every socket connect reads the task list and the folder registry again. Two things made each
 * such read draw every reader of the task context even when nothing had changed (2026-12-11, his
 * data on a dev copy: the task list and the main page drew 16 times in the 15 s after a dropped
 * socket against 7 before):
 * - the list read's `refreshing` flag flips twice per read, and it was a value of the context
 *   (now its own context, read through useTasksRefreshing(watch) only by the two that need it:
 *   MainPage while an address names a task, the task list's archive while it loads);
 * - the registry read built a new label map, hidden set and meta every time (folder-registry.ts).
 * And the class: every state useTasks hands the context is a dependency of the context's value
 * (`completedHidden` was not, and reached the readers only because `refreshing` flipped).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { TaskGroup } from '../../web/src/api/tasks'

const store = vi.hoisted(() => ({ setRefreshing: null as null | ((v: boolean) => void), base: {} as Record<string, unknown> }))
vi.mock('@/hooks/useTasks', () => ({
  useTasks: () => {
    const [refreshing, setRefreshing] = useState(false)
    store.setRefreshing = setRefreshing
    return { ...store.base, refreshing }
  },
}))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', () => ({ fetchTasksBulk: async () => [] }))

const { TasksProvider, useTasksContext, useTasksRefreshing } = await import('../../web/src/contexts/TasksContext')
const { folderRegistryOf, keptRecord, keptSet, sameFolderMeta } = await import('../../web/src/hooks/folder-registry')

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

describe('the task list read flag', () => {
  let root: ReturnType<typeof createRoot> | undefined
  beforeEach(() => {
    // One list and registry, held across draws as useTasks holds them.
    store.base = { tasks: [], taskGroups: {}, hiddenGroups: new Set(), folderMeta: {}, loading: false, completedHidden: 0, error: null, operationError: null }
    root = createRoot(document.createElement('div'))
  })
  afterEach(async () => { await act(async () => { root?.unmount() }) })

  it('flips for a reader that watches it and draws no reader of the rows, nor one that does not watch', async () => {
    let rowsDraws = 0
    let idleDraws = 0
    const seen: boolean[] = []
    function RowsReader() { useTasksContext(); rowsDraws++; return null }
    function IdleReader() { useTasksRefreshing(false); idleDraws++; return null }
    function FlagReader() { seen.push(useTasksRefreshing(true)); return null }
    await act(async () => { root!.render(createElement(TasksProvider, null, createElement(RowsReader), createElement(IdleReader), createElement(FlagReader))) })
    const drawn = [rowsDraws, idleDraws]
    await act(async () => { store.setRefreshing!(true) })
    await act(async () => { store.setRefreshing!(false) })
    expect(rowsDraws - drawn[0]!, 'rows reader draws for a read that changed nothing').toBe(0)
    expect(idleDraws - drawn[1]!, 'draws of a reader that does not watch the flag').toBe(0)
    expect(seen).toEqual([false, true, false])
  })
})

describe('the task context value', () => {
  const WEB = path.join(__dirname, '../../web/src')
  it('depends on every state useTasks returns, but the read flag', () => {
    const hook = fs.readFileSync(path.join(WEB, 'hooks/useTasks.ts'), 'utf8')
    // A state of the hook, or a value it works out from its states (`const shownRows = useMemo(`).
    const states = new Set([
      ...[...hook.matchAll(/const\s*\[\s*(\w+)\s*,\s*(?:\w*\s*,\s*)?set\w+\s*\]\s*=\s*(?:useState|useSetOnChange|useHeldState)\b/g)].map((m) => m[1]!),
      ...[...hook.matchAll(/\n  const (\w+) = useMemo\(/g)].map((m) => m[1]!),
    ])
    // The hook's own answer (the last return of the file that hands out the list).
    const ret = /\n  return \{ (tasks\b[^}]+)\};\n\}/.exec(hook)
    expect(ret, 'useTasks return object').toBeTruthy()
    // `name` or `name: value`: the context follows the name, and the state is the value handed out under it.
    const returned = ret![1]!.split(',').map((k) => k.trim()).filter(Boolean).map((k) => {
      const [name, value] = k.split(':').map((part) => part.trim())
      return { name: name!, state: value ?? name! }
    })
    const data = returned.filter((r) => states.has(r.state)).map((r) => r.name)
    expect(data, 'the scan found the list itself, and the states kept through useHeldState').toEqual(expect.arrayContaining(['tasks', 'taskGroups', 'hiddenGroups', 'folderMeta']))
    const ctx = fs.readFileSync(path.join(WEB, 'contexts/TasksContext.tsx'), 'utf8')
    const deps = /useMemo<TasksContextValue>\(\(\) => t,[\s\S]*?\[([^\]]+)\]\);/.exec(ctx)
    expect(deps, 'the context value memo').toBeTruthy()
    const listed = new Set(deps![1]!.split(',').map((d) => d.trim().replace(/^t\./, '')))
    expect(data.filter((k) => k !== 'refreshing' && !listed.has(k)), 'states the context value does not follow').toEqual([])
    expect(listed.has('refreshing'), 'the read flag is its own context').toBe(false)
  })
})

describe('the folder registry read', () => {
  const groups: TaskGroup[] = [
    { group_id: 'g1', label: 'Launch', member_ids: ['a', 'b'], project: 'P' },
    { group_id: 'g2', label: 'Later', member_ids: [], hidden: true, parent_id: 'g1', project: 'P' },
  ]
  const again = () => folderRegistryOf(JSON.parse(JSON.stringify(groups)) as TaskGroup[])

  it('keeps every piece when the answer is the same', () => {
    const held = folderRegistryOf(groups)
    const next = again()
    expect(keptRecord(held.labels, next.labels, Object.is)).toBe(held.labels)
    expect(keptSet(held.hidden, next.hidden)).toBe(held.hidden)
    expect(keptRecord(held.meta, next.meta, sameFolderMeta)).toBe(held.meta)
  })

  it('takes the new piece when a label, a hidden flag, a size, a parent or a folder changed', () => {
    const held = folderRegistryOf(groups)
    const renamed = folderRegistryOf([{ ...groups[0]!, label: 'Launch v2' }, groups[1]!])
    expect(keptRecord(held.labels, renamed.labels, Object.is)).toBe(renamed.labels)
    const shown = folderRegistryOf([groups[0]!, { ...groups[1]!, hidden: false }])
    expect(keptSet(held.hidden, shown.hidden)).toBe(shown.hidden)
    const grown = folderRegistryOf([{ ...groups[0]!, member_ids: ['a', 'b', 'c'] }, groups[1]!])
    expect(keptRecord(held.meta, grown.meta, sameFolderMeta)).toBe(grown.meta)
    const moved = folderRegistryOf([groups[0]!, { ...groups[1]!, parent_id: undefined }])
    expect(keptRecord(held.meta, moved.meta, sameFolderMeta)).toBe(moved.meta)
    const fewer = folderRegistryOf([groups[0]!])
    expect(keptRecord(held.labels, fewer.labels, Object.is)).toBe(fewer.labels)
    const swapped = folderRegistryOf([groups[0]!, { ...groups[1]!, group_id: 'g3' }])
    expect(keptRecord(held.labels, swapped.labels, Object.is)).toBe(swapped.labels)
  })
})
