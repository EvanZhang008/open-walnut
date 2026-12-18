/**
 * A test signals a process group only while that group is still its own.
 *
 * A group's id is its leader's pid, and a pid is given to another process once its group is empty.
 * 2026-12-18 (review): three test files sent SIGKILL at their end to the group of every pid they
 * had started, minutes after some of those ended, with only `pid > 1` in front: on a busy machine
 * with a small pid range that signal reaches another program's whole group (another test's
 * child, a session's shell).
 *
 * The rule: under tests/, a signal to a negative pid (process.kill(-pid, ...), kill(-pid, ...),
 * killpg, a shell `kill -TERM -$pgid` or `kill -- -$pgid`) goes through
 * tests/helpers/own-process-group.ts, which sends it only to a group whose leader is this
 * process's own child not yet reaped, or a process whose command line names the test's own temp
 * folder. A signal 0 (it only asks whether the group has a member) is no such signal.
 *
 * BEFORE lists the files that sent one with no such check when this guard was written, each with
 * its number of lines: a number here only falls. A new file, or one more line in a listed one, is
 * red; a listed file with fewer lines is red too, until its number is lowered.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
/** A signal to a negative pid, as source text spells it. */
const SHAPES = [
  /\bprocess\.kill\(\s*-\s*[\w$([]/,
  /(?<![\w.$])kill\(\s*-\s*[\w$([]/,
  /\bkillpg\b/,
  /\bkill\s+(?:-s\s+\w+\s+|-[A-Za-z0-9]+\s+)?--\s+-/,
  /\bkill\s+(?:-s\s+\w+|-[A-Za-z0-9]+)\s+-(?=["'$({\d])/,
]
/** Signal 0: nothing is sent. */
const ASKS_ONLY = [/\bkill\(\s*-[^,()]*(?:\([^()]*\))?[^,()]*,\s*0\s*\)/, /\bkill\s+-0\s/]
const COMMENT = /^\s*(\/\/|\*|\/\*|#)/
/** The helper that checks, and this file (its examples). */
const EXEMPT = new Set(['tests/helpers/own-process-group.ts', 'tests/setup/group-signal-ownership-guard.test.ts'])
const sends = (line: string): boolean => !COMMENT.test(line) && SHAPES.some((s) => s.test(line)) && !ASKS_ONLY.some((s) => s.test(line))

/** The files that sent a group signal with no ownership check when this guard was written, and how many lines each. */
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
  'tests/providers/daemon-spawn-off-loop.test.ts': 1,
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
