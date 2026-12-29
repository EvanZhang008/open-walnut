/**
 * A browser fixture server's home is its own (tests/e2e/browser/fixture-home.ts).
 * Bun reads HOME once at startup, so `process.env.HOME = dir` in the server does not
 * move its own `os.homedir()`: 2026-10-30, the folder picker in the fixture listed the
 * developer's real home. Every fixture that sets HOME must go through fixtureHome.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '..', '..')
const BROWSER = path.join(REPO, 'tests', 'e2e', 'browser')

describe('fixture servers own their home', () => {
  it('every browser fixture that sets HOME starts through fixtureHome', () => {
    const setting = fs.readdirSync(BROWSER)
      .filter((n) => n.endsWith('.ts') && n !== 'fixture-home.ts')
      // `process.env.HOME = x`, or HOME inside `Object.assign(process.env, { … })`.
      .filter((n) => /process\.env\.HOME = |Object\.assign\(process\.env, \{[^}]*\bHOME:/.test(fs.readFileSync(path.join(BROWSER, n), 'utf-8')))
    expect(setting.length).toBeGreaterThan(5)
    expect(setting, 'the Object.assign form is read too').toContain('warm-session-server.ts')
    for (const n of setting) {
      expect(fs.readFileSync(path.join(BROWSER, n), 'utf-8'), `${n} sets HOME; call fixtureHome first`).toMatch(/await fixtureHome\(/)
    }
  })

  it('the restarted process reads the fixture home, and its exit code comes back', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-home-')))
    try {
      const home = path.join(dir, 'home')
      const script = path.join(dir, 'probe.ts')
      fs.writeFileSync(script, [
        `import os from 'node:os'`,
        `import { fixtureHome } from ${JSON.stringify(path.join(BROWSER, 'fixture-home.ts'))}`,
        `const home = await fixtureHome(${JSON.stringify(home)})`,
        `console.log(JSON.stringify({ home, homedir: os.homedir() }))`,
        `process.exit(7)`,
      ].join('\n'))
      const bun = process.versions.bun ? process.execPath : 'bun'
      const r = spawnSync(bun, [script], { encoding: 'utf-8', env: { ...process.env, WALNUT_FIXTURE_HOME: '' }, timeout: 30_000 })
      expect(r.status, r.stderr).toBe(7)
      expect(JSON.parse(r.stdout.trim())).toEqual({ home, homedir: home })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('servers of one run started in the same millisecond keep their homes and their daemons\' lock ports apart', async () => {
    const { pwFixtureHome } = await import('../e2e/browser/fixture-home.js')
    const { daemonLockPort } = await import('../../src/providers/daemon-instance-lock.js')
    const temp = fs.realpathSync(os.tmpdir()), uid = process.getuid?.() ?? 0
    for (let now = 1_798_517_468_000; now < 1_798_517_468_400; now++) {
      const homes = [3457, 3458, 3459, 3460, 3461, 3462].map((port) => pwFixtureHome(port, now))
      for (const h of homes) expect(path.basename(h)).toMatch(/^walnut-pw-\d+$/)
      expect(new Set(homes.map((h) => daemonLockPort(uid, path.join(temp, path.basename(h), 'daemon')))).size).toBe(homes.length)
    }
    expect(fs.readFileSync(path.join(BROWSER, 'test-server.ts'), 'utf-8')).toContain('fixtureHome(() => pwFixtureHome(')
  })

  it('a killed run\'s fixture is reaped through its restarted parent, never a server started by hand', async () => {
    const { orphanRoot } = await import('../e2e/browser/pw-concurrency.js')
    const cmd = (c: Record<number, string>) => (pid: number) => c[pid] ?? ''
    const ppid = (p: Record<number, number>) => (pid: number) => p[pid] ?? 0
    const server = 'bun tests/e2e/browser/test-server.ts'
    // The listener is the re-exec child; its parent (same command) was adopted by launchd.
    expect(orphanRoot(20, ppid({ 20: 10, 10: 1 }), cmd({ 20: server, 10: server }))).toBe(10)
    // An old-style orphan (no re-exec) is itself the root.
    expect(orphanRoot(20, ppid({ 20: 1 }), cmd({ 20: server }))).toBe(20)
    // A fixture started from a shell: its wrapper still has the shell as parent.
    expect(orphanRoot(20, ppid({ 20: 10, 10: 5 }), cmd({ 20: server, 10: server }))).toBeNull()
    // A parent that is some other program is never the fixture's wrapper.
    expect(orphanRoot(20, ppid({ 20: 10, 10: 1 }), cmd({ 20: server, 10: 'node runner.js' }))).toBeNull()
    // The real shape: the parent was started with a relative script path, the re-exec child
    // (process.argv[1]) names it absolutely. 2026-11-09: never reaped, so later runs tested
    // another checkout's leftover fixture.
    const abs = 'bun /Users/me/repo/tests/e2e/browser/test-server.ts'
    expect(orphanRoot(20, ppid({ 20: 10, 10: 1 }), cmd({ 20: abs, 10: server }))).toBe(10)
    // A different script that only shares the file name is not the same command.
    expect(orphanRoot(20, ppid({ 20: 10, 10: 1 }), cmd({ 20: abs, 10: 'bun other/test-server.ts' }))).toBeNull()
    // Two absolute paths in different checkouts are different commands.
    expect(orphanRoot(20, ppid({ 20: 10, 10: 1 }), cmd({ 20: abs, 10: 'bun /Users/me/other/tests/e2e/browser/test-server.ts' }))).toBeNull()
  })

  it('no function with injectable defaults is handed point-free to an array method', async () => {
    // 2026-10-30: `listeners(port).map(orphanRoot)` passed the array INDEX as
    // orphanRoot's injectable `ppid`, so every run that met a leftover listener on
    // :3457 died at config load with "ppid is not a function". Any harness function
    // whose later parameters have defaults must be called through an arrow.
    const fs = await import('node:fs')
    const path = await import('node:path')
    const dir = path.join(__dirname, '../e2e/browser')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
    /** The functions a file writes whose later parameters have defaults. */
    const written = (src: string) => [...src.matchAll(/function\s+(\w+)\s*\(([^)]*)\)/g)]
      .filter((m) => m[2].split(',').slice(1).some((p) => p.includes('=')))
      .map((m) => m[1])
    const defaulted = new Set(files.flatMap((src) => written(src)))
    expect(defaulted.has('orphanRoot')).toBe(true)
    /** The names among them that mean those functions in this file: its own, and the ones it imports. A function
     *  of the same name that another spec keeps to itself is not one (2026-12-26: two specs' own `thread`). */
    const meant = (src: string) => new Set([
      ...written(src),
      ...[...src.matchAll(/import\s+(?:\w+\s*,\s*)?\{([^}]*)\}/g)]
        .flatMap((m) => m[1].split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)))
        .filter(([name]) => defaulted.has(name))
        .map((names) => names.at(-1)!),
    ])
    const pointFree = (src: string) => {
      const names = meant(src)
      return [...src.matchAll(/\.(map|filter|forEach|flatMap|some|every|find)\((\w+)\)/g)]
        .filter((m) => names.has(m[2])).map((m) => m[0])
    }
    const own = 'function orphanRoot(pid: number, ppid = parent) {}\n'
    expect(pointFree(`${own}pids.map(orphanRoot)`)).toEqual(['.map(orphanRoot)'])
    expect(pointFree("import { orphanRoot as root } from './reap.js'\npids.map(root)")).toEqual(['.map(root)'])
    expect(pointFree('const orphanRoot = (pid: number) => pid\npids.map(orphanRoot)')).toEqual([])
    expect(files.flatMap(pointFree)).toEqual([])
  })
})
