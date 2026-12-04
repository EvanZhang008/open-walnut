/**
 * One host outage is one warning per route in the browser log, not one per poll
 * (web/src/api/coming-back-repeats.ts). 2026-12-04: clouddev was unreachable for four minutes,
 * two open session panels polled `GET /api/usage/sessions/<id>?absent=null` every 15 s, and the
 * page forwarded a warn line a poll to the server log (the log-spike alarm rang).
 *
 * Walked for every coming-back code, so a code added to the list is quiet on repeat too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { COMING_BACK_CODES } from '../../web/src/api/coming-back-codes'
import { comingBackRoute, noteComingBack, noteRouteAnswered, resetComingBackRepeatsForTest } from '../../web/src/api/coming-back-repeats'

const A = '/api/usage/sessions/5f99d2dc-3ee3-41c9-902b-f8955adcb256'
const B = '/api/usage/sessions/fe01eb83-f12f-4c4b-ad64-e58a6150fe63'

let lines: { level: 'error' | 'warn' | 'info'; text: string }[]

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { requestAnimationFrame: vi.fn() }))
  lines = []
  for (const level of ['error', 'warn', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push({ level, text: String(args[0]) }) })
  }
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** A fresh client, with a fresh repeat memory of its own (the module graph is reset). */
async function client() {
  vi.resetModules()
  return import('../../web/src/api/client')
}

/** Answer every fetch with this status and body until changed. */
function answer(status: number, body: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })))
}

const levelsOf = (path: string) => lines.filter((l) => l.text.includes(path) && l.text.includes('→')).map((l) => l.level)

describe('a coming-back 503 polled through one outage', () => {
  it.each([...COMING_BACK_CODES])('%s: the first is a warning, its repeats info, and after the route answers a warning again', async (code) => {
    const { apiGet } = await client()
    answer(503, { error: 'The host is not connected right now. Try again in a moment.', code })
    for (let i = 0; i < 4; i++) await apiGet(A, { absent: 'null' }).catch(() => {})
    expect(levelsOf(A)).toEqual(['warn', 'info', 'info', 'info'])

    answer(200, null)
    await apiGet(A, { absent: 'null' })
    answer(503, { error: 'Reconnecting', code })
    await apiGet(A, { absent: 'null' }).catch(() => {})
    expect(levelsOf(A)).toEqual(['warn', 'info', 'info', 'info', 'warn'])
    expect(lines.some((l) => l.level === 'error')).toBe(false)
  })

  it('two sessions polling the same route are one outage', async () => {
    const { apiGet } = await client()
    answer(503, { error: 'Reconnecting', code: 'host_reconnecting' })
    await apiGet(A, { absent: 'null' }).catch(() => {})
    await apiGet(B, { absent: 'null' }).catch(() => {})
    expect([...levelsOf(A), ...levelsOf(B)]).toEqual(['warn', 'info'])
  })

  it('any other 503 stays an error every time', async () => {
    const { apiGet } = await client()
    answer(503, { error: 'the budget host runs an older daemon', code: 'budget_needs_upgrade' })
    for (let i = 0; i < 3; i++) await apiGet(A).catch(() => {})
    expect(levelsOf(A)).toEqual(['error', 'error', 'error'])
  })
})

describe('the repeat memory', () => {
  beforeEach(() => resetComingBackRepeatsForTest())

  it('folds ids and the query, so each session is the same route', () => {
    expect(comingBackRoute('get', `${A}?absent=null`)).toBe('GET /api/usage/sessions/:id')
    expect(comingBackRoute('GET', '/api/notes-v2/list')).toBe('GET /api/notes-v2/list')
    // The server's rule: a Walnut task id and a percent-encoded path are ids too.
    expect(comingBackRoute('GET', '/api/tasks/mxabcdef-abcd/history')).toBe('GET /api/tasks/:id/history')
    expect(comingBackRoute('GET', '/api/files/Projects%2Fplan.md')).toBe('GET /api/files/:id')
  })

  it('forgets after an hour, and per code', () => {
    const t = 1_000_000
    expect(noteComingBack('GET', A, 'host_reconnecting', t)).toBe(false)
    expect(noteComingBack('GET', B, 'host_reconnecting', t + 1000)).toBe(true)
    expect(noteComingBack('GET', A, 'needs_leader', t + 2000)).toBe(false)
    expect(noteComingBack('GET', A, 'host_reconnecting', t + 1000 + 60 * 60_000)).toBe(false)
    noteRouteAnswered('GET', B)
    expect(noteComingBack('GET', A, 'needs_leader', t + 3000)).toBe(false)
  })
})
