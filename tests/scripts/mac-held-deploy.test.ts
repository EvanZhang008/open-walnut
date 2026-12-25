/**
 * A deploy the rehearsal's own freeze holds is no deploy under way (scripts/leader-switch/mac-judge.ts waitingDeployKeys), judged on the
 * real queue: scripts/deploy-committed.sh and scripts/lib/deploy-queue.sh run in a throwaway repository under a freeze, and every
 * process they start is read from ps many times. 2026-12-24: the queue's wait had moved into dev-prod.sh, the shape did not know it,
 * and a rehearsal on the Mac waited 24 minutes for a deploy its freeze held. It samples ps, so it sees
 * every process that stays (a wait that moves, a new script around it) and most of the short looks, not one of a few milliseconds.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitChildEnv } from '../../src/lib/git-env.js'
import { heldByRunFreeze, snapshotFromRows, waitingDeployKeys } from '../../scripts/leader-switch/mac-judge.js'
import { parsePs } from '../../scripts/leader-switch/mac-proc.js'
import { deployLines } from '../../scripts/leader-switch/mac-judge.js'

const SCRIPTS = path.join(import.meta.dirname, '..', '..', 'scripts')
const RUN = 'abc123'
/** dev-prod.sh's part that matters: its build is over, and it holds as the real one does before it stops production. */
const DEV_PROD = `#!/usr/bin/env bash
# knows WALNUT_DEVPROD_SERVE_ROOT
set -euo pipefail
printf '%s leader-switch drill ${RUN}\\n' "$(( $(date +%s) + 120 ))" > "$WALNUT_DEPLOY_QUEUE_DIR/freeze"
. "$(dirname "$0")/lib/deploy-queue.sh"
dq_hold_freeze
exit 9
`
const made: string[] = []
const kids: ChildProcess[] = []
afterAll(() => {
  for (const k of kids) { if (k.exitCode !== null || k.signalCode !== null) continue; try { process.kill(-k.pid!, 'SIGKILL') } catch { /* ended */ } }
  for (const d of made) {
    // The runner has its own group: by the pid it wrote into this test's own folder.
    const pid = Number((() => { try { return fs.readFileSync(path.join(d, 'queue', 'runner.lock', 'pid'), 'utf8') } catch { return '' } })())
    if (Number.isInteger(pid) && pid > 1) for (const p of below(pid)) { try { process.kill(p, 'SIGKILL') } catch { /* ended */ } }
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })
  }
})
const psRows = () => parsePs(execFileSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'uid=', '-o', 'tty=', '-o', 'command='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 64 << 20 }))
function below(pid: number): number[] {
  const rows = psRows(); const out = [pid]
  for (let i = 0; i < out.length; i++) out.push(...rows.filter((r) => r.ppid === out[i]).map((r) => r.pid))
  return out
}

/** The queue in a throwaway repository, `callers` deploys asked for; resolves once its log's last line is this run's freeze. */
async function held(callers: number, frozenFirst: boolean): Promise<{ root: string; last: () => string | null }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-deploy-'))); made.push(root)
  const repo = path.join(root, 'repo'); const queue = path.join(root, 'queue')
  for (const d of [path.join(repo, 'scripts', 'lib'), path.join(root, 'tmp'), queue]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"open-walnut"}')
  for (const f of ['deploy-committed.sh', 'lib/deploy-queue.sh', 'lib/deploy-in-use.sh']) fs.copyFileSync(path.join(SCRIPTS, f), path.join(repo, 'scripts', f))
  fs.writeFileSync(path.join(repo, 'scripts', 'dev-prod.sh'), DEV_PROD)
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n')
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: repo, env: gitChildEnv(), stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'base')
  fs.mkdirSync(path.join(repo, 'node_modules', 'leftpad'), { recursive: true })
  if (frozenFirst) fs.writeFileSync(path.join(queue, 'freeze'), `${Math.floor(Date.now() / 1000) + 120} leader-switch drill ${RUN}\n`)
  for (let i = 0; i < callers; i++) {
    kids.push(spawn('bash', [path.join(repo, 'scripts', 'deploy-committed.sh')], {
      cwd: repo, detached: true, stdio: 'ignore',
      env: { ...gitChildEnv(), TMPDIR: path.join(root, 'tmp'), WALNUT_DEPLOY_QUEUE_DIR: queue, WALNUT_DEPLOY_CONFIG_URL: `file://${path.join(root, 'config.json')}`,
        WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_PREBUILD_SECS: '0', WALNUT_DEPLOY_LOAD_TEST: '0', WALNUT_DEPLOY_MEM_TEST: 'ok', WALNUT_DEPLOY_FREE_GB_TEST: '999',
        WALNUT_DEPLOY_LOOK_SECS: '3', WALNUT_DEPLOY_MOVE_POLL_SECS: '1', WALNUT_DEPLOY_MOVES_DIR_TEST: path.join(root, 'moves'), WALNUT_DEPLOY_DEPS_DIR: path.join(root, 'deps') },
    }))
  }
  const last = () => { try { return fs.readFileSync(path.join(queue, 'runner.log'), 'utf8').trimEnd().split('\n').pop() ?? null } catch { return null } }
  for (const end = Date.now() + 90_000; !heldByRunFreeze(last(), RUN);) { if (Date.now() > end) throw new Error(`the queue never held: ${last()}`); await new Promise((r) => setTimeout(r, 100)) }
  return { root, last }
}

/** Every deploy process of this queue that a snapshot would call under way, over `ms`, with how many snapshots saw a deploy. */
async function underWay(q: { root: string; last: () => string | null }, ms: number): Promise<{ seen: number; cmds: Set<string>; not: Set<string> }> {
  const cmds = new Set<string>(); const not = new Set<string>(); let seen = 0
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    const all = psRows(); const roots = all.filter((r) => r.cmd.includes(`${q.root}/repo/scripts/deploy-committed.sh`)).map((r) => r.pid)
    const mine = new Set(roots); for (let n = -1; n !== mine.size;) { n = mine.size; for (const r of all) if (mine.has(r.ppid)) mine.add(r.pid) }
    const rows = all.filter((r) => mine.has(r.pid))
    const snap = snapshotFromRows(rows, { uid: rows[0]?.uid ?? -1, selfPid: process.pid })
    const deploys = deployLines(snap); if (deploys.length) seen++
    const waits = waitingDeployKeys(snap)
    for (const l of deploys) { const [pid, tick, ...cmd] = l.split(' '); cmds.add(cmd.join(' ')); if (!waits.has(`${pid} ${tick}`)) for (const r of rows) not.add(r.cmd) }
  }
  expect(heldByRunFreeze(q.last(), RUN), 'still held at the end').toBe(true)
  return { seen, cmds, not }
}

describe('a deploy this run\'s freeze holds, on the real queue', () => {
  it.each([
    ['before its build, with two more callers waiting', 3, true],
    ['after its build, in dev-prod.sh', 2, false],
  ])('is never a deploy under way: %s', async (_n, callers, first) => {
    const q = await held(callers, first)
    const r = await underWay(q, 12_000)
    expect(r.seen).toBeGreaterThan(20)
    expect([...r.not], 'a tree with one of these was judged under way').toEqual([])
    if (!first) expect([...r.cmds].some((c) => c.includes('scripts/dev-prod.sh')), 'dev-prod.sh held').toBe(true)
  }, 150_000)
})
