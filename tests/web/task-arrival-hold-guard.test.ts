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
 * - holdTaskArrival (tests/e2e/browser/task-arrival-hold.ts) holds a frame of every task event the
 *   page listens to, whole or lean, in every shape that names the task; a new task event the
 *   page takes in is held too, or this fails.
 * - A browser spec or helper that routes the board's list and fails a task's own record read
 *   (the way a check withholds a task) uses holdTaskArrival instead of its own two routes.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { code, files } from './helpers/source-reading'
import { LEAN_TASK_EVENTS } from '../../src/lib/ws-lean-protocol'
import { bringsTask } from '../e2e/browser/task-arrival-hold'

const ROOT = path.resolve(__dirname, '../..')
const TASK = 'mx1abcde-0f1a'
const OTHER = 'mx9zyxwv-7e6d'

/** Every `task:` event a page listens to: useEvent('task:...') anywhere in the SPA, and the ones a lean socket rebuilds. */
function pageTaskEvents(): string[] {
  const names = new Set<string>(LEAN_TASK_EVENTS.filter((n) => n.startsWith('task:')))
  for (const f of files(path.join(ROOT, 'web/src'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/\buseEvent\(\s*['"`](task:[\w:-]+)['"`]/g)) names.add(m[1])
  }
  return [...names].sort()
}

const frame = (name: string, data: unknown) => JSON.stringify({ type: 'event', name, data, seq: 7 })

describe('holdTaskArrival holds every task event that names the task', () => {
  const events = pageTaskEvents()

  it('finds the task events the page takes in', () => {
    // The store's own: a row comes in by these (useTasks.ts).
    expect(events).toEqual(expect.arrayContaining(['task:created', 'task:updated', 'task:completed']))
  })

  it.each(events)('%s, in every shape that names the task', (name) => {
    expect(bringsTask(frame(name, { task: { id: TASK, title: 'Plum tree' } }), TASK)).toBe(true)
    expect(bringsTask(frame(name, { id: TASK }), TASK)).toBe(true)
    expect(bringsTask(Buffer.from(frame(name, { task: { id: TASK } })), TASK)).toBe(true)
    expect(bringsTask(frame(name, { taskId: TASK }), TASK)).toBe(true)
    // A lean frame (src/web/ws/lean-frames.ts): the row's id with what was left out.
    expect(bringsTask(frame(name, { task: { id: TASK, note: null }, lean: { v: 1, kind: 'task', omit: ['note'], keep: [] } }), TASK)).toBe(true)
  })

  it.each(events)('%s of another task passes', (name) => {
    expect(bringsTask(frame(name, { task: { id: OTHER, title: `Under ${TASK}` } }), TASK)).toBe(false)
  })

  it('a frame that only mentions the task, or is no event, passes', () => {
    expect(bringsTask(frame('session:turn-settled', { sessionId: 's-1', taskId: TASK }), TASK)).toBe(false)
    expect(bringsTask(JSON.stringify({ type: 'res', id: '1', ok: true, payload: { task: { id: TASK } } }), TASK)).toBe(false)
    expect(bringsTask(`not json ${TASK}`, TASK)).toBe(false)
    expect(bringsTask(frame('task:updated', { task: { id: TASK } }), '')).toBe(false)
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
