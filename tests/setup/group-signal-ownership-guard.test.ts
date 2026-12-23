/**
 * A test signals a process group only while that group is still its own.
 *
 * A group's id is its leader's pid, and a pid is given to another process once its group is empty.
 * 2026-12-18 (review): three test files sent SIGKILL at their end to the group of every pid they
 * had started, minutes after some of those ended, with only `pid > 1` in front: on a busy machine
 * with a small pid range that signal reaches another program's whole group (another test's
 * child, a session's shell).
 *
 * The rule: under tests/, a signal to a process group goes through
 * tests/helpers/own-process-group.ts, which sends it only to a group whose leader is this
 * process's own child not yet reaped, or a process whose command line names the test's own temp
 * folder. What counts as one, however it is spelt (`sends`):
 *   - process.kill or kill with a negated first argument, wherever the minus stands in it
 *     (`-pid`, `group ? -pid : pid`), or with 0 for it (the caller's own group);
 *   - killpg; a shell `kill -TERM -$pgid`, `kill -- -$pgid`, `kill 0`;
 *   - a group's id made for one elsewhere: a negated pid kept in a variable or returned
 *     (`const g = -pid`), or passed to a spawned kill (`spawn('kill', ['-9', '-' + pgid])`).
 * What a test only writes down or compares (`expect(calls).toEqual([[-pid, 'SIGKILL']])`) is none.
 * A signal 0 (it only asks whether the group has a member) is no such signal, call by call: a
 * probe on a line does not excuse a signal beside it.
 *
 * BEFORE lists the files that sent one with no such check, each with its number of lines: a
 * number here only falls. A new file, or one more line in a listed one, is red; a listed file
 * with fewer lines is red too, until its number is lowered. (2026-12-18: counted again when the
 * spellings in the list above past the first two were added, the lines they found included.)
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
// <shapes> (read as text by the script that counts BEFORE: keep this block free of imports)
const COMMENT = /^\s*(\/\/|\*|\/\*|#)/
/** A call of process.kill, or of a bare kill: not a method of anything else (a child's kill takes a signal alone). */
const KILL_CALL = /(?<![\w.$])(?:process\.)?kill\(/g
/** Each such call on a line: where it stands, its first argument (whom) and the rest (the signal). */
function killCalls(line: string): Array<{ from: number; to: number; whom: string; signal: string; ofProcess: boolean }> {
  const out: Array<{ from: number; to: number; whom: string; signal: string; ofProcess: boolean }> = []
  for (const m of line.matchAll(KILL_CALL)) {
    const start = m.index! + m[0].length
    let depth = 0
    let comma = -1
    let i = start
    for (; i < line.length; i++) {
      const c = line[i]!
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0 && comma < 0) comma = i
    }
    out.push({ from: m.index!, to: i, whom: line.slice(start, comma < 0 ? i : comma).trim(), signal: comma < 0 ? '' : line.slice(comma + 1, i).trim(), ofProcess: m[0].startsWith('process.') })
  }
  return out
}
/** A minus that negates (at the start, or after `?`, `:`, `(`, `&`, `|`): never one between two values. */
const NEGATES = /(?:^|[?:(&|])\s*-\s*[\w$(]/
/** What a shell is told: killpg; a negative pid after `--` or after a signal; 0, the caller's own group. */
const SHELL_SHAPES = [
  /\bkillpg\b/,
  /\bkill\s+(?:-s\s+\w+\s+|-[A-Za-z0-9]+\s+)?--\s+-/,
  /\bkill\s+(?:-s\s+\w+|-[A-Za-z0-9]+)\s+-(?=["'$({\d])/,
  /\bkill\s+(?:-s\s+\w+\s+|-[A-Za-z0-9]+\s+)?(?:--\s+)?0(?![\w.])/,
]
/** A shell's signal 0, with whom it asks of. */
const SHELL_ASKS = /\bkill\s+(?:-0|-s\s+0)(?![\w.])(?:\s+\S+)?/g
/** A value negated where one is kept or given back: assigned, an arrow's result, returned. Its name tells whether it is a pid. */
const NEGATED = /(?:(?<![=!<>])=(?!=)|=>|\breturn\b)\s*-\s*\(?\s*([\w$]+(?:[.!?]+[\w$]+)*)/g
const PID_NAME = /(?:pid|pgid|pgrp)$/i
/** kill started as a program with a group for its target: after `--`, or a minus put in front of a value. */
const SPAWNED_KILL = /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*(['"`])(?:[\w./]*\/)?kill\1\s*,.*(?:(['"`])--\2|(['"`])-\3\s*\+|`-\$\{|\(\s*-\s*[\w$])/

/** Whether a line of source sends a signal to a process group, or makes the id one is sent to. */
function sends(line: string): boolean {
  if (COMMENT.test(line)) return false
  const calls = killCalls(line)
  // Call by call: a signal 0 only asks; anything else to a negated pid, or to 0 (the caller's
  // own group; a bare `kill(0)` with no signal is prose), is sent.
  if (calls.some((c) => c.signal !== '0' && (NEGATES.test(c.whom) || (c.whom === '0' && (c.ofProcess || c.signal !== ''))))) return true
  // Outside those calls.
  let rest = line
  for (const c of [...calls].reverse()) rest = `${rest.slice(0, c.from)} ${rest.slice(c.to)}`
  rest = rest.replace(SHELL_ASKS, ' ')
  if (SHELL_SHAPES.some((s) => s.test(rest)) || SPAWNED_KILL.test(rest)) return true
  return [...rest.matchAll(NEGATED)].some((m) => PID_NAME.test(m[1]!))
}
// </shapes>
/** The helper that checks, and this file (its examples). */
const EXEMPT = new Set(['tests/helpers/own-process-group.ts', 'tests/setup/group-signal-ownership-guard.test.ts'])

/** The files that send a group signal with no ownership check, and how many lines each (counted by the shapes above; see the header). */
const BEFORE: Record<string, number> = {
  'tests/binary/service-entry.test.ts': 3,
  'tests/core/hosts/host-exec-keep-bash.test.ts': 1,
  'tests/core/hosts/host-script.test.ts': 1,
  'tests/core/self-update/startup-update-wait.test.ts': 1,
  'tests/core/signal-call-ratchet.test.ts': 2,
  'tests/e2e/browser/session-live-pills.spec.ts': 1,
  'tests/e2e/browser/session-servers.spec.ts': 3,
  'tests/e2e/cloud-follow-up-thread-e2e.test.ts': 1,
  'tests/e2e/cloud-host-hop-e2e.test.ts': 1,
  'tests/e2e/cloud-send-daemon-death-redelivery-e2e.test.ts': 1,
  'tests/e2e/helpers/snapshot-live-harness.ts': 1,
  'tests/e2e/host-exec-e2e.test.ts': 3,
  'tests/e2e/host-exec-read-restart-e2e.test.ts': 1,
  'tests/e2e/host-exec-trigger-caller-e2e.test.ts': 1,
  'tests/e2e/host-reach-e2e.test.ts': 1,
  'tests/e2e/leader-switch-no-link-e2e.test.ts': 1,
  'tests/e2e/restart-handover-launcher-e2e.test.ts': 2,
  'tests/e2e/session-at-boot-e2e.test.ts': 1,
  'tests/e2e/session-snapshot-live.test.ts': 1,
  'tests/e2e/team-reader.test.ts': 2,
  'tests/helpers/cloud-box-daemon-build.ts': 1,
  'tests/helpers/fake-update-runner.ts': 1,
  'tests/helpers/host-exec-keep-cases.ts': 1,
  'tests/helpers/mock-daemon.ts': 1,
  'tests/helpers/net-update-lab.ts': 1,
  'tests/helpers/trigger-daemon.ts': 2,
  'tests/helpers/witness-machines.ts': 1,
  'tests/integrations/git-sync-temp-leftovers.test.ts': 1,
  'tests/lib/spawn-off-thread.test.ts': 1,
  'tests/providers/acp-survive.test.ts': 1,
  'tests/providers/daemon-argv-files-twins-e2e.test.ts': 1,
  'tests/providers/daemon-boot-proof-twins-e2e.test.ts': 1,
  'tests/providers/daemon-cli-owner-twins-e2e.test.ts': 1,
  'tests/providers/daemon-file-fetch.test.ts': 1,
  'tests/providers/daemon-handback-detached-twins-e2e.test.ts': 2,
  'tests/providers/daemon-isolated-exit-reap-twins.test.ts': 1,
  'tests/providers/daemon-send-boot-wait-twins-e2e.test.ts': 1,
  'tests/providers/daemon-send-dedupe-twins-e2e.test.ts': 1,
  'tests/providers/daemon-service-handover-busy-twins-e2e.test.ts': 1,
  'tests/providers/daemon-session-shell-twins-e2e.test.ts': 1,
  'tests/providers/daemon-session-walnut-twins-e2e.test.ts': 1,
  'tests/providers/daemon-snapshot-wiring.test.ts': 2,
  'tests/providers/daemon-spawn-gate-e2e.test.ts': 1,
  'tests/providers/daemon-spawn-off-loop.test.ts': 2,
  'tests/providers/daemon-standalone-no-bash.test.ts': 1,
  'tests/providers/daemon-standin-wait-twins-e2e.test.ts': 3,
  'tests/providers/daemon-start-line-first-e2e.test.ts': 1,
  'tests/providers/daemon-streams-migration.test.ts': 2,
  'tests/providers/daemon-update-runner.test.ts': 1,
  'tests/providers/daemon-user-line-images-twins-e2e.test.ts': 1,
  'tests/providers/daemon-walnut-scope-hooks-twins-e2e.test.ts': 2,
  'tests/providers/fixtures/daemon-standby-watch-runtime.ts': 1,
  'tests/providers/host-exec-job-end.test.ts': 2,
  'tests/providers/host-exec-live-bytes.test.ts': 1,
  'tests/providers/host-exec-mac-guard.test.ts': 1,
  'tests/providers/host-exec-pending-end.test.ts': 2,
  'tests/providers/host-exec-recall.test.ts': 1,
  'tests/providers/host-exec-shell.test.ts': 2,
  'tests/providers/host-exec-start-order.test.ts': 2,
  'tests/providers/host-exec-wait-core.test.ts': 2,
  'tests/providers/host-reach-core.test.ts': 1,
  // Kill lines as text for the kill guard to judge: pids above 90,000,000, the shell's kill builtin off, and an
  // `echo SENT` where the signal would go. None of them can reach a process.
  'tests/providers/kill-guard-core.test.ts': 6,
  'tests/providers/local-daemon-service.test.ts': 3,
  'tests/providers/own-walnut-first.test.ts': 1,
  'tests/providers/pattern-kill-guard-hook.test.ts': 1,
  'tests/providers/pw-silence-twins-e2e.test.ts': 1,
  'tests/providers/secrets-twins-e2e.test.ts': 1,
  'tests/providers/service-launcher-handover.test.ts': 1,
  'tests/providers/service-launcher-run.test.ts': 1,
  'tests/providers/service-set-moved-session-twins-e2e.test.ts': 1,
  'tests/providers/session-launch-env-twins-e2e.test.ts': 1,
  'tests/providers/stop-recorded-server.test.ts': 1,
  'tests/providers/sync-fs-loop-free.test.ts': 1,
  'tests/providers/task-dir-reboot-twins-e2e.test.ts': 1,
  'tests/providers/trigger-restart-once.test.ts': 1,
  'tests/providers/turn-settings-twins-e2e.test.ts': 1,
  'tests/providers/vscode-server-core.test.ts': 2,
  'tests/providers/workspace-core-fixture.ts': 1,
  'tests/scripts/bridge-monitor/lifecycle.test.ts': 1,
  'tests/scripts/dev-prod-launcher.test.ts': 3,
  'tests/scripts/kill-scan.ts': 1,
  'tests/scripts/no-pattern-kill-ratchet.test.ts': 1,
  'tests/scripts/onboarding-test-ratchet.test.ts': 2,
  'tests/unit/peers/tool-call-force-color.test.ts': 2,
}

const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
  e.name === 'node_modules' ? [] : e.isDirectory() ? all(path.join(dir, e.name)) : /\.(ts|tsx|mts|mjs|js|cjs|sh)$/.test(e.name) ? [path.join(dir, e.name)] : []
))

describe('a test signals a process group only through the ownership check', () => {
  it('the shapes: a negative pid is seen however it is spelt, and a signal 0 or a positive pid is not', () => {
    for (const line of [
      "process.kill(-pid, 'SIGKILL')",
      "try { process.kill(-child.pid!, 'SIGTERM') } catch { /* gone */ }",
      'process.kill(- pgid, sig)',
      'for (const g of groups) { if (g > 1) { try { process.kill(-g, \'SIGKILL\') } catch {} } }',
      "kill(-pid, 'SIGTERM')",
      'process.kill(-(await pidOf(x)), "SIGKILL")',
      'killpg(pgid, 9)',
      'kill -TERM -$pgid',
      'kill -9 -"$PGID"',
      'kill -s KILL -$pgid',
      'kill -- -$pgid',
      "run('kill -- -' + pgid)",
      'kill -KILL -- -${pgid}',
    ]) expect(sends(line), line).toBe(true)
    // Each of these once passed this guard (2026-12-18 review): the minus elsewhere in the
    // argument, the group's id made on another statement or as text, the caller's own group, and
    // a probe on the same line.
    for (const line of [
      "try { process.kill(o.group ? -pid : pid, 'SIGKILL') } catch { /* gone */ }",
      "process.kill(leader && -leader.pid!, 'SIGTERM')",
      "const g = -pid; process.kill(g, 'SIGKILL')",
      'const target = -child.pid!',
      'const groupOf = (w: { pid: number }) => -w.pid',
      'return -wrapperPid',
      "process.kill(0, 'SIGTERM')",
      "kill(0, 'SIGKILL')",
      "spawn('kill', ['-9', '-' + pgid])",
      "spawnSync('/bin/kill', ['-KILL', `-${pgid}`])",
      "execFileSync('kill', ['-9', '--', String(-pid)])",
      'kill -TERM 0',
      "sh('kill 0')",
      "process.kill(-pid, 0); process.kill(-pid, 'SIGKILL')",
      "if (groupAlive(pid)) { try { process.kill(-pid, 0); process.kill(-pid, 'SIGTERM') } catch {} }",
      'kill -0 -$pgid 2>/dev/null && kill -KILL -$pgid',
    ]) expect(sends(line), line).toBe(true)
    for (const line of [
      'process.kill(-pid, 0)',
      'const groupAlive = (pid: number) => { try { process.kill(-pid, 0); return true } catch { return false } }',
      "process.kill(pid, 'SIGKILL')",
      "child.kill('SIGKILL')",
      'own.signal(pid, \'SIGKILL\')',
      'groups.killGroup(pid, signal)',
      'kill -9 $pid',
      'kill -0 -$pgid 2>/dev/null',
      'kill -TERM "$pid"',
      "// process.kill(-pid, 'SIGKILL')",
      " * process.kill(-pid, 'SIGKILL') was the old cleanup",
      "it('kill -9 of the process manager', () => {})",
      // A probe however its pid is spelt, a positive pid however the call is built, and a minus between two values.
      'process.kill(o.group ? -pid : pid, 0)',
      'process.kill(0, 0)',
      "spawn('kill', ['-9', String(pid)])",
      "spawnSync('kill', ['-TERM', `${pid}`])",
      'const left = lastPid - firstPid',
      'const offset = -step',
      "const flag = '--pid'",
      'kill -0 "$pid" && kill -TERM "$pid"',
      'for p in $(pgrep -f vite); do kill -s 0 "$p" && echo alive; done',
      "['a pgrep list probed with kill -s 0', 'x']",
      // What the code under test asked for, written down or compared: nothing is sent here.
      "expect(kills).toEqual([[-child.pid!, 'SIGKILL']])",
      "expect(kill).toHaveBeenCalledWith(-HUNG_PID, 'SIGKILL')",
      'if (target === -pid && !gone) return true',
      "it('signalled while it waits its turn never runs; kill(0) only asks', async () => {})",
      'const name = `b-${Date.now()}-${process.pid}`',
      "function kill(pm: Pm): void { pm.dead = true }",
    ]) expect(sends(line), line).toBe(false)
  })

  it('no file under tests/ sends one but the listed ones, and none of those sends more than it did', () => {
    const now: Record<string, number> = {}
    for (const file of all(path.join(ROOT, 'tests'))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      if (EXEMPT.has(rel)) continue
      const text = fs.readFileSync(file, 'utf8')
      if (!text.includes('kill')) continue
      const n = text.split('\n').filter(sends).length
      if (n) now[rel] = n
    }
    const added = Object.entries(now).filter(([f, n]) => n > (BEFORE[f] ?? 0)).map(([f, n]) => `${f}: ${n} lines signal a process group with no ownership check (${BEFORE[f] ?? 0} before). Send it through tests/helpers/own-process-group.ts (ownGroups(<the test's temp folder>): spawn, leader, signal, killGroup, killAll).`)
    expect(added).toEqual([])
    // The list only falls: a file that sends fewer has its number lowered (0: its line removed).
    const stale = Object.entries(BEFORE).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}: ${now[f] ?? 0} now, ${n} listed. Lower its number in BEFORE.`)
    expect(stale).toEqual([])
  })

  it('the helper sends a group signal in two places, each behind its check', () => {
    const helper = fs.readFileSync(path.join(ROOT, 'tests/helpers/own-process-group.ts'), 'utf8')
    const sent = helper.split('\n').filter(sends).map((l) => l.trim())
    expect(sent).toEqual([
      'try { process.kill(-pid, sig); return true } catch { return false }',
      'process.kill(-pid, sig)',
    ])
    expect(helper).toContain('if (!owns(pid)) return false\n    try { process.kill(-pid, sig); return true } catch { return false }')
    expect(helper).toContain('if (!owns(pid) && !leftByOwn(pid)) throw noSuchGroup(pid)\n      process.kill(-pid, sig)')
  })
})
