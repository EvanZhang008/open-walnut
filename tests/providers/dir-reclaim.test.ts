/**
 * A production dir taken by a process with another data dir goes back to its owner by itself
 * (dir-reclaim.ts), and nothing else is ever signalled. The holder is a real process that took the
 * dir's lock the way older code could (its record is put back after it did).
 * MACHINE SAFETY: temp roots only; the one process signalled is the holder this test started, checked by pid.
 */
import { afterAll, describe, expect, it } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { holdsSilently, mayReclaim, reclaimDir } from '../../src/providers/dir-reclaim.js'
import { OWNER_HOME_FILE, type DirStart } from '../../src/providers/daemon-dir-owner.js'
import { anotherServiceHolds, type OtherService } from '../../src/providers/in-process-daemon.js'
import { holderEnv, startHolder, stopHolders } from '../helpers/service-holder.js'

const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
const holders: ChildProcess[] = []
afterAll(async () => {
  await stopHolders(holders)
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})
const quiet = () => {}
const startOf = (dir: string, home: string, defaultHome = '/acct/.open-walnut'): DirStart => ({ dir, home, production: true, defaultHome, fromSession: false })

describe('who is ended for the owner', () => {
  const own = { pid: 10, ppid: 9 }
  const mine = { home: '/acct/.open-walnut' }
  it.each<[string, OtherService, typeof mine | null, boolean]>([
    ['a process with another data dir', { pid: 500, home: '/tmp/scratch' }, mine, true],
    ['a dir with no record', { pid: 500, home: '/tmp/scratch' }, null, false],
    ['a dir recorded for another Walnut', { pid: 500, home: '/tmp/scratch' }, { home: '/data/walnut' }, false],
    ['a server of the same data dir on its way out', { pid: 500, home: '/acct/.open-walnut' }, mine, false],
    ['a holder that names no data dir', { pid: 500 }, mine, false],
    ['a service the launcher runs', { pid: 500, home: '/tmp/scratch', service: true }, mine, false],
    ['this process', { pid: 10, home: '/tmp/scratch' }, mine, false],
    ['its parent', { pid: 9, home: '/tmp/scratch' }, mine, false],
    ['no real pid', { pid: 0, home: '/tmp/scratch' }, mine, false],
  ])('%s', (_name, holder, record, may) => {
    expect(mayReclaim(startOf('/dir', '/acct/.open-walnut'), holder, record, own)).toBe(may)
  })
  it('a Walnut the user opened with the default data dir, which the owner check allows, is left alone', () => {
    const custom = startOf('/dir', '/data/walnut')
    expect(mayReclaim(custom, { pid: 500, home: '/acct/.open-walnut' }, { home: '/data/walnut' }, own)).toBe(false)
    expect(mayReclaim(custom, { pid: 500, home: '/acct/.open-walnut' }, { home: '/data/walnut', service: true }, own)).toBe(false)
    expect(mayReclaim(custom, { pid: 500, home: '/tmp/scratch' }, { home: '/data/walnut' }, own)).toBe(true)
  })
  it('a dir that is no production one is never taken back', () => {
    expect(mayReclaim({ ...startOf('/dir', '/acct/.open-walnut'), production: false }, { pid: 500, home: '/tmp/scratch' }, mine, own)).toBe(false)
  })
})

describe('ending it', () => {
  const record = (dir: string, home: string) => fs.writeFileSync(path.join(dir, OWNER_HOME_FILE), JSON.stringify({ home }))
  const tempRoot = () => { const r = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dir-reclaim-'))); roots.push(r); return r }

  it('asks first, kills only what still holds the dir, and leaves whoever took it next alone', async () => {
    const dir = tempRoot()
    record(dir, '/mine')
    const stubborn: OtherService = { pid: 500, home: '/scratch' }
    const sent: string[] = []
    const run = (holder: () => OtherService | null) => reclaimDir({ start: startOf(dir, '/mine'), holder: async () => holder(), signal: (pid, sig) => { sent.push(`${sig} ${pid}`) }, log: quiet, waits: { term: 300, kill: 300 } })
    expect(await run(() => (sent.includes('SIGKILL 500') ? null : stubborn))).toBeNull()
    expect(sent).toEqual(['SIGTERM 500', 'SIGKILL 500'])
    sent.length = 0
    expect(await run(() => (sent.length ? { pid: 501, home: '/scratch' } : stubborn))).toEqual({ pid: 501, home: '/scratch' })
    expect(sent).toEqual(['SIGTERM 500'])
  })

  it.skipIf(!BUN)('a real holder is ended and the owner starts; without the record it is left running', async () => {
    const root = tempRoot()
    const dir = path.join(root, 'home', '.cache', 'open-walnut')
    const envOf = (name: string): NodeJS.ProcessEnv => {
      const env = holderEnv(root, { extra: { OPEN_WALNUT_HOME: path.join(root, name), WALNUT_DAEMON_DIR: dir } })
      for (const k of ['WALNUT_SESSION_ID', 'WALNUT_AGENT_SOCKET', 'WALNUT_TASK_DIR']) delete env[k]
      fs.mkdirSync(path.join(root, name), { recursive: true })
      return env
    }
    const scratch = await startHolder(envOf('scratch'), holders)
    const holder = () => anotherServiceHolds(dir)
    const owner = { start: startOf(dir, path.join(root, 'own')), holder, log: quiet }
    // Its own record: the dir is its own, and nobody ends it.
    expect(await reclaimDir({ ...owner, signal: () => { throw new Error('signalled') } })).toMatchObject({ pid: scratch.pid })
    record(dir, path.join(root, 'own'))
    fs.mkdirSync(path.join(root, 'own'), { recursive: true })
    const pids: number[] = []
    expect(await reclaimDir({ ...owner, signal: (pid, sig) => { pids.push(pid); expect(pid).toBe(scratch.pid); process.kill(pid, sig) } })).toBeNull()
    expect(pids.length).toBeGreaterThan(0)
    const mine = await startHolder(envOf('own'), holders)
    expect(await holder()).toMatchObject({ pid: mine.pid, home: path.join(root, 'own') })
    await mine.stop()
  }, 120_000)

  it.skipIf(!BUN)('a holder that hangs when it is asked to end still counts as holding the dir, and is killed', async () => {
    const root = tempRoot()
    const dir = path.join(root, 'home', '.cache', 'open-walnut')
    const env = holderEnv(root, { extra: { OPEN_WALNUT_HOME: path.join(root, 'scratch'), WALNUT_DAEMON_DIR: dir } })
    for (const k of ['WALNUT_SESSION_ID', 'WALNUT_AGENT_SOCKET', 'WALNUT_TASK_DIR']) delete env[k]
    for (const d of ['scratch', 'own']) fs.mkdirSync(path.join(root, d), { recursive: true })
    const scratch = await startHolder(env, holders)
    record(dir, path.join(root, 'own'))
    const sent: string[] = []
    const holder = () => anotherServiceHolds(dir)
    const left = await reclaimDir({
      start: startOf(dir, path.join(root, 'own')), holder, log: quiet, waits: { term: 3_000, kill: 5_000 },
      signal: (pid, sig) => {
        expect(pid).toBe(scratch.pid)
        sent.push(sig)
        // A stopped process: its port still takes connections, and it answers nothing (as one stuck in a loop).
        // Stopped instead of asked: sent together, the kernel would hand it the SIGTERM first.
        process.kill(pid, sig === 'SIGTERM' ? 'SIGSTOP' : sig)
      },
    })
    expect(sent).toEqual(['SIGTERM', 'SIGKILL'])
    expect(left).toBeNull()
    expect(await holdsSilently(dir, scratch.pid)).toBe(false)
  }, 120_000)
})

describe('the server', () => {
  const text = fs.readFileSync(path.resolve(__dirname, '../../src/web/server.ts'), 'utf8')
  it('takes its dir back before it refuses to start', () => {
    const at = text.indexOf('.reclaimDir({')
    expect(at).toBeGreaterThan(0)
    expect(text.indexOf('new AnotherServiceError(localDaemon.dir, other)')).toBeGreaterThan(at)
  })
  it('tells its pages nothing of the hosts\' links once its own stop ends them (2026-12-28)', () => {
    const stop = text.slice(text.search(/export async function stopServer\(/))
    const off = stop.indexOf('\n  unsubscribeHostPhase?.()')
    expect(off).toBeGreaterThan(0)
    for (const ends of ['stopInProcessDaemon(', 'disconnectAllDaemons(', 'closeAllDaemonTunnels(', 'stopHostSessions(']) {
      const at = stop.indexOf(ends)
      if (at >= 0) expect(at, ends).toBeGreaterThan(off)
    }
  })
})
