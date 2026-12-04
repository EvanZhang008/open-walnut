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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { createAcpDaemon } from '../../src/providers/acp-daemon.js'
import {
  META_ONLY, journalOpenState, journalOpenStateSync, readJournal, walkJournal, walkJournalSync,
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
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function daemon() {
  return createAcpDaemon<{ open: boolean }>({
    streamsDir, daemonDir, sendEvent: () => {}, isWsOpen: () => true, log: () => {},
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
function bigJournal(file: string): { metaLines: number } {
  const lines: string[] = []
  let metaLines = 0
  for (let i = 0; i < 6_000; i++) {
    if (i % 100 === 0) {
      lines.push(meta(i, { type: i === 5_900 ? 'turn-started' : 'session-loaded', commandId: 'big-open-turn' }))
      metaLines++
    } else lines.push(frame(i, 900))
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
  expect(fs.statSync(file).size).toBeGreaterThan(5 * 1024 * 1024)
  return { metaLines }
}

describe('the daemon startup repair walks journals cheaply', () => {
  it('parses only the lifecycle lines, never reads a journal with a sync call, and yields to the event loop', async () => {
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
    expect(parse.mock.calls.length).toBeLessThanOrEqual(metaLines + 5)
    expect(readSync).not.toHaveBeenCalled()
    expect(readFileSync.mock.calls.filter(([p]) => String(p).endsWith('.acp.jsonl'))).toEqual([])
    // About 22 chunks of 256 KB: the loop ran between them, the walk never held it for the whole file.
    expect(ticks).toBeGreaterThanOrEqual(5)
    parse.mockRestore()

    const last = JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').at(-1)!)
    expect(last).toMatchObject({ kind: 'meta', event: { type: 'turn-interrupted', reason: 'daemon-restart', commandId: 'big-open-turn' } })
  })

  it('a torn last line is repaired exactly as before: the closing facts appended as they were', async () => {
    const file = path.join(streamsDir, 'sid-torn.acp.jsonl')
    const original = [
      meta(1, { type: 'turn-started', commandId: 'torn-turn' }),
      meta(2, { type: 'permission-requested', providerRequestId: 'perm-torn' }),
      frame(3, 70_000), // longer than a chunk of the old walk
      '',
    ].join('\n') + '{"kind":"meta","ts":4,"event":{"type":"turn-en' // half a record, no newline
    fs.writeFileSync(file, original)
    const old = refOpenState(file)
    expect(old.activeCommandId).toBe('torn-turn')

    vi.spyOn(Date, 'now').mockReturnValue(1_234)
    await daemon().startupRepair()

    // What the old repair appended for this open state, byte for byte (after the torn bytes, as before).
    const appended = [
      JSON.stringify({ kind: 'meta', ts: 1_234, event: { type: 'permission-auto-cancelled', providerRequestId: 'perm-torn' } }),
      JSON.stringify({ kind: 'meta', ts: 1_234, event: { type: 'turn-interrupted', reason: 'daemon-restart', commandId: 'torn-turn' } }),
    ].join('\n') + '\n'
    expect(fs.readFileSync(file, 'utf8')).toBe(original + appended)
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
