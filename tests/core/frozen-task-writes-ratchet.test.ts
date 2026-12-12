/**
 * Ratchet: no code changes a task it read from the store in place (src/core/task-cache-rows.ts).
 *
 * The store's cached task objects are frozen. getTask, listTasks, getChildTasks and listTasksSlim
 * hand out new top-level objects whose nested arrays and objects (tags, session_ids, ext, …) are
 * the cached frozen ones; listOpenTaskViews and taskStoreSnapshot hand out the cached objects
 * themselves. Their types say `Task` (425 call sites pass them to `Task` parameters, 2026-12-12), so
 * the compiler does not refuse `task.tags.push(x)` on one: in production it throws a TypeError.
 * This scans src/ for those writes on a value bound from one of them, and fails on any (the
 * baseline is empty). A field given a fresh value first (`t.tags = [...t.tags]`) is the caller's.
 *
 * What it looks for, after a binding (`const t = await getTask(…)`, `for (const t of await
 * listTasks(…))`, `tasks.forEach((t) => …)` on a list bound so): push, pop, shift, unshift, splice,
 * sort, reverse, fill or copyWithin on a field; an assignment below a field (`t.ext.y = z`,
 * `t.tags[0] = x`); `delete t.ext.y`; `Object.assign(t.ext, …)`; and on the cached objects
 * themselves (listOpenTaskViews, taskStoreSnapshot) any assignment to a field.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')

/** Accessors whose values carry the cache's frozen nested values. */
const CLONE_OF_ONE = 'getTask'
const CLONE_LISTS = ['listTasks', 'getChildTasks', 'listTasksSlim', 'queryTasksSlim']
/** Accessors that hand out the frozen cached objects themselves. */
const FROZEN_LISTS = ['listOpenTaskViews', 'taskStoreSnapshot']
const MUTATORS = 'push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin'
/** How far after its binding a value is followed (a function body, about). */
const REACH = 6000
/** Not preceded by an identifier character or a dot: `t` never matches inside `ctx.t`. */
const B = '(?<![\\w$.])'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Comments become spaces (offsets and lines stay where they were). */
function withoutComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(?<![:"'`\\])\/\/[^\n]*/g, (m) => ' '.repeat(m.length))
}

interface Binding { name: string; at: number; frozen: boolean }

function bindings(src: string): Binding[] {
  const out: Binding[] = []
  const call = (names: string[]) => `\\(?\\s*await\\s+(?:[\\w$]+\\.)?(?:${names.join('|')})\\(`
  const decl = (names: string[]) => new RegExp(`(?:const|let|var)\\s+([\\w$]+)\\s*(?::[^=\\n]+)?=\\s*${call(names)}`, 'g')
  for (const m of src.matchAll(decl([CLONE_OF_ONE]))) out.push({ name: m[1]!, at: m.index! + m[0].length, frozen: false })
  for (const [names, frozen] of [[CLONE_LISTS, false], [FROZEN_LISTS, true]] as const) {
    for (const m of src.matchAll(decl([...names]))) {
      const list = m[1]!
      const at = m.index! + m[0].length
      const reach = src.slice(at, at + REACH)
      for (const k of reach.matchAll(new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+([\\w$]+)\\s+of\\s+${esc(list)}\\b`, 'g'))) {
        out.push({ name: k[1]!, at: at + k.index! + k[0].length, frozen })
      }
      for (const k of reach.matchAll(new RegExp(`${B}${esc(list)}\\s*\\.\\s*(?:forEach|map|filter|find|some|every|flatMap)\\(\\s*\\(?\\s*([\\w$]+)`, 'g'))) {
        out.push({ name: k[1]!, at: at + k.index! + k[0].length, frozen })
      }
    }
    for (const m of src.matchAll(new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+([\\w$]+)\\s+of\\s+${call([...names])}`, 'g'))) {
      out.push({ name: m[1]!, at: m.index! + m[0].length, frozen })
    }
  }
  return out.filter((b) => b.name !== '_')
}

/** `file:line: name.field` for every in-place write on a value bound from an accessor above. */
export function inPlaceWrites(src: string, file: string): string[] {
  const code = withoutComments(src)
  const hits = new Set<string>()
  for (const { name, at, frozen } of bindings(code)) {
    const x = B + esc(name)
    const reach = code.slice(at, at + REACH)
    const patterns = [
      new RegExp(`${x}\\??\\.([\\w$]+)\\??\\.(?:${MUTATORS})\\(`, 'g'),
      new RegExp(`${x}\\??\\.([\\w$]+)(?:\\??\\.[\\w$]+|\\[[^\\]\\n]+\\])+\\s*(?:=(?![=>])|\\+=|-=|\\|\\|=|&&=|\\?\\?=|\\+\\+|--)`, 'g'),
      new RegExp(`delete\\s+${x}\\??\\.([\\w$]+)\\s*[.[]`, 'g'),
      new RegExp(`Object\\.assign\\(\\s*${x}\\??\\.([\\w$]+)`, 'g'),
      ...(frozen ? [new RegExp(`${x}\\.([\\w$]+)\\s*(?:=(?![=>])|\\+=|-=|\\+\\+|--)`, 'g'), new RegExp(`(?:delete\\s+${x}\\.|Object\\.assign\\(\\s*${x}\\s*,)()`, 'g')] : []),
    ]
    for (const re of patterns) {
      for (const m of reach.matchAll(re)) {
        const field = m[1] ?? ''
        // A fresh value set on the field first is the caller's own (not for the frozen objects).
        if (!frozen && field && new RegExp(`${x}\\.${esc(field)}\\s*=(?!=)`).test(reach.slice(0, m.index!))) continue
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
    const planted = [
      'async function a(id) { const t = await getTask(id); t.tags.push("x") }',
      'async function b() { for (const t of await listTasks({})) { t.ext.svc = 1 } }',
      'async function c(id) { const task = await tm.getTask(id); delete task.ext.svc }',
      'async function d() { const all = await listTasksSlim({}); all.forEach((t) => Object.assign(t.ext, {})) }',
      'async function e() { const rows = await getChildTasks("p"); for (const r of rows) r.session_ids.sort() }',
      'async function f() { for (const v of await listOpenTaskViews(5)) v.title = "x" }',
      'async function g(id) { const t = await getTask(id); t.tags[0] = "y" }',
    ].join('\n')
    expect(inPlaceWrites(planted, 'planted.ts')).toEqual([
      'planted.ts:1: t.tags', 'planted.ts:2: t.ext', 'planted.ts:3: task.ext', 'planted.ts:4: t.ext',
      'planted.ts:5: r.session_ids', 'planted.ts:6: v.title', 'planted.ts:7: t.tags',
    ])
    const own = [
      'async function a(id) { const t = await getTask(id); t.tags = [...(t.tags ?? [])]; t.tags.push("x") }',
      'async function b(id) { const t = await getTask(id); const ctx = { t: {} }; ctx.t.x = 1; out.result.push(t.id) }',
      'async function c(id) { const t = await getTask(id); t.title = "renamed" }',
      '// const t = await getTask(id); t.tags.push("x")',
    ].join('\n')
    expect(inPlaceWrites(own, 'own.ts')).toEqual([])
  })

  it('src/ holds none (an empty baseline: copy the nested value, or replace it, before changing it)', () => {
    const hits = sourceFiles(SRC).flatMap((file) => inPlaceWrites(fs.readFileSync(file, 'utf8'), path.relative(ROOT, file)))
    expect(hits).toEqual([])
  })
})
