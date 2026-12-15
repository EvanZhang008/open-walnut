/**
 * A Walnut's copy (offline host slice) is written off the event loop by the process manager inside
 * a server (offline-host-core.ts writeSliceNow through state-file-writer-core.ts). 2026-12-15, a
 * stall flight record of the Mac's server (the process manager runs inside its process there, so
 * its thread is the web server's): 248 ms of one hold in writeFileSync < writeAtomic < writeSliceNow.
 *
 * The copy's write makes no fs.*Sync call, the newest copy lands last, a stop writes at once and a
 * write still out never lands over it, a stopped runtime writes nothing, a wedged file pool falls
 * back to a synchronous write, two runtimes of one process share no temp, and what a killed
 * process left is swept. A host of its own still writes at once.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventually } from '../helpers/wall-clock-cures.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { createStateFileWriter, sweepStaleTemps, type StateFileWriter } from '../../src/providers/state-file-writer-core.js'
import { createOfflineHost, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'

const REPO = path.resolve(import.meta.dirname, '../..')

/** `real` with every fs.*Sync call recorded in `calls` (name and first argument). */
function countingFs(real: typeof fs = fs): { fs: typeof fs; calls: Array<{ call: string; arg: string }> } {
  const calls: Array<{ call: string; arg: string }> = []
  const wrapped = new Proxy(real, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof prop !== 'string' || !/Sync$/.test(prop) || typeof value !== 'function') return value
      return (...args: unknown[]) => { calls.push({ call: prop, arg: String(args[0]) }); return (value as (...a: unknown[]) => unknown).apply(target, args) }
    },
  })
  return { fs: wrapped, calls }
}

/** The off-loop writer a runtime inside a server makes (daemon-standalone.ts offLoopFiles). */
function serverWriter(fsImpl: typeof fs = fs, more: Partial<Parameters<typeof createStateFileWriter>[0]> = {}): StateFileWriter {
  return createStateFileWriter({ fs: fsImpl, dirname: path.dirname, armDeadline: armFilePoolDeadline, log: () => {}, ...more })
}

/** A promise and the function that settles it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>((r) => { open = r })
  return { wait, open }
}

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-slice-off-loop-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('a Walnut\'s copy (offline host slice)', () => {
  const HOME = '/fixture/walnut-home'
  const GAP_MS = 5 * 60_000
  const slice = (n: number): HostSlice => ({
    v: 1, home: HOME, hash: `h${n}`, asOf: Date.parse('2026-12-10T10:00:00Z') + n, host: 'devbox',
    sessions: [], tasks: [{ id: 'mtaskaaa-0001', title: `Title ${n}`, phase: 'IN_PROGRESS', project: 'Acme' }], requests: [],
  } as HostSlice)
  /** `writer` makes the runtime's off-loop writer on the host's own fs (its sync calls counted too); null: a host of its own. */
  function host(writer: ((f: typeof fs) => StateFileWriter) | null = (f) => serverWriter(f)) {
    const c = countingFs()
    const offLoopWrites = writer ? writer(c.fs) : null
    const clock = { now: Date.parse('2026-12-10T12:00:00Z') }
    const timers: Array<{ at: number; run: () => void }> = []
    const deps: OfflineHostDeps = {
      fs: c.fs, path, dir: path.join(dir, 'offline'),
      now: () => clock.now,
      later: (run: () => void, ms: number) => { timers.push({ at: clock.now + ms, run }) },
      ...(offLoopWrites ? { offLoopWrites } : {}),
      randomHex: (n) => randomBytes(n).toString('hex'),
      keyOf: (home) => createHash('sha1').update(home).digest('hex').slice(0, 12),
      kit: createEnvelopeKit(), rules: createSendRules(),
      log: () => {}, isLive: () => false, turnActive: () => false, streamOffset: () => undefined,
      deliver: async () => ({ ok: true }), onJournal: () => {},
    } as OfflineHostDeps
    const h = createOfflineHost(deps)
    const advance = (ms: number) => {
      clock.now += ms
      for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) { if (t.at <= clock.now) t.run(); else timers.push(t) }
    }
    const target = path.join(deps.dir, `slice-${deps.keyOf(HOME)}.json`)
    const onDisk = (): string | null => { try { return (JSON.parse(fs.readFileSync(target, 'utf8')) as HostSlice).hash } catch { return null } }
    /** Every sync call of the copy's write (its files and the dir's own mkdir), reads and checks left out; the journal's lock is not the copy's. */
    const sliceSync = () => c.calls.filter((x) => (x.arg === deps.dir || path.basename(x.arg).startsWith('slice-')) && !x.call.startsWith('read') && !x.call.startsWith('exists'))
    const listing = () => { try { return fs.readdirSync(deps.dir).sort() } catch { return [] } }
    return { h, advance, onDisk, sliceSync, listing, target, calls: c.calls, writer: offLoopWrites }
  }
  /**
   * fs.promises.rename of the first write held at a gate: `before` the real rename runs, or after it
   * ran (its answer held). `release()` opens the gate and resolves once that rename has really ended
   * (a given-up write is waited for by nobody else, so a check before that would prove nothing).
   */
  function gateRename(where: 'before' | 'after') {
    const g = gate()
    const ended = gate()
    const real = fs.promises.rename.bind(fs.promises)
    const renames: Array<[string, string]> = []
    let held = 0
    vi.spyOn(fs.promises, 'rename').mockImplementation((async (from: fs.PathLike, to: fs.PathLike) => {
      renames.push([String(from), String(to)])
      if (held++ > 0) return real(from, to)
      try {
        if (where === 'after') { await real(from, to); await g.wait; return }
        await g.wait
        return await real(from, to)
      } finally { ended.open() }
    }) as never)
    return { renames, release: async () => { g.open(); await ended.wait } }
  }

  it('is written off the loop, the newest copy last, a temp renamed over it', async () => {
    const t = host()
    const renames = gateRename('before')
    t.h.configure(slice(1))
    expect(t.sliceSync(), 'sync calls of the copy').toEqual([])
    await eventually('the first write\'s rename', () => renames.renames.length === 1)
    // Two newer copies while the first is out (past their gap): only the newest goes next.
    t.advance(GAP_MS)
    t.h.configure(slice(2))
    t.advance(GAP_MS)
    t.h.configure(slice(3))
    await renames.release()
    await t.h.slicesWritten()
    expect(t.onDisk()).toBe('h3')
    expect(t.sliceSync(), 'sync calls of the copy').toEqual([])
    expect(renames.renames).toHaveLength(2)
    for (const [from, to] of renames.renames) {
      expect(to).toBe(t.target)
      expect(from).not.toBe(t.target)
      expect(path.dirname(from)).toBe(path.dirname(t.target))
    }
    expect(t.listing().filter((n) => n.startsWith('slice-'))).toEqual([path.basename(t.target)])
  })

  it('a host of its own (no writer) writes it at once, synchronously, as before', () => {
    const t = host(null)
    t.h.configure(slice(1))
    expect(t.onDisk()).toBe('h1')
    expect(t.sliceSync().map((x) => x.call)).toEqual(expect.arrayContaining(['writeFileSync', 'renameSync']))
  })

  for (const where of ['before', 'after'] as const) {
    it(`a stop writes the newest copy at once, and a write whose rename is out (${where} the kernel ran it) never lands over it`, async () => {
      const t = host()
      const renames = gateRename(where)
      t.h.configure(slice(1))
      await eventually('the first write\'s rename', () => renames.renames.length === 1)
      // The next copy waits for its gap; the stop writes it now.
      t.advance(1_000)
      t.h.configure(slice(2))
      expect(t.onDisk()).toBe(where === 'after' ? 'h1' : null)
      expect(t.h.flushSlices()).toBe(1)
      expect(t.onDisk()).toBe('h2')
      expect(t.sliceSync().map((x) => x.call), 'the stop\'s write').toEqual(expect.arrayContaining(['writeFileSync', 'renameSync']))
      await renames.release()
      await t.h.slicesWritten()
      expect(t.onDisk()).toBe('h2')
      expect(t.listing().filter((n) => n.startsWith('slice-'))).toEqual([path.basename(t.target)])
    })
  }

  it('a stop also writes a copy whose write off the loop is still queued or out, with none waiting for a gap', async () => {
    // Queued: its write has not started yet.
    const queued = host()
    queued.h.configure(slice(1))
    expect(queued.onDisk()).toBeNull()
    expect(queued.h.flushSlices()).toBe(0)
    expect(queued.onDisk()).toBe('h1')
    await queued.h.slicesWritten()
    expect(queued.onDisk()).toBe('h1')
    // Out: its rename is in the pool's hands.
    fs.rmSync(path.join(dir, 'offline'), { recursive: true, force: true })
    const out = host()
    const renames = gateRename('before')
    out.h.configure(slice(2))
    await eventually('the write\'s rename', () => renames.renames.length === 1)
    expect(out.onDisk()).toBeNull()
    expect(out.h.flushSlices()).toBe(0)
    expect(out.onDisk()).toBe('h2')
    await renames.release()
    expect(out.onDisk()).toBe('h2')
  })

  it('a stopped runtime writes nothing: what is out is given up, and a later copy is not written', async () => {
    const t = host()
    const renames = gateRename('before')
    t.h.configure(slice(1))
    await eventually('the first write\'s rename', () => renames.renames.length === 1)
    t.writer!.abandon()
    await renames.release()
    t.advance(GAP_MS)
    t.h.configure(slice(2))
    expect(t.h.flushSlices()).toBe(0)
    await t.h.slicesWritten()
    // The write was tried (its rename was asked), and nothing of it is on disk.
    expect(renames.renames).toHaveLength(1)
    expect(t.onDisk()).toBeNull()
    expect(t.listing().filter((n) => n.startsWith('slice-'))).toEqual([])
  })

  it('a wedged file pool: the write is made synchronously once the deadline finds the pool silent', async () => {
    let wedge: () => void = () => {}
    const armDeadline = ((o: { onWedged: () => void }) => { wedge = o.onWedged; return () => {} }) as unknown as typeof armFilePoolDeadline
    const clock = { now: 1_000_000 }
    const t = host((f) => serverWriter(f, { armDeadline, now: () => clock.now }))
    const renames = gateRename('before')
    t.h.configure(slice(1))
    await eventually('the first write\'s rename', () => renames.renames.length === 1)
    // No call of the write came back for longer than its deadline, and the probe found the pool silent.
    clock.now += 10_000
    wedge()
    expect(t.onDisk()).toBe('h1')
    await renames.release()
    await t.h.slicesWritten()
    expect(t.onDisk()).toBe('h1')
  })

  it('two runtimes of one process never share a temp file', async () => {
    const a = serverWriter()
    const b = serverWriter()
    const file = path.join(dir, 'offline', 'slice-shared.json')
    const temps: string[] = []
    const real = fs.promises.writeFile.bind(fs.promises)
    vi.spyOn(fs.promises, 'writeFile').mockImplementation((async (...x: Parameters<typeof fs.promises.writeFile>) => { temps.push(String(x[0])); return real(...x) }) as never)
    const w = { mkdir: true, failMsg: 'x', meta: {} }
    await Promise.all([a.write(file, { ...w, text: '"a"' }), b.write(file, { ...w, text: '"b"' })])
    expect(temps).toHaveLength(2)
    expect(new Set(temps).size).toBe(2)
  })

  it('the temps a killed process left are removed at the next start, a live write\'s never', async () => {
    const d = path.join(dir, 'offline')
    fs.mkdirSync(d, { recursive: true })
    const old = Date.now() - 3_600_000
    const put = (name: string, at?: number) => { const f = path.join(d, name); fs.writeFileSync(f, 'x'); if (at) fs.utimesSync(f, new Date(at), new Date(at)); return name }
    const gone = [put('slice-abc.json.4242-k3x9a1-7.tmp', old), put('slice-abc.json.4242.sync.tmp', old), put('slice-abc.json.4242.tmp', old)]
    const kept = [put('slice-abc.json'), put('slice-abc.json.4242-k3x9a1-8.tmp'), put('journal-abc.json.4242.tmp', old), put('notes.txt', old)]
    const c = countingFs()
    expect(await sweepStaleTemps({ fsp: c.fs.promises, join: path.join, dir: d, isTarget: (n) => n.startsWith('slice-') && n.endsWith('.json') })).toBe(gone.length)
    expect(fs.readdirSync(d).sort()).toEqual([...kept].sort())
    expect(c.calls, 'sync calls of the sweep').toEqual([])
  })

  it('only the runtime inside a server writes its copies off the loop, and its stop gives up the rest', () => {
    const source = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(source).toMatch(/\n\s+offLoopWrites: offLoopFiles \?\? undefined,/)
    expect(source).toMatch(/\n  try \{ offLoopFiles\?\.abandon\(\) \} catch \{\}\n/)
    expect(source).toMatch(/void sweepStaleTemps\(\{ fsp: fs\.promises, join, dir: OFFLINE_HOST_DIR,/)
  })
})
