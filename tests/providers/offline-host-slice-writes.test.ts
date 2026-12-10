/**
 * How often a Walnut's copy (offline-host-core.ts, slice-<key>.json) is written to its file.
 *
 * 2026-12-10: the copy is one JSON file of every task, session and request of a Walnut (1.2 MB on
 * a busy machine) and each change of a row rewrote all of it: 36 writes in ten minutes, 6 GB a
 * day. With the runtime's clock (`later`) a home's file is written at most once per gap; what
 * waits is written when the gap ends or at a stop, and a restart reads the last copy.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createOfflineHost, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'

const HOME = '/fixture/walnut-home'
const GAP_MS = 5 * 60_000

function slice(n: number, home = HOME): HostSlice {
  return {
    v: 1, home, hash: `h${n}`, asOf: Date.parse('2026-12-10T10:00:00Z') + n, host: 'devbox',
    sessions: [],
    tasks: [{ id: 'mtaskaaa-0001', title: `Title ${n}`, phase: 'IN_PROGRESS', project: 'Acme' }],
    requests: [],
  } as HostSlice
}

const dirs: string[] = []
const journals: Array<{ close(): void }> = []

function harness(opts: { later?: boolean; dir?: string } = {}) {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'offline-slice-'))
  if (!opts.dir) dirs.push(dir)
  const clock = { now: Date.parse('2026-12-10T12:00:00Z') }
  const writes: string[] = []
  const timers: Array<{ at: number; run: () => void }> = []
  const countingFs = { ...fs, writeFileSync: (file: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, o?: fs.WriteFileOptions) => {
    if (path.basename(String(file)).startsWith('slice-')) writes.push(String(data))
    return fs.writeFileSync(file, data, o)
  } } as typeof fs
  const deps: OfflineHostDeps = {
    fs: countingFs, path, dir,
    now: () => clock.now,
    ...(opts.later === false ? {} : { later: (run: () => void, ms: number) => { timers.push({ at: clock.now + ms, run }) } }),
    randomHex: (n) => randomBytes(n).toString('hex'),
    keyOf: (home) => createHash('sha1').update(home).digest('hex').slice(0, 12),
    kit: createEnvelopeKit(), rules: createSendRules(),
    log: () => {},
    isLive: () => false,
    turnActive: () => false,
    streamOffset: () => undefined,
    deliver: async () => ({ ok: true }),
    onJournal: () => {},
  }
  const host = createOfflineHost(deps)
  journals.push(host.journal)
  /** Moves the clock and runs the timers that came due. */
  const advance = (ms: number) => {
    clock.now += ms
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) { if (t.at <= clock.now) t.run(); else timers.push(t) }
  }
  const onDisk = (home = HOME): HostSlice => JSON.parse(fs.readFileSync(path.join(dir, `slice-${deps.keyOf(home)}.json`), 'utf8'))
  return { host, dir, clock, writes, timers, advance, onDisk }
}

afterEach(() => {
  for (const j of journals.splice(0)) j.close()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('offline host: the copy\'s file is written at most once per gap', () => {
  it('36 changes in ten minutes are 3 writes, and the file ends as the last copy', () => {
    const h = harness()
    for (let n = 0; n < 36; n++) {
      h.host.configure(slice(n))
      // Every answer comes from the copy in memory: it is the newest one at once.
      expect(h.host.heldSlice(HOME)?.hash).toBe(`h${n}`)
      h.advance(Math.floor(10 * 60_000 / 36))
    }
    h.advance(GAP_MS)
    expect(h.writes).toHaveLength(3)
    expect(h.onDisk().hash).toBe('h35')
    // What the old code wrote: every copy.
    const bytes = h.writes.reduce((n, w) => n + w.length, 0)
    expect(bytes).toBeLessThan(36 * h.writes[0]!.length / 10)
  })

  it('the first copy of a home, and a change after a quiet gap, are written at once', () => {
    const h = harness()
    h.host.configure(slice(1))
    expect(h.onDisk().hash).toBe('h1')
    h.advance(GAP_MS)
    h.host.configure(slice(2))
    expect(h.onDisk().hash).toBe('h2')
    expect(h.timers).toHaveLength(0)
  })

  it('a stop writes the copy that waits, and a restart reads it', () => {
    const h = harness()
    h.host.configure(slice(1))
    h.advance(1_000)
    h.host.configure(slice(2))
    expect(h.onDisk().hash).toBe('h1')
    expect(h.host.flushSlices()).toBe(1)
    expect(h.onDisk().hash).toBe('h2')
    expect(h.host.flushSlices()).toBe(0)
    // The gap's own timer finds nothing left to write.
    h.advance(GAP_MS)
    expect(h.writes).toHaveLength(2)
    const again = harness({ dir: h.dir })
    expect(again.host.heldSlice(HOME)?.hash).toBe('h2')
  })

  it('without the stop (a crash) the file is the copy of at most one gap ago', () => {
    const h = harness()
    h.host.configure(slice(1))
    h.advance(GAP_MS - 1)
    h.host.configure(slice(2))
    const crashed = harness({ dir: h.dir })
    expect(crashed.host.heldSlice(HOME)?.hash).toBe('h1')
    h.advance(1)
    expect(h.onDisk().hash).toBe('h2')
  })

  it('each home has its own gap', () => {
    const h = harness()
    const OTHER = '/fixture/other-home'
    h.host.configure(slice(1))
    h.host.configure(slice(1, OTHER))
    h.advance(1_000)
    h.host.configure(slice(2))
    h.host.configure(slice(2, OTHER))
    expect(h.writes).toHaveLength(2)
    h.advance(GAP_MS)
    expect(h.writes).toHaveLength(4)
    expect(h.onDisk(OTHER).hash).toBe('h2')
  })

  it('an unchanged copy confirmed again still writes nothing, waiting or not', () => {
    const h = harness()
    h.host.configure(slice(1))
    h.advance(1_000)
    h.host.configure(slice(2))
    expect(h.host.configure(slice(2))).toEqual({ changed: false })
    expect(h.host.holdsSlice(HOME, 'h2', slice(2).asOf! + 1_000)).toBe(true)
    expect(h.writes).toHaveLength(1)
  })

  it('with no clock from the runtime every changed copy is written at once, as before', () => {
    const h = harness({ later: false })
    for (let n = 0; n < 5; n++) { h.host.configure(slice(n)); h.advance(1_000) }
    expect(h.writes).toHaveLength(5)
    expect(h.onDisk().hash).toBe('h4')
  })

  it('only a process manager inside its server is given the clock; one on a host of its own writes at once', () => {
    // On a host the file is all the process manager has after a crash while its server is away:
    // a copy five minutes old there would drop changes the journal already confirmed. Inside a
    // server a crash ends both, and the server that starts sends its whole copy.
    const source = fs.readFileSync(path.resolve('src/providers/daemon-standalone.ts'), 'utf8')
    expect(source).toMatch(/\n\s+later: LISTEN \? undefined : \(run, ms\) => \{/)
    // And a stop or an exit writes what waits only while the dir is this process's.
    expect(source.match(/if \(triggerWritesOurs && ownsDaemonDir\(\)\) \{? ?(?:try \{ )?offlineHost\.flushSlices\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(source).toMatch(/onExitFlush\?\.\(\(\) => \{ try \{ if \(triggerWritesOurs && ownsDaemonDir\(\)\) offlineHost\.flushSlices\(\)/)
  })
})
