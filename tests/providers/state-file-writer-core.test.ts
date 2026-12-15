/**
 * The trigger files' writer (state-file-writer-core.ts): the newest content per file, written off
 * the thread, read back before it lands, written synchronously at a stop.
 *
 * Why it exists: 2026-12-09 on the Mac one trigger tick held the server's event loop 6.6 s for 8
 * state writes, another 7.3 s for 11 (writeFileSync/renameSync on a slow file system path). These
 * tests hold every async write of a fake fs at a gate, so each claim is checked while the write is
 * still in flight, the way a slow disk leaves it.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import realFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStateFileWriter, type StateFileWrite } from '../../src/providers/state-file-writer-core.js'
import { eventually } from '../helpers/wall-clock-cures.js'
import type { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'

const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'walnut-state-writer-'))
afterAll(() => realFs.rmSync(root, { recursive: true, force: true }))
let n = 0
const freshDir = () => { const d = path.join(root, `case-${++n}`); realFs.mkdirSync(d); return d }

/** A real fs whose async renames wait at a gate, with every synchronous write counted. */
function slowFs(opts: { gateUnlink?: boolean } = {}) {
  let open: () => void = () => {}
  let gate = new Promise<void>((r) => { open = r })
  const sync: string[] = []
  const renames: string[] = []
  const gatedUnlinks: string[] = []
  const fs = {
    ...realFs,
    writeFileSync: ((...a: Parameters<typeof realFs.writeFileSync>) => { sync.push('writeFileSync'); return realFs.writeFileSync(...a) }) as typeof realFs.writeFileSync,
    renameSync: ((a: realFs.PathLike, b: realFs.PathLike) => { sync.push('renameSync'); return realFs.renameSync(a, b) }) as typeof realFs.renameSync,
    promises: {
      ...realFs.promises,
      rename: async (a: realFs.PathLike, b: realFs.PathLike) => { renames.push(String(b)); await gate; return realFs.promises.rename(a, b) },
      unlink: async (a: realFs.PathLike) => { if (opts.gateUnlink && !String(a).endsWith('.tmp')) { gatedUnlinks.push(String(a)); await gate }; return realFs.promises.unlink(a) },
    },
  } as unknown as typeof realFs
  return {
    fs, sync, renames, gatedUnlinks,
    release: () => { open(); },
    reclose: () => { gate = new Promise<void>((r) => { open = r }) },
  }
}

const noDeadline = (() => () => {}) as unknown as typeof armFilePoolDeadline
/** Waits until `n` renames are held at the gate (each one has made its dir and temp file first). */
const atGate = (slow: { renames: string[] }, n: number) => vi.waitFor(() => expect(slow.renames).toHaveLength(n))
/** Waits until the removal's unlink is held at the gate. */
const atUnlink = (slow: { gatedUnlinks: string[] }) => vi.waitFor(() => expect(slow.gatedUnlinks).toHaveLength(1))
/** Waits until no write is queued or still running in the pool (a given-up write included). */
const drained = (files: { pending(): number }) => vi.waitFor(() => expect(files.pending()).toBe(0))

function writer(fs: typeof realFs, logs: Array<{ msg: string; meta: Record<string, unknown> }> = [], armDeadline = noDeadline, now?: () => number) {
  return createStateFileWriter({ fs, dirname: path.dirname, armDeadline, log: (_l, msg, meta) => { logs.push({ msg, meta }) }, ...(now ? { now } : {}) })
}

const w = (text: string, extra: Partial<StateFileWrite> = {}): StateFileWrite => ({ text, mkdir: true, failMsg: 'state persist failed', meta: { id: 'x' }, ...extra })
const read = (file: string) => realFs.readFileSync(file, 'utf8')
const temps = (dir: string) => realFs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))

describe('state files are written off the thread, newest content only', () => {
  it('a write returns at once, makes no synchronous call, and lands when the disk answers', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const file = path.join(dir, 'a.json')
    const done = files.write(file, w('{"v":1}'))
    await atGate(slow, 1)
    expect(slow.sync).toEqual([])
    expect(realFs.existsSync(file), 'still in flight: nothing renamed yet').toBe(false)
    expect(files.unsaved(file)).toBe('{"v":1}')
    slow.release()
    expect(await done).toBe(true)
    expect(read(file)).toBe('{"v":1}')
    expect(files.unsaved(file)).toBeUndefined()
    expect(temps(dir)).toEqual([])
  })

  it('changes asked while a write is in flight are written once after it, the newest only, in order', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const file = path.join(dir, 'b.json')
    const first = files.write(file, w('1'))
    await atGate(slow, 1)
    const later = [files.write(file, w('2')), files.write(file, w('3'))]
    expect(files.unsaved(file), 'the newest wins over what is in flight').toBe('3')
    slow.release()
    expect(await Promise.all([first, ...later])).toEqual([true, true, true])
    expect(read(file)).toBe('3')
    expect(files.stats()).toMatchObject({ async: 2, requests: 3, coalesced: 1, sync: 0 })
    expect(slow.renames.filter((r) => r === file)).toHaveLength(2)
  })

  it('sameMtimeAs: the file takes the other file\'s mtime once it landed (the shared copy)', async () => {
    const dir = freshDir()
    const files = writer(realFs)
    const own = path.join(dir, 'own', 'c.json')
    const shared = path.join(dir, 'shared', 'c.json')
    await files.write(own, w('{"own":1}'))
    realFs.utimesSync(own, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
    expect(await files.write(shared, w('{"shared":1}', { sameMtimeAs: own }))).toBe(true)
    expect(read(shared)).toBe('{"shared":1}')
    expect(realFs.statSync(shared).mtimeMs).toBe(realFs.statSync(own).mtimeMs)
    // Not there: the file keeps its own mtime, and the write still lands.
    expect(await files.write(path.join(dir, 'lone.json'), w('x', { sameMtimeAs: path.join(dir, 'missing.json') }))).toBe(true)
  })

  it('flushSync writes the newest content now; the older write still in flight never lands over it', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const file = path.join(dir, 'd.json')
    const old = files.write(file, w('old'))
    await atGate(slow, 1)
    const newer = files.write(file, w('new'))
    expect(files.pending()).toBe(1)
    expect(files.flushSync()).toBe(1)
    expect(read(file)).toBe('new')
    expect(await Promise.all([old, newer])).toEqual([true, true])
    expect(files.unsaved(file)).toBeUndefined()
    // The disk answers the old write now: it was given up (its temp is gone), so nothing moves.
    slow.release()
    await drained(files)
    expect(read(file)).toBe('new')
    expect(temps(dir)).toEqual([])
    expect(files.flushSync(), 'nothing left to write').toBe(0)
    expect(files.pending()).toBe(0)
  })

  // The pool has not written the older write's temp yet (its writeFile still queued, as on a slow
  // pool after a wake): the unlink of a stop finds nothing, and only the generation check before
  // its rename keeps it from landing over what the stop wrote, or a stopped writer from writing.
  for (const stop of ['flushSync', 'abandon'] as const) {
    it(`${stop} while the older write has not written its temp yet: it never lands, and leaves no temp`, async () => {
      const dir = freshDir()
      let open: () => void = () => {}
      const gate = new Promise<void>((r) => { open = r })
      const asked: string[] = []
      const fs = { ...realFs, promises: { ...realFs.promises, writeFile: async (...a: Parameters<typeof realFs.promises.writeFile>) => { asked.push(String(a[0])); await gate; return realFs.promises.writeFile(...a) } } } as unknown as typeof realFs
      const files = writer(fs)
      const file = path.join(dir, 'g.json')
      void files.write(file, w('old'))
      await eventually('the temp write is asked', () => asked.length === 1)
      if (stop === 'flushSync') {
        void files.write(file, w('new'))
        expect(files.flushSync()).toBe(1)
        expect(read(file)).toBe('new')
      } else files.abandon()
      open()
      await drained(files)
      expect(realFs.existsSync(file) ? read(file) : null).toBe(stop === 'flushSync' ? 'new' : null)
      expect(temps(dir)).toEqual([])
    })
  }

  it('a synchronous write that fails still gives the older async write up: it never lands later', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const logs: Array<{ msg: string; meta: Record<string, unknown> }> = []
    const files = writer(slow.fs, logs)
    const file = path.join(dir, 'k.json')
    const old = files.write(file, w('old'))
    await atGate(slow, 1)
    void files.write(file, w('new'))
    // A full disk: the sync temp cannot be written.
    const failing = vi.spyOn(slow.fs, 'writeFileSync').mockImplementation(() => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }) })
    files.flushSync()
    failing.mockRestore()
    expect(logs.map((l) => l.msg)).toContain('state persist failed')
    expect(await old).toBe(false)
    slow.release()
    await drained(files)
    expect(realFs.existsSync(file), 'the given-up write moved nothing').toBe(false)
    // The next change writes again, in the same queue.
    expect(await files.write(file, w('later'))).toBe(true)
    expect(read(file)).toBe('later')
  })

  it('a removal runs after the writes asked before it, and reads as gone meanwhile', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const file = path.join(dir, 'e.json')
    realFs.writeFileSync(file, 'before')
    void files.write(file, w('written'))
    const removed = files.remove(file)
    expect(files.unsaved(file)).toBeNull()
    slow.release()
    expect(await removed).toBe(true)
    expect(realFs.existsSync(file)).toBe(false)
  })

  it('a failed write is logged, answers false, leaves no temp, and the next change writes again', async () => {
    const dir = freshDir()
    const logs: Array<{ msg: string; meta: Record<string, unknown> }> = []
    const files = writer(realFs, logs)
    const file = path.join(dir, 'missing-dir', 'f.json')
    expect(await files.write(file, w('x', { mkdir: false, meta: { id: 'f1' } }))).toBe(false)
    expect(logs).toEqual([expect.objectContaining({ msg: 'state persist failed', meta: expect.objectContaining({ id: 'f1', error: expect.stringContaining('ENOENT') }) })])
    expect(files.unsaved(file)).toBeUndefined()
    expect(await files.write(file, w('y'))).toBe(true)
    expect(read(file)).toBe('y')
  })

  it('landed() resolves only once every write asked before it has ended', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    void files.write(path.join(dir, 'g1.json'), w('1'))
    void files.write(path.join(dir, 'g2.json'), w('2'))
    let landed = false
    const wait = files.landed().then(() => { landed = true })
    await atGate(slow, 2)
    expect(landed).toBe(false)
    slow.release()
    await wait
    expect(read(path.join(dir, 'g1.json'))).toBe('1')
    expect(read(path.join(dir, 'g2.json'))).toBe('2')
    await expect(files.landed()).resolves.toBe(true)
  })

  it('a wedged file pool: the write past its deadline is made synchronously, so is every write until the stuck one ends, and it never lands over them', async () => {
    const dir = freshDir()
    const slow = slowFs()
    let wedge: (() => void) | null = null
    const armDeadline = ((o: { onWedged: () => void }) => { wedge = o.onWedged; return () => {} }) as unknown as typeof armFilePoolDeadline
    let clock = 1_000_000
    const files = writer(slow.fs, [], armDeadline, () => clock)
    const file = path.join(dir, 'h.json')
    const stuck = files.write(file, w('stuck'))
    await atGate(slow, 1)
    const newer = files.write(file, w('newer'))
    expect(wedge).not.toBeNull()
    // No call of this writer came back for longer than the deadline: wedged.
    clock += 10_000
    wedge!()
    expect(read(file)).toBe('newer')
    expect(await Promise.all([stuck, newer])).toEqual([true, true])
    // While the stuck write has not ended, a write of any file is made here at once.
    const other = path.join(dir, 'i.json')
    const syncBefore = files.stats().sync
    expect(await files.write(other, w('other'))).toBe(true)
    expect(read(other)).toBe('other')
    expect(files.stats().sync).toBe(syncBefore + 1)
    slow.release()
    await drained(files)
    expect(read(file)).toBe('newer')
    expect(temps(dir)).toEqual([])
    // The stuck one ended: writes go off the thread again.
    const asyncBefore = files.stats().async
    expect(await files.write(other, w('other-2'))).toBe(true)
    expect(files.stats().async).toBe(asyncBefore + 1)
  })

  it('a wedge also writes, here, the writes waiting for a place: none is left waiting for the stuck pool', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const wedges: Array<() => void> = []
    const armDeadline = ((o: { onWedged: () => void }) => { wedges.push(o.onWedged); return () => {} }) as unknown as typeof armFilePoolDeadline
    let clock = 1_000_000
    const files = writer(slow.fs, [], armDeadline, () => clock)
    const names = ['w0', 'w1', 'w2', 'w3'].map((n) => path.join(dir, `${n}.json`))
    const done = names.map((f) => files.write(f, w(path.basename(f))))
    await atGate(slow, 2)
    expect(slow.renames).toHaveLength(2)
    clock += 10_000
    wedges[0]!()
    // The wedged one and the two that waited are on disk now; the other one at the gate is left to finish.
    expect(await Promise.all([done[0], done[2], done[3]])).toEqual([true, true, true])
    for (const i of [0, 2, 3]) expect(read(names[i]!)).toBe(path.basename(names[i]!))
    slow.release()
    expect(await done[1]).toBe(true)
    await drained(files)
    names.forEach((f) => expect(read(f)).toBe(path.basename(f)))
    expect(temps(dir)).toEqual([])
  })

  it('a probe that misses while this writer\'s own calls still come back is a busy pool, not a wedged one: nothing goes synchronous', async () => {
    const dir = freshDir()
    const slow = slowFs()
    let wedge: (() => void) | null = null
    let armed = 0
    const armDeadline = ((o: { onWedged: () => void }) => { wedge = o.onWedged; armed++; return () => {} }) as unknown as typeof armFilePoolDeadline
    const clock = 1_000_000
    const files = writer(slow.fs, [], armDeadline, () => clock)
    const file = path.join(dir, 'p.json')
    const done = files.write(file, w('busy'))
    await atGate(slow, 1)
    const before = armed
    wedge!()
    expect(files.stats().sync).toBe(0)
    expect(armed, 'watched again').toBe(before + 1)
    expect(realFs.existsSync(file)).toBe(false)
    slow.release()
    expect(await done).toBe(true)
    expect(files.stats().sync).toBe(0)
  })

  it('at most two writes are in the file pool at once; the rest wait in order and all land', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const names = Array.from({ length: 11 }, (_, i) => path.join(dir, `t${i}.json`))
    const done = names.map((f, i) => files.write(f, w(String(i))))
    await atGate(slow, 2)
    expect(slow.renames, 'two at the gate, nine waiting').toHaveLength(2)
    expect(slow.sync).toEqual([])
    expect(files.pending()).toBe(11)
    slow.release()
    expect(await Promise.all(done)).toEqual(names.map(() => true))
    names.forEach((f, i) => expect(read(f)).toBe(String(i)))
  })

  it('a removal already in the pool\'s hands cannot be given up: what a sync write put there is written again after it', async () => {
    const dir = freshDir()
    const slow = slowFs({ gateUnlink: true })
    const files = writer(slow.fs)
    const file = path.join(dir, 'r.json')
    realFs.writeFileSync(file, 'stale')
    const removed = files.remove(file)
    await atUnlink(slow)
    void files.write(file, w('re-armed'))
    files.flushSync()
    expect(read(file)).toBe('re-armed')
    expect(files.unsaved(file), 'still owed until the unlink ended').toBe('re-armed')
    // The unlink lands now and deletes it; the writer puts it back.
    slow.release()
    await removed
    await drained(files)
    expect(read(file)).toBe('re-armed')
    expect(files.unsaved(file)).toBeUndefined()
  })

  it('abandon (a zombie\'s stop): nothing queued is written and the write in flight never lands', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const file = path.join(dir, 'z.json')
    const inFlight = files.write(file, w('zombie'))
    await atGate(slow, 1)
    files.abandon()
    expect(await inFlight).toBe(false)
    expect(await files.write(file, w('after'))).toBe(false)
    slow.release()
    await drained(files)
    expect(realFs.existsSync(file)).toBe(false)
    expect(files.flushSync()).toBe(0)
  })

  it('landed() with a time limit answers false instead of waiting for good, and only waits for the files it matches', async () => {
    const dir = freshDir()
    const slow = slowFs()
    const files = writer(slow.fs)
    const a = path.join(dir, 'a', 'x.json')
    void files.write(a, w('1'))
    expect(files.pendingSince(a)).toBeTypeOf('number')
    expect(await files.landed({ timeoutMs: 50 })).toBe(false)
    expect(await files.landed({ match: (f) => !f.startsWith(path.join(dir, 'a')) })).toBe(true)
    slow.release()
    expect(await files.landed({ timeoutMs: 5_000 })).toBe(true)
    expect(files.pendingSince(a)).toBeUndefined()
  })
})
