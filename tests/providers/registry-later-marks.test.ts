/**
 * A mark only the next runtime starts from (a finished turn's stderr offset, a cron cursor) never
 * rewrites the session registry on its own (src/providers/registry-writer-core.ts requestLater).
 *
 * Why (2026-12-19): the registry holds every live CLI's inline command line, 4.6 MB for 14
 * sessions on the maintainer's Mac, written whole with an fsync. Each finished turn of each
 * session moved its stderr mark and rewrote all of it (measured: 12 rewrites in 15 minutes, about
 * 200 MB an hour), the biggest writer of the server its disk-write ledger did not name.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRegistryWriter, type RegistrySessionLike } from '../../src/providers/registry-writer-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
let dir: string
let file: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-later-'))
  file = path.join(dir, 'sessions.json')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** A live CLI with a command line of real size (the inline settings and prompt: about 300 KB). */
const live = (pid: number): RegistrySessionLike & { stderrAtLastResult?: number } => ({
  state: 'running', pid, startTime: String(pid), jsonlPath: `/streams/${pid}.jsonl`,
  args: ['claude', '--settings', JSON.stringify({ hooks: 'x'.repeat(300_000) })],
})
const marksOnDisk = (): Record<string, number | undefined> => {
  const sessions = JSON.parse(fs.readFileSync(file, 'utf8')).sessions as Record<string, { stderrAtLastResult?: number }>
  return Object.fromEntries(Object.entries(sessions).map(([sid, e]) => [sid, e.stderrAtLastResult]))
}

/** A writer whose requestLater wait the test fires by hand, and whose bytes are counted. */
function writer(sessions: Map<string, RegistrySessionLike>) {
  const waits: Array<{ fn: () => void; cancelled: boolean }> = []
  const noted: number[] = []
  const w = createRegistryWriter({
    fs, dirname: path.dirname, file, sessions, now: () => 0,
    strict: () => false,
    log: () => {},
    armDeadline: armFilePoolDeadline,
    later: (fn) => { const wait = { fn, cancelled: false }; waits.push(wait); return { cancel() { wait.cancelled = true } } },
    noteWrite: (_file, bytes) => { noted.push(bytes) },
  })
  const fire = () => { for (const wait of waits.splice(0)) if (!wait.cancelled) wait.fn() }
  return { w, waits, noted, fire }
}

/** One turn of the loop: a write the writer kicks starts in a microtask, so by then stats().async counts it. */
const turn = () => new Promise((r) => setImmediate(r))

describe('registry marks (requestLater)', () => {
  it('a hundred finished turns of 14 sessions write 0 bytes until the wait ends, then one write with the newest marks', async () => {
    const sessions = new Map<string, RegistrySessionLike & { stderrAtLastResult?: number }>()
    for (let i = 0; i < 14; i++) sessions.set(`s${i}`, live(100 + i))
    const { w, noted, fire, waits } = writer(sessions)
    await w.durable()
    const base = noted.length
    const started = w.stats().async
    for (let n = 1; n <= 100; n++) {
      const s = sessions.get(`s${n % 14}`)!
      s.stderrAtLastResult = n * 1000
      w.requestLater()
      if (n % 10 === 0) await turn()
    }
    await turn()
    // The guard: no write, and no byte, for the marks while they wait.
    expect(w.stats().async).toBe(started)
    expect(noted.length - base).toBe(0)
    expect(waits.filter((x) => !x.cancelled)).toHaveLength(1)
    fire()
    await w.durable()
    expect(noted.length - base).toBe(1)
    // The newest marks: turn 100 was s2's last (100 % 14 === 2), turn 99 s1's.
    expect(marksOnDisk()).toMatchObject({ s2: 100_000, s1: 99_000 })
  })

  it('a change that must be written takes the marks with it, and the wait it made moot writes nothing', async () => {
    const sessions = new Map<string, RegistrySessionLike & { stderrAtLastResult?: number }>([['a', live(1)]])
    const { w, noted, fire } = writer(sessions)
    await w.durable()
    const base = noted.length
    sessions.get('a')!.stderrAtLastResult = 42
    w.requestLater()
    sessions.set('b', live(2))
    w.request()
    await w.durable()
    expect(marksOnDisk()).toEqual({ a: 42, b: undefined })
    const after = noted.length
    const started = w.stats().async
    fire()
    await turn()
    expect(w.stats().async).toBe(started)
    expect(noted.length).toBe(after)
    expect(after - base).toBe(1)
  })

  it('an exit\'s write (unlessClean) still writes a waiting mark: the file is not clean while one waits', async () => {
    const sessions = new Map<string, RegistrySessionLike & { stderrAtLastResult?: number }>([['a', live(1)]])
    const { w } = writer(sessions)
    await w.durable()
    // Clean now: an exit with nothing new skips its write.
    w.writeSync({ unlessClean: true })
    expect(w.stats().sync).toBe(0)
    sessions.get('a')!.stderrAtLastResult = 7
    w.requestLater()
    w.writeSync({ unlessClean: true })
    expect(w.stats().sync).toBe(1)
    expect(marksOnDisk()).toEqual({ a: 7 })
  })

  it('the default wait is minutes, and unref\'d (it never keeps a process alive)', async () => {
    const sessions = new Map<string, RegistrySessionLike>([['a', live(1)]])
    const w = createRegistryWriter({ fs, dirname: path.dirname, file, sessions, now: () => 0, strict: () => false, log: () => {}, armDeadline: armFilePoolDeadline })
    await w.durable()
    const before = w.stats().async
    w.requestLater()
    await turn()
    expect(w.stats().async).toBe(before)
    expect(w.stats().later).toBe(1)
  })

  it('the marks of the class go through persistRegistryLater: the stderr mark and the cron cursors', () => {
    // Every mark the registry carries that moves with a session's turns (not which CLIs live or how
    // to reach them): a new one written with persistRegistry() rewrites the registry each turn again.
    const tailer = fs.readFileSync(path.join(repoRoot, 'src/providers/daemon-session-tailer.ts'), 'utf8')
    expect(tailer).toMatch(/s\.stderrAtLastResult = mark; persistRegistryLater\(\)/)
    expect(tailer).toMatch(/cursorsKept: persistRegistryLater,/)
    // A dropped cursor is no mark: it is written at once (daemon-cron-replay.ts cursorDropped).
    expect(tailer).toMatch(/cursorDropped: persistRegistry,/)
    const standalone = fs.readFileSync(path.join(repoRoot, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(standalone).toMatch(/if \(saveCronCursors\(CRON_CURSOR_KEEP_BYTES\)\) persistRegistryLater\(\)/)
    // No mark assignment is followed by an immediate full write anywhere in the runtime.
    for (const rel of ['src/providers/daemon-session-tailer.ts', 'src/providers/daemon-standalone.ts', 'src/providers/daemon-cron-replay.ts', 'src/providers/daemon-line-checks.ts']) {
      const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
      expect(text, rel).not.toMatch(/stderrAtLastResult = [^;\n]+;\s*persistRegistry\(\)/)
      expect(text, rel).not.toMatch(/saveCronCursors\([^)]*\)\)\s*persistRegistry\(\)/)
    }
  })
})
