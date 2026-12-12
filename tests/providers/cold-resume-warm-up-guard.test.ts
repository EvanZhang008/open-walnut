/**
 * Every test file that drives a cold --resume through the real runner warms it up first.
 *
 * Such a file stands in for createSessionManager with a real RemoteSessionManager over a scripted
 * daemon and builds a real SessionRunner, and its resume probes the transcript through the real
 * DaemonFileReader on `__local__`. The first such resume of a test process starts this machine's process manager
 * runtime and loads the delivery and spawn modules: 10 to 12 s on a loaded test host, against
 * the 10 s a case gives its first send (2026-12-11: cold-resume-cut-hold.test.ts and
 * line-cut-exit-before-answer.test.ts failed their first case on a clean main, every later case
 * passed). A beforeAll that calls warmColdResume (tests/helpers/cold-resume-warm-up.ts) pays it
 * once, before any case. A file that mocks daemon-file-reader.js never reaches that runtime.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..', '..')

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Drives a cold resume through the real runner against a scripted daemon, with the real file reader. */
export function drivesColdResume(src: string): boolean {
  return /\bcreateSessionManager\s*:/.test(src)
    && /\bnew SessionRunner\(/.test(src)
    && /\bnew RemoteSessionManager\(/.test(src)
    && !/vi\.mock\(\s*['"][^'"]*\/core\/daemon-file-reader\.js['"]/.test(src)
}

/** Calls warmColdResume in a beforeAll. */
export function warmsUp(src: string): boolean {
  return /\bbeforeAll\(\s*(?:async\s*)?\(\)\s*=>\s*(?:\{[^}]*?)?warmColdResume\(/.test(src)
}

describe('cold resume warm-up guard', () => {
  it('tells a file that drives a cold resume from one that does not', () => {
    const drives = "vi.mock('../../src/providers/session-manager.js', async () => ({ createSessionManager: (t) => h.make(t) }))\n"
      + "const mgr = new RemoteSessionManager(tmpId, '__local__', null)\nconst runner = new SessionRunner('/bin/true')"
    expect(drivesColdResume(drives)).toBe(true)
    expect(drivesColdResume(`${drives}\nvi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())`)).toBe(false)
    expect(drivesColdResume("const runner = new SessionRunner('/bin/true')")).toBe(false)
    // A stand-in transport (no real RemoteSessionManager) never reaches the real reader's probe.
    expect(drivesColdResume("createSessionManager: () => ({ start })\nconst runner = new SessionRunner('/bin/true')")).toBe(false)
    expect(warmsUp('beforeAll(() => warmColdResume({ sid: () => SID, install, setUp, tearDown }))')).toBe(true)
    expect(warmsUp('beforeAll(async () => { await warmColdResume({ sid: () => SID, install, setUp, tearDown }) })')).toBe(true)
    expect(warmsUp('it("x", () => warmColdResume({}))')).toBe(false)
  })

  it('every such file warms the cold resume up in a beforeAll', () => {
    const files = testFiles(join(ROOT, 'tests')).filter((f) => drivesColdResume(readFileSync(f, 'utf8')))
    const names = files.map((f) => relative(ROOT, f))
    // The scan finds the files it was written for, so it cannot pass by finding none.
    expect(names).toEqual(expect.arrayContaining([
      'tests/providers/cold-resume-cut-hold.test.ts',
      'tests/providers/line-cut-exit-before-answer.test.ts',
      'tests/providers/user-line-marker-rows.test.ts',
    ]))
    expect(names.filter((n) => !warmsUp(readFileSync(join(ROOT, n), 'utf8'))), 'files that drive a cold resume with no warm-up').toEqual([])
  })
})
