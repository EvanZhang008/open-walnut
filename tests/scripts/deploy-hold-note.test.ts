/**
 * A deploy whose build is ready but still waits before it stops production says what it waits on,
 * where its readers look (scripts/lib/deploy-queue.sh dq_hold_set / dq_hold_note).
 *
 * 2026-12-04: the Mac slept with its lid closed from 02:57Z to 05:09Z. The deploy of 8f2d04cecc had
 * built and waited for a full wake (wait_for_full_wake, as it must: a restart in a dark wake left
 * :3456 dark on 11-21), but only its own log said so. runner.log, the caller's lines and
 * `walnut-cloud live` said "deploying" or "not live yet" for two hours, and two agents read the
 * queue as stalled while the Mac answered them in its dark wakes.
 *
 * The class: every wait that runs after the build and before production stops. The guard below
 * finds each function dev-prod.sh calls between its plugin check and the drain, and fails when one
 * that sleeps does not write the hold (dq_hold_set) and take it off when it goes on (dq_hold_clear).
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const REPO = path.join(import.meta.dirname, '..', '..')
const LIB_PATH = path.join(REPO, 'scripts', 'lib', 'deploy-queue.sh')
const LIB = fs.readFileSync(LIB_PATH, 'utf-8')
const DEVPROD = fs.readFileSync(path.join(REPO, 'scripts', 'dev-prod.sh'), 'utf-8')
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-deploy-hold-'))
afterAll(() => { if (root.includes('walnut-deploy-hold-')) fs.rmSync(root, { recursive: true, force: true }) })

/** The body of a top-level bash function `name() { ... }` in `src`, or null. */
function body(src: string, name: string): string | null {
  const m = new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}$`, 'm').exec(src)
  return m ? m[1] : null
}

/** Every function of dev-prod.sh or the queue library that `segment` names, and those they name, transitively. */
function calledFunctions(segment: string): string[] {
  const defined = (n: string) => body(DEVPROD, n) ?? body(LIB, n)
  const seen = new Set<string>()
  const visit = (text: string) => {
    for (const m of text.matchAll(/\b([a-z_][a-z0-9_]*)\b/g)) {
      const n = m[1]
      if (seen.has(n)) continue
      const b = defined(n)
      if (b === null) continue
      seen.add(n)
      visit(b)
    }
  }
  visit(segment)
  return [...seen]
}

function run(cmd: string, env: Record<string, string> = {}): { status: number | null; out: string } {
  const r = spawnSync(BASH, ['-c', `set -euo pipefail\n. "${LIB_PATH}"\n${cmd}`], {
    encoding: 'utf-8', timeout: 20_000,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, ...env },
  })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

/** A wait: a sleep that is not a sub-second step of a bounded loop (a process's exit, a file's write). */
const WAITS = /\bsleep\s+(?!0?\.\d+\b)/
const sleeps = (name: string) => WAITS.test(body(DEVPROD, name) ?? body(LIB, name) ?? '')

describe('a wait between the build and the stop says what it waits on', () => {
  const start = DEVPROD.indexOf('plugin_check_cleanup\nfi')
  const end = DEVPROD.search(/^drain_active_turns$/m)
  // Its code, comments left out; and the part that runs at the top level (functions defined there left out).
  const code = DEVPROD.slice(start, end).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  const topLevel = code.replace(/^[a-z_][a-z0-9_]*\(\) \{\n[\s\S]*?^\}$/gm, '')

  it('finds the waits it guards (the gap, a move, a freeze, a busy Mac, the Mac asleep)', () => {
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const sleepers = calledFunctions(code).filter(sleeps)
    expect(sleepers.sort()).toEqual(['dq_hold_busy', 'dq_hold_freeze', 'dq_hold_gap', 'dq_hold_moves', 'wait_for_full_wake'])
  })

  it('no wait runs inline there, outside those functions', () => {
    expect(topLevel).not.toMatch(WAITS)
    expect(topLevel).not.toMatch(/\bread -t\b|^\s*until\b/m)
  })

  it('every one of them writes the hold before it sleeps and takes it off on each way out', () => {
    for (const name of calledFunctions(code).filter(sleeps)) {
      const b = body(DEVPROD, name) ?? body(LIB, name) ?? ''
      const set = b.indexOf('dq_hold_set ')
      expect(set, `${name} sleeps without dq_hold_set`).toBeGreaterThan(-1)
      expect(set, `${name} sleeps before dq_hold_set`).toBeLessThan(b.search(WAITS))
      const lines = b.slice(set).split('\n')
      lines.forEach((line, i) => {
        if (!/\b(return|exit)\b/.test(line)) return
        const near = `${lines[i - 1] ?? ''}\n${line}`
        expect(near, `${name}: a way out with no dq_hold_clear: ${line.trim()}`).toContain('dq_hold_clear')
      })
      // A loop that can end on its own (not `while :`) clears it after it too.
      if (!/while :;/.test(b)) {
        expect(b.lastIndexOf('dq_hold_clear'), `${name} ends its wait without dq_hold_clear`).toBeGreaterThan(b.lastIndexOf('done'))
      }
    }
  })
})

describe('the hold, as its readers see it', () => {
  it('names the wait and since when while the deploy that wrote it lives, and goes when it ends', () => {
    const q = fs.mkdtempSync(path.join(root, 'q-'))
    const env = { WALNUT_DEPLOY_QUEUE_DIR: q, DQ_HOLD_PROC: 'deploy-queue.sh' }
    const r = run('dq_hold_set "for the Mac to wake fully"; dq_hold_note; echo; dq_hold_clear; echo "[$(dq_hold_note)]"', env)
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/^waits for the Mac to wake fully \(since \d\d:\d\dZ\)\n\[\]\n$/)
    const log = fs.readFileSync(path.join(q, 'runner.log'), 'utf-8')
    expect(log).toMatch(/Z the deploy's build is ready; it waits for the Mac to wake fully\n.*Z the deploy goes on\n$/)
  })

  it('a hold left by a deploy that has ended says nothing, nor one whose pid another program reuses', () => {
    const q = fs.mkdtempSync(path.join(root, 'q-'))
    // A pid no process has (the deploy crashed before it cleared).
    fs.writeFileSync(path.join(q, 'holding'), `${Math.floor(Date.now() / 1000)} 999999 for the gap\n`)
    expect(run('echo "[$(dq_hold_note)]"', { WALNUT_DEPLOY_QUEUE_DIR: q }).out).toBe('[]\n')
    // A live pid that is not a deploy (after a power loss, a reused pid): this test's own process.
    fs.writeFileSync(path.join(q, 'holding'), `${Math.floor(Date.now() / 1000)} ${process.pid} for the gap\n`)
    expect(run('echo "[$(dq_hold_note)]"', { WALNUT_DEPLOY_QUEUE_DIR: q }).out).toBe('[]\n')
  })

  it('a deploy takes off only its own hold', () => {
    const q = fs.mkdtempSync(path.join(root, 'q-'))
    fs.writeFileSync(path.join(q, 'holding'), `${Math.floor(Date.now() / 1000)} ${process.pid} for the gap\n`)
    run('dq_hold_clear', { WALNUT_DEPLOY_QUEUE_DIR: q })
    expect(fs.existsSync(path.join(q, 'holding'))).toBe(true)
  })

  it('wait_for_full_wake writes the hold through a dark wake and takes it off once awake', () => {
    const q = fs.mkdtempSync(path.join(root, 'q-'))
    const d = fs.mkdtempSync(path.join(root, 'wake-'))
    fs.writeFileSync(path.join(d, 'states'), 'CPU Network\nCPU Network\nCPU Graphics Audio Network\n')
    const fn = (name: string) => `${name}() {\n${body(DEVPROD, name)}}`
    const r = run([
      `D='${d}'`, 'uname() { echo Darwin; }',
      // Each probe answers the next state and keeps what the hold said at that moment.
      'pmset() { local n s; n=$(cat "$D/polls" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$D/polls"; cat "$WALNUT_DEPLOY_QUEUE_DIR/holding" >> "$D/seen" 2>/dev/null || true; s=$(sed -n "${n}p" "$D/states"); [[ -n "$s" ]] || s=$(tail -n 1 "$D/states"); echo "Current System Capabilities are: $s"; }',
      'WALNUT_DEVPROD_WAKE_POLL_SECS=0',
      fn('full_wake'), fn('wait_for_full_wake'), 'wait_for_full_wake; echo "[$(dq_hold_note)]"',
    ].join('\n'), { WALNUT_DEPLOY_QUEUE_DIR: q, DQ_HOLD_PROC: 'deploy-queue.sh' })
    expect(r.status).toBe(0)
    expect(fs.readFileSync(path.join(d, 'seen'), 'utf-8')).toContain('for the Mac to wake fully: it is asleep')
    expect(r.out).toContain('awake: the deploy goes on')
    // Read after the wait: the hold is gone.
    expect(r.out).toMatch(/^\[\]$/m)
    expect(fs.existsSync(path.join(q, 'holding'))).toBe(false)
  })

  it('a caller waiting on the deploy reads it in its line and in its last word', () => {
    const req = body(LIB, 'dq_request') ?? ''
    expect(req).toMatch(/hold="\$\(dq_hold_note "\$q"\)"\n\s+\[\[ -z "\$hold" \]\] \|\| line="\$line Its build is ready and \$hold/)
    expect(req).toMatch(/Still waiting after [^\n]*\$\{hold:\+: the deploy \$hold\}/)
  })
})
