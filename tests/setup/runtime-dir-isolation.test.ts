/**
 * Regression lock: a test process must NEVER resolve its runtime paths (logs,
 * session streams, images) into the production /tmp/open-walnut/ tree.
 *
 * The 2026-08-09 incident
 * -----------------------
 * constants.ts derives the whole runtime tree from ONE env var:
 *
 *     LOG_DIR             = process.env.WALNUT_DAEMON_DIR || '/tmp/open-walnut'
 *     SESSION_STREAMS_DIR = LOG_DIR/streams
 *     IMAGES_DIR          = LOG_DIR/images
 *
 * The test harness isolated OPEN_WALNUT_HOME (the DATA dir) but not
 * WALNUT_DAEMON_DIR (the RUNTIME dir). 113 of the 120 test files that call
 * startServer() happened to be saved by createMockConstants(), which overrides
 * LOG_DIR itself — but the 7 that don't wrote their server logs straight into the
 * live production log file, /tmp/open-walnut/open-walnut-<date>.log.
 *
 * That file is what every diagnostic in CLAUDE.md reads
 * (`scripts/walnut-logs.sh diagnose|trace|busstorm|…`). Test-server output sitting
 * in it is indistinguishable from production: on 2026-08-09 it contained 64
 * `SERVER EXIT: SIGTERM` records and 43 concurrent event-loop-stall emitters from
 * test servers. When the user's Mac genuinely starved and macOS began killing
 * their GUI applications, that log read as "43 concurrent production servers" and
 * sent the investigation through several wrong root causes before the interleaving
 * was noticed.
 *
 * Hence this lock: assert the invariant at the harness level, in the same worker
 * a real test runs in. If someone removes runtime-dir-isolation.ts from
 * setupFiles, or reorders it after a module that freezes the constants, this
 * fails immediately instead of silently poisoning the next incident's evidence.
 */
import { describe, it, expect } from 'vitest'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { DATA_HOME_SUFFIX, LEGACY_SHARED_TEST_HOME, RUNTIME_DIR_PREFIX, pointsAtProductionRuntime } from './runtime-dir-choice.js'

/** Either production dir: /tmp/open-walnut, and the daemon's `<home>/.cache/open-walnut`. */
function isUnderProduction(p: string): boolean {
  return pointsAtProductionRuntime(p)
}

describe('test runtime-dir isolation', () => {
  it('WALNUT_DAEMON_DIR does not point into the production runtime dir', () => {
    const dir = process.env.WALNUT_DAEMON_DIR
    expect(dir, 'WALNUT_DAEMON_DIR must be set by tests/setup/runtime-dir-isolation.ts').toBeTruthy()
    expect(
      isUnderProduction(dir!),
      `WALNUT_DAEMON_DIR=${dir} resolves into the production runtime dir — test logs would ` +
      `interleave into /tmp/open-walnut/open-walnut-<date>.log and corrupt incident evidence`,
    ).toBe(false)
  })

  it('the constants derived from it stay out of production (LOG_DIR / streams / images)', async () => {
    const { LOG_DIR, SESSION_STREAMS_DIR, IMAGES_DIR } = await import('../../src/constants.js')
    for (const [name, dir] of Object.entries({ LOG_DIR, SESSION_STREAMS_DIR, IMAGES_DIR })) {
      expect(
        isUnderProduction(dir),
        `${name}=${dir} is inside the production runtime dir`,
      ).toBe(false)
    }
  })

  it('the daemon streams sibling (WALNUT_DAEMON_DIR + "-streams") is also isolated', () => {
    // daemon-standalone.ts derives STREAMS_DIR as `DAEMON_DIR + '-streams'` — a
    // SIBLING, not a child. A non-pid-suffixed runtime dir would therefore be
    // shared across concurrent workers even though the dir itself looked isolated.
    const sibling = `${process.env.WALNUT_DAEMON_DIR}-streams`
    expect(isUnderProduction(sibling), `${sibling} is inside the production runtime dir`).toBe(false)
    expect(
      sibling.includes(String(process.pid)),
      `${sibling} is not per-process — concurrent workers would share one streams dir`,
    ).toBe(true)
  })
})

// The rerun class (2026-12-11): the data home keeps update state across server restarts on
// purpose, and every run on a machine used to share one fixed home, so a run read the busy
// refusal clock the run before it left (daemon-net-update.test.ts passed, then failed 19 tests).
// Each worker (so each test file) must run in a home of its own, and the stores that keep update
// state must land in it.
describe('test data-home isolation', () => {
  const own = () => path.join(os.tmpdir(), `${RUNTIME_DIR_PREFIX}${process.pid}${DATA_HOME_SUFFIX}`)

  it('OPEN_WALNUT_HOME and the WALNUT_HOME derived from it are this worker\'s own', async () => {
    expect(process.env.OPEN_WALNUT_HOME, 'set by tests/setup/runtime-dir-isolation.ts').toBe(own())
    const { WALNUT_HOME } = await import('../../src/constants.js')
    expect(WALNUT_HOME).toBe(own())
    expect(path.basename(WALNUT_HOME)).not.toBe(LEGACY_SHARED_TEST_HOME)
  })

  it('the update stores keep their state in it, so no later run or file reads it', async () => {
    const { updateStoreFile } = await import('../../src/providers/daemon-update-store.js')
    expect(updateStoreFile('daemon-build-backoff.json').startsWith(own() + path.sep)).toBe(true)
    const hold = await import('../../src/providers/acp-upgrade-hold.js')
    const file = path.join(own(), 'cache', 'acp-upgrade-hold.json')
    fs.rmSync(file, { force: true })
    hold.setAcpUpgradeHoldFileForTest(null)
    try {
      hold.upgradeHoldClock('busy:isolation-probe', true, 60_000)
      await hold.acpUpgradeHoldFlushedForTest()
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toHaveProperty(['busy:isolation-probe'])
    } finally {
      fs.rmSync(file, { force: true })
      hold.setAcpUpgradeHoldFileForTest(null)
    }
  })
})

describe('wiring: every config that runs real servers loads it', () => {
  it('the e2e tier loads runtime-dir-isolation first, so its servers run keyword-only search', () => {
    // A config that declares its own setupFiles REPLACES the base list. The e2e
    // tier did, without this file: its servers ran the real semantic lane, and
    // on CI an embedding-model load outlived the worker's stop grace and took
    // the test process down (2026-10-02).
    const repoRoot = path.resolve(import.meta.dirname, '..', '..')
    const configs = fs.readdirSync(repoRoot).filter((f) => /^vitest(\..+)?\.config\.ts$/.test(f))
    const runsServers = configs.filter((rel) => {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf-8')
      return /include:\s*\[[^\]]*tests\/(e2e|\*\*)\//.test(src) && !/include:\s*\[[^\]]*\.live\.test/.test(src)
    })
    expect(runsServers).toEqual(expect.arrayContaining(['vitest.config.ts', 'vitest.e2e.config.ts']))
    for (const rel of runsServers) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf-8')
      const files = src.match(/setupFiles:\s*\[([^\]]*)\]/)?.[1] ?? ''
      // Only the exec guard (fake HOME, refusing claude/ssh; it starts nothing) may come before
      // it, and bun's shims after the guard (tests/setup/bun-compat.ts: nothing on Node, starts nothing).
      const rest = files.trim().replace(/^'tests\/setup\/exec-guard\.ts',\s*/, '')
        .replace(/^(?:\/\/.*\n\s*)*'tests\/setup\/bun-compat\.ts',\s*/, '')
      expect(rest.startsWith("'tests/setup/runtime-dir-isolation.ts'"), `${rel} must load tests/setup/runtime-dir-isolation.ts first (after the exec guard)`).toBe(true)
    }
  })
})
