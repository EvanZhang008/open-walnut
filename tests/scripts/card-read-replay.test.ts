/**
 * The count of real card reads the private-card brake would refuse (scripts/card-read-replay.ts), on a
 * made-up request log and made-up tasks served by a small HTTP stub: the counts are right both ways
 * of each open switch, only reads with no effect are asked of the server, and no title, no word of a
 * card and no search query is in what it prints.
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-read-replay'))
const { asText, optionsOf, replay } = await import('../../scripts/card-read-replay.js')

/** In every made-up title: none of it may be printed. */
const SECRET = 'Marigold'
const held = { sync_hold: { target: 'tracker', state: 'private', at: '2026-06-01T00:00:00.000Z' } }
const task = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, title: `${SECRET} ${id}`, project: 'Garden', source: 'local', phase: 'IN_PROGRESS', status: 'in_progress', ...over })
const TASKS = [
  task('task-main', { org_role: 'main', project: 'Inbox', session_ids: ['sid-main'] }),
  task('task-lead', { org_role: 'lead', session_id: 'sid-lead' }),
  task('task-holder', { ...held, parent_task_id: 'task-lead', session_ids: ['sid-holder-old', 'sid-holder'] }),
  task('task-worker', { parent_task_id: 'task-holder', session_ids: ['sid-worker'] }),
  task('task-listed', { session_ids: ['sid-listed'] }),
  task('task-stranger', { session_ids: ['sid-stranger'] }),
  task('task-ask', { project: 'Ask Gardener', walnut_agent: true, session_ids: ['sid-ask'] }),
  task('task-local', { project: 'Allotment' }),
]
/** Kept to a plugin's own view: in no general list, answered when asked by its id. */
const PLUGIN_TASK = task('task-plugin', { ...held, plugin_only: 'orchard' })
const CARDS: Record<string, { task_id: string; tasks: string[] }> = {
  'th-aaaaaa': { task_id: 'task-holder', tasks: ['task-listed'] },
  'th-bbbbbb': { task_id: 'task-stranger', tasks: [] },
  'th-cccccc': { task_id: 'task-local', tasks: [] },
  'th-dddddd': { task_id: 'task-stranger', tasks: ['task-plugin'] },
}

let base = ''
let server: http.Server
let asked: string[] = []
let seenHeaders: http.IncomingHttpHeaders[] = []
let oldServer = false
let busyOnce = new Set<string>()

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x')
    asked.push(`${req.method} ${url.pathname}${url.search}`)
    seenHeaders.push(req.headers)
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (url.pathname === '/api/tasks') {
      const ids = url.searchParams.get('ids')?.split(',')
      return send(200, { tasks: ids ? [...TASKS, PLUGIN_TASK].filter((t) => ids.includes(t.id)) : TASKS })
    }
    if (url.pathname === '/api/v1/projects') return send(200, { projects: [{ name: 'Garden', source: 'local' }, { name: 'Allotment', source: 'tracker' }], inbox: {} })
    const id = /^\/api\/v1\/threads\/([^/]+)\/holder$/.exec(url.pathname)?.[1]
    if (!id) return send(500, { error: { code: 'internal', message: `unexpected ${url.pathname}` } })
    if (busyOnce.delete(id)) return send(503, { error: { code: 'busy' } })
    const card = CARDS[id]
    if (!card) return send(404, { error: { code: 'no_thread' } })
    send(200, { thread_id: id, task_id: card.task_id, title: `${SECRET} card`, closed: false, ...(oldServer ? {} : { tasks: card.tasks }) })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => { asked = []; seenHeaders = []; oldServer = false; busyOnce = new Set() })

let n = 0
/** One line of the request log, as src/web/middleware/request-logger.ts writes it. */
function line(url: string, over: Record<string, unknown> = {}, status = 200): string {
  n++
  const time = new Date(Date.parse('2026-06-10T08:00:00.000Z') + n * 60_000).toISOString()
  return JSON.stringify({ time, level: 'info', subsystem: 'web', message: `GET ${url} \u2192 ${status} (12ms)`, reqId: `r${n}`, caller: 'cli', ...over })
}
const card = (th: string, sid: string, over: Record<string, unknown> = {}, node = 'task-holder') =>
  line(`/api/v1/tasks/${node}/threads/${th}`, { sid, op: 'thread_get', ...over })

function logDir(files: Record<string, string[]>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-read-replay-'))
  for (const [name, lines] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), lines.join('\n') + '\n')
  return dir
}

describe('the replay of card reads', () => {
  it('counts who would be refused, both ways of each switch, and prints ids only', async () => {
    n = 0
    busyOnce.add('th-aaaaaa')
    const dir = logDir({
      'open-walnut-2026-06-09.log': [
        // The user himself: the web, the phone. Not judged.
        line('/api/v1/tasks/task-holder/threads/th-aaaaaa', { caller: 'web' }),
        line('/api/v1/tasks/task-holder/threads?known=abc', { caller: 'iphone' }),
        // A bare local process: no session either, told apart from him.
        line('/api/v1/threads/th-aaaaaa/holder', { caller: 'unnamed' }),
        ...['sid-holder', 'sid-lead', 'sid-main', 'sid-listed', 'sid-ask'].map((s) => card('th-aaaaaa', s)),
      ],
      'open-walnut-2026-06-10.log': [
        card('th-aaaaaa', 'sid-stranger'),
        card('th-aaaaaa', 'sid-worker', { op: undefined }, 'task-lead'),
        // An outside program is no task, whatever task it says it works for.
        card('th-aaaaaa', 'external', { task: 'task-lead' }),
        // The log names its task when the caller's program did.
        card('th-aaaaaa', 'sid-archived', { task: 'task-stranger' }),
        // An ordinary card, one private by its project, one private by a task it lists.
        card('th-bbbbbb', 'sid-worker'),
        card('th-cccccc', 'sid-stranger'),
        card('th-dddddd', 'sid-worker'),
        // A trigger check: the server reads it as its trigger's task, which the log does not hold.
        card('th-aaaaaa', 'external', { caller: 'trigger-check' }),
        line('/api/v1/tasks/task-holder/threads?open=1', { sid: 'sid-stranger', op: 'thread_list' }),
        line('/api/v1/tasks/task-lead/threads', { sid: 'sid-stranger', op: 'thread_list' }),
        line('/api/v1/threads/th-aaaaaa/holder', { sid: 'sid-stranger' }),
        // Gone since, refused already, and requests that read no card.
        card('th-eeeeee', 'sid-stranger'),
        line('/api/v1/tasks/task-holder/threads/th-aaaaaa', { sid: 'sid-stranger' }, 404),
        line(`/api/v1/search?q=${SECRET}%zz`, { sid: 'sid-stranger', op: 'search' }),
        line('/api/v1/tasks/task-holder/%zz', { sid: 'sid-stranger' }),
        '{"time":"2026-06-10T09:00:00.000Z","message":"GET /api/v1/tasks/task-holder/threads/th-aaaaaa cut of',
      ],
      'open-walnut-notes.txt': [card('th-aaaaaa', 'sid-stranger')],
    })
    const r = await replay({ logs: dir, server: base })

    expect(r.files).toBe(2)
    expect(r.lines).toBe(24)
    expect(r.span).toEqual({ from: '2026-06-10T08:01:00.000Z', to: '2026-06-10T09:00:00.000Z' })
    expect(r.no_session).toEqual({ requests: 3, unnamed: 1 })
    expect(r.not_judged).toEqual({ card_gone: 1, lookup_failed: 0, check_task_unknown: 1 })
    expect(r.judged).toEqual({ requests: 15, private: 13 })
    expect(r.by_relation).toEqual({ holder: 1, main: 1, above: 1, listed: 1, ask: 1, below: 1, stranger: 6, no_task: 1 })
    // As written: the conversation reads, the worker does not. The worker is a stranger on th-dddddd.
    expect(r.refused.as_written).toEqual({ requests: 8, by_relation: { below: 1, stranger: 6, no_task: 1 }, by_why: { 'hold:private': 7, local_in_synced: 1 } })
    expect(r.refused.ask_other_way).toMatchObject({ requests: 9, by_relation: { ask: 1, below: 1, stranger: 6, no_task: 1 } })
    expect(r.refused.below_other_way).toMatchObject({ requests: 7, by_relation: { stranger: 6, no_task: 1 } })
    expect(r.refusals.map((x) => [x.op, x.read, x.sid, x.reader, x.relation, x.holder, x.card, x.why])).toEqual([
      ['thread_get', 'card', 'sid-stranger', 'task-stranger', 'stranger', 'task-holder', 'th-aaaaaa', 'hold:private'],
      ['-', 'card', 'sid-worker', 'task-worker', 'below', 'task-holder', 'th-aaaaaa', 'hold:private'],
      ['thread_get', 'card', 'external', '-', 'no_task', 'task-holder', 'th-aaaaaa', 'hold:private'],
      ['thread_get', 'card', 'sid-archived', 'task-stranger', 'stranger', 'task-holder', 'th-aaaaaa', 'hold:private'],
      ['thread_get', 'card', 'sid-stranger', 'task-stranger', 'stranger', 'task-local', 'th-cccccc', 'local_in_synced'],
      ['thread_get', 'card', 'sid-worker', 'task-worker', 'stranger', 'task-stranger', 'th-dddddd', 'hold:private'],
      ['thread_list', 'list', 'sid-stranger', 'task-stranger', 'stranger', 'task-holder', '-', 'hold:private'],
      ['-', 'holder', 'sid-stranger', 'task-stranger', 'stranger', 'task-holder', 'th-aaaaaa', 'hold:private'],
    ])

    for (const out of [asText(r), JSON.stringify(r)]) {
      expect(out).not.toContain(SECRET)
      expect(out).toContain('th-aaaaaa')
    }

    // Each id asked once (the busy one again), only by reads that settle and write nothing.
    expect(asked.filter((a) => a.includes('/threads/')).sort()).toEqual(
      ['th-aaaaaa', 'th-aaaaaa', 'th-bbbbbb', 'th-cccccc', 'th-dddddd', 'th-eeeeee'].map((id) => `GET /api/v1/threads/${id}/holder`))
    expect(asked.filter((a) => !a.includes('/threads/'))).toEqual(['GET /api/tasks?fields=list', 'GET /api/v1/projects', 'GET /api/tasks?fields=list&ids=task-plugin'])
    // It says what it is, names no session and proves no person.
    for (const h of seenHeaders) {
      expect(h['x-walnut-caller']).toBe('script:card-read-replay')
      for (const name of ['x-walnut-caller-sid', 'x-walnut-op-call', 'origin']) expect(h[name]).toBeUndefined()
    }
  })

  it('an older server, whose holder answer names no tasks, is said, never counted as none listed', async () => {
    oldServer = true
    const dir = logDir({ 'open-walnut-2026-06-10.log': [card('th-aaaaaa', 'sid-listed')] })
    await expect(replay({ logs: dir, server: base })).rejects.toThrow(/older/)
  })

  it('no card read by a session in the log: zeros, and no card is looked up', async () => {
    const dir = logDir({ 'open-walnut-2026-06-10.log': [line('/api/v1/tasks/task-holder/threads', { caller: 'web' })] })
    const r = await replay({ logs: dir, server: base })
    expect(r.judged).toEqual({ requests: 0, private: 0 })
    expect(r.refusals).toEqual([])
    expect(asked.some((a) => a.includes('/threads/'))).toBe(false)
  })

  it('the arguments, and their defaults', () => {
    expect(optionsOf([])).toEqual({ logs: path.join(os.homedir(), '.local/state/open-walnut/logs/server'), server: 'http://127.0.0.1:3456', json: false })
    expect(optionsOf(['--logs', '/tmp/x', '--server', 'http://127.0.0.1:9/', '--json'])).toEqual({ logs: '/tmp/x', server: 'http://127.0.0.1:9', json: true })
    expect(() => optionsOf(['--log', 'x'])).toThrow(/--log\b/)
  })
})
