/**
 * The standby watch in a real daemon runtime (createDaemonRuntime, daemon-standalone.ts; the clock is
 * daemon-standby-watch.ts, unit-tested in daemon-standby-watch.test.ts): on a machine that receives a standby copy
 * the runtime starts `walnut leader watch --standby-dir <dir>` by itself and ends it with its stop, and once a
 * takeover of that folder is done it starts nothing. The source checks hold the rest of the wiring: the watch runs
 * only as the machine's own daemon (never a leading service, a set, a trial) and ends on every way the runtime ends.
 *
 * MACHINE SAFETY: everything lives in a temp root under its own machine id file; the watch is a stand-in shell
 * script that sleeps; the fixture ends it by its recorded pid if the runtime did not.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
const FIXTURE = path.resolve(__dirname, 'fixtures/daemon-standby-watch-runtime.ts')
const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })

describe.skipIf(!BUN)('the standby watch in a daemon runtime', () => {
  it('starts by itself on a machine that receives a copy, ends with the runtime\'s stop, and never after a takeover is done', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'standby-watch-runtime-'))
    roots.push(root)
    const stdout = await new Promise<string>((resolve) => {
      const child = execFile(BUN!, [FIXTURE, root], { timeout: 90_000, maxBuffer: 16 * 1024 * 1024 }, (_error, out) => resolve(String(out)))
      child.stdin?.end()
    })
    const out = JSON.parse(stdout.trim().split('\n').pop()!)
    expect(out.error).toBeUndefined()
    expect(out.started).toBe(true)
    expect(out.aliveBefore).toBe(true)
    expect(out.argv).toEqual(['leader', 'watch', '--standby-dir', path.join(root, 'standby')])
    expect(out.stopA).toBe(0)
    expect(out.goneAfterStop).toBe(true)
    expect(out.startedAfterDone).toBe(false)
    expect(out.stopB).toBe(0)
    expect(out.exits).toEqual([])
  }, 120_000)
})

describe('the runtime keeps the watch only as the machine\'s own daemon, and ends it with every end', () => {
  const text = fs.readFileSync(STANDALONE, 'utf8')
  it('starts it only behind STANDBY_WATCH_HERE: never a leading service, a service set, a trial or an isolated daemon', () => {
    const def = /const STANDBY_WATCH_HERE = ([^\n]+\n[^\n]+)/.exec(text)?.[1] ?? ''
    for (const part of ['!options.leadsWalnut', "SET_ID === ''", '!daemonEnv.WALNUT_DAEMON_LIFETIME_SECONDS', '(IS_PROD_DAEMON_DIR || !!daemonEnv.WALNUT_MACHINE_ID_FILE)']) {
      expect(def, part).toContain(part)
    }
    expect(text.match(/standbyWatch\.start\(/g)).toHaveLength(1)
    expect(text).toContain('if (STANDBY_WATCH_HERE) standbyWatch.start()')
  })

  it('stops it in the stop\'s drain, in a runtime that ends itself, and in what an exit gives back', () => {
    const at = (from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)))
    expect(at('const stopDaemon = ', 'cleanup({ registrySaved })')).toContain('standbyWatch.stop()')
    expect(at('function endSelf(code: number)', 'let shutdown')).toContain('standbyWatch.stop()')
    expect(at('function releaseWhatAnExitWould()', '\nreturn {')).toContain('standbyWatch.stop()')
  })
})
