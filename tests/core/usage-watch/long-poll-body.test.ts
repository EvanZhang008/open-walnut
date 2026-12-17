/**
 * A POST that asks the server to hold its answer in its body is a long poll (src/core/usage-watch/normalize.ts
 * isLongPoll), and a long poll's time is no latency (record.ts recordHttp, watches.ts judgeTarget).
 * 2026-12-17: the extension's POST /api/v1/browser/poll asks `waitMs: 25000` in its body; the URL said
 * nothing, so each poll was timed as a slow request and a Real Use watch failed on a p95 of 26 s.
 * Guards:
 *   - a body wait field (BODY_WAIT_KEYS) makes the request a long poll; none, 0 or false does not;
 *   - a long poll's request is a use with no time: it neither pushes nor pulls a route's p95;
 *   - every route's body read of a `wait…` field is a hold BODY_WAIT_KEYS names, or one NOT_A_HOLD
 *     names (a new one must be placed);
 *   - the extension's poll asks its wait in its body.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BODY_WAIT_KEYS, isLongPoll } from '../../../src/core/usage-watch/normalize.js'
import { setUsageWatchFile, closeUsageWatchStore } from '../../../src/core/usage-watch/store.js'
import { _resetUsageRecorderForTesting, flushUsage, recordHttp } from '../../../src/core/usage-watch/record.js'
import { judgeTarget } from '../../../src/core/usage-watch/watches.js'

const ROOT = path.resolve(__dirname, '../../..')
/** Body fields named wait… that never hold the answer: when to wake a parked task, what it waits on. */
const NOT_A_HOLD = new Set(['wait_until', 'waiting_on'])

describe('a POST that asks in its body to be held is a long poll', () => {
  it('a wait field with a time, a pattern or true; never none, 0 or false', () => {
    expect(isLongPoll('/api/v1/browser/poll', { browser: 'chrome', waitMs: 25_000 })).toBe(true)
    expect(isLongPoll('/api/v1/host-exec', { wait_ms: 5000 })).toBe(true)
    expect(isLongPoll('/api/v1/host-exec', { wait_for: 'ready' })).toBe(true)
    expect(isLongPoll('/api/v1/x', { long_poll: true })).toBe(true)
    expect(isLongPoll('/api/v1/browser/poll', { browser: 'chrome' })).toBe(false)
    expect(isLongPoll('/api/v1/browser/poll', { waitMs: 0 })).toBe(false)
    expect(isLongPoll('/api/v1/x', { long_poll: false })).toBe(false)
    expect(isLongPoll('/api/v1/x', undefined)).toBe(false)
    expect(isLongPoll('/api/v1/x', [{ waitMs: 1 }])).toBe(false)
  })
})

describe('a long poll is a use with no time', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-body-'))
    setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true)
  })
  afterEach(() => {
    closeUsageWatchStore()
    setUsageWatchFile(null)
    _resetUsageRecorderForTesting(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('neither pushes nor pulls the route\'s p95, and the verdict says its time was not judged', () => {
    const T0 = Date.parse('2026-12-17T04:00:00Z')
    const R = '/api/v1/browser/poll'
    // 30 polls held 25 s each (no command came), and 25 answered at once with a queued command: only these are timed.
    for (let i = 0; i < 30; i++) recordHttp({ method: 'POST', template: R, status: 200, ms: 25_000, waits: true, now: T0 + i })
    for (let i = 0; i < 25; i++) recordHttp({ method: 'POST', template: R, status: 200, ms: 40, waits: false, now: T0 + 100 + i })
    flushUsage(T0 + 60_000)
    const r = judgeTarget(`route:POST ${R}`, {}, T0 - 1, T0 + 3_600_000)
    expect(r.uses).toBe(55)
    expect(r.ok).toBe(true)
    // Timed on the 25 quick answers alone: neither 25 s (the waits) nor 0 (waits counted as no time).
    expect(r.p95Ms).toBeGreaterThan(0)
    expect(r.p95Ms).toBeLessThan(2000)
    expect(r.notes.join(' ')).toMatch(/30 of its requests waited on purpose/)
  })
})

describe('every route\'s body wait field is placed', () => {
  it('a hold BODY_WAIT_KEYS names, or one NOT_A_HOLD names', () => {
    const dir = path.join(ROOT, 'src/web/routes')
    const found = new Map<string, string>()
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      // `b.wait_ms`, `body.wait_ms`, `(req.body as {...})?.wait_ms`: a field of the request's body.
      for (const m of src.matchAll(/(?:\b(?:b|body)|\bbody\b[^)\n]*\))\??\.(wait[A-Za-z_]*)\b/g)) found.set(m[1]!, f)
    }
    expect(found.size).toBeGreaterThan(0)
    const unplaced = [...found].filter(([k]) => !(BODY_WAIT_KEYS as readonly string[]).includes(k) && !NOT_A_HOLD.has(k))
    expect(unplaced).toEqual([])
  })

  it('the extension\'s poll asks its wait in its body', () => {
    const a = fs.readFileSync(path.join(ROOT, 'packages/browser-extension/src/agent.ts'), 'utf8')
    const poll = a.slice(a.indexOf("'/browser/poll'"), a.indexOf("'/browser/poll'") + 600)
    expect(poll).toMatch(/\bwaitMs: \d/)
  })
})
