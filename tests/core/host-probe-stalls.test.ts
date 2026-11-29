/**
 * A per-session daemon probe that times out is its HOST's link stalling, so it is
 * logged once per host stall, not once per session (2026-11-29: one flapping link
 * to a dev host wrote 48 "per-session probe timed out" warnings in ten minutes and
 * raised the log-spike alarm).
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { log } from '../../src/logging/index.js'
import {
  EPISODE_QUIET_MS, isHostProbeStalled, noteProbeAnswered, noteProbeTimeout, resetHostProbeStalls,
} from '../../src/core/sessions/host-probe-stalls.js'
import { probeWithTimeout } from '../../src/core/session-health-monitor.js'

const MSG = 'health monitor: per-session probe timed out — assuming safe default'
const details = (sessionId: string) => ({ sessionId, probe: 'snapshot-pull-getState', timeoutMs: 5000, assumed: 'null' })

afterEach(() => {
  resetHostProbeStalls()
  delete process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS
  vi.restoreAllMocks()
})

describe('host probe stalls', () => {
  it('many sessions timing out on one host warn once; another host warns for itself', () => {
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    for (const sid of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) noteProbeTimeout('devbox', details(sid))
    noteProbeTimeout('other-box', details('h'))
    const lines = warn.mock.calls.filter(c => c[0] === MSG)
    expect(lines.map(c => (c[1] as Record<string, unknown>).host)).toEqual(['devbox', 'other-box'])
    expect(isHostProbeStalled('devbox')).toBe(true)
  })

  it('an answer closes the stall with one info line, and the next stall warns again', () => {
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    noteProbeTimeout('devbox', details('a'), 1_000)
    noteProbeTimeout('devbox', details('b'), 2_000)
    noteProbeAnswered('devbox', 9_000)
    expect(isHostProbeStalled('devbox', 9_000)).toBe(false)
    const recovered = info.mock.calls.filter(c => c[0] === 'health monitor: probes to a host answer again')
    expect(recovered).toHaveLength(1)
    expect(recovered[0][1]).toMatchObject({ host: 'devbox', stalledMs: 8_000, timeouts: 2, sessions: 2 })
    noteProbeAnswered('devbox', 9_500) // no stall open: says nothing
    expect(info.mock.calls.filter(c => c[0] === 'health monitor: probes to a host answer again')).toHaveLength(1)
    noteProbeTimeout('devbox', details('c'), 10_000)
    expect(warn.mock.calls.filter(c => c[0] === MSG)).toHaveLength(2)
  })

  it('a stall nobody probed for a long while is a new one: it warns again', () => {
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    noteProbeTimeout('devbox', details('a'), 0)
    expect(isHostProbeStalled('devbox', EPISODE_QUIET_MS + 1)).toBe(false)
    noteProbeTimeout('devbox', details('b'), EPISODE_QUIET_MS + 1)
    expect(warn.mock.calls.filter(c => c[0] === MSG)).toHaveLength(2)
  })

  it('this machine has one key whatever names it (null, undefined, __local__)', () => {
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    noteProbeTimeout(null, details('a'))
    noteProbeTimeout(undefined, details('b'))
    noteProbeTimeout('__local__', details('c'))
    expect(warn.mock.calls.filter(c => c[0] === MSG)).toHaveLength(1)
  })

  it('probeWithTimeout: stuck probes to one host warn once; a fast answer does not end the stall', async () => {
    process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS = '10'
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    vi.spyOn(log.session, 'debug').mockImplementation(() => {})
    await Promise.all(['a', 'b', 'c', 'd'].map(sid =>
      probeWithTimeout(new Promise<boolean>(() => {}), true, 'isBackgroundWorkActive', sid, 'devbox')))
    expect(warn.mock.calls.filter(c => c[0] === MSG)).toHaveLength(1)
    // isBackgroundWorkActive answers at once when its daemon read fails or finds
    // nothing: that is no round trip, so the host is still stalled.
    expect(await probeWithTimeout(Promise.resolve(false), true, 'isBackgroundWorkActive', 'e', 'devbox')).toBe(false)
    expect(isHostProbeStalled('devbox')).toBe(true)
  })
})

/**
 * The class guard: every per-session probe names the host it reaches, so its
 * timeout is counted against that host's stall. Enumerated from the source: a new
 * call that leaves the host out (or passes a bare null/undefined) fails here.
 */
describe('every probeWithTimeout call names its host', () => {
  const root = path.resolve(__dirname, '../../src')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name) && fs.readFileSync(p, 'utf8').includes('probeWithTimeout(')) files.push(p)
    }
  }
  walk(root)

  /** The argument list of each call, split at top-level commas. */
  const calls = files.flatMap((file) => {
    const src = fs.readFileSync(file, 'utf8')
    const out: { file: string; args: string[] }[] = []
    const re = /probeWithTimeout(?:<[^>(]*>)?\(/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src))) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index - 20), m.index))) continue // the definition
      let depth = 1, i = m.index + m[0].length, cur = ''
      const args: string[] = []
      for (; i < src.length && depth > 0; i++) {
        const ch = src[i]
        if ('([{'.includes(ch)) depth++
        if (')]}'.includes(ch)) depth--
        if (depth === 0) break
        if (ch === ',' && depth === 1) { args.push(cur.trim()); cur = '' } else cur += ch
      }
      if (cur.trim()) args.push(cur.trim())
      out.push({ file: path.relative(root, file), args })
    }
    return out
  })

  it('finds the monitor\'s probes (the scan works)', () => {
    expect(calls.length).toBeGreaterThanOrEqual(4)
  })

  it.each(calls.map((c, i) => [i, c] as const))('call %i passes a host', (_i, c) => {
    // (probe, fallback, 'label', sessionId, host): a fallback's type cast may hold a
    // comma, so count from the label, the call's last string literal.
    const label = c.args.map(a => /^'[^']*'$/.test(a)).lastIndexOf(true)
    const where = `${c.file}: probeWithTimeout(${c.args.join(', ')})`
    expect(label, where).toBeGreaterThanOrEqual(2)
    expect(c.args.length - label, where).toBe(3)
    expect(c.args[c.args.length - 1], where).not.toMatch(/^(undefined|null)$/)
  })
})
