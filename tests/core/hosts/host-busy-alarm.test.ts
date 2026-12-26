/**
 * A host call refused busy (a full cap, nothing ran) is counted for the `host.busy` alarm, once per
 * call and per cap, in one place every host route's refusal passes; the alarm reads that counter,
 * never the request log.
 *
 * 2026-12-12: e0905e8649 logged a full cap once per caller, host and cap an hour, so log.spike read
 * OK while 1,301 calls were refused in a day (627 of them one task's short commands behind its own
 * four long test runs). The quieting was right for the log; the alarm had nothing else to read.
 *   - B1: a call is counted once, however often its gateway asks again under its id;
 *   - B2: a call with no id counts each refusal; another host or another cap is its own series;
 *   - B3: the web layer's refusal mark counts each busy answer, once per op or run id;
 *   - B4 (class guard): every busy a host call answers in src/core/hosts names its cap, the
 *     host's own busy included, and only the refusal mark counts the metric;
 *   - B5: the counter is collected for the health monitor and a built-in alarm reads it per host and cap;
 *   - B6 (class guard): a long run refused at its caller's own full places, all live, is that
 *     caller's pace (ownPace), counted apart (host.busy.paced); a wait, a short or quick one, a holder
 *     silent STUCK_QUIET_MS (maybe hung), and every other cap still count in the alarm.
 *     2026-12-15: the CI task's helpers started 40 to 120 minute runs behind its own four, 30 calls
 *     an hour, and host.busy{cap=task,host=clouddev} opened a fix task for the brake doing its work.
 * A plugin's file push (plugins/plugin-host-push.ts) is the plugin's own cap, not a host route: not counted.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { HOST_BUSY_METRIC, HOST_BUSY_PACED_METRIC, countBusyCall, resetBusyCountForTest } from '../../../src/core/hosts/busy-count.js'
import { resetMetrics, snapshot } from '../../../src/core/observability/metrics.js'
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { healthSeriesNamesOf } from '../../../src/core/health-monitor/collect.js'
import { parseSeriesKey } from '../../../src/core/health-monitor/evaluate.js'
import { markHostRefusalRepeat } from '../../../src/web/middleware/handled-failure.js'
import { resetFinalAnswersForTest } from '../../../src/core/hosts/repeat-answers.js'
import { STUCK_QUIET_MS, ownPace, type Cap } from '../../../src/core/hosts/host-exec-slots.js'

const ROOT = join(__dirname, '..', '..', '..')

const busyFor = (host: string, cap: string) => snapshot().series.find((s) => s.name === HOST_BUSY_METRIC && s.labels?.host === host && s.labels?.cap === cap)?.count ?? 0

afterEach(() => { resetBusyCountForTest(); resetMetrics(); resetFinalAnswersForTest() })

/** One busy answer of a host route through the web layer's refusal mark. */
function refuse(path: string, cap: string | undefined, headers: Record<string, string> = {}, body: unknown = { command: 'true' }, extra: Record<string, unknown> = {}): void {
  const res = new EventEmitter() as unknown as Response
  const sent: Record<string, string> = {}
  ;(res as unknown as Record<string, unknown>).setHeader = (n: string, v: string) => { sent[n.toLowerCase()] = v; return res }
  ;(res as unknown as Record<string, unknown>).getHeader = (n: string) => sent[n.toLowerCase()]
  const host = path.split('/')[4]
  const req = { method: 'POST', path, originalUrl: path, params: { host }, headers, body } as unknown as Request
  markHostRefusalRepeat(req, res, { status: 429, code: 'busy', data: { ...(cap ? { cap } : {}), ...extra } })
}

describe('host.busy: refused calls counted', () => {
  it('B1: a call is counted once, however often it is asked again, and again after the hour', () => {
    const t0 = Date.UTC(2026, 11, 12, 9, 0, 0)
    for (let i = 0; i < 9; i++) countBusyCall('clouddev', 'task', 'run\u0000hx-link-1', t0 + i * 7_000)
    expect(busyFor('clouddev', 'task')).toBe(1)
    countBusyCall('clouddev', 'task', 'run\u0000hx-link-2', t0)
    expect(busyFor('clouddev', 'task')).toBe(2)
    countBusyCall('clouddev', 'task', 'run\u0000hx-link-1', t0 + 61 * 60_000)
    expect(busyFor('clouddev', 'task')).toBe(3)
  })

  it('B2: a call with no id counts each refusal; another host or another cap is its own series', () => {
    countBusyCall('clouddev', 'host')
    countBusyCall('clouddev', 'host')
    countBusyCall('clouddev', 'task', 'run\u0000hx-1')
    countBusyCall('olddev', 'host', 'run\u0000hx-1')
    expect(busyFor('clouddev', 'host')).toBe(2)
    expect(busyFor('clouddev', 'task')).toBe(1)
    expect(busyFor('olddev', 'host')).toBe(1)
  })

  it('B3: the refusal mark counts each busy answer once per op or run id, under its host and cap', () => {
    for (let i = 0; i < 5; i++) refuse('/api/v1/hosts/clouddev/exec', 'host', { 'x-walnut-op-id': 'oc-a-0' })
    for (let i = 0; i < 5; i++) refuse('/api/v1/hosts/clouddev/exec', 'task', {}, { command: 'true', job_id: 'hx-link-9' })
    refuse('/api/v1/hosts/clouddev/exec', 'host-side', { 'x-walnut-op-id': 'oc-b-0' })
    refuse('/api/v1/hosts/olddev/mcp/call', undefined)
    expect(busyFor('clouddev', 'host')).toBe(1)
    expect(busyFor('clouddev', 'task')).toBe(1)
    expect(busyFor('clouddev', 'host-side')).toBe(1)
    expect(busyFor('olddev', 'unnamed')).toBe(1)
  })

  it('B7: a caller\'s reads of one job refused busy are one call, whatever op id each read came with; another job or caller is its own', () => {
    // 2026-12-19 04:30Z: one task's loop read one clouddev job 34 times in 7 s, each refused at the
    // job's 4 waits (host-side) and each counted, and host.busy{cap=host-side} rang for one wait.
    const read = (job: string, sid: string, opId: string) => {
      const res = new EventEmitter() as unknown as Response
      ;(res as unknown as Record<string, unknown>).setHeader = () => res
      ;(res as unknown as Record<string, unknown>).getHeader = () => undefined
      const path = `/api/v1/hosts/clouddev/exec/${job}`
      const req = { method: 'GET', path, originalUrl: path, params: { host: 'clouddev', jobId: job }, headers: { 'x-walnut-caller-sid': sid, 'x-walnut-op-id': opId } } as unknown as Request
      markHostRefusalRepeat(req, res, { status: 429, code: 'busy', data: { cap: 'host-side' } })
    }
    for (let i = 0; i < 34; i++) read('hx-f5cd56c7', 'sid-a', `oc-${i}-0`)
    expect(busyFor('clouddev', 'host-side')).toBe(1)
    read('hx-other', 'sid-a', 'oc-x-0')
    read('hx-f5cd56c7', 'sid-b', 'oc-y-0')
    expect(busyFor('clouddev', 'host-side')).toBe(3)
  })

  it('B8: a reader refused minute after minute is a cap that stays full: each minute counts again, so a starved reader still rings', () => {
    const t0 = Date.UTC(2026, 11, 19, 4, 0, 0)
    const id = 'read\u0000sid-a\u0000hx-1'
    for (let s = 0; s < 60 * 60; s += 5) countBusyCall('clouddev', 'host-side', id, t0 + s * 1_000)
    // An hour of it: 60 counts, past the alarm's 30 an hour.
    expect(busyFor('clouddev', 'host-side')).toBe(60)
  })

  it('B4: every busy a host call answers in src/core/hosts names its cap, and only the refusal mark counts it (the class)', () => {
    const dir = join(ROOT, 'src/core/hosts')
    let sites = 0
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = readFileSync(join(dir, f), 'utf8')
      // Walnut's own refusal: each `new HostExecError(..., 429, 'busy', { cap: ... })`, over several lines too.
      for (const m of text.matchAll(/new HostExecError\(/g)) {
        const call = text.slice(m.index!, m.index! + 1200)
        const end = call.indexOf(')\n')
        const seg = call.slice(0, end < 0 ? undefined : end + 1)
        if (!/,\s*429\s*,\s*'busy'/.test(seg)) continue
        sites++
        const busy = seg.match(/,\s*429\s*,\s*'busy'\s*(?:,\s*(\{[^}]*\}|\w+))?\s*\)/)
        expect(busy, `${f}: a busy refusal the guard cannot read: ${seg.slice(-120)}`).toBeTruthy()
        const data = busy![1] ?? ''
        // Its data inline (`{ cap: 'task', ... }`), or a variable built with its cap first.
        // `got.full` is the cap the line gave up on (place-line.ts), typed as one of the caller's cap names.
        if (data.startsWith('{')) expect(data, `${f}: a busy refusal names no cap`).toMatch(/\bcap:\s*('[a-z-]+'|got\.full\b)/)
        else expect(text, `${f}: a busy refusal names no cap (${data || 'no data'})`).toMatch(new RegExp(`const ${data || '\\$none'}: Record<string, unknown> = \\{ cap: `))
      }
      // The host's own busy, mapped to 429: named host-side where it is mapped.
      if (/busy:\s*429\b|code === 'busy' \? 429/.test(text)) expect(text, f).toMatch(/code === 'busy' \? \{ cap: 'host-side' \}/)
    }
    expect(sites).toBeGreaterThanOrEqual(7)
    // The one place it is counted.
    const callers: string[] = []
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /countBusyCall\(/.test(readFileSync(p, 'utf8'))) callers.push(p.slice(ROOT.length + 1))
      }
    }
    walk(join(ROOT, 'src'))
    expect(callers.sort()).toEqual(['src/core/hosts/busy-count.ts', 'src/web/middleware/handled-failure.ts'])
  })

  it('B5: the counter is collected and a built-in alarm reads it per host and cap', () => {
    expect(healthSeriesNamesOf(HOST_BUSY_METRIC)).toContain(HOST_BUSY_METRIC)
    const def = BUILTIN_ALARMS.find((d) => d.id === 'host.busy')
    expect(def).toBeTruthy()
    const key = parseSeriesKey(def!.metric)
    expect(key.name).toBe(HOST_BUSY_METRIC)
    expect(key.labels).toEqual({ cap: '*', host: '*' })
    expect(def!.kind).toBe('counter')
    expect(def!.action.then).toBe('fix-task')
  })

  it('B6: a long run at its caller\'s own full places or at its host\'s, all live, is the brake\'s pace and counts apart; a wait, a short or quick one, a silent holder or another cap counts (the class)', () => {
    // Every kind of run at every cap: only the caller's own cap, for a run that may never go beside it.
    const live = [{ quietMs: 60_000 }, {}]
    const caps: Cap[] = ['task', 'task-waits', 'host', 'host-waits']
    const said: string[] = []
    for (const cap of caps) for (const waitOnly of [false, true]) for (const short of [false, true]) for (const quick of [false, true]) {
      if (ownPace(cap, waitOnly, short, quick, live)) said.push([cap, ...(waitOnly ? ['wait'] : []), ...(short ? ['short'] : []), ...(quick ? ['quick'] : [])].join(' '))
    }
    expect(said.sort()).toEqual(['host', 'task'])
    // A holder silent for STUCK_QUIET_MS may be hung: the refusal counts in the alarm again.
    expect(ownPace('task', false, false, false, [...live, { quietMs: STUCK_QUIET_MS }])).toBe(false)
    expect(ownPace('task', false, false, false, [{ quietMs: STUCK_QUIET_MS - 1 }])).toBe(true)
    // The host's places: a long run behind live runs is the brake's pace; behind a silent one it counts.
    expect(ownPace('host', false, false, false, [...live, { quietMs: STUCK_QUIET_MS }])).toBe(false)
    for (let i = 0; i < 3; i++) refuse('/api/v1/hosts/clouddev/exec', 'host', {}, { command: 'bun run test', job_id: 'hx-long-h1', timeout_ms: 600_000 }, { ownPace: true })
    expect(busyFor('clouddev', 'host')).toBe(0)
    expect(snapshot().series.find((x) => x.name === HOST_BUSY_PACED_METRIC && x.labels?.host === 'clouddev' && x.labels?.cap === 'host')?.count).toBe(1)
    // The refusal mark counts what the refusal calls ownPace apart, once per call, and the same cap without it in the alarm.
    for (let i = 0; i < 3; i++) refuse('/api/v1/hosts/clouddev/exec', 'task', {}, { command: 'sleep 3600', job_id: 'hx-long-1', background: true, timeout_ms: 3_600_000 }, { ownPace: true })
    expect(busyFor('clouddev', 'task')).toBe(0)
    expect(snapshot().series.find((x) => x.name === HOST_BUSY_PACED_METRIC && x.labels?.host === 'clouddev' && x.labels?.cap === 'task')?.count).toBe(1)
    refuse('/api/v1/hosts/clouddev/exec', 'task', {}, { command: 'true', job_id: 'hx-short-1' })
    expect(busyFor('clouddev', 'task')).toBe(1)
    // The paced series is collected, and no built-in alarm reads it.
    expect(healthSeriesNamesOf(HOST_BUSY_PACED_METRIC)).toContain(HOST_BUSY_PACED_METRIC)
    expect(BUILTIN_ALARMS.filter((d) => parseSeriesKey(d.metric).name === HOST_BUSY_PACED_METRIC)).toEqual([])
    // Only host_exec's own refusal sets it, and only the refusal mark reads it: no other route's refusals leave the alarm.
    const users: string[] = []
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /\bownPace\s*(?:\(|:|===|!==)|\.ownPace\b/.test(readFileSync(p, 'utf8'))) users.push(p.slice(ROOT.length + 1))
      }
    }
    walk(join(ROOT, 'src'))
    expect(users.sort()).toEqual(['src/core/hosts/host-exec-slots.ts', 'src/core/hosts/host-exec.ts', 'src/web/middleware/handled-failure.ts'])
  })
})
