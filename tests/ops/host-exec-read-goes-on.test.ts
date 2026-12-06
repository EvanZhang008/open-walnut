/**
 * A reader that follows the `nextOffset` an agent's host_exec_read answer gives reaches the end of
 * the log and has read every byte of it once, whatever its lines look like
 * (src/ops/host-exec-shown.ts fromAskedOffset).
 *
 * 2026-11-24: the host starts a read from the start of the line its offset falls in
 * (host-exec-line.ts readLogLines); the answer showed the first 4 KB of a 256 KB xcodebuild
 * command line and gave an offset inside it, so the next read showed the same 4 KB and gave the
 * same offset: an iOS fleet script read one job 7,700 times, two reads a second, for an hour.
 * The reads here are the host's real ones on a real file, and the answers the op's real shaping.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readLogLines } from '../../src/providers/host-exec-line.js'
import { OUTPUT_MAX_BYTES } from '../../src/providers/host-exec-core.js'
import { RUN_ANSWER_MAX_CHARS, SHOWN_OUTPUT_CHARS, shownRun } from '../../src/ops/host-exec-shown.js'
import { SHOWN_AFTER_BYTES } from '../../src/core/hosts/host-exec-jobs.js'
import { redact } from '../../src/core/hosts/host-exec-redact.js'
import { ANSWER_SURFACE_NAMES, ANSWER_SURFACES } from '../../src/ops/answer.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hx-goes-on-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const short = (n: number) => Array.from({ length: n }, (_, i) => `short line ${i} of build output\n`).join('')
const END = 'FLEET_RESULT {"ok":true}\n'
/** Whole logs, each ending its windows a different way. */
const LOGS: Record<string, string> = {
  'short lines': `${short(2_000)}${END}`,
  'a line longer than an answer': `${short(400)}    builtin-SwiftDriver ${'x'.repeat(12_000)} ERROR: the real failure\n${short(50)}${END}`,
  'a line longer than the host looks back': `${short(400)}${'y'.repeat(70 * 1024)}\n${short(50)}${END}`,
  'a line longer than the host\'s whole window': `${short(400)}    builtin-SwiftDriver ${'x'.repeat(300_000)}\n${short(50)}${END}`,
  'a long line of wide characters': `${short(100)}${'文'.repeat(9_000)}\n${short(50)}${END}`,
  'a long last line with no newline': `${short(100)}${END}${'z'.repeat(20_000)}`,
}

const CUT = /… \[Walnut cut: \d+ more characters\]$/

/** Read `file` from `from` to its end the way an agent does; what it read, in order. */
/** How much the host reads: its own window, or the one a cut answer asks for (old daemon: maxBytes only; new: afterBytes too). */
interface HostWindow { max: number; after?: number }
const WHOLE: HostWindow = { max: OUTPUT_MAX_BYTES }

function readToEnd(file: string, from: number, surface: (typeof ANSWER_SURFACE_NAMES)[number], max: number, running = false, host: HostWindow = WHOLE): { reads: number; read: string; sent: number } {
  const size = fs.statSync(file).size
  let off = from
  let read = ''
  let sent = 0
  for (let reads = 1; reads <= 2_000; reads++) {
    const r = readLogLines(file, off, host.max, running, host.after)
    sent += Buffer.byteLength(r.output)
    const result = { host: 'H', jobId: 'hx-test', running, exitCode: running ? null : 0, ms: 1, outputBytes: size, logFile: file, ...r }
    const a = shownRun({ result, args: { offset: off }, surface, max }) as { nextOffset: number; offset: number; output?: string }
    // An answer that fits is the host's own (from the line's start); a cut one starts where it was asked.
    const text = String(a.output ?? '').replace(CUT, '')
    read += a.offset < off ? Buffer.from(text).subarray(off - a.offset).toString() : text
    expect(a.nextOffset, `read ${reads} from ${off} of ${size}`).toBeGreaterThan(off)
    expect(a.nextOffset, 'never past the log').toBeLessThanOrEqual(size)
    off = a.nextOffset
    if (off >= size) return { reads, read, sent }
  }
  return { reads: Infinity, read, sent }
}

function write(log: string | Buffer): string {
  const file = path.join(dir, `log-${Math.random().toString(36).slice(2)}.log`)
  fs.writeFileSync(file, log)
  return file
}

describe('a read from the offset an answer gives always goes on, and leaves nothing out', () => {
  for (const [name, log] of Object.entries(LOGS)) {
    for (const surface of ANSWER_SURFACE_NAMES) {
      for (const max of [RUN_ANSWER_MAX_CHARS, ANSWER_SURFACES[surface].max, 4_000]) {
        it(`${name}, ${surface}, answer of ${max}`, () => {
          const { reads, read } = readToEnd(write(log), 0, surface, max)
          // Each read shows about 1 KB at least: the reads are bounded by the log's size.
          expect(reads).toBeLessThan(Buffer.byteLength(log) / 900 + 20)
          expect(read).toBe(log)
        })
      }
    }
  }

  // 2026-12-06: the host sent its whole 256 KB window for an answer that shows 6,000 characters, and the
  // Mac server parsed 418 MB of it in ten minutes for one script following a log. A cut answer's read asks
  // for what it can show; following its offsets still reads every byte, in the same number of reads.
  it('the window a cut answer asks for holds everything the answer shows', () => {
    expect(SHOWN_AFTER_BYTES).toBeGreaterThanOrEqual(4 * SHOWN_OUTPUT_CHARS)
  })
  for (const [label, host] of [['a daemon that knows afterBytes', { max: OUTPUT_MAX_BYTES, after: SHOWN_AFTER_BYTES }]] as const) {
    for (const [name, log] of Object.entries(LOGS)) {
      for (const surface of ANSWER_SURFACE_NAMES) {
        it(`${label}: ${name}, ${surface}`, () => {
          const whole = readToEnd(write(log), 0, surface, ANSWER_SURFACES[surface].max)
          const cut = readToEnd(write(log), 0, surface, ANSWER_SURFACES[surface].max, false, host)
          expect(cut.read).toBe(log)
          // The same reads, or one more where a line outruns the host's look-back (its window then starts at the offset).
          expect(cut.reads).toBeLessThanOrEqual(whole.reads + 1)
          expect(cut.sent).toBeLessThanOrEqual(whole.sent)
        })
      }
    }
  }

  it('a daemon that knows afterBytes sends a short-line log about what the answers show', () => {
    const log = `${short(20_000)}${END}`
    const whole = readToEnd(write(log), 0, 'cli', ANSWER_SURFACES.cli.max)
    const cut = readToEnd(write(log), 0, 'cli', ANSWER_SURFACES.cli.max, false, { max: OUTPUT_MAX_BYTES, after: SHOWN_AFTER_BYTES })
    expect(cut.read).toBe(log)
    expect(cut.sent).toBeLessThan(whole.sent / 5)
    expect(cut.sent / cut.reads).toBeLessThanOrEqual(SHOWN_AFTER_BYTES)
  })

  // 2026-12-06 review: a window cut at offset + afterBytes inside a 150 KB line put `password=` in one
  // read and its value in the next, so the value's tail was shown. A line that outruns the cut is sent whole.
  it('a credential inside a line longer than the cut window is hidden whole, wherever it sits', async () => {
    const body = 'QzQ1QzQ2QzQ3QzQ4QzQ5QzQ6QzQ7QzQ8QzQ9QA'
    expect((await redact(`x password=${body.slice(0, 30)} y`)).redacted).toBeGreaterThan(0)
    for (const pos of [20_000, 40_000, 70_000, 92_150, 98_280, 140_000]) {
      const file = write(`head\n${'x'.repeat(pos)} password=${body.slice(0, 30)} ${'y'.repeat(150_000 - pos)}\ntail\n`)
      const size = fs.statSync(file).size
      let off = 0
      let shown = ''
      for (let reads = 0; off < size && reads < 500; reads++) {
        const r = readLogLines(file, off, OUTPUT_MAX_BYTES, false, SHOWN_AFTER_BYTES)
        const red = await redact(r.output)
        const result = { host: 'H', jobId: 'j', running: false, exitCode: 0, ms: 1, outputBytes: size, logFile: file, ...r, output: red.text, ...(red.redacted ? { redactedLines: red.redacted } : {}) }
        const a = shownRun({ result, args: { offset: off }, surface: 'mcp', max: ANSWER_SURFACES.mcp.max }) as { nextOffset: number; output?: string }
        shown += a.output ?? ''
        off = a.nextOffset
      }
      expect(off, `pos ${pos}`).toBeGreaterThanOrEqual(size)
      for (let i = 0; i + 8 <= 30; i++) expect(shown, `pos ${pos}`).not.toContain(body.slice(i, i + 8))
    }
  })

  it('from an offset inside a long line', () => {
    const log = LOGS['a line longer than the host\'s whole window']!
    const from = Buffer.byteLength(short(400)) + 100_003
    expect(readToEnd(write(log), from, 'cli', ANSWER_SURFACES.cli.max).read).toBe(Buffer.from(log).subarray(from).toString())
  })

  it('a job still writing a long last line shows what it wrote since', () => {
    const file = write(short(10))
    let off = fs.statSync(file).size
    for (let i = 0; i < 5; i++) {
      fs.appendFileSync(file, 'p'.repeat(3_000))
      const r = readLogLines(file, off, OUTPUT_MAX_BYTES, true)
      const a = shownRun({ result: { host: 'H', jobId: 'hx-1', running: true, ms: 1, outputBytes: fs.statSync(file).size, logFile: file, ...r }, args: { offset: off }, surface: 'cli', max: ANSWER_SURFACES.cli.max }) as { nextOffset: number }
      expect(a.nextOffset).toBeGreaterThan(off)
      off = a.nextOffset
    }
  })

  it('bytes that are not UTF-8 never send a read past the log', () => {
    const bad = Buffer.concat([Buffer.from(short(5)), Buffer.alloc(7_000, 0xff), Buffer.from('\n'), Buffer.from(short(800)), Buffer.from(END)])
    const { read } = readToEnd(write(bad), 0, 'cli', ANSWER_SURFACES.cli.max)
    expect(read.endsWith(END)).toBe(true)
    expect(read).toContain('short line 0 of build output')
    expect(read).toContain('short line 799 of build output')
  })

  it('every answer that names where a read goes on is one of these', () => {
    // Ratchet: a new answer that gives a reader an offset to go on from must keep the promise this
    // file checks. host-exec-shown.ts is checked above; host-exec.ts passes the host's own offsets.
    const roots = ['src/ops', 'src/core/hosts'].map((r) => path.join(__dirname, '../..', r))
    const givers: string[] = []
    for (const root of roots) {
      for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
        if (!f.endsWith('.ts')) continue
        const text = fs.readFileSync(path.join(root, f), 'utf8')
        if (/(?<![.\w])nextOffset(?:\s*:\s*(?!number\b)|\s*[,}])/.test(text)) givers.push(path.relative(path.join(__dirname, '../..'), path.join(root, f)))
      }
    }
    expect(givers.sort()).toEqual(['src/core/hosts/host-exec.ts', 'src/ops/host-exec-shown.ts'])
  })
})
