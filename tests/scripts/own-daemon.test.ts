/**
 * The rehearsal and the Mac app smoke stop the daemon they started, and only
 * return once it is gone. 2026-10-07: the 0.6.5 smoke passed every step, sent
 * the daemon SIGTERM, removed its work dir at once and failed on
 * `rmdir .../daemon: ENOTEMPTY`, because the daemon was still writing there.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { stopOwnDaemon } from '../../scripts/release-rehearsal/own-daemon.mjs'

const ROOT = path.resolve(__dirname, '../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'own-daemon-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** A stand-in daemon: records its pid in `dir`, and on SIGTERM keeps writing there for a while. */
async function fakeDaemon(dir: string, onTerm: 'linger' | 'ignore') {
  fs.mkdirSync(dir, { recursive: true })
  const script = onTerm === 'linger'
    ? `process.on('SIGTERM', () => setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'last-words.log'))}, 'bye'); process.exit(0) }, 400)); setInterval(() => {}, 1000)`
    : `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' })
  await new Promise((r) => setTimeout(r, 300))
  fs.writeFileSync(path.join(dir, 'daemon.pid'), `${child.pid}\n`)
  return child
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

describe('stopOwnDaemon', () => {
  it('returns only after the daemon has exited, so its dir can be removed', async () => {
    const dir = path.join(tmp, 'linger', 'daemon')
    const child = await fakeDaemon(dir, 'linger')
    expect(await stopOwnDaemon(dir)).toBe(child.pid)
    expect(alive(child.pid!)).toBe(false)
    // The write it made while stopping is already on disk, and nothing comes after it.
    expect(fs.readFileSync(path.join(dir, 'last-words.log'), 'utf8')).toBe('bye')
    expect(() => fs.rmSync(path.join(tmp, 'linger'), { recursive: true })).not.toThrow()
  })

  it('kills a daemon that does not stop within the grace period', async () => {
    const dir = path.join(tmp, 'stubborn', 'daemon')
    // It ignores SIGTERM and runs on forever: only the kill after the grace period ends it.
    const child = await fakeDaemon(dir, 'ignore')
    expect(await stopOwnDaemon(dir, { graceMs: 500 })).toBe(child.pid)
    expect(alive(child.pid!)).toBe(false)
  })

  it('signals nothing without a live pid of its own', async () => {
    const kill = vi.spyOn(process, 'kill')
    try {
      const none = path.join(tmp, 'none')
      fs.mkdirSync(none, { recursive: true })
      expect(await stopOwnDaemon(none)).toBeNull()
      for (const bad of ['1', '0', '-5', 'abc', '']) {
        fs.writeFileSync(path.join(none, 'daemon.pid'), bad)
        expect(await stopOwnDaemon(none), bad).toBeNull()
      }
      expect(kill.mock.calls.filter(([, sig]) => sig !== 0 && sig !== undefined)).toEqual([])
    } finally {
      kill.mockRestore()
    }
  })

  it('is the one place a rehearsal or smoke script signals its daemon', () => {
    for (const rel of ['scripts/desktop-smoke.mjs', 'scripts/desktop-update-e2e.mjs', 'scripts/release-rehearsal/walnut.mjs']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect(src, rel).toContain('stopOwnDaemon(')
      expect(src, rel).not.toMatch(/daemon\.pid/)
    }
  })

  it('the Mac app smoke removes its work dir only after the server and every holder are gone', () => {
    // The 0.6.5 rerun failed the same way with the daemon waited for: the server
    // writes its log in the daemon dir after its port closes, so the port is not
    // the signal, and a daemon an earlier launch started is not in daemon.pid.
    const src = fs.readFileSync(path.join(ROOT, 'scripts/desktop-smoke.mjs'), 'utf8')
    expect(src).toMatch(/!listener\(port\) && !pidAlive\(serverPid\)/)
    const cleanup = src.slice(src.indexOf('await stopOwnDaemon('))
    expect(cleanup.indexOf('await stopHolders(work)')).toBeGreaterThan(0)
    expect(src).toMatch(/if \(!opts\.keep\) removeWorkDir\(work\)/)
  })

  it('the Mac app update walk ends only after the server of the app it stopped, its daemon and every holder are gone', () => {
    // 2026-12-31: every step passed, and then the caller could not remove the work dir. An app ended by a signal
    // leaves its server to notice that within a second, and the server writes its cache until it stopped.
    const src = fs.readFileSync(path.join(ROOT, 'scripts/desktop-update-e2e.mjs'), 'utf8')
    const steps = ['const server = Number(listener(port))', "app.kill('SIGTERM')", '!pidAlive(server)', 'await stopOwnDaemon(', 'await stopHolders(work)', 'fs.rmSync(work,']
    const at = steps.map((s) => src.lastIndexOf(s))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })
})
