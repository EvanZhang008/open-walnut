/**
 * The deploy queue of scripts/deploy-committed.sh (scripts/lib/deploy-queue.sh):
 * at most one production restart per gap, each deploy ships the newest commit of
 * then, and every caller hears whether the deploy that carried its commit went out.
 *
 * A deploy that has to wait must not exit 0 saying the server is current while the
 * caller's commit is not live, and two deploys at once must not fail outright:
 * they share one queue, which also keeps the number of restarts low.
 *
 * Run against a throwaway repo whose dev-prod.sh is a stub: it logs each deploy,
 * takes a moment, then "serves" its commit (writes the config the queue reads, and
 * dev-prod.sh's success stamp), or fails. The gap is 4 s. Nothing is built and no
 * server is touched; every queue file lives in the test's temp dir.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { gitChildEnv } from '../../src/lib/git-env.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const SCRIPTS = path.join(import.meta.dirname, '..', '..', 'scripts')
const GAP = 4

const STUB = `#!/usr/bin/env bash
# knows WALNUT_DEVPROD_SERVE_ROOT
set -euo pipefail
sha="$(git rev-parse HEAD)"
echo "start $sha $(date +%s)" >> "$STUB_DEPLOYS"
[[ -z "\${WALNUT_DEVPROD_SKIP_SMOKE:-}" ]] || { echo "a caller's knob reached the deploy" >&2; exit 9; }
[[ -z "\${WALNUT_DEPLOY_RUNNER:-}" ]] || { echo "WALNUT_DEPLOY_RUNNER reached dev-prod.sh" >&2; exit 9; }
sleep "\${STUB_SECS:-1}"
if [[ -f "$STUB_FAIL" ]]; then echo "type-check failed in the stub" >&2; exit 7; fi
# The stop of the old server, as dev-prod.sh holds it (a build the queue began before its gap ended).
. "$(dirname "$0")/lib/deploy-queue.sh"
dq_hold_gap
dq_hold_in_use
echo "stop $sha $(date +%s)" >> "$STUB_DEPLOYS"
printf '{"build":{"commit":"%s","dirty":false,"builtAt":"%s"}}' "\${sha:0:9}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STUB_CONFIG"
date +%s > "$TMPDIR/open-walnut-dev-prod.last-success"
echo "end $sha $(date +%s)" >> "$STUB_DEPLOYS"
echo "Server ready (PID: 1, stub)"
if [[ -f "$STUB_FAIL.incomplete" ]]; then
  echo "Deploy incomplete: the server runs the new build, but the walnut CLI in $PWD/dist was NOT updated (stub)."
fi
`

interface Fixture { root: string; repo: string; tmp: string; queue: string; deploys: string; config: string; fail: string }
const fixtures: Fixture[] = []

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitChildEnv(), stdio: 'pipe' }).toString().trim()
const commit = (f: Fixture, name: string) => {
  fs.writeFileSync(path.join(f.repo, `${name}.txt`), `${name}\n`)
  git(f.repo, 'add', `${name}.txt`)
  git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', name)
  return git(f.repo, 'rev-parse', 'HEAD')
}

function fixture(): Fixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-queue-')))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'open-walnut' }))
  fs.copyFileSync(path.join(SCRIPTS, 'deploy-committed.sh'), path.join(repo, 'scripts', 'deploy-committed.sh'))
  fs.copyFileSync(path.join(SCRIPTS, 'lib', 'deploy-queue.sh'), path.join(repo, 'scripts', 'lib', 'deploy-queue.sh'))
  fs.copyFileSync(path.join(SCRIPTS, 'lib', 'deploy-in-use.sh'), path.join(repo, 'scripts', 'lib', 'deploy-in-use.sh'))
  fs.writeFileSync(path.join(repo, 'scripts', 'dev-prod.sh'), STUB)
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A')
  git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'base')
  fs.mkdirSync(path.join(repo, 'node_modules', 'leftpad'), { recursive: true })
  const tmp = path.join(root, 'tmp')
  fs.mkdirSync(tmp)
  const f = { root, repo, tmp, queue: path.join(root, 'queue'), deploys: path.join(root, 'deploys.log'), config: path.join(root, 'config.json'), fail: path.join(root, 'fail') }
  fixtures.push(f)
  return f
}

interface Run { code: number | null; stdout: string; stderr: string }
/** Every process below `root` (its tree by parent pid, as Claude Code's tool timeout finds it). */
function treeOf(root: number): number[] {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' }).trim().split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const out: number[] = []
  const walk = (p: number) => { for (const [pid, ppid] of rows) if (ppid === p && !out.includes(pid)) { out.push(pid); walk(pid) } }
  walk(root)
  return out
}

function call(f: Fixture, env: Record<string, string> = {}, args: string[] = []): { pid: number; out: () => string; done: Promise<Run> } {
  const child = spawn('bash', [path.join(f.repo, 'scripts', 'deploy-committed.sh'), ...args], {
    cwd: f.repo,
    env: {
      ...gitChildEnv(), TMPDIR: f.tmp, WALNUT_DEPLOY_QUEUE_DIR: f.queue, WALNUT_DEPLOY_CONFIG_URL: `file://${f.config}`,
      // The machine's own load never stretches a test's gap (WALNUT_DEPLOY_BUSY_GAP_SECS).
      // The build starts only once the gap is over unless a test says otherwise (WALNUT_DEPLOY_PREBUILD_SECS).
      WALNUT_DEPLOY_MIN_GAP_SECS: String(GAP), WALNUT_DEPLOY_PREBUILD_SECS: '0', WALNUT_DEPLOY_LOAD_TEST: '0', WALNUT_DEPLOY_GAP_POLL_SECS: '1', WALNUT_DEPLOY_REST_SECS: '10', WALNUT_DEPLOY_MEM_TEST: 'ok', WALNUT_DEPLOY_FREE_GB_TEST: '999', WALNUT_DEPLOY_IN_USE_TEST: 'idle', WALNUT_DEPLOY_WAKE_TEST: '0', STUB_DEPLOYS: f.deploys, STUB_CONFIG: f.config, STUB_FAIL: f.fail,
      // The running moves that hold a deploy: the test's own folder, never production's.
      WALNUT_DEPLOY_MOVES_DIR_TEST: path.join(f.root, 'home', 'local', 'running-switches'),
      // Its dependency copies too: cases run at once, and the user's own cache is never touched.
      WALNUT_DEPLOY_DEPS_DIR: path.join(f.root, 'deploy-deps'), ...env,
    },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (b) => { stdout += b })
  child.stderr.on('data', (b) => { stderr += b })
  return { pid: child.pid!, out: () => stdout, done: new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr }))) }
}

const deploys = (f: Fixture) => (fs.existsSync(f.deploys) ? fs.readFileSync(f.deploys, 'utf8').trim().split('\n').filter(Boolean) : [])
  .map((l) => { const [kind, sha, at] = l.split(' '); return { kind, sha, at: Number(at) } })
const runnerPid = (f: Fixture): number | null => {
  const v = Number((() => { try { return fs.readFileSync(path.join(f.queue, 'runner.lock', 'pid'), 'utf8') } catch { return '' } })())
  return Number.isInteger(v) && v > 1 ? v : null
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms
  while (!what()) { if (Date.now() > end) throw new Error(`timed out: ${label}`); await sleep(100) }
}
/** The runner ends by itself once nothing waits. */
const runnerGone = (f: Fixture) => until(() => !fs.existsSync(path.join(f.queue, 'runner.lock')), 30_000, 'the runner to end')
const stampNow = (f: Fixture) => fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000)))

// The tests run concurrently (describe.concurrent below): each is a real queue on a real clock that
// mostly waits out its gaps, and each has its own fixture (repo, TMPDIR, queue dir, config, moves
// dir) and env, so none sees another's. One after another they took 460 s at load 80 (2026-12-11).
// So the fixtures are cleaned once all are done, never by one test under another's feet.
afterAll(async () => {
  const all = fixtures.splice(0)
  for (const f of all) {
    // Only the runner a test started, by the pid it wrote into the test's own dir.
    const pid = runnerPid(f)
    if (pid) { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } }
  }
  await sleep(200)
  for (const f of all) fs.rmSync(f.root, { recursive: true, force: true })
})

describe.concurrent('the deploy queue', () => {
  // 2026-11-26: with a 5-minute gap every land was its own restart (104 in a day), and each one drops
  // every window's socket and every host's link for a moment. The default holds restarts 30 minutes (2026-12-11)
  // apart; a build still starts up to WALNUT_DEPLOY_PREBUILD_SECS before the gap's end.
  it('by default production restarts at most once per 30 minutes (2026-12-11), and the build may start 7 minutes before', () => {
    const out = spawnSync('bash', ['-c', `source "${path.join(SCRIPTS, 'lib', 'deploy-queue.sh')}"; echo "$DQ_GAP $DQ_PREBUILD"`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir() },
    })
    expect(out.stdout.trim().split('\n').pop()).toBe('600 475')
  })

  it('one caller with no recent restart deploys at once and is told it is live', async () => {
    const f = fixture()
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const r = await call(f).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain(`Deployed ${head.slice(0, 12)}: production serves it now.`)
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([head])
    await runnerGone(f)
  }, 60_000)

  it('callers in a burst share ONE deploy, of the newest commit, after the gap', async () => {
    const f = fixture()
    stampNow(f) // production just restarted
    // The second caller files once the first is queued in the gap (its own words say so), and the gap
    // stretches by the measured load: the window the second caller has to file in is the gap itself.
    const gap = loadScaled(10)
    const t0 = Math.floor(Date.now() / 1000)
    const first = git(f.repo, 'rev-parse', 'HEAD')
    const a = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: String(gap) })
    await until(() => /Deploy queued: production restarted recently/.test(a.out()), loadScaled(20_000), 'the first caller to be queued in the gap')
    const second = commit(f, 'second')
    const b = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: String(gap) })
    const [ra, rb] = await Promise.all([a.done, b.done])
    expect(ra.code, ra.stderr).toBe(0)
    expect(rb.code, rb.stderr).toBe(0)
    const starts = deploys(f).filter((d) => d.kind === 'start')
    expect(starts.map((d) => d.sha)).toEqual([second])
    expect(starts[0].at).toBeGreaterThanOrEqual(t0 + gap)
    expect(ra.stdout).toMatch(/Deploy queued: production restarted recently, and restarts at most once per/)
    expect(ra.stdout).toContain(`Deployed: production serves ${second.slice(0, 12)}, which includes your commit ${first.slice(0, 12)}.`)
    expect(rb.stdout).toContain(`Deployed ${second.slice(0, 12)}: production serves it now.`)
    await runnerGone(f)
  }, 60_000)

  const stamp = (f: Fixture) => Number(fs.readFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), 'utf8'))
  const logText = (f: Fixture) => fs.readdirSync(path.join(f.queue, 'logs')).map((l) => fs.readFileSync(path.join(f.queue, 'logs', l), 'utf8')).join('\n')
  const prebuild = (gap: number, pre: number) => ({ WALNUT_DEPLOY_MIN_GAP_SECS: String(gap), WALNUT_DEPLOY_PREBUILD_SECS: String(pre), WALNUT_DEPLOY_ATTEMPT_GAP_SECS: '1', STUB_SECS: '1' })

  it('the build starts before the gap ends, and only its stop waits for the gap (2026-11-23: a build that began at the gap added 8 minutes)', async () => {
    const f = fixture()
    stampNow(f) // production just restarted
    const last = stamp(f)
    // The gap and the build's head start stretch alike on a busy machine (as in the test below).
    const gap = loadScaled(20)
    const lead = loadScaled(15)
    const head = commit(f, 'next')
    const r = await call(f, prebuild(gap, lead)).done
    expect(r.code, r.stderr).toBe(0)
    const start = deploys(f).find((d) => d.kind === 'start')!
    const stop = deploys(f).find((d) => d.kind === 'stop')!
    expect(start.sha).toBe(head)
    // The build began no earlier than its head start before the gap's end...
    expect(start.at).toBeGreaterThanOrEqual(last + gap - lead)
    // ...and was done before it: the runner says its stop waits for the gap's end, which a build
    // started at the gap's end could not say (2026-12-03: a fixed "5 s before" ran out under load).
    expect(logText(f)).toMatch(/the build is ready: production stops at .*, once the gap since the last restart is over/)
    // The stop still waited for it: restarts stay a gap apart.
    expect(stop.at).toBeGreaterThanOrEqual(last + gap)
    await runnerGone(f)
    expect(fs.existsSync(path.join(f.queue, 'stop-at'))).toBe(false)
  }, 90_000)

  it('two deploys in a row: the second builds during the gap, and its stop is still a gap after the first one\'s', async () => {
    const f = fixture()
    // The gap and the head start of the build are what the test hands the runner: both stretch alike
    // on a busy machine, so the build still fits in its head start.
    const gap = loadScaled(12)
    const pre = loadScaled(8)
    commit(f, 'one')
    expect((await call(f, prebuild(gap, pre)).done).code).toBe(0)
    const two = commit(f, 'two')
    expect((await call(f, prebuild(gap, pre)).done).code).toBe(0)
    const ends = deploys(f).filter((d) => d.kind === 'end')
    const starts = deploys(f).filter((d) => d.kind === 'start')
    const stops = deploys(f).filter((d) => d.kind === 'stop')
    expect(starts.map((d) => d.sha).at(-1)).toBe(two)
    // The second build was done before the gap ended (the runner says its stop waits for the gap's end),
    // which a build started at the gap's end could not be.
    expect(logText(f)).toMatch(/the build is ready: production stops at .*, once the gap since the last restart is over/)
    expect(stops[1].at).toBeGreaterThanOrEqual(ends[0].at + gap)
    await runnerGone(f)
  }, 90_000)

  it('the prebuild never starts inside the attempt gap after a restart, and with no gap left nothing holds the stop', async () => {
    const f = fixture()
    stampNow(f)
    const last = stamp(f)
    // A prebuild longer than the gap is cut to the gap less the attempt gap (3 s here).
    const r = await call(f, { ...prebuild(6, 600), WALNUT_DEPLOY_ATTEMPT_GAP_SECS: '3' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).find((d) => d.kind === 'start')!.at).toBeGreaterThanOrEqual(last + 3)
    await runnerGone(f)
    // No restart for a long time: the build and the stop go at once, with no hold. The gap is ten
    // minutes, longer than the test may run, so a stop held for any of it would never come here; and a
    // hold says so in the log before it waits.
    const g = fixture()
    expect((await call(g, prebuild(600, 4)).done).code).toBe(0)
    expect(deploys(g).map((d) => d.kind)).toEqual(expect.arrayContaining(['start', 'stop']))
    expect(logText(g)).not.toContain('the build is ready')
    await runnerGone(g)
  }, 90_000)

  it('a target whose dev-prod.sh has no gap hold (a commit from before it) builds only once the gap is over', async () => {
    const f = fixture()
    const devprod = path.join(f.repo, 'scripts', 'dev-prod.sh')
    fs.writeFileSync(devprod, fs.readFileSync(devprod, 'utf8').replace('dq_hold_gap\n', ''))
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qam', 'old dev-prod')
    stampNow(f)
    const last = stamp(f)
    const r = await call(f, prebuild(8, 6)).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).find((d) => d.kind === 'start')!.at).toBeGreaterThanOrEqual(last + 8)
    await runnerGone(f)
  }, 90_000)

  it('a busy Mac stretches the gap up to the busy gap, and an easy one does not (2026-11-09: load 200 to 400)', async () => {
    const f = fixture()
    stampNow(f) // production just restarted
    const t0 = Math.floor(Date.now() / 1000)
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const busy = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '12', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(busy.code, busy.stderr).toBe(0)
    const s1 = deploys(f).filter((d) => d.kind === 'start')
    expect(s1.map((d) => d.sha)).toEqual([head])
    expect(s1[0].at).toBeGreaterThanOrEqual(t0 + 12)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    expect(busy.stdout).toMatch(/Deploy queued: this Mac is busy \(load 9999\); the next deploy goes once it eases, at .* at the latest, with the newest commit then, which includes /)
    expect(fs.existsSync(path.join(f.queue, 'busy'))).toBe(false)
    await runnerGone(f)
    // A busy load waits its whole gap even past the shorter memory gap.
    const h = fixture()
    stampNow(h)
    const t2 = Math.floor(Date.now() / 1000)
    const loaded = await call(h, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '12', WALNUT_DEPLOY_MEM_GAP_SECS: '3', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(loaded.code, loaded.stderr).toBe(0)
    expect(deploys(h).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t2 + 12)
    await runnerGone(h)
    // An easy Mac: only the plain gap.
    const g = fixture()
    stampNow(g)
    const t1 = Math.floor(Date.now() / 1000)
    const easy = await call(g, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '60', WALNUT_DEPLOY_LOAD_TEST: '0.5' }).done
    expect(easy.code, easy.stderr).toBe(0)
    expect(deploys(g).filter((d) => d.kind === 'start')[0].at).toBeLessThan(t1 + 30)
    await runnerGone(g)
  }, 90_000)

  it('a busy Mac holds a commit that comes long after the last restart, counted from that commit (2026-12-10: load 86 at 19:58Z)', async () => {
    const f = fixture()
    // production restarted an hour ago: the busy gap counted from it alone is long over
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '8', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 7)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    await runnerGone(f)
  }, 90_000)

  it('a busy Mac that just woke holds a commit whose busy bound ran out while it slept, counted from the wake (2026-12-10 20:49 PT: load 179)', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    // the commit waited from before the Mac went to sleep: counted from it, the bound is over; from the
    // wake (at most the busy gap past the commit, so t0 - 2) it runs to t0 + 6. The wake's own window is
    // kept to 2 s, so this proves the bound that counts from the wake, not that window.
    fs.mkdirSync(path.join(f.queue, 'requests'), { recursive: true })
    fs.writeFileSync(path.join(f.queue, 'requests', `${t0 - 10}-1-1`), git(f.repo, 'rev-parse', 'HEAD'))
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '8', WALNUT_DEPLOY_WAKE_BUSY_SECS: '2', WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_WAKE_TEST: String(t0), WALNUT_DEPLOY_WAKE_SETTLE_SECS: '2' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 5)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    await runnerGone(f)
  }, 90_000)

  it('after a wake a busy Mac holds the build for what the busy bound is past the gap, not the whole bound', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    // The bound (600 s) is 5 s past the gap: counted from the wake itself it would outlast this test.
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '595', WALNUT_DEPLOY_BUSY_GAP_SECS: '600', WALNUT_DEPLOY_WAKE_BUSY_SECS: '2', WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_WAKE_TEST: String(t0), WALNUT_DEPLOY_WAKE_SETTLE_SECS: '0' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 5)
    await runnerGone(f)
  }, 90_000)

  it('a busy Mac holds a build the in-use wait let go after the busy bound ran out, for its window from then (2026-12-18: load 100 to 311)', async () => {
    // 2026-12-18 the commit of 18:08:17Z waited for Walnut to be out of use until 19:01Z; its busy bound
    // (counted from that commit) had run out at 18:48Z, so the build began at once at a load of 100 on
    // 14 cores with memory at warn, and the load went to 311. Here the busy bound (6 s) runs out inside
    // the in-use wait (14 s): the busy hold then counts its window (6 s) from the in-use wait's end.
    const f = fixture()
    stampNow(f) // production just restarted
    const t0 = Math.floor(Date.now() / 1000)
    const use = path.join(f.root, 'in-use')
    fs.writeFileSync(use, 'input in the web console or the Mac app, 0 min ago')
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_IN_USE_GAP_SECS: '14', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '2', WALNUT_DEPLOY_IN_USE_TEST: use, WALNUT_DEPLOY_BUSY_GAP_SECS: '6', WALNUT_DEPLOY_WAKE_BUSY_SECS: '6', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(r.code, r.stderr).toBe(0)
    // Without the window it built at the in-use wait's end, t0 + 14, at load 9999.
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 19)
    const log = fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')
    const inUse = log.search(/Walnut is in use \(input in the web console or the Mac app, 0 min ago\): the deploy waits/)
    const busy = log.search(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    const goes = log.search(/the in-use gap since the last restart is over: the deploy goes/)
    expect(inUse, log).toBeGreaterThanOrEqual(0)
    expect(busy, log).toBeGreaterThan(inUse)
    // The in-use line that lets the build go is said when it goes, not while a busy Mac still holds it.
    expect(goes, log).toBeGreaterThan(busy)
    expect(log).not.toMatch(/Walnut is still in use: the build goes now/)
    await runnerGone(f)
  }, 90_000)

  it('right after a wake the Mac counts as busy whatever its load says, so no build begins in a dark wake or as the lid opens; a wake past its bound holds nothing (2026-12-11 review)', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_WAKE_TEST: String(t0), WALNUT_DEPLOY_WAKE_SETTLE_SECS: '6' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 5)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac woke at .*: the deploy waits for the wake's rush to pass/)
    await runnerGone(f)
    // A wake long past its own window, with the commit's bound over, holds nothing: wakes every few
    // minutes on a closed lid never hold a commit for good once the lid stays open.
    const g = fixture()
    fs.writeFileSync(path.join(g.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t1 = Math.floor(Date.now() / 1000)
    fs.mkdirSync(path.join(g.queue, 'requests'), { recursive: true })
    fs.writeFileSync(path.join(g.queue, 'requests', `${t1 - 300}-1-1`), git(g.repo, 'rev-parse', 'HEAD'))
    const late = await call(g, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '60', WALNUT_DEPLOY_WAKE_BUSY_SECS: '8', WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_WAKE_TEST: String(t1 - 100), WALNUT_DEPLOY_WAKE_SETTLE_SECS: '0' }).done
    expect(late.code, late.stderr).toBe(0)
    expect(deploys(g).filter((d) => d.kind === 'start')[0].at).toBeLessThan(t1 + 30)
    await runnerGone(g)
  }, 120_000)

  it('a busy Mac that woke after sleeping past the commit\'s whole busy bound still holds the build for its wake window (2026-12-12 06:13Z: built 5 min after a wake at a load of 282)', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    // the commit waited 300 s, five times the busy gap: its bound, and the wake's old cap of it, ran out while the Mac slept
    fs.mkdirSync(path.join(f.queue, 'requests'), { recursive: true })
    fs.writeFileSync(path.join(f.queue, 'requests', `${t0 - 300}-1-1`), git(f.repo, 'rev-parse', 'HEAD'))
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '60', WALNUT_DEPLOY_WAKE_BUSY_SECS: '8', WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_WAKE_TEST: String(t0 - 1), WALNUT_DEPLOY_WAKE_SETTLE_SECS: '0' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 6)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    await runnerGone(f)
  }, 90_000)

  it('a Deploy-Urgent commit waits for no busy Mac (2026-12-10 review)', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.repo, 'fix.txt'), 'fix\n')
    git(f.repo, 'add', 'fix.txt')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: keep the data', '-m', 'Deploy-Urgent: data: the rows are kept')
    const base = git(f.repo, 'rev-parse', 'HEAD~1')
    fs.writeFileSync(f.config, `{"build":{"commit":"${base.slice(0, 9)}","dirty":false,"builtAt":"${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}"}}`)
    stampNow(f)
    const t0 = Math.floor(Date.now() / 1000)
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '120', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeLessThan(t0 + 40)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).not.toMatch(/the Mac is busy/)
    await runnerGone(f)
  }, 90_000)

  it('while someone uses Walnut a commit that comes long after the last restart waits the in-use floor from that commit, not the whole gap (2026-12-10 20:01Z, 2026-12-11)', async () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), String(Math.floor(Date.now() / 1000) - 3600))
    const t0 = Math.floor(Date.now() / 1000)
    const use = path.join(f.root, 'in-use')
    fs.writeFileSync(use, 'input in the web console or the Mac app, 0 min ago')
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_IN_USE_GAP_SECS: '90', WALNUT_DEPLOY_IN_USE_FLOOR_SECS: '10', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '2', WALNUT_DEPLOY_IN_USE_TEST: use }).done
    expect(r.code, r.stderr).toBe(0)
    const at = deploys(f).filter((d) => d.kind === 'start')[0].at
    expect(at).toBeGreaterThanOrEqual(t0 + 9)
    // The floor, not the gap: a commit must not wait a whole in-use gap counted from itself when the last restart is long past.
    expect(at).toBeLessThan(t0 + 60)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/Walnut is in use \(input in the web console or the Mac app, 0 min ago\): the deploy waits/)
    await runnerGone(f)
  }, 90_000)

  it('while someone uses Walnut a restart waits for the in-use gap; nobody for the idle time, or an urgent commit, goes on the base gap', async () => {
    const f = fixture()
    stampNow(f) // production just restarted
    const t0 = Math.floor(Date.now() / 1000)
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const use = path.join(f.root, 'in-use')
    fs.writeFileSync(use, 'input in the web console or the Mac app, 0 min ago')
    const knobs = { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_IN_USE_GAP_SECS: '10', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '2', WALNUT_DEPLOY_IN_USE_TEST: use }
    const held = await call(f, knobs).done
    expect(held.code, held.stderr).toBe(0)
    const s1 = deploys(f).filter((d) => d.kind === 'start')
    expect(s1.map((d) => d.sha)).toEqual([head])
    expect(s1[0].at).toBeGreaterThanOrEqual(t0 + 10)
    const log = fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')
    expect(log).toMatch(/Walnut is in use \(input in the web console or the Mac app, 0 min ago\): the deploy waits for nobody to use it for 10 min, until .* at the latest \(at most one restart per 0 min while it is in use\)/)
    expect(log).toMatch(/Walnut is still in use: the build goes now, and production stops at the in-use gap's end|the in-use gap since the last restart is over: the deploy goes/)
    expect(log).not.toMatch(/nobody has used Walnut/)
    expect(held.stdout).toMatch(/Deploy queued: Walnut is in use \(input in the web console or the Mac app\), and while it is production restarts at most once per 0 min; the next deploy goes once nobody has used it/)
    expect(fs.existsSync(path.join(f.queue, 'in-use'))).toBe(false)
    await runnerGone(f)
    // Nobody in use by then: it goes as soon as the reading says so, on the base gap.
    const g = fixture()
    stampNow(g)
    const t1 = Math.floor(Date.now() / 1000)
    const gUse = path.join(g.root, 'in-use')
    fs.writeFileSync(gUse, 'input in the phone app, 0 min ago')
    const idle = call(g, { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '60', WALNUT_DEPLOY_IN_USE_TEST: gUse })
    await until(() => fs.existsSync(path.join(g.queue, 'in-use')), 20_000, 'the in-use wait')
    fs.writeFileSync(gUse, 'idle')
    const gone = await idle.done
    expect(gone.code, gone.stderr).toBe(0)
    expect(deploys(g).filter((d) => d.kind === 'start')[0].at).toBeLessThan(t1 + 40)
    expect(fs.readFileSync(path.join(g.queue, 'runner.log'), 'utf8')).toMatch(/nobody has used Walnut for 10 min: the deploy goes/)
    await runnerGone(g)
    // An urgent commit (a Deploy-Urgent trailer) does not wait for Walnut to be out of use.
    const h = fixture()
    fs.writeFileSync(path.join(h.repo, 'fix.txt'), 'fix\n')
    git(h.repo, 'add', 'fix.txt')
    git(h.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: keep the data', '-m', 'Deploy-Urgent: data: the rows are kept')
    const base = git(h.repo, 'rev-parse', 'HEAD~1')
    fs.writeFileSync(h.config, `{"build":{"commit":"${base.slice(0, 9)}","dirty":false,"builtAt":"${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}"}}`)
    stampNow(h)
    const t2 = Math.floor(Date.now() / 1000)
    const hUse = path.join(h.root, 'in-use')
    fs.writeFileSync(hUse, 'input in the web console or the Mac app, 0 min ago')
    const urgent = await call(h, { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '120', WALNUT_DEPLOY_IN_USE_TEST: hUse }).done
    expect(urgent.code, urgent.stderr).toBe(0)
    expect(deploys(h).filter((d) => d.kind === 'start')[0].at).toBeLessThan(t2 + 40)
    expect(fs.readFileSync(path.join(h.queue, 'runner.log'), 'utf8')).toMatch(/[0-9a-f]{7,} is urgent \(data: the rows are kept\): the deploy does not wait for Walnut to be out of use/)
    await runnerGone(h)
    // However old a waiting commit, it brings no restart inside the least gap in use (a restart that did not carry it came since; 2026-12-29).
    const k = fixture()
    stampNow(k)
    const t3 = Math.floor(Date.now() / 1000)
    fs.mkdirSync(path.join(k.queue, 'requests'), { recursive: true })
    fs.writeFileSync(path.join(k.queue, 'requests', `${t3 - 600}-1-1`), git(k.repo, 'rev-parse', 'HEAD'))
    const kUse = path.join(k.root, 'in-use')
    fs.writeFileSync(kUse, 'input in the web console or the Mac app, 0 min ago')
    const old = await call(k, { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '20', WALNUT_DEPLOY_IN_USE_TEST: kUse }).done
    expect(old.code, old.stderr).toBe(0)
    expect(deploys(k).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t3 + 19)
    await runnerGone(k)
  }, 180_000)

  it('someone who begins using Walnut while a build runs defers its restart, and the next build carries the newest commit (2026-12-10)', async () => {
    const f = fixture()
    stampNow(f)
    const use = path.join(f.root, 'in-use')
    fs.writeFileSync(use, 'idle')
    const first = git(f.repo, 'rev-parse', 'HEAD')
    const c = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_IN_USE_GAP_SECS: '30', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '0', WALNUT_DEPLOY_IN_USE_KEEP_SECS: '0', WALNUT_DEPLOY_IN_USE_TEST: use, STUB_SECS: '3' })
    await until(() => deploys(f).some((d) => d.kind === 'start'), 30_000, 'the first build')
    fs.writeFileSync(use, 'input in the web console or the Mac app, 0 min ago')
    const second = commit(f, 'second')
    const r = await c.done
    expect(r.code, r.stderr).toBe(0)
    const all = deploys(f)
    // The first build stopped nothing; the one that went carries the commit that landed meanwhile.
    expect(all.filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([first, second])
    expect(all.filter((d) => d.kind === 'stop').map((d) => d.sha)).toEqual([second])
    const log = fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')
    expect(log).toMatch(/Walnut came into use while [0-9a-f]{12} built: no restart now/)
    const firstLog = fs.readdirSync(path.join(f.queue, 'logs')).map((n) => fs.readFileSync(path.join(f.queue, 'logs', n), 'utf8')).join('\n')
    expect(firstLog).toMatch(/^Deploy deferred: Walnut came into use while it built \(input in the web console or the Mac app, 0 min ago\)/m)
    await runnerGone(f)
  }, 120_000)

  it('nobody there: the shorter gap; someone who comes back while it builds gets the whole one, and the ready build waits for it (2026-12-24)', async () => {
    const f = fixture()
    stampNow(f)
    const use = path.join(f.root, 'in-use')
    fs.writeFileSync(use, 'idle')
    const first = git(f.repo, 'rev-parse', 'HEAD')
    const t0 = Math.floor(Date.now() / 1000)
    const c = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '40', WALNUT_DEPLOY_AWAY_GAP_SECS: '4', WALNUT_DEPLOY_IN_USE_GAP_SECS: '40', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '0', WALNUT_DEPLOY_IN_USE_TEST: use, STUB_SECS: '3' })
    await until(() => deploys(f).some((d) => d.kind === 'start'), 30_000, 'the build')
    expect(deploys(f).find((d) => d.kind === 'start')!.at).toBeLessThan(t0 + 30)
    fs.writeFileSync(use, 'input in the web console or the Mac app, 0 min ago')
    const r = await c.done
    expect(r.code, r.stderr).toBe(0)
    const all = deploys(f)
    expect(all.filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([first])
    expect(all.filter((d) => d.kind === 'stop').map((d) => d.sha)).toEqual([first])
    expect(all.find((d) => d.kind === 'stop')!.at).toBeGreaterThanOrEqual(t0 + 39)
    await runnerGone(f)
  }, 120_000)

  describe('someone works at the Mac production runs on (2026-12-28: 45 starts of the server in ten hours, each with a build on it)', () => {
    const knobs = { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_AWAY_GAP_SECS: '1', WALNUT_DEPLOY_IN_USE_GAP_SECS: '2', WALNUT_DEPLOY_IN_USE_FLOOR_SECS: '1', WALNUT_DEPLOY_IN_USE_SETTLE_SECS: '0', WALNUT_DEPLOY_MAC_USE_GAP_SECS: '900' }
    const at = (f: Fixture, secs: number) => { const p = path.join(f.root, 'mac-idle'); fs.writeFileSync(p, `${secs}\n`); return p }
    const runnerLog = (f: Fixture) => fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')

    it('what lands waits together for the hour, and goes at once when they have been away ten minutes', async () => {
      const f = fixture()
      stampNow(f)
      const idle = at(f, 5)
      const c = call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: idle })
      await until(() => fs.existsSync(path.join(f.queue, 'in-use')), 20_000, 'the in-use wait')
      const second = commit(f, 'second')
      const c2 = call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: idle })
      // The runner writes the time it holds to at each look: a look past the gaps of 1 and 2 s still holds to the 15 min.
      const nextAt = path.join(f.queue, 'next-at'), past = Date.now() + 3_000
      await until(() => fs.existsSync(nextAt) && fs.statSync(nextAt).mtimeMs > past, 30_000, 'a look of the runner past the shorter gaps')
      expect(Number(fs.readFileSync(nextAt, 'utf8'))).toBeGreaterThan(past / 1000 + 800)
      expect(deploys(f)).toEqual([])
      expect(runnerLog(f)).toMatch(/someone works at this Mac, 0 min ago.*at most one restart per 15 min/)
      at(f, 601)
      for (const r of [await c.done, await c2.done]) expect(r.code, r.stderr).toBe(0)
      expect(deploys(f).filter((d) => d.kind === 'stop').map((d) => d.sha)).toEqual([second])
      await runnerGone(f)
    }, 120_000)

    it('a key pressed again while the build of an idle Mac runs keeps the restart back', async () => {
      const f = fixture()
      stampNow(f)
      const idle = at(f, 601)
      const c = call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: idle, STUB_SECS: '3' })
      await until(() => deploys(f).some((d) => d.kind === 'start'), 30_000, 'the build')
      at(f, 1)
      await until(() => /came into use while/.test(runnerLog(f)), 30_000, 'the restart held back')
      expect(deploys(f).filter((d) => d.kind === 'stop')).toEqual([])
      at(f, 700)
      const r = await c.done
      expect(r.code, r.stderr).toBe(0)
      expect(deploys(f).filter((d) => d.kind === 'stop')).toHaveLength(1)
      await runnerGone(f)
    }, 120_000)

    it('one who was on the phone as the build began and then sits down at the Mac has the hour too', async () => {
      const f = fixture()
      stampNow(f)
      const idle = at(f, 700)
      const phone = path.join(f.root, 'in-use')
      fs.writeFileSync(phone, 'input in the phone app, 0 min ago')
      // The build starts inside the phone's gap of 20 s, and its stop would wait for that gap's end only.
      const c = call(f, { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '20', WALNUT_DEPLOY_PREBUILD_SECS: '20', WALNUT_DEPLOY_IN_USE_TEST: phone, WALNUT_DEPLOY_MAC_IDLE_TEST: idle })
      await until(() => deploys(f).some((d) => d.kind === 'start'), 30_000, 'the build')
      at(f, 1)
      await until(() => /came into use while/.test(runnerLog(f)), 40_000, 'the restart held back')
      expect(deploys(f).filter((d) => d.kind === 'stop')).toEqual([])
      at(f, 700); fs.writeFileSync(phone, 'idle')
      expect((await c.done).code).toBe(0)
      expect(deploys(f).filter((d) => d.kind === 'stop')).toHaveLength(1)
      await runnerGone(f)
    }, 120_000)

    it('a swap of the web app waits with the rest, and a fix the user waits for in a chat goes now', async () => {
      const { f, webCommit } = webFixture()
      stampNow(f)
      const web = webCommit('panel')
      const idle = at(f, 5)
      const c = call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: idle })
      await until(() => fs.existsSync(path.join(f.queue, 'in-use')), 20_000, 'the in-use wait')
      expect(deploys(f)).toEqual([])
      at(f, 601)
      expect((await c.done).code).toBe(0)
      expect(deploys(f).map((x) => `${x.kind} ${x.sha}`)).toEqual([`web ${web}`])
      expect(Number(fs.readFileSync(path.join(f.queue, 'last-swap'), 'utf8'))).toBeGreaterThan(0)
      await runnerGone(f)
      // The hour counts from that swap too; an asked-for fix does not wait for it.
      at(f, 5)
      fs.rmSync(path.join(f.tmp, 'open-walnut-dev-prod.last-success'), { force: true })
      fs.writeFileSync(path.join(f.repo, 'fix.txt'), 'fix\n')
      git(f.repo, 'add', 'fix.txt')
      git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: the list opens', '-m', 'Deploy-Urgent: asked m-123')
      const r = await call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: idle }).done
      expect(r.code, r.stderr).toBe(0)
      expect(deploys(f).filter((d) => d.kind === 'stop').map((d) => d.sha)).toEqual([git(f.repo, 'rev-parse', 'HEAD')])
      await runnerGone(f)
    }, 120_000)

    it('a fix the user waits for in a chat skips the hour, never the least time between two restarts, and takes what waits along', async () => {
      const f = fixture()
      const serves = (sha: string) => fs.writeFileSync(f.config, `{"build":{"commit":"${sha.slice(0, 9)}","dirty":false,"builtAt":"${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}"}}`)
      serves(git(f.repo, 'rev-parse', 'HEAD'))
      const waits = commit(f, 'waits')
      stampNow(f)
      const t0 = Math.floor(Date.now() / 1000)
      const env = { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '25', WALNUT_DEPLOY_PREBUILD_SECS: '5', WALNUT_DEPLOY_MAC_IDLE_TEST: at(f, 5) }
      const waiting = call(f, env)
      await until(() => fs.existsSync(path.join(f.queue, 'in-use')) && /at most one restart per 15 min/.test(runnerLog(f)), 20_000, 'the hour')
      fs.writeFileSync(path.join(f.repo, 'fix.txt'), 'fix\n')
      git(f.repo, 'add', 'fix.txt')
      git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: the list opens', '-m', 'Deploy-Urgent: asked m-7')
      const fix = git(f.repo, 'rev-parse', 'HEAD')
      for (const r of [await waiting.done, await call(f, env).done]) expect(r.code, r.stderr).toBe(0)
      const all = deploys(f)
      expect(all.filter((d) => d.kind === 'stop').map((d) => d.sha)).toEqual([fix])
      expect(all.find((d) => d.kind === 'stop')!.at).toBeGreaterThanOrEqual(t0 + 24)
      expect(git(f.repo, 'merge-base', '--is-ancestor', waits, fix)).toBe('')
      await runnerGone(f)
    }, 120_000)

    it('with nobody there the first deploy goes on the short gap, and the next ones keep the least time in use', async () => {
      const env = { ...knobs, WALNUT_DEPLOY_AWAY_NEXT_GAP_SECS: '25', WALNUT_DEPLOY_PREBUILD_SECS: '5' }
      const first = fixture(), later = fixture()
      const t0 = Math.floor(Date.now() / 1000)
      fs.writeFileSync(path.join(first.tmp, 'open-walnut-dev-prod.last-success'), String(t0 - 10)); stampNow(later)
      const runs = [call(first, { ...env, WALNUT_DEPLOY_MAC_IDLE_TEST: at(first, 602) }), call(later, { ...env, WALNUT_DEPLOY_MAC_IDLE_TEST: at(later, 5000) })]
      for (const r of await Promise.all(runs.map((c) => c.done))) expect(r.code, r.stderr).toBe(0)
      const stop = (f: Fixture) => deploys(f).find((d) => d.kind === 'stop')!.at
      expect(stop(first)).toBeLessThan(stop(later))
      expect(stop(later)).toBeGreaterThanOrEqual(t0 + 24)
      await runnerGone(first); await runnerGone(later)
    }, 120_000)

    it('while production answers, a broken: fix waits with the batch, and a second data: fix in the hour waits the least time in use', async () => {
      const env = { ...knobs, WALNUT_DEPLOY_IN_USE_GAP_SECS: '25', WALNUT_DEPLOY_PREBUILD_SECS: '5' }
      const urgent = (f: Fixture, why: string) => {
        fs.writeFileSync(f.config, `{"build":{"commit":"${git(f.repo, 'rev-parse', 'HEAD').slice(0, 9)}","dirty":false,"builtAt":"${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}"}}`)
        fs.writeFileSync(path.join(f.repo, 'fix.txt'), `${why}\n`)
        git(f.repo, 'add', 'fix.txt')
        git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: it shows', '-m', `Deploy-Urgent: ${why}`)
        stampNow(f)
      }
      const card = fixture(), rows = fixture()
      urgent(card, 'broken: a card shows the wrong count')
      const c = call(card, { ...env, WALNUT_DEPLOY_MAC_IDLE_TEST: at(card, 5) })
      await until(() => fs.existsSync(path.join(card.queue, 'in-use')) && /at most one restart per 15 min/.test(runnerLog(card)), 20_000, 'the hour')
      expect(deploys(card)).toEqual([])
      at(card, 601)
      expect((await c.done).code).toBe(0)
      await runnerGone(card)
      // The first one goes at once and is written down; the second keeps the least time from that restart.
      urgent(rows, 'data: the rows are kept')
      const first = await call(rows, { ...env, WALNUT_DEPLOY_MAC_IDLE_TEST: at(rows, 5) }).done
      expect(first.code, first.stderr).toBe(0)
      expect(Number(fs.readFileSync(path.join(rows.queue, 'last-urgent'), 'utf8'))).toBeGreaterThan(0)
      await runnerGone(rows)
      urgent(rows, 'data: the columns are kept')
      const t0 = Math.floor(Date.now() / 1000)
      const second = await call(rows, { ...env, WALNUT_DEPLOY_MAC_IDLE_TEST: at(rows, 5) }).done
      expect(second.code, second.stderr).toBe(0)
      expect(deploys(rows).filter((d) => d.kind === 'stop').at(-1)!.at).toBeGreaterThanOrEqual(t0 + 23)
      expect(runnerLog(rows)).not.toMatch(/the columns are kept\): the deploy does not wait/)
      await runnerGone(rows)
    }, 180_000)

    it('a fix for a broken production does not wait the hour when production answers nothing', async () => {
      const f = fixture()
      fs.mkdirSync(f.queue, { recursive: true })
      fs.writeFileSync(path.join(f.queue, 'last-served'), `${git(f.repo, 'rev-parse', 'HEAD')}\n`)
      fs.writeFileSync(path.join(f.repo, 'fix.txt'), 'fix\n')
      git(f.repo, 'add', 'fix.txt')
      git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'fix: it starts', '-m', 'Deploy-Urgent: broken: the server does not start')
      stampNow(f)
      fs.rmSync(f.config, { force: true })
      const r = await call(f, { ...knobs, WALNUT_DEPLOY_MAC_IDLE_TEST: at(f, 5) }).done
      expect(r.code, r.stderr).toBe(0)
      expect(runnerLog(f)).toMatch(/is urgent \(broken: the server does not start\)/)
      await runnerGone(f)
    }, 120_000)
  })

  it('takes the newest commit another machine has prepared, and the ones after it with the next deploy (2026-12-23)', async () => {
    const f = fixture()
    const tsc = path.join(f.root, 'tsc-done')
    const web = path.join(f.root, 'web-bundles')
    for (const d of [tsc, web]) fs.mkdirSync(d)
    const prepare = (sha: string) => {
      fs.writeFileSync(path.join(tsc, sha), '')
      fs.writeFileSync(path.join(web, `${git(f.repo, 'rev-parse', `${sha}^{tree}`)}.tgz`), '')
    }
    const env = { WALNUT_DEPLOY_MIN_GAP_SECS: '6', WALNUT_DEPLOY_ATTEMPT_GAP_SECS: '1', WALNUT_TSC_DONE_DIR: tsc, WALNUT_WEB_PREBUILT_DIR: web }
    const base = await call(f, env).done
    expect(base.code, base.stderr).toBe(0)
    const a = commit(f, 'a')
    const first = call(f, env)
    for (const end = Date.now() + 5_000; Date.now() < end && fs.readdirSync(path.join(f.queue, 'requests')).length === 0;) await new Promise((r) => setTimeout(r, 50))
    const b = commit(f, 'b')
    prepare(b)
    const c = commit(f, 'c')
    const last = call(f, env)
    for (const r of await Promise.all([first.done, last.done])) expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha).slice(1)).toEqual([b, c])
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(new RegExp(`${b.slice(0, 12)}, 1 behind it, has both and goes now`))
    await runnerGone(f)
    // One older than the commit that waited longest is no answer, nor is one with half of it.
    const ready = (head: string, served: string, oldest: string) => spawnSync('bash', ['-c', `source "${path.join(SCRIPTS, 'lib', 'deploy-queue.sh')}"; dq_ready ${head} ${served} ${oldest}`],
      { encoding: 'utf8', cwd: f.repo, env: { ...gitChildEnv(), SERVE_ROOT: f.repo, WALNUT_TSC_DONE_DIR: tsc, WALNUT_WEB_PREBUILT_DIR: web } }).stdout.trim()
    expect(ready(c, `${a}~1`, a)).toBe(b)
    expect(ready(c, a, c)).toBe('')
    // Its web app there as a part (web-prebuilt.sh): only while the whole build it is told from is.
    const treeOfB = git(f.repo, 'rev-parse', `${b}^{tree}`)
    fs.renameSync(path.join(web, `${treeOfB}.tgz`), path.join(web, `${treeOfB}.from.${'d'.repeat(40)}.part.tgz`))
    expect(ready(c, `${a}~1`, a)).toBe('')
    fs.writeFileSync(path.join(web, `${'d'.repeat(40)}.tgz`), '')
    expect(ready(c, `${a}~1`, a)).toBe(b)
    // A revert among what would wait goes now, so the newest commit does.
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'revert', '--no-edit', a)
    expect(ready(git(f.repo, 'rev-parse', 'HEAD'), `${a}~1`, a)).toBe('')
    git(f.repo, 'reset', '-q', '--hard', c)
    fs.rmSync(path.join(tsc, b))
    expect(ready(c, `${a}~1`, a)).toBe('')
  }, 60_000)

  it('a busy Mac holds the build of a commit that came long after the restart too, from the moment it came', async () => {
    // Builds may begin 12 s before a 20 s gap's end, so the stretch of 14 s holds one 6 s past its commit.
    const f = fixture()
    const t0 = Math.floor(Date.now() / 1000)
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '20', WALNUT_DEPLOY_PREBUILD_SECS: '12', WALNUT_DEPLOY_ATTEMPT_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '14', WALNUT_DEPLOY_LOAD_TEST: '9999' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 6)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(load 9999, over 4 per CPU\): the deploy waits/)
    await runnerGone(f)
  }, 60_000)

  it('tight memory stretches the gap like a busy load (2026-11-11: the web build of a deploy adds about 1.4 GB)', async () => {
    const f = fixture()
    stampNow(f)
    const t0 = Math.floor(Date.now() / 1000)
    const tight = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '3', WALNUT_DEPLOY_MEM_GAP_SECS: '12', WALNUT_DEPLOY_MEM_TEST: 'memory pressure level 4' }).done
    expect(tight.code, tight.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t0 + 12)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the Mac is busy \(memory pressure level 4\): the deploy waits/)
    expect(tight.stdout).toMatch(/Deploy queued: this Mac is busy \(memory pressure level 4\); the next deploy goes once it eases/)
    await runnerGone(f)
    // Tight memory waits its own gap, past a shorter load wait (above) and short of a longer one (2026-11-24: it never eased for hours).
    const g = fixture()
    stampNow(g)
    const t1 = Math.floor(Date.now() / 1000)
    const short = await call(g, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_BUSY_GAP_SECS: '120', WALNUT_DEPLOY_MEM_GAP_SECS: '8', WALNUT_DEPLOY_MEM_TEST: '200 MB of memory available' }).done
    expect(short.code, short.stderr).toBe(0)
    const at = deploys(g).filter((d) => d.kind === 'start')[0].at
    expect(at).toBeGreaterThanOrEqual(t1 + 8)
    expect(at).toBeLessThan(t1 + 60)
    await runnerGone(g)
  }, 120_000)

  it('only critical memory pressure holds a deploy; warn and a full swap hold nothing (2026-11-24)', () => {
    // The Mac sat at warn with its swap 96% used for hours: every deploy that waited for it to
    // ease waited its whole bound, then built at the same memory anyway.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-mem-'))
    const read = (level: string, swap: string) => {
      fs.writeFileSync(path.join(dir, 'sysctl'), `#!/bin/sh
case "$2" in
  kern.memorystatus_vm_pressure_level) echo ${level} ;;
  vm.swapusage) echo "total = ${swap}" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
      const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` }
      delete env.WALNUT_DEPLOY_MEM_TEST
      const r = spawnSync('bash', ['-c', `. "${SCRIPTS}/lib/deploy-queue.sh"; dq_busy_mem`], { env, encoding: 'utf8', timeout: 10_000 })
      expect(r.status, r.stderr).toBe(0)
      return r.stdout.trim()
    }
    try {
      expect(read('1', '23552.00M  used = 22602.19M  free = 949.81M')).toBe('')
      expect(read('2', '23552.00M  used = 22602.19M  free = 949.81M')).toBe('')
      expect(read('4', '23552.00M  used = 1000.00M  free = 22552.00M')).toBe('memory pressure level 4')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a nearly full data disk holds the deploy until there is room, at most its bound, and says why (2026-11-24 08:31Z)', async () => {
    // A deploy writes 4 to 5 GB while it builds; on a Mac with about 9.5 GB free it took the data
    // disk under Walnut's 5 GiB write line, and every write answered 507.
    const f = fixture()
    const free = path.join(f.root, 'free-gb')
    fs.writeFileSync(free, '07\n') // a leading zero is decimal, never octal
    const t0 = Math.floor(Date.now() / 1000)
    const held = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_FREE_GB_TEST: free, WALNUT_DEPLOY_DISK_POLL_SECS: '1', WALNUT_DEPLOY_DISK_HOLD_SECS: '600' })
    await until(() => fs.existsSync(path.join(f.queue, 'disk')), 20_000, 'the disk hold')
    // Room comes back only once the caller has said why it waits: the build starts after that.
    await until(() => held.out().includes('the data disk is nearly full'), 20_000, 'the caller told why it waits')
    const roomAt = Math.floor(Date.now() / 1000)
    fs.writeFileSync(free, '40\n')
    const r = await held.done
    expect(r.code, r.stderr).toBe(0)
    const starts = deploys(f).filter((d) => d.kind === 'start')
    expect(starts).toHaveLength(1)
    expect(starts[0].at).toBeGreaterThanOrEqual(Math.max(roomAt, t0))
    const log = fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')
    expect(log).toMatch(/the data disk is nearly full \(7\.0 GiB free, under 11 GiB\): the deploy waits for room, .* until .* at the latest/)
    expect(log.match(/the data disk is nearly full/g)).toHaveLength(1)
    expect(log).toMatch(/the data disk has room again: the deploy goes/)
    expect(r.stdout).toMatch(/Deploy queued: the data disk is nearly full \(7\.0 GiB free, under 11 GiB\) and a build would pause every Walnut write; the next deploy goes once there is room, at .* at the latest/)
    expect(fs.existsSync(path.join(f.queue, 'disk'))).toBe(false)
    await runnerGone(f)

    // A disk that stays low: the deploy goes at the bound, so a fix that frees room still ships.
    const g = fixture()
    const t1 = Math.floor(Date.now() / 1000)
    const bounded = await call(g, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_FREE_GB_TEST: '3', WALNUT_DEPLOY_DISK_POLL_SECS: '1', WALNUT_DEPLOY_DISK_HOLD_SECS: '5' }).done
    expect(bounded.code, bounded.stderr).toBe(0)
    expect(deploys(g).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t1 + 5)
    expect(fs.readFileSync(path.join(g.queue, 'runner.log'), 'utf8')).toMatch(/still nearly full \(3\.0 GiB free\) at the end of its 5s hold: the deploy goes/)
    await runnerGone(g)
  }, 120_000)

  it('a disk note an earlier runner left behind tells a caller nothing, and goes with the runner', async () => {
    const f = fixture()
    fs.mkdirSync(f.queue, { recursive: true })
    fs.writeFileSync(path.join(f.queue, 'disk'), '4.0 GiB free\n')
    // A runner killed outright leaves its next-at too; a new runner's gap rewrites next-at.
    fs.writeFileSync(path.join(f.queue, 'next-at'), String(Math.floor(Date.now() / 1000) + 60))
    stampNow(f)
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '3' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).not.toMatch(/nearly full/)
    await runnerGone(f)
    expect(fs.existsSync(path.join(f.queue, 'disk'))).toBe(false)
  }, 60_000)

  it('the disk reading: only when the build volume is the data disk, under the line or not; unreadable holds nothing', () => {
    const read = (env: Record<string, string>) => {
      const e: Record<string, string | undefined> = { ...process.env, TMPDIR: os.tmpdir(), WALNUT_DEPLOY_DATA_DIR_TEST: os.tmpdir(), ...env }
      if (!('WALNUT_DEPLOY_FREE_GB_TEST' in env)) delete e.WALNUT_DEPLOY_FREE_GB_TEST
      const r = spawnSync('bash', ['-c', `. "${SCRIPTS}/lib/deploy-queue.sh"; dq_low_disk`], { env: e as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 10_000 })
      expect(r.status, r.stderr).toBe(0)
      return r.stdout.trim()
    }
    // This machine's own volume, the build and the data on it: never under 0, always under a million.
    expect(read({ WALNUT_DEPLOY_MIN_FREE_GB: '0' })).toBe('')
    expect(read({ WALNUT_DEPLOY_MIN_FREE_GB: '999999' })).toMatch(/^\d+\.\d GiB free$/)
    // A data home that cannot be read: nothing to protect that we can see.
    expect(read({ WALNUT_DEPLOY_MIN_FREE_GB: '999999', WALNUT_DEPLOY_DATA_DIR_TEST: '/nonexistent/walnut-home' })).toBe('')
    // A build on another volume (a Linux /tmp on tmpfs) cannot fill the data disk.
    const df = (d: string) => spawnSync('df', ['-Pk', d], { encoding: 'utf8' }).stdout.split('\n')[1]?.split(/\s+/)[0]
    if (fs.existsSync('/dev/shm') && df('/dev/shm') && df('/dev/shm') !== df(os.tmpdir())) {
      expect(read({ WALNUT_DEPLOY_MIN_FREE_GB: '999999', TMPDIR: '/dev/shm' })).toBe('')
    }
    expect(read({ WALNUT_DEPLOY_FREE_GB_TEST: '10' })).toBe('10.0 GiB free')
    expect(read({ WALNUT_DEPLOY_FREE_GB_TEST: '11' })).toBe('')
    expect(read({ WALNUT_DEPLOY_FREE_GB_TEST: '09' })).toBe('9.0 GiB free')
    expect(read({ WALNUT_DEPLOY_FREE_GB_TEST: 'garbage' })).toBe('')
    expect(read({ WALNUT_DEPLOY_MIN_FREE_GB: 'x', WALNUT_DEPLOY_FREE_GB_TEST: '10' })).toBe('10.0 GiB free')
  })

  it('a move production runs holds the deploy until it ends, at most the hold; a dead or old marker holds nothing (2026-11-12)', async () => {
    // A move to a remote host takes 10 to 15 minutes; a deploy every 10 to 20 cut each one.
    const marker = (f: Fixture, task: string, pid: number, at = Math.floor(Date.now() / 1000)) => {
      const dir = path.join(f.root, 'home', 'local', 'running-switches')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, task), `${pid} ${at} ${task} 0123abcd move to cloud\n`)
      return path.join(dir, task)
    }
    // A live server's marker (this process stands in for it), removed when the move ends: once the
    // runner holds for it and the caller has said so, however long that takes on a busy machine.
    // The hold (ten minutes) outlasts the test, so only the move's end lets the deploy go.
    const f = fixture()
    const m = marker(f, 'mvtask-1', process.pid)
    const held = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_MOVE_HOLD_SECS: '600' })
    const runnerLog = () => { try { return fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8') } catch { return '' } }
    await until(() => /production runs a move \(task mvtask-1 \(move to cloud\)\): the deploy waits for it to end, until .* at the latest/.test(runnerLog())
      && /Deploy queued: production runs a move \(task mvtask-1 \(move to cloud\)\); the next deploy goes once it ends/.test(held.out()), Infinity, 'the deploy to hold for the move')
    const ended = Math.floor(Date.now() / 1000)
    fs.rmSync(m, { force: true })
    const r = await held.done
    expect(r.code, r.stderr).toBe(0)
    const s1 = deploys(f).filter((d) => d.kind === 'start')
    expect(s1).toHaveLength(1)
    expect(s1[0].at).toBeGreaterThanOrEqual(ended)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/the move ended .*: the deploy goes/)
    expect(fs.existsSync(path.join(f.queue, 'moving'))).toBe(false)
    await runnerGone(f)

    // A move that runs on past the hold: the deploy goes at the bound.
    const g = fixture()
    // The marker is stamped an hour ahead, so on a machine that starts the runner late it is never
    // "too old" (the age check would end the hold before the hold's own clock): only the 6 s hold ends it.
    marker(g, 'mvtask-2', process.pid, Math.floor(Date.now() / 1000) + 3_600)
    const t1 = Math.floor(Date.now() / 1000)
    const bounded = await call(g, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_MOVE_HOLD_SECS: '6' }).done
    expect(bounded.code, bounded.stderr).toBe(0)
    expect(deploys(g).filter((d) => d.kind === 'start')[0].at).toBeGreaterThanOrEqual(t1 + 6)
    // The hold ends at its bound, by the hold's clock (the marker is too young to age out first).
    expect(fs.readFileSync(path.join(g.queue, 'runner.log'), 'utf8')).toMatch(/still runs at the end of its 6s hold: the deploy goes/)
    await runnerGone(g)

    // The cap before the stop (2 s here) never bounds the build's wait for a move, and a dictation holds the stop alone.
    for (const task of ['mvtask-5', 'stt-take-5']) {
      const c = fixture()
      marker(c, task, process.pid, Math.floor(Date.now() / 1000) + 3_600)
      const r = await call(c, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_STOP_MAX_SECS: '2', WALNUT_DEPLOY_MOVE_HOLD_SECS: '6' }).done
      expect(r.code, r.stderr).toBe(0)
      const said = fs.readFileSync(path.join(c.queue, 'runner.log'), 'utf8')
      if (task === 'stt-take-5') expect(said).not.toMatch(/production runs a move/)
      else expect(said).toContain('still runs at the end of its 6s hold: the deploy goes')
      await runnerGone(c)
    }

    // A marker of a server no longer alive, and one older than the hold: no wait.
    const h = fixture()
    const gone = spawnSync('true').pid!
    marker(h, 'mvtask-3', gone)
    marker(h, 'mvtask-4', process.pid, Math.floor(Date.now() / 1000) - 3_600)
    // The hold (half an hour) outlasts the test: a deploy that waited on either marker would never end here.
    const free = await call(h, { WALNUT_DEPLOY_MIN_GAP_SECS: '1', WALNUT_DEPLOY_MOVE_HOLD_SECS: '1800' }).done
    expect(free.code, free.stderr).toBe(0)
    expect(deploys(h).filter((d) => d.kind === 'start')).toHaveLength(1)
    expect(fs.readFileSync(path.join(h.queue, 'runner.log'), 'utf8')).not.toMatch(/runs a move/)
    await runnerGone(h)
  }, 150_000)

  it('a commit that lands while a deploy runs goes with the next one, a gap after it', async () => {
    const f = fixture()
    const first = git(f.repo, 'rev-parse', 'HEAD')
    // The runner runs every deploy with the first caller's environment: the stub takes 8 s.
    const a = call(f, { STUB_SECS: '8' })
    await until(() => deploys(f).length > 0, 20_000, 'the first deploy to start')
    const second = commit(f, 'second')
    const b = call(f)
    const [ra, rb] = await Promise.all([a.done, b.done])
    expect(ra.code, ra.stderr).toBe(0)
    expect(rb.code, rb.stderr).toBe(0)
    expect(rb.stdout).toContain(`your commit ${second.slice(0, 12)} goes with the next one`)
    const d = deploys(f)
    expect(d.filter((x) => x.kind === 'start').map((x) => x.sha)).toEqual([first, second])
    const firstEnd = d.find((x) => x.kind === 'end' && x.sha === first)!.at
    expect(d.filter((x) => x.kind === 'start')[1].at).toBeGreaterThanOrEqual(firstEnd + GAP)
    await runnerGone(f)
  }, 60_000)

  it('a failed deploy fails every caller it carried, with its log, and nothing is called live', async () => {
    const f = fixture()
    fs.writeFileSync(f.fail, '')
    stampNow(f)
    // As above: the second caller files while the first waits in the gap, a gap with room for both
    // callers' start-up that stretches by the load (2026-12-03: a fixed 300 ms ahead of a 4 s gap,
    // and on a busy host the first deployed alone).
    const env = { WALNUT_DEPLOY_MIN_GAP_SECS: String(loadScaled(10)) }
    const a = call(f, env)
    await until(() => /Deploy queued: production restarted recently/.test(a.out()), loadScaled(20_000), 'the first caller to be queued in the gap')
    commit(f, 'second')
    const b = call(f, env)
    for (const r of await Promise.all([a.done, b.done])) {
      expect(r.code).toBe(1)
      expect(r.stderr).toMatch(/Deploy failed: the deploy of [0-9a-f]{12}, which includes your commit [0-9a-f]{12}, exited 7; nothing of it is live\. Log: /)
      expect(r.stderr).toContain('type-check failed in the stub')
      const log = /Log: (\S+)/.exec(r.stderr)![1]
      expect(fs.existsSync(log)).toBe(true)
    }
    expect(deploys(f).filter((d) => d.kind === 'start')).toHaveLength(1)
    await runnerGone(f)
  }, 60_000)

  it('a deploy that went live with a part of it failed says so to the caller, as the last line', async () => {
    const f = fixture()
    fs.writeFileSync(`${f.fail}.incomplete`, '')
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const r = await call(f).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain(`Deployed ${head.slice(0, 12)}: production serves it now.`)
    expect(r.stderr.trim().split('\n').at(-1)).toMatch(/^Deploy incomplete: the server runs the new build, but the walnut CLI in .* was NOT updated \(stub\)\.$/)
    await runnerGone(f)
  }, 60_000)

  it('a caller killed with its whole tree while it waits (a tool timeout) never cuts the deploy', async () => {
    const f = fixture()
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const a = call(f, { STUB_SECS: '3' })
    await until(() => deploys(f).length > 0, 20_000, 'the deploy to start')
    // As Claude Code ends a timed-out command: every process below it by parent pid, then it.
    const tree = treeOf(a.pid)
    expect(tree).not.toContain(runnerPid(f))
    for (const pid of [...tree, a.pid]) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    await a.done
    await until(() => deploys(f).some((d) => d.kind === 'end'), 20_000, 'the deploy to finish')
    expect(JSON.parse(fs.readFileSync(f.config, 'utf8')).build.commit).toBe(head.slice(0, 9))
    await runnerGone(f)
  }, 60_000)

  it('with a deploy ceiling, production goes to the ceiling commit, never past it, and a newer commit is held (2026-11-11: trunk landing)', async () => {
    const f = fixture()
    const tested = commit(f, 'tested')
    git(f.repo, 'update-ref', 'refs/walnut/deep-green', tested)
    git(f.repo, 'config', 'walnut.deployCeiling', 'refs/walnut/deep-green')
    const untested = commit(f, 'untested')
    const held = await call(f, {}, [untested]).done
    expect(held.code, held.stderr).toBe(4)
    expect(held.stderr).toContain(`now at ${tested.slice(0, 12)}), and ${untested.slice(0, 12)} is not in it yet`)
    // At once, with no runner, and a forced deploy keeps to it too.
    expect(fs.existsSync(path.join(f.queue, 'runner.lock'))).toBe(false)
    const forced = await call(f, { WALNUT_DEVPROD_FORCE: '1' }, [untested]).done
    expect(forced.code, forced.stderr).toBe(4)
    const live = await call(f, {}, [tested]).done
    expect(live.code, live.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([tested])
    await runnerGone(f)
    // A ceiling that names no commit holds every deploy (never lets an untested one through).
    const g = fixture()
    commit(g, 'top')
    git(g.repo, 'config', 'walnut.deployCeiling', 'refs/walnut/deep-green')
    const r = await call(g).done
    expect(r.code, r.stderr).toBe(4)
    expect(r.stderr).toContain('which names no commit')
    expect(deploys(g)).toEqual([])
    // Past the ceiling on purpose.
    const past = await call(g, { WALNUT_DEPLOY_PAST_CEILING: '1' }).done
    expect(past.code, past.stderr).toBe(0)
    await runnerGone(g)
  }, 90_000)

  it('a commit production already serves is answered at once, with no runner', async () => {
    const f = fixture()
    const head = git(f.repo, 'rev-parse', 'HEAD')
    fs.writeFileSync(f.config, JSON.stringify({ build: { commit: head.slice(0, 9), dirty: false } }))
    const r = await call(f).done
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/Deploy skipped: production already serves/)
    expect(fs.existsSync(path.join(f.queue, 'runner.lock'))).toBe(false)
    expect(deploys(f)).toEqual([])
  }, 30_000)

  it('a commit that changes nothing production runs is answered at once, with no runner and no restart; its record covers it and what it holds (2026-11-25)', async () => {
    const f = fixture()
    const head = git(f.repo, 'rev-parse', 'HEAD')
    fs.writeFileSync(f.config, JSON.stringify({ build: { commit: head.slice(0, 9), dirty: false, builtAt: '2026-11-25T00:00:00Z' } }))
    fs.mkdirSync(path.join(f.repo, 'tests'), { recursive: true })
    fs.writeFileSync(path.join(f.repo, 'tests', 'only.test.ts'), 'x\n')
    git(f.repo, 'add', '-A')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'tests only')
    const quiet = git(f.repo, 'rev-parse', 'HEAD')
    const r = await call(f).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/changes nothing production runs/)
    expect(fs.existsSync(path.join(f.queue, 'runner.lock'))).toBe(false)
    expect(deploys(f)).toEqual([])
    expect(fs.existsSync(path.join(f.queue, 'last-restart'))).toBe(false)
    // The queue's own reading of what production holds (dq_served) names the recorded commit, so a
    // runner's check after such a deploy, and a waiting caller of it, count it live.
    const read = (sha: string) => execFileSync('bash', ['-c', 'source scripts/lib/deploy-queue.sh; SERVE_ROOT="$PWD"; dq_runtime_same "$1"', 'x', sha],
      { cwd: f.repo, env: { ...gitChildEnv(), WALNUT_DEPLOY_QUEUE_DIR: f.queue }, encoding: 'utf8' }).trim()
    expect(read(head)).toBe(quiet)
    // A record whose commit does not hold what production serves (a rewritten history) is ignored.
    const other = commit(f, 'other')
    fs.appendFileSync(path.join(f.queue, 'runtime-same'), `${head} ${other}\n`)
    expect(read(other)).toBe(other)
    // Two deploys recording at once (two lands skipping outside the runner) both keep their line.
    const record = (a: string, b: string) => new Promise<number | null>((resolve) => spawn('bash', ['-c', 'source scripts/lib/deploy-queue.sh; SERVE_ROOT="$PWD"; dq_runtime_record "$1" "$2"', 'x', a, b],
      { cwd: f.repo, env: { ...gitChildEnv(), WALNUT_DEPLOY_QUEUE_DIR: f.queue } }).on('close', resolve))
    const fake = (i: number) => String(i).padStart(40, 'a')
    expect(await Promise.all(Array.from({ length: 12 }, (_, i) => record(fake(i), other)))).toEqual(Array(12).fill(0))
    const lines = fs.readFileSync(path.join(f.queue, 'runtime-same'), 'utf8').trim().split('\n')
    for (let i = 0; i < 12; i++) expect(lines).toContain(`${fake(i)} ${other}`)
    expect(fs.existsSync(path.join(f.queue, 'runtime-same.lock'))).toBe(false)
    // A later code commit deploys as ever.
    fs.writeFileSync(path.join(f.repo, 'code.ts'), 'y\n')
    git(f.repo, 'add', '-A')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'code')
    const code = git(f.repo, 'rev-parse', 'HEAD')
    const d = await call(f).done
    expect(d.code, d.stderr).toBe(0)
    expect(deploys(f).filter((x) => x.kind === 'start').map((x) => x.sha)).toEqual([code])
    await runnerGone(f)
  }, 60_000)

  // 2026-11-27: 22% of the deploys that restarted production changed only web/. Such a target is
  // swapped under the running server (scripts/deploy-web.sh), with none of a restart's waits.
  const WEB_STUB = `#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd -P)"
sha="$(git -C "$here" rev-parse HEAD)"
echo "web $sha $(date +%s)" >> "$STUB_DEPLOYS"
if [[ -f "$STUB_FAIL.web-refused" ]]; then echo "Web swap refused: the stub says no"; exit 75; fi
bundle="B\${sha:0:6}"
served="$(sed -n 's/.*"commit":"\\([0-9a-f]*\\)".*/\\1/p' "$STUB_CONFIG")"
printf '{"build":{"commit":"%s","dirty":false,"builtAt":"2026-11-27T00:00:00Z"},"webAssets":{"bundle":"%s","staticDir":"/x"}}' "$served" "$bundle" > "$STUB_CONFIG"
echo "$bundle" > "$here/.walnut-web-swap-bundle"
`
  const webFixture = () => {
    const f = fixture()
    fs.writeFileSync(path.join(f.repo, 'scripts', 'deploy-web.sh'), WEB_STUB)
    git(f.repo, 'add', '-A')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'web stub')
    const served = git(f.repo, 'rev-parse', 'HEAD')
    fs.writeFileSync(f.config, JSON.stringify({ build: { commit: served.slice(0, 9), dirty: false, builtAt: '2026-11-27T00:00:00Z' } }))
    const webCommit = (name: string) => {
      fs.mkdirSync(path.join(f.repo, 'web', 'src'), { recursive: true })
      fs.writeFileSync(path.join(f.repo, 'web', 'src', `${name}.tsx`), `${name}\n`)
      git(f.repo, 'add', '-A')
      git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', name)
      return git(f.repo, 'rev-parse', 'HEAD')
    }
    return { f, served, webCommit }
  }

  it('a commit that changes only the web app is swapped under the running server at once, inside the gap, with no restart (2026-11-27)', async () => {
    const { f, served, webCommit } = webFixture()
    stampNow(f)
    const web = webCommit('panel')
    // The gap is ten minutes, longer than the test may run: a swap that waited for it would never end here.
    const r = await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '600' }).done
    expect(r.code, r.stderr + r.stdout).toBe(0)
    expect(deploys(f).map((x) => `${x.kind} ${x.sha}`)).toEqual([`web ${web}`])
    await runnerGone(f)
    // No restart: the next restart's gap still counts from the last one.
    expect(fs.existsSync(path.join(f.queue, 'last-restart'))).toBe(false)
    const bundle = `B${web.slice(0, 6)}`
    expect(fs.readFileSync(path.join(f.queue, 'runtime-same'), 'utf8').trim().split('\n').pop()).toBe(`${web} ${served} ${bundle}`)
    const read = (sha: string, b: string) => execFileSync('bash', ['-c', 'source scripts/lib/deploy-queue.sh; SERVE_ROOT="$PWD"; dq_runtime_same "$1" "$2"', 'x', sha, b],
      { cwd: f.repo, env: { ...gitChildEnv(), WALNUT_DEPLOY_QUEUE_DIR: f.queue }, encoding: 'utf8' }).trim()
    // Live only while production serves that web bundle: one unpacked again from the file, or a
    // rollback to a copy of it, serves the file's own, and the commit is not live then.
    expect(read(served, bundle)).toBe(web)
    expect(read(served, 'Bother')).toBe(served)
    expect(read(served, '')).toBe(served)
    // Asked again: live already, nothing runs.
    const again = await call(f).done
    expect(again.stdout).toMatch(/Deploy skipped: production already serves/)
    // A test-only commit after it is no restart either, and keeps the bundle it was made with.
    fs.mkdirSync(path.join(f.repo, 'tests'), { recursive: true })
    fs.writeFileSync(path.join(f.repo, 'tests', 'a.test.ts'), 'a\n')
    git(f.repo, 'add', '-A')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'tests')
    const quiet = git(f.repo, 'rev-parse', 'HEAD')
    const q = await call(f).done
    expect(q.stdout).toMatch(/changes nothing production runs since [0-9a-f]{12} \(1 file/)
    expect(fs.readFileSync(path.join(f.queue, 'runtime-same'), 'utf8').trim().split('\n').pop()).toBe(`${quiet} ${served} ${bundle}`)
    // A second web commit swaps again, from the last one.
    const web2 = webCommit('list')
    expect((await call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '600' }).done).code).toBe(0)
    expect(deploys(f).map((x) => `${x.kind} ${x.sha}`)).toEqual([`web ${web}`, `web ${web2}`])
    await runnerGone(f)
  }, 90_000)

  it('a web app the server refuses to swap deploys with a restart, after the gap; a change beyond web/ restarts as ever', async () => {
    const { f, webCommit } = webFixture()
    fs.writeFileSync(`${f.fail}.web-refused`, '')
    stampNow(f)
    // Read before the deploy: the stub's own success writes the file again, a second or so after its stop.
    const last = stamp(f)
    const web = webCommit('panel')
    const r = await call(f).done
    expect(r.code, r.stderr + r.stdout).toBe(0)
    const seen = deploys(f)
    expect(seen.map((x) => `${x.kind} ${x.sha}`)).toEqual([`web ${web}`, `start ${web}`, `stop ${web}`, `end ${web}`])
    // The restart kept the gap after the last one.
    expect(seen.find((x) => x.kind === 'stop')!.at).toBeGreaterThanOrEqual(last + GAP)
    await runnerGone(f)
    expect(fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8')).toMatch(/could not be swapped under the running server \(Web swap refused: the stub says no\)/)
    // Web and server code in one commit: a restart, no swap.
    fs.rmSync(`${f.fail}.web-refused`)
    fs.writeFileSync(path.join(f.repo, 'web', 'src', 'both.tsx'), 'b\n')
    fs.writeFileSync(path.join(f.repo, 'server.ts'), 's\n')
    git(f.repo, 'add', '-A')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'both')
    const both = git(f.repo, 'rev-parse', 'HEAD')
    expect((await call(f).done).code).toBe(0)
    expect(deploys(f).filter((x) => x.sha === both).map((x) => x.kind)).toEqual(['start', 'stop', 'end'])
    await runnerGone(f)
  }, 90_000)

  it('what a deploy changes: tests and docs nothing, web/ alone the web app, anything else a restart', () => {
    const f = fixture()
    const base = git(f.repo, 'rev-parse', 'HEAD')
    const kind = (files: Record<string, string>) => {
      for (const [p, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(f.repo, p)), { recursive: true })
        fs.writeFileSync(path.join(f.repo, p), body)
      }
      git(f.repo, 'add', '-A')
      git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'k')
      const sha = git(f.repo, 'rev-parse', 'HEAD')
      const out = execFileSync('bash', ['-c', 'source scripts/lib/deploy-queue.sh; SERVE_ROOT="$PWD"; dq_change_kind "$1" "$2"', 'x', base, sha],
        { cwd: f.repo, env: gitChildEnv(), encoding: 'utf8' })
      git(f.repo, 'reset', '-q', '--hard', base)
      return out
    }
    expect(kind({ 'tests/a.test.ts': 'a', 'docs/b.md': 'b', 'web/src/AGENTS.md': 'c' })).toBe('none')
    expect(kind({ 'web/src/x.tsx': 'x', 'web/package.json': '{}', 'tests/a.test.ts': 'a' })).toBe('web')
    expect(kind({ 'web/src/x.tsx': 'x', 'src/y.ts': 'y' })).toBe('full')
    expect(kind({ 'web/src/x.tsx': 'x', 'package.json': '{"v":2}' })).toBe('full')
    expect(kind({ 'scripts/z.sh': 'z' })).toBe('full')
  })

  it('a forced deploy and a dry run go straight on, inside the gap', async () => {
    const f = fixture()
    stampNow(f)
    for (const env of [{ WALNUT_DEVPROD_FORCE: '1' }, { WALNUT_DEVPROD_DRY_RUN: '1' }]) {
      const startsAndEnds = () => deploys(f).filter((d) => d.kind !== 'stop').length
      const before = startsAndEnds()
      const r = await call(f, env).done
      expect(r.code, r.stderr).toBe(0)
      expect(startsAndEnds()).toBe(before + 2)
    }
    expect(fs.existsSync(path.join(f.queue, 'requests'))).toBe(false)
  }, 30_000)

  it('NO_WAIT files the request and returns; the runner deploys it after the gap', async () => {
    const f = fixture()
    stampNow(f)
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const r = await call(f, { WALNUT_DEPLOY_NO_WAIT: '1' }).done
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/Deploy queued: [0-9a-f]{12} goes out with the next deploy/)
    expect(deploys(f)).toEqual([])
    await until(() => deploys(f).some((d) => d.kind === 'end' && d.sha === head), 30_000, 'the queued deploy')
    await runnerGone(f)
  }, 60_000)

  it('a commit a rebase replaced is carried by its new copy, never deployed alone over a newer build', async () => {
    const f = fixture()
    const base = git(f.repo, 'rev-parse', 'HEAD')
    const x = commit(f, 'x')
    // Someone rebases: x's change lands again on top of another commit, under a new id.
    git(f.repo, 'reset', '-q', '--hard', base)
    commit(f, 'other')
    fs.writeFileSync(path.join(f.repo, 'x.txt'), 'x\n')
    git(f.repo, 'add', 'x.txt')
    git(f.repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'x')
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const r = await call(f, {}, [x]).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toContain(`Deployed: production serves ${head.slice(0, 12)}, which includes your commit ${x.slice(0, 12)}.`)
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([head])
    await runnerGone(f)
    // A commit whose change HEAD does not carry, older than what production serves: refused.
    git(f.repo, 'checkout', '-q', '-b', 'side', base)
    const side = commit(f, 'side')
    git(f.repo, 'checkout', '-q', 'main')
    const refused = await call(f, { WALNUT_DEPLOY_NO_GAP: '1' }, [side]).done
    expect(refused.code).toBe(1)
    expect(refused.stderr).toMatch(/Not deployed: your commit [0-9a-f]{12} is not on the checkout's HEAD/)
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([head])
    await runnerGone(f)
  }, 60_000)

  it('the runner takes none of a caller\'s deploy knobs, and the caller is told so', async () => {
    const f = fixture()
    const r = await call(f, { WALNUT_DEVPROD_SKIP_SMOKE: '1', STUB_SECS: '0' }).done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stderr).toContain('WALNUT_DEVPROD_SKIP_SMOKE does not apply to it')
    // The stub reports the runner's environment through the deploy log the queue kept.
    const logs = fs.readdirSync(path.join(f.queue, 'logs'))
    expect(logs).toHaveLength(1)
    await runnerGone(f)
  }, 60_000)

  it('two runners started at once deploy once', async () => {
    const f = fixture()
    const head = git(f.repo, 'rev-parse', 'HEAD')
    const a = call(f)
    const b = call(f)
    const [ra, rb] = await Promise.all([a.done, b.done])
    expect([ra.code, rb.code], ra.stderr + rb.stderr).toEqual([0, 0])
    expect(deploys(f).filter((d) => d.kind === 'start').map((d) => d.sha)).toEqual([head])
    await runnerGone(f)
  }, 60_000)

  it('a waiting runner starts again once its scripts changed, keeping the requests; not for a file that does not parse or load (2026-12-23: a runner two hours old kept the old gap)', async () => {
    const f = fixture()
    stampNow(f) // production just restarted
    const lib = path.join(f.repo, 'scripts', 'lib', 'deploy-queue.sh')
    const src = fs.readFileSync(lib, 'utf8')
    const write = (text: string) => { fs.writeFileSync(`${lib}.new`, text); fs.renameSync(`${lib}.new`, lib) }
    const log = () => { try { return fs.readFileSync(path.join(f.queue, 'runner.log'), 'utf8') } catch { return '' } }
    // Each round of the wait writes next-at anew.
    const round = () => { try { return fs.statSync(path.join(f.queue, 'next-at'), { bigint: true }).mtimeNs } catch { return 0n } }
    const nextRound = async () => { const was = round(); await until(() => round() > was, 60_000, 'the runner to turn') }
    // An hour's gap, longer than the test may run: only the changed script's gap lets the deploy go.
    const waits = call(f, { WALNUT_DEPLOY_MIN_GAP_SECS: '3600' })
    await until(() => round() > 0n, 60_000, 'the runner to wait')
    const pid = runnerPid(f)
    write(`${src}\ndq_half() {\n`)
    await nextRound()
    await nextRound()
    write(`${src}\necho "$A_NAME_NOBODY_SET" > /dev/null\n`) // parses, and fails as it loads
    await nextRound()
    await nextRound()
    expect(runnerPid(f)).toBe(pid)
    expect(log()).not.toMatch(/starts again/)
    write(`${src}\nDQ_GAP=1 DQ_GAP_WHOLE=1 DQ_AWAY_GAP=1 DQ_AWAY_NEXT=1\n`)
    const r = await waits.done
    expect(r.code, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/production serves it now/)
    expect(log()).toMatch(/runner \d+: the deploy scripts changed since it started; it starts again with them/)
    expect(log()).toMatch(/runner \d+ started \(gap 1s/)
    expect(deploys(f).filter((d) => d.kind === 'start')).toHaveLength(1)
    await runnerGone(f)
  }, 150_000)

  it('a runner lock left by a dead runner is taken over', async () => {
    const f = fixture()
    fs.mkdirSync(path.join(f.queue, 'runner.lock'), { recursive: true })
    // A pid that is not running: one past every pid of a finished child.
    const dead = spawn('true')
    await new Promise((r) => dead.on('close', r))
    fs.writeFileSync(path.join(f.queue, 'runner.lock', 'pid'), String(dead.pid))
    const r = await call(f).done
    expect(r.code, r.stderr).toBe(0)
    expect(deploys(f).filter((d) => d.kind === 'start')).toHaveLength(1)
    await runnerGone(f)
  }, 60_000)

  // 2026-12-23: every waiting deploy ran the whole look (ps, git, cat, date) each 3 s, for up to an hour.
  it('a waiting call starts no process but its sleep until something changes, then looks at once', () => {
    const q = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-wait-'))
    try {
      fs.mkdirSync(path.join(q, 'requests')); fs.mkdirSync(path.join(q, 'results')); fs.mkdirSync(path.join(q, 'runner.lock'))
      fs.writeFileSync(path.join(q, 'requests', 'r1'), 'sha\n')
      fs.writeFileSync(path.join(q, 'next-at'), '1\n')
      const runner = path.join(q, 'runner.lock', 'pid')
      fs.writeFileSync(runner, `${process.pid}\n`)
      // No program can run: PATH is empty, and `sleep` is a function that counts its calls and moves the
      // shell's clock. $1 is what happens during the 4th sleep.
      const wait = (during: string, most = 600) => spawnSync('/bin/bash', ['-c', `source "$LIB"
PATH=/nonexistent
n=0
sleep() { n=$((n + 1)); SECONDS=$((SECONDS + $1)); if (( n == 4 )); then ${during}; fi; }
dq_state "$Q"
dq_wait_change "$Q" r1 ${most}
echo "looks $n"`], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir(), LIB: path.join(SCRIPTS, 'lib', 'deploy-queue.sh'), Q: q } })
      const nothing = wait(':')
      expect(nothing.stderr).toBe('')
      expect(nothing.stdout).toBe('looks 26\n') // every 3 s for a minute, then every 10 s; the full look after 120 s
      expect(wait(':', 6).stdout).toBe('looks 2\n') // the call's own deadline comes first
      expect(wait('echo 2 > "$Q/next-at"').stdout).toBe('looks 4\n')
      expect(wait('echo "sha 1 log" > "$Q/current"').stdout).toBe('looks 4\n')
      expect(wait('echo "a key 9 s ago" > "$Q/in-use"').stdout).toBe('looks 4\n')
      // The runner writes the reason again at each of its looks: no news to a waiting call.
      expect(wait('echo "a key 8 s ago" > "$Q/in-use"').stdout).toBe('looks 26\n')
      fs.rmSync(path.join(q, 'in-use'))
      expect(wait('echo "ok sha - 0" > "$Q/results/r1"').stdout).toBe('looks 4\n')
      // No runner alive: the full look comes at once and starts one.
      const dead = spawnSync('true')
      fs.writeFileSync(runner, `${dead.pid}\n`)
      expect(wait(':').stdout).toBe('looks 1\n')
      fs.rmSync(runner)
      expect(wait(':').stdout).toBe('looks 1\n')
      // The wait of dq_request is this one: a bare sleep there would bring the full look back.
      const lib = fs.readFileSync(path.join(SCRIPTS, 'lib', 'deploy-queue.sh'), 'utf8')
      const request = lib.slice(lib.indexOf('\ndq_request() {'))
      expect(request).toContain('dq_wait_change "$q" "$id"')
      expect(request).not.toMatch(/^\s*sleep /m)
      // What the empty PATH cannot catch (a subshell, a pipe, a full path, a program whose error is hidden).
      const looks = lib.slice(lib.indexOf('\ndq_state() {'), lib.indexOf('\n# Files SHA, makes sure')).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
      expect(looks).toContain('dq_wait_change() {')
      expect(looks).not.toMatch(/\$\((?!\()|`|\s\|\s|<<<|\/bin\/|\b(ps|cat|date|git|stat|sed|awk|grep|cut|tr|head|tail|jq|pgrep|dq_(?!state|wait_change)\w+)\b/)
    } finally { fs.rmSync(q, { recursive: true, force: true }) }
  })
})
