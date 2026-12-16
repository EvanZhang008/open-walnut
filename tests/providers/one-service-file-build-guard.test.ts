/**
 * Class guard: no update path decides a host "current" from its daemon version alone. A host's one
 * Walnut service runs the whole walnut file, and a commit that changed only server code keeps the
 * daemon version (2026-12-09: both paths said current, the host kept its old server for a day).
 *
 * Every place in the remote update and its records (each src/providers/daemon-*.ts, and the fleet
 * card) that compares what a host runs with what an update brings, in either order and under any
 * name, is enumerated from the source. Each goes through one function of one-service-file-build.ts
 * (updateDue, updateStillDue, onDaemonVersion) or is listed below with why the daemon version alone
 * is right there. A new comparison fails here until it does one or the other.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
/** Every file of the remote update and its records: each daemon-*.ts of src/providers, and the fleet card. */
const FILES = [
  ...fs.readdirSync(path.join(ROOT, 'src/providers')).filter((f) => /^daemon-.*\.ts$/.test(f)).map((f) => `src/providers/${f}`),
  'src/core/hosts/fleet-model.ts',
].sort()
/** One side of a comparison: a name, a property chain, or a call with no arguments. */
const OPERAND = String.raw`[\w$.?]+(?:\(\))?`
const COMPARE = new RegExp(`(${OPERAND})\\s*[!=]==\\s*(${OPERAND})`, 'g')
/**
 * What the host runs, as a hello or a probe says it. `running` and `daemonVersion` under any owner:
 * 2026-12-16 the settle window's `a.running === a.expected` (daemon-update-settle.ts) let a file build
 * past the wake's window, unseen here while only a few owners were listed. A bare `version` keeps the
 * short list (`run.version` is a record's own build, not the host's).
 */
const RUNNING = /^(?:(?:this\.|c\.|f\.|conn\.|this\.d\.|this\.d\.conn\.)?(?:remoteVersion|version)|(?:[\w$]+\??\.)*(?:running|daemonVersion|_daemonVersion|running\(\)))$/
/** What an update brings, or a record of one: the expected build or an update key, under any owner. */
const EXPECTED = /^(?:[\w$]+\??\.)*(?:expected|expectedNow|expectedVersion|key|getExpectedDaemonVersion\(\)|expectedVersion\(\)|expected\(\)|installed)$/

/**
 * The bare comparisons where the daemon version alone is right, each with why (the line's own text).
 * Every other comparison of what runs with what an update brings goes through one-service-file-build.ts:
 * updateDue (the decision), updateStillDue (a record of one), onDaemonVersion (the walnut file's gate).
 */
const ALLOWED: Array<{ file: string; has: string; why: string }> = [
  { file: 'src/providers/daemon-connection.ts', has: 'remoteVersion !== expected && !isAsked && await this.keepSharedDaemon(runningServes, remoteVersion, expected)', why: 'a daemon another Walnut shares is kept only while it runs another daemon version; a one-service host is this Walnut\'s own' },
  { file: 'src/providers/daemon-connection.ts', has: 'const behind = !!running && running !== expected\n    const waitMs = await networkSettleHoldMs(', why: 'the network settle reads it only for the overdue bound, which only another daemon version ever reaches' },
  { file: 'src/providers/daemon-connection.ts', has: 'this._behindForces = !!remoteVersion && remoteVersion !== expected', why: 'only another daemon version is ever overdue: each deploy is a new walnut file, and a file build alone would force a swap over a busy host every 3 h (the clock still runs while one is due: `drift`)' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (remoteVersion === expected) {\n        this._lastUpgradeAttempt = null', why: 'the unmanaged path: a one-service host always runs under a service (the managed branch above it)' },
  { file: 'src/providers/daemon-connection.ts', has: 'probation.dir === this._remoteDir && probation.expected === remoteVersion', why: 'the unmanaged path\'s real-dir replace, keyed by the daemon version file it reads' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (this._daemonVersion === expected) { void this.checkServiceMode(); return }', why: 'on the current daemon version a connect hands over to checkServiceMode, which reads the walnut file rule (fileBuildNow)' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (remoteVersion === expected) return false', why: 'a mode switch whose walnut file is not to be had: on the current version there is nothing else to send' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (running === r.expected) {', why: 'the unmanaged path\'s real-dir replace: the version file of the daemon it started' },
  { file: 'src/providers/daemon-fs-read.ts', has: 'expectedVersion !== version', why: 'a file\'s own version stamp (fs.readBounded), no build' },
  { file: 'src/providers/daemon-net-update.ts', has: 'c.daemonVersion === expected) return null', why: 'sharedWhy: another Walnut\'s shared daemon is about another daemon version only' },
  { file: 'src/providers/daemon-net-update.ts', has: 'this.installed === this.d.expectedVersion() && c.daemonVersion !== this.installed', why: 'a daemon version this updater put there and another daemon version runs; a walnut file it sent is fileBuildDue\'s `sent`' },
  { file: 'src/providers/daemon-net-update.ts', has: 'const otherVersion = !!expectedNow && !!c.daemonVersion && c.daemonVersion !== expectedNow', why: 'only another daemon version is ever overdue, as on the SSH path (the clock still runs while a file build is due)' },
  { file: 'src/providers/daemon-net-update.ts', has: 'if (c.daemonVersion !== expected) facts.source = await lookup(facts.target, false)', why: 'a mode switch whose walnut file is not to be had: the daemon-only binary goes only for another daemon version' },
  { file: 'src/providers/daemon-update-request.ts', has: 'if (this.d.running() === expected) return', why: 'its deps answer in update keys (DaemonConnection.requestDaemonUpdate: runningKeyOf, updateKeyNow), pinned below' },
  { file: 'src/providers/daemon-version-check.ts', has: 'if (version !== expected) mismatched.push({ arch, got: version })', why: 'the daemon binaries this server built, per arch, against its own daemon version' },
]

/** Every comparison of what runs with what an update brings, outside comments: `file:line: text`. */
function comparisons(): Array<{ file: string; line: number; text: string; around: string }> {
  const found: Array<{ file: string; line: number; text: string; around: string }> = []
  for (const file of FILES) {
    const lines = read(file).split('\n')
    lines.forEach((line, i) => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*')) return
      for (const m of line.matchAll(COMPARE)) {
        const [a, b] = [m[1]!, m[2]!]
        if ((RUNNING.test(a) && EXPECTED.test(b)) || (RUNNING.test(b) && EXPECTED.test(a))) {
          found.push({ file, line: i + 1, text: t, around: lines.slice(i, i + 2).join('\n') })
          return
        }
      }
    })
  }
  return found
}

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

/** The body of a method, from its signature to the next doc comment at class level. */
function method(src: string, signature: string): string {
  const at = src.indexOf(signature)
  expect(at, signature).toBeGreaterThan(-1)
  const end = src.indexOf('\n  /**', at + signature.length)
  return src.slice(at, end === -1 ? undefined : end)
}

describe('no update path decides "current" from the daemon version alone', () => {
  it('the scan sees every way a comparison is written: either order, any owner, a call', () => {
    const hit = (line: string) => [...line.matchAll(COMPARE)].some((m) => (RUNNING.test(m[1]!) && EXPECTED.test(m[2]!)) || (RUNNING.test(m[2]!) && EXPECTED.test(m[1]!)))
    for (const line of [
      'if (remoteVersion !== expected) go()',
      'if (expected === remoteVersion) go()',
      'if (this._daemonVersion === this.getExpectedDaemonVersion()) go()',
      'const failed = running !== l.expected',
      'if (version === u.expected) x()',
      'if (w.expected !== c.daemonVersion) x()',
      'if (this.d.running() === key) x()',
      'return f.running === f.expected',
      '(!!a.running && a.running === a.expected)',
    ]) expect(hit(line), line).toBe(true)
    for (const line of ['if (a.expected === key) x()', 'if (run.version === expected) x()', 'if (cmd.key === name) x()']) expect(hit(line), line).toBe(false)
  })

  it('every running-vs-expected comparison goes through the one rule, or is listed with why the daemon version alone is right', () => {
    const found = comparisons()
    expect(FILES.length).toBeGreaterThan(50)
    expect(found.length).toBeGreaterThan(5)
    const offenders = found.filter((c) => !ALLOWED.some((a) => a.file === c.file && c.around.includes(a.has))).map((c) => `${c.file}:${c.line}: ${c.text}`)
    expect(offenders, 'route it through one-service-file-build.ts (updateDue, updateStillDue, onDaemonVersion), or list it here with why').toEqual([])
  })

  it('every listed exception still exists (a stale entry hides nothing)', () => {
    const found = comparisons()
    for (const a of ALLOWED) expect(found.some((c) => c.file === a.file && c.around.includes(a.has)), `${a.file}: ${a.has}`).toBe(true)
  })

  it('both paths and the records read the one rule', () => {
    const conn = read('src/providers/daemon-connection.ts')
    // The rule itself, once.
    expect(method(conn, 'private async fileBuildNow(')).toContain('fileBuildDue(')
    expect(method(conn, 'private async fileBuildNow(')).toContain('onDaemonVersion(')
    // SSH: the decision and the connect trigger.
    const decide = method(conn, 'private async shouldUpgradeDaemon(')
    expect(decide).toContain('this.fileBuildNow(')
    expect(decide).toContain('updateDue(remoteVersion, expected, file.due)')
    expect(decide).toContain('updateStillDue(key, remoteVersion, fileGap)')
    expect(method(conn, 'async checkServiceMode(')).toContain('this.fileBuildNow(')
    // The host network: the connection hands the same rule to its updater, and the decision reads it.
    expect(conn).toMatch(/fileBuild: \(requested\) => this\.fileBuildNow\(requested\)/)
    expect(read('src/providers/daemon-net-update.ts')).toContain('this.d.fileBuild(requested)')
    expect(read('src/providers/daemon-net-update-decide.ts')).toContain('updateDue(f.running, f.expected, !!f.fileBuild)')
    // The records: a launch, a failure and the gap's ask stand while updateStillDue says so.
    expect(read('src/providers/daemon-net-update-record.ts').match(/updateStillDue\(/g)?.length).toBeGreaterThanOrEqual(3)
    expect(read('src/providers/daemon-update-gap.ts')).toContain('updateStillDue(key, running, gap)')
    // A requested update answers in update keys, so "this build" never means the daemon version alone.
    const req = method(conn, '  requestDaemonUpdate(')
    expect(req).toContain('runningKeyOf(')
    expect(req).toContain('updateKeyNow(')
  })
})
