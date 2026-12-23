/**
 * Ratchet: a new reader in src/core never makes its own id map of the whole board.
 *
 * The task store hands out one frozen list per task write, and tasks-by-id.ts tasksByIdOf keeps
 * one id map with it that every reader shares. 2026-12-23: a dozen readers each made their own after
 * every write (`new Map(tasks.map((t) => [t.id, t]))` on 9,400 tasks, the pairs included), most of
 * the 39 MB of garbage one row write left behind.
 *
 * A hit is a map keyed by `<row>.id` made of every row of a board list, by `new Map(list.map(...))`
 * or by a loop that sets each one. A board list is what a whole-store read gives (BOARD_READS), a
 * store's own `tasks`, or a parameter or variable typed as a list of tasks. A list narrowed first
 * (`.filter(`, listTasksByIds) is none. The sites that were there are counted per file: rare paths,
 * lists of copies (listTasks), and pure functions also given a few tasks. Lower a number when one goes.
 */
import path from 'node:path'
import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSources, type SourceSet } from '../helpers/source-files.js'

const ROOT = path.resolve(__dirname, '../..')
/** Where the shared map is made. */
const OWNER = 'src/core/tasks-by-id.ts'
const BOARD_READS = /\b(taskStoreSnapshot|taskStoreForReplica|listTasks|orgTasks|orgTaskView|readStore|readStoreView)\(/
const TASK_ROW = String.raw`(\w*Task(Like)?|DeepReadonly<\w*Task(Like)?>)`
const TASK_LIST_TYPE = new RegExp(String.raw`^(readonly )?${TASK_ROW}\[\]$|^ReadonlyArray<${TASK_ROW}>$`)

/** DO NOT raise a number: read the store's list (taskStoreSnapshot) with tasksByIdOf. */
const BASELINE: Record<string, number> = {
  'src/core/human-inbox/snooze-letter.ts': 1,
  'src/core/org/morning-report.ts': 1,
  'src/core/org/thread-ended.ts': 1,
  'src/core/org/thread-supersede.ts': 1,
  'src/core/private-tasks/provider-rules.ts': 1,
  'src/core/replication/host-private.ts': 1,
  // Once per start.
  'src/core/routines/trigger-completion-pause.ts': 1,
  'src/core/search.ts': 1,
  'src/core/search/build.ts': 1,
  'src/core/search/wiring.ts': 1,
  'src/core/session-health-monitor.ts': 1,
  'src/core/sessions/brief-fresh.ts': 2,
  'src/core/sessions/brief-refresh.ts': 1,
  'src/core/sessions/brief-rules.ts': 1,
  'src/core/sessions/brief-structure.ts': 1,
  'src/core/sessions/host-admission.ts': 1,
  'src/core/sessions/letter-recheck.ts': 1,
  'src/core/sessions/matter-news.ts': 1,
  'src/core/sessions/needs-recheck.ts': 1,
  'src/core/sessions/task-watch.ts': 1,
  'src/core/status-consistency.ts': 1,
  'src/core/task-bulk-get.ts': 1,
  'src/core/task-manager.ts': 8,
  'src/core/task-outbox.ts': 1,
  // The places of a list that can still change; the store's list keeps its own with its shape.
  'src/core/task-tree-index.ts': 1,
  'src/core/user-status-sync.ts': 2,
}

/** The value `name` gets from `const [a, name] = await Promise.all([x, y])` or `const { tasks: name } = await readStore()`, as text. */
function fromPattern(d: ts.VariableDeclaration, name: string, sf: ts.SourceFile): string | null {
  if (ts.isIdentifier(d.name) || !d.initializer) return null
  const at = d.name.elements.findIndex((el) => ts.isBindingElement(el) && ts.isIdentifier(el.name) && el.name.text === name)
  if (at < 0) return null
  let init: ts.Expression = d.initializer
  while (ts.isAwaitExpression(init) || ts.isParenthesizedExpression(init)) init = init.expression
  if (ts.isObjectBindingPattern(d.name)) {
    const el = d.name.elements[at]!
    return (el.propertyName ?? el.name).getText(sf) === 'tasks' ? init.getText(sf) : ''
  }
  const list = ts.isCallExpression(init) && /^Promise\.all$/.test(init.expression.getText(sf)) ? init.arguments[0] : undefined
  return list && ts.isArrayLiteralExpression(list) ? list.elements[at]?.getText(sf) ?? '' : ''
}

/** What `name` was last declared as above `at`: its type and its first value, as text. */
function declared(name: string, at: ts.Node, sf: ts.SourceFile): { type: string; init: string } | null {
  for (let scope: ts.Node | undefined = at.parent; scope; scope = scope.parent) {
    let found: { type: string; init: string } | undefined
    const look = (n: ts.Node): void => {
      if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name) && n.name.text === name && n.pos < at.pos) found = { type: n.type?.getText(sf).replace(/\s+/g, ' ') ?? '', init: n.initializer?.getText(sf) ?? '' }
      else if (ts.isVariableDeclaration(n) && n.pos < at.pos && fromPattern(n, name, sf) !== null) found = { type: '', init: fromPattern(n, name, sf)! }
      // Another function's own names are not in sight here.
      else if (n === scope || !ts.isFunctionLike(n)) ts.forEachChild(n, look)
    }
    if (ts.isFunctionLike(scope) || ts.isSourceFile(scope)) look(scope)
    if (found) return found
  }
  return null
}

function isBoardList(list: ts.Expression, sf: ts.SourceFile): boolean {
  let e: ts.Expression = list
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e)) e = e.expression
  if (ts.isBinaryExpression(e)) return isBoardList(e.left, sf) || isBoardList(e.right, sf)
  if (ts.isCallExpression(e)) return BOARD_READS.test(`${e.expression.getText(sf).split('.').pop()}(`)
  if (ts.isPropertyAccessExpression(e)) return e.name.text === 'tasks' && /store/i.test(e.expression.getText(sf))
  if (!ts.isIdentifier(e)) return false
  const d = declared(e.text, e, sf)
  return !!d && (TASK_LIST_TYPE.test(d.type) || (BOARD_READS.test(d.init) && !/\.filter\(/.test(d.init)))
}

/** The rows' name when `f` is `(t) => ...`. */
const rowName = (f: ts.Node | undefined): string | null =>
  f && ts.isArrowFunction(f) && f.parameters[0] && ts.isIdentifier(f.parameters[0].name) ? f.parameters[0].name.text : null
const isIdOf = (e: ts.Node | undefined, row: string, sf: ts.SourceFile): boolean => e?.getText(sf) === `${row}.id`

/** The one statement or expression a loop runs per row. */
function only(body: ts.Node): ts.Node {
  if (ts.isBlock(body) && body.statements.length === 1) return only(body.statements[0]!)
  return ts.isExpressionStatement(body) ? body.expression : body
}
const setsEach = (body: ts.Node, row: string, sf: ts.SourceFile): boolean => {
  const call = only(body)
  return ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'set' && isIdOf(call.arguments[0], row, sf)
}

/** The lines of `source` that make an id map of a whole board list. */
export function boardIdMaps(source: string, file = 'source.ts'): number[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: number[] = []
  const hit = (n: ts.Node) => out.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)
  const walk = (n: ts.Node): void => {
    if (ts.isNewExpression(n) && n.expression.getText(sf) === 'Map' && n.arguments?.[0] && ts.isCallExpression(n.arguments[0])) {
      const map = n.arguments[0], f = map.arguments[0], row = rowName(f)
      if (row && ts.isPropertyAccessExpression(map.expression) && map.expression.name.text === 'map') {
        let pair: ts.Node = (f as ts.ArrowFunction).body
        while (ts.isAsExpression(pair) || ts.isParenthesizedExpression(pair)) pair = pair.expression
        if (ts.isArrayLiteralExpression(pair) && isIdOf(pair.elements[0], row, sf) && isBoardList(map.expression.expression, sf)) hit(n)
      }
    }
    if (ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer)) {
      const { name } = n.initializer.declarations[0]!
      if (ts.isIdentifier(name) && setsEach(n.statement, name.text, sf) && isBoardList(n.expression, sf)) hit(n)
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'forEach') {
      const f = n.arguments[0], row = rowName(f)
      if (row && setsEach((f as ts.ArrowFunction).body, row, sf) && isBoardList(n.expression.expression, sf)) hit(n)
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

let core: SourceSet
beforeAll(async () => { core = await loadSources(ROOT, ['src/core']) }, 60_000)

describe('id maps of the whole board', () => {
  it('no reader in src/core makes a new one: tasksByIdOf is shared', () => {
    const found: Record<string, number> = {}
    const lines: string[] = []
    for (const file of core.files) {
      if (file === OWNER || !/new Map|\.set\(/.test(core.text(file))) continue
      const at = boardIdMaps(core.text(file), file)
      if (at.length) found[file] = at.length
      if (at.length > (BASELINE[file] ?? 0)) lines.push(`${file}:${at.join(',')}`)
    }
    expect(lines, 'a map of every task by id: read taskStoreSnapshot() and use tasksByIdOf (src/core/tasks-by-id.ts), the one map all readers of that list share').toEqual([])
    expect(found, 'a site went: lower its number in BASELINE').toEqual(BASELINE)
  }, 60_000)

  it('sees each way of making one, and no map of a few tasks', () => {
    const hits = (body: string) => boardIdMaps(`async function f(all: readonly Task[], few: readonly string[], store: TaskStore) {\n${body}\n}`).length
    for (const made of [
      'const m = new Map(all.map((t) => [t.id, t] as const))',
      'const m = new Map(all.map((t) => [t.id, t.title]))',
      'const m = new Map((await listTasks()).map((task) => [task.id, task]))',
      'const rows = await tm.taskStoreSnapshot(); const m = new Map<string, Task>(rows.map((t) => [t.id, t]))',
      'const rows = given ?? await orgTasks(); const m = new Map((rows ?? []).map((t) => [t.id, t] as const))',
      'const m = new Map(store.tasks.map((t) => [t.id, t]))',
      'const m = new Map(); for (const t of all) m.set(t.id, t)',
      'const m = new Map(); for (const t of all) { m.set(t.id, t.title) }',
      'const m = new Map(); all.forEach((t, i) => m.set(t.id, i))',
      'const [s, rows] = await Promise.all([listSessions(), tm.taskStoreSnapshot()]); const m = new Map(rows.map((t) => [t.id, t]))',
      'const { tasks } = await readStore(); const m = new Map(tasks.map((t) => [t.id, t]))',
      'const { tasks: rows } = await readStoreView(); const m = new Map(rows.map((t) => [t.id, t]))',
      'const rows: readonly DeepReadonly<Task>[] = given; const m = new Map(rows.map((t) => [t.id, t]))',
    ]) expect(hits(made), made).toBe(1)
    for (const not of [
      'const m = tasksByIdOf(all)',
      'const m = new Map((await listTasksByIds(few)).map((t) => [t.id, t]))',
      'const m = new Map((await listTasks()).filter((t) => few.includes(t.id)).map((t) => [t.id, t]))',
      'const open = (await listTasks()).filter(isOpen); const m = new Map(open.map((t) => [t.id, t]))',
      'const m = new Map(few.map((id) => [id, 1]))',
      'const m = new Map(); for (const t of all) if (few.includes(t.id)) m.set(t.id, t)',
      'const m = new Map(threads.map((t) => [t.id, t]))',
      'const [rows, s] = await Promise.all([listSessions(), taskStoreSnapshot()]); const m = new Map(rows.map((t) => [t.id, t]))',
    ]) expect(hits(not), not).toBe(0)
  })
})
