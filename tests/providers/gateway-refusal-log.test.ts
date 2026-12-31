/**
 * The relay's refusal log writes one line per caller and reason every few minutes, and an op's
 * own HTTP answer (a 404) is not a refusal (2026-11-15: one script's 2,947 throttled calls and
 * 826 404s tipped the log-spike alarm on "gateway relay refused").
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createRefusalLog, isOpAnswer, isOpAnswerStatus, REFUSAL_LOG_WINDOW_MS } from '../../src/providers/gateway-refusal-log.js'

describe('gateway refusal log', () => {
  it('writes the first refusal of a caller for a reason, counts the rest, and names the count on the next line', () => {
    const log = createRefusalLog(1_000)
    expect(log.admit('clouddev', 'sid-a', 'throttled', 0)).toEqual({ write: true, suppressed: 0 })
    for (let i = 1; i <= 5; i++) expect(log.admit('clouddev', 'sid-a', 'throttled', i * 10)).toEqual({ write: false, suppressed: i })
    expect(log.admit('clouddev', 'sid-a', 'throttled', 1_000)).toEqual({ write: true, suppressed: 5 })
    expect(log.admit('clouddev', 'sid-a', 'throttled', 1_500)).toEqual({ write: false, suppressed: 1 })
  })

  it('a caller that stops still has its count written once its window ends', () => {
    const log = createRefusalLog(1_000)
    log.admit('clouddev', 'sid-a', 'throttled', 0)
    for (let i = 1; i <= 4; i++) log.admit('clouddev', 'sid-a', 'throttled', i)
    log.admit('clouddev', 'sid-b', 'throttled', 0)
    expect(log.sweep(999)).toEqual([])
    // sid-b left nothing out: no line for it.
    expect(log.sweep(1_000)).toEqual([{ host: 'clouddev', callerSid: 'sid-a', code: 'throttled', suppressed: 4 }])
    expect(log.sweep(5_000)).toEqual([])
    expect(log.size()).toBe(0)
    // A window the next line already named is not summarised twice.
    log.admit('h', 'sid-c', 'throttled', 10_000)
    log.admit('h', 'sid-c', 'throttled', 10_001)
    expect(log.admit('h', 'sid-c', 'throttled', 11_000)).toEqual({ write: true, suppressed: 1 })
    expect(log.sweep(20_000)).toEqual([])
  })

  it('keeps callers, hosts and reasons apart', () => {
    const log = createRefusalLog(1_000)
    expect(log.admit('clouddev', 'sid-a', 'throttled', 0).write).toBe(true)
    expect(log.admit('clouddev', 'sid-b', 'throttled', 0).write).toBe(true)
    expect(log.admit('olddev', 'sid-a', 'throttled', 0).write).toBe(true)
    expect(log.admit('clouddev', 'sid-a', 'bad_request', 0).write).toBe(true)
    expect(log.admit('clouddev', 'sid-a', 'throttled', 1).write).toBe(false)
  })

  it('stays bounded with many callers', () => {
    const log = createRefusalLog(60_000, 50)
    for (let i = 0; i < 500; i++) log.admit('h', `sid-${i}`, 'throttled', i)
    expect(log.size()).toBeLessThanOrEqual(50)
  })

  it('one looping caller writes at most a few lines an hour, under the spike alarm', () => {
    const log = createRefusalLog()
    let lines = 0
    for (let t = 0; t < 3_600_000; t += 100) if (log.admit('clouddev', 'sid-loop', 'throttled', t).write) lines++
    expect(lines).toBe(3_600_000 / REFUSAL_LOG_WINDOW_MS)
    expect(lines).toBeLessThan(30)
  })

  it('an op answer is the API saying no about the call, never a policy refusing the caller', () => {
    for (const s of [400, 404, 409, 410, 422]) expect(isOpAnswerStatus(s), String(s)).toBe(true)
    // 401/403 (session_only, 2026-11-14) stay refusals, as do timeouts, too-many and server faults.
    for (const s of [undefined, 200, 401, 403, 408, 429, 500, 503, 507]) expect(isOpAnswerStatus(s), String(s)).toBe(false)
  })

  it('an op that says the host it acts on is down answered; a 503 of its own does not (2026-11-22)', () => {
    expect(isOpAnswer(503, 'host_offline')).toBe(true)
    expect(isOpAnswer(503, 'bridge_offline')).toBe(true)
    expect(isOpAnswer(404, undefined)).toBe(true)
    // A busy or restarting server, a policy refusal, or a code with no status the API gave stay refusals.
    for (const [s, c] of [[503, 'server_restarting'], [503, undefined], [403, 'session_only'], [undefined, 'host_offline'], [429, undefined]] as const) {
      expect(isOpAnswer(s, c), `${s} ${c}`).toBe(false)
    }
  })
})

describe('a full cap of the host calls (2026-12-31)', () => {
  it('a 429 busy is the op answering, a caller over its rate is still refused', () => {
    expect(isOpAnswer(429, 'busy')).toBe(true)
    for (const [s, c] of [[429, undefined], [429, 'throttled'], [503, 'busy'], [undefined, 'busy']] as const) {
      expect(isOpAnswer(s, c), `${s} ${c}`).toBe(false)
    }
  })

  // A red test here: answer the code `busy`, the only one busy-count.ts counts, not a new one.
  it('ratchet: every 429 a host call answers is one busy-count.ts counts, so the relay log does not warn of it', () => {
    const dir = join(__dirname, '../../src/core/hosts')
    // The three ways a host call names it: thrown (429, 'x'), a status map (x: 429), a choice (code === 'x' ? 429).
    const forms = { thrown: /\b429,\s*'(\w+)'/g, map: /\b(\w+): 429\b/g, choice: /=== '(\w+)' \? 429\b/g }
    const found = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) => {
      const src = readFileSync(join(dir, f), 'utf8')
      return Object.entries(forms).flatMap(([form, re]) => [...src.matchAll(re)].map((m) => ({ f, form, code: m[1] })))
    })
    // host_exec, host_copy, host_http and host_mcp_call each have at least one, and every form is in use.
    expect(new Set(found.map((x) => x.f)).size).toBeGreaterThanOrEqual(4)
    expect([...new Set(found.map((x) => x.form))].sort()).toEqual(['choice', 'map', 'thrown'])
    for (const { f, code } of found) expect(isOpAnswer(429, code), `${f}: ${code}`).toBe(true)
  })
})

describe('ratchet: every gateway refusal line of the relay goes through the refusal log', () => {
  // The leader's link (daemon-connection.ts) and a host replica (replica/local-calls.ts) answer
  // relays through one path (core/peers/gateway-answer.ts), which writes the refusal lines.
  const read = (rel: string) => readFileSync(join(__dirname, '../../', rel), 'utf8')
  const REFUSED = /log\.session\.(warn|error|info)\([`'"][^`'"]*gateway relay refused/

  it('gateway-answer.ts writes "gateway relay refused" only behind refusalLog.admit, before the call runs and after', () => {
    const src = read('src/core/peers/gateway-answer.ts')
    const lines = src.split('\n')
    const sites = lines.map((line, i) => ({ line, i })).filter(({ line }) => REFUSED.test(line))
    // A refusal before anything runs (the `refuse` hook: a read-only test server, a replica that
    // cannot answer) and one the router gave.
    expect(sites.length).toBeGreaterThanOrEqual(2)
    // Every such line sits right under the limiter's yes.
    for (const { i } of sites) expect(lines[i - 1], `line ${i + 1}`).toMatch(/if \(seen\.write\b/)
    // And the op-answer line too, and both decisions come from one admit of this outcome.
    const answered = lines.findIndex((l) => l.includes('gateway relay handled, the op answered an error'))
    expect(answered).toBeGreaterThan(0)
    expect(lines[answered - 1]).toMatch(/if \(seen\.write\b/)
    expect(src).toMatch(/const seen = refusalLog\.admit\(deps\.hostKey, callerSid, answered \?/)
    expect(src).toMatch(/const seen = refusalLog\.admit\(deps\.hostKey, callerSid, `before:/)
    expect(src).toMatch(/isOpAnswer\(outcome\.opStatus, apiCode\)/)
    expect(src).toMatch(/refusalLog\.sweep\(\)/)
    // A refusal with no API answer behind it (the op threw) keeps its own words: else nothing says what failed.
    expect(src).toMatch(/!outcome\.error\.api && outcome\.error\.message \? \{ reason: outcome\.error\.message\.slice\(0, 200\) \}/)
  })

  it('the links answering relays write no refusal line of their own, and answer through the shared path', () => {
    for (const rel of ['src/providers/daemon-connection.ts', 'src/replica/local-calls.ts']) {
      const src = read(rel)
      expect(src.split('\n').filter((l) => REFUSED.test(l)), rel).toEqual([])
      expect(src, rel).toContain('serveRelayedCall(')
    }
  })
})
