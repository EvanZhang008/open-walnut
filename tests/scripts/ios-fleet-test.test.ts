/**
 * scripts/ios-fleet-test.sh, run for real (bash) against a fake `walnut` that answers
 * the fleet ops it calls: which Mac it picks, what it sends, how it follows the run,
 * what it brings back. 2026-11-03, the user: "so both of the mac now can u a place to
 * run the ios test": a task on a Linux devbox builds and tests the iOS app on a Mac of
 * the fleet, and one of those Macs is someone else's computer in use.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'

const SCRIPT = path.resolve(__dirname, '../../scripts/ios-fleet-test.sh')
const REMOTE = path.resolve(__dirname, '../../ios-native/tests/fleet/remote-run.sh')
const AUDIO = path.resolve(__dirname, '../../scripts/lib/ios-run-audio.py')
let dir = ''
let repo = ''
let taskDir = ''

interface Mac {
  host: string; label?: string; tags?: string[]; connected?: boolean; loadPerCpu?: number | null
  /** host_load's CPU busy share and core count (absent: not reported, as an older daemon). */
  cpuBusy?: number | null; cpus?: number
  /** host_load's runnable threads of our processes and of the others (absent: unknown). */
  ownThreads?: { ours: number; others: number }
  /** Its CPU busy share at each host_load call in turn (the last one repeats). */
  busySeq?: (number | null)[]
  result?: { exit: number; state: string; xcode?: string; runtime?: string; place?: string; url?: string }
  /** The fetch of out.tgz fails this many times first (a dropped answer from a loaded Mac), with this error. */
  fetchFails?: number; fetchError?: string
  /** The Mac's daemon was replaced after the first read: it no longer holds the job (unknown_job). */
  jobGone?: boolean
  /** The job's log file there never gets a result line. */
  logNoResult?: boolean
  /** Walnut shortens the last read, gluing the result line to the line before it. */
  readCut?: boolean
  /** After its first read the ended job's reads stop moving: each gives back the offset it was asked (2026-11-24, a 256 KB line). */
  stuck?: boolean
  /** Its load at each host_load call in turn (the last one repeats): a Mac that frees up. */
  loadSeq?: (number | null)[]
  /** The background start fails this many times first, with this error (default: Walnut never took it). */
  startFails?: number; startError?: string
  /** Each run started there in turn ends with these (the last one repeats): busy, then free. */
  resultSeq?: { exit: number; state: string; place?: string; url?: string }[]
  /** Its gh is missing or not signed in (the check before a GitHub run). */
  noGh?: boolean
}

/** A fake `walnut tools call <op> @args.json`: answers from scenario.json, logs every call.
 * `listFails`: host_list drops its answer (hub_timeout) this many times first. */
function fakeWalnut(macs: Mac[], outTgz: string, fleet: { listFails?: number; localIsRemote?: boolean; taskText?: string; cardShape?: boolean; selfHost?: string; execSameHost?: boolean; ghBacklog?: string } = {}): string {
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ macs, outTgz, listFails: fleet.listFails || 0, localIsRemote: !!fleet.localIsRemote, taskText: fleet.taskText, cardShape: !!fleet.cardShape, selfHost: fleet.selfHost, execSameHost: !!fleet.execSameHost, ghBacklog: fleet.ghBacklog }))
  // The runtime running this test runs the fake (bun under `bun --bun vitest`): a run calls it a dozen
  // times and more, and node's start is twice bun's, the most of each run's time on a busy host.
  fs.writeFileSync(path.join(bin, 'walnut'), `#!${process.execPath}
const fs = require('fs'), path = require('path')
const dir = ${JSON.stringify(dir)}
const { macs, outTgz, listFails, localIsRemote, cardShape, selfHost, execSameHost, ghBacklog } = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'))
const [, , tools, call, op, argRef] = process.argv
const args = JSON.parse(fs.readFileSync(argRef.slice(1), 'utf8'))
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ op, args }) + '\\n')
const out = (o) => { process.stdout.write(JSON.stringify(o)); process.exit(0) }
const mac = (h) => macs.find((m) => m.host === h)
const turn = (name) => { const f = path.join(dir, 'turn-' + name); const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0; fs.writeFileSync(f, String(n + 1)); return n }
if (op === 'host_list' && turn('list') < listFails) { process.stderr.write('walnut: hub_timeout: primary server timed out'); process.exit(1) }
// host_list answers an agent compact rows (src/ops/transfer.ts fleetRows); cardShape: the whole card.
if (op === 'host_list') out({ hosts: macs.map((m) => cardShape
  ? { host: m.host, label: m.label || m.host, capabilities: { tags: m.tags || ['macos', 'ios'] }, connection: { connected: m.connected !== false } }
  : { host: m.host, label: m.label || m.host, connected: m.connected !== false, tags: m.tags || ['macos', 'ios'] }) })
const at = (seq, n) => seq[Math.min(n, seq.length - 1)]
if (op === 'host_load') { const n = turn('load'); out({ hosts: macs.map((m) => { const l = m.loadSeq ? at(m.loadSeq, n) : m.loadPerCpu; const b = m.busySeq ? at(m.busySeq, n) : m.cpuBusy; return { host: m.host, known: l != null, loadPerCpu: l, cpuBusy: b ?? null, cpus: m.cpus, ...(m.ownThreads ? { ownThreads: m.ownThreads } : {}) } }) }) }
if (op === 'host_copy') {
  // As the real op: a copy from or to this computer itself is refused. From a devbox,
  // Walnut's own Mac is another host and the copy goes through (localIsRemote).
  if (!localIsRemote && (args.to_host === '__local__' || args.from_host === '__local__')) { process.stderr.write('walnut: Walnut API error (same_host): Both sides are your own host (__local__)'); process.exit(1) }
  // A session on another fleet Mac (selfHost): that Mac is this computer too, refused the same way.
  if (selfHost && (args.to_host === selfHost || args.from_host === selfHost)) { process.stderr.write('walnut: Walnut API error (same_host): Both sides are your own host (' + selfHost + ')'); process.exit(1) }
  if (args.from_host && args.from.endsWith('.log')) {
    // The job's log file in the task's folder there: the whole run, result line last.
    const r = mac(args.from_host).result || { exit: 0, state: 'passed' }
    const body = 'remote-run: simulator X\\napp log noise\\n' + (mac(args.from_host).logNoResult ? '' : '** TEST SUCCEEDED **\\nFLEET_RESULT ' + JSON.stringify({ exit: r.exit, state: r.state, out: '/r/out.tgz', bytes: 99, udid: 'U', xcode: '', runtime: '' }) + '\\n')
    fs.writeFileSync(args.to, body); out({ outcome: 'Copied back.' })
  }
  if (args.from_host) {
    const m = mac(args.from_host), n = path.join(dir, 'fetch-fails')
    const failed = fs.existsSync(n) ? Number(fs.readFileSync(n, 'utf8')) : 0
    if (failed < (m.fetchFails || 0)) { fs.writeFileSync(n, String(failed + 1)); process.stderr.write('walnut: ' + (m.fetchError || 'hub_timeout: primary server timed out')); process.exit(1) }
    fs.copyFileSync(outTgz, args.to); out({ outcome: 'Copied back.' })
  }
  // What was sent, for the test to read.
  fs.copyFileSync(args.from, path.join(dir, 'sent-' + args.to_host + '.tgz'))
  // A big file: the copy answers running first, host_copy_result has the end.
  out({ running: true, copyId: 'hc-' + args.to_host })
}
// As the real ops since 12-20 (execSameHost): no command runs through Walnut on the computer this
// script runs on (a session on this Walnut's own Mac): host_exec there is refused too.
if (execSameHost && !localIsRemote && op.startsWith('host_exec') && args.host === '__local__') { process.stderr.write('walnut: Walnut API error (same_host): This session already runs on this Mac: run the command with your own Bash tool'); process.exit(1) }
if (op === 'task_get') out({ task: { title: (JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8')).taskText) || 'iOS board layout', description: '' } })
if (op === 'host_copy_result') out({ running: false, outcome: 'Copied to ' + args.copy_id })
if (op === 'host_exec' && args.background && turn('start-' + args.host) < (mac(args.host).startFails || 0)) {
  process.stderr.write(mac(args.host).startError || 'walnut: hub_unreachable: "host_exec" needs the Walnut server, which is not answering this host right now.\\nwalnut: host_exec did not reach the Walnut server, so nothing ran on ' + args.host + '; call it again once the server answers.'); process.exit(1)
}
if (op === 'host_exec') {
  // An edit to the script while it runs (a commit, the editor), written in place.
  const edit = path.join(dir, 'edit-script')
  if (args.background && fs.existsSync(edit)) {
    const f = fs.readFileSync(edit, 'utf8')
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('\\nset -uo pipefail\\n', '\\n# ' + 'an inserted comment that moves every later line '.repeat(8) + '\\nset -uo pipefail\\n'))
  }
  // A file the task writes in its checkout while the run is on that Mac (late-file names it).
  const late = path.join(dir, 'late-file')
  if (args.background && fs.existsSync(late)) fs.writeFileSync(fs.readFileSync(late, 'utf8'), 'struct Late {}\\n')
  if (args.background) fs.writeFileSync(path.join(dir, 'run-' + args.host), String(turn('runs-' + args.host)))
  // On this computer the run really leaves its results in the task's folder under HOME (the test's dir).
  const home = args.background && args.host === '__local__' && (args.argv[2].split('D="$HOME/')[1] || '').split('"')[0]
  if (home) { fs.mkdirSync(path.join(dir, home), { recursive: true }); fs.copyFileSync(outTgz, path.join(dir, home, 'out.tgz')) }
  if (!args.background && (mac(args.host) || {}).noGh && args.argv[2].includes(' auth status')) out({ exitCode: 4, running: false })
  // GitHub's line for a macOS runner, as the gh host reads it (ghBacklog: what it prints while it is backed up).
  if (!args.background && args.argv[2].includes(' run list ') && args.argv[2].includes('-s queued')) out({ exitCode: 0, running: false, output: ghBacklog ? ghBacklog + '\\n' : '' })
  out(args.background ? { jobId: 'hx-' + args.host, running: true } : { exitCode: 0, running: false })
}
if (op === 'host_exec_read') {
  const m = mac(args.host)
  const runNo = fs.existsSync(path.join(dir, 'run-' + args.host)) ? Number(fs.readFileSync(path.join(dir, 'run-' + args.host), 'utf8')) : 0
  const r = (m.resultSeq ? at(m.resultSeq, runNo) : m.result) || { exit: 0, state: 'passed' }
  const tail = '** TEST ' + (r.exit ? 'FAILED' : 'SUCCEEDED') + ' **\\nFLEET_RESULT ' + JSON.stringify({ exit: r.exit, state: r.state, out: '/r/out.tgz', bytes: r.state === 'busy' ? 0 : 99, udid: 'U', xcode: r.xcode || '', runtime: r.runtime || '', startedAt: '2026-11-04T05:53:58Z', endedAt: '2026-11-04T06:00:56Z', secs: 418, ...(r.place ? { place: r.place } : {}), ...(r.url ? { where: 'github', url: r.url } : {}), ...(r.state === 'busy' ? {} : { passed: 41, failed: 0, skipped: 2, xcodeSecs: 397 }) }) + '\\n'
  // The run ends while 2 more chunks of its log are still unread.
  if (args.offset === 0) out({ output: 'remote-run: simulator X\\n', nextOffset: 24, outputBytes: 24, running: true })
  if (m.jobGone) { process.stderr.write('walnut: unknown_job: no job ' + args.job_id + ' on this host (finished jobs are kept for an hour; the log file stays)'); process.exit(1) }
  if (m.stuck && args.offset === 24) out({ output: 'app log noise\\n', nextOffset: 24, outputBytes: 38 + tail.length, running: false, more: true })
  if (args.offset === 24) out({ output: 'app log noise\\n', nextOffset: 38, outputBytes: 38 + tail.length, running: false })
  out({ output: m.readCut ? tail.replace('\\nFLEET_RESULT', '\\n\u2026 [Walnut cut: 403 more characters]FLEET_RESULT') : tail, nextOffset: 38 + tail.length, outputBytes: 38 + tail.length, running: false })
}
process.stderr.write('walnut: unknown op ' + op); process.exit(2)
`, { mode: 0o755 })
  return bin
}

function git(...a: string[]): void {
  const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
}

function gitOut(...a: string[]): string {
  const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.trim()
}

/**
 * A bare repo standing in for GitHub, whose main holds the test repo's iOS sources as they are now
 * (committed here first). GitHub's copy of a commit has a sha of its own (its history is
 * rewritten) and the same tree, as GitHub's main and the Mac's main do. `ahead`: GitHub's main has
 * a newer commit on top that changes the iOS sources, so the match is the commit before it.
 */
function github(opts: { ahead?: boolean } = {}): { url: string; sha: string } {
  git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'ios work')
  const url = path.join(dir, 'github.git')
  spawnSync('git', ['init', '-q', '--bare', url])
  const id = ['-c', 'user.name=g', '-c', 'user.email=g@example.com']
  const sha = gitOut(...id, 'commit-tree', gitOut('rev-parse', 'HEAD^{tree}'), '-m', 'the same commit on GitHub')
  let main = sha
  if (opts.ahead) {
    fs.writeFileSync(path.join(repo, 'ios-native/Walnut/Newer.swift'), 'struct Newer {}\n')
    git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'newer ios work')
    main = gitOut(...id, 'commit-tree', gitOut('rev-parse', 'HEAD^{tree}'), '-p', sha, '-m', 'newer on GitHub')
    // This checkout goes back to the older sources: GitHub's main holds them one commit back.
    git('reset', '-q', '--hard', 'HEAD~1')
  }
  git('push', '-q', url, `${main}:refs/heads/main`)
  return { url, sha }
}

function run(args: string[], bin: string, script = SCRIPT, env: Record<string, string> = {}) {
  const r = spawnSync('bash', [script, ...args], {
    cwd: repo, encoding: 'utf8',
    // No wait for a free Mac unless a test asks for one (the script's own default is 30 min).
    // No GitHub to fetch from unless a test makes one (a bare repo standing in for GitHub's main).
    env: { HOME: dir, PATH: guardedPath([bin], process.env.PATH ?? '/usr/bin:/bin'), WALNUT_TASK_DIR: taskDir, IOS_FLEET_RETRY_SECS: '0', IOS_FLEET_LOAD_AGAIN_SECS: '0', IOS_FLEET_AGAIN_TRIES: '9', IOS_FLEET_LOG_POLL_SECS: '0', IOS_FLEET_WAIT_SECS: '0', IOS_FLEET_WAIT_POLL_SECS: '0', IOS_FLEET_GITHUB_URL: path.join(dir, 'no-github.git'), IOS_FLEET_GH_HOST: 'gh-box', ...env },
  })
  const calls = fs.existsSync(path.join(dir, 'calls.jsonl'))
    ? fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { op: string; args: Record<string, unknown> })
    : []
  return { ...r, calls }
}

/**
 * A `date +%s` in `bin` that moves one second each time it is asked (any other form is the real
 * date): a run's wait then ends after a set number of looks, however long the steps between them
 * take on a busy machine.
 */
function steppingClock(bin: string): void {
  const real = spawnSync('bash', ['-c', 'command -v date'], { encoding: 'utf8' }).stdout.trim()
  fs.writeFileSync(path.join(bin, 'date'), `#!/bin/bash
if [ "$*" = "+%s" ]; then f="${dir}/clock"; n=$(cat "$f" 2>/dev/null || echo 1700000000); echo "$((n + 1))" > "$f"; echo "$n"; exit 0; fi
exec ${real} "$@"
`, { mode: 0o755 })
}

/** The out.tgz a finished run leaves on the Mac: a summary and a video. */
function outTgz(): string {
  const src = path.join(dir, 'remote')
  fs.mkdirSync(path.join(src, 'out'), { recursive: true })
  fs.writeFileSync(path.join(src, 'out/summary.json'), JSON.stringify({ result: 'Passed', passedTests: 41, failedTests: 0, skippedTests: 2, totalTestCount: 43 }))
  fs.writeFileSync(path.join(src, 'out/run.mp4'), 'mp4')
  const f = path.join(dir, 'out.tgz')
  spawnSync('tar', ['-czf', f, '-C', src, 'out'])
  return f
}

const listTgz = (f: string) => spawnSync('tar', ['-tzf', f], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort()

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ios-fleet-')))
  repo = path.join(dir, 'repo')
  taskDir = path.join(dir, 'tasks', 'task-1')
  fs.mkdirSync(taskDir, { recursive: true })
  fs.mkdirSync(path.join(repo, 'ios-native/Walnut'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'scripts/lib'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.gitignore'), 'DerivedData/\n')
  fs.writeFileSync(path.join(repo, 'ios-native/Walnut/App.swift'), 'struct App {}\n')
  fs.writeFileSync(path.join(repo, 'scripts/lib/sim-device.sh'), '# helper\n')
  fs.writeFileSync(path.join(repo, 'src/server.ts'), 'export {}\n')
  // Repo files an iOS test reads through #filePath go along; others do not.
  fs.mkdirSync(path.join(repo, 'src/core'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'tests/fixtures/thing'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'ios-native/WalnutTests'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src/core/types.ts'), 'export {}\n')
  fs.writeFileSync(path.join(repo, 'tests/fixtures/thing/a.json'), '{}\n')
  fs.writeFileSync(path.join(repo, 'tests/fixtures/other.json'), '{}\n')
  fs.writeFileSync(path.join(repo, 'ios-native/WalnutTests/RepoTests.swift'),
    'let a = root.appendingPathComponent("tests/fixtures/thing")\nlet b = "src/core/types.ts"\nlet c = "src/missing.ts"\n')
  fs.writeFileSync(path.join(repo, 'ios-native/Walnut/Old.swift'), 'struct Old {}\n')
  git('init', '-q'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base')
  // Uncommitted work goes too; build output git ignores does not.
  fs.writeFileSync(path.join(repo, 'ios-native/Walnut/New.swift'), 'struct New {}\n')
  // A tracked file deleted and not committed yet stays behind, never fails the pack
  // (2026-11-04: tar refused the whole run on one such file).
  fs.rmSync(path.join(repo, 'ios-native/Walnut/Old.swift'))
  fs.mkdirSync(path.join(repo, 'ios-native/DerivedData'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'ios-native/DerivedData/big.o'), 'x')
})
// Every test here runs the script with spawnSync, and back-to-back sync tests never let the
// worker's event loop turn: over a minute of them, vitest's own report to the main process
// timed out ("Timeout calling onTaskUpdate", 2026-11-08). One turn after each test answers it.
afterEach(async () => {
  fs.rmSync(dir, { recursive: true, force: true })
  await new Promise((r) => setTimeout(r, 0))
})

describe('ios-fleet-test.sh', () => {
  it('picks the least loaded iOS Mac, sends the iOS sources, follows the run and brings the results back', () => {
    const bin = fakeWalnut([
      { host: 'mac-busy', loadPerCpu: 4.2 },
      { host: 'mac-mini', loadPerCpu: 0.3 },
      { host: 'laptop', loadPerCpu: 0.1, connected: false },
      { host: 'devbox', loadPerCpu: 0.05, tags: ['linux'] },
      { host: 'mac-two', loadPerCpu: 0.5 },
    ], outTgz())
    const r = run(['--video', 'unit', '--', '-only-testing:WalnutTests/BoardTests'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('not using mac-busy (mac-busy): load 4.2 per CPU, over 2 per CPU')
    expect(r.stderr).toContain('using mac-mini (mac-mini): load 0.3 per CPU')
    // The send came back running; the script waited for its end before starting the run.
    const ops = r.calls.map((c) => c.op)
    expect(ops.indexOf('host_copy_result')).toBeGreaterThan(ops.indexOf('host_copy'))
    expect(ops.indexOf('host_copy_result')).toBeLessThan(ops.indexOf('host_exec'))
    expect(r.calls.find((c) => c.op === 'host_copy_result')!.args).toEqual({ copy_id: 'hc-mac-mini', wait_ms: 60000 })
    expect(r.stderr).toContain('Copied to hc-mac-mini')
    // The sources: ios-native, the shared helpers and the repo files its tests name, the new
    // file included; no build output, no other server code.
    expect(listTgz(path.join(dir, 'sent-mac-mini.tgz'))).toEqual([
      'ios-native/Walnut/App.swift', 'ios-native/Walnut/New.swift', 'ios-native/WalnutTests/RepoTests.swift',
      'scripts/lib/sim-device.sh', 'src/core/types.ts', 'tests/fixtures/thing/a.json',
    ])
    const start = r.calls.find((c) => c.op === 'host_exec' && c.args.background)!
    expect(start.args.host).toBe('mac-mini')
    const line = (start.args.argv as string[])[2]
    expect(line).toContain('.local/state/open-walnut/tasks/task-1/ios-fleet/')
    expect(line).toMatch(/remote-run\.sh" "\$D" unit --video --min-idle 25 --max-load 2 -- -only-testing:WalnutTests\/BoardTests/)
    // Followed from the start to the end, then fetched and unpacked into the task directory.
    expect(r.calls.filter((c) => c.op === 'host_exec_read').map((c) => c.args.offset)).toEqual([0, 24, 38])
    // The terminal gets the lines that matter; the whole log is run.log.
    expect(r.stdout).toContain('** TEST SUCCEEDED **')
    expect(r.stdout).toContain('remote-run: simulator X')
    expect(r.stdout).not.toContain('app log noise')
    const fetch = r.calls.find((c) => c.op === 'host_copy' && c.args.from_host)!
    expect(fetch.args.from_host).toBe('mac-mini')
    const runDir = path.dirname(String(fetch.args.to))
    expect(fs.readFileSync(path.join(runDir, 'out/run.mp4'), 'utf8')).toBe('mp4')
    expect(fs.readFileSync(path.join(runDir, 'run.log'), 'utf8')).toMatch(/simulator X\napp log noise\n\*\* TEST SUCCEEDED \*\*\nFLEET_RESULT /)
    expect(r.stderr).toContain('Passed: 41 passed, 0 failed, 2 skipped of 43')
    expect(r.stderr).toContain(`(video: ${runDir}/out/run.mp4)`)
    // The run's folder on the Mac is removed; this task's build products stay for the next run.
    const clean = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background).at(-1)!
    expect((clean.args.argv as string[])[2]).toMatch(/^rm -rf "\$HOME\/\.local\/state\/open-walnut\/tasks\/task-1\/ios-fleet\/[^"]+"$/)
    expect(r.calls.map((c) => c.op)).not.toContain('task_send')
  })

  // 2026-11-22: host_list's compact rows (tags, connected) read as "no host tagged ios"; both shapes pick.
  it('reads host_list in its whole-card shape as well as its compact rows', () => {
    for (const cardShape of [false, true]) {
      const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.3 }, { host: 'laptop', loadPerCpu: 0.1, connected: false }], outTgz(), { cardShape })
      const r = run(['unit'], bin)
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toContain('using mac-mini (mac-mini): load 0.3 per CPU')
      expect(r.stderr).not.toContain('laptop (laptop)')
    }
  })

  // 2026-11-04, the user: iOS tests go to the other Macs; this Walnut's own Mac only when none can.
  it('this Walnut\'s own Mac comes after every other Mac, however idle, and the run says when it falls back to it', () => {
    const bin = fakeWalnut([
      { host: '__local__', loadPerCpu: 0.01 },
      { host: 'mac-two', loadPerCpu: 0.6 },
      { host: 'mac-mini', loadPerCpu: 0.3, result: { exit: 75, state: 'busy' } },
    ], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    // mac-mini turns out busy: the next Mac takes it, never this one while another can.
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-mini', 'mac-two'])
    const alone = fakeWalnut([
      { host: '__local__', loadPerCpu: 0.2 },
      { host: 'mac-mini', loadPerCpu: 1.5, cpuBusy: 0.9, cpus: 10 },
      { host: 'laptop', loadPerCpu: 0.1, connected: false },
    ], outTgz())
    const r2 = run(['unit'], alone)
    expect(r2.status, r2.stderr).toBe(0)
    expect(r2.stderr).toContain('not using mac-mini (mac-mini): load 1.5 per CPU, 10% CPU idle (1.0 cores), under 25% idle')
    expect(r2.stderr).toMatch(/using __local__ \(__local__\): load 0\.2 per CPU; no other iOS Mac can take the run/)
    // Run on that Mac itself, host_copy refuses a copy to itself (same_host), and then sources
    // out and results back are copied on this computer (2026-11-04: "could not send the
    // sources to __local__").
    expect(r2.stderr).toContain('Copied on this computer to')
    expect(r2.stderr).not.toContain('same_host')
    expect(r2.calls.filter((c) => c.op === 'host_copy' && (c.args.to_host === '__local__' || c.args.from_host === '__local__'))).toHaveLength(2)
    expect(r2.stderr).toContain('Passed: 41 passed')
    // A task on that Mac itself: its task directory IS ~/.local/state/open-walnut/tasks/<id>,
    // so the sources are already where the run reads them; the copy must not refuse to copy a
    // file onto itself (2026-11-15: "SameFileError ... could not send the sources to __local__").
    const ownTask = path.join(dir, '.local', 'state', 'open-walnut', 'tasks', 'task-own')
    fs.mkdirSync(ownTask, { recursive: true })
    const r3 = run(['unit'], alone, SCRIPT, { WALNUT_TASK_DIR: ownTask })
    expect(r3.status, r3.stderr).toBe(0)
    expect(r3.stderr).not.toContain('SameFileError')
    expect(r3.stderr).toContain('Passed: 41 passed')
    // That folder there is this run's folder here, which holds the results: only its sources go.
    const local = r3.calls.filter((c) => c.op === 'host_exec' && !c.args.background && c.args.host === '__local__').map((c) => (c.args.argv as string[])[2])
    expect(local.some((l) => l.includes('/src"'))).toBe(true)
    expect(local.filter((l) => /rm -rf "(\$D|\$HOME\/\.local\/state\/open-walnut\/tasks\/task-own\/ios-fleet\/[^"/]+)"/.test(l))).toEqual([])
  })

  it('a start Walnut never took is asked again; one that may have reached the Mac is not', () => {
    // 2026-11-08: the server was away for a moment, and a run that had waited hours for a
    // calm Mac gave up with "could not start the run".
    const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, startFails: 2 }], outTgz()))
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background)).toHaveLength(3)
    expect(r.stderr).toContain('nothing ran); asking again')
    expect(r.stderr).toContain('Passed: 41 passed')
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-')) fs.rmSync(path.join(dir, f))
    const lost = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, startFails: 1, startError: 'walnut: internal: Walnut API error (503): Walnut lost the Mac while it answered' }], outTgz()))
    expect(lost.status).not.toBe(0)
    expect(lost.calls.filter((c) => c.op === 'host_exec' && c.args.background)).toHaveLength(1)
    expect(lost.stderr).toContain('could not start the run on mac-mini')
  })

  it('a start the replica refused while the Mac was away (needs_leader) is asked again', () => {
    // 2026-11-29: three runs that had waited for a calm Mac gave up on one needs_leader while
    // the Mac's Walnut restarted for a deploy; the replica refuses it before anything reaches the Mac.
    const away = 'walnut: needs_leader: Walnut API error (needs_leader): This needs your Mac, which is not answering right now.'
    const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, startFails: 3, startError: away }], outTgz()))
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background)).toHaveLength(4)
    expect(r.stderr).toContain('(needs_leader, nothing ran); asking again')
    expect(r.stderr).toContain('Passed: 41 passed')
  })

  // 2026-11-08: run from a Linux devbox, the shortcut "copied" the sources onto themselves
  // (SameFileError) because Walnut's own Mac is another machine there.
  it('--here-because keeps the run on the named Mac when its simulator queue sends its lane elsewhere', () => {
    // 2026-11-08: the Mac's queue sent lane b to another Mac while runs had to stay here.
    const w = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1 }], outTgz())
    const r = run(['--host', 'mac-mini', '--here-because', "the other Mac is on hold", 'unit'], w)
    expect(r.status, r.stderr).toBe(0)
    const started = r.calls.filter((c) => c.op === 'host_exec' && c.args.background).at(-1)
    expect(started?.args.argv[2].startsWith(String.raw`export SIM_LANE_B_HERE=the\ other\ Mac\ is\ on\ hold ; D="$HOME/`)).toBe(true)
    const plain = run(['--host', 'mac-mini', 'unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1 }], outTgz()))
    expect(plain.calls.filter((c) => c.op === 'host_exec' && c.args.background).at(-1)?.args.argv[2]).not.toContain('SIM_LANE_B_HERE')
    expect(run(['--here-because', '', 'unit'], w).status).toBe(64)
  })

  it('from another host, Walnut\'s own Mac is reached through host_copy like any Mac', () => {
    const bin = fakeWalnut([{ host: '__local__', loadPerCpu: 0.2 }], outTgz(), { localIsRemote: true })
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).not.toContain('Copied on this computer to')
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.to_host === '__local__')).toHaveLength(1)
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host === '__local__').length).toBeGreaterThanOrEqual(1)
    expect(r.stderr).toContain('Passed: 41 passed')
  })

  it('from a session on another fleet Mac, that Mac is never picked: the run goes to the next one', () => {
    // 2026-12-02: a run from a session on another fleet Mac picked that Mac (the most idle) and died
    // "could not send the sources", as Walnut runs no copy or command on a host through itself.
    const bin = fakeWalnut([
      { host: '__local__', loadPerCpu: 0.3 },
      { host: 'mac-self', loadPerCpu: 0.05 },
      { host: 'mac-two', loadPerCpu: 0.5 },
    ], outTgz(), { localIsRemote: true, selfHost: 'mac-self' })
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('not using mac-self: it is the computer this script runs on')
    expect(r.stderr).not.toContain('could not send the sources')
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-two'])
    // Nothing was left there to clean: no command went to it at all.
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.host === 'mac-self')).toEqual([])
    expect(r.stderr).toContain('Passed: 41 passed')
    // Named with --host, it is refused at once with what to do instead.
    const named = run(['--host', 'mac-self', 'unit'], bin)
    expect(named.status).toBe(64)
    expect(named.stderr).toContain('mac-self is the computer this script runs on')
    // The @ios selector picks: the next Mac takes it.
    const picked = run(['--host', '@ios', 'unit'], bin)
    expect(picked.status, picked.stderr).toBe(0)
    expect(picked.stderr).toContain('not using mac-self: it is the computer this script runs on')
    // The only Mac left is this computer: the wait says so, never "busy".
    const alone = fakeWalnut([{ host: 'mac-self', loadPerCpu: 0.05 }], outTgz(), { localIsRemote: true, selfHost: 'mac-self' })
    const r2 = run(['unit'], alone)
    expect(r2.status).toBe(75)
    expect(r2.stderr).toContain('never this computer (mac-self)')
  })

  // 2026-11-07: a unit run (3a2e35ef) waited 110 minutes for this Mac's load to fall under 0.75 per
  // CPU while 30 to 48% of its CPU was idle. 2026-11-08, the Operations VP: free CPU is only an extra
  // condition; at a backstop of 4 a lease booted at load 48 and the load went to 377, so the line is 2.
  // 2026-11-08: a call app and security agents held a Mac's load at 40 to 80 for hours with a third of
  // its CPU idle. host_load reads the whole load, so a Mac over the line with free CPU is tried after
  // the others, and its own check (remote-run.sh) counts only our share of its load.
  it('free CPU picks among the Macs under the load line of 2 per CPU first; one over it with free CPU comes after', () => {
    const macs = [
      { host: 'mac-a', loadPerCpu: 0.2, cpuBusy: 0.7, cpus: 8 },
      { host: 'mac-b', loadPerCpu: 1.8, cpuBusy: 0.55, cpus: 14 },
      { host: 'mac-e', loadPerCpu: 3.4, cpuBusy: 0.2, cpus: 14 },
      { host: 'mac-c', loadPerCpu: 0.1, cpuBusy: 0.8, cpus: 10 },
      { host: 'mac-d', loadPerCpu: 4.5, cpuBusy: 0.1, cpus: 14 },
    ]
    // Each run reads only its own calls (the fake appends to one file in the test's directory).
    const fresh = () => fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const r = run(['unit'], fakeWalnut(macs, outTgz()))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('using mac-b (mac-b): load 1.8 per CPU, 45% CPU idle (6.3 cores)')
    expect(r.stderr).not.toContain('not using mac-e')
    expect(r.stderr).toContain('not using mac-c (mac-c): load 0.1 per CPU, 20% CPU idle (2.0 cores), under 25% idle')
    expect(r.stderr).not.toContain('not using mac-d')
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-b'])
    // Only Macs over the line: the one with the most free cores, saying why it may still run there.
    fresh()
    const over = macs.filter((m) => m.loadPerCpu > 2)
    const ro = run(['unit'], fakeWalnut(over, outTgz()))
    expect(ro.status, ro.stderr).toBe(0)
    expect(ro.stderr).toContain('using mac-d (mac-d): load 4.5 per CPU, 90% CPU idle (12.6 cores), over 2 per CPU: tried after the others, its own check counts our share of its load')
    // A share in host_load: over the line, our share of the load is judged (mac-d: 4.5 x 1/5 = 0.9),
    // so it counts as under the line and its free cores pick it before mac-b.
    fresh()
    const shared = macs.map((m) => (m.host === 'mac-d' ? { ...m, ownThreads: { ours: 10, others: 40 } } : m))
    const rs = run(['unit'], fakeWalnut(shared, outTgz()))
    expect(rs.status, rs.stderr).toBe(0)
    expect(rs.stderr).toContain('using mac-d (mac-d): load 0.9 per CPU (our share of 4.5), 90% CPU idle (12.6 cores)')
    expect(rs.stderr).not.toContain('tried after the others')
    // Over the ceiling of 6 per CPU the whole load counts, however small our share (2026-11-09: 371
    // on 14 CPUs, 26.5 per CPU, passed as our share while other processes' threads grew with it).
    fresh()
    const peak = [{ host: 'mac-p', loadPerCpu: 26.5, cpuBusy: 0.6, cpus: 14, ownThreads: { ours: 2, others: 98 } }]
    const rp = run(['--wait', '0', 'unit'], fakeWalnut(peak, outTgz()))
    expect(rp.status).toBe(75)
    expect(rp.stderr).toContain('not using mac-p (mac-p): load 26.5 per CPU, 40% CPU idle (5.6 cores), over 6 per CPU, where the whole load counts')
    expect(rp.stderr).not.toContain('our share of 26.5')
    // Over the line with its idle CPU unknown: not tried.
    fresh()
    const ru = run(['--wait', '0', 'unit'], fakeWalnut([{ host: 'mac-u', loadPerCpu: 3, cpus: 14 }], outTgz()))
    expect(ru.status).toBe(75)
    expect(ru.stderr).toContain('not using mac-u (mac-u): load 3 per CPU, over 2 per CPU')
    // --min-idle moves the bar, and the Mac half gets the same bar.
    fresh()
    const r2 = run(['--min-idle', '50', '--wait', '0', 'unit'], fakeWalnut(macs, outTgz()))
    expect(r2.status, r2.stderr).toBe(0)
    expect(r2.stderr).toContain('not using mac-b (mac-b): load 1.8 per CPU, 45% CPU idle (6.3 cores), under 50% idle')
    expect(r2.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-d'])
    expect((r2.calls.find((c) => c.op === 'host_exec' && c.args.background)!.args.argv as string[])[2]).toContain('unit --min-idle 50 --max-load 2 --')
    fresh()
    const r2b = run(['--min-idle', '95', '--wait', '0', 'unit'], fakeWalnut(macs, outTgz()))
    expect(r2b.status).toBe(75)
    fresh()
    const r3 = run(['--min-idle', '10', 'unit'], fakeWalnut(macs, outTgz()))
    expect(r3.status, r3.stderr).toBe(0)
    expect((r3.calls.find((c) => c.op === 'host_exec' && c.args.background)!.args.argv as string[])[2]).toContain('unit --min-idle 10 --max-load 2 --')
    // A bar that is not a number is refused before anything runs.
    for (const bad of [['--min-idle', 'soon'], ['--min-idle', '150'], ['--max-load', 'x']]) {
      fresh()
      const rb = run([...bad, 'unit'], fakeWalnut(macs, outTgz()))
      expect(rb.status, rb.stderr).toBe(64)
      expect(rb.calls.map((c) => c.op)).not.toContain('host_copy')
    }
    // A Mac whose daemon reports no CPU share goes after those that do, by load, and is not refused for it.
    fresh()
    const r4 = run(['unit'], fakeWalnut([{ host: 'mac-old', loadPerCpu: 0.1 }, { host: 'mac-a', loadPerCpu: 2, cpuBusy: 0.5, cpus: 8 }], outTgz()))
    expect(r4.status, r4.stderr).toBe(0)
    expect(r4.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-a'])
  })

  it('an edit to the script while it runs does not change the run (bash reads the whole script first)', () => {
  // 2026-11-04: a commit to this script during a 7-minute run made bash read the rest of
  // the new file from the old offset: "syntax error near unexpected token done", exit 2,
  // after the tests had passed on the Mac.
  const copy = path.join(dir, 'ios-fleet-test.sh')
  fs.copyFileSync(SCRIPT, copy)
  fs.writeFileSync(path.join(dir, 'edit-script'), copy)
  const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1 }], outTgz()), copy)
  expect(fs.readFileSync(copy, 'utf8'), r.stderr).toContain('an inserted comment')
  expect(r.stderr).not.toMatch(/syntax error|command not found/)
  expect(r.status, r.stderr).toBe(0)
  expect(r.stderr).toContain('results: ')
})

  it('the run says how long it took there, on the UTC clock', () => {
    const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1 }], outTgz()))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('ios-fleet: took 418 s there, 2026-11-04T05:53:58Z to 2026-11-04T06:00:56Z (xcodebuild 397 s)')
  })

  it('a Mac that turns out busy hands the run to the next one; a failed run keeps its exit code', () => {
    const bin = fakeWalnut([
      { host: 'mac-mini', loadPerCpu: 0.1, result: { exit: 75, state: 'busy' } },
      { host: 'mac-two', loadPerCpu: 0.2, result: { exit: 65, state: 'failed' } },
    ], outTgz())
    const r = run(['ui'], bin)
    expect(r.status).toBe(65)
    expect(r.stderr).toContain('mac-mini is busy (see its BUSY line above); trying the next Mac')
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-mini', 'mac-two'])
    // Nothing is fetched from the busy one.
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host).map((c) => c.args.from_host)).toEqual(['mac-two'])
  })

  it('a Mac asked again after it was busy keeps the sources it unpacked; a half unpacked folder is unpacked again', () => {
    const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1 }], outTgz()))
    const line = (r.calls.find((c) => c.op === 'host_exec' && c.args.background)!.args.argv as string[])[2]
    // The start line itself, run twice against a run folder whose own remote-run.sh says busy.
    const home = path.join(dir, 'mac-home'), runDir = path.join(home, line.match(/\$HOME\/([^"]+)/)![1])
    const pack = path.join(dir, 'pack'), script = 'ios-native/tests/fleet/remote-run.sh'
    fs.mkdirSync(path.join(pack, path.dirname(script)), { recursive: true }); fs.mkdirSync(path.join(runDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(pack, script), 'exit 75\n'); fs.writeFileSync(path.join(pack, 'a.swift'), 'whole')
    spawnSync('tar', ['-czf', path.join(runDir, 'src.tgz'), '-C', pack, '.'])
    const start = () => spawnSync('/bin/bash', ['-c', line], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    const swift = path.join(runDir, 'src/a.swift'); fs.writeFileSync(swift, 'ha')
    expect(start().status).toBe(75)
    expect(fs.readFileSync(swift, 'utf8')).toBe('whole')
    const before = fs.statSync(swift, { bigint: true }).ctimeNs
    expect(start().status).toBe(75)
    expect(fs.statSync(swift, { bigint: true }).ctimeNs).toBe(before)
  })

  it('a fetch Walnut drops under load is asked again; the results arrive and the Mac is cleaned', () => {
    // 2026-11-03: the Mac ran at load 106, host_copy of the 44 MB out.tgz answered hub_timeout,
    // and the run's folder on the other Mac was removed with the results still in it.
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, fetchFails: 2, result: { exit: 0, state: 'passed', xcode: '26.2', runtime: 'iOS 26.2' } }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('host_copy: Walnut did not answer (hub_timeout); asking again in 0 s')
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host)).toHaveLength(3)
    expect(r.stderr).toContain('ran with Xcode 26.2 and iOS 26.2 on mac-mini')
    expect(r.stderr).toContain('Passed: 41 passed')
    const clean = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background)
    expect(clean).toHaveLength(1)
    expect((clean[0].args.argv as string[])[2]).toMatch(/^rm -rf /)
  })

  // 2026-11-03: a passed run's fetch met the server's restart ("server not running") and the
  // script stopped with exit 74; the same call by hand a few seconds later worked.
  it.each([
    'Walnut server not running at http://127.0.0.1:3456',
    'Walnut daemon socket unreachable at /tmp/open-walnut/agent-gateway.sock: connect ENOENT',
  ])('a deploy restarting Walnut as the results come back is asked again, not given up: %s', (why) => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, fetchFails: 3, fetchError: why, result: { exit: 0, state: 'passed' } }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host)).toHaveLength(4)
    expect(r.stderr).toContain('Passed: 41 passed')
  })

  it('--video with unit says what the video will show; the scratch files are gone at the end', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, result: { exit: 0, state: 'passed' } }], outTgz())
    const r = run(['--video', 'unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('--video with unit records the app idle')
    const runs = fs.readdirSync(path.join(taskDir, 'ios-fleet')).filter((n) => n !== 'DerivedData')
    for (const n of runs) expect(fs.existsSync(path.join(taskDir, 'ios-fleet', n, '.read-err'))).toBe(false)
  })

  it('results that never come back stay on the Mac, with the call that fetches them', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, fetchFails: 99, result: { exit: 0, state: 'passed' } }], outTgz())
    const r = run(['unit'], bin)
    // A pass whose results are not here is not a pass for the caller.
    expect(r.status).toBe(74)
    expect(r.stderr).toContain('the run ended with exit 0 on mac-mini, but its results are still there')
    expect(r.stderr).not.toContain('results: ')
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host)).toHaveLength(9)
    // The line it prints fetches AND unpacks, so a hand-run of it leaves the run as the script would.
    expect(r.stderr).toMatch(/out\.tgz"\}' && tar -xzf '[^']+\/out\.tgz' -C '[^']+'/)
    expect(r.stderr).toMatch(/could not bring the results back from mac-mini; they stay there until fetched: walnut tools call host_copy '\{"from_host": "mac-mini", "from": "~\/\.local\/state\/open-walnut\/tasks\/task-1\/ios-fleet\/[^"]+\/out\.tgz"/)
    // Nothing removed on the Mac.
    expect(r.calls.filter((c) => c.op === 'host_exec' && !c.args.background)).toHaveLength(0)
    // An older remote-run.sh names no versions, and the line is left out.
    expect(r.stderr).not.toContain('ran with')
  })

  it('a Mac whose daemon was replaced no longer holds the job: the rest is read from the job\'s log file there', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.3, jobGone: true }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('mac-mini no longer holds job hx-mac-mini')
    const logCopy = r.calls.find((c) => c.op === 'host_copy' && String(c.args.from).endsWith('.log'))
    expect(logCopy?.args).toMatchObject({ from_host: 'mac-mini', from: '~/.local/state/open-walnut/tasks/task-1/host-exec/hx-mac-mini.log' })
    // The bytes already read are not taken twice; the results still come back.
    const log = fs.readFileSync(path.join(String(fs.readdirSync(path.join(taskDir, 'ios-fleet')).map((d) => path.join(taskDir, 'ios-fleet', d))[0]), 'run.log'), 'utf8')
    expect(log.match(/remote-run: simulator X/g)).toHaveLength(1)
    expect(log).toContain('FLEET_RESULT ')
    expect(r.calls.some((c) => c.op === 'host_copy' && String(c.args.from).endsWith('/out.tgz'))).toBe(true)
  })

  it('reads of an ended job that stop moving end, and the rest is read from the job\'s log file there', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.3, stuck: true }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('reads of job hx-mac-mini stopped moving at offset 24')
    const reads = r.calls.filter((c) => c.op === 'host_exec_read')
    // The whole answer each time, and three reads that do not move before it stops.
    expect(reads.every((c) => c.args._full === true)).toBe(true)
    expect(reads.map((c) => c.args.offset)).toEqual([0, 24, 24, 24])
    expect(r.calls.some((c) => c.op === 'host_copy' && String(c.args.from).endsWith('hx-mac-mini.log'))).toBe(true)
    // What the reads that did not move showed is kept once, never once per read.
    const runDir = path.join(taskDir, 'ios-fleet', fs.readdirSync(path.join(taskDir, 'ios-fleet'))[0]!)
    expect(fs.readFileSync(path.join(runDir, 'run.log'), 'utf8').match(/app log noise/g)?.length ?? 0).toBeLessThanOrEqual(1)
  })

  it('a read Walnut shortened that glues the result line to another: the whole log is read from its file there', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.3, readCut: true }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('reading job hx-mac-mini\'s log file on mac-mini')
    expect(r.calls.some((c) => c.op === 'host_copy' && String(c.args.from).endsWith('/host-exec/hx-mac-mini.log'))).toBe(true)
    // The results still come back.
    expect(r.calls.some((c) => c.op === 'host_copy' && String(c.args.from).endsWith('/out.tgz'))).toBe(true)
  })

  it('a job log that never gets a result line ends the wait with the file\'s place there', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.3, jobGone: true, logNoResult: true }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('left no result line in its log; it is ~/.local/state/open-walnut/tasks/task-1/host-exec/hx-mac-mini.log there')
    // It gave up after the log stopped growing, not on the first look.
    expect(r.calls.filter((c) => c.op === 'host_copy' && String(c.args.from).endsWith('.log')).length).toBeGreaterThan(5)
  })

  it('a refusal that is not a dropped answer is not asked again', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, fetchFails: 99, fetchError: 'Walnut API error (409): may_prompt', result: { exit: 0, state: 'passed' } }], outTgz())
    const r = run(['unit'], bin)
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.from_host)).toHaveLength(1)
    expect(r.stderr).toContain('may_prompt')
    expect(r.calls.filter((c) => c.op === 'host_exec' && !c.args.background)).toHaveLength(0)
  })

  it('no Mac can take it: says why and exits 75 without sending anything', () => {
    const bin = fakeWalnut([{ host: 'mac-busy', loadPerCpu: 2, cpuBusy: 0.95 }, { host: 'devbox', tags: ['linux'], loadPerCpu: 0 }], outTgz())
    const r = run(['unit'], bin)
    expect(r.status).toBe(75)
    expect(r.stderr).toContain('no iOS Mac can take a run now')
    expect(r.stderr).toContain('try again later, or pass --wait, --min-idle or --max-load')
    expect(r.calls.map((c) => c.op)).not.toContain('host_copy')
  })

  it('every Mac busy: it waits its turn, says so once, and runs on the first Mac that frees up', () => {
    // 2026-11-04: a UI test run failed at once (exit 75) while another task's run held the
    // only free Mac; the Macs are shared, so a run queues instead of racing.
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 2, busySeq: [0.9, 0.85, 0.9, 0.1] }], outTgz())
    const r = run(['ui'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60', IOS_FLEET_WAIT_POLL_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('no iOS Mac can take a run now (each is busy, offline, or has no simulator runtime); waiting for one (up to 1 min, asking again every 0 s; --wait 0 does not wait)')
    expect(r.stderr.match(/waiting for one/g)).toHaveLength(1)
    // The same reason is not printed again on every check.
    expect(r.stderr.match(/not using mac-mini/g)).toHaveLength(1)
    expect(r.stderr).toMatch(/a Mac is free after \d+ s of waiting/)
    expect(r.calls.filter((c) => c.op === 'host_load').length).toBeGreaterThanOrEqual(4)
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-mini'])
  })

  it('a Mac whose simulator queue keeps the run\'s place: the place is asked for while the run waits and taken back when it gives up', () => {
    // 2026-12-04: a fleet run never joined lane b's queue, so a task joined by hand and kept a
    // trigger asking for it. The Mac half now joins (remote-run.sh, its result's "place"); here the
    // Mac turns busy after the first try, so no try asks the queue and the wait keeps the place.
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, busySeq: [0.1, 0.9], result: { exit: 75, state: 'busy', place: 'QUEUED position 2 of 3 on lane b' } }], outTgz())
    steppingClock(bin)
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '10', IOS_FLEET_WAIT_POLL_SECS: '0.1', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(75)
    expect(r.stderr).toContain('this run keeps its place in its simulator queue (QUEUED position 2 of 3 on lane b)')
    const fg = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background).map((c) => (c.args.argv as string[])[2])
    const keeps = fg.filter((a) => a.includes('fleet_keep_place'))
    expect(keeps.length).toBeGreaterThanOrEqual(1)
    expect(keeps[0]).toContain('fleet_lent_lane "$HOME/.config/walnut/fleet.env" && fleet_keep_place "${D##*/}" "$D"')
    // Given up: the place goes back before the folder there.
    expect(fg.at(-1)).toMatch(/^D="\$HOME\/\.local\/state\/open-walnut\/tasks\/task-1\/ios-fleet\/[^"]+"; f="\$D\/queued"; .* leave "\$n" .*; rm -rf "\$D"$/)
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background)).toHaveLength(1)
  })

  it('a Mac that answers busy with no place in a queue is never asked to keep one', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, busySeq: [0.1, 0.9], result: { exit: 75, state: 'busy' } }], outTgz())
    steppingClock(bin)
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '3', IOS_FLEET_WAIT_POLL_SECS: '0.1', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(75)
    expect(r.stderr).not.toContain('keeps its place')
    expect(r.calls.filter((c) => c.op === 'host_exec' && JSON.stringify(c.args).includes('fleet_keep_place'))).toHaveLength(0)
  })

  it('a named Mac busy with another run: the run waits for it and goes there once it is free', () => {
    const bin = fakeWalnut([{ host: 'mac-two', loadPerCpu: 0.2, resultSeq: [{ exit: 75, state: 'busy' }, { exit: 75, state: 'busy' }, { exit: 0, state: 'passed' }] }], outTgz())
    const r = run(['--host', 'mac-two', 'unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('every iOS Mac that could take it is busy; waiting for one')
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-two', 'mac-two', 'mac-two'])
    expect(r.stderr).toContain('results: ')
    // The sources went once; the later tries use what is already there.
    expect(r.calls.filter((c) => c.op === 'host_copy' && c.args.to_host)).toHaveLength(1)
    expect(r.stderr.match(/the sources are already on mac-two from an earlier try/g)).toHaveLength(2)
  })

  it('a Mac that stays busy until the wait ends: its copy of the sources there is removed, and the scratch files here', () => {
    // Before, a busy try went straight to the next one, and the unpacked sources stayed on the
    // Mac (maybe someone else's computer) after the run gave up.
    const bin = fakeWalnut([{ host: 'mac-two', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }], outTgz())
    // The wait's clock moves a second per look, not with the packing and the tries (slow under load).
    steppingClock(bin)
    const r = run(['--host', 'mac-two', 'unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '3', IOS_FLEET_WAIT_POLL_SECS: '0.1' })
    expect(r.status, r.stderr).toBe(75)
    expect(r.stderr).toContain('none could take it in the 3 s this run waited')
    // A try at each look the wait allowed (1 s and 2 s waited) and the first one; the look at 3 s ends it.
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background)).toHaveLength(3)
    const clean = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background)
    expect(clean).toHaveLength(1)
    expect(clean[0].args.host).toBe('mac-two')
    // The queue place goes back first (words that need no sent sources), then the folder.
    expect((clean[0].args.argv as string[])[2]).toMatch(/^D="\$HOME\/\.local\/state\/open-walnut\/tasks\/task-1\/ios-fleet\/\d{8}T\d{6}Z-\d+"; f="\$D\/queued"; .* leave "\$n" .*; rm -rf "\$D"$/)
    for (const n of fs.readdirSync(path.join(taskDir, 'ios-fleet'))) {
      expect(fs.existsSync(path.join(taskDir, 'ios-fleet', n, 'src.tgz'))).toBe(false)
      expect(fs.existsSync(path.join(taskDir, 'ios-fleet', n, '.op-args.json'))).toBe(false)
    }
  })

  it('a Mac that said busy goes after one that just became free', () => {
    const bin = fakeWalnut([
      { host: 'mac-a', loadPerCpu: 0.1, result: { exit: 75, state: 'busy' } },
      { host: 'mac-c', loadSeq: [5, 0.3], result: { exit: 0, state: 'passed' } },
    ], outTgz())
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.filter((c) => c.op === 'host_exec' && c.args.background).map((c) => c.args.host)).toEqual(['mac-a', 'mac-c'])
  })

  it('a reason that only changes its load figure is not printed again on every check', () => {
    const bin = fakeWalnut([
      { host: 'mac-hot', loadSeq: [4.5, 5, 5.9] }, // under the ceiling of 6, where the reason itself changes
      { host: 'mac-mini', loadPerCpu: 0.1, resultSeq: [{ exit: 75, state: 'busy' }, { exit: 75, state: 'busy' }, { exit: 0, state: 'passed' }] },
    ], outTgz())
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr.match(/not using mac-hot/g)).toHaveLength(1)
  })

  it('a fleet read Walnut keeps dropping while the run waits is a round with no Mac, not the end of the run', () => {
    // host_list was asked once with no retry: one hub_timeout ended a long wait with exit 1.
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, result: { exit: 0, state: 'passed' } }], outTgz(), { listFails: 9 })
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('could not read the fleet now (hub_timeout); no Mac this round')
    expect(r.calls.filter((c) => c.op === 'host_list')).toHaveLength(10)
  })

  it('no host tagged ios at all: says so at once (69), with nothing to wait for', () => {
    const bin = fakeWalnut([{ host: 'devbox', tags: ['linux'], loadPerCpu: 0 }], outTgz())
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '60' })
    expect(r.status).toBe(69)
    expect(r.stderr).toContain('no host in the fleet is tagged ios (host_list); name a Mac with --host')
    expect(r.stderr).not.toContain('waiting for one')
  })

  it('--wait reads whole minutes in base 10 and refuses a number too long', () => {
    // "08" was a bad octal number to bash's arithmetic, and the script died with exit 1.
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.1, result: { exit: 0, state: 'passed' } }], outTgz())
    const r = run(['--wait', '08', 'unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(run(['--wait', '12345', 'unit'], bin).status).toBe(64)
    // The exit code is not part of the message.
    expect(run(['--wait', 'soon', 'unit'], bin).stderr.trim()).toBe('ios-fleet: --wait takes whole minutes')
  })

  it('the wait has an end: none free within --wait exits 75 and says how long it waited', () => {
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 3, cpuBusy: 0.95 }], outTgz())
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_WAIT_SECS: '1', IOS_FLEET_WAIT_POLL_SECS: '0.2' })
    expect(r.status).toBe(75)
    expect(r.stderr).toContain('none could take it in the 1 s this run waited; try again later, or pass --wait, --min-idle or --max-load')
    expect(r.calls.map((c) => c.op)).not.toContain('host_copy')
    expect(run(['--wait', 'soon', 'unit'], bin).status).toBe(64)
    // An option after the mode would reach the tests, and fail them after the whole build.
    const late = run(['ui', '--stub', '--', '-only-testing:X'], bin)
    expect(late.status).toBe(64)
    expect(late.stderr).toContain('options go before the mode')
  })

  it('--host names the Mac: no picking, and it is used even when busy elsewhere', () => {
    const bin = fakeWalnut([{ host: 'mac-two', loadPerCpu: 0.2 }], outTgz())
    const r = run(['--host', 'mac-two', 'build'], bin)
    expect(r.status, r.stderr).toBe(0)
    expect(r.calls.map((c) => c.op)).not.toContain('host_list')
    expect(r.calls.find((c) => c.op === 'host_exec')!.args.host).toBe('mac-two')
  })

  it('--stub pairs a ui run to the stub on the Mac, and is refused for any other run', () => {
    const bin = fakeWalnut([{ host: 'mac-two', loadPerCpu: 0.2 }], outTgz())
    const r = run(['--host', 'mac-two', '--stub', 'ui', '--', '-only-testing:WalnutUITests/ModelPillHealUITests'], bin)
    expect(r.status, r.stderr).toBe(0)
    const line = (r.calls.find((c) => c.op === 'host_exec' && c.args.background)!.args.argv as string[])[2]
    expect(line).toMatch(/remote-run\.sh" "\$D" ui --stub --min-idle 25 --max-load 2 -- -only-testing:WalnutUITests\/ModelPillHealUITests/)
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const unit = run(['--host', 'mac-two', '--stub', 'unit'], bin)
    expect(unit.status).toBe(64)
    expect(unit.stderr).toContain('--stub pairs a ui run to the stub')
    expect(fs.existsSync(path.join(dir, 'calls.jsonl'))).toBe(false)
  })

  it('on the real checkout, the repo files the iOS tests read are all in what is sent', () => {
    // The iOS tests of this repo: every repo-root file they name exists, so the scan finds it.
    const root = path.resolve(__dirname, '../..')
    const r = spawnSync('bash', ['-c', `ROOT=${JSON.stringify(root)}; eval "$(sed -n '/^repo_refs() {/,/^}/p' ${JSON.stringify(SCRIPT)})"; repo_refs`], { encoding: 'utf8' })
    const refs = r.stdout.trim().split('\n')
    expect(refs).toEqual(expect.arrayContaining(['src/core/types.ts', 'tests/fixtures/ask-list', 'tests/fixtures/inbox-parity']))
  })

  it('refuses before any call when it is not run from a task, or run has no command', () => {
    const bin = fakeWalnut([], outTgz())
    const r = spawnSync('bash', [SCRIPT, 'unit'], { cwd: repo, encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([bin], process.env.PATH ?? '/usr/bin:/bin') } })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('WALNUT_TASK_DIR is not set')
    expect(run(['run'], bin).status).toBe(64)
    expect(fs.existsSync(path.join(dir, 'calls.jsonl'))).toBe(false)
  })
})

describe('remote-run.sh (the Mac half)', () => {
  // Only the refusals are checkable off a Mac; the build itself ran on a real Mac (ios-native/README.md).
  it.skipIf(process.platform === 'darwin')('a machine without Xcode refuses with 69 and still ends with the result line the caller reads', () => {
    const runDir = path.join(dir, 'run')
    const r = spawnSync('bash', [REMOTE, runDir, 'unit'], { encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([], '/usr/bin:/bin'), WALNUT_SIM_UDID: 'THEIRS' } })
    expect(r.status).toBe(69)
    expect(r.stderr).toContain('no full Xcode on this Mac')
    const last = r.stdout.trim().split('\n').pop() ?? ''
    expect(last.startsWith('FLEET_RESULT ')).toBe(true)
    expect(JSON.parse(last.slice('FLEET_RESULT '.length))).toMatchObject({ exit: 69, state: 'missing', bytes: 0, udid: '' })
    // When it ran, in UTC, and for how long, also on a refusal; no counts without a result bundle.
    const res = JSON.parse(last.slice('FLEET_RESULT '.length)) as Record<string, unknown>
    expect(res.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(res.endedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(res.secs).toBeGreaterThanOrEqual(0)
    expect(res).not.toHaveProperty('passed')
    // Nothing of a lock or a simulator was touched.
    expect(fs.existsSync(path.join(dir, 'Library'))).toBe(false)
  })

  it('every variable the result line reads is set in one place only (no other use of the name)', () => {
    // 2026-11-04: the start time shared its name with the "this run started the simulator" flag,
    // which the run later set to the simulator's UDID, so a passed run reported its UDID as startedAt.
    // The refusal above ends before that line, and a real run needs a Mac, so this reads the script.
    const src = fs.readFileSync(REMOTE, 'utf8')
    const printf = src.split('\n').find((l) => l.includes("printf 'FLEET_RESULT")) ?? ''
    const vars = [...printf.matchAll(/"\$([A-Z_][A-Z0-9_]*)"/g)].map((m) => m[1])
    // Set once at the top and then only by the steps that discover them.
    const discovered = new Set(['UDID', 'XCODE', 'RUNTIME_NAME', 'RUN_DIR'])
    const once = vars.filter((v) => !discovered.has(v))
    expect(once).toEqual(['RUN_AT'])
    for (const v of once) {
      const sets = src.split('\n').filter((l) => !l.trim().startsWith('#') && new RegExp(`(^|[\\s;(])${v}=`).test(l))
      expect(sets, `${v} is set more than once`).toHaveLength(1)
    }
  })

  it('an unknown option is refused before anything runs', () => {
    const r = spawnSync('bash', [REMOTE, path.join(dir, 'run'), 'unit', '--bogus'], { encoding: 'utf8', env: { HOME: dir, PATH: guardedPath([], '/usr/bin:/bin') } })
    expect(r.status).toBe(64)
    expect(fs.existsSync(path.join(dir, 'run'))).toBe(false)
  })
})

describe('mac-share.sh (what the Mac half asks of the Mac before it takes anything)', () => {
  // 2026-11-04: a run that fell back to this Walnut's own Mac made a third simulator there
  // ("Walnut Fleet Test", beside the owner's own and their gate lane), and runs went on while the
  // owner was on a call at a load of 736. A call now makes a Mac busy, and an owner's queue can
  // lend fleet runs a lane so they make no simulator of their own.
  const SHARE = path.resolve(__dirname, '../../ios-native/tests/fleet/mac-share.sh')
  const SIMLIB = path.resolve(__dirname, '../../scripts/lib/sim-device.sh')
  const WATCHDOG = path.resolve(__dirname, '../../ios-native/tests/fleet/watchdog.py')
  const UITESTS = path.resolve(__dirname, '../../ios-native/tests/ui/run-ui-tests.sh')
  const sh = (script: string, input = '', env: Record<string, string> = {}) =>
    spawnSync('bash', ['-c', `set -uo pipefail; . "${SIMLIB}"; . "${SHARE}"; ${script}`],
      { encoding: 'utf8', input, env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: dir, TMPDIR: dir, ...env } })
  const line = (app: string, age: string, type: string, name: string) =>
    `   pid 4242(${app}): [0x00012a5500018cfb] ${age} ${type} named: "${name}"  `
  const calls = (lines: string[]) => sh('fleet_call_apps', ['Listed by owning process:', ...lines].join('\n') + '\n').stdout.trim()
  // A fake queue: records every call, lends lane b's device unless FAKE_QUEUE says otherwise.
  const fakeQueue = () => {
    const q = path.join(dir, 'queue.sh')
    fs.writeFileSync(q, [
      '#!/bin/bash',
      `echo "$SIM_LANE $*" >> "${path.join(dir, 'queue.calls')}"`,
      'case "$1" in',
      ' acquire)',
      '   case "${FAKE_QUEUE:-}" in',
      '     wait) echo "WAIT a call is on (zoom.us pid 7) (no lease taken; queued at position 1 on lane b)"; exit 1 ;;',
      '     broken) echo "sim-queue: something broke"; exit 3 ;;',
      '   esac',
      '   echo "ACQUIRED lane $SIM_LANE for $2 (holder pid $4)"; echo "BOOTED lane $SIM_LANE simulator a4dd19a8-bf72-4a5a-870a-6c8208c7dd0e (3s)" ;;',
      ' release) echo "RELEASED lane $SIM_LANE" ;;',
      ' join) [ "${FAKE_QUEUE:-}" = nojoin ] && { echo "BAD name $2"; exit 2; }; echo "QUEUED position 2 of 2 on lane $SIM_LANE" ;;',
      ' leave) echo "LEFT $2" ;;',
      'esac',
    ].join('\n') + '\n')
    return q
  }
  const queueCalls = () => {
    const f = path.join(dir, 'queue.calls')
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n') : []
  }

  it('a call app holding the display awake is a call; the same app with a system-sleep hold is not', () => {
    expect(calls([line('zoom.us', '00:12:09', 'PreventUserIdleDisplaySleep', 'Zoom meeting')])).toBe('zoom.us')
    expect(calls([line('zoom.us', '00:12:09', 'PreventUserIdleSystemSleep', 'Zoom')])).toBe('')
  })

  it('updates, video playback and a hold over 12 hours are not calls', () => {
    expect(calls([
      line('zoom.us', '00:01:00', 'NoDisplaySleepAssertion', 'Zoom update download'),
      line('Google Chrome', '00:03:00', 'PreventUserIdleDisplaySleep', 'Video Wake Lock'),
      line('MSTeams', '13:00:00', 'NoDisplaySleepAssertion', 'call'),
      line('caffeinate', '12:12:59', 'PreventUserIdleDisplaySleep', 'caffeinate command-line tool'),
    ])).toBe('')
  })

  it('any process holding a WebRTC call is one; each app is named once', () => {
    expect(calls([
      line('Google Chrome Helper (Renderer)', '00:03:00', 'PreventUserIdleSystemSleep', 'WebRTC has active PeerConnections'),
      line('MSTeams', '00:20:00', 'NoDisplaySleepAssertion', 'call'),
      line('MSTeams', '00:20:01', 'PreventUserIdleDisplaySleep', 'call'),
    ])).toBe('Google Chrome Helper (Renderer), MSTeams')
  })

  it('reading the call state costs no fixed wait: the 5 s bound does not hold the answer', () => {
    const pm = path.join(dir, 'pmset')
    fs.writeFileSync(pm, `#!/bin/bash\nprintf '%s\\n' 'Listed by owning process:' '${line('zoom.us', '00:00:30', 'PreventUserIdleDisplaySleep', 'm')}'\n`)
    fs.chmodSync(pm, 0o755)
    // The bound's sleep made ten minutes (exec'd, so its kill ends it): a sleep that held the
    // answer's pipe would hold this past the test's own timeout.
    const r = sh('sleep() { exec sleep 600; }; echo "[$(fleet_call_now)]"', '', { FLEET_PMSET: pm })
    expect(r.stdout.trim()).toBe('[zoom.us]')
  })

  it('an owner lends a lane with two lines (export and quotes allowed); one line, lane a or a missing script is refused', () => {
    const env = path.join(dir, 'fleet.env')
    const q = fakeQueue()
    const lent = () => sh(`fleet_lent_lane "${env}"; echo "rc=$? q=$FLEET_LENT_QUEUE l=$FLEET_LENT_LANE e=$FLEET_LENT_ERROR"`).stdout.trim()
    expect(lent()).toBe('rc=0 q= l= e=')
    fs.writeFileSync(env, `WALNUT_FLEET_SIM_QUEUE_SCRIPT=${q}\nWALNUT_FLEET_SIM_LANE=b\n`)
    expect(lent()).toBe(`rc=0 q=${q} l=b e=`)
    fs.writeFileSync(env, `export WALNUT_FLEET_SIM_QUEUE_SCRIPT="${q}"\n  export WALNUT_FLEET_SIM_LANE='b'  \n`)
    expect(lent()).toBe(`rc=0 q=${q} l=b e=`)
    fs.writeFileSync(env, 'WALNUT_FLEET_SIM_LANE=b\n')
    expect(lent()).toBe(`rc=1 q= l= e=${env} names only one of WALNUT_FLEET_SIM_QUEUE_SCRIPT and WALNUT_FLEET_SIM_LANE`)
    fs.writeFileSync(env, `WALNUT_FLEET_SIM_QUEUE_SCRIPT=${q}\nWALNUT_FLEET_SIM_LANE=a\n`)
    expect(lent()).toContain('rc=1 q= l= e=')
    expect(lent()).toContain('not a (the owner\'s own): a')
    fs.writeFileSync(env, `WALNUT_FLEET_SIM_QUEUE_SCRIPT=${q}.gone\nWALNUT_FLEET_SIM_LANE=b\n`)
    expect(lent()).toContain('is not a file')
  })

  it('a lent lane is named in the lock dir before the queue is asked, and the run\'s exit gives it back', () => {
    const q = fakeQueue()
    const lock = path.join(dir, 'lock'); fs.mkdirSync(lock)
    // The run's own shape: take, set the trap, then leave by a refusal-style exit.
    const r = sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b
      fleet_take_lent "20261104T1200 ui" "${lock}"; rc=$?
      trap 'fleet_give_back "${lock}"' EXIT
      echo "pid=$$ rc=$rc device=$WALNUT_SIM_DEVICE lease=$(tr '\\n' ' ' < "${lock}/lease")"; exit 75`)
    expect(r.status).toBe(75)
    const pid = /pid=(\d+)/.exec(r.stdout)?.[1]
    expect(r.stdout).toContain(`rc=0 device=A4DD19A8-BF72-4A5A-870A-6C8208C7DD0E lease=${pid} ${q} b `)
    expect(queueCalls()).toEqual([`b acquire fleet-20261104T1200-ui --pid ${pid}`, `b release --pid ${pid}`])
    expect(fs.existsSync(path.join(lock, 'lease'))).toBe(false)
  })

  it('a queue that lends nothing now is busy (1); a queue that fails is a setup fault (2); neither leaves a lease named', () => {
    const q = fakeQueue()
    const lock = path.join(dir, 'lock'); fs.mkdirSync(lock)
    const take = (mode: string) => sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b; fleet_take_lent run1 "${lock}"; echo "rc=$?"`, '', { FAKE_QUEUE: mode })
    let r = take('wait')
    expect(r.stdout.trim()).toBe('rc=1')
    expect(r.stderr).toContain('WAIT a call is on (zoom.us pid 7)')
    expect(r.stderr).toContain('join the queue first')
    expect(fs.existsSync(path.join(lock, 'lease'))).toBe(false)
    r = take('broken')
    expect(r.stdout.trim()).toBe('rc=2')
    expect(r.stderr).toContain('something broke')
    expect(fs.existsSync(path.join(lock, 'lease'))).toBe(false)
  })

  it('a run keeps a place in the lent queue under the name its lease asks with, and gives it back once', () => {
    // 2026-12-04: fleet runs asked for lane b without joining, so behind any queued name each try
    // was refused "QUEUED: <name> is next" and never got a place; tasks joined by hand and kept a
    // trigger asking for them.
    const q = fakeQueue()
    const runDir = path.join(dir, 'run'); fs.mkdirSync(runDir)
    const r = sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b
      fleet_keep_place "20261204T0751Z-1 ui" "${runDir}"; echo "place=$FLEET_PLACE"
      fleet_leave_place "${runDir}"; fleet_leave_place "${runDir}"`)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe('place=QUEUED position 2 of 2 on lane b')
    expect(queueCalls()).toEqual(['b join fleet-20261204T0751Z-1-ui', 'b leave fleet-20261204T0751Z-1-ui'])
    expect(fs.existsSync(path.join(runDir, 'queued'))).toBe(false)
    // The name the lease asks with is the same one.
    const lock = path.join(dir, 'lock'); fs.mkdirSync(lock)
    sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b; fleet_take_lent "20261204T0751Z-1 ui" "${lock}"`)
    expect(queueCalls()[2]).toMatch(/^b acquire fleet-20261204T0751Z-1-ui --pid \d+$/)
  })

  it('a queue that refuses the join is no fault: no place is kept and nothing is left to take back', () => {
    const q = fakeQueue()
    const runDir = path.join(dir, 'run'); fs.mkdirSync(runDir)
    const r = sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b; fleet_keep_place run1 "${runDir}"; echo "rc=$? place=$FLEET_PLACE"; fleet_leave_place "${runDir}"`, '', { FAKE_QUEUE: 'nojoin' })
    expect(r.stdout.trim()).toBe('rc=0 place=')
    expect(queueCalls()).toEqual(['b join fleet-run1'])
    // No lent lane: no queue is asked at all.
    const n = sh(`FLEET_LENT_QUEUE=; FLEET_LENT_LANE=; fleet_keep_place run1 "${runDir}"; echo "place=$FLEET_PLACE"`)
    expect(n.stdout.trim()).toBe('place=')
    expect(queueCalls()).toHaveLength(1)
  })

  it('a join refused after an earlier try joined still names the place it holds', () => {
    const q = fakeQueue()
    const runDir = path.join(dir, 'run'); fs.mkdirSync(runDir)
    const r = sh(`FLEET_LENT_QUEUE="${q}"; FLEET_LENT_LANE=b; fleet_keep_place run1 "${runDir}"
      FAKE_QUEUE=nojoin fleet_keep_place run1 "${runDir}"; echo "place=$FLEET_PLACE"`)
    expect(r.stdout.trim()).toBe('place=still queued as fleet-run1 from an earlier try (the queue now said: BAD name fleet-run1)')
  })

  it('the caller gives a place back with mac-share.sh\'s own words, which need no sent sources', () => {
    const word = (f: string, v: string) => (fs.readFileSync(f, 'utf8').split('\n').find((l) => l.startsWith(`${v}='`)) ?? '').slice(v.length + 1)
    const mine = word(SHARE, 'FLEET_LEAVE_SH')
    expect(mine.length).toBeGreaterThan(20)
    expect(word(SCRIPT, 'LEAVE_SH')).toBe(mine)
    // The words alone, in a shell with nothing sourced, take the place back.
    const q = fakeQueue()
    const runDir = path.join(dir, 'run'); fs.mkdirSync(runDir)
    fs.writeFileSync(path.join(runDir, 'queued'), `${q}\nb\nfleet-run1\n`)
    const r = spawnSync('bash', ['-c', `D="${runDir}"; ${mine.slice(1, -1)}`], { encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: dir } })
    expect(r.status, r.stderr).toBe(0)
    expect(queueCalls()).toEqual(['b leave fleet-run1'])
    expect(fs.existsSync(path.join(runDir, 'queued'))).toBe(false)
  })

  it('the Mac half keeps its place before anything there can send it away busy, and keeps it only when busy', () => {
    // A source-order guard: every BUSY refusal (load, Simulator open, a deploy, a call, a hold, the
    // night, another run, the queue itself) comes after the join, so each try is one the queue sees.
    const src = fs.readFileSync(REMOTE, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#'))
    const keep = src.findIndex((l) => l.includes('fleet_keep_place '))
    expect(keep).toBeGreaterThan(-1)
    // From the join on, a stop runs place_gone (the later EXIT trap, finish, runs it too).
    expect(src.slice(keep - 2, keep).map((l) => l.trim())).toEqual(['trap place_gone EXIT', "trap 'exit 143' HUP INT TERM"])
    // A hold or the night is no turn to wait in line for: refused before the join, so a run kept
    // queued through it never holds the lane's head (a review found it, 2026-12-04).
    // The hold and the night are mac-share.sh fleet_held_why; the run refuses on its answer.
    // So is a lent lane's spent daily budget (fleet_gate_why, 2026-12-18): it opens again only at 00:00 Pacific.
    const held = src.findIndex((l) => l.includes('WHY=$(fleet_held_why '))
    const gated = src.findIndex((l) => l.includes('WHY=$(fleet_gate_why '))
    const noTurn = (i: number) => i === held + 1 || i === gated + 1
    const busy = src.map((l, i) => (/refuse 75 /.test(l) ? i : -1)).filter((i) => i >= 0)
    expect(busy.filter(noTurn)).toHaveLength(2)
    for (const i of busy) {
      if (noTurn(i)) expect(i, src[i]).toBeLessThan(keep)
      else expect(i, src[i]).toBeGreaterThan(keep)
    }
    expect(busy.filter((i) => !noTurn(i)).length).toBeGreaterThan(4)
    expect(src.findIndex((l) => l.includes('fleet_take_lent '))).toBeGreaterThan(keep)
    // Only a busy refusal keeps it; every other end (a refusal, a finished or stopped run) gives it back.
    const refuse = src.slice(src.findIndex((l) => l.startsWith('refuse()')), src.findIndex((l) => l.startsWith('refuse()')) + 9).join('\n')
    expect(refuse).toContain('[ "$3" != busy ] || { KEEP_PLACE=1;')
    expect(refuse).toMatch(/\n  place_gone; result "\$1" "\$3"; exit "\$1"\n\}/)
    expect(src[src.findIndex((l) => l.startsWith('finish()')) + 1].trim()).toBe('place_gone')
  })

  it('the watchdog gives a lent lane back once the run is killed outright, and only then', () => {
    const q = fakeQueue()
    const lock = path.join(dir, 'lock'); fs.mkdirSync(lock)
    const run = spawn('sleep', ['30'], { stdio: 'ignore' })
    const pid = String(run.pid)
    fs.writeFileSync(path.join(lock, 'pid'), `${pid}\n`)
    fs.writeFileSync(path.join(lock, 'lease'), `${pid}\n${q}\nb\n`)
    // Alive past the watchdog's max time: it touches nothing.
    let w = spawnSync('python3', [WATCHDOG, pid, lock, '1'], { encoding: 'utf8', timeout: 20000 })
    expect(w.status).toBe(0)
    expect(queueCalls()).toEqual([])
    expect(fs.existsSync(path.join(lock, 'lease'))).toBe(true)
    // Killed with no trap run: the lease goes back and the lock is freed.
    run.kill('SIGKILL')
    w = spawnSync('python3', [WATCHDOG, pid, lock, '60'], { encoding: 'utf8', timeout: 20000 })
    expect(w.status).toBe(0)
    expect(queueCalls()).toEqual([`b release --pid ${pid}`])
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('a lease file naming another pid is left alone by the watchdog', () => {
    const q = fakeQueue()
    const lock = path.join(dir, 'lock'); fs.mkdirSync(lock)
    fs.writeFileSync(path.join(lock, 'lease'), `999999\n${q}\nb\n`)
    const w = spawnSync('python3', [WATCHDOG, '999998', lock, '60'], { encoding: 'utf8', timeout: 20000 })
    expect(w.status).toBe(0)
    expect(queueCalls()).toEqual([])
  })

  it('a UI run whose caller holds the simulator takes no lane lock of the machine (lane a is the owner\'s)', () => {
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'xcodegen'), '#!/bin/bash\nexit 1\n'); fs.chmodSync(path.join(bin, 'xcodegen'), 0o755)
    const locks = path.join(dir, 'locks'); fs.mkdirSync(locks)
    const ui = (held: string) => spawnSync('bash', [UITESTS], {
      encoding: 'utf8', timeout: 30000,
      env: { PATH: guardedPath([], `${bin}:/usr/bin:/bin`), HOME: dir, TMPDIR: dir,
        WALNUT_SIM_UDID: 'A4DD19A8-BF72-4A5A-870A-6C8208C7DD0E', WALNUT_SIM_LOCK_DIR: locks,
        ...(held ? { WALNUT_UITEST_LEASE_HELD: held } : {}) },
    })
    let r = ui('1')
    expect(r.stdout).toContain('simulator held by the caller (WALNUT_UITEST_LEASE_HELD=1)')
    expect(r.stderr).toContain('xcodegen generate failed')
    expect(fs.readdirSync(locks)).toEqual([])
    // Without it the run takes lane a's lock (and gives it back at its exit), as before.
    r = ui('')
    expect(r.stdout).toContain('simulator lease held')
    expect(r.stdout).not.toContain('held by the caller')
  })

  // 2026-11-08: an iPhone voice recording run went to another person's Mac.
  // 2026-11-11: a board test was refused there because its task quoted the user's "voice" message.
  it('a run is an audio run by the tests it runs, never by the words of its task', () => {
    const macs = [{ host: 'mac-mini', loadPerCpu: 0.3 }]
    // The command line the whole script sends to the Mac, without its shell quoting.
    const sent = (args: string[], taskText?: string, env: Record<string, string> = {}) => {
      fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
      const r = run(args, fakeWalnut(macs, outTgz(), { taskText }), SCRIPT, env)
      expect(r.status, r.stderr).toBe(0)
      // The task's words are never read for it.
      expect(r.calls.some((c) => c.op === 'task_get')).toBe(false)
      return (r.calls.find((c) => c.op === 'host_exec' && c.args.background)!.args.argv as string[])[2].replace(/\\/g, '')
    }
    // An audio run is refused before any Mac is asked: no Mac of the fleet may make a sound.
    const refused = (args: string[], taskText?: string) => {
      fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
      const r = run(args, fakeWalnut(macs, outTgz(), { taskText }), SCRIPT)
      expect(r.status, r.stderr).toBe(64)
      expect(r.calls.some((c) => c.op === 'host_exec')).toBe(false)
      return r.stderr
    }
    // The judge itself (one python call each; the whole script is run only a few times below,
    // since a run of it costs seconds on a loaded CI runner).
    const why = (...args: string[]) => {
      const r = spawnSync('python3', [AUDIO, path.join(repo, 'ios-native'), ...args], { encoding: 'utf8' })
      expect(r.status, r.stderr).toBe(0)
      return r.stdout.trim()
    }
    const ui = path.join(repo, 'ios-native/WalnutUITests')
    fs.mkdirSync(ui, { recursive: true })
    fs.writeFileSync(path.join(ui, 'VoiceDictationUITests.swift'), 'final class VoiceDictationUITests: XCTestCase {}\n')
    fs.writeFileSync(path.join(ui, 'BoardRingTapUITests.swift'), 'final class BoardRingTapUITests: XCTestCase {}\n')
    const unit = path.join(repo, 'ios-native/WalnutTests')
    // A logic test of voice code names the audio types and starts nothing.
    fs.writeFileSync(path.join(unit, 'VoiceSessionDiagnosisTests.swift'),
      'final class VoiceSessionDiagnosisTests: XCTestCase {\n  // AVAudioRecorder( in a comment starts nothing\n  let code = AVAudioSession.ErrorCode.isBusy\n}\n')

    // The class of the bug: the judge is given the run and nothing of the task, so no words
    // about voice or sound can make a board run an audio run. The script hands it exactly that.
    const src = fs.readFileSync(SCRIPT, 'utf8')
    expect(src).not.toMatch(/task_get/)
    expect(src).toContain('lib/ios-run-audio.py" "$ROOT/ios-native" "$MODE"')
    const voiceWords = 'Evan, his words exactly (voice, 11-11): microphone, dictation, speech, STT, Siri, audio, \u8bed\u97f3, \u9ea6\u514b\u98ce, \u5f55\u97f3, \u58f0\u97f3'
    expect(sent(['unit', '--', '-only-testing:WalnutTests/RepoTests'], voiceWords)).not.toContain('--audio')

    // What the run does decides. A build never is one; a board test is not.
    expect(why('build')).toBe('')
    expect(why('unit')).toBe('')
    expect(why('unit', '-only-testing:WalnutTests/RepoTests')).toBe('')
    expect(why('ui', '-only-testing:WalnutUITests/BoardRingTapUITests')).toBe('')
    // A UI test of a voice screen opens the microphone in the app; the whole suite holds it.
    expect(why('ui', '-only-testing:WalnutUITests/VoiceDictationUITests')).toBe('it runs VoiceDictationUITests, a voice test')
    expect(why('ui')).toContain('VoiceDictationUITests')
    expect(why('ui', '-skip-testing:WalnutUITests/VoiceDictationUITests')).toBe('')
    expect(why('ui', '-skip-testing:WalnutUITests')).toBe('')
    // A unit test counts only when its source starts audio hardware, whatever its name.
    expect(why('unit', '-only-testing:WalnutTests/VoiceSessionDiagnosisTests')).toBe('')
    fs.writeFileSync(path.join(unit, 'RecorderTests.swift'), 'final class RecorderTests: XCTestCase {\n  func testIt() { _ = try? AVAudioRecorder(url: u, settings: [:]) }\n}\n')
    expect(why('unit')).toBe('RecorderTests starts audio hardware (AVAudioRecorder)')
    expect(why('unit', '-only-testing:WalnutTests/RepoTests')).toBe('')
    // 2026-11-26: a reply test recorded through the letter's mic on a Mac where a person sat; its
    // class and test names said nothing of voice. A UI test that TAPS a mic control counts, through
    // a helper of any file (a nested function inside it too), at the mic's frame as well; one that
    // only reads where the mic sits does not, and skipping the tapping tests leaves none.
    fs.writeFileSync(path.join(ui, 'ReplyUITests.swift'), [
      'final class ReplyUITests: XCTestCase {',
      '  func testTakeGivenUp() async throws { try await discard(app, mic: "inbox.letter.mic") }',
      '  func testPillWidth() { XCTAssertLessThan(pill.frame.maxX, app.buttons["chat.mic"].frame.minX, "runs into the mic") }',
      '  func testSlowPull() { app.buttons["inbox.send"].tap() } // not the mic: .tap() of "chat.mic"',
      '  func testTapBesideTheField() { let micFrame = element(app, "chat.mic").frame; origin.withOffset(CGVector(dx: micFrame.midX, dy: micFrame.midY)).tap() }',
      '  private func discard(_ app: XCUIApplication, mic: String) async throws {',
      '    func left() -> String { "(no sentence)" }',
      '    try await speak(app, mic: mic)',
      '  }',
      '}',
    ].join('\n'))
    fs.writeFileSync(path.join(ui, 'SharedSteps.swift'),
      'extension XCTestCase {\n  func speak(_ app: XCUIApplication, mic: String) async throws {\n    let mic = app.buttons[mic]\n    mic.tap()\n  }\n}\n')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests/testTakeGivenUp')).toBe('it runs ReplyUITests/testTakeGivenUp, which taps the microphone')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests/testTapBesideTheField')).toBe('it runs ReplyUITests/testTapBesideTheField, which taps the microphone')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests/testPillWidth')).toBe('')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests/testSlowPull')).toBe('')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests')).toContain('which taps the microphone')
    expect(why('ui', '-only-testing:WalnutUITests/ReplyUITests', '-skip-testing:WalnutUITests/ReplyUITests/testTakeGivenUp',
      '-skip-testing:WalnutUITests/ReplyUITests/testTapBesideTheField')).toBe('')
    // A command is judged by the tests it names, else by its own words.
    expect(why('run', 'xcodebuild', 'test', '-only-testing:WalnutUITests/VoiceDictationUITests')).toContain('VoiceDictationUITests')
    expect(why('run', 'bash', 'tests/voice/record.sh')).toBe('its command names "voice"')
    expect(why('run', 'bash', 'tests/passwords/autofill-e2e.sh')).toBe('')

    // The script refuses what the judge names, and the caller's own word too, before any Mac is asked;
    // a run judged no audio run still goes out, with no --audio.
    expect(refused(['ui', '--', '-only-testing:WalnutUITests/VoiceDictationUITests'], 'Board layout')).toMatch(/it runs VoiceDictationUITests, a voice test\): no Mac of the fleet runs one/)
    expect(refused(['--audio', 'records a memo', 'unit', '--', '-only-testing:WalnutTests/RepoTests'], 'Board layout')).toMatch(/records a memo\): no Mac of the fleet runs one.*GitHub Actions' iOS UI job/)
    expect(sent(['ui', '--', '-only-testing:WalnutUITests/BoardRingTapUITests'], 'Board layout')).not.toContain('--audio')
  })

  it('the Mac half refuses an audio run on every Mac, and a Mac on hold or in its quiet nights', () => {
    const src = fs.readFileSync(REMOTE, 'utf8')
    // Every Mac, marked or not, and as failed: a busy refusal would send it on to the next Mac.
    expect(src).toMatch(/\n  if \[ -n "\$AUDIO_WHY" \]; then\n    refuse 64 "this run touches voice, the microphone or audio \(\$AUDIO_WHY\): no Mac of the fleet runs one/)
    // Every refusal that keeps a person's Mac theirs is skipped only on a CI runner nobody sits at
    // (--runner, .github/workflows/ios-fleet.yml), and all of them are in that one block.
    const block = src.slice(src.indexOf('if [ "$RUNNER" = 0 ]; then\n'), src.indexOf('\nfi\nexport SIM_TEST_AUDIO='))
    for (const s of ['fleet_lent_lane "$HOME', 'refuse 64 "this run touches voice', 'WHY=$(fleet_held_why "$HOLD_DIR")',
      'fleet_keep_place', 'WHY=$(fleet_busy_why "$MIN_IDLE" "$MAX_LOAD"']) expect(block, s).toContain(s)
    // What those two ask: mac-share.sh, where --can-start asks it too.
    const share = fs.readFileSync(SHARE, 'utf8')
    const fn = (name: string) => share.slice(share.indexOf(`${name}() {`), share.indexOf('\n}\n', share.indexOf(`${name}() {`)))
    for (const s of ['for hf in "$HOME/.config/walnut/hold"', 'NIGHT-QUIET']) expect(fn('fleet_held_why'), s).toContain(s)
    for (const s of ['why=$(fleet_cpu_busy', 'pgrep -x Simulator', 'why=$(fleet_deploy_now)', 'why=$(fleet_call_now)']) expect(fn('fleet_busy_why'), s).toContain(s)
    expect(src.match(/RUNNER=1/g)?.length, 'only --runner sets it').toBe(1)
    expect(src).toContain('    --runner) RUNNER=1 ;;')
    expect(src).not.toMatch(/AUDIO_WHY[^\n]*no-audio|refuse 75 "BUSY: this run touches voice/)
    // A run judged no audio run says so to the lent queue, which must not guess from the task's words.
    expect(src).toContain('[ -n "$AUDIO_WHY" ] || export SIM_TEST_NOT_AUDIO=')
    // A Mac on hold, or in its quiet nights (2026-11-08, the user: a computer at home made sound at night).
    expect(share).toContain('for hf in "$HOME/.config/walnut/hold" ${1:+"$1/HOLD"}; do')
    expect(share).toContain('22|23|00|01|02|03|04|05|06|07) echo "this Mac runs nothing from 22:00 to 08:00 Pacific')
  })

  it('the Mac half keeps the load line, then memory, then free CPU (fleet_cpu_busy)', () => {
    const busy = (...a: string[]) => sh(`fleet_cpu_busy ${a.map((x) => `'${x}'`).join(' ')}`).stdout.trim()
    // 2026-11-08: load 48 on 14 CPUs with 45% idle waits; free CPU never replaces the load.
    expect(busy('45', '48', '14', '25', '2')).toBe('load 48 on 14 CPUs is over 2 per CPU')
    expect(busy('45', '28', '14', '25', '2', '1 0 0 2000')).toBe('')
    expect(busy('20', '1', '14', '25', '2')).toBe('only 20% of the CPU is idle (2.8 of 14 cores), under 25%')
    // Memory tight by the load watchdog's rule: pressure warn, the compressor at 14 GB, or swap 80% full at 10 GB.
    expect(busy('90', '1', '14', '25', '2', '2 0 0 0')).toBe('memory is tight (pressure level 2, swap 0/0MB, compressor 0MB)')
    expect(busy('90', '1', '14', '25', '2', '1 0 0 14336')).toContain('memory is tight')
    expect(busy('90', '1', '14', '25', '2', '1 900 1000 10240')).toContain('memory is tight')
    // A fifth field: a look run with nobody at the Mac goes by the pressure level and paging (2026-12-28).
    expect(busy('90', '1', '14', '25', '2', '1 6001 7168 13228 999')).toBe('')
    expect(busy('90', '1', '14', '25', '2', '1 6001 7168 13228 1000')).toBe('memory is tight (1000 pages are swapped a second)')
    expect(busy('90', '1', '14', '25', '2', '2 0 0 0 0')).toBe('memory is tight (pressure level 2, swap 0/0MB, compressor 0MB)')
    expect(fs.readFileSync(REMOTE, 'utf8')).toMatch(/&& fleet_away; then FLEET_LOOK_AWAY=1; MAX_LOAD=/)
    expect(busy('90', '1', '14', '25', '2', '1 900 1000 9000')).toBe('')
    // An idle share or a memory reading that could not be read does not block.
    expect(busy('', '10', '14', '25', '2', '')).toBe('')
    expect(sh('fleet_mem').status).toBe(0)
    // The Mac half reads it before it takes anything, with the load line of 2 by default.
    const src = fs.readFileSync(REMOTE, 'utf8')
    const share = fs.readFileSync(SHARE, 'utf8')
    expect(share).toContain('why=$(fleet_cpu_busy "$(fleet_idle_pct 5)" "$3" "$4" "$1" "$2" "$(fleet_mem)")')
    expect(src).toContain('WHY=$(fleet_busy_why "$MIN_IDLE" "$MAX_LOAD" "$LOAD1" "$CPUS" "$OWN_LOAD_NOTE"')
    expect(src).toContain('MIN_IDLE=25; MAX_LOAD=2;')
    expect(share.indexOf('why=$(fleet_cpu_busy')).toBeLessThan(share.indexOf('why=$(fleet_call_now)'))
  })

  it('a production deploy building on the Mac makes it busy; a record its runner left does not', () => {
    const q = path.join(dir, 'dq')
    fs.mkdirSync(path.join(q, 'runner.lock'), { recursive: true })
    const now = (pid: string) => {
      fs.writeFileSync(path.join(q, 'runner.lock', 'pid'), pid)
      return sh('echo "[$(fleet_deploy_now)]"', '', { WALNUT_DEPLOY_QUEUE_DIR: q }).stdout.trim()
    }
    // The runner: a live process whose command names deploy-committed (as dq_runner_pid reads it).
    const runner = spawn('bash', ['-c', 'sleep 60; : deploy-committed.sh'], { stdio: 'ignore' })
    try {
      expect(now(String(runner.pid))).toBe('[]') // no deploy running: no `current`
      fs.writeFileSync(path.join(q, 'current'), '5f32e967f31b0aa4c8055f045970710ada256f3b 1794257932 /x/logs/a.log\n')
      expect(now(String(runner.pid))).toBe('[5f32e967f31b]')
      // A live process that is not the runner (its pid given to another since): no deploy.
      expect(now(String(process.pid))).toBe('[]')
    } finally { runner.kill() }
    // A runner that is gone, and pids that would signal a group or launchd, count as no deploy.
    const dead = spawnSync('/bin/sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim()
    for (const p of [dead, '0', '1', '', 'x1']) expect(now(p), `pid ${p}`).toBe('[]')
    const src = fs.readFileSync(REMOTE, 'utf8')
    expect(fs.readFileSync(SHARE, 'utf8')).toContain('why=$(fleet_deploy_now)')
    expect(src.indexOf('WHY=$(fleet_busy_why')).toBeLessThan(src.indexOf('simctl create'))
  })

  it('the Mac half asks before it takes a simulator, and never powers a lent one itself', () => {
    const src = fs.readFileSync(REMOTE, 'utf8')
    const at = (s: string) => src.indexOf(s)
    expect(at('WHY=$(fleet_busy_why')).toBeGreaterThan(0)
    // The owner's file is read first (a run keeps its queue place before any BUSY check); the lease
    // is asked for only after every check.
    expect(at('fleet_lent_lane "$HOME/.config/walnut/fleet.env"')).toBeGreaterThan(0)
    expect(at('elif [ -n "$FLEET_LENT_LANE" ]; then')).toBeGreaterThan(at('WHY=$(fleet_busy_why'))
    expect(at('elif [ -n "$FLEET_LENT_LANE" ]; then')).toBeGreaterThan(at('fleet_lent_lane "$HOME'))
    expect(at('simctl create')).toBeGreaterThan(at('elif [ -n "$FLEET_LENT_LANE" ]; then'))
    expect(src).toContain('if [ -z "$LENT" ] && /usr/bin/xcrun simctl boot "$UDID"')
    expect(src).toContain('ui) WALNUT_UITEST_LEASE_HELD=1 ')
  })
})

// 2026-12-07, the Walnut VP: a task whose simulator run the Macs' gate held back for an hour (one
// recording waited 20 hours) goes to a GitHub macOS runner, but only with sources GitHub's main
// holds: a task's unlanded work is never pushed to be tested.
describe('a GitHub macOS runner', () => {
  it('makes a plain iPhone on the newest runtime that has one, never a runtime of another shape of phone', () => {
    const src = fs.readFileSync(REMOTE, 'utf8')
    const picker = /simctl list -j runtimes available \| \/usr\/bin\/python3 -c '\n([\s\S]*?)'\)/.exec(src)?.[1] ?? ''
    const runtime = (version: string, names: string[], id = version) => ({
      platform: 'iOS', isAvailable: true, version, identifier: `iOS-${id}`,
      supportedDeviceTypes: names.map((name) => ({ name, identifier: name.replaceAll(' ', '-'), productFamily: name.startsWith('iPad') ? 'iPad' : 'iPhone' })),
    })
    const pick = (...runtimes: unknown[]) => {
      const r = spawnSync('python3', ['-c', picker], { input: JSON.stringify({ runtimes }), encoding: 'utf8' })
      return r.stdout.trim() || r.stderr
    }
    const plain = ['iPhone 11', 'iPhone 17 Pro', 'iPhone 17', 'iPhone SE (3rd generation)', 'iPad Air']
    // The xcode-27 image: its newest runtime is the iPhone Duo's own (iOS-27-2-iPhone19-4).
    expect(pick(runtime('27.2', ['iPhone Duo'], '27-2-iPhone19-4'), runtime('27.1', plain), runtime('26.5', plain))).toBe('iOS-27.1 iPhone-17')
    expect(pick(runtime('26.5', plain), runtime('26.10', plain))).toBe('iOS-26.10 iPhone-17')
    expect(pick(runtime('27.2', ['iPhone Duo']))).toBe('iOS-27.2 iPhone-Duo')
  })

  const ghBox = (url = 'https://github.com/o/r/actions/runs/7') => ({ host: 'gh-box', tags: ['linux'], result: { exit: 0, state: 'passed', url } })
  const starts = (r: ReturnType<typeof run>) => r.calls.filter((c) => c.op === 'host_exec' && c.args.background)
  const line = (c: { args: Record<string, unknown> }) => (c.args.argv as string[])[2]
  const clock = () => path.join(taskDir, 'ios-fleet', '.macs-refused')

  it('takes the run once the Macs have refused it for --github-after, at the commit of GitHub main that holds its sources', () => {
    const gh = github({ ahead: true })
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy', place: 'lane b: 2nd in line' } }, ghBox()], outTgz())
    steppingClock(bin)
    // The wait (5 s) ends before the hour (here 6 s); with no --wait given it lasts until GitHub takes the run.
    const r = run(['--video', 'ui', '--', '-only-testing:WalnutUITests/BoardRingTapUITests'], bin, SCRIPT,
      { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_WAIT_SECS: '5', IOS_FLEET_GITHUB_AFTER_SECS: '6', IOS_FLEET_WAIT_POLL_SECS: '0', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain(`these iOS sources are GitHub main's ${gh.sha.slice(0, 12)} too`)
    expect(r.stderr).toMatch(/then a GitHub macOS runner takes it/)
    expect(r.stderr).not.toContain("GitHub's macOS runners are backed up")
    expect(r.stderr).toMatch(/every iOS Mac that could take it is busy, for \d+ s: it runs on a GitHub macOS runner instead, at GitHub main /)
    const s = starts(r)
    expect(s.length).toBeGreaterThan(1)
    expect(s.slice(0, -1).every((c) => c.args.host === 'mac-mini')).toBe(true)
    const last = s.at(-1)!
    expect(last.args.host).toBe('gh-box')
    // Only its own script comes out of the sources there; the run is the matched commit, never this checkout.
    expect(line(last)).toContain('-C "$D/src" ios-native/tests/fleet/github-run.sh && exec /bin/bash "$D/src/ios-native/tests/fleet/github-run.sh" "$D" ')
    expect(line(last)).toContain(`github-run.sh" "$D" ${gh.sha} ui --video -- -only-testing:WalnutUITests/BoardRingTapUITests`)
    // The Mac whose queue kept its place gives it back and loses the run's folder, before GitHub starts.
    const ops = r.calls.map((c) => c)
    const give = ops.findIndex((c) => c.op === 'host_exec' && !c.args.background && c.args.host === 'mac-mini' && line(c).includes(' leave ') && line(c).includes('rm -rf'))
    expect(give).toBeGreaterThan(-1)
    expect(give).toBeLessThan(ops.indexOf(last))
    expect(r.stderr).toContain('ran on a GitHub macOS runner: https://github.com/o/r/actions/runs/7')
    // This result does not say the run ended (it outlasted its caller): Walnut hears of no read.
    expect(r.calls.some((c) => c.op === 'api')).toBe(false)
    const fetch = r.calls.find((c) => c.op === 'host_copy' && c.args.from_host === 'gh-box')!
    expect(fs.readFileSync(path.join(path.dirname(String(fetch.args.to)), 'out/run.mp4'), 'utf8')).toBe('mp4')
    expect(fs.existsSync(clock())).toBe(false)
  })

  it("stays in the Macs' line while GitHub's macOS runners are backed up, for another --github-after at most", () => {
    const gh = github({ ahead: true })
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy', place: 'lane b: 2nd in line' } }, ghBox()], outTgz(), { ghBacklog: 'BACKLOG 2 14' })
    steppingClock(bin)
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_WAIT_SECS: '5', IOS_FLEET_GITHUB_AFTER_SECS: '6',
      IOS_FLEET_GH_BACKLOG_HOLD_SECS: '20', IOS_FLEET_GH_BACKLOG_CHECK_SECS: '0', IOS_FLEET_WAIT_POLL_SECS: '0', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    const held = r.stderr.indexOf("GitHub's macOS runners are backed up (2 runs of ours waiting there for a runner, the oldest 14 min): a run sent there now would wait behind them, so this one stays in the Macs' line")
    expect(held, r.stderr).toBeGreaterThan(-1)
    expect(r.stderr.split("GitHub's macOS runners are backed up").length).toBe(2)
    const went = r.stderr.search(/every iOS Mac that could take it is busy, for (\d+) s: it runs on a GitHub macOS runner instead/)
    expect(went).toBeGreaterThan(held)
    // It went once the hold was spent: refused for the hour (6 s here) and the hold (20 s) together.
    expect(Number(r.stderr.slice(went).match(/for (\d+) s:/)![1])).toBeGreaterThanOrEqual(26)
    const looks = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background && line(c).includes('-s queued'))
    expect(looks.length).toBeGreaterThan(1)
    expect(looks.every((c) => c.args.host === 'gh-box' || c.args.host === '__local__')).toBe(true)
    expect(starts(r).at(-1)!.args.host).toBe('gh-box')
  })

  it('a held run whose --wait is spent goes to GitHub after all, never "none could take it"', () => {
    const gh = github({ ahead: true })
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy', place: 'lane b: 2nd in line' } }, ghBox()], outTgz(), { ghBacklog: 'BACKLOG 1 9' })
    steppingClock(bin)
    const r = run(['--wait', '1', 'unit'], bin, SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_WAIT_SECS: '10', IOS_FLEET_GITHUB_AFTER_SECS: '6',
      IOS_FLEET_GH_BACKLOG_HOLD_SECS: '3600', IOS_FLEET_GH_BACKLOG_CHECK_SECS: '0', IOS_FLEET_WAIT_POLL_SECS: '0', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain("GitHub's macOS runners are backed up (1 run of ours waiting there for a runner, the oldest 9 min)")
    expect(r.stderr).toMatch(/every iOS Mac that could take it is busy, for \d+ s: it runs on a GitHub macOS runner instead/)
    expect(starts(r).at(-1)!.args.host).toBe('gh-box')
  })

  it('waits for a Mac as before when GitHub main lacks the sources, and says to land them first', () => {
    const gh = github()
    fs.writeFileSync(path.join(repo, 'ios-native/Walnut/Later.swift'), 'struct Later {}\n')
    const bin = fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }, ghBox()], outTgz())
    steppingClock(bin)
    const r = run(['unit'], bin, SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_WAIT_SECS: '3', IOS_FLEET_GITHUB_AFTER_SECS: '1', IOS_FLEET_WAIT_POLL_SECS: '0' })
    expect(r.status, r.stderr).toBe(75)
    expect(r.stderr).toContain("a GitHub macOS runner cannot take it instead: its iOS sources are none of GitHub main's last 300 commits")
    expect(r.stderr).toContain('land them, then run again')
    expect(starts(r).some((c) => c.args.host === 'gh-box')).toBe(false)
    // A later try keeps this one's time.
    expect(fs.readFileSync(clock(), 'utf8')).toMatch(/^\d+ \d+\n$/)
  })

  it('holds GitHub to the sources as they were packed, whatever the checkout became while the run waited', () => {
    const gh = github()
    fs.writeFileSync(path.join(dir, 'late-file'), path.join(repo, 'ios-native/Walnut/Late.swift'))
    const r = run(['unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }, ghBox()], outTgz()), SCRIPT,
      { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(path.join(repo, 'ios-native/Walnut/Late.swift'))).toBe(true)
    expect(r.stderr).toContain(`these iOS sources are GitHub main's ${gh.sha.slice(0, 12)} too`)
    expect(starts(r).at(-1)!.args.host).toBe('gh-box')
  })

  it('--github goes there at once, --no-github never, and --github without the sources on GitHub exits 76', () => {
    const gh = github()
    const macs = [{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }, ghBox()]
    const now = run(['--github', 'unit'], fakeWalnut(macs, outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(now.status, now.stderr).toBe(0)
    expect(starts(now).map((c) => c.args.host)).toEqual(['gh-box'])
    expect(now.stderr).toContain('asked for (--github): it runs on a GitHub macOS runner instead')
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const never = run(['--no-github', 'unit'], fakeWalnut(macs, outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '0' })
    expect(never.status).toBe(75)
    expect(never.stderr).not.toContain('GitHub main')
    expect(starts(never).some((c) => c.args.host === 'gh-box')).toBe(false)
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    fs.writeFileSync(path.join(repo, 'ios-native/Walnut/Later.swift'), 'struct Later {}\n')
    const lacking = run(['--github', 'unit'], fakeWalnut(macs, outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(lacking.status).toBe(76)
    expect(lacking.stderr).toContain('a GitHub runner cannot take this run: its iOS sources are none of')
    expect(lacking.calls.some((c) => c.op === 'host_exec')).toBe(false)
  })

  it('an audio run goes to GitHub at once, since no Mac may play it', () => {
    const gh = github()
    const r = run(['--audio', 'records a memo', 'unit'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2 }, ghBox()], outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(r.status, r.stderr).toBe(0)
    expect(starts(r).map((c) => c.args.host)).toEqual(['gh-box'])
    expect(r.stderr).toContain('no Mac may play its audio: it runs on a GitHub macOS runner instead')
  })

  it("an earlier try's refusals count toward the hour; one that ended long ago does not", () => {
    const gh = github()
    const macs = [{ host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }, ghBox()]
    fs.mkdirSync(path.dirname(clock()), { recursive: true })
    // The stepping clock starts at 1700000000: a try refused for 1000 s that ended a minute ago.
    fs.writeFileSync(clock(), `${1700000000 - 1000} ${1700000000 - 60}\n`)
    let bin = fakeWalnut(macs, outTgz())
    steppingClock(bin)
    const soon = run(['unit'], bin, SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '900' })
    expect(soon.status, soon.stderr).toBe(0)
    expect(soon.stderr).toMatch(/the Macs have refused this task's iOS runs for 1[67] min already \(earlier tries\)/)
    expect(starts(soon).map((c) => c.args.host)).toEqual(['mac-mini', 'gh-box'])
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true }); fs.rmSync(path.join(dir, 'clock'), { force: true })
    for (const f of fs.readdirSync(dir)) if (f.startsWith('turn-') || f.startsWith('run-')) fs.rmSync(path.join(dir, f))
    // Ended 50 minutes before: a new wait, which --wait ends here first.
    fs.writeFileSync(clock(), `${1700000000 - 5000} ${1700000000 - 3000}\n`)
    bin = fakeWalnut(macs, outTgz())
    steppingClock(bin)
    const late = run(['--wait', '1', 'unit'], bin, SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '900' })
    expect(late.status).toBe(75)
    expect(late.stderr).not.toContain('earlier tries')
    expect(starts(late).some((c) => c.args.host === 'gh-box')).toBe(false)
  })

  it('--server pairs a ui run to a throwaway Walnut on the runner, and is refused for anything else', () => {
    const gh = github()
    const r = run(['--server', 'drawing', 'ui', '--', '-only-testing:WalnutUITests/PluginAppsRealServerUITests'], fakeWalnut([{ host: 'mac-mini', loadPerCpu: 0.2 }, ghBox()], outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(r.status, r.stderr).toBe(0)
    expect(line(starts(r).at(-1)!)).toContain(`"$D" ${gh.sha} ui --server drawing -- -only-testing:WalnutUITests/PluginAppsRealServerUITests`)
    const w = fakeWalnut([ghBox()], outTgz())
    expect(run(['--server', 'drawing', 'unit'], w).status).toBe(64)
    expect(run(['--server', 'Drawing!', 'ui'], w).status).toBe(64)
    expect(run(['--no-github', '--server', 'drawing', 'ui'], w).status).toBe(64)
    expect(run(['--host', 'mac-mini', '--server', 'drawing', 'ui'], w).stderr).toContain('never on the Mac --host names')
  })

  it('with --server the whole checkout must be on GitHub, since the throwaway Walnut is built from that commit', () => {
    const gh = github()
    fs.writeFileSync(path.join(repo, 'src/server.ts'), 'export const changed = 1\n')
    const macs = [{ host: 'mac-mini', loadPerCpu: 0.2 }, ghBox()]
    const srv = run(['--server', 'drawing', 'ui'], fakeWalnut(macs, outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(srv.status).toBe(76)
    expect(srv.stderr).toContain('its sources (with --server, the whole checkout) are none of')
    // The iOS sources alone are still GitHub's.
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const ios = run(['--github', 'ui'], fakeWalnut(macs, outTgz()), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(ios.status, ios.stderr).toBe(0)
    expect(starts(ios).map((c) => c.args.host)).toEqual(['gh-box'])
  })

  it('never takes a command run, arguments that are not plain selectors, or a host whose gh is not signed in', () => {
    const gh = github()
    const busy = { host: 'mac-mini', loadPerCpu: 0.2, result: { exit: 75, state: 'busy' } }
    const env = { IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '0' }
    expect(run(['--github', 'run', '--', 'echo', 'hi'], fakeWalnut([busy, ghBox()], outTgz()), SCRIPT, env).status).toBe(64)
    const cmd = run(['run', '--', 'echo', 'hi'], fakeWalnut([busy, ghBox()], outTgz()), SCRIPT, env)
    expect(cmd.status).toBe(75)
    expect(cmd.stderr).toContain('a command run (run mode) never goes to a GitHub runner')
    expect(starts(cmd).some((c) => c.args.host === 'gh-box')).toBe(false)
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const args = run(['ui', '--', '-destination', 'platform=iOS Simulator,name=iPhone 17'], fakeWalnut([busy, ghBox()], outTgz()), SCRIPT, env)
    expect(args.status).toBe(75)
    expect(args.stderr).toContain('its arguments are not all plain test selectors ("platform=iOS Simulator,name=iPhone 17"), and a GitHub run\'s inputs are public')
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const noGh = run(['unit'], fakeWalnut([busy, { ...ghBox(), noGh: true }], outTgz()), SCRIPT, env)
    expect(noGh.status).toBe(75)
    expect(noGh.stderr).toContain('gh is not signed in to github.com on gh-box')
    expect(starts(noGh).some((c) => c.args.host === 'gh-box')).toBe(false)
  })

  it("from this Walnut's own Mac, a run that goes to GitHub keeps its own folder there", () => {
    // A task on that Mac: its task directory is the run's folder on __local__, and gh is there too.
    const ownTask = path.join(dir, '.local', 'state', 'open-walnut', 'tasks', 'task-own')
    fs.mkdirSync(ownTask, { recursive: true })
    const gh = github()
    const bin = fakeWalnut([{ host: '__local__', loadPerCpu: 0.2, resultSeq: [{ exit: 75, state: 'busy', place: 'lane b: 2nd in line' }, { exit: 75, state: 'busy', place: 'lane b: 2nd in line' }, { exit: 0, state: 'passed', url: 'https://github.com/o/r/actions/runs/9' }] }], outTgz())
    steppingClock(bin)
    const r = run(['--video', 'ui'], bin, SCRIPT, { WALNUT_TASK_DIR: ownTask, IOS_FLEET_GH_HOST: '__local__', IOS_FLEET_GITHUB_URL: gh.url, IOS_FLEET_GITHUB_AFTER_SECS: '3', IOS_FLEET_KEEP_SECS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('ran on a GitHub macOS runner: https://github.com/o/r/actions/runs/9')
    // Two tries on that Mac, refused, then the GitHub half there.
    const s = starts(r).map((c) => line(c))
    expect(s.map((l) => (l.includes('github-run.sh') ? 'github' : 'mac'))).toEqual(['mac', 'mac', 'github'])
    const local = r.calls.filter((c) => c.op === 'host_exec' && !c.args.background).map((c) => (c.args.argv as string[])[2])
    // The queue place was given back, and only the sources left the folder.
    expect(local.some((l) => l.includes(' leave ') && l.endsWith('rm -rf "$D/src"'))).toBe(true)
    expect(local.filter((l) => /rm -rf "(\$D|\$HOME\/\.local\/state\/open-walnut\/tasks\/task-own\/ios-fleet\/[^"/]+)"/.test(l))).toEqual([])
    expect(r.stderr).toMatch(/results: .*task-own\/ios-fleet\/[^ ]+ \(video: /)
  })

  // 2026-12-20 (0be899a2, through the Walnut VP): from a session on this Walnut's own Mac, Walnut runs
  // no host_exec there (same_host), and --github died at the gh check with exit 76. Every command the
  // script sends to the computer it runs on runs here instead: the gh check, the start, its reads and
  // the clean-up, for a GitHub run and for a run on this Mac alike.
  it("from a session on this Walnut's own Mac, where Walnut runs no host_exec, the run's commands run on this computer", () => {
    const fleet = path.join(repo, 'ios-native/tests/fleet')
    fs.mkdirSync(fleet, { recursive: true })
    // Both halves stand in for the real ones: they leave a result and an out.tgz in the run's folder.
    for (const [name, url] of [['github-run.sh', ', "where": "github", "url": "https://github.com/o/r/actions/runs/11", "ended": true'], ['remote-run.sh', '']]) {
      fs.writeFileSync(path.join(fleet, name), `#!/bin/bash
D=$1; shift
printf '%s\\n' "$*" > "$HOME/${name}.args"
mkdir -p "$D/o/out" && echo mp4 > "$D/o/out/run.mp4" && tar -czf "$D/out.tgz" -C "$D/o" out
echo 'remote-run: simulator X'
echo '** TEST SUCCEEDED **'
echo 'FLEET_RESULT {"exit": 0, "state": "passed", "out": "'"$D"'/out.tgz", "bytes": 99${url}}'
`, { mode: 0o755 })
    }
    const gh = github()
    const bin = fakeWalnut([{ host: '__local__', loadPerCpu: 0.2 }], outTgz(), { execSameHost: true })
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(path.join(dir, 'gh-calls.log'))}\n`, { mode: 0o755 })
    const r = run(['--github', '--video', 'ui', '--', '-only-testing:WalnutUITests/BoardRingTapUITests'], bin, SCRIPT, { IOS_FLEET_GH_HOST: '__local__', IOS_FLEET_GITHUB_URL: gh.url })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).not.toContain('could not ask __local__')
    expect(fs.readFileSync(path.join(dir, 'gh-calls.log'), 'utf8')).toContain('auth status -h github.com')
    expect(fs.readFileSync(path.join(dir, 'github-run.sh.args'), 'utf8')).toBe(`${gh.sha} ui --video -- -only-testing:WalnutUITests/BoardRingTapUITests\n`)
    expect(r.stderr).toContain('running on this computer as here-')
    expect(r.stderr).toContain('ran on a GitHub macOS runner: https://github.com/o/r/actions/runs/11')
    // The result is in this task's hands: Walnut is told, so the run's own mail does not wake it again.
    const told = (ran: ReturnType<typeof run>) => ran.calls.filter((c) => c.op === 'api').map((c) => c.args)
    expect(told(r)).toEqual([{ method: 'POST', path: '/api/v1/router/run-read', body: { url: 'https://github.com/o/r/actions/runs/11' } }])
    const results = (r.stderr.match(/results: (\S+) \(video: /) || [])[1]
    expect(fs.readFileSync(path.join(results, 'out/run.mp4'), 'utf8')).toBe('mp4\n')
    // The run's folder there (here) is gone once its results are in.
    const remote = path.join(dir, '.local/state/open-walnut/tasks/task-1/ios-fleet', path.basename(results))
    expect(fs.existsSync(remote)).toBe(false)
    // A run on this Mac goes the same way: remote-run.sh starts here, is followed here and cleaned up.
    fs.rmSync(path.join(dir, 'calls.jsonl'), { force: true })
    const mac = run(['unit', '--', '-only-testing:WalnutTests/BoardTests'], fakeWalnut([{ host: '__local__', loadPerCpu: 0.2 }], outTgz(), { execSameHost: true }), SCRIPT, { IOS_FLEET_GITHUB_URL: gh.url })
    expect(mac.status, mac.stderr).toBe(0)
    expect(told(mac)).toEqual([])
    expect(fs.readFileSync(path.join(dir, 'remote-run.sh.args'), 'utf8')).toMatch(/^unit --min-idle 25 --max-load 2 -- -only-testing:WalnutTests\/BoardTests\n$/)
    const macResults = (mac.stderr.match(/results: (\S+)/) || [])[1]
    expect(fs.readFileSync(path.join(macResults, 'out/run.mp4'), 'utf8')).toBe('mp4\n')
    expect(fs.existsSync(path.join(dir, '.local/state/open-walnut/tasks/task-1/ios-fleet', path.basename(macResults)))).toBe(false)
    expect(mac.stderr).not.toContain('could not start the run')
  })

  // The class: every command the script sends to a host goes through hx, which runs it here when that
  // host is this computer. A new call that skips it fails here, not in a session on the Mac.
  it('sends every host_exec, host_exec_read and host_exec_stop through hx', () => {
    const direct = fs.readFileSync(SCRIPT, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#') && /(^|[^_\w])op host_exec/.test(l))
    expect(direct).toEqual([])
  })
})
