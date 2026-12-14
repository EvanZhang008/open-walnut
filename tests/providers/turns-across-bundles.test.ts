/**
 * A task directory's marker and a transcript's archive lock each change one step at a time in a
 * process, however many copies of their module it loaded. A built server loads the in-process
 * daemon as its own bundle (src/providers/in-process-daemon.ts), so task-dir-markers.ts and
 * transcript-archive.ts exist twice in one pid, and since 2026-12-14 (their sync file calls held
 * the server's loop) each step is several awaits, kept in order by a per-key turn table. Two
 * copies here (vi.resetModules, then a second import) race on one directory and on one stale
 * lock: with a table per copy, both write one temp file (one rename then fails, and the start gets
 * no task directory) and both break the stale lock (both hold it).
 *
 * Also here: a stale lock broken by another process between this one's look and its unlink is
 * never removed (the look and the unlink are of the same file: its inode and time).
 *
 * MACHINE SAFETY: every path is a temp dir.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Calls on the files under test meet: `meet(call)` waits until another call of the same name
 * arrives (two writers at one step) or a while passes (one writer alone, as with a shared turn).
 */
const fx = vi.hoisted(() => {
  const f = {
    on: false,
    /** The step names two writers must meet at, and the ones waiting there. */
    meetAt: new Set<string>(),
    waiting: new Map<string, () => void>(),
    /** At most this many writes of the marker's temp file were under way at once. */
    inside: 0,
    most: 0,
    /** Runs once, before the first lstat or unlink of the lock (another process breaking it). */
    beforeCheck: null as null | (() => void),
    /** The second unlink of the lock waits for an exclusive create of it (the first taker's). */
    unlinks: 0,
    created: null as null | Promise<void>,
    madeIt: null as null | (() => void),
    async meet(step: string): Promise<void> {
      if (!f.on || !f.meetAt.has(step)) return
      const other = f.waiting.get(step)
      if (other) { f.waiting.delete(step); other(); return }
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { if (f.waiting.get(step) === done) f.waiting.delete(step); resolve() }, 300)
        const done = () => { clearTimeout(t); resolve() }
        f.waiting.set(step, done)
      })
    },
  }
  return f
})

vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  const isMarkerTmp = (p: unknown) => typeof p === 'string' && /\.walnut-task\.json\..*\.tmp$/.test(p)
  const isLock = (p: unknown) => typeof p === 'string' && p.endsWith('.walnut-archive.lock')
  const wrapped = {
    ...real,
    writeFile: async (...a: Parameters<typeof real.writeFile>) => {
      if (!isMarkerTmp(a[0])) return real.writeFile(...a)
      await fx.meet('markerWrite')
      fx.inside++
      fx.most = Math.max(fx.most, fx.inside)
      try { return await real.writeFile(...a) } finally { fx.inside-- }
    },
    rename: async (...a: Parameters<typeof real.rename>) => {
      if (isMarkerTmp(a[0])) await fx.meet('markerRename')
      return real.rename(...a)
    },
    stat: async (...a: Parameters<typeof real.stat>) => {
      if (isLock(a[0])) await fx.meet('lockLook')
      return real.stat(...a)
    },
    open: async (...a: Parameters<typeof real.open>) => {
      if (isLock(a[0]) && a[1] === 'r') await fx.meet('lockLook')
      const fh = await real.open(...a)
      if (isLock(a[0]) && a[1] === 'wx') fx.madeIt?.()
      return fh
    },
    lstat: async (...a: Parameters<typeof real.lstat>) => {
      if (isLock(a[0]) && fx.beforeCheck) { const b = fx.beforeCheck; fx.beforeCheck = null; b() }
      return real.lstat(...a)
    },
    unlink: async (...a: Parameters<typeof real.unlink>) => {
      if (isLock(a[0])) {
        if (fx.beforeCheck) { const b = fx.beforeCheck; fx.beforeCheck = null; b() }
        if (fx.on && fx.created && ++fx.unlinks === 2) await Promise.race([fx.created, new Promise((r) => setTimeout(r, 300))])
      }
      return real.unlink(...a)
    },
  }
  return { ...wrapped, default: wrapped }
})

const markersA = await import('../../src/providers/task-dir-markers.js')
const archiveA = await import('../../src/providers/transcript-archive.js')
vi.resetModules()
const markersB = await import('../../src/providers/task-dir-markers.js')
const archiveB = await import('../../src/providers/transcript-archive.js')

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-turns-across-bundles-')))
afterAll(() => {
  fx.on = false
  if (root.includes('walnut-turns-across-bundles-')) fs.rmSync(root, { recursive: true, force: true })
})

/** A pid no process has (a crashed holder's). */
function deadPid(): number {
  for (let pid = 4_000_000; pid > 3_000_000; pid -= 7919) {
    try { process.kill(pid, 0) } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ESRCH') return pid }
  }
  throw new Error('no free pid found')
}

describe('two copies of a module in one process', () => {
  it('are two copies (the race below is between them)', () => {
    expect(markersA).not.toBe(markersB)
    expect(markersA.ensureTaskDir).not.toBe(markersB.ensureTaskDir)
    expect(archiveA.archiveInternals.lockWait).not.toBe(archiveB.archiveInternals.lockWait)
  })

  it('make one task directory\'s marker one at a time, and both get the directory', async () => {
    const tasks = path.join(root, 'tasks')
    fx.meetAt = new Set(['markerWrite', 'markerRename'])
    fx.most = 0
    fx.on = true
    try {
      const [a, b] = await Promise.all([
        markersA.ensureTaskDir(tasks, 'task-twice', '/data/home-one'),
        markersB.ensureTaskDir(tasks, 'task-twice'),
      ])
      expect(a).toBe(path.join(tasks, 'task-twice'))
      expect(b).toBe(path.join(tasks, 'task-twice'))
    } finally { fx.on = false; fx.meetAt = new Set() }
    expect(fx.most).toBe(1)
    // Whole, the first writer's home kept.
    const marker = JSON.parse(fs.readFileSync(path.join(tasks, 'task-twice', '.walnut-task.json'), 'utf8')) as { taskId: string; home?: string }
    expect(marker).toMatchObject({ taskId: 'task-twice', home: '/data/home-one' })
    expect(fs.readdirSync(path.join(tasks, 'task-twice')).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('break one stale archive lock once: exactly one of them holds it', async () => {
    const dir = path.join(root, 'proj')
    fs.mkdirSync(dir, { recursive: true })
    const lock = path.join(dir, '.s-race.walnut-archive.lock')
    fs.writeFileSync(lock, JSON.stringify({ pid: deadPid(), at: Date.now() - 3_600_000, token: 'crashed' }))
    const old = (Date.now() - 3_600_000) / 1000
    fs.utimesSync(lock, old, old)
    fx.meetAt = new Set(['lockLook'])
    fx.unlinks = 0
    fx.created = new Promise<void>((r) => { fx.madeIt = r })
    fx.on = true
    let held: Array<{ token: string } | null>
    try {
      held = await Promise.all([
        archiveA.archiveInternals.lockWait(dir, 's-race', 0),
        archiveB.archiveInternals.lockWait(dir, 's-race', 0),
      ]) as Array<{ token: string } | null>
    } finally { fx.on = false; fx.meetAt = new Set(); fx.created = null; fx.madeIt = null }
    expect(held.filter(Boolean)).toHaveLength(1)
    const token = (JSON.parse(fs.readFileSync(lock, 'utf8')) as { token: string }).token
    expect(held.find(Boolean)!.token).toBe(token)
  })
})

describe('a stale archive lock', () => {
  it('is never removed once another process broke it and took a fresh one meanwhile', async () => {
    const dir = path.join(root, 'proj-fresh')
    fs.mkdirSync(dir, { recursive: true })
    const lock = path.join(dir, '.s-fresh.walnut-archive.lock')
    fs.writeFileSync(lock, JSON.stringify({ pid: deadPid(), at: Date.now() - 3_600_000, token: 'crashed' }))
    const old = (Date.now() - 3_600_000) / 1000
    fs.utimesSync(lock, old, old)
    // Another process breaks it and takes it, after this one judged it stale and before it removes it.
    const fresh = JSON.stringify({ pid: process.pid, at: Date.now(), token: 'the-other-process' })
    fx.beforeCheck = () => { fs.unlinkSync(lock); fs.writeFileSync(lock, fresh) }
    let h: unknown
    try { h = await archiveA.archiveInternals.lockWait(dir, 's-fresh', 0) } finally { fx.beforeCheck = null }
    expect(h).toBeNull()
    expect(fs.readFileSync(lock, 'utf8')).toBe(fresh)
  })
})
