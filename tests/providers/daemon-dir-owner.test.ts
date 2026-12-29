/**
 * Only the Walnut a production dir belongs to starts its process manager (daemon-dir-owner.ts).
 * 2026-12-28: a script in a session had a data dir of its own and the inherited production
 * WALNUT_DAEMON_DIR; in the gap of a deploy it took the instance lock, the sessions and the
 * triggers, and production could not start for 10 minutes.
 *
 * The real part runs that case in real processes: the account's dir is <fake HOME>/.cache/open-walnut,
 * a production dir of that HOME.
 * MACHINE SAFETY: temp roots only; a holder ends when its stdin closes; nothing is signalled.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { OWNER_HOME_FILE, dirStartRefusal, readOwnerHome, recordOwnerHome, startedInSession, type DirStart } from '../../src/providers/daemon-dir-owner.js'
import { anotherServiceHolds } from '../../src/providers/in-process-daemon.js'
import { LocalDaemon } from '../../src/providers/local-daemon.js'
import { EXEC_GUARD_HOME_PREFIX } from '../setup/exec-guard-core.js'
import { holderEnv, startHolder, stopHolders } from '../helpers/service-holder.js'

const BUN = process.versions.bun ? process.execPath : null
const roots: string[] = []
const holders: ChildProcess[] = []
const tempRoot = (name: string): string => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)))
  roots.push(root)
  return root
}
afterAll(async () => {
  await stopHolders(holders)
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

describe('who may start in a production dir', () => {
  const base: DirStart = { dir: '/acct/.cache/open-walnut', home: '/acct/.open-walnut', production: true, defaultHome: '/acct/.open-walnut', fromSession: false }
  const all = () => true
  const mine = { home: '/acct/.open-walnut' }
  const custom = { home: '/data/walnut' }

  it.each<[string, Partial<DirStart>, Parameters<typeof dirStartRefusal>[1], boolean]>([
    ['the account\'s own Walnut', {}, mine, true],
    ['the account\'s own Walnut, restarted from a session', { fromSession: true }, mine, true],
    ['a scratch data dir in a session', { home: '/tmp/scratch', fromSession: true }, mine, false],
    ['a scratch data dir outside a session', { home: '/tmp/scratch' }, mine, false],
    ['a scratch data dir in a session, before any record', { home: '/tmp/scratch', fromSession: true }, null, false],
    ['an install with a data dir of its own, before any record', { home: '/data/walnut' }, null, true],
    ['an install with a data dir of its own, recorded', { home: '/data/walnut', fromSession: true }, custom, true],
    ['the default data dir beside a recorded one', {}, custom, true],
    ['the default data dir in a session, on a dir a service keeps', { fromSession: true }, { ...custom, service: true }, false],
    ['the default data dir after a service was removed', {}, { ...custom, service: true }, true],
    ['a service the launcher runs, whatever data dir it serves now', { home: '/other/home', service: true }, mine, true],
    ['a dir of its own', { home: '/tmp/scratch', production: false, fromSession: true }, mine, true],
    ['a host\'s own program, which names no data dir', { home: '', fromSession: true }, mine, true],
  ])('%s', (_name, over, recorded, may) => {
    const refusal = dirStartRefusal({ ...base, ...over }, recorded, all)
    if (may) expect(refusal).toBeNull()
    else expect(refusal).toContain('Set WALNUT_DAEMON_DIR to a dir of its own')
  })

  it('a data dir that moved takes the dir over: the recorded one is gone', () => {
    expect(dirStartRefusal({ ...base, home: '/data/walnut' }, mine, () => false)).toBeNull()
    expect(dirStartRefusal({ ...base, home: '/data/walnut' }, mine, all)).toContain('rename or remove /acct/.open-walnut')
  })

  it('a visit by the default data dir leaves the record of an install with its own', () => {
    const root = tempRoot('owner-record-')
    const own = path.join(root, 'own')
    fs.mkdirSync(own)
    const start: DirStart = { ...base, dir: root, home: own }
    recordOwnerHome(start)
    recordOwnerHome({ ...start, home: base.defaultHome })
    expect(readOwnerHome(root)).toEqual({ home: own })
    fs.rmdirSync(own)
    recordOwnerHome({ ...start, home: base.defaultHome })
    expect(readOwnerHome(root)).toEqual({ home: base.defaultHome })
  })

  it('any mark a session gives its children counts', () => {
    expect(startedInSession({})).toBe(false)
    for (const k of ['WALNUT_SESSION_ID', 'WALNUT_AGENT_SOCKET', 'WALNUT_TASK_DIR']) expect(startedInSession({ [k]: 'x' })).toBe(true)
  })
})

describe.skipIf(!BUN)('a script with a data dir of its own and the inherited production dir', () => {
  const envOf = (root: string, walnut: string, session: boolean): NodeJS.ProcessEnv => {
    const env = holderEnv(root, { extra: { OPEN_WALNUT_HOME: walnut, WALNUT_DAEMON_DIR: path.join(root, 'home', '.cache', 'open-walnut') } })
    for (const k of ['WALNUT_SESSION_ID', 'WALNUT_AGENT_SOCKET', 'WALNUT_TASK_DIR']) delete env[k]
    fs.mkdirSync(walnut, { recursive: true })
    return session ? { ...env, WALNUT_SESSION_ID: 'a-session' } : env
  }

  it('never gets the lock in the gap of a deploy, and the Walnut it belongs to starts again', async () => {
    const root = tempRoot('dir-owner-')
    // Not <HOME>/.open-walnut: under vitest a data dir of that name is replaced (constants.ts).
    const own = path.join(root, 'own')
    const dir = path.join(root, 'home', '.cache', 'open-walnut')
    const first = await startHolder(envOf(root, own, false), holders)
    expect(readOwnerHome(dir)).toEqual({ home: own })
    await first.stop()

    // The gap: nothing holds the dir. The script tries, from a session and from a plain shell.
    for (const session of [true, false]) {
      await expect(startHolder(envOf(root, path.join(root, 'scratch'), session), holders)).rejects.toThrow(/Refusing to start in the production Walnut server dir/)
      expect(await anotherServiceHolds(dir)).toBeNull()
    }
    // Not even a file of a start: the refusal comes before anything is written.
    expect(fs.existsSync(path.join(dir, 'daemon.instance'))).toBe(false)
    expect(readOwnerHome(dir)).toEqual({ home: own })

    const again = await startHolder(envOf(root, own, false), holders)
    expect(await anotherServiceHolds(dir)).toMatchObject({ pid: again.pid, home: own })
    await again.stop()
  }, 120_000)

  it('is refused on a dir an older version left without a record, where an install of its own is not', async () => {
    const root = tempRoot('dir-owner-old-')
    const dir = path.join(root, 'home', '.cache', 'open-walnut')
    await expect(startHolder(envOf(root, path.join(root, 'scratch'), true), holders)).rejects.toThrow(/Refusing to start/)
    expect(fs.existsSync(path.join(dir, OWNER_HOME_FILE))).toBe(false)
    const install = await startHolder(envOf(root, path.join(root, 'install'), false), holders)
    expect(readOwnerHome(dir)).toEqual({ home: path.join(root, 'install') })
    await install.stop()
  }, 120_000)
})

describe('a server whose data dir the production dir does not belong to', () => {
  it('uses a program that runs there, as it is, and starts nothing when none does', async () => {
    const root = tempRoot('dir-owner-use-')
    const dir = path.join(os.homedir(), '.cache', 'open-walnut')
    expect(path.basename(os.homedir())).toContain(EXEC_GUARD_HOME_PREFIX) // the test harness's own HOME, never the account's
    fs.mkdirSync(dir, { recursive: true })
    const owner = path.join(dir, OWNER_HOME_FILE)
    const door = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    door.on('connection', (sock) => sock.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { id: number }
      sock.send(JSON.stringify({ id: m.id, ok: true, version: 'another-build', instanceId: 'd-running', capabilities: [] }))
    }))
    await new Promise<void>((r) => door.once('listening', () => r()))
    const port = (door.address() as { port: number }).port
    try {
      fs.writeFileSync(owner, JSON.stringify({ home: root }))
      fs.writeFileSync(path.join(dir, 'daemon.port'), String(port))
      const daemon = new LocalDaemon({ daemonDir: dir, binaryPath: path.join(root, 'never-started') })
      const start = () => (daemon as unknown as { ensureRunningOrInProcess(): Promise<number> }).ensureRunningOrInProcess()
      expect(await start()).toBe(port)
      expect(daemon.wsUrl).toBe(`ws://localhost:${port}`)
      expect(readOwnerHome(dir)).toEqual({ home: root })
      await new Promise<void>((r) => { for (const c of door.clients) c.terminate(); door.close(() => r()) })
      await expect(start()).rejects.toThrow(/Refusing to start in the production Walnut server dir/)
    } finally {
      door.close()
      for (const f of [owner, path.join(dir, 'daemon.port')]) fs.rmSync(f, { force: true })
    }
  }, 60_000)
})

describe('every way to the lock is behind the check', () => {
  const src = path.resolve(__dirname, '../../src')
  const callers = (word: string): string[] => execFileSync('grep', ['-rlE', '--include=*.ts', word, src], { encoding: 'utf8' })
    .trim().split('\n').map((f) => path.relative(src, f)).sort()

  it('the instance lock is taken by the process manager alone, after the check', () => {
    // A new file that takes the lock: ask dirStartRefusal first, then list it here.
    expect(callers('acquireDaemonInstanceLock\\(')).toEqual(['providers/daemon-instance-lock.ts', 'providers/daemon-standalone.ts'])
    const text = fs.readFileSync(path.join(src, 'providers/daemon-standalone.ts'), 'utf8')
    const check = text.indexOf('dirStartRefusal(dirStart)')
    const own = text.indexOf('const acquire = () => acquireDaemonInstanceLock(')
    expect(check).toBeGreaterThan(0)
    expect(own).toBeGreaterThan(check)
    // Two takers: this dir's lock (above), and the shared dir's, taken only once this one is held.
    expect(text.split('acquireDaemonInstanceLock({').length - 1).toBe(2)
    expect(text.indexOf('await withSharedDirLock(lock)')).toBeGreaterThan(own)
  })

  it('a server asks before it stops a program that serves the dir, or starts one', () => {
    const text = fs.readFileSync(path.join(src, 'providers/local-daemon.ts'), 'utf8')
    const ensure = text.slice(text.indexOf('private async ensureRunningOrInProcess()'))
    expect(ensure.indexOf('this.startRefusal()')).toBeLessThan(ensure.indexOf('this.startInProcess()'))
    expect(ensure.indexOf('this.startRefusal()')).toBeLessThan(ensure.indexOf('this.ensureRunningInner()'))
    const hold = text.slice(text.indexOf('async holdInProcess()'))
    expect(hold.indexOf('this.startRefusal()')).toBeLessThan(hold.indexOf('this.startInProcess()'))
  })
})
