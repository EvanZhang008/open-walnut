/**
 * Ratchet: no code changes a task it read from the store in place (src/core/task-cache-rows.ts).
 *
 * The store's cached task objects are frozen. getTask, listTasks, getChildTasks and listTasksSlim
 * hand out new top-level objects whose nested arrays and objects (tags, session_ids, ext, …) are
 * the cached frozen ones; listOpenTaskViews and taskStoreSnapshot hand out the cached objects
 * themselves. Their types say `Task` (425 call sites pass them to `Task` parameters, 2026-12-12), so
 * the compiler does not refuse `task.tags.push(x)` on one: in production it throws a TypeError.
 * This scans src/ for those writes on a value bound from one of them, and fails on any (the
 * baseline is empty). A field given a fresh value first (`t.tags = [...t.tags]`) is the caller's,
 * but only by a statement that always runs before the write: one under an `if`, an `else`, a `&&`
 * or a `?:`, or in a block closed before the write, may not have run (the field is still frozen).
 *
 * What it looks for, after a binding (`const t = await getTask(…)`, `for (const t of await
 * listTasks(…))`, `tasks.forEach((t) => …)` on a list bound so, a callback's parameter anywhere in a
 * chain on it (`tasks.filter(…).forEach((t) => …)`), a whole-store writer's
 * `store.tasks.find(…)` on `await readStore()`): push, pop, shift, unshift, splice, sort, reverse,
 * fill or copyWithin on a field; an assignment below a field (`t.ext.y = z`, `t.tags[0] = x`);
 * `delete t.ext.y`; `Object.assign(t.ext, …)`, each also through `!` and `as` casts
 * (`t.ext!.y`, `(t.ext as T).y`, `(t as T).ext.y`); and on the cached objects themselves
 * (listOpenTaskViews, taskStoreSnapshot, taskStoreForReplica's rows, a watcher's openTasks) any
 * assignment to a field.
 *
 * What it cannot follow stays out: a value passed on under another name (an alias, a parameter of
 * another function), a destructured field (`const { ext } = t`), a row reached through an index or
 * a Map. The frozen objects throw at such a write all the same; the vitest pass of every write
 * (verifySkippedRows) and the production sample catch a row that changed without throwing.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')

/** Accessors of one task whose values carry the cache's frozen nested values. */
const CLONE_OF_ONE = ['getTask', 'findTaskByExtId']
/** Accessors of a list of them. */
const CLONE_LISTS = ['listTasks', 'getChildTasks', 'listTasksSlim', 'queryTasksSlim', 'queryTasks', 'listTasksByIds']
/** Accessors that hand out the frozen cached objects themselves (a watcher's `deps.openTasks()` is listOpenTaskViews;
 *  the org's orgTasks and orgTaskView are taskStoreSnapshot's rows, since 2026-12-15). */
const FROZEN_LISTS = ['listOpenTaskViews', 'taskStoreSnapshot', 'openTasks', 'orgTasks', 'orgTaskView']
const MUTATORS = 'push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin'
/** How far after its binding a value is followed (a function body, about). */
const REACH = 6000
/** Not preceded by an identifier character or a dot: `t` never matches inside `ctx.t`. */
const B = '(?<![\\w$.])'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Callbacks of a list's methods: their first parameter is one of its rows. */
const ROW_CALLBACKS = new Set(['forEach', 'map', 'filter', 'find', 'findLast', 'some', 'every', 'flatMap', 'sort'])

/** The index just past the `)` that closes the `(` at `open`, or -1. */
function closeOf(code: string, open: number): number {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    const c = code[i]
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i + 1
  }
  return -1
}

/**
 * Each row callback's parameter in the chain of calls that starts at `from` (just past the list's
 * name): `.filter((t) => …).forEach((t) => …)` names both. `at` is where the parameter is bound.
 */
function chainParams(code: string, from: number): { name: string; at: number }[] {
  const out: { name: string; at: number }[] = []
  const step = /^\s*\??\.\s*([\w$]+)\s*\(/
  let i = from
  for (;;) {
    const m = step.exec(code.slice(i, i + 200))
    if (!m) return out
    const open = i + m[0].length - 1
    if (ROW_CALLBACKS.has(m[1]!)) {
      const arg = /^\(\s*(?:async\s+)?(?:function\s*)?\(?\s*([\w$]+)/.exec(code.slice(open, open + 200))
      if (arg) out.push({ name: arg[1]!, at: open + arg[0].length })
    }
    const end = closeOf(code, open)
    if (end < 0) return out
    i = end
  }
}

/**
 * Whether the assignment at `a` always runs before the write at `w`: it starts a statement that no
 * `if`, `else`, `&&`, `?:` or arrow makes conditional, and no block it is in closes before `w`.
 */
function alwaysBefore(code: string, a: number, w: number): boolean {
  const before = code.slice(0, a).trimEnd()
  if (/(?:^|[^\w$])(?:else|do)$/.test(before)) return false
  const last = before.at(-1)
  if (last && /[&|?:,(=>!<+\-*\/%]/.test(last)) return false
  if (last === ')') {
    let depth = 0
    let i = before.length - 1
    for (; i >= 0; i--) {
      if (before[i] === ')') depth++
      else if (before[i] === '(' && --depth === 0) break
    }
    if (/(?:^|[^\w$])(?:if|for|while)\s*$/.test(before.slice(0, Math.max(i, 0)))) return false
  }
  let depth = 0
  for (let i = a; i < w; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}' && --depth < 0) return false
  }
  return true
}

/** Comments become spaces (offsets and lines stay where they were). */
function withoutComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(?<![:"'`\\])\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
}

interface Binding { name: string; pattern: string; at: number; frozen: boolean }

const call = (names: string[]) => `\\(?\\s*await\\s+(?:[\\w$]+\\.)?(?:${names.join('|')})\\(`
const decl = (names: string[]) => new RegExp(`(?:const|let|var)\\s+([\\w$]+)\\s*(?::[^=\\n]+)?=\\s*${call(names)}`, 'g')

function bindings(src: string): Binding[] {
  const out: Binding[] = []
  const one = (name: string, at: number, frozen: boolean) => { if (name !== '_') out.push({ name, pattern: B + esc(name), at, frozen }) }
  for (const m of src.matchAll(decl(CLONE_OF_ONE))) one(m[1]!, m.index! + m[0].length, false)
  // Lists: a name bound to one, as a pattern (`rows`, `page.tasks`, `store.tasks`), and whether its rows are frozen.
  const lists: { pattern: string; at: number; frozen: boolean }[] = []
  for (const [names, frozen] of [[CLONE_LISTS, false], [FROZEN_LISTS, true]] as const) {
    for (const m of src.matchAll(decl([...names]))) lists.push({ pattern: esc(m[1]!), at: m.index! + m[0].length, frozen })
    for (const m of src.matchAll(new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+([\\w$]+)\\s+of\\s+${call([...names])}`, 'g'))) one(m[1]!, m.index! + m[0].length, frozen)
  }
  for (const m of src.matchAll(/(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]+)?=\s*\(\s*await\s+(?:[\w$]+\.)?taskStoreForReplica\(\)\s*\)\.tasks/g)) {
    lists.push({ pattern: esc(m[1]!), at: m.index! + m[0].length, frozen: true })
  }
  // Objects holding lists of clones: a query page, the dashboard, a whole-store writer's readStore().
  const holders: [string[], string[]][] = [[['queryTasksPage'], ['tasks']], [['getDashboardData'], ['urgent_tasks', 'today_tasks', 'recent_tasks']], [['readStore'], ['tasks']]]
  for (const [names, fields] of holders) {
    for (const m of src.matchAll(decl(names))) for (const f of fields) lists.push({ pattern: `${esc(m[1]!)}\\.${f}`, at: m.index! + m[0].length, frozen: false })
  }
  for (const { pattern: list, at, frozen } of lists) {
    const reach = src.slice(at, at + REACH)
    for (const k of reach.matchAll(new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+([\\w$]+)\\s+of\\s+${list}\\b`, 'g'))) one(k[1]!, at + k.index! + k[0].length, frozen)
    for (const k of reach.matchAll(new RegExp(`${B}${list}(?![\\w$])`, 'g'))) {
      for (const p of chainParams(src, at + k.index! + k[0].length)) one(p.name, p.at, frozen)
    }
    for (const k of reach.matchAll(new RegExp(`(?:const|let)\\s+([\\w$]+)\\s*(?::[^=\\n]+)?=\\s*${list}\\s*\\.\\s*find\\(`, 'g'))) one(k[1]!, at + k.index! + k[0].length, frozen)
    // A row found and written in one expression: `store.tasks.find(...).session_ids.push(x)`.
    out.push({ name: `${list.replace(/\\/g, '')}.find()`, pattern: `${B}${list}\\s*\\.\\s*find\\([^;\\n]*?\\)`, at, frozen })
  }
  return out
}

/** A write below a field: `.x =`, `[k] =`, `+=`, `++`, … after any number of steps. */
const TAIL = '(?:\\??\\.[\\w$]+!*|\\[[^\\]\\n]+\\]!*)+\\s*(?:=(?![=>])|\\+=|-=|\\|\\|=|&&=|\\?\\?=|\\+\\+|--)'
const MUT = `\\??\\.(?:${MUTATORS})\\(`
/** The ways a field of `x` is reached: `x.f`, `x!.f!`, `(x.f as T)`, `(x as T).f`. Group 1 is the field. */
const heads = (x: string) => [
  `${x}!*\\??\\.([\\w$]+)!*`,
  `\\(\\s*${x}!*\\??\\.([\\w$]+)!*\\s+as\\s+[^)]+\\)`,
  `\\(\\s*${x}!*\\s+as\\s+[^)]+\\)!*\\??\\.([\\w$]+)!*`,
]

/** Whether `x.field` is given a value of its own (not `x.field ?? …`) by a statement that always runs before `w`. */
function freshFirst(reach: string, x: string, field: string, w: number): boolean {
  for (const a of reach.slice(0, w).matchAll(new RegExp(`${x}!*\\.${esc(field)}\\s*=(?![=>])\\s*`, 'g'))) {
    const rhs = reach.slice(a.index! + a[0].length, w)
    if (new RegExp(`^${x}!*\\??\\.${esc(field)}\\s*(?:\\?\\?|\\|\\|)`).test(rhs)) continue
    if (alwaysBefore(reach, a.index!, w)) return true
  }
  return false
}

/** `file:line: name.field` for every in-place write on a value bound from an accessor above. */
export function inPlaceWrites(src: string, file: string): string[] {
  const code = withoutComments(src)
  const hits = new Set<string>()
  for (const { name, pattern: x, at, frozen } of bindings(code)) {
    const reach = code.slice(at, at + REACH)
    const patterns = heads(x).flatMap((h) => [`${h}${MUT}`, `${h}${TAIL}`, `delete\\s+${h}\\s*(?:\\??\\.|\\[)`, `Object\\.assign\\(\\s*${h}`])
    if (frozen) patterns.push(`${x}!*\\??\\.([\\w$]+)\\s*(?:=(?![=>])|\\+=|-=|\\+\\+|--)`, `\\(\\s*${x}\\s+as\\s+[^)]+\\)\\.([\\w$]+)\\s*=(?![=>])`, `(?:delete\\s+${x}\\.|Object\\.assign\\(\\s*${x}\\s*,)()`)
    for (const p of patterns) {
      for (const m of reach.matchAll(new RegExp(p, 'g'))) {
        const field = m[1] ?? ''
        // A fresh value set on the field first, always, is the caller's own (not for the frozen objects).
        if (!frozen && field && freshFirst(reach, x, field, m.index!)) continue
        const line = code.slice(0, at + m.index!).split('\n').length
        hits.add(`${file}:${line}: ${name}.${field}`)
      }
    }
  }
  return [...hits].sort()
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('a task read from the store is never changed in place', () => {
  it('finds each kind of in-place write it looks for, and not a field given a fresh value first', () => {
    // Each case alone: one binding's reach must not run into the next case.
    const found: Record<string, string> = {
      'async function a(id) { const t = await getTask(id); t.tags.push("x") }': 't.tags',
      'async function a() { for (const t of await listTasks({})) { t.ext.svc = 1 } }': 't.ext',
      'async function a(id) { const task = await tm.getTask(id); delete task.ext.svc }': 'task.ext',
      'async function a() { const all = await listTasksSlim({}); all.forEach((t) => Object.assign(t.ext, {})) }': 't.ext',
      'async function a() { const rows = await getChildTasks("p"); for (const r of rows) r.session_ids.sort() }': 'r.session_ids',
      'async function a() { for (const v of await listOpenTaskViews(5)) v.title = "x" }': 'v.title',
      'async function a(id) { const t = await getTask(id); t.tags[0] = "y" }': 't.tags',
      'async function a(id) { const t = await getTask(id); t.ext!.x = 1 }': 't.ext',
      'async function a(id) { const t = await getTask(id); (t.ext as any).x = 1 }': 't.ext',
      'async function a(id) { const t = await getTask(id); (t.tags as string[]).push("x") }': 't.tags',
      'async function a(id) { const t = await getTask(id); (t as any).ext.x = 1 }': 't.ext',
      'async function a(id) { const store = await readStore(); store.tasks.find((t) => t.id === id).session_ids.push(x) }': 'store.tasks.find().session_ids',
      'async function a(id) { const store = await readStore(); const task = store.tasks.find((t) => t.id === id)!; task.tags.push("x") }': 'task.tags',
      'async function a() { const rows = (await tm.taskStoreForReplica()).tasks; for (const r of rows) r.title = "x" }': 'r.title',
      'async function a() { const all = await deps.openTasks(); all.forEach((t) => { t.phase = "x" }) }': 't.phase',
      'async function a(q) { const p = await queryTasksPage(q); p.tasks.forEach((t) => t.tags.sort()) }': 't.tags',
      'async function a() { const t = await findTaskByExtId("a", "b"); delete t.ext.a }': 't.ext',
      'async function a() { const d = await getDashboardData(); for (const t of d.urgent_tasks) t.tags.push("x") }': 't.tags',
      'async function a(ids) { const rows = await listTasksByIds(ids); rows.map((t) => t.session_ids.reverse()) }': 't.session_ids',
      'async function a(q) { for (const t of await queryTasks(q)) t.ext.k = 1 }': 't.ext',
      // A fresh value that may not have run: the field is still the frozen one when it exists.
      'async function a(id) { const t = await getTask(id); if (!t.tags) t.tags = []; t.tags.push("x") }': 't.tags',
      'async function a(id) { const t = await getTask(id)\n  if (!t.tags) {\n    t.tags = []\n  }\n  t.tags.push("x") }': 't.tags',
      'async function a(id) { const t = await getTask(id); t.tags = t.tags ?? []; t.tags.push("x") }': 't.tags',
      'async function a(id, c) { const t = await getTask(id); c && (t.tags = []); t.tags.push("x") }': 't.tags',
      // A callback's parameter further down a chain on the list.
      'async function a() { const list = await listTasks({}); list.filter((t) => t.phase).forEach((t) => t.tags.push("x")) }': 't.tags',
      'async function a() { const list = await listTasks({})\n  list\n    .filter((t) => t.phase)\n    .map((t) => t)\n    .forEach(function (r) { r.ext.k = 1 }) }': 'r.ext',
    }
    // One hit each, at the write's line (a case on several lines writes on its last).
    for (const [src, field] of Object.entries(found)) expect(inPlaceWrites(src, 'p.ts'), src).toEqual([`p.ts:${src.split('\n').length}: ${field}`])
    const own = [
      'async function a(id) { const t = await getTask(id); t.tags = [...(t.tags ?? [])]; t.tags.push("x") }',
      'async function a(id) { const t = await getTask(id); const ctx = { t: {} }; ctx.t.x = 1; out.result.push(t.id) }',
      'async function a(id) { const t = await getTask(id); t.title = "renamed" }',
      'async function a(id) { const store = await readStore(); const task = store.tasks.find((t) => t.id === id)!; task.tags = [...task.tags]; task.tags.push("x") }',
      '// const t = await getTask(id); t.tags.push("x")',
      'async function a(id) { const t = await getTask(id)\n  log(t.id)\n  t.tags = [...(t.tags ?? [])]\n  t.tags.push("x") }',
      'async function a(id) { const t = await getTask(id); if (t) { t.tags = [...t.tags]; t.tags.push("x") } }',
    ]
    for (const src of own) expect(inPlaceWrites(src, 'own.ts'), src).toEqual([])
  })

  it('src/ holds none (an empty baseline: copy the nested value, or replace it, before changing it)', () => {
    const hits = sourceFiles(SRC).flatMap((file) => inPlaceWrites(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file)))
    expect(hits).toEqual([])
  })
})
