/**
 * Class guard: no update path decides a host "current" from its daemon version alone. A host's one
 * Walnut service runs the whole walnut file, and a commit that changed only server code keeps the
 * daemon version (2026-12-09: both paths said current, the host kept its old server for a day).
 *
 * Every place in the remote update decision that compares the running daemon version with the
 * expected one is enumerated from the source. Each either reads the file build on the same line (the
 * one rule, one-service-file-build.ts, through its names) or is listed below with why the daemon
 * version alone is right there. A new comparison fails here until it does one or the other.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const FILES = [
  'src/providers/daemon-connection.ts',
  'src/providers/daemon-net-update.ts',
  'src/providers/daemon-net-update-decide.ts',
  'src/providers/daemon-update-request.ts',
]
const COMPARE = /\b(remoteVersion|running|daemonVersion|_daemonVersion)(\(\))?\s*[!=]==\s*(expected|expectedNow|f\.expected|facts\.expected)\b/
/** Names of the file build rule and its results: a line that reads one of them takes the file build into account. */
const READS_FILE_BUILD = /fileBuild|fileGap|file\.due|\bdrift\b|updateKeyOf|checkServiceMode/

const ALLOWED: Array<{ file: string; has: string; why: string }> = [
  { file: 'src/providers/daemon-connection.ts', has: 'await this.keepSharedDaemon(runningServes, remoteVersion, expected)', why: 'a daemon another Walnut shares is kept only while it runs another daemon version; a one-service host is this Walnut\'s own' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (remoteVersion === expected) {\n        this._lastUpgradeAttempt = null', why: 'the unmanaged path: a one-service host always runs under a service (the managed branch above it)' },
  { file: 'src/providers/daemon-connection.ts', has: 'if (remoteVersion === expected) return false', why: 'a mode switch whose walnut file is not to be had: on the current version there is nothing else to send' },
  { file: 'src/providers/daemon-net-update.ts', has: 'c.daemonVersion === expected) return null', why: 'sharedWhy: another Walnut\'s shared daemon is about another daemon version only' },
  { file: 'src/providers/daemon-net-update.ts', has: 'if (c.daemonVersion !== expected) facts.source = await lookup(facts.target, false)', why: 'a mode switch whose walnut file is not to be had: the daemon-only binary goes only for another daemon version' },
  { file: 'src/providers/daemon-update-request.ts', has: 'if (this.d.running() === expected) return', why: 'its deps answer in update keys (DaemonConnection.requestDaemonUpdate: runningKeyOf, updateKeyOf), pinned below' },
]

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
  it('every running-vs-expected comparison reads the file build, or is listed with why it need not', () => {
    const offenders: string[] = []
    let seen = 0
    for (const file of FILES) {
      const src = read(file)
      const lines = src.split('\n')
      lines.forEach((line, i) => {
        if (!COMPARE.test(line) || line.trim().startsWith('//') || line.trim().startsWith('*')) return
        seen++
        if (READS_FILE_BUILD.test(line)) return
        const around = lines.slice(i, i + 2).join('\n')
        if (ALLOWED.some((a) => a.file === file && around.includes(a.has))) return
        offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(seen).toBeGreaterThan(5)
    expect(offenders, 'route the decision through one-service-file-build.ts (fileBuildDue, updateKeyOf), or list it here with why').toEqual([])
  })

  it('every listed exception still exists (a stale entry hides nothing)', () => {
    for (const a of ALLOWED) expect(read(a.file).includes(a.has), `${a.file}: ${a.has}`).toBe(true)
  })

  it('both paths read the one rule through the connection', () => {
    const conn = read('src/providers/daemon-connection.ts')
    // The rule itself, once.
    expect(method(conn, 'private async fileBuildNow(')).toContain('fileBuildDue(')
    // SSH: the decision and the connect trigger.
    expect(method(conn, 'private async shouldUpgradeDaemon(')).toContain('this.fileBuildNow(')
    expect(method(conn, 'async checkServiceMode(')).toContain('this.fileBuildNow(')
    // The host network: the connection hands the same rule to its updater, and the decision reads it.
    expect(conn).toMatch(/fileBuild: \(requested\) => this\.fileBuildNow\(requested\)/)
    expect(read('src/providers/daemon-net-update.ts')).toContain('this.d.fileBuild(requested)')
    expect(read('src/providers/daemon-net-update-decide.ts')).toMatch(/f\.running === f\.expected && !f\.modeDue && !f\.fileBuild/)
    // A requested update answers in update keys, so "this build" never means the daemon version alone.
    const req = method(conn, '  requestDaemonUpdate(')
    expect(req).toContain('runningKeyOf(')
    expect(req).toContain('updateKeyOf(')
  })
})
