/**
 * A write is never worked out from the list on screen.
 *
 * The class (2026-12-18, task 9bceb9f2; review r1 N1 and N4, review r2 R2-2, R2-6 and R2-8): the
 * list a surface draws can be older than the one the task store holds. It waits while the person
 * types, Home's waits while Home is away, and a focus hides rows. A handler that works a write out
 * from the drawn list (a whole order, a toggle, "the rows of this project") leaves out, moves or
 * undoes what the server wrote meanwhile: an order sent without a task the server had just made
 * moved it, and a toggle of a row its agent had just completed opened it again. Each handler had to
 * pick between `tasks`, `liveTasks()` and `storedTasks()` by itself, and one that picked wrong
 * looked right in every test that did not type.
 *
 * The rule: such a write is worked out in the store, from the store's own list. A surface hands
 * the store what the person did to the rows it drew. Kept by four checks:
 *  1. every function of the store is listed with how it turns its arguments into a write
 *     (list-writes-registry.json): a new one fails until someone says which kind it is;
 *  2. every `order` and `drawn` one has a case that runs it from a list older than the store's
 *     (tests/web/list-writes-from-store.test.ts, which fails for a listed name it has no case for);
 *  3. the store reads the list on screen only while drawing, never in code that runs later;
 *  4. handlers outside the store that read the list on screen are counted by file, each with what
 *     it does with the list: a new one fails until it reads the store's own list or is listed.
 * A write sent to the server past the store is tests/web/shared-entity-write-guard.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { STORE, contextReaderSources, handlersReadingShownList, storeFunctions, storeReadsOfShownListLater } from '../helpers/list-writes-scan'
import registry from './list-writes-registry.json'

const ROOT = path.join(import.meta.dirname, '..', '..')
const KINDS = ['read', 'explicit', 'order', 'drawn']
const store = fs.readFileSync(path.join(ROOT, 'web/src', STORE), 'utf8')

describe('the store\'s functions are each listed with how they work a write out', () => {
  it('every function the store hands its callers is in the registry, and the registry names no other', () => {
    expect(Object.keys(registry.writers).sort(), 'list-writes-registry.json writers: say for a new one how it turns what it is handed into a write').toEqual(storeFunctions())
    for (const [name, w] of Object.entries(registry.writers)) {
      expect(KINDS, `${name}: kind`).toContain(w.kind)
      expect(w.how.length, `${name}: how`).toBeGreaterThan(10)
    }
  })

  it('a function added to the store is found', () => {
    const context = fs.readFileSync(path.join(ROOT, 'web/src/contexts/TasksContext.tsx'), 'utf8')
    const added = context.replace('  bakeOrder: (drawnIds: string[]) => void;', '  bakeOrder: (drawnIds: string[]) => void;\n  sortProject: (project: string, ids: string[]) => void;')
    expect(added).not.toBe(context)
    expect(storeFunctions(added)).toContain('sortProject')
    expect(Object.keys(registry.writers)).not.toContain('sortProject')
  })

  it('the order writes and the toggle are the ones known today', () => {
    const of = (kind: string) => Object.entries(registry.writers).filter(([, w]) => w.kind === kind).map(([name]) => name).sort()
    expect(of('order')).toEqual(['bakeOrder', 'moveTask', 'reorder', 'reparentTask'])
    expect(of('drawn')).toEqual(['toggleComplete'])
  })

  // The toggle is told what its row showed by every caller: the compiler refuses a call without it.
  it('the toggle takes what its row showed, in the store and in the Undo layer', () => {
    expect(store).toMatch(/const toggleComplete = useCallback\(\(id: string, drawnDone: boolean\) => \{/)
    const undo = fs.readFileSync(path.join(ROOT, 'web/src/undo/TaskUndoContext.tsx'), 'utf8')
    expect(undo).toMatch(/store\.toggleComplete\(id, drawnDone\)/)
    expect(undo).not.toMatch(/\.toggleComplete\(id\)/)
  })
})

describe('the store reads the list on screen only while drawing', () => {
  it('no callback, effect, updater or timer of the store reads it', () => {
    expect(storeReadsOfShownListLater(), 'web/src/hooks/useTasks.ts: work a write out from tasksNow, liveRowsNow or the updater\'s own list').toEqual([])
  })

  it('a writer that reads it is found, whichever of its names it uses', () => {
    const at = store.indexOf('    guardEcho(reorderEcho(project));\n    const key = projectGroupKey(project);')
    expect(at, 'the reorder writer').toBeGreaterThan(-1)
    for (const read of ['const drawn = shownRows.filter((t) => t.project === project);', 'setTasks(() => shownTasks);']) {
      const found = storeReadsOfShownListLater(`${store.slice(0, at)}    ${read}\n${store.slice(at)}`)
      expect(found, read).toHaveLength(1)
      expect(found[0], read).toMatch(/in reorder$/)
    }
    // An effect and a timer are later than the draw as well.
    const effect = store.replace('  const taskCount = shownRows.length;', '  const taskCount = shownRows.length;\n  useEffect(() => { setTimeout(() => { void shownRows.length; }, 0); }, []);')
    expect(storeReadsOfShownListLater(effect)).toHaveLength(1)
  })

  it('the names it looks for are the store\'s names for that list', () => {
    expect(store).toMatch(/const shownTasks = useHeldWhileTyping\(allTasks, ownWrites, !loading\);/)
    expect(store).toMatch(/const shownRows = useMemo\(\(\) => withoutHidden\(shownTasks, hiddenIds\)/)
    expect(store).toMatch(/return \{ tasks: shownRows, liveTasks, /)
  })
})

describe('handlers outside the store that read the list on screen', () => {
  const listed = Object.fromEntries(Object.entries(registry.handlersReadingShownList.files).map(([file, f]) => [file, f.count]))

  it('are the ones listed, file by file', () => {
    expect(handlersReadingShownList(), 'list-writes-registry.json handlersReadingShownList: a handler that works a write out from the list reads liveTasks() or the actions\' storedTasks()').toEqual(listed)
    for (const [file, f] of Object.entries(registry.handlersReadingShownList.files)) expect(f.what.length, `${file}: what it does with the list`).toBeGreaterThan(10)
  })

  it('a new one is found, however it got the list', () => {
    const sources = contextReaderSources()
    const byName = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const { tasks, reorder } = useTasksContext();
  const sortAll = useLeanCallback(() => { reorder('', tasks.map((t) => t.id).sort()); }, []);
  return null;
}`
    const offValue = `import { useTasksContextSafe } from '@/contexts/TasksContext';
export function Bar() {
  const store = useTasksContextSafe();
  const first = useCallback(() => store?.tasks[0], [store]);
  const rows = useTasksContextSafe()?.tasks ?? [];
  const last = useLeanCallback(() => rows.at(-1), []);
  return null;
}`
    expect(handlersReadingShownList({ ...sources, 'components/New.tsx': byName })['components/New.tsx']).toBe(1)
    expect(handlersReadingShownList({ ...sources, 'components/New.tsx': offValue })['components/New.tsx']).toBe(2)
    // The store's own list, and a list read while drawing, are not counted.
    const fine = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const { tasks, liveTasks, reorder } = useTasksContext();
  const count = useMemo(() => tasks.length, [tasks]);
  const sortAll = useLeanCallback(() => { reorder('', liveTasks().map((t) => t.id).sort()); }, []);
  return count;
}`
    expect(handlersReadingShownList({ 'components/New.tsx': fine })).toEqual({})
  })
})

describe('a write sent to the server past the store', () => {
  // The other half of the class: the writes of an order and of a toggle go through the store or
  // are listed, by the guard that already lists every direct write of a task.
  it('is listed by the shared entity guard, the order and the toggle among its names', () => {
    const guard = fs.readFileSync(path.join(ROOT, 'tests/web/shared-entity-write-guard.test.ts'), 'utf8')
    const names = guard.match(/'@\/api\/tasks': \{[\s\S]*?names: \[([^\]]*)\]/)?.[1] ?? ''
    for (const name of ['reorderTasks', 'toggleCompleteTask', 'batchSetPhase', 'batchDeleteTasks']) expect(names, name).toContain(`'${name}'`)
  })
})
