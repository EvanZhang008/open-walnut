/**
 * The one journal walker (src/providers/acp-worker/journal.ts walkJournal): bounded chunks, lines
 * cut on raw bytes, frame lines never decoded or parsed, and the daemon's startup repair off the
 * event loop. A host held 47 journals (155 MB, the largest 79 MB) whose lines were 98% frames:
 * the old walk parsed every one of them at boot, in one blocking pass.
 *
 * The reference functions below are the walks this replaced (verbatim logic), so "same records,
 * same open state, same repaired tail" is checked against them, not against a description.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { createAcpDaemon } from '../../src/providers/acp-daemon.js'
import { STOP_SCRIPT, processStart, registerRun } from '../../src/providers/detached-registry.js'
import {
  AcpJournal, META_ONLY, appendJournalLines, journalOpenState, journalOpenStateSync, readJournal, walkJournal, walkJournalSync,
} from '../../src/providers/acp-worker/journal.js'

let tmpDir = ''
let streamsDir = ''
let daemonDir = ''

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-journal-walk-'))
  streamsDir = path.join(tmpDir, 'streams')
  daemonDir = path.join(tmpDir, 'daemon')
  fs.mkdirSync(streamsDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 })
})
const children: ChildProcess[] = []
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function daemon(repairWaitMs?: number) {
  return createAcpDaemon<{ open: boolean }>({
    streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => true, log: () => {}, repairWaitMs,
    setIntervalFn: (() => 0) as unknown as typeof setInterval,
  })
}

// ── The walks this replaced ──

/** Old readJournal: the whole range in one buffer, every complete line parsed. */
function refReadJournal(filePath: string, from = 0): { records: Array<{ offset: number; record: unknown }>; nextOffset: number } {
  const all = fs.readFileSync(filePath)
  if (from >= all.length) return { records: [], nextOffset: from }
  const content = all.subarray(from)
  const records: Array<{ offset: number; record: unknown }> = []
  let lineStart = 0
  for (let i = 0; i < content.length; i++) {
    if (content[i] !== 0x0a) continue
    const line = content.subarray(lineStart, i).toString('utf8')
    const offset = from + lineStart
    lineStart = i + 1
    if (!line.trim()) continue
    try { records.push({ offset, record: JSON.parse(line) }) } catch { /* skipped */ }
  }
  return { records, nextOffset: from + lineStart }
}

/** Old acp-daemon journalOpenState over forEachCompleteJournalLine (64 KB chunks, string split). */
function refOpenState(journalPath: string) {
  let activeCommandId: string | null = null
  let controlCommandId: string | null = null
  const openPermissions = new Set<string>()
  const fd = fs.openSync(journalPath, 'r')
  const chunk = Buffer.allocUnsafe(64 * 1024)
  const decoder = new StringDecoder('utf8')
  let carry = ''
  try {
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null)
      if (read === 0) break
      const lines = (carry + decoder.write(chunk.subarray(0, read))).split('\n')
      carry = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let rec: { kind?: string; event?: { type?: string; providerRequestId?: string; commandId?: string } }
        try { rec = JSON.parse(line) } catch { continue }
        if (rec.kind !== 'meta' || !rec.event) continue
        const ev = rec.event
        switch (ev.type) {
          case 'prompt-dispatched': case 'turn-started': activeCommandId = ev.commandId ?? activeCommandId; break
          case 'turn-ended': case 'turn-interrupted': activeCommandId = null; break
          case 'control-prompt-accepted': controlCommandId = ev.commandId ?? null; break
          case 'control-ended': controlCommandId = null; break
          case 'permission-requested': if (ev.providerRequestId) openPermissions.add(ev.providerRequestId); break
          case 'permission-answered': case 'permission-auto-cancelled': if (ev.providerRequestId) openPermissions.delete(ev.providerRequestId); break
        }
      }
    }
  } finally { fs.closeSync(fd) }
  return { activeCommandId, controlCommandId, openPermissions }
}

// ── Generated journals ──

/** A deterministic pseudo-random source, so a failure replays. */
function rng(seed: number): () => number {
  let x = seed >>> 0
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32 }
}

const frame = (i: number, pad: number) => JSON.stringify({ kind: 'acp', ts: i, source: 'live', frame: { jsonrpc: '2.0', method: 'session/update', params: { text: 'x'.repeat(pad) } } })
const meta = (i: number, event: Record<string, unknown>) => JSON.stringify({ kind: 'meta', ts: i, event })

/** Mixed shapes: frames, lifecycle facts, multibyte text, blank and corrupt lines, a torn tail. */
function mixedJournal(seed: number): string {
  const r = rng(seed)
  const lines: string[] = []
  const types = ['turn-started', 'prompt-dispatched', 'turn-ended', 'turn-interrupted', 'control-prompt-accepted', 'control-ended', 'permission-requested', 'permission-answered', 'session-loaded']
  for (let i = 0; i < 400; i++) {
    const p = r()
    if (p < 0.53) lines.push(frame(i, Math.floor(r() * 200)))
    else if (p < 0.55) lines.push(frame(i, 5_000 + Math.floor(r() * 5_000))) // longer than a small chunk
    else if (p < 0.85) lines.push(meta(i, { type: types[Math.floor(r() * types.length)], commandId: `c${Math.floor(r() * 5)}`, providerRequestId: `p${Math.floor(r() * 4)}` }))
    else if (p < 0.9) lines.push(meta(i, { type: 'note', text: 'é中文\u{1f600}'.repeat(Math.floor(r() * 50)) }))
    else if (p < 0.93) lines.push('')
    else if (p < 0.95) lines.push('   ')
    else if (p < 0.97) lines.push('{"kind":"meta","ts":1,"event":{"type":"turn-started"') // corrupt
    else lines.push(JSON.stringify({ ts: i, kind: 'meta', event: { type: 'turn-started', commandId: 'odd-order' } })) // another shape: still read
  }
  return lines.join('\n') + '\n' + (seed % 2 ? '{"kind":"meta","ts":9,"event":{"type":"turn-en' : '')
}

describe('walkJournal matches the walks it replaced', () => {
  it('same records and next offset, at any chunk size, sync and async', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const file = path.join(tmpDir, `mixed-${seed}.jsonl`)
      fs.writeFileSync(file, mixedJournal(seed))
      const want = refReadJournal(file)
      expect(readJournal(file)).toEqual(want)
      for (const chunkBytes of [1, 7, 13, 64, 4096, 1 << 20]) {
        const got: Array<{ offset: number; record: unknown }> = []
        const next = walkJournalSync(file, (record, offset) => { got.push({ offset, record }) }, { chunkBytes })
        expect({ records: got, nextOffset: next }).toEqual(want)
      }
      for (const chunkBytes of [13, 4096, 1 << 20]) {
        const got: Array<{ offset: number; record: unknown }> = []
        const next = await walkJournal(file, (record, offset) => { got.push({ offset, record }) }, { chunkBytes })
        expect({ records: got, nextOffset: next }).toEqual(want)
      }
      // A walk from a line start in the middle, as a replay cursor would.
      const mid = want.records[Math.floor(want.records.length / 2)]!.offset
      expect(readJournal(file, mid)).toEqual(refReadJournal(file, mid))
    }
  })

  it('META_ONLY drops exactly the frame lines, and the open state is the old one', async () => {
    for (const seed of [5, 6, 7, 8]) {
      const file = path.join(tmpDir, `mixed-${seed}.jsonl`)
      fs.writeFileSync(file, mixedJournal(seed))
      const want = refReadJournal(file).records.filter(({ offset }) => {
        const head = fs.readFileSync(file).subarray(offset, offset + 14).toString('utf8')
        return head !== '{"kind":"acp",'
      })
      expect(readJournal(file, 0, META_ONLY).records).toEqual(want)
      expect(want.every(({ record }) => (record as { kind?: string }).kind !== 'acp')).toBe(true)
      expect(journalOpenStateSync(file)).toEqual(refOpenState(file))
      expect(await journalOpenState(file)).toEqual(refOpenState(file))
    }
  })
})

/** A journal of several MB, about 1% of its lines lifecycle facts, with a turn left open. */
function bigJournal(file: string, count = 6_000): { metaLines: number } {
  const lines: string[] = []
  let metaLines = 0
  for (let i = 0; i < count; i++) {
    if (i % 100 === 0) {
      lines.push(meta(i, { type: i === count - 100 ? 'turn-started' : 'session-loaded', commandId: 'big-open-turn' }))
      metaLines++
    } else lines.push(frame(i, 900))
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
  expect(fs.statSync(file).size).toBeGreaterThan(5 * 1024 * 1024)
  return { metaLines }
}

describe('the daemon startup repair walks journals cheaply', () => {
  it('parses only the lifecycle lines, never walks a journal with a sync call, and yields to the event loop', async () => {
    const file = path.join(streamsDir, 'sid-big.acp.jsonl')
    const { metaLines } = bigJournal(file)
    const acp = daemon()

    const parse = vi.spyOn(JSON, 'parse')
    const readSync = vi.spyOn(fs, 'readSync')
    const readFileSync = vi.spyOn(fs, 'readFileSync')
    let ticks = 0
    let settled = false
    const tick = () => { ticks++; if (!settled) setImmediate(tick) }
    setImmediate(tick)
    await acp.startupRepair()
    settled = true

    // The pid file read is the small constant; frame lines never reach JSON.parse.
    // By what it parsed: never a frame line, each lifecycle line once (other parses in the process
    // are not the walk's, so the total only has a loose budget).
    const texts = parse.mock.calls.map(([t]) => (typeof t === 'string' ? t : ''))
    expect(texts.filter((t) => t.startsWith('{"kind":"acp",'))).toEqual([])
    expect(texts.filter((t) => t.startsWith('{"kind":"meta",')).length).toBe(metaLines)
    expect(parse.mock.calls.length).toBeLessThanOrEqual(metaLines + 50)
    // Only the repair's one-byte look at the tail (appendJournalLines) reads with a sync call.
    expect(readSync.mock.calls.map((c) => c[3])).toEqual([1])
    expect(readFileSync.mock.calls.filter(([p]) => String(p).endsWith('.acp.jsonl'))).toEqual([])
    // About 22 chunks of 256 KB: the loop ran between them, the walk never held it for the whole file.
    expect(ticks).toBeGreaterThanOrEqual(5)
    parse.mockRestore()

    const last = JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').at(-1)!)
    expect(last).toMatchObject({ kind: 'meta', event: { type: 'turn-interrupted', reason: 'daemon-restart', commandId: 'big-open-turn' } })
  })

  it('a torn last line gets its newline before the repair, so every reader sees the closing facts', async () => {
    const file = path.join(streamsDir, 'sid-torn.acp.jsonl')
    const torn = '{"kind":"meta","ts":4,"event":{"type":"turn-en' // half a record, no newline
    const original = [
      meta(1, { type: 'turn-started', commandId: 'torn-turn' }),
      meta(2, { type: 'permission-requested', providerRequestId: 'perm-torn' }),
      frame(3, 70_000), // longer than a chunk of the old walk
      '',
    ].join('\n') + torn
    fs.writeFileSync(file, original)
    expect(refOpenState(file).activeCommandId).toBe('torn-turn')

    vi.spyOn(Date, 'now').mockReturnValue(1_234)
    await daemon().startupRepair()

    // The same closing facts as before, now after a newline that ends the torn half.
    const closing = [
      JSON.stringify({ kind: 'meta', ts: 1_234, event: { type: 'permission-auto-cancelled', providerRequestId: 'perm-torn' } }),
      JSON.stringify({ kind: 'meta', ts: 1_234, event: { type: 'turn-interrupted', reason: 'daemon-restart', commandId: 'torn-turn' } }),
    ]
    expect(fs.readFileSync(file, 'utf8')).toBe(original + '\n' + closing.join('\n') + '\n')
    // Readers that parse the file: the torn half is a corrupt line of its own (skipped), and both
    // closing facts are records. The old repair glued the first one to the torn bytes: lost.
    const records = readJournal(file).records.map((r) => r.record)
    expect(records.map((r) => (r as { event?: { type?: string } }).event?.type).slice(-2)).toEqual(['permission-auto-cancelled', 'turn-interrupted'])
    expect(refReadJournal(file).records).toHaveLength(5)
    expect(journalOpenStateSync(file)).toEqual({ activeCommandId: null, controlCommandId: null, openPermissions: new Set() })
  })

  it('appendJournalLines writes a newline first only after a torn tail', () => {
    const file = path.join(tmpDir, 'append.jsonl')
    appendJournalLines(file, ['{"a":1}'])
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}\n') // a new file: no leading newline
    appendJournalLines(file, ['{"b":2}', '{"c":3}'])
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}\n{"b":2}\n{"c":3}\n') // a whole tail: unchanged
    fs.appendFileSync(file, '{"d":')
    appendJournalLines(file, ['{"e":5}'])
    expect(fs.readFileSync(file, 'utf8')).toBe('{"a":1}\n{"b":2}\n{"c":3}\n{"d":\n{"e":5}\n')
    expect(readJournal(file).records.map((r) => r.record)).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }, { e: 5 }])
    appendJournalLines(file, [])
    expect(fs.readFileSync(file, 'utf8').endsWith('{"e":5}\n')).toBe(true)
  })

  it("the worker's own writer ends a torn tail once, so its first record is read and a later repair sees its turn", () => {
    const file = path.join(streamsDir, 'sid-worker.acp.jsonl')
    const before = meta(1, { type: 'session-loaded' }) + '\n' + '{"kind":"acp","ts":2,"source":"provider-replay","fr' // killed mid replay frame
    fs.writeFileSync(file, before)
    const journal = new AcpJournal(file)
    expect(journal.offset).toBe(before.length + 1)
    journal.appendMeta({ type: 'turn-started', commandId: 'after-torn' } as never)
    journal.close()
    expect(fs.readFileSync(file, 'utf8').slice(0, before.length + 1)).toBe(before + '\n')
    expect(readJournal(file).records.map((r) => (r.record as { event?: { type?: string } }).event?.type)).toEqual(['session-loaded', 'turn-started'])
    expect(journalOpenStateSync(file).activeCommandId).toBe('after-torn')
    // A whole tail is left as it is; a second open adds nothing.
    const size = fs.statSync(file).size
    new AcpJournal(file).close()
    expect(fs.statSync(file).size).toBe(size)
  })

  it("the launcher's stop script also ends a torn line file before its line", async () => {
    const regDir = path.join(tmpDir, 'detached')
    const lineFiles = { torn: path.join(tmpDir, 'torn.acp.jsonl'), whole: path.join(tmpDir, 'whole.acp.jsonl'), zeros: path.join(tmpDir, 'zeros.acp.jsonl') }
    fs.writeFileSync(lineFiles.torn, meta(1, { type: 'turn-started', commandId: 's1' }) + '\n{"kind":"acp","ts":2,"fr')
    fs.writeFileSync(lineFiles.whole, meta(1, { type: 'turn-started', commandId: 's2' }) + '\n')
    // A tail of zero bytes (a write the disk never finished): torn too, though a shell reads NUL as nothing.
    fs.writeFileSync(lineFiles.zeros, meta(1, { type: 'turn-started', commandId: 's3' }) + '\n\0\0\0')
    const line = (id: string) => meta(9, { type: 'turn-interrupted', reason: 'rollback', commandId: id })
    for (const [id, lineFile, commandId] of [['sid-torn', lineFiles.torn, 's1'], ['sid-whole', lineFiles.whole, 's2'], ['sid-zeros', lineFiles.zeros, 's3']] as const) {
      const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
      children.push(child)
      await registerRun(regDir, { kind: 'acp', id, pid: child.pid!, pgid: child.pid!, lstart: (await processStart(child.pid!))!, lineFile, line: line(commandId) })
    }
    const script = path.join(tmpDir, 'stop-detached.sh')
    fs.writeFileSync(script, STOP_SCRIPT, { mode: 0o700 })
    // Not spawnSync: a blocked test process cannot reap the `sleep`s the script ends, so they stay
    // zombies that `kill -0` still finds, and the script waits its full 5 s for each one.
    const r = await new Promise<{ stdout: string }>((resolve, reject) => {
      execFile('/bin/sh', [script, regDir], { encoding: 'utf8', timeout: 20_000 }, (error, stdout) => (error ? reject(error) : resolve({ stdout })))
    })
    expect(r.stdout).toContain('stopped acp sid-torn')
    expect(r.stdout).toContain('stopped acp sid-whole')
    expect(fs.readFileSync(lineFiles.torn, 'utf8')).toBe(meta(1, { type: 'turn-started', commandId: 's1' }) + '\n{"kind":"acp","ts":2,"fr\n' + line('s1') + '\n')
    expect(fs.readFileSync(lineFiles.whole, 'utf8')).toBe(meta(1, { type: 'turn-started', commandId: 's2' }) + '\n' + line('s2') + '\n')
    expect(fs.readFileSync(lineFiles.zeros, 'utf8')).toBe(meta(1, { type: 'turn-started', commandId: 's3' }) + '\n\0\0\0\n' + line('s3') + '\n')
    expect(journalOpenStateSync(lineFiles.torn).activeCommandId).toBeNull()
    expect(journalOpenStateSync(lineFiles.zeros).activeCommandId).toBeNull()
  }, 30_000)

  it('a start or op waits for its journal repair only so long, then is told to try again', async () => {
    const file = path.join(streamsDir, 'sid-slow.acp.jsonl')
    bigJournal(file, 20_000)
    const acp = daemon(1)
    const repair = acp.startupRepair()
    const [refused, start] = await Promise.all([
      acp.acpOp('sid-slow', 'getState'),
      acp.acpStart({ open: true }, { sid: 'sid-slow', cwd: tmpDir, workerCmd: ['false'], adapterCmd: ['false'] } as never),
    ])
    expect(refused).toMatchObject({ ok: false, error: { kind: 'worker_adopting' } })
    expect(start).toMatchObject({ ok: false, errorKind: 'worker_adopting' })
    await repair
    expect(fs.readFileSync(file, 'utf8')).toContain('"turn-interrupted"')
    expect(await acp.acpOp('sid-slow', 'getState')).toMatchObject({ ok: false, error: { kind: 'no_worker' } })
  })

  it('an op for a session waits for its journal repair (no caller sees it half repaired)', async () => {
    const file = path.join(streamsDir, 'sid-gated.acp.jsonl')
    bigJournal(file)
    const acp = daemon()
    const repair = acp.startupRepair() // not awaited: the op itself must wait
    const answer = await acp.acpOp('sid-gated', 'getState')
    expect(answer.ok).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toContain('"turn-interrupted"')
    await repair
  })
})
