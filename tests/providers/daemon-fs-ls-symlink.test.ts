/**
 * Daemon `fs.ls` — symlink classification.
 *
 * A home directory can be a symlink to a directory elsewhere on the host.
 * `readdir({withFileTypes})` has lstat semantics, so an unfollowed link would be
 * reported as `type: 'other'`, the picker's BFS would drop it, and that home
 * would be invisible under `/home/`. The daemon therefore follows the link once
 * and marks it `symlink: true` so walkers list it without descending.
 *
 * Two layers:
 *   1. real binary: spawn this machine's dist/daemon-binaries file against an
 *      isolated dir and call fs.ls over a direct WS (skips when not built);
 *   2. source check: the daemon lists through fs-ls-core.ts, whose
 *      isSymbolicLink() branch follows the link once.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'
import { HOST_DAEMON_BINARY } from '../e2e/fixtures/budget-artifacts.js'

const ROOT = path.resolve(__dirname, '../..')
const BINARY = path.join(ROOT, 'dist', 'daemon-binaries', HOST_DAEMON_BINARY)
const hasBinary = fs.existsSync(BINARY)
const d = hasBinary ? describe : describe.skip

const DAEMON_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fsls-real-'))
const PORT_FILE = path.join(DAEMON_DIR, 'daemon.port')
const PID_FILE = path.join(DAEMON_DIR, 'daemon.pid')
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-fsls-data-'))
const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }

let daemonPid: number | null = null
let daemonPort = 0

async function waitFor(cond: () => boolean, ms: number, label = 'condition'): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  if (!cond()) throw new Error(`timed out waiting for ${label}`)
}

d('fs.ls against the real daemon binary — symlinks', () => {
  beforeAll(async () => {
    // DATA_DIR/
    //   home/carol/            real dir
    //   home/alice -> ../local/alice   symlink to a dir (a linked home)
    //   home/notes.md -> ../local/alice/notes.md   symlink to a file
    //   home/broken -> ../nowhere   dangling
    //   local/alice/bin/           real dir behind the link
    fs.mkdirSync(path.join(DATA_DIR, 'home/carol'), { recursive: true })
    fs.mkdirSync(path.join(DATA_DIR, 'local/alice/bin'), { recursive: true })
    fs.writeFileSync(path.join(DATA_DIR, 'local/alice/notes.md'), 'hi')
    fs.symlinkSync('../local/alice', path.join(DATA_DIR, 'home/alice'))
    fs.symlinkSync('../local/alice/notes.md', path.join(DATA_DIR, 'home/notes.md'))
    fs.symlinkSync('../nowhere', path.join(DATA_DIR, 'home/broken'))

    const env: NodeJS.ProcessEnv = { ...process.env, WALNUT_DAEMON_DIR: DAEMON_DIR }
    delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID
    delete env.VITEST_POOL_ID; delete env.OPEN_WALNUT_HOME
    const proc = spawn(BINARY, ['--start'], { detached: true, stdio: 'ignore', env })
    proc.unref()
    await waitFor(() => fs.existsSync(PORT_FILE), 10_000, 'daemon port file')
    daemonPort = parseInt(fs.readFileSync(PORT_FILE, 'utf-8').trim(), 10)
    daemonPid = parseInt(fs.readFileSync(PID_FILE, 'utf-8').trim(), 10)
  }, 30_000)

  afterAll(() => {
    // Only ever signal the pid the isolated daemon wrote for itself.
    if (daemonPid && daemonPid > 1) { try { process.kill(daemonPid, 'SIGTERM') } catch {} }
    for (const dir of [DAEMON_DIR, `${DAEMON_DIR}-streams`, DATA_DIR]) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
    }
  })

  it('a symlink to a dir is type:dir + symlink:true; to a file is type:file; dangling is other', async () => {
    const conn = new DaemonConnection('fsls-real', TARGET)
    try {
      await conn.connectDirect(`ws://127.0.0.1:${daemonPort}`)
      const res = await conn.send('fs.ls', { path: path.join(DATA_DIR, 'home') })
      expect(res.ok).toBe(true)
      const byName = new Map((res.entries as Array<{ name: string; type: string; symlink?: boolean }>).map(e => [e.name, e]))
      expect(byName.get('carol')).toMatchObject({ type: 'dir' })
      expect(byName.get('carol')?.symlink).toBeUndefined()
      expect(byName.get('alice')).toMatchObject({ type: 'dir', symlink: true })
      expect(byName.get('notes.md')).toMatchObject({ type: 'file', symlink: true })
      expect(byName.get('broken')).toMatchObject({ type: 'other', symlink: true })
    } finally {
      conn.disconnect()
    }
  })

  it('detail:true still adds size/mtime for a symlinked file', async () => {
    const conn = new DaemonConnection('fsls-real-detail', TARGET)
    try {
      await conn.connectDirect(`ws://127.0.0.1:${daemonPort}`)
      const res = await conn.send('fs.ls', { path: path.join(DATA_DIR, 'home'), detail: true })
      const notes = (res.entries as Array<{ name: string; size?: number; mtimeMs?: number }>).find(e => e.name === 'notes.md')
      expect(notes?.size).toBe(2)
      expect(typeof notes?.mtimeMs).toBe('number')
    } finally {
      conn.disconnect()
    }
  })
})

describe('fs.ls symlink handling — source check (daemon-standalone + fs-ls-core)', () => {
  // The daemon's runtime: daemon-standalone.ts and its area modules (fs.ls is daemon-fs-read.ts).
  const standalone = daemonRuntimeText()

  const fsLsBody = (src: string) => {
    const start = src.indexOf('function cmdFsLs(')
    const end = src.indexOf('function cmdFsFind(', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    return src.slice(start, end)
  }

  it('the daemon lists through the shared lister, which follows symlinks with stat() and tags them symlink:true', () => {
    // The listing lives in fs-ls-core.ts (per-entry and whole-listing time
    // budgets); the standalone imports it.
    expect(fsLsBody(standalone)).toContain('fsLs.list(dirPath, cmd.detail === true)')
    expect(standalone).toMatch(/const fsLs = createFsLs\(\{\s*readdir: .*fs\.promises\.readdir\(d, \{ withFileTypes: true \}\)[\s\S]{0,80}stat: .*fs\.promises\.stat\(p\)/)
    const core = fs.readFileSync(path.join(ROOT, 'src/providers/fs-ls-core.ts'), 'utf-8')
    expect(core).toContain('e.isSymbolicLink()')
    expect(core).toContain('symlink: true')
    expect(core).toContain('var full = base + e.name')
    // A link's stat is grouped by the directory its target lives in (readlink),
    // so links into one dead mount share one slot; the daemon passes readlink.
    expect(core).toContain('statWithin(full, await linkGroup(full, dir, deadline), deadline)')
    expect(standalone).toContain('readlink: (p) => fs.promises.readlink(p)')
  })
})
