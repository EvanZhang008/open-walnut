/**
 * Every test worker gets its own runtime dir (tests/setup/runtime-dir-choice.ts,
 * applied by runtime-dir-isolation.ts).
 *
 * What matters: whatever WALNUT_DAEMON_DIR the run inherits (none, the
 * production default, the runner's, or one CI chose), each worker ends up in a
 * dir named for its own pid, so no two workers share a local daemon. A shared
 * dir let one e2e file's server adopt the daemon another file had spawned and
 * read that file's home (2026-10-02). A dir the caller chose still holds the
 * run's files, and the runner sweeps what dead workers left there.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LEGACY_SHARED_TEST_HOME, RUNTIME_DIR_PREFIX, harnessDataHome, isCallerChosenRuntime, isHarnessDataHome, pointsAtProductionRuntime,
  processDataHome, productionDataHomes, productionRuntimeDirs, workerRuntimeDir,
} from './runtime-dir-choice.js'
import { sweepStaleTmpDirs } from './stale-tmp.js'
import { accountInfo } from '../../src/lib/account.js'

const TMP = '/var/scratch-tmp'

const tmpDirs: string[] = []
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('the dir a worker runs in', () => {
  it('this worker runs in a dir of its own', () => {
    expect(path.basename(process.env.WALNUT_DAEMON_DIR ?? '')).toBe(`${RUNTIME_DIR_PREFIX}${process.pid}`)
  })

  it('a dir the caller chose holds one subdir per worker', () => {
    const chosen = '/runner/_temp/open-walnut-e2e'
    expect(workerRuntimeDir(chosen, 101, TMP)).toBe(`${chosen}/${RUNTIME_DIR_PREFIX}101`)
    expect(workerRuntimeDir(chosen, 102, TMP)).toBe(`${chosen}/${RUNTIME_DIR_PREFIX}102`)
    expect(workerRuntimeDir(`${chosen}/`, 101, TMP)).toBe(`${chosen}/${RUNTIME_DIR_PREFIX}101`)
  })

  it('no dir, the production default, or another process\'s harness dir becomes a temp dir of its own', () => {
    for (const inherited of [undefined, '', '/tmp/open-walnut', '/tmp/open-walnut/sub', `${TMP}/${RUNTIME_DIR_PREFIX}1`, `/runner/_temp/x/${RUNTIME_DIR_PREFIX}7`]) {
      expect(workerRuntimeDir(inherited, 101, TMP), String(inherited)).toBe(`${TMP}/${RUNTIME_DIR_PREFIX}101`)
    }
  })

  // A daemon hands its dir to every session it starts, so a test run inside a Walnut session
  // inherits the daemon's production dir, which is in the home since 2026-11-26 (src/lib/daemon-dir.ts).
  it('the daemon\'s production dir in the home is production too: a temp dir of its own, never a dir inside it', () => {
    const prod = productionRuntimeDirs(['/home/me', undefined, 'relative', '/home/me'])
    expect(prod).toEqual(['/tmp/open-walnut', '/home/me/.cache/open-walnut'])
    expect(pointsAtProductionRuntime('/home/me/.cache/open-walnut', prod)).toBe(true)
    expect(pointsAtProductionRuntime('/home/me/.cache/open-walnut/x', prod)).toBe(true)
    expect(pointsAtProductionRuntime('/home/me/.cache/open-walnut-test', prod)).toBe(false)
    const own = path.join(accountInfo().homedir, '.cache', 'open-walnut')
    expect(workerRuntimeDir(own, 101, TMP)).toBe(`${TMP}/${RUNTIME_DIR_PREFIX}101`)
    expect(workerRuntimeDir(`${own}/${RUNTIME_DIR_PREFIX}101`, 101, TMP)).toBe(`${TMP}/${RUNTIME_DIR_PREFIX}101`)
    expect(isCallerChosenRuntime(own)).toBe(false)
  })

  it('a dir already its own is kept, wherever it lives', () => {
    expect(workerRuntimeDir(`${TMP}/${RUNTIME_DIR_PREFIX}101`, 101, TMP)).toBeNull()
    expect(workerRuntimeDir(`/runner/_temp/open-walnut-e2e/${RUNTIME_DIR_PREFIX}101`, 101, TMP)).toBeNull()
    // Never the production tree, even under a name that looks like ours.
    expect(workerRuntimeDir(`/tmp/open-walnut/${RUNTIME_DIR_PREFIX}101`, 101, TMP)).toBe(`${TMP}/${RUNTIME_DIR_PREFIX}101`)
  })

  it('tells a caller\'s dir from the harness\'s own', () => {
    expect(isCallerChosenRuntime('/runner/_temp/open-walnut-e2e')).toBe(true)
    expect(isCallerChosenRuntime(undefined)).toBe(false)
    expect(isCallerChosenRuntime('/tmp/open-walnut')).toBe(false)
    expect(isCallerChosenRuntime(`${TMP}/${RUNTIME_DIR_PREFIX}5`)).toBe(false)
  })
})

describe('what dead workers leave in a caller\'s dir', () => {
  it('is swept by pid; a live worker\'s dir stays', () => {
    const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ci-chosen-'))
    tmpDirs.push(chosen)
    const dead = 2 ** 22 + 12345 // above any pid_max this suite runs on
    for (const name of [`${RUNTIME_DIR_PREFIX}${dead}`, `${RUNTIME_DIR_PREFIX}${dead}-streams`, `${RUNTIME_DIR_PREFIX}${process.pid}`, 'ci-artifact']) {
      fs.mkdirSync(path.join(chosen, name))
    }
    const removed = sweepStaleTmpDirs([{ prefix: RUNTIME_DIR_PREFIX, pidFrom: 'name' }], chosen)
    expect(removed.map((d) => path.basename(d)).sort()).toEqual([`${RUNTIME_DIR_PREFIX}${dead}`, `${RUNTIME_DIR_PREFIX}${dead}-streams`])
    expect(fs.readdirSync(chosen).sort()).toEqual(['ci-artifact', `${RUNTIME_DIR_PREFIX}${process.pid}`])
  })
})

// The data home keeps state across restarts on purpose (update hold clocks, update records): a
// home two runs or two files share lets one steer the other (2026-12-11, daemon-net-update.test.ts
// failed 19 tests on a second run). Every harness process gets one named for its own pid.
describe('the data home a test process runs in', () => {
  const PROD = ['/Users/someone/.open-walnut']

  it('nothing, the production home or the legacy shared home becomes one of its own in the temp dir', () => {
    const own = `${TMP}/${RUNTIME_DIR_PREFIX}101-home`
    expect(harnessDataHome(101, TMP)).toBe(own)
    for (const inherited of [undefined, '', PROD[0], `${PROD[0]}/sub`, `${TMP}/${LEGACY_SHARED_TEST_HOME}`, `/tmp/${LEGACY_SHARED_TEST_HOME}/`]) {
      expect(processDataHome(inherited, 101, TMP, PROD), String(inherited)).toBe(own)
    }
  })

  it('another process\'s harness home becomes one of its own beside it', () => {
    expect(processDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}7-home`, 101, TMP, PROD)).toBe(`${TMP}/${RUNTIME_DIR_PREFIX}101-home`)
    expect(processDataHome(`/runner/home/${RUNTIME_DIR_PREFIX}7-home`, 101, TMP, PROD)).toBe(`/runner/home/${RUNTIME_DIR_PREFIX}101-home`)
  })

  it('a home the caller chose holds one subdir per process, never is the home itself', () => {
    for (const chosen of ['/runner/_temp/walnut-home', '/srv/replica/data', `${TMP}/open-walnut-test-12345`, `${TMP}/${RUNTIME_DIR_PREFIX}7`]) {
      expect(processDataHome(chosen, 101, TMP, PROD), chosen).toBe(`${chosen}/${RUNTIME_DIR_PREFIX}101-home`)
      expect(processDataHome(`${chosen}/`, 102, TMP, PROD), chosen).toBe(`${chosen}/${RUNTIME_DIR_PREFIX}102-home`)
    }
  })

  it('its own home stays, in the temp dir or a caller\'s', () => {
    expect(processDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}101-home`, 101, TMP, PROD)).toBeNull()
    expect(processDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}101-home/`, 101, TMP, PROD)).toBeNull()
    expect(processDataHome(`/runner/_temp/walnut-home/${RUNTIME_DIR_PREFIX}101-home`, 101, TMP, PROD)).toBeNull()
  })

  it('tells the harness homes from a caller\'s', () => {
    expect(isHarnessDataHome(`${TMP}/${LEGACY_SHARED_TEST_HOME}`)).toBe(true)
    expect(isHarnessDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}9-home`)).toBe(true)
    expect(isHarnessDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}9`)).toBe(false)
    expect(isHarnessDataHome(`${TMP}/${RUNTIME_DIR_PREFIX}x-home`)).toBe(false)
    expect(isHarnessDataHome('/runner/_temp/walnut-home')).toBe(false)
  })

  it('the production homes are by $HOME and by the account home', () => {
    expect(productionDataHomes(['/h/a', '/h/a', '/h/b', undefined, 'rel'])).toEqual(['/h/a/.open-walnut', '/h/b/.open-walnut'])
  })

  it('a dead process\'s home is swept with its runtime dir; a live one\'s stays', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-home-sweep-'))
    tmpDirs.push(root)
    const dead = 2 ** 22 + 12346 // above any pid_max this suite runs on
    for (const name of [`${RUNTIME_DIR_PREFIX}${dead}-home`, `${RUNTIME_DIR_PREFIX}${process.pid}-home`, `${RUNTIME_DIR_PREFIX}${dead}-other`]) {
      fs.mkdirSync(path.join(root, name))
    }
    const removed = sweepStaleTmpDirs([{ prefix: RUNTIME_DIR_PREFIX, pidFrom: 'name' }], root)
    expect(removed.map((d) => path.basename(d))).toEqual([`${RUNTIME_DIR_PREFIX}${dead}-home`])
  })
})
