/**
 * The session daemon (daemon-standalone.ts), booted for real, on the two things
 * this change gave it: a daemon dir moved to ~/.cache/open-walnut (because /tmp
 * could not take it) keeps PRODUCTION semantics (streams under
 * ~/.open-walnut/tmp/streams, the user's `walnut` shim installed), and fs.ls
 * answers through the shared budgeted lister.
 *
 * MACHINE SAFETY: HOME is a temp dir, so "~/.cache/open-walnut" and every path
 * the production branch writes (streams, ~/.local/bin) live inside it; the
 * legacy /tmp streams dir is pointed at an empty temp path so nothing real is
 * migrated; PATH is pinned to system dirs and SHELL=/bin/sh; random port; the
 * daemon is SIGKILLed after each test (no session is ever started, so there is
 * no process group to reap).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { testBun } from '../helpers/bun-runtime.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { readDaemonInstanceHolder } from '../../src/providers/daemon-instance-lock.js'
import { DAEMON_STATE_MARKERS, SHARED_DAEMON_DIR } from '../../src/lib/daemon-dir.js'
import { DAEMON_DIR_IN_HOME, SHARED_PLACES_LEFT_ALONE } from '../../src/providers/daemon-shared-places.js'

let root = ''
const BUN: string | undefined = testBun()
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')
let proc: ChildProcess | null = null
let ws: WebSocket | null = null

/**
 * A machine nothing real runs on: walnut-dev's test container (its /.dockerenv and WALNUT_DEV=1),
 * or a runner GitHub hosts. There the test may leave the legacy streams dir unnamed and put a
 * made-up file in it. Never a dev box, a Mac, a devcontainer or a self-hosted runner, whose
 * /tmp/open-walnut* may be a person's own.
 */
const THROWAWAY_MACHINE = (fs.existsSync('/.dockerenv') && process.env.WALNUT_DEV === '1')
  || (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted')

interface LegacyProbe { dir: string; file: string; madeDir: boolean }

/** A made-up ended session's stream in the legacy dir (no pgid file: nothing runs it). */
function seedLegacyProbe(dir: string): LegacyProbe {
  const madeDir = !fs.existsSync(dir)
  if (madeDir) fs.mkdirSync(dir, { mode: 0o700 })
  const file = path.join(dir, `faked-home-probe-${process.pid}-${Date.now()}.jsonl`)
  fs.writeFileSync(file, '{"type":"made-up"}\n')
  return { dir, file, madeDir }
}

function unseedLegacyProbe(probe: LegacyProbe): void {
  fs.rmSync(probe.file, { force: true })
  if (probe.madeDir) { try { fs.rmdirSync(probe.dir) } catch { /* not empty: left */ } }
}

/** What a daemon would change in the shared places: the legacy dir's entries and the shared dir's registry name. */
function sharedPlacesSnapshot(legacy: string): string {
  const line = (p: string): string => { try { const st = fs.lstatSync(p); return `${p} ${st.ino} ${st.mtimeMs}` } catch { return `${p} gone` } }
  let entries: string[] = []
  try { entries = fs.readdirSync(legacy).sort() } catch { /* none */ }
  return [...entries.map((e) => line(path.join(legacy, e))), line(path.join(SHARED_DAEMON_DIR, 'sessions.json'))].join('\n')
}

/** A daemon's own files in a dir (its markers, logs, sockets, programs): name, inode and mtime; or absent. */
function daemonFilesIn(dir: string): string {
  let names: string[]
  try { names = fs.readdirSync(dir).sort() } catch { return 'absent' }
  const own = (n: string): boolean => (DAEMON_STATE_MARKERS as readonly string[]).includes(n) || n.startsWith('daemon') || n.endsWith('.sock') || n === 'bin'
  return names.filter(own).map((n) => { try { const st = fs.lstatSync(path.join(dir, n)); return `${n} ${st.ino} ${st.mtimeMs}` } catch { return `${n} gone` } }).join('\n')
}

/** `unset`: env names the daemon must not inherit (the test setup names a daemon dir for every worker). */
async function boot(env: Record<string, string>, unset: readonly string[] = []): Promise<void> {
  const full: Record<string, string | undefined> = { ...process.env, SHELL: '/bin/sh', PATH: '/usr/bin:/bin', ...env }
  for (const k of unset) delete full[k]
  for (const k of ['NVM_DIR', 'FNM_DIR', 'VOLTA_HOME', 'ASDF_DATA_DIR', 'XDG_DATA_HOME', 'WALNUT_STREAMS_DIR']) {
    if (!(k in env)) delete full[k]
  }
  proc = spawn(BUN!, [STANDALONE, '--start'], { env: full, stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc!.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc!.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc!, { daemonDir: full.WALNUT_DAEMON_DIR }, (err) => { clearTimeout(timer); reject(err) })
  })
  ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
}

function rpc(frame: Record<string, unknown>, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout')), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === frame.id) { clearTimeout(timer); ws!.off('message', onMessage); resolve(msg) }
    }
    ws!.on('message', onMessage)
    ws!.send(JSON.stringify(frame))
  })
}

async function waitFor(check: () => boolean, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return check()
}

afterEach(async () => {
  try { ws?.close() } catch { /* already closed */ }
  ws = null
  if (proc && proc.exitCode === null) {
    proc.kill('SIGKILL')
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2000)
      proc!.once('exit', () => { clearTimeout(t); resolve() })
    })
  }
  proc = null
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

describe.skipIf(!BUN)('standalone daemon (bun)', () => {
  it('a daemon in ~/.cache/open-walnut is a production daemon: home streams dir, user shim installed', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    const daemonDir = path.join(home, '.cache', 'open-walnut')
    fs.mkdirSync(daemonDir, { recursive: true })
    await boot({ HOME: home, WALNUT_DAEMON_DIR: daemonDir, WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') })

    expect(fs.existsSync(path.join(home, '.open-walnut', 'tmp', 'streams'))).toBe(true)
    expect(fs.existsSync(`${daemonDir}-streams`)).toBe(false)
    const shim = path.join(home, '.local', 'bin', 'walnut')
    expect(await waitFor(() => fs.existsSync(shim))).toBe(true)
    const text = fs.readFileSync(shim, 'utf-8')
    expect(text).toContain('walnut-user-shim v1')
    // With no WALNUT_DAEMON_DIR the shim looks in both production dirs and
    // exports the one it picks (the dir choice itself: walnut-user-shim.test.ts).
    expect(text).toContain('"$HOME/.cache/open-walnut"')
    expect(text).toContain('export WALNUT_DAEMON_DIR')
  }, 60_000)

  // 2026-12-14, clouddev: this file's first test left the real /tmp/open-walnut/sessions.json linked
  // into its temp dir: under bun the userInfo home answers $HOME, so the daemon took the faked home's
  // ~/.cache/open-walnut for the account's own. The machine-wide shared places (the shared dir and the
  // legacy streams dir, daemon-shared-places.ts) are the account's own daemon's only. Everywhere this
  // only reads the shared places; on a throwaway machine (walnut-dev's container, a GitHub-hosted runner)
  // it also leaves the legacy dir unnamed with a made-up ended session in it, and checks nothing there moved.
  it('a daemon under a faked HOME leaves every machine-wide shared place alone', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    const daemonDir = path.join(home, '.cache', 'open-walnut')
    fs.mkdirSync(daemonDir, { recursive: true })
    const legacy = '/tmp/' + 'open-walnut-streams'
    let probe: LegacyProbe | null = null
    try {
      probe = THROWAWAY_MACHINE ? seedLegacyProbe(legacy) : null
      const before = probe ? sharedPlacesSnapshot(legacy) : ''
      await boot({ HOME: home, WALNUT_DAEMON_DIR: daemonDir, ...(probe ? {} : { WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') }) })
      const log = (): string => fs.readdirSync(daemonDir).filter((f) => /^daemon-.*\.log$/.test(f))
        .map((f) => fs.readFileSync(path.join(daemonDir, f), 'utf-8')).join('\n')
      // The daemon says it leaves them alone, once it has read the passwd entry.
      expect(await waitFor(() => log().includes(SHARED_PLACES_LEFT_ALONE), 30_000)).toBe(true)
      expect(await waitFor(() => log().includes('startup: complete'), 30_000)).toBe(true)
      // A round trip after startup: the older-release link, were it made, is made by then.
      expect((await rpc({ id: 7, cmd: 'hello' })).runtime).toBe('bun')

      expect(log()).not.toContain('registry linked for older releases')
      expect(log()).not.toContain('legacy streams migration: done')
      let target: string | null = null
      try { target = fs.readlinkSync(path.join(SHARED_DAEMON_DIR, 'sessions.json')) } catch { /* no link there */ }
      expect(target === null || !target.startsWith(root)).toBe(true)
      // The shared dir's instance lock is not this daemon's (taking it logs nothing).
      const holder = await readDaemonInstanceHolder({ runtimeDir: SHARED_DAEMON_DIR, uid: process.getuid?.() ?? 0, deadlineMs: 2000 })
      expect(holder?.pid).not.toBe(proc!.pid)
      if (probe) {
        expect(fs.existsSync(probe.file)).toBe(true)
        expect(fs.existsSync(path.join(home, '.open-walnut', 'tmp', 'streams', path.basename(probe.file)))).toBe(false)
        expect(sharedPlacesSnapshot(legacy)).toBe(before)
      }
    } finally {
      if (probe) unseedLegacyProbe(probe)
    }
  }, 60_000)

  // 2026-12-16: with no WALNUT_DAEMON_DIR, a daemon under a faked HOME took the shared dir itself
  // (/tmp/open-walnut: 13 entries and its instance lock). Its default dir is the shared dir only for
  // the account's own daemon. Only on a throwaway machine: elsewhere a regression would make this test
  // the daemon of a person's own shared dir.
  it.skipIf(!THROWAWAY_MACHINE)('a daemon under a faked HOME with no named dir keeps its files in that HOME', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    const before = daemonFilesIn(SHARED_DAEMON_DIR)
    await boot({ HOME: home, WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') }, ['WALNUT_DAEMON_DIR', 'WALNUT_HOME_OVERRIDE'])
    const own = path.join(home, '.cache', 'open-walnut')
    const pid = (): number => { try { return parseInt(fs.readFileSync(path.join(own, 'daemon.pid'), 'utf-8').trim(), 10) } catch { return 0 } }
    expect(await waitFor(() => pid() === proc!.pid, 30_000)).toBe(true)
    const log = (): string => fs.readdirSync(own).filter((f) => /^daemon-.*\.log$/.test(f))
      .map((f) => fs.readFileSync(path.join(own, f), 'utf-8')).join('\n')
    expect(await waitFor(() => log().includes('startup: complete'), 30_000)).toBe(true)
    expect(log()).toContain(DAEMON_DIR_IN_HOME)
    expect((await rpc({ id: 8, cmd: 'hello' })).runtime).toBe('bun')
    // Nothing of a daemon's was made or touched in the shared dir, and its lock is not this daemon's.
    expect(daemonFilesIn(SHARED_DAEMON_DIR)).toBe(before)
    const holder = await readDaemonInstanceHolder({ runtimeDir: SHARED_DAEMON_DIR, uid: process.getuid?.() ?? 0, deadlineMs: 2000 })
    expect(holder?.pid).not.toBe(proc!.pid)
  }, 60_000)

  it('any other dir stays a sandbox: no home streams, no shim', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    await boot({ HOME: home, WALNUT_DAEMON_DIR: path.join(root, 'daemon'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') })
    const r = await rpc({ id: 1, cmd: 'fs.ls', path: root })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(path.join(root, 'daemon-streams'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.open-walnut', 'tmp', 'streams'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.local', 'bin', 'walnut'))).toBe(false)
  }, 60_000)

  it('a /tmp-dir (or sandbox) daemon refuses to delete a live daemon dir in ~/.cache/open-walnut', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    const other = path.join(home, '.cache', 'open-walnut')
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, 'daemon.pid'), '1')
    await boot({ HOME: home, WALNUT_DAEMON_DIR: path.join(root, 'daemon'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') })
    const r = await rpc({ id: 5, cmd: 'fs.rm', path: path.join(other, 'daemon.pid') })
    expect(r.ok).toBe(false)
    expect(String(r.error)).toMatch(/EDENIED/)
    expect(fs.existsSync(path.join(other, 'daemon.pid'))).toBe(true)
    const hello = await rpc({ id: 6, cmd: 'hello' })
    expect(hello.runtime).toBe('bun')
  }, 60_000)

  it('fs.ls answers through the shared lister: types, links, dangling links, detail, no partial flag when all answered', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fallback-dir-')))
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    const tree = path.join(root, 'tree')
    fs.mkdirSync(path.join(tree, 'src'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'a.txt'), 'hello')
    fs.symlinkSync(path.join(tree, 'src'), path.join(tree, 'linked'))
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(tree, 'dangling'))
    await boot({ HOME: home, WALNUT_DAEMON_DIR: path.join(root, 'daemon'), WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy-streams') })

    const r = await rpc({ id: 2, cmd: 'fs.ls', path: tree })
    expect(r.ok).toBe(true)
    expect(r).not.toHaveProperty('partial')
    const byName = Object.fromEntries((r.entries as Array<{ name: string }>).map((e) => [e.name, e]))
    expect(byName.src).toEqual({ name: 'src', type: 'dir' })
    expect(byName['a.txt']).toEqual({ name: 'a.txt', type: 'file' })
    expect(byName.linked).toEqual({ name: 'linked', type: 'dir', symlink: true })
    expect(byName.dangling).toEqual({ name: 'dangling', type: 'other', symlink: true })

    const d = await rpc({ id: 3, cmd: 'fs.ls', path: tree, detail: true })
    const file = (d.entries as Array<{ name: string; size?: number }>).find((e) => e.name === 'a.txt')
    expect(file?.size).toBe(5)

    const missing = await rpc({ id: 4, cmd: 'fs.ls', path: path.join(root, 'absent') })
    expect(missing.ok).toBe(false)
    expect(String(missing.error)).toMatch(/fs\.ls failed: .*ENOENT/)
  }, 60_000)
})
