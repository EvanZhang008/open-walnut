/**
 * Ratchet: a timeout on the way of a Walnut tool call counts awake time, never sleep.
 *
 * 2026-11-28, a Mac asleep on battery that dark-woke every 10 to 20 minutes: 15 of the 18 failed
 * Walnut tool calls of that night came within 30 s of a wake. Each was a timer armed before the sleep
 * that fired the moment the Mac woke (Bun's timers count sleep), although the other side slept too:
 * the session's socket wait (`no_daemon`, wn-cli.ts), the daemon's relay to its server and to the
 * companion (`hub_timeout`, daemon-standalone.ts), the server's command to a host daemon
 * (daemon-connection.ts), a host dial (`dial timeout`, host-exec.ts), the server's call to its own
 * API (`Walnut request timed out`, executor.ts), a host's file read (remote-read-bound.ts), and the
 * op id a write holds while its handler runs (op-id.ts: freed by a wall clock, a resend applied the
 * write twice).
 *
 * The class, found from the source (wallTimeouts): a `setTimeout` or `setInterval` whose callback
 * fails with a timeout, deadline or orphan release (inline; by name, read in that function's body;
 * or an arrow that only calls one function), or one assigned to a name that says so (`orphan =`,
 * `deadline =`), an `AbortSignal.timeout`, a `timers/promises` import. A timer whose callback asks
 * awakeLeftMs before it fails, and re-arms or moves its deadline on it, is awake. The awake helpers
 * (setAwakeTimeout, awakeTimeoutSignal, lib/awake-deadline.ts) are not in the class.
 *
 * On the call path every one is awake or listed in WALL_ON_CALL_PATH with why. Anywhere in src/ the
 * count per file only falls: it must equal awake-deadline-baseline.json, so a new one fails here and
 * one removed lowers the baseline in the same change.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = path.join(repoRoot, 'tests/lib/awake-deadline-baseline.json')
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, number>

/** The files a session's Walnut call goes through that arm timers of their own. */
const CALL_PATH = [
  'src/providers/wn-cli.ts',
  'src/providers/walnut-mcp-stdio.ts',
  'src/providers/lost-call-follow.ts',
  'src/providers/daemon-standalone.ts',
  'src/providers/daemon-connection.ts',
  'src/ops/executor.ts',
  'src/web/middleware/op-id.ts',
  'src/core/hosts/host-exec.ts',
  'src/core/hosts/remote-read-bound.ts',
]

/**
 * Files off the call path whose every timeout must be awake too: the session hook dispatcher cuts
 * each hook at its deadline, and every hook in flight when the lid closed "timed out" at the wake
 * (2026-12-12 01:41:59Z: 40 turn-complete-triage and a session-request-watch, armed 4 s before a
 * 331 s sleep; 2026-12-09 01:36:39Z, 7 more after a 78 s sleep).
 */
const AWAKE_ONLY = [
  'src/core/session-hooks/dispatcher.ts',
]

/** Wall clock timeouts on the call path that stay so: [file, a fragment of the timer, how many, why]. */
const WALL_ON_CALL_PATH: Array<[string, string, number, string]> = [
  ['src/providers/daemon-connection.ts', 'daemon command timeout: ${cmd} (${DaemonConnection.COMMAND_TIMEOUT_MS}ms)', 1, 'the handshake of a link being opened: a timeout redials it'],
  ['src/providers/daemon-connection.ts', 'WebSocket connection timeout', 1, 'the dial itself: the reconnect loop dials again'],
  ['src/providers/daemon-connection.ts', 'bulk hello timeout', 1, 'the bulk channel handshake: commands fall back to the main socket'],
  ['src/providers/daemon-connection.ts', 'status probe exceeded', 1, 'the argv probe of a live session: null on a timeout, the caller reads the record'],
  ['src/providers/daemon-standalone.ts', 'Service preparation timed out', 1, 'a daemon handover at an update: the update tries again'],
  ['src/providers/daemon-standalone.ts', 'AbortSignal.timeout(', 2, 'daemon boot reads (its boot id, the cron config), before any call is taken'],
]

/** Self re-arming waits that are no setTimeout: each asks awakeLeftMs before it gives up. */
const POLL_LOOPS: Array<{ file: string; from: string; fails: string }> = [
  { file: 'src/core/hosts/remote-read-bound.ts', from: 'export async function boundByProgress', fails: 'throw new Error(opts.message)' },
]

const WORD = /timed?\s?out|deadline|orphan|no reply|no answer|did not answer/i
const FAILS = /\breject\s*\(|\bresolve\s*\(|new Error\(|\brespond\(|\bfinish\(|\.abort\(/
const FAILS_AT = /\breject\s*\(|\brespond\(|throw new Error|\.finish\(null\)/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function closingParen(src: string, open: number): number {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return i
  }
  return src.length - 1
}

function braceSpan(src: string, from: number): string {
  const b = src.indexOf('{', from)
  if (b < 0) return ''
  let depth = 0
  for (let i = b; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(b, i + 1)
  }
  return src.slice(b)
}

/** The body of function `name` in `src`: the definition nearest before `at`, else the first. */
function bodyOf(src: string, name: string, at: number): string {
  const re = new RegExp(`(?:const|let)\\s+${name.replace(/\$/g, '\\$')}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[\\w$]+)\\s*(?::[^=]*)?=>|function\\s+${name.replace(/\$/g, '\\$')}\\s*\\(`, 'g')
  let best = -1
  for (const m of src.matchAll(re)) if (best < 0 || m.index! < at) best = m.index!
  return best < 0 ? '' : braceSpan(src, best)
}

function firstArg(args: string): string {
  let depth = 0
  for (let i = 0; i < args.length; i++) {
    const c = args[i]
    if (c === '(' || c === '{' || c === '[') depth++
    else if (c === ')' || c === '}' || c === ']') depth--
    else if (c === ',' && depth === 0) return args.slice(0, i)
  }
  return args
}

/** The timer API's own names say nothing: `clearTimeout` is no timeout. */
const plain = (t: string) => t.replace(/\b(?:clear|set|setAwake)Timeout\b|\bAbortSignal\.timeout\b/g, '')

/** Asks awakeLeftMs before it fails, and re-arms or moves its deadline on the answer. */
function asksAwake(text: string): boolean {
  const ask = text.search(/awakeLeftMs\(/)
  if (ask < 0 || FAILS_AT.test(text.slice(0, ask))) return false
  const rest = text.slice(ask)
  const fail = rest.search(FAILS_AT)
  const before = fail < 0 ? rest : rest.slice(0, fail)
  return /setTimeout\(|deadline\s*=/.test(before)
}

type Timer = { line: number; text: string; awake: boolean }

/** Every timer of the class in one file (the header). */
function timeoutTimers(src: string): Timer[] {
  const out: Timer[] = []
  const lineOf = (at: number) => src.slice(0, at).split('\n').length
  for (const m of src.matchAll(/(?<![\w.$])(setTimeout|setInterval)\(/g)) {
    const at = m.index!
    const open = at + m[1]!.length
    const close = closingParen(src, open)
    const first = firstArg(src.slice(open + 1, close)).trim()
    const callee = /^[A-Za-z_$][\w$]*$/.test(first) ? first : /^\(\)\s*=>\s*(?:void\s+)?([A-Za-z_$][\w$]*)\(/.exec(first)?.[1] ?? ''
    const raw = first + (callee ? bodyOf(src, callee, at) : '')
    const callback = plain(raw)
    const assigned = /([\w$]+)\s*=\s*$/.exec(src.slice(Math.max(0, src.lastIndexOf('\n', at)), at))?.[1] ?? ''
    if (!((FAILS.test(callback) && WORD.test(callback)) || WORD.test(assigned) || (!!callee && WORD.test(callee)))) continue
    out.push({ line: lineOf(at), text: src.slice(at, Math.min(close + 1, at + 200)), awake: asksAwake(raw) })
  }
  for (const m of src.matchAll(/AbortSignal\.timeout\(/g)) out.push({ line: lineOf(m.index!), text: 'AbortSignal.timeout(', awake: false })
  for (const m of src.matchAll(/from ['"](?:node:)?timers\/promises['"]/g)) out.push({ line: lineOf(m.index!), text: 'timers/promises', awake: false })
  return out.sort((a, b) => a.line - b.line)
}

const wallTimeouts = (src: string) => timeoutTimers(src).filter((t) => !t.awake)
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8')

describe('the scanner finds the forms of the class', () => {
  it('inline, by name, through a one-call arrow, by the name it is kept in, an AbortSignal, timers/promises', () => {
    const src = [
      "setTimeout(() => reject(new Error('timed out')), 5)",
      'const onTimeout = () => { respond(gatewayError(\'hub_timeout\', \'did not answer\')) }',
      'setTimeout(onTimeout, 5)',
      'function ended(id) { e.respond({ code: \'hub_timeout\', message: \'no answer in time\' }) }',
      'setTimeout(() => ended(id), 5)',
      'orphan = setTimeout(() => held.finish(null), 120_000)',
      "setTimeout(() => resolve('timeout'), 5)",
      'fetch(u, { signal: AbortSignal.timeout(5) })',
      "import { setTimeout as sleep } from 'node:timers/promises'",
      // Not the class: a pause, a clear, a notice.
      'await new Promise((r) => setTimeout(r, 5)); clearTimeout(t)',
      "setTimeout(() => log.info('still waiting'), 5)",
    ].join('\n')
    expect(wallTimeouts(src).map((t) => t.line)).toEqual([1, 3, 5, 6, 7, 8, 9])
  })

  it('a timer that asks awakeLeftMs and re-arms on it before it fails is awake; one that asks after it fails is not', () => {
    const good = 'const onTimeout = () => { const more = awakeLeftMs(m, ms); if (more > 0) { t = setTimeout(onTimeout, more); return } reject(new Error(\'timed out\')) }\nsetTimeout(onTimeout, 5)'
    const late = 'const onTimeout = () => { reject(new Error(\'timed out\')); awakeLeftMs(m, ms); setTimeout(onTimeout, 1) }\nsetTimeout(onTimeout, 5)'
    const noRearm = 'const onTimeout = () => { awakeLeftMs(m, ms); reject(new Error(\'timed out\')) }\nsetTimeout(onTimeout, 5)'
    expect(wallTimeouts(good)).toEqual([])
    // Both its arm and its re-arm: neither asks before it fails.
    expect(wallTimeouts(late)).toHaveLength(2)
    expect(wallTimeouts(noRearm)).toHaveLength(1)
  })
})

describe('timeouts count awake time, not sleep', () => {
  it('every call path file arms timers (the list has no stale entry)', () => {
    for (const rel of [...CALL_PATH, ...AWAKE_ONLY]) expect(read(rel), rel).toMatch(/\b(?:setTimeout|setInterval|setAwakeTimeout|awakeTimeoutSignal|awakeLeftMs)\(/)
  })

  it('on the call path every timeout is awake, or listed with why', () => {
    const unlisted: string[] = []
    for (const rel of [...CALL_PATH, ...AWAKE_ONLY]) {
      const wall = wallTimeouts(read(rel))
      const used = new Map<number, number>()
      for (const t of wall) {
        const at = WALL_ON_CALL_PATH.findIndex(([file, fragment]) => file === rel && t.text.includes(fragment))
        if (at < 0) { unlisted.push(`${rel}:${t.line}: ${t.text.replace(/\s+/g, ' ').slice(0, 120)}`); continue }
        used.set(at, (used.get(at) ?? 0) + 1)
      }
      WALL_ON_CALL_PATH.forEach(([file, fragment, count], at) => {
        if (file === rel) expect(used.get(at) ?? 0, `${rel}: ${fragment}`).toBe(count)
      })
    }
    expect(unlisted, 'use setAwakeTimeout / awakeTimeoutSignal / awakeLeftMs (src/lib/awake-deadline.ts)').toEqual([])
  })

  it('the waits this class was found in are awake ones', () => {
    const awake = (rel: string, fragment: string) => {
      const t = timeoutTimers(read(rel)).filter((x) => x.text.includes(fragment))
      expect(t.length, `${rel}: ${fragment}`).toBeGreaterThan(0)
      for (const x of t) expect(x.awake, `${rel}:${x.line}`).toBe(true)
    }
    awake('src/providers/daemon-connection.ts', 'setTimeout(onTimeout,')
    awake('src/providers/daemon-standalone.ts', 'relayAttemptEnded(relayId)')
    awake('src/providers/daemon-standalone.ts', 'setTimeout(onTimeout,')
    const cli = read('src/providers/wn-cli.ts')
    const socket = cli.slice(cli.indexOf('function requestOverSocketOnly('), cli.indexOf('/** What a call says once while it waits'))
    expect(socket).toMatch(/const timer = setAwakeTimeout\(/)
    expect(cli).toMatch(/createHostCallClient\(\{ http, env, setTimer: \(fn, ms\) => setAwakeTimeout\(fn, ms, /)
    const daemon = read('src/providers/daemon-standalone.ts')
    const follower = daemon.slice(daemon.indexOf('attemptMs: (deadline) => relayAttemptMs('), daemon.indexOf('stopping: () => daemonCommands.closed'))
    expect(follower).toMatch(/setTimer: \(fn, ms\) => setAwakeTimeout\(fn, ms, /)
    expect(read('src/web/middleware/op-id.ts')).toMatch(/orphan = setAwakeTimeout\(\(\) => held\.release\(\), ORPHAN_RELEASE_MS\)/)
    expect(read('src/core/session-hooks/dispatcher.ts')).toMatch(/timer = setAwakeTimeout\(\(\) => reject\(new Error\(`Hook "\$\{hook\.id\}" timed out/)
    expect(read('src/core/hosts/host-exec.ts')).toMatch(/timer = setAwakeTimeout\(\(\) => reject\(markLinkFailure\(new Error\('dial timeout'\), 'no-link'\)\)/)
    // The budget of a plugin bundle's warm-up and of one package in it: a package that slept through its
    // budget was remembered as past it for the life of the process (review of 2026-12-18).
    expect(read('src/core/plugins/plugin-bundle-warm.ts')).toMatch(/timer = setAwakeTimeout\(\(\) => resolve\(PAST_DEADLINE\), /)
    // The fetch's signal is that awake one (named, so a cut by the client's own limit is told apart).
    expect(read('src/ops/executor.ts')).toMatch(/const signal = awakeTimeoutSignal\(timeoutMs, \{ graceMs: AFTER_WAKE_SELF_CALL_GRACE_MS \}\)/)
    expect(read('src/ops/executor.ts')).toMatch(/\n\s+signal,\n\s+\}\)/)
    for (const loop of POLL_LOOPS) {
      const text = read(loop.file)
      const from = text.indexOf(loop.from)
      const to = text.indexOf(loop.fails, from)
      expect(from >= 0 && to > from, `${loop.file}: ${loop.from}`).toBe(true)
      const ask = text.slice(from, to).search(/awakeLeftMs\(/)
      expect(ask, `${loop.file}: asks awakeLeftMs before it fails`).toBeGreaterThanOrEqual(0)
    }
  })

  it('the count per file in src/ only falls: it equals the baseline (lower the baseline with the change that removes one)', () => {
    const now: Record<string, number> = {}
    for (const file of walk(path.join(repoRoot, 'src')).sort()) {
      const n = wallTimeouts(fs.readFileSync(file, 'utf8')).length
      if (n) now[path.relative(repoRoot, file).split(path.sep).join('/')] = n
    }
    const grew = Object.entries(now).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}: ${n} (was ${baseline[f] ?? 0})`)
    expect(grew, 'a new wall clock timeout: use src/lib/awake-deadline.ts').toEqual([])
    const fell = Object.entries(baseline).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}: ${now[f] ?? 0} (was ${n})`)
    expect(fell, `fewer than the baseline: lower ${path.relative(repoRoot, BASELINE)} to these`).toEqual([])
  })
})
