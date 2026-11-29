/**
 * Ratchet: a timeout on the way of a Walnut tool call counts awake time, never sleep.
 *
 * 2026-11-28, a Mac asleep on battery that dark-woke every 10 to 20 minutes: 15 of the 18 failed
 * Walnut tool calls of that night came within 30 s of a wake. Each was a timer armed before the sleep
 * that fired the moment the Mac woke (Bun's timers count sleep), although the other side slept too:
 * the session's socket wait (`no_daemon`, wn-cli.ts), the daemon's relay to its server and to the
 * companion (`hub_timeout`, daemon-standalone.ts), the server's command to a host daemon
 * (daemon-connection.ts), a host dial (`dial timeout`, host-exec.ts), the server's call to its own
 * API (`Walnut request timed out`, executor.ts), a host's file read (remote-read-bound.ts).
 *
 * The class, found from the source: a `setTimeout` whose callback fails with a timeout ("timed out",
 * "timeout", "no reply", "no answer"), or an `AbortSignal.timeout`. On the call path below there is
 * none: those waits use lib/awake-deadline.ts (setAwakeTimeout, awakeTimeoutSignal, or awakeLeftMs
 * where a timer re-arms itself). Anywhere else in src/ the count per file only falls: a new one fails
 * here (use the awake helpers), and one removed lowers awake-deadline-baseline.json.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const baseline = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tests/lib/awake-deadline-baseline.json'), 'utf8')) as Record<string, number>

/** The files a session's Walnut call goes through: no wall-clock timeout in them at all. */
const CALL_PATH = [
  'src/providers/wn-cli.ts',
  'src/providers/walnut-mcp-stdio.ts',
  'src/providers/lost-call-follow.ts',
  'src/providers/host-call-client-core.ts',
  'src/providers/gateway-core.ts',
  'src/providers/follower-gateway-core.ts',
  'src/core/peers/capability-router.ts',
  'src/core/leader/backup-gateway.ts',
  'src/ops/executor.ts',
  'src/core/hosts/host-exec.ts',
]

/** Waits that re-arm their own timer: each must ask awakeLeftMs before it gives up. */
const RE_ARMED: Array<{ file: string; from: string; to: string }> = [
  { file: 'src/providers/daemon-connection.ts', from: 'let windowAt = armAwake()', to: 'daemon command timeout: ${cmd} (${timeoutMs}ms) [traceId=' },
  { file: 'src/providers/daemon-standalone.ts', from: 'function relayAttemptEnded(', to: "entry.respond(gatewayError('hub_timeout', 'primary server timed out'))" },
  { file: 'src/providers/daemon-standalone.ts', from: 'const relayId = ++gatewayRelayCounter\n  // Counted awake', to: 'the cloud companion, which leads while the Walnut server is away, did not answer in time' },
  { file: 'src/core/hosts/remote-read-bound.ts', from: 'export async function boundByProgress', to: 'throw new Error(opts.message)' },
]

const FAILS = /\breject\s*\(|new Error\(|Error\(/
const TIMEOUT_WORD = /timed?\s?out|no reply|no answer|did not answer/i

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

/** The wall-clock timeouts of one file, by line: what the class above names. */
function wallTimeouts(text: string): number[] {
  const lines: number[] = []
  const lineOf = (at: number) => text.slice(0, at).split('\n').length
  let at = 0
  while ((at = text.indexOf('setTimeout(', at)) >= 0) {
    const open = at + 'setTimeout'.length
    const close = closingParen(text, open)
    const callback = text.slice(open + 1, close)
    if (FAILS.test(callback) && TIMEOUT_WORD.test(callback)) lines.push(lineOf(at))
    at = close
  }
  for (const m of text.matchAll(/AbortSignal\.timeout\(/g)) lines.push(lineOf(m.index ?? 0))
  return lines.sort((a, b) => a - b)
}

const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8')

describe('timeouts count awake time, not sleep', () => {
  it('the call path has no wall-clock timeout', () => {
    const found = CALL_PATH.flatMap((rel) => wallTimeouts(read(rel)).map((line) => `${rel}:${line}`))
    expect(found, 'use setAwakeTimeout / awakeTimeoutSignal (src/lib/awake-deadline.ts)').toEqual([])
  })

  it('each wait that re-arms its own timer asks awakeLeftMs before it gives up', () => {
    for (const site of RE_ARMED) {
      const text = read(site.file)
      const from = text.indexOf(site.from)
      expect(from, `${site.file}: ${site.from}`).toBeGreaterThanOrEqual(0)
      const to = text.indexOf(site.to, from)
      expect(to, `${site.file}: ${site.to}`).toBeGreaterThan(from)
      expect(text.slice(from, to), `${site.file}: ${site.from}`).toMatch(/awakeLeftMs\(/)
    }
  })

  it('the session socket wait, its call entry and the follower gateway use the awake timer', () => {
    const cli = read('src/providers/wn-cli.ts')
    const socket = cli.slice(cli.indexOf('function requestOverSocketOnly('), cli.indexOf('/** What a call says once while it waits'))
    expect(socket).toMatch(/setAwakeTimeout\(/)
    expect(cli).toMatch(/createHostCallClient\(\{ http, env, setTimer: \(fn, ms\) => setAwakeTimeout\(fn, ms, /)
    const daemon = read('src/providers/daemon-standalone.ts')
    const follower = daemon.slice(daemon.indexOf('attemptMs: (deadline) => relayAttemptMs('), daemon.indexOf('stopping: () => daemonCommands.closed'))
    expect(follower).toMatch(/setTimer: \(fn, ms\) => setAwakeTimeout\(fn, ms, /)
  })

  it('no file in src/ gains a wall-clock timeout (the count per file only falls)', () => {
    const grew: string[] = []
    for (const file of walk(path.join(repoRoot, 'src'))) {
      const rel = path.relative(repoRoot, file).split(path.sep).join('/')
      const n = wallTimeouts(fs.readFileSync(file, 'utf8')).length
      if (n > (baseline[rel] ?? 0)) grew.push(`${rel}: ${n} (was ${baseline[rel] ?? 0})`)
    }
    expect(grew, 'a new timeout: use src/lib/awake-deadline.ts').toEqual([])
  })
})
