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
 *  3. the store reads the list on screen only while drawing, never in code that runs later, and
 *     the values it works out from that list while drawing are the ones listed here;
 *  4. handlers outside the store that read the list on screen are listed by name, file by file,
 *     each file with what they do with the list: a new one fails until it reads the store's own
 *     list or is listed.
 * A write sent to the server past the store is tests/web/shared-entity-write-guard.test.ts.
 *
 * What the checks are not (review r3, R3-I1 and R3-M2):
 *  - A `kind` in the registry is what its lister said, not a proof. Only `order` and `drawn` ask
 *    for a case; a function listed `explicit` that in fact sends a whole order it was handed has
 *    the shape of the leak and no check asks for more. The list of `order` and `drawn` names is
 *    pinned below, so a new one is at least a line someone reads.
 *  - Checks 3 and 4 read the syntax. The scan says which written forms it follows and which it
 *    cannot see (tests/helpers/list-writes-scan.ts, above handlersReadingShownList): a value
 *    worked out from the list and then closed over, a list handed to a hook or a helper as a
 *    plain argument, a ref written by hand. A handler in one of those forms is not found.
 *  - Three cases below read a source file as text and say so where they stand: each is a
 *    registration, red when its line is reworded, and no proof of what the line does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { STORE, handlersReadingShownList, storeFunctions, storeReadsOfShownListLater, storeValuesFromShownList, webSources, type HandedDown } from '../helpers/list-writes-scan'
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

  // Put in at the interface's own first line, which every version of the context has: on sources
  // that word another member differently the case still says what its name says (it was red on
  // the sources before the hold only because the member it used to stand after was not there).
  it('a function added to the store is found, written as a property or as a method, and the registry then names one too few', () => {
    const context = fs.readFileSync(path.join(ROOT, 'web/src/contexts/TasksContext.tsx'), 'utf8')
    const opens = 'export interface TasksContextValue {\n'
    expect(context.split(opens), 'the context declares the interface once').toHaveLength(2)
    const added = context.replace(opens, `${opens}  sortProject: (project: string, ids: string[]) => void;\n  sortAll(ids: string[]): void;\n`)
    expect(storeFunctions(added)).toEqual([...storeFunctions(context), 'sortAll', 'sortProject'].sort())
    expect(Object.keys(registry.writers).sort(), 'the first case would fail').not.toEqual(storeFunctions(added))
  })

  it('the order writes and the toggle are the ones known today', () => {
    const of = (kind: string) => Object.entries(registry.writers).filter(([, w]) => w.kind === kind).map(([name]) => name).sort()
    expect(of('order')).toEqual(['bakeOrder', 'moveTask', 'reorder', 'reparentTask'])
    expect(of('drawn')).toEqual(['toggleComplete'])
  })

  // The toggle is told what its row showed by every caller: the compiler refuses a call without it.
  // A registration, read off two source files as text: red when either line is reworded, and no
  // proof of what the lines do. The behaviour is the toggleComplete case of
  // tests/web/list-writes-from-store.test.ts.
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

  // A registration, read off the store's source as text: the scan above knows the list on screen
  // by these two names, so a third name for it has to be added there.
  it('the names it looks for are the store\'s names for that list', () => {
    expect(store).toMatch(/const \{ list: shownTasks, completedHidden: shownCompletedHidden \} = useHeldWhileTyping\(store, ownWrites, !loading\);/)
    expect(store).toMatch(/const shownRows = useMemo\(\(\) => withoutHidden\(shownTasks, hiddenIds\)/)
    expect(store).toMatch(/return \{ tasks: shownRows, liveTasks, /)
  })

  // Review r3 R3-M3: a value worked out from that list while drawing and then closed over by a
  // callback reads the list on screen under another name, which the scan above does not follow.
  it('the values the store works out from it while drawing are the two known ones', () => {
    expect(storeValuesFromShownList(), 'web/src/hooks/useTasks.ts: a new value read off shownTasks or shownRows. liveRows is the store\'s own list by another route (the shown one only while nothing is held) and taskCount is a number for the page\'s memory line; a write is worked out from neither').toEqual(['liveRows', 'taskCount'])
    const more = store.replace('  const taskCount = shownRows.length;', '  const taskCount = shownRows.length;\n  const drawnIds = shownRows.map((t) => t.id);\n  const [first] = shownTasks;')
    expect(more).not.toBe(store)
    expect(storeValuesFromShownList(more)).toEqual(['drawnIds', 'first', 'liveRows', 'taskCount'])
  })
})

describe('handlers outside the store that read the list on screen', () => {
  const listed = Object.fromEntries(Object.entries(registry.handlersReadingShownList.files).map(([file, f]) => [file, f.handlers]))
  const handedDown: Array<HandedDown & { why: string }> = registry.handlersReadingShownList.handedDown
  /** What the scan finds in one made-up file (and in a second one, for a list handed from file to file). */
  const inFile = (text: string, more: Record<string, string> = {}) => handlersReadingShownList({ 'components/New.tsx': text, ...more })

  it('are the ones listed, by name, file by file', () => {
    expect(handlersReadingShownList(webSources(), handedDown), 'list-writes-registry.json handlersReadingShownList: a handler that works a write out from the list reads liveTasks() or the actions\' storedTasks(); one that only looks a row up is listed with what it does').toEqual(listed)
    for (const [file, f] of Object.entries(registry.handlersReadingShownList.files)) expect(f.what.length, `${file}: what its handlers do with the list`).toBeGreaterThan(10)
    for (const h of handedDown) expect(h.why.length, `${h.component}.${h.prop}: why the scan cannot follow it`).toBeGreaterThan(10)
  })

  it('a prop the registry names is one the scan cannot reach by itself', () => {
    for (const h of handedDown) {
      const without = handlersReadingShownList(webSources(), handedDown.filter((x) => x !== h))
      expect(without, `${h.component}.${h.prop}: the scan finds the same without it, so take it out of handedDown`).not.toEqual(listed)
    }
    // The largest surface is in: the task list panel takes the list as a prop (review r3 R3-I1).
    expect(listed['components/tasks/TodoPanel.tsx']).toContain('handleDragEnd')
  })

  it('a new one is found, however it got the list', () => {
    const byName = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const { tasks, reorder } = useTasksContext();
  const sortAll = useLeanCallback(() => { reorder('', tasks.map((t) => t.id).sort()); }, []);
  return null;
}`
    expect(inFile(byName)).toEqual({ 'components/New.tsx': ['sortAll'] })
    const offValue = `import { useTasksContextSafe } from '@/contexts/TasksContext';
export function Bar() {
  const store = useTasksContextSafe();
  const first = useCallback(() => store?.tasks[0], [store]);
  const rows = useTasksContextSafe()?.tasks ?? [];
  const last = useLeanCallback(() => rows.at(-1), []);
  return null;
}`
    expect(inFile(offValue)).toEqual({ 'components/New.tsx': ['first', 'last'] })
    // Review r3 R3-I1, form c: taken from the context's value in a second step.
    const twoSteps = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const store = useTasksContext();
  const { tasks: rows } = store;
  const all = store.tasks;
  const a = useLeanCallback(() => rows.length, []);
  const b = useLeanCallback(() => all.length, []);
  return null;
}`
    expect(inFile(twoSteps)).toEqual({ 'components/New.tsx': ['a', 'b'] })
  })

  // Review r3 R3-I1, form a: the scan knew a handler only as what useCallback or useLeanCallback is handed.
  it('a handler written in the markup, a plain function, an effect and a timer are found', () => {
    const forms = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const { tasks, reorder } = useTasksContext();
  const sortNow = () => reorder('', tasks.map((t) => t.id).sort());
  function countNow() { return tasks.length; }
  useEffect(() => { const timer = setTimeout(() => { void tasks.length; }, 0); return () => clearTimeout(timer); }, []);
  return <ul onKeyDown={sortNow}>{tasks.map((t) => <li key={t.id} onClick={() => reorder('', [t.id, ...tasks.map((x) => x.id)])}>{countNow()}</li>)}</ul>;
}`
    expect(inFile(forms)).toEqual({ 'components/New.tsx': ['countNow', 'onClick', 'sortNow', 'useEffect'] })
  })

  // Form b: a helper outside the component that is handed the store (the project menu's rename and
  // delete, found by review r3, worked their local patch out this way).
  it('a helper that is handed the store is found', () => {
    const helper = `import { useTasksContextSafe, type TasksContextValue } from '@/contexts/TasksContext';
function idsIn(store: TasksContextValue | null, project: string) { return (store?.tasks ?? []).filter((t) => t.project === project).map((t) => t.id); }
export function useBar() {
  const store = useTasksContextSafe();
  return useLeanCallback((project: string) => store?.batchDelete(idsIn(store, project)), [store]);
}`
    expect(inFile(helper)).toEqual({ 'components/New.tsx': ['idsIn'] })
  })

  // Form d: the list handed down as a prop (the task list panel, where review r2 R2-B1 came from,
  // takes it so), kept in a ref, or filtered first.
  it('a list handed down as a prop is followed into the component, into a ref of it and into a filter of it', () => {
    const page = `import { useTasksContext } from '@/contexts/TasksContext';
import { Panel } from './Panel';
export function Page() {
  const { tasks } = useTasksContext();
  return <Panel rows={tasks} />;
}`
    const panel = `export const Panel = memo(function Panel({ rows: raw, onReorder }: PanelProps) {
  const rows = useMemo(() => raw.filter((t) => !t.hidden), [raw]);
  const rowsRef = useCommittedRef(rows);
  const onDrop = useLeanCallback(() => onReorder(rows.map((t) => t.id)), []);
  const onKey = useLeanCallback(() => onReorder(rowsRef.current.map((t) => t.id)), []);
  return <Row rows={rows} onDrop={onDrop} onKey={onKey} />;
});
function Row(props: RowProps) {
  return <li onClick={() => props.onDrop(props.rows[0])} />;
}`
    expect(inFile(page, { 'components/Panel.tsx': panel })).toEqual({ 'components/Panel.tsx': ['onClick', 'onDrop', 'onKey'] })
    // Handed down in a way the scan cannot follow, the prop is named in the registry instead.
    const far = page.replace('<Panel rows={tasks} />', '<Held list={{ tasks }}>{(held) => <Panel rows={held.tasks} />}</Held>')
    expect(inFile(far, { 'components/Panel.tsx': panel })).toEqual({})
    expect(handlersReadingShownList({ 'components/New.tsx': far, 'components/Panel.tsx': panel }, [{ component: 'Panel', prop: 'rows' }])).toEqual({ 'components/Panel.tsx': ['onClick', 'onDrop', 'onKey'] })
  })

  it('the store\'s own list, and a list read while drawing, are not counted', () => {
    const fine = `import { useTasksContext } from '@/contexts/TasksContext';
export function Bar() {
  const { tasks, liveTasks, reorder } = useTasksContext();
  const count = useMemo(() => tasks.length, [tasks]);
  const [first] = useState(() => tasks[0]);
  const open = tasks.filter((t) => tasks.some((x) => x.parent === t.id));
  const sortAll = useLeanCallback(() => { reorder('', liveTasks().map((t) => t.id).sort()); }, []);
  const other = useLeanCallback((tasks: string[]) => tasks.length, []);
  return <Held>{() => <b>{count + open.length + tasks.length}{first}</b>}</Held>;
}`
    expect(inFile(fine)).toEqual({})
  })
})

describe('a write sent to the server past the store', () => {
  // The other half of the class: the writes of an order and of a toggle go through the store or
  // are listed, by the guard that already lists every direct write of a task. A registration, read
  // off that guard's source as text: it says the four names are among the ones the guard lists,
  // not that the guard works (its own cases do).
  it('is listed by the shared entity guard, the order and the toggle among its names', () => {
    const guard = fs.readFileSync(path.join(ROOT, 'tests/web/shared-entity-write-guard.test.ts'), 'utf8')
    const names = guard.match(/'@\/api\/tasks': \{[\s\S]*?names: \[([^\]]*)\]/)?.[1] ?? ''
    for (const name of ['reorderTasks', 'toggleCompleteTask', 'batchSetPhase', 'batchDeleteTasks']) expect(names, name).toContain(`'${name}'`)
  })
})
