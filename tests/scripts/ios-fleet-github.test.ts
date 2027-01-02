/**
 * The GitHub half of the iOS fleet (2026-12-07, the Walnut VP: a task whose simulator run the
 * Macs' gate held back for an hour goes to a GitHub macOS runner; only commits GitHub's main
 * holds run there):
 *   - ios-native/tests/fleet/github-run.sh, run for real against a fake `gh`: what it dispatches,
 *     how it finds and follows the run, what it brings back, how it fails;
 *   - .github/workflows/ios-fleet.yml: started by hand only, its inputs only through the
 *     environment, only a commit of main, the fleet's own scripts from main's head;
 *   - ios-native/tests/fleet/screen-out.py: what of a run's out/ may go public as its artifact.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ownGroups } from '../helpers/own-process-group.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { guardedPath } from '../setup/exec-guard.js'

const ROOT = path.resolve(__dirname, '../..')
const GH_RUN = path.join(ROOT, 'ios-native/tests/fleet/github-run.sh')
const SCREEN = path.join(ROOT, 'ios-native/tests/fleet/screen-out.py')
const WORKFLOW = path.join(ROOT, '.github/workflows/ios-fleet.yml')
const SHA = 'a'.repeat(39) + 'b'
/** The key at the end of a run's name, as github-run.sh makes it: what the run tests. */
function key(args: string[], o: { mode?: string; video?: boolean; stub?: boolean; server?: string; runner?: string } = {}) {
  const lines = [SHA, o.mode || 'unit', JSON.stringify(args).replace(/","/g, '", "'), String(!!o.video), String(!!o.stub), o.server || '', o.runner || 'macos-26', os.hostname()]
  return createHash('sha1').update(lines.join('\n') + '\n').digest('hex').slice(0, 10)
}
let dir = ''
let runDir = ''

interface Gh {
  /** gh holds no sign-in. */
  signedOut?: boolean
  /** The dispatch is refused. */
  dispatchFails?: boolean
  /** `gh run list` shows the dispatched run from this look on (0: the first). */
  listAfter?: number
  /** It never shows it. */
  neverListed?: boolean
  /** It shows it by the workflow's bare name (waiting for a runner), beside an old run that has it too. */
  queuedBare?: boolean
  /** What each `gh run view` answers in turn (the last one repeats); idle: its job never started a step (no runner). */
  views?: { status: string; conclusion?: string; step?: string; idle?: boolean }[]
  /** What each list of the workflow's runs (`gh api .../runs`) says of run 7 in turn (the last one repeats); left out: no answer. */
  listed?: string[]
  /** The jobs of run 7 are over, whatever the list still says of it. */
  jobsOver?: boolean
  /** The run left no artifact. */
  noArtifact?: boolean
  /** The artifact's result.json (null: none). */
  result?: Record<string, unknown> | null
  /** What a look for a run of the same tests (a list asking for status) answers. */
  twins?: Record<string, unknown>[]
}

/** A fake `gh` that answers from gh.json and logs each call's arguments to gh-calls.jsonl. */
function fakeGh(sc: Gh = {}): string {
  fs.writeFileSync(path.join(dir, 'gh.json'), JSON.stringify(sc))
  const gh = path.join(dir, 'bin', 'gh')
  fs.mkdirSync(path.dirname(gh), { recursive: true })
  // Put in place whole: a call of the one before may still be starting, and its file is then busy.
  fs.writeFileSync(`${gh}.new`, `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const dir = ${JSON.stringify(dir)}
const sc = JSON.parse(fs.readFileSync(path.join(dir, 'gh.json'), 'utf8'))
const a = process.argv.slice(2)
fs.appendFileSync(path.join(dir, 'gh-calls.jsonl'), JSON.stringify(a) + '\\n')
const turn = (name) => { const f = path.join(dir, 'turn-' + name); const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0; fs.writeFileSync(f, String(n + 1)); return n }
const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0) }
if (a[0] === 'auth') process.exit(sc.signedOut ? 1 : 0)
if (a[0] === 'workflow' && a[1] === 'run') {
  if (sc.dispatchFails) { process.stderr.write('HTTP 422: Workflow does not have workflow_dispatch trigger\\n'); process.exit(1) }
  const f = a.find((x) => x.startsWith('name='))
  fs.appendFileSync(path.join(dir, 'dispatched-names'), (f ? f.slice(5) : '') + '\\n')
  process.stderr.write('Created workflow_dispatch event for ios-fleet.yml at main\\n'); process.exit(0)
}
// A look for a run GitHub already holds of the same tests (it asks for the runs' status).
if (a[0] === 'run' && a[1] === 'list' && a.some((x) => x.includes('status'))) out(sc.twins || [])
if (a[0] === 'run' && a[1] === 'list') {
  const n = turn('list')
  // Every run dispatched so far stays listed, newest first, as GitHub lists them.
  const names = fs.existsSync(path.join(dir, 'dispatched-names')) ? fs.readFileSync(path.join(dir, 'dispatched-names'), 'utf8').split('\\n').filter(Boolean).reverse() : []
  const ours = !sc.neverListed && n >= (sc.listAfter || 0) ? names.map((name, i) => ({ databaseId: i === names.length - 1 ? 7 : 9, displayTitle: 'iOS fleet run ' + name })) : []
  if (sc.queuedBare) out([{ databaseId: 5, displayTitle: 'iOS fleet run', createdAt: '2020-01-01T00:00:00Z' },
    { databaseId: 8, displayTitle: 'iOS fleet run', createdAt: '2099-01-01T00:00:00Z' }])
  out([{ databaseId: 6, displayTitle: 'iOS fleet run another-task-run' }, ...ours])
}
if (a[0] === 'api' && /[/]runs[/]7[/]jobs/.test(a[1])) {
  const st = sc.jobsOver ? 'completed' : 'in_progress'
  const jobs = JSON.stringify({ jobs: [{ status: st, conclusion: sc.jobsOver ? 'cancelled' : null, steps: [{ name: 'Set up job', status: 'completed' }, { name: 'Run', status: st }] }] })
  const jq = a.indexOf('--jq')
  process.stdout.write(jq < 0 ? jobs : require('child_process').execFileSync('jq', ['-c', a[jq + 1]], { input: jobs })); process.exit(0)
}
if (a[0] === 'api' && sc.listed) { process.stdout.write('6 completed\\n7 ' + sc.listed[Math.min(turn('listed'), sc.listed.length - 1)] + '\\n'); process.exit(0) }
if (a[0] === 'run' && a[1] === 'view') {
  if (a.includes('displayTitle')) sc.views = [{ status: 'queued' }]
  const seq = sc.views || [{ status: 'queued' }, { status: 'in_progress', step: 'Run' }, { status: 'in_progress', step: 'Run' }, { status: 'completed', conclusion: 'success' }]
  const v = seq[Math.min(a.includes('displayTitle') ? 0 : turn('view'), seq.length - 1)]
  // A job that got no runner, as GitHub answered for run 51386762849: the run failed, its job was cancelled, no step.
  const job = v.idle ? { status: 'completed', conclusion: 'cancelled', steps: [] }
    : { status: v.status, conclusion: v.conclusion || '', steps: [{ name: 'Set up job', status: 'completed' }, ...(v.step ? [{ name: v.step, status: 'in_progress' }] : [])] }
  const names = fs.existsSync(path.join(dir, 'dispatched-names')) ? fs.readFileSync(path.join(dir, 'dispatched-names'), 'utf8').split('\\n').filter(Boolean) : []
  const twin = (sc.twins || []).find((t) => String(t.databaseId) === a[2])
  const displayTitle = twin ? twin.displayTitle : 'iOS fleet run ' + (a[2] === '9' ? names[names.length - 1] : names[0])
  out({ status: v.status, conclusion: v.conclusion || '', displayTitle, jobs: [job] })
}
if (a[0] === 'run' && a[1] === 'download') {
  if (sc.noArtifact) { process.stderr.write('no artifact matches any of the names or patterns provided\\n'); process.exit(1) }
  const d = a[a.indexOf('-D') + 1]
  fs.mkdirSync(path.join(d, 'out'), { recursive: true })
  fs.writeFileSync(path.join(d, 'out/summary.json'), JSON.stringify({ result: 'Passed', passedTests: 3, failedTests: 0, totalTestCount: 3 }))
  fs.writeFileSync(path.join(d, 'out/run.mp4'), 'mp4')
  const r = sc.result === undefined ? { exit: 0, state: 'passed', udid: 'U', xcode: '26.0', runtime: 'iOS 26.0', passed: 3, failed: 0, skipped: 0, xcodeSecs: 300 } : sc.result
  if (r) fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify(r) + '\\n')
  process.exit(0)
}
if (a[0] === 'run' && a[1] === 'cancel') process.exit(0)
process.stderr.write('fake gh: unknown call ' + a.join(' ')); process.exit(2)
`, { mode: 0o755 })
  fs.renameSync(`${gh}.new`, gh)
  return gh
}

const ghEnv = (gh: string, env: Record<string, string> = {}) => ({
  HOME: dir, TMPDIR: dir, PATH: guardedPath([path.dirname(gh)], process.env.PATH ?? '/usr/bin:/bin'), GH: gh,
  IOS_FLEET_GITHUB_REPO: 'o/r', IOS_FLEET_GH_POLL_SECS: '0', IOS_FLEET_GH_FIND_POLL_SECS: '0',
  IOS_FLEET_GH_ADOPT_SECS: '0', // a stopped run waiting for a runner is cancelled at once, except where a test says
  IOS_FLEET_GH_ADOPT_POLL_SECS: '0.2',
  IOS_FLEET_GH_SECOND_AFTER: '120', // one run at a time, except where a test is about both
  ...env,
})

function ghRun(args: string[], gh: string, env: Record<string, string> = {}) {
  const r = spawnSync('bash', [GH_RUN, runDir, ...args], { encoding: 'utf8', env: ghEnv(gh, env) })
  const calls = fs.existsSync(path.join(dir, 'gh-calls.jsonl'))
    ? fs.readFileSync(path.join(dir, 'gh-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
    : []
  const line = r.stdout.trim().split('\n').filter((l) => l.startsWith('FLEET_RESULT ')).at(-1)
  const result = line ? JSON.parse(line.slice('FLEET_RESULT '.length)) as Record<string, unknown> : undefined
  return { ...r, calls, result }
}

const listTgz = (f: string) => spawnSync('tar', ['-tzf', f], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map((l) => l.replace(/\/$/, '')).sort()

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-fleet-gh-')))
  // As ios-fleet-test.sh makes it on the gh host: <task dir>/ios-fleet/<UTC time>-<pid>.
  runDir = path.join(dir, '.local/state/open-walnut/tasks/task-1/ios-fleet/20261207T170000Z-123')
  fs.mkdirSync(runDir, { recursive: true })
})
afterEach(async () => {
  fs.rmSync(dir, { recursive: true, force: true })
  await new Promise((r) => setTimeout(r, 0))
})

describe('github-run.sh', () => {
  it('dispatches ios-fleet.yml at the commit, finds the run by its name, follows it and brings the screened results back', () => {
    const r = ghRun([SHA, 'ui', '--video', '--server', 'drawing', '--', '-only-testing:WalnutUITests/PluginAppsRealServerUITests', 'two words'], fakeGh({ listAfter: 1 }))
    expect(r.status, r.stderr).toBe(0)
    const dispatch = r.calls.find((c) => c[0] === 'workflow')!
    expect(dispatch).toEqual(['workflow', 'run', 'ios-fleet.yml', '-R', 'o/r', '--ref', 'main',
      '-f', `sha=${SHA}`, '-f', 'mode=ui', '-f', 'args=["-only-testing:WalnutUITests/PluginAppsRealServerUITests", "two words"]',
      '-f', 'video=true', '-f', 'stub=false', '-f', 'server=drawing',
      '-f', `name=task-1-20261207T170000Z-123-k${key(['-only-testing:WalnutUITests/PluginAppsRealServerUITests', 'two words'], { mode: 'ui', video: true, server: 'drawing' })}`])
    // The run is the one with its own name (another run of the workflow is listed first), found on the second look.
    expect(r.calls.filter((c) => c[0] === 'run' && c[1] === 'list' && !c.some((x) => x.includes('status')))).toHaveLength(2)
    expect(r.calls.filter((c) => c[0] === 'run' && c[1] === 'view').every((c) => c[2] === '7')).toBe(true)
    expect(r.stderr).toContain('github-run: run https://github.com/o/r/actions/runs/7')
    // Each state once, however often it was read.
    expect(r.stderr.match(/github-run: in_progress: Run\n/g)).toHaveLength(1)
    expect(r.stderr).toContain('github-run: queued\n')
    expect(r.stderr).toContain('github-run: completed (success)\n')
    expect(r.calls.find((c) => c[1] === 'download')).toEqual(['run', 'download', '7', '-R', 'o/r', '-n', 'ios-fleet-out', '-D', path.join(runDir, 'art')])
    // The result line as remote-run.sh's, with where it ran.
    expect(r.result).toMatchObject({ exit: 0, state: 'passed', out: path.join(runDir, 'out.tgz'), udid: 'U', xcode: '26.0', runtime: 'iOS 26.0',
      place: '', where: 'github', url: 'https://github.com/o/r/actions/runs/7', passed: 3, failed: 0, skipped: 0, xcodeSecs: 300 })
    expect(Number(r.result!.bytes)).toBeGreaterThan(0)
    expect(listTgz(path.join(runDir, 'out.tgz'))).toEqual(['out', 'out/run.mp4', 'out/summary.json'])
    expect(fs.existsSync(path.join(runDir, 'art'))).toBe(false)
    expect(r.calls.some((c) => c[1] === 'cancel')).toBe(false)
  })

  it('a run in line is read from the one list every caller here shares, a running one by its jobs alone, and one that ended is asked for itself', () => {
    const looks = (r: ReturnType<typeof ghRun>) => r.calls.filter((c) => c[1] === 'view' && c.some((x) => x.includes('jobs'))).length
    const asked = (r: ReturnType<typeof ghRun>, what: string) => r.calls.filter((c) => c[0] === 'api' && c[1].includes(what)).length
    const views = [{ status: 'completed', conclusion: 'success' }]
    const each = ghRun([SHA, 'unit'], fakeGh({ listed: ['queued', 'queued', 'in_progress', 'in_progress', 'completed'], views }), { IOS_FLEET_GH_LIST_SECS: '0' })
    expect(each.status, each.stderr).toBe(0)
    expect(each.stderr).toContain('github-run: queued\n')
    expect(each.stderr).toContain('github-run: in_progress: Run\n')
    expect({ lists: asked(each, '/workflows/'), jobs: asked(each, '/jobs'), views: looks(each) }).toEqual({ lists: 5, jobs: 2, views: 1 })
    // A list young enough serves the next look, another caller's too.
    fs.rmSync(path.join(dir, 'gh-calls.jsonl')); fs.rmSync(path.join(dir, 'turn-view'))
    const shared = ghRun([SHA, 'unit'], fakeGh({ listed: ['queued'], views }), { IOS_FLEET_GH_LIST_SECS: '600' })
    expect(shared.status, shared.stderr).toBe(0)
    expect(asked(shared, '/workflows/')).toBe(0)
  })

  it('a run whose jobs are over while the list still calls it running is asked for itself: a cancelled one is never taken for one that runs', () => {
    const r = ghRun([SHA, 'unit'], fakeGh({ listed: ['in_progress'], jobsOver: true, views: [{ status: 'completed', conclusion: 'cancelled' }] }), { IOS_FLEET_GH_LIST_SECS: '0' })
    expect(r.stderr).toContain('github-run: completed (cancelled)')
    expect(r.stderr).not.toContain('github-run: in_progress')
  })

  it('finds a run still waiting for a runner, which GitHub lists by the bare workflow name, by when it was made', () => {
    const r = ghRun([SHA, 'unit'], fakeGh({ queuedBare: true }), { IOS_FLEET_GH_FIND_SECS: '5' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('github-run: run https://github.com/o/r/actions/runs/8')
    expect(r.calls.filter((c) => c[0] === 'run' && c[1] === 'view').every((c) => c[2] === '8')).toBe(true)
  })

  it("passes the tests' own failure on, and reads a run that left no result of its own by its conclusion", () => {
    const failed = ghRun([SHA, 'unit'], fakeGh({ result: { exit: 65, state: 'failed', passed: 2, failed: 1 } }))
    expect(failed.status).toBe(65)
    expect(failed.result).toMatchObject({ exit: 65, state: 'failed', failed: 1, where: 'github' })
    expect(failed.calls.find((c) => c[0] === 'workflow')).toContain('args=[]')
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const none = ghRun([SHA, 'build'], fakeGh({ result: null, views: [{ status: 'completed', conclusion: 'failure' }] }))
    expect(none.status).toBe(1)
    expect(none.stderr).toContain('the run left no result line of its own; read as failure')
    expect(none.result).toMatchObject({ exit: 1, state: 'failed', url: 'https://github.com/o/r/actions/runs/7', ended: true })
  })

  it('fails with the address and the way to fetch it when the run left no artifact or outlasts its time', () => {
    const lost = ghRun([SHA, 'unit'], fakeGh({ noArtifact: true }))
    expect(lost.status).toBe(1)
    expect(lost.stderr).toContain('the run ended (success) with no results to fetch: https://github.com/o/r/actions/runs/7')
    expect(lost.result).toMatchObject({ exit: 1, state: 'failed', bytes: 0 })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const long = ghRun([SHA, 'unit'], fakeGh({ views: [{ status: 'in_progress', step: 'Run' }] }), { IOS_FLEET_GH_MAX_SECS: '0' })
    expect(long.status).toBe(1)
    // Not over yet: its caller has not heard how it went, so the run's mail must still reach it.
    expect(long.result).toMatchObject({ ended: false })
    expect(long.stderr).toContain('it goes on at https://github.com/o/r/actions/runs/7')
    expect(long.stderr).toContain('gh run download 7 -R o/r -n ios-fleet-out')
    // Still running: never cancelled for being slow.
    expect(long.calls.some((c) => c[1] === 'cancel')).toBe(false)
    // Run 7 goes on, so this host would follow it next time (its record): a fresh host's view from here.
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names' || f === '.cache') fs.rmSync(path.join(dir, f), { recursive: true })
    const unseen = ghRun([SHA, 'unit'], fakeGh({ neverListed: true }), { IOS_FLEET_GH_FIND_SECS: '0' })
    expect(unseen.status).toBe(1)
    expect(unseen.stderr).toContain(`GitHub listed no run named "iOS fleet run task-1-20261207T170000Z-123-k${key([])}" in 0 s after the dispatch; a run of that name is cancelled if one shows up`)
    const refused = ghRun([SHA, 'unit'], fakeGh({ dispatchFails: true }))
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('HTTP 422')
    expect(refused.stderr).toContain('GitHub did not take the dispatch of ios-fleet.yml')
  })

  it('a run GitHub gives no macos-26 runner goes to xcode-27 at once, under a name of its own', () => {
    // 2026-12-23: "The job was not acquired by Runner of type hosted"; GitHub fails the job after 15 to 35 min, no step run.
    const r = ghRun([SHA, 'unit'], fakeGh({ views: [{ status: 'queued' }, { status: 'completed', conclusion: 'failure', idle: true },
      { status: 'queued' }, { status: 'in_progress', step: 'Run' }, { status: 'completed', conclusion: 'success' }] }))
    expect(r.status, r.stderr).toBe(0)
    const dispatches = r.calls.filter((c) => c[0] === 'workflow')
    expect(dispatches).toHaveLength(2)
    // The first names no runner, so a workflow older than the runner input still takes it.
    expect(dispatches[0]!.some((x) => x.startsWith('runner='))).toBe(false)
    expect(dispatches[1]).toContain('runner=xcode-27')
    expect(dispatches[1]).toContain(`name=task-1-20261207T170000Z-123-k${key([], { runner: 'xcode-27' })}`)
    expect(r.stderr).toContain('GitHub gave the macos-26 run no runner: its job never started')
    expect(r.calls.filter((c) => c[1] === 'download')).toEqual([['run', 'download', '9', '-R', 'o/r', '-n', 'ios-fleet-out', '-D', path.join(runDir, 'art')]])
    expect(r.result).toMatchObject({ exit: 0, state: 'passed', url: 'https://github.com/o/r/actions/runs/9', runner: 'xcode-27' })
    expect(r.calls.some((c) => c[1] === 'cancel')).toBe(false)
  })

  it('follows a run of the same tests already on xcode-27, instead of a new one at the back of the macos-26 line', () => {
    const twin = { databaseId: 11, displayTitle: `iOS fleet run other-task-20261207T160000Z-9-k${key([], { runner: 'xcode-27' })}`, status: 'in_progress', createdAt: '2026-12-07T16:10:00Z' }
    const r = ghRun([SHA, 'unit'], fakeGh({ twins: [twin] }))
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.some((c) => c[0] === 'workflow')).toBe(false)
    expect(r.result).toMatchObject({ url: 'https://github.com/o/r/actions/runs/11', runner: 'xcode-27' })
    expect(fs.readFileSync(path.join(dir, '.cache/ios-fleet-gh/follow', `key-${key([], { runner: 'xcode-27' })}`), 'utf8').trim()).toBe('11')
  })

  /**
   * A GitHub that holds many runs, 100, 101..., each listed under the bare workflow name, as it lists
   * one in line. A runner's runs are in the state its file names (setRunner): queued, none (no runner:
   * the run fails with no step run), running or done. A cancelled run is over. A dispatch prints the
   * run's address, as gh 2.87 and later do, unless `noId`. While `cancel-fails` exists, no cancel is
   * taken; once `named` exists, runs are listed by their names; while `slow-answer` does, a dispatch is
   * taken at once and answered 5 s later.
   */
  function raceGh(o: { noId?: boolean } = {}) {
    const gh = fakeGh()
    const groups = ownGroups(dir)
    fs.writeFileSync(gh, `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const dir = ${JSON.stringify(dir)}, has = (f) => fs.existsSync(path.join(dir, f)), read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trim(), a = process.argv.slice(2)
fs.appendFileSync(path.join(dir, 'gh-calls.jsonl'), JSON.stringify(a) + '\\n')
const runs = () => (has('runs') ? read('runs').split('\\n') : []).map((l, i) => ({ databaseId: 100 + i, runner: l.split(' ')[0], createdAt: l.split(' ')[1], title: 'iOS fleet run' + (has('named') ? ' ' + l.split(' ')[2] : '') }))
const STATES = { queued: ['queued', ''], none: ['completed', 'failure'], starting: ['in_progress', ''], running: ['in_progress', ''], done: ['completed', 'success'] }
const named = (r) => has('state-' + r.runner) ? read('state-' + r.runner) : 'queued'
const state = (r) => {
  if (has('gone-' + r.databaseId)) return ['completed', 'cancelled']
  // A run GitHub gave up on stays failed, whatever its runner does next.
  if (named(r) === 'none') fs.writeFileSync(path.join(dir, 'spent-' + r.databaseId), '')
  return has('spent-' + r.databaseId) ? STATES.none : STATES[named(r)]
}
if (a[0] === 'workflow') {
  const f = a.find((x) => x.startsWith('runner='))
  // GitHub takes 2 s over the second dispatch, so the other caller looks for a run before it is there.
  if (f) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000)
  fs.appendFileSync(path.join(dir, 'runs'), (f ? f.slice(7) : 'macos-26') + ' ' + new Date().toISOString().slice(0, 19) + 'Z ' + a.find((x) => x.startsWith('name=')).slice(5) + '\\n')
  if (f && has('slow-answer')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)
  if (!${!!o.noId}) console.log('https://github.com/o/r/actions/runs/' + runs().at(-1).databaseId)
} else if (a[1] === 'list') process.stdout.write(JSON.stringify(runs().map((r) => ({ databaseId: r.databaseId, displayTitle: r.title, createdAt: r.createdAt, status: state(r)[0] }))))
else if (a[1] === 'view') {
  const run = runs().find((r) => String(r.databaseId) === a[2])
  const [status, conclusion] = state(run)
  const steps = status === 'queued' || conclusion === 'failure' || named(run) === 'starting' ? [] : [{ name: 'Set up job', status: 'completed' }]
  process.stdout.write(JSON.stringify({ status, conclusion, displayTitle: run.title, createdAt: '2026-12-07T17:00:00Z', updatedAt: has('failed-at-once') ? '2026-12-07T17:00:09Z' : '2026-12-07T17:15:03Z', jobs: [{ status, conclusion, steps }] }))
} else if (a[1] === 'cancel') { if (has('cancel-fails')) process.exit(1); fs.writeFileSync(path.join(dir, 'gone-' + a[2]), '') }
else if (a[1] === 'download') {
  const d = a[a.indexOf('-D') + 1]
  fs.mkdirSync(path.join(d, 'out'), { recursive: true })
  fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ exit: 0, state: 'passed' }))
}
`, { mode: 0o755 })
    const calls = () => fs.readFileSync(path.join(dir, 'gh-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
    return {
      setRunner: (runner: string, state: 'queued' | 'none' | 'starting' | 'running' | 'done') => fs.writeFileSync(path.join(dir, `state-${runner}`), state),
      sent: () => fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]),
      asked: () => calls().length,
      cancelled: () => calls().filter((c) => c[1] === 'cancel').map((c) => c[2]),
      start: (name: string, args: string[] = [], env: Record<string, string> = {}) => {
        // Its own process group, as host_exec starts it: a stop signals the whole group (stopGroup).
        const p = groups.spawn('bash', [GH_RUN, path.join(path.dirname(runDir), name), SHA, 'unit', ...args],
          { detached: true, env: ghEnv(gh, { IOS_FLEET_GH_POLL_SECS: '0.2', IOS_FLEET_GH_FIND_POLL_SECS: '0.2', IOS_FLEET_GH_SECOND_AFTER: '1', ...env }) })
        const c = { err: '', out: '', kill: () => p.kill('SIGTERM'), stopGroup: () => groups.signal(p.pid!, 'SIGTERM'), code: new Promise<number | null>((resolve) => p.on('exit', resolve)) }
        p.stderr!.on('data', (b) => { c.err += String(b) }); p.stdout!.on('data', (b) => { c.out += String(b) })
        return c
      },
    }
  }
  const said = (c: { err: string }, words: string) => vi.waitFor(() => expect(c.err).toContain(words), { timeout: 60_000 })
  const RUN = 'run https://github.com/o/r/actions/runs/'

  it('sends the tests to xcode-27 too while macos-26 gives no runner: callers share both runs, and the loser is cancelled once', async () => {
    const gh = raceGh()
    const first = gh.start('20261207T170000Z-1')
    await said(first, `${RUN}100`)
    const second = gh.start('20261207T170001Z-2')
    await said(second, 'following https://github.com/o/r/actions/runs/100')
    for (const c of [first, second]) await said(c, `${RUN}101`)
    expect(gh.cancelled()).toEqual([])
    gh.setRunner('xcode-27', 'running')
    for (const c of [first, second]) await said(c, 'xcode-27: in_progress')
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['100']), { timeout: 60_000 })
    gh.setRunner('xcode-27', 'done')
    expect([await first.code, await second.code], first.err + second.err).toEqual([0, 0])
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
    expect(gh.cancelled()).toEqual(['100'])
    for (const c of [first, second]) expect(c.out).toMatch(/actions\/runs\/101","runner":"xcode-27"/)
  }, 300_000)

  it('sends to both runners at once by default, and to both again when GitHub had a runner for neither', async () => {
    const gh = raceGh()
    const c = gh.start('20261207T170000Z-1', [], { IOS_FLEET_GH_SECOND_AFTER: '' })
    await said(c, `${RUN}101`)
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
    for (const r of ['macos-26', 'xcode-27']) gh.setRunner(r, 'none')
    await said(c, 'GitHub had no runner for either')
    for (const r of ['macos-26', 'xcode-27']) gh.setRunner(r, 'queued')
    await said(c, `${RUN}102`)
    gh.setRunner('macos-26', 'done')
    expect(await c.code, c.err).toBe(0)
    expect(gh.sent().slice(0, 3)).toEqual(['macos-26', 'xcode-27', 'macos-26'])
    const names = fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n').map((l) => l.split(' ')[2])
    expect(new Set(names).size, 'each run has a name of its own').toBe(names.length)
  }, 300_000)

  it('runs that failed with no job and no wait in line are not sent again', async () => {
    const gh = raceGh()
    fs.writeFileSync(path.join(dir, 'failed-at-once'), '')
    for (const r of ['macos-26', 'xcode-27']) gh.setRunner(r, 'none')
    const c = gh.start('20261207T170000Z-1', [], { IOS_FLEET_GH_SECOND_AFTER: '' })
    expect(await c.code).toBe(1)
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
  }, 300_000)

  it('the first runner may still win: the second run is cancelled, and the result is the first one\'s', async () => {
    const gh = raceGh()
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}101`)
    gh.setRunner('macos-26', 'running')
    await said(c, 'cancelling the xcode-27 run 101')
    gh.setRunner('macos-26', 'done')
    expect(await c.code, c.err).toBe(0)
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['101']), { timeout: 60_000 })
    expect(c.out).toMatch(/actions\/runs\/100","runner":"macos-26"/)
  }, 300_000)

  it('two callers that shared a run with no runner share the next one too, though GitHub lists it without its name', async () => {
    const gh = raceGh()
    const wait = { IOS_FLEET_GH_SECOND_AFTER: '600' }
    const first = gh.start('20261207T170000Z-1', [], wait)
    await said(first, `${RUN}100`)
    const second = gh.start('20261207T170001Z-2', [], wait)
    await said(second, 'following https://github.com/o/r/actions/runs/100')
    gh.setRunner('macos-26', 'none')
    for (const c of [first, second]) await said(c, `${RUN}101`)
    gh.setRunner('xcode-27', 'done')
    expect([await first.code, await second.code], first.err + second.err).toEqual([0, 0])
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
    expect(gh.cancelled()).toEqual([])
    for (const c of [first, second]) expect(c.out).toContain('"runner":"xcode-27"')
  }, 300_000)

  it('the loser goes on for a caller that named its runner', async () => {
    const gh = raceGh()
    const named = gh.start('20261207T170000Z-1', ['--runner', 'macos-26'])
    await said(named, `${RUN}100`)
    const any = gh.start('20261207T170001Z-2')
    await said(any, `${RUN}101`)
    gh.setRunner('xcode-27', 'done')
    expect(await any.code, any.err).toBe(0)
    expect(any.err).toContain('the macos-26 run 100 is left to the other caller that follows it')
    expect(gh.cancelled()).toEqual([])
    gh.setRunner('macos-26', 'done')
    expect(await named.code, named.err).toBe(0)
    expect(named.out).toMatch(/actions\/runs\/100","runner":"macos-26"/)
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
  }, 300_000)

  it('takes the winner another caller of the race wrote down, though both runs have a runner by now', async () => {
    const gh = raceGh()
    const follow = path.join(dir, '.cache/ios-fleet-gh/follow')
    fs.mkdirSync(path.join(follow, '100'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'runs'), 'macos-26 2026-12-07T17:00:00Z\nxcode-27 2026-12-07T17:02:00Z\n')
    fs.writeFileSync(path.join(follow, `key-${key([])}`), '100\n')
    fs.writeFileSync(path.join(follow, '100/.lost'), '101 xcode-27\n')
    fs.writeFileSync(path.join(follow, '100/.ours'), '')
    gh.setRunner('macos-26', 'running'); gh.setRunner('xcode-27', 'done')
    const c = gh.start('20261207T170000Z-1')
    expect(await c.code, c.err).toBe(0)
    expect(c.out).toMatch(/actions\/runs\/101","runner":"xcode-27"/)
    expect(gh.sent()).toHaveLength(2)
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['100']), { timeout: 60_000 })
  }, 300_000)

  it('a winner that was stopped since is no winner: callers share the run that went on, and send none', async () => {
    const gh = raceGh()
    const follow = path.join(dir, '.cache/ios-fleet-gh/follow')
    fs.mkdirSync(path.join(follow, '100'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'runs'), 'macos-26 2026-12-07T17:00:00Z\nxcode-27 2026-12-07T17:02:00Z\n')
    fs.writeFileSync(path.join(dir, 'gone-101'), '')
    fs.writeFileSync(path.join(follow, `key-${key([])}`), '100\n')
    fs.writeFileSync(path.join(follow, '100/.lost'), '101 xcode-27\n')
    gh.setRunner('macos-26', 'running')
    const callers = [gh.start('20261207T170000Z-1'), gh.start('20261207T170001Z-2')]
    for (const c of callers) await said(c, 'in_progress')
    gh.setRunner('macos-26', 'done')
    for (const c of callers) { expect(await c.code, c.err).toBe(0); expect(c.out).toMatch(/actions\/runs\/100","runner":"macos-26"/) }
    expect(gh.sent()).toHaveLength(2)
    expect(gh.cancelled()).toEqual([])
  }, 300_000)

  it('a run GitHub calls in progress before a step of it started has no runner yet: the other run stays in line, and may win', async () => {
    const gh = raceGh()
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}101`)
    gh.setRunner('xcode-27', 'starting')
    await said(c, 'xcode-27: in_progress')
    gh.setRunner('xcode-27', 'none')
    await said(c, 'GitHub gave the xcode-27 run no runner')
    gh.setRunner('macos-26', 'done')
    expect(await c.code, c.err).toBe(0)
    expect(c.out).toMatch(/actions\/runs\/100","runner":"macos-26"/)
    expect(gh.cancelled()).toEqual([])
  }, 300_000)

  it('two callers that read the same stale note both go back to the run in line, and neither calls it the winner', async () => {
    const gh = raceGh()
    const follow = path.join(dir, '.cache/ios-fleet-gh/follow')
    fs.mkdirSync(path.join(follow, '100'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'runs'), 'macos-26 2026-12-07T17:00:00Z\nxcode-27 2026-12-07T17:02:00Z\n')
    fs.writeFileSync(path.join(dir, 'gone-101'), '')
    fs.writeFileSync(path.join(follow, `key-${key([])}`), '100\n')
    const callers = ['20261207T170000Z-1', '20261207T170001Z-2'].map((n) => gh.start(n, [], { IOS_FLEET_GH_SECOND_AFTER: '600' }))
    for (const c of callers) await said(c, 'queued')
    // Hold the dispatch lock until both callers have read the note and wait for it (they ask gh nothing then).
    const holder = spawn('python3', ['-c', 'import fcntl, sys\nf = open(sys.argv[1], "a")\nfcntl.flock(f, fcntl.LOCK_EX)\nprint("held", flush=True)\nsys.stdin.read()', path.join(follow, 'dispatch.lock')])
    await new Promise((resolve) => holder.stdout.once('data', resolve))
    fs.writeFileSync(path.join(follow, '100/.lost'), '101 xcode-27\n')
    let before = -1
    await vi.waitFor(() => { const n = gh.asked(); const same = n === before; before = n; expect(same).toBe(true) }, { timeout: 60_000, interval: 3_000 })
    holder.stdin.end()
    await vi.waitFor(() => expect(fs.existsSync(path.join(follow, '100/.lost'))).toBe(false), { timeout: 60_000 })
    gh.setRunner('macos-26', 'none')
    for (const c of callers) await said(c, `${RUN}102`)
    gh.setRunner('xcode-27', 'done')
    for (const c of callers) { expect(await c.code, c.err).toBe(0); expect(c.out).toMatch(/actions\/runs\/102","runner":"xcode-27"/) }
    expect(gh.sent()).toHaveLength(3)
  }, 300_000)

  it('a caller that joins late follows both runs at once, so a stop of the first caller costs it neither', async () => {
    const gh = raceGh()
    const first = gh.start('20261207T170000Z-1')
    await said(first, `${RUN}101`)
    const late = gh.start('20261207T170001Z-2', [], { IOS_FLEET_GH_SECOND_AFTER: '600' })
    for (const id of ['100', '101']) await said(late, `following https://github.com/o/r/actions/runs/${id}`)
    first.kill()
    expect(await first.code).toBe(143)
    gh.setRunner('xcode-27', 'done')
    expect(await late.code, late.err).toBe(0)
    expect(late.out).toMatch(/actions\/runs\/101","runner":"xcode-27"/)
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['100']), { timeout: 60_000 })
  }, 300_000)

  it('a caller that comes once macos-26 gave up joins the run on xcode-27, and sends no third', async () => {
    const gh = raceGh()
    const first = gh.start('20261207T170000Z-1')
    await said(first, `${RUN}101`)
    gh.setRunner('macos-26', 'none')
    await said(first, 'GitHub gave the macos-26 run no runner')
    const late = gh.start('20261207T170001Z-2', [], { IOS_FLEET_GH_SECOND_AFTER: '0' })
    await said(late, 'queued')
    await said(first, 'queued')
    gh.setRunner('xcode-27', 'done')
    expect([await first.code, await late.code], first.err + late.err).toEqual([0, 0])
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
  }, 300_000)

  it('a caller that comes once xcode-27 gave up stays with the run on macos-26, and sends no third', async () => {
    const gh = raceGh()
    const first = gh.start('20261207T170000Z-1')
    await said(first, `${RUN}101`)
    gh.setRunner('xcode-27', 'none')
    await said(first, 'GitHub gave the xcode-27 run no runner')
    const late = gh.start('20261207T170001Z-2', [], { IOS_FLEET_GH_SECOND_AFTER: '0' })
    await said(late, 'queued')
    gh.setRunner('macos-26', 'done')
    expect([await first.code, await late.code], first.err + late.err).toEqual([0, 0])
    expect(gh.sent()).toEqual(['macos-26', 'xcode-27'])
  }, 300_000)

  it('a run still in line whose winner was stopped is not taken as the winner: the race goes on', async () => {
    const gh = raceGh()
    const follow = path.join(dir, '.cache/ios-fleet-gh/follow')
    fs.mkdirSync(path.join(follow, '100'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'runs'), 'macos-26 2026-12-07T17:00:00Z a\nxcode-27 2026-12-07T17:02:00Z b\n')
    fs.writeFileSync(path.join(dir, 'gone-101'), '')
    fs.writeFileSync(path.join(follow, `key-${key([])}`), '100\n')
    fs.writeFileSync(path.join(follow, '100/.ours'), '')
    fs.writeFileSync(path.join(follow, '100/.pair'), '101\n')
    fs.writeFileSync(path.join(follow, '100/.lost'), '101 xcode-27\n')
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}102`)
    gh.setRunner('xcode-27', 'done')
    expect(await c.code, c.err).toBe(0)
    expect(c.out).toMatch(/actions\/runs\/102","runner":"xcode-27"/)
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['100']), { timeout: 60_000 })
  }, 300_000)

  it('a stop of the whole job while GitHub answers a dispatch still cancels that run, once GitHub lists its name', async () => {
    const gh = raceGh()
    fs.writeFileSync(path.join(dir, 'slow-answer'), '')
    const c = gh.start('20261207T170000Z-1')
    await said(c, 'sending the same tests to xcode-27 too')
    await vi.waitFor(() => expect(gh.sent()).toHaveLength(2), { timeout: 60_000 })
    expect(c.stopGroup()).toBe(true)
    expect(await c.code).toBe(143)
    await vi.waitFor(() => expect(gh.cancelled()).toEqual(['100']), { timeout: 60_000 })
    fs.writeFileSync(path.join(dir, 'named'), '')
    await vi.waitFor(() => expect(gh.cancelled().sort()).toEqual(['100', '101']), { timeout: 60_000 })
  }, 300_000)

  it('a stop of the whole job right after a win cancels the loser too, though its canceller had no session of its own yet', async () => {
    const gh = raceGh()
    const real = spawnSync('bash', ['-c', 'command -v perl'], { encoding: 'utf8' }).stdout.trim()
    fs.writeFileSync(path.join(dir, 'perl'), `#!/bin/bash\nsleep 1\nexec ${real} "$@"\n`, { mode: 0o755 })
    const c = gh.start('20261207T170000Z-1', [], { PATH: `${dir}:${guardedPath([dir], process.env.PATH ?? '/usr/bin:/bin')}` })
    await said(c, `${RUN}101`)
    gh.setRunner('xcode-27', 'running')
    await said(c, 'cancelling the macos-26 run 100')
    expect(c.stopGroup()).toBe(true)
    expect(await c.code).toBe(143)
    await vi.waitFor(() => expect([...new Set(gh.cancelled())].sort()).toEqual(['100', '101']), { timeout: 60_000 })
  }, 300_000)

  it('a cancel GitHub does not take is tried again, after the caller has gone too', async () => {
    const gh = raceGh()
    fs.writeFileSync(path.join(dir, 'cancel-fails'), '')
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}101`)
    gh.setRunner('xcode-27', 'done')
    expect(await c.code, c.err).toBe(0)
    await vi.waitFor(() => expect(gh.cancelled()).toContain('100'), { timeout: 60_000 })
    fs.rmSync(path.join(dir, 'cancel-fails'))
    await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'gone-100'))).toBe(true), { timeout: 60_000 })
    expect(new Set(gh.cancelled())).toEqual(new Set(['100']))
  }, 300_000)

  it('never cancels a run it knows only by its time, which may be another host\'s', async () => {
    const gh = raceGh({ noId: true })
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}101`)
    gh.setRunner('xcode-27', 'done')
    expect(await c.code, c.err).toBe(0)
    expect(c.err).toContain('the macos-26 run 100 is not known to be this caller\'s')
    expect(gh.cancelled()).toEqual([])
  }, 300_000)

  it('a stop during the race gives up both runs, by their ids', async () => {
    const gh = raceGh()
    const c = gh.start('20261207T170000Z-1')
    await said(c, `${RUN}101`)
    c.kill()
    expect(await c.code).toBe(143)
    expect(c.err).toContain('stopped; cancelling the run 100 and 101 on GitHub')
    await vi.waitFor(() => expect(gh.cancelled().sort()).toEqual(['100', '101']), { timeout: 60_000 })
  }, 300_000)

  it('asks for Intel at once with --runner, and a run that got no runner on the one it names fails saying so', () => {
    const intel = ghRun([SHA, 'ui', '--runner', 'macos-26-intel'], fakeGh())
    expect(intel.status, intel.stderr).toBe(0)
    expect(intel.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
    expect(intel.calls.find((c) => c[0] === 'workflow')).toContain('runner=macos-26-intel')
    expect(intel.result).toMatchObject({ runner: 'macos-26-intel', where: 'github' })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const none = ghRun([SHA, 'unit', '--runner', 'macos-26'], fakeGh({ views: [{ status: 'completed', conclusion: 'failure', idle: true }] }))
    expect(none.status).toBe(1)
    expect(none.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
    expect(none.stderr).toContain('GitHub gave these tests no macOS runner, their job never started: macos-26 (https://github.com/o/r/actions/runs/7)')
    expect(none.result).toMatchObject({ exit: 1, runner: 'macos-26' })
    // A run that started and failed is the tests' failure: no second run.
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const failed = ghRun([SHA, 'unit'], fakeGh({ views: [{ status: 'completed', conclusion: 'failure' }], result: { exit: 65, state: 'failed' } }))
    expect(failed.status).toBe(65)
    expect(failed.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
  })

  it('sends a second run once at most: never when the caller named the runner, or after a cancelled run', () => {
    const idle = { views: [{ status: 'completed', conclusion: 'failure', idle: true }] }
    const reset = () => { for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f)) }
    const dispatches = (r: { calls: string[][] }) => r.calls.filter((c) => c[0] === 'workflow')
    // Named by option or setting and given no runner: no second try.
    for (const [args, env] of [[['--runner', 'xcode-27'], {}], [[], { IOS_FLEET_GH_RUNNER: 'xcode-27' }]] as const) {
      const r = ghRun([SHA, 'unit', ...args], fakeGh(idle), env)
      expect(r.status).toBe(1)
      expect(dispatches(r)).toHaveLength(1)
      expect(dispatches(r)[0]).toContain('runner=xcode-27')
      expect(r.stderr).toContain('GitHub gave these tests no macOS runner, their job never started: xcode-27 (https://github.com/o/r/actions/runs/7)')
      reset()
    }
    // Neither runner had room: two runs, then it says so.
    const none = ghRun([SHA, 'unit'], fakeGh(idle))
    expect(none.status).toBe(1)
    expect(dispatches(none)).toHaveLength(2)
    expect(none.stderr).toContain('their job never started: macos-26 (https://github.com/o/r/actions/runs/7), xcode-27 (https://github.com/o/r/actions/runs/9)')
    reset()
    // A run someone cancelled before it got a runner is not a run GitHub had no runner for.
    const cancelled = ghRun([SHA, 'unit'], fakeGh({ views: [{ status: 'completed', conclusion: 'cancelled', idle: true }], result: null }))
    expect(cancelled.status).toBe(1)
    expect(dispatches(cancelled)).toHaveLength(1)
  })

  it('a second dispatch main refuses still names the first run, and says the workflow may lack the input', () => {
    // As GitHub answers a dispatch with an input the workflow does not have (HTTP 422).
    const gh = fakeGh({ views: [{ status: 'completed', conclusion: 'failure', idle: true }] })
    const real = fs.readFileSync(gh, 'utf8')
    fs.writeFileSync(gh, real.replace("if (sc.dispatchFails)", "if (sc.dispatchFails || a.includes('runner=xcode-27'))"))
    const r = ghRun([SHA, 'unit'], gh)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain("GitHub did not take the dispatch of ios-fleet.yml on xcode-27 (see gh's words above; main's ios-fleet.yml may have no runner input yet)")
    expect(r.result).toMatchObject({ url: 'https://github.com/o/r/actions/runs/7', runner: 'macos-26' })
  })

  it('refuses a wrong option, and says so when gh is missing or not signed in', () => {
    const gh = fakeGh()
    for (const args of [[SHA, 'all'], ['abc123', 'unit'], [SHA, 'unit', '--server', 'drawing'], [SHA, 'ui', '--server', 'Drawing!'], [SHA, 'ui', '--nope'], [SHA, 'unit', '--runner', 'ubuntu-latest']]) {
      const r = ghRun(args, gh)
      expect(r.status, args.join(' ')).toBe(64)
    }
    expect(fs.existsSync(path.join(dir, 'gh-calls.jsonl'))).toBe(false)
    const missing = ghRun([SHA, 'unit'], gh, { GH: path.join(dir, 'no-such-gh') })
    expect(missing.status).toBe(69)
    expect(missing.result).toMatchObject({ exit: 69, state: 'missing', where: 'github' })
    const out = ghRun([SHA, 'unit'], fakeGh({ signedOut: true }))
    expect(out.status).toBe(69)
    expect(out.stderr).toContain('gh is not signed in to github.com on this host')
    expect(out.calls[0]).toEqual(['auth', 'token', '-h', 'github.com'])
    expect(out.calls.some((c) => c[0] === 'workflow')).toBe(false)
  })

  it('follows a run of the same tests GitHub already holds instead of dispatching another, from any task', () => {
    const twin = (id: number, k: string, status: string, at: string) => ({ databaseId: id, displayTitle: `iOS fleet run other-task-20261207T160000Z-9-k${k}`, status, createdAt: at })
    const gh = fakeGh({ twins: [twin(12, key([]), 'completed', '2026-12-07T16:30:00Z'), twin(13, key(['-only-testing:WalnutTests/X']), 'queued', '2026-12-07T16:20:00Z'),
      twin(11, key([]), 'in_progress', '2026-12-07T16:10:00Z')] })
    const r = ghRun([SHA, 'unit'], gh)
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.some((c) => c[0] === 'workflow')).toBe(false)
    expect(r.stderr).toContain('GitHub already holds this run (the same commit, mode, tests and runner): following https://github.com/o/r/actions/runs/11 instead of dispatching another')
    expect(r.calls.filter((c) => c[0] === 'run' && c[1] === 'view').every((c) => c[2] === '11')).toBe(true)
    expect(r.calls.find((c) => c[1] === 'download')).toContain('11')
    expect(r.result).toMatchObject({ exit: 0, url: 'https://github.com/o/r/actions/runs/11' })
    // Its own name still carries its own key; IOS_FLEET_GH_FOLLOW=0 dispatches a run of its own.
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const own = ghRun([SHA, 'unit'], gh, { IOS_FLEET_GH_FOLLOW: '0' })
    expect(own.status, own.stderr).toBe(0)
    expect(own.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
    expect(own.calls.some((c) => c[0] === 'run' && c[1] === 'list' && c.some((x) => x.includes('status')))).toBe(false)
  })

  it('never follows a run a stop here is cancelling, and runs its own when the run it followed ends cancelled', () => {
    const twin = { databaseId: 11, displayTitle: `iOS fleet run other-task-20261207T160000Z-9-k${key([])}`, status: 'in_progress', createdAt: '2026-12-07T16:10:00Z' }
    fs.mkdirSync(path.join(dir, '.cache/ios-fleet-gh/follow/11'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cache/ios-fleet-gh/follow/11/.cancelled'), '')
    const marked = ghRun([SHA, 'unit'], fakeGh({ twins: [twin] }))
    expect(marked.status, marked.stderr).toBe(0)
    expect(marked.stderr).not.toContain('GitHub already holds this run')
    expect(marked.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
    // Unmarked (another host's stop, or one a moment too late), it ends cancelled: no result, so a run of its own.
    fs.rmSync(path.join(dir, '.cache'), { recursive: true, force: true })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const r = ghRun([SHA, 'unit'], fakeGh({ twins: [twin], views: [{ status: 'completed', conclusion: 'cancelled' }, { status: 'completed', conclusion: 'success' }] }))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('the run it followed was cancelled by another caller; starting again')
    expect(r.calls.filter((c) => c[0] === 'workflow')).toHaveLength(1)
    expect(r.calls.find((c) => c[1] === 'download')).toContain('7')
  })

  it('follows the run this host last had for these tests, though GitHub lists it without its name yet', () => {
    fs.mkdirSync(path.join(dir, '.cache/ios-fleet-gh/follow'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cache/ios-fleet-gh/follow', `key-${key([])}`), '21\n')
    const r = ghRun([SHA, 'unit'], fakeGh({ twins: [] }))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('following https://github.com/o/r/actions/runs/21 instead of dispatching another')
    expect(r.calls.some((c) => c[0] === 'workflow')).toBe(false)
    // A run it dispatched is written down for the next caller here.
    const own = ghRun([SHA, 'unit', '--', '-only-testing:WalnutTests/Y'], fakeGh({ twins: [] }))
    expect(own.status, own.stderr).toBe(0)
    expect(fs.readFileSync(path.join(dir, '.cache/ios-fleet-gh/follow', `key-${key(['-only-testing:WalnutTests/Y'])}`), 'utf8').trim()).toBe('7')
  })

  /** Start github-run.sh, send it TERM once its stderr shows `when`, and wait for the cancel it leaves behind. */
  async function stopWhen(gh: string, when: string, env: Record<string, string>) {
    const p = spawn('bash', [GH_RUN, runDir, SHA, 'unit'], { env: ghEnv(gh, env) })
    let err = ''
    p.stderr.on('data', (b) => { err += String(b) })
    const code = await new Promise<number | null>((resolve) => {
      const t = setInterval(() => { if (err.includes(when)) { clearInterval(t); p.kill('SIGTERM') } }, 20)
      p.on('exit', (c) => { clearInterval(t); resolve(c) })
    })
    // The cancel runs in a session of its own, after the job is gone, from a copy of the script it
    // removes at its end: with no copy left it has cancelled the run, or left it.
    await vi.waitUntil(() => !fs.readdirSync(dir).some((f) => f.startsWith('github-run-cancel.')), { timeout: 20_000 })
    const calls = fs.readFileSync(path.join(dir, 'gh-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])
    return { code, err, calls }
  }

  it('a stop of the job cancels the run on GitHub, at once and from outside the job', async () => {
    // A long poll: the stop is handled during the wait, not after it.
    const r = await stopWhen(fakeGh({ views: [{ status: 'in_progress', step: 'Run' }] }), 'in_progress: Run', { IOS_FLEET_GH_POLL_SECS: '30' })
    expect(r.code).toBe(143)
    expect(r.err).toContain('stopped; cancelling the run 7 on GitHub')
    expect(r.calls.filter((c) => c[1] === 'cancel')).toEqual([['run', 'cancel', '7', '-R', 'o/r']])
  })

  it('a stop during the second run cancels that run, never the first', async () => {
    const r = await stopWhen(fakeGh({ views: [{ status: 'completed', conclusion: 'failure', idle: true }, { status: 'in_progress', step: 'Run' }] }),
      'in_progress: Run', { IOS_FLEET_GH_POLL_SECS: '30' })
    expect(r.code).toBe(143)
    expect(r.err).toContain('stopped; cancelling the run 9 on GitHub')
    expect(r.calls.filter((c) => c[1] === 'cancel')).toEqual([['run', 'cancel', '9', '-R', 'o/r']])
  })

  it('a stop leaves a run another caller follows; one still waiting for a runner keeps its place a while for a new caller', async () => {
    // Another caller (a live process, by its pid and start time) follows run 7.
    const other = spawn('sleep', ['30'])
    const lstart = spawnSync('ps', ['-o', 'lstart=', '-p', String(other.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout.replace(/ +/g, ' ')
    fs.mkdirSync(path.join(dir, '.cache/ios-fleet-gh/follow/7'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.cache/ios-fleet-gh/follow/7', String(other.pid)), lstart)
    try {
      const kept = await stopWhen(fakeGh({ views: [{ status: 'in_progress', step: 'Run' }] }), 'in_progress: Run', { IOS_FLEET_GH_POLL_SECS: '30' })
      expect(kept.code).toBe(143)
      expect(kept.calls.filter((c) => c[1] === 'cancel')).toEqual([])
    } finally { other.kill() }
    // Nobody follows a queued run: it is cancelled once IOS_FLEET_GH_ADOPT_SECS pass, not before.
    fs.rmSync(path.join(dir, '.cache'), { recursive: true, force: true })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f === 'gh-calls.jsonl' || f === 'dispatched-names') fs.rmSync(path.join(dir, f))
    const t0 = Date.now()
    const queued = await stopWhen(fakeGh({ views: [{ status: 'queued' }] }), 'queued', { IOS_FLEET_GH_POLL_SECS: '30', IOS_FLEET_GH_ADOPT_SECS: '3' })
    expect(queued.calls.filter((c) => c[1] === 'cancel')).toEqual([['run', 'cancel', '7', '-R', 'o/r']])
    expect(Date.now() - t0).toBeGreaterThan(1900) // the script counts whole seconds: 3 of them last over 2
  })

  it('a stop before the run was found still cancels it, found by its name', async () => {
    const r = await stopWhen(fakeGh({ listAfter: 2 }), 'asked GitHub for a macOS runner', { IOS_FLEET_GH_FIND_POLL_SECS: '0.5' })
    expect(r.code).toBe(143)
    expect(r.err).toContain(`stopped; cancelling the run named "iOS fleet run task-1-20261207T170000Z-123-k${key([])}" on GitHub`)
    expect(r.calls.filter((c) => c[1] === 'cancel')).toEqual([['run', 'cancel', '7', '-R', 'o/r']])
  })
})

describe('ios-fleet.yml', () => {
  type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; 'working-directory'?: string }
  const text = fs.readFileSync(WORKFLOW, 'utf8')
  const wf = parseYaml(text) as {
    name: string; 'run-name': string; on: Record<string, { inputs: Record<string, unknown> }>; permissions: Record<string, string>
    jobs: Record<string, { 'runs-on': string; env: Record<string, string>; steps: Step[] }>
  }
  const job = Object.values(wf.jobs)[0]!
  const steps = job.steps
  const script = fs.readFileSync(GH_RUN, 'utf8')

  it('is started by hand only, reads nothing but the repo, and takes the inputs github-run.sh dispatches', () => {
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch'])
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(Object.keys(wf.jobs)).toHaveLength(1)
    // A macOS runner: Apple silicon unless the dispatch names Intel or the Xcode 27 image, from a fixed
    // list (all standard, free on a public repo), and the same three in the script and the check.
    expect(job['runs-on']).toBe("${{ inputs.runner || 'macos-26' }}")
    expect(wf.on.workflow_dispatch.inputs.runner).toMatchObject({ type: 'choice', options: ['macos-26', 'macos-26-intel', 'xcode-27'], default: 'macos-26' })
    expect(script).toContain('DEFAULT_RUNNER=macos-26; INTEL_RUNNER=macos-26-intel; XCODE_RUNNER=xcode-27')
    expect(steps[0]!.run).toContain(`case "$FLEET_RUNNER" in ''|macos-26|macos-26-intel|xcode-27) ;;`)
    const dispatched = [...script.matchAll(/-f (\w+)=/g)].map((m) => m[1]).sort()
    expect(Object.keys(wf.on.workflow_dispatch.inputs).sort()).toEqual(dispatched)
    // github-run.sh finds its run by this name.
    expect(wf['run-name']).toBe('iOS fleet run ${{ inputs.name }}')
    expect(script).toContain('TITLE="iOS fleet run $NAME-k$KEY"')
    expect(script).toMatch(/WORKFLOW=ios-fleet\.yml\n/)
  })

  it('splices no input into a script: they reach the steps through the environment, checked first', () => {
    for (const s of steps) expect(s.run ?? '', s.name ?? s.uses).not.toMatch(/\$\{\{\s*(inputs|github\.event)\./)
    for (const k of Object.keys(wf.on.workflow_dispatch.inputs)) expect(Object.values(job.env)).toContain(`\${{ inputs.${k} }}`)
    expect(steps[0]!.name).toBe('The inputs')
    expect(steps[0]!.run).toContain('^[0-9a-f]{40}$')
    expect(steps[0]!.run).toContain('^[A-Za-z0-9._-]{1,100}$')
  })

  it('runs only a commit of main, with the fleet scripts of main\'s head', () => {
    const src = steps.findIndex((s) => s.uses?.startsWith('actions/checkout') && s.with?.path === undefined)
    const tools = steps.findIndex((s) => s.uses?.startsWith('actions/checkout') && s.with?.path === '.fleet-tools')
    const onMain = steps.findIndex((s) => s.name === 'The commit is on main')
    const run = steps.findIndex((s) => s.name === 'Run')
    expect(steps[src]!.with?.ref).toBe('${{ inputs.sha }}')
    expect(steps[tools]!.with?.ref).toBeUndefined()
    expect(src).toBeGreaterThan(0)
    expect(steps.filter((s) => s.uses?.startsWith('actions/checkout'))).toHaveLength(2)
    for (const s of steps.filter((x) => x.uses?.startsWith('actions/checkout'))) expect(s.with?.['persist-credentials']).toBe(false)
    // Dispatched at another ref, the workflow and .fleet-tools would be that ref's: it runs from main only.
    expect((job as { if?: string }).if).toBe("github.ref == 'refs/heads/main'")
    expect(onMain).toBeGreaterThan(Math.max(src, tools))
    expect(steps[onMain]!.run).toContain('git merge-base --is-ancestor "$FLEET_SHA" FETCH_HEAD')
    expect(run).toBeGreaterThan(onMain)
    // The run is remote-run.sh from .fleet-tools/, as on a Mac of the fleet but with no person to protect.
    expect(steps[run]!.run).toContain('bash "$GITHUB_WORKSPACE/.fleet-tools/ios-native/tests/fleet/remote-run.sh" "$dir" "$FLEET_MODE" "${flags[@]}"')
    expect(steps[run]!.run).toContain('flags=(--runner)')
    for (const s of steps) if (s.run?.includes('.py')) expect(s.run).toMatch(/python3 \.fleet-tools\//)
  })

  it('starts the throwaway Walnut only for a server fixture, and masks its token', () => {
    const start = steps.find((s) => s.name === 'Start the throwaway Walnut')!
    expect(start.if).toBe("inputs.server != ''")
    expect(start.run).toContain('PW_PLUGIN_FIXTURE="$FLEET_SERVER"')
    expect(start.run).toContain('echo "::add-mask::$token"')
    expect(start.run!.indexOf('::add-mask::')).toBeLessThan(start.run!.indexOf('WALNUT_UITEST_TOKEN='))
    for (const s of steps) if (s.uses?.startsWith('oven-sh/') || s.run?.startsWith('bun ')) expect(s.if).toBe("inputs.server != ''")
  })
})

describe('archive-unsigned.sh (the TestFlight build a runner compiles and a Mac signs)', () => {
  const ARCHIVE = path.join(ROOT, 'ios-native/tests/fleet/archive-unsigned.sh')
  it('runs on a GitHub runner only, with a build number', () => {
    const run = (args: string[], env: Record<string, string>) => spawnSync('bash', [ARCHIVE, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, FLEET_OUT: '/nonexistent', ...env } })
    expect(run(['348'], {}).stderr).toContain('for a GitHub runner only')
    expect(run(['34x'], { GITHUB_ACTIONS: 'true' }).stderr).toContain('must be digits')
  })

  it('says in a file of its own that the sources do not compile, and nothing of the kind when the runner itself has trouble', () => {
    const app = path.join(dir, 'ios-native'), bin = path.join(dir, 'stub-bin')
    fs.mkdirSync(path.join(app, 'tests/fleet'), { recursive: true }); fs.mkdirSync(bin, { recursive: true })
    fs.copyFileSync(ARCHIVE, path.join(app, 'tests/fleet/archive-unsigned.sh'))
    // The wrapper's own bounds have their tests (xcodebuild-bounded); here it only passes on.
    fs.writeFileSync(path.join(app, 'tests/xcodebuild-bounded.sh'), 'exec xcodebuild "$@"\n')
    const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 })
    stub('rustup', 'exit 0'); stub('xcodegen', 'exit ${XCODEGEN_EXIT:-0}')
    // macOS's sed takes -i's suffix as its own argument; this one runs on either.
    stub('sed', 'if [ "$1" = -i ] && [ -z "$2" ]; then shift 2; f="${@: -1}"; /usr/bin/sed "$@" > "$f.new" && mv "$f.new" "$f"; else exec /usr/bin/sed "$@"; fi')
    stub('xcodebuild', 'case "$*" in *-version*) echo "Xcode 27.1";; *) [ -n "$KILLED" ] || echo "A.swift:3:5: error: cannot find x in scope"; echo "** ARCHIVE FAILED **"; exit 65;; esac')
    const run = (out: string, env: Record<string, string> = {}) => {
      fs.writeFileSync(path.join(app, 'project.yml'), 'targets:\n  Walnut:\n    CFBundleVersion: "1"\n')
      return spawnSync('bash', [path.join(app, 'tests/fleet/archive-unsigned.sh'), '348'], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: 'true', RUNNER_TEMP: dir, FLEET_OUT: out, ...env } })
    }
    const failed = run(path.join(dir, 'o1'))
    expect(failed.status, failed.stderr).toBe(1)
    expect(fs.readFileSync(path.join(dir, 'o1/archive-failed.txt'), 'utf8')).toBe('A.swift:3:5: error: cannot find x in scope\n')
    for (const [i, trouble] of [{ XCODEGEN_EXIT: '1' }, { KILLED: '1' }].entries()) {
      expect(run(path.join(dir, `t${i}`), trouble).status).toBe(1)
      expect(fs.existsSync(path.join(dir, `t${i}/archive-failed.txt`))).toBe(false)
    }
  })

  it('every entitlements file is named after the bundle it is for, as the Mac that signs reads it', () => {
    const doc = parseYaml(fs.readFileSync(path.join(ROOT, 'ios-native/project.yml'), 'utf8')) as { targets: Record<string, { settings?: { base?: Record<string, string> } }> }
    const asked = Object.entries(doc.targets).flatMap(([name, t]) => (t.settings?.base?.CODE_SIGN_ENTITLEMENTS ? [[name, path.basename(t.settings.base.CODE_SIGN_ENTITLEMENTS)]] : []))
    expect(asked.length).toBeGreaterThan(2)
    for (const [name, file] of asked) expect(file).toBe(`${name}.entitlements`)
    // The script lists them by this line's shape: one target, one line.
    expect((fs.readFileSync(path.join(ROOT, 'ios-native/project.yml'), 'utf8').match(/^\s*CODE_SIGN_ENTITLEMENTS: \S+$/gm) ?? []).length).toBe(asked.length)
  })
})

describe('screen-out.py', () => {
  const png = (extra: Buffer) => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
      return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)])
    }
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13)), extra, chunk('IDAT', Buffer.from('pixels')), chunk('IEND', Buffer.alloc(0))])
  }
  const pngText = (t: string) => { const len = Buffer.alloc(4); len.writeUInt32BE(t.length); return Buffer.concat([len, Buffer.from('tEXt'), Buffer.from(t), Buffer.alloc(4)]) }
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(200, 7)])
  // Built here, never written out whole in this file: a token-shaped literal would trip the leak gate.
  const token = 'gh' + 'p_' + 'A1b2C3d4'.repeat(5)

  function screen(files: Record<string, string | Buffer>, result: string | null, env: Record<string, string> = {}) {
    const out = path.join(dir, 'fleet/out'), dest = path.join(dir, 'ios-fleet-out'), res = path.join(dir, 'fleet-result.json')
    for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true }); fs.writeFileSync(path.join(out, rel), body) }
    if (result !== null) fs.writeFileSync(res, result)
    const r = spawnSync('python3', [SCREEN, out, res, dest], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env } })
    const got: Record<string, Buffer> = {}
    const walk = (d: string) => { for (const f of fs.existsSync(d) ? fs.readdirSync(d) : []) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else got[path.relative(dest, p)] = fs.readFileSync(p) } }
    walk(dest)
    return { ...r, got, notes: got['out/SCREENED.txt']?.toString() ?? '' }
  }

  it('keeps the unsigned archive under its own name alone, and only a gzip', () => {
    const gz = Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3])
    const kept = screen({ 'unsigned-archive.tgz': gz, 'other.tgz': gz }, '{"exit":0}')
    expect(Object.keys(kept.got).sort()).toEqual(['out/SCREENED.txt', 'out/unsigned-archive.tgz', 'result.json'])
    expect(kept.got['out/unsigned-archive.tgz']!.equals(gz)).toBe(true)
    fs.rmSync(path.join(dir, 'ios-fleet-out'), { recursive: true })
    expect(Object.keys(screen({ 'unsigned-archive.tgz': Buffer.from('not one') }, '{"exit":0}').got)).not.toContain('out/unsigned-archive.tgz')
  })

  it('keeps the summary, the attachments and the recording, screened, and never the result bundle', () => {
    const r = screen({
      'summary.json': JSON.stringify({ result: 'Failed', note: 'built in /Users/runner/work/open-walnut/src' }),
      'attachments/manifest.json': JSON.stringify([{ file: 'shot.png' }]),
      'attachments/shot.png': png(pngText('Comment\0taken on /Users/runner')),
      'attachments/tree.txt': "Button, label: 'Send', reached at 203.0.113.9 by ci@example.com",
      'attachments/creds.txt': `the key is ${token}`,
      'attachments/env.txt': 'HOME=/Users/runner\nPATH=/usr/bin\nCI=true\nTZ=UTC\nUSER=runner\nLANG=C\n',
      'attachments/blob.bin': Buffer.from([0, 1, 2, 3]),
      'run.mp4': mp4,
      'Test.xcresult/Info.plist': '<plist>the runner environment</plist>',
    }, JSON.stringify({ exit: 1, state: 'failed', out: '/Users/runner/work/_temp/fleet/out.tgz', passed: 2, failed: 1 }))
    expect(r.status, r.stderr).toBe(0)
    expect(Object.keys(r.got).sort()).toEqual(['out/SCREENED.txt', 'out/attachments/manifest.json', 'out/attachments/shot.png', 'out/attachments/tree.txt', 'out/run.mp4', 'out/summary.json', 'result.json'])
    expect(r.got['out/summary.json']!.toString()).toContain('built in /Users/<user>/work/open-walnut/src')
    expect(r.got['out/attachments/tree.txt']!.toString()).toBe("Button, label: 'Send', reached at <ip> by <email>")
    // The image without its text chunk; the recording as recorded.
    expect(r.got['out/attachments/shot.png']!.includes(Buffer.from('tEXt'))).toBe(false)
    expect(r.got['out/attachments/shot.png']!.includes(Buffer.from('IDAT'))).toBe(true)
    expect(r.got['out/run.mp4']!.equals(mp4)).toBe(true)
    expect(JSON.parse(r.got['result.json']!.toString())).toEqual({ exit: 1, state: 'failed', out: '/Users/<user>/work/_temp/fleet/out.tgz', passed: 2, failed: 1 })
    // What was left out, by rule, never the text that matched.
    expect(r.notes).toContain('left out attachments/creds.txt: secret-shaped text (github-token)')
    expect(r.notes).toMatch(/left out attachments\/env\.txt: environment dump/)
    expect(r.notes).toContain('left out attachments/blob.bin: neither an image nor plain text')
    expect(r.notes).toContain('redacted 1 (email)')
    expect(r.notes).not.toContain(token)
    expect(r.stdout).not.toContain(token)
  })

  it('keeps the recording last when the whole is over the cap', () => {
    const r = screen({ 'summary.json': '{"result":"Passed"}', 'attachments/shot.png': png(Buffer.alloc(0)), 'run.mp4': mp4 }, '{"exit":0}', { IOS_FLEET_SCREEN_MAX_BYTES: String(mp4.length + 10) })
    expect(Object.keys(r.got).sort()).toEqual(['out/SCREENED.txt', 'out/run.mp4', 'result.json'])
    expect(r.notes).toMatch(/left out attachments\/shot\.png: over the/)
    expect(r.notes).toMatch(/left out summary\.json: over the/)
  })

  it('a run that left nothing is a note, never a second failure', () => {
    const r = screen({}, null)
    expect(r.status).toBe(0)
    expect(Object.keys(r.got)).toEqual(['out/SCREENED.txt'])
    expect(r.notes).toContain('no out/ directory: the run ended before it wrote one')
    expect(r.notes).toContain('no readable result line')
  })
})
