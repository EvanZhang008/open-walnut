/**
 * Guard: a browser check that withholds a task from the page holds every way the task reaches it.
 *
 * A panel learns its session's task from the board's list, from the task's own record, and from
 * the socket's task events, which the task store takes in as rows while its list is still on the
 * way (web/src/hooks/useTasks.ts). 2026-12-19, task-view-waits.spec.ts (red on main CI, failed
 * again alone, then 4 of 8 runs on a dev host): it held the list and failed the record, but left
 * the socket open, so a `task:updated` the server sent when the session's turn settled brought
 * the task in, and the Threads pane drew (or stood loading its code beside the waiting column)
 * where the check expected "Loading this task" and then "Couldn't load this task".
 *
 * The class, two ways:
 * - holdTaskArrival (tests/e2e/browser/task-arrival-hold.ts) holds every frame the server can send
 *   that names the task. The shapes come from the server itself: every `task:` event emitted in
 *   src/ must have its payload declared in EventPayloadMap (src/core/event-types.ts, the type its
 *   emitters are checked against), each field of a declared payload that can carry the task (a
 *   Task, a list of them, an id) is filled with it, and the payload is framed as the socket does
 *   (src/web/ws/handler.ts) and shaped by the real lean shaper (src/web/ws/lean-frames.ts): whole,
 *   lean, and to a socket that never asked for lean frames. A new task event, a new field that
 *   carries a task, or a payload the guard cannot read fails here.
 * - A browser spec or helper that routes the board's list and fails a task's own record read
 *   (the way a check withholds a task) uses holdTaskArrival instead of its own two routes.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { code, files } from './helpers/source-reading'
import { leanShaper, newLeanState } from '../../src/web/ws/lean-frames.js'
import { LEAN_FIELD_MIN_BYTES } from '../../src/lib/ws-lean-protocol.js'
import type { WsFrame } from '../../src/web/ws/protocol.js'
import { bringsTask } from '../e2e/browser/task-arrival-hold'

const ROOT = path.resolve(__dirname, '../..')
const TASK = 'mx1abcde-0f1a'
const OTHER = 'mx9zyxwv-7e6d'
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')

/** EventNames' task constants (src/core/event-bus.ts): `TASK_UPDATED` -> `task:updated`. */
function taskEventNames(): Map<string, string> {
  const src = read('src/core/event-bus.ts')
  const block = src.slice(src.indexOf('export const EventNames'))
  return new Map([...block.matchAll(/\b(TASK_\w+):\s*'(task:[\w:-]+)'/g)].map((m) => [m[1], m[2]]))
}

/** Every `task:` event the server sends: emitted on the bus (which the socket relays) or broadcast to the sockets. */
function emittedTaskEvents(): string[] {
  const consts = taskEventNames()
  const out = new Set<string>()
  for (const f of files(path.join(ROOT, 'src'))) {
    for (const m of code(readFileSync(f, 'utf8')).matchAll(/\b(?:emit|broadcastEvent|sendToClient)\(\s*(?:\w+\s*,\s*)??(?:EventNames\.(TASK_\w+)|'(task:[\w:-]+)')/g)) {
      const name = m[1] ? consts.get(m[1]) : m[2]
      expect(name, `${path.relative(ROOT, f)}: EventNames.${m[1]} is not a task event name`).toBeTruthy()
      out.add(name!)
    }
  }
  return [...out].sort()
}

/** The declared payload of each `task:` event (EventPayloadMap): its type name and its fields. */
function declaredTaskEvents(): Map<string, { type: string; fields: Array<{ name: string; type: string }> | null }> {
  const src = read('src/core/event-types.ts')
  const bodies = new Map<string, string>()
  for (const m of src.matchAll(/export interface (\w+)\s*\{([^]*?)\n?\}/g)) bodies.set(m[1], m[2])
  for (const m of src.matchAll(/export type (\w+)\s*=\s*\{([^]*?)\n?\}/g)) bodies.set(m[1], m[2])
  // A payload with no fields at all (`Record<string, never>`).
  for (const m of src.matchAll(/export type (\w+)\s*=\s*Record<string,\s*never>/g)) bodies.set(m[1], '')
  const map = src.slice(src.indexOf('export interface EventPayloadMap'))
  const out = new Map<string, { type: string; fields: Array<{ name: string; type: string }> | null }>()
  for (const m of map.matchAll(/'(task:[\w:-]+)':\s*(\w+);/g)) {
    const body = bodies.get(m[2])
    const fields = body === undefined ? null : [...body.replace(/\/\*[^]*?\*\/|\/\/.*$/gm, '').matchAll(/(\w+)\??:\s*([^;\n]+?)\s*(?:;|$)/gm)].map((f) => ({ name: f[1], type: f[2].trim() }))
    out.set(m[1], { type: m[2], fields })
  }
  return out
}

/** A value of a field's declared type that names `id`, or null when that type cannot carry a task. */
function naming(field: { name: string; type: string }, id: string): unknown {
  const row = { id, title: 'Plum tree', phase: 'TODO', note: 'n'.repeat(LEAN_FIELD_MIN_BYTES + 10) }
  const t = field.type.replace(/\s*\|\s*(null|undefined)\b/g, '')
  if (/^Task$/.test(t)) return row
  if (/^(readonly\s+)?Task\[\]$|^(Readonly)?Array<Task>$/.test(t)) return [row]
  if (t === 'string' && /^(id|taskId)$|TaskId$/.test(field.name)) return id
  if (/^(readonly\s+)?string\[\]$/.test(t) && /^taskIds$|TaskIds$/.test(field.name)) return [id]
  // A type of its own whose rows have an id (TaskMergedInto): another task's row, held anyway.
  return null
}

/** The frames a socket gets for one payload, as src/web/ws/handler.ts frames them: plain, then lean (first and repeated). */
function framesOf(name: string, data: unknown): string[] {
  const plain: WsFrame = { type: 'event', name, data, seq: 1 }
  const out = [JSON.stringify(plain)]
  const state = newLeanState()
  for (let seq = 2; seq <= 3; seq++) {
    const shaper = leanShaper(name, data)
    const frame: WsFrame = { type: 'event', name, data: shaper ? shaper(state) : data, seq }
    out.push(JSON.stringify(frame))
  }
  return out
}

describe('holdTaskArrival holds every frame the server sends that names the task', () => {
  const declared = declaredTaskEvents()
  const emitted = emittedTaskEvents()

  it('every task event the server sends has its payload declared', () => {
    expect(emitted).toEqual(expect.arrayContaining(['task:created', 'task:updated', 'task:completed']))
    expect(emitted.filter((n) => !declared.has(n)), 'declare its payload in EventPayloadMap (src/core/event-types.ts)').toEqual([])
    expect([...declared].filter(([, d]) => d.fields === null).map(([n, d]) => `${n}: ${d.type}`), 'a payload type this guard cannot read').toEqual([])
  })

  it('every task event the page listens to is one the server declares', () => {
    const heard = new Set<string>()
    for (const f of files(path.join(ROOT, 'web/src'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\b(?:useEvent|onEvent)\(\s*['"`](task:[\w:-]+)['"`]/g)) heard.add(m[1])
    }
    expect(heard.size).toBeGreaterThan(0)
    expect([...heard].filter((n) => !declared.has(n))).toEqual([])
  })

  it('every field that can carry a task is one the guard can fill', () => {
    // A field whose type names Task in a way `naming` does not build (a map, a nested row) is a
    // shape the hold was never checked against.
    const unread = [...declared].flatMap(([n, d]) => (d.fields ?? [])
      .filter((f) => /\bTask\b/.test(f.type) && naming(f, TASK) === null)
      .map((f) => `${n}.${f.name}: ${f.type}`))
    expect(unread).toEqual([])
  })

  const samples = [...declared].flatMap(([n, d]) => (d.fields ?? [])
    .filter((f) => naming(f, TASK) !== null)
    .map((f) => ({ label: `${n} ${f.name}: ${f.type}`, name: n, field: f.name, of: (id: string) => naming(f, id) })))

  it('finds the rows the store takes in', () => {
    for (const n of ['task:created', 'task:updated', 'task:completed']) expect(samples.some((s) => s.name === n && s.field === 'task')).toBe(true)
  })

  it.each(samples)('$label: held, plain and lean', ({ name, field, of }) => {
    for (const frame of framesOf(name, { [field]: of(TASK) })) expect(bringsTask(frame, TASK), frame.slice(0, 200)).toBe(true)
    expect(bringsTask(Buffer.from(framesOf(name, { [field]: of(TASK) })[0]), TASK)).toBe(true)
  })

  it.each(samples)('$label: another task passes', ({ name, field, of }) => {
    for (const frame of framesOf(name, { [field]: of(OTHER) })) expect(bringsTask(frame, TASK)).toBe(false)
  })

  it('a frame that only mentions the task, or is no event, passes', () => {
    expect(bringsTask(JSON.stringify({ type: 'event', name: 'session:turn-settled', data: { sessionId: 's-1', taskId: TASK }, seq: 4 }), TASK)).toBe(false)
    expect(bringsTask(JSON.stringify({ type: 'res', id: '1', ok: true, payload: { task: { id: TASK } } }), TASK)).toBe(false)
    expect(bringsTask(`not json ${TASK}`, TASK)).toBe(false)
    expect(bringsTask(framesOf('task:updated', { task: { id: TASK } })[0], '')).toBe(false)
  })
})

describe('a browser check that withholds a task uses holdTaskArrival', () => {
  const dir = path.join(ROOT, 'tests/e2e/browser')
  const HELPER = path.join(dir, 'task-arrival-hold.ts')

  /** The source of each `.route(` call with what follows it (its matcher and callback, roughly). */
  const routes = (src: string) => [...src.matchAll(/\.route\(/g)].map((m) => src.slice(m.index!, m.index! + 600))
  const routesList = (r: string) => /pathname === '\/api\/tasks'|'\*\*\/api\/tasks(\?\*\*)?'|\/\\\/api\\\/tasks(\(\\\?\|\$\)|\\\?)\//.test(r.slice(0, 200))
  const failsRecord = (r: string) => /\/api\/tasks\/\$\{/.test(r.slice(0, 200)) && /\babort\(/.test(r)

  it('no spec or helper fails a task\'s own read beside a route of the list with routes of its own', () => {
    const offenders: string[] = []
    for (const f of files(dir)) {
      if (f === HELPER) continue
      const rs = routes(code(readFileSync(f, 'utf8')))
      if (rs.some(routesList) && rs.some(failsRecord)) offenders.push(path.relative(ROOT, f))
    }
    expect(offenders, 'withhold the task with holdTaskArrival (tests/e2e/browser/task-arrival-hold.ts): it holds the socket\'s task events too').toEqual([])
  })

  it('the detector sees the shape it is for', () => {
    const own = `await page.route((url) => url.pathname === '/api/tasks', async (route) => { await held; await route.continue() })
      await page.route((url) => url.pathname === \`/api/tasks/\${id}\`, async (route) => { if (fail) return route.abort('failed') })`
    const rs = routes(own)
    expect(rs.some(routesList) && rs.some(failsRecord)).toBe(true)
  })

  it('task-view-waits.spec.ts withholds its task with it', () => {
    const src = readFileSync(path.join(dir, 'task-view-waits.spec.ts'), 'utf8')
    expect(src).toMatch(/\bholdTaskArrival\(/)
  })
})
