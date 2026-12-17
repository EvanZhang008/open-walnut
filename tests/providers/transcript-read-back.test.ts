/**
 * Reading an archived transcript backward does not decompress it again for every page.
 *
 * A gzip stream only reads forward, and the kept stream of an archived file answered only the
 * 256 KB just behind it. A reader that pages a large transcript from its end toward its start
 * asks, each time, for a range before the last one: every page started the decompression over
 * at byte 0 (measured on a made-up 50 MB transcript, 20 pages of 1 MB read backward: 808 MB
 * decompressed). A stream that is asked to seek now keeps what it passes
 * (src/providers/transcript-seek-store.ts), in bounded memory, and a range behind it is
 * answered from that.
 *
 * What is counted is the work itself: how many times the `.gz` is opened and how many plain
 * bytes come out of gunzip streams. No clock.
 *
 * MACHINE SAFETY: every file is made up, under a temp dir this file makes and removes.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { archiveTranscripts, setArchiveInfo } from '../../src/providers/transcript-archive.js'
import { openForRead, resetReadThrough, streamedBytesSoFar } from '../../src/providers/transcript-read-through.js'
import { seekStats, setSeekKeep } from '../../src/providers/transcript-seek-store.js'

const DAY = 86_400_000
const SID = 's-large'
const MB = 1024 * 1024
const PAGE = 256 * 1024
const PAGES = 20

let root = ''
let proj = ''
let main = ''
let plain = Buffer.alloc(0)
let range: (start: number, length: number) => Promise<Buffer>

/** A made-up line that does not pack to nothing: its text is drawn from a counter. */
function line(i: number): string {
  let x = (i + 1) * 2654435761 % 4294967296
  const words: string[] = []
  for (let k = 0; k < 24; k++) { x = (x * 1664525 + 1013904223) % 4294967296; words.push(x.toString(36)) }
  return JSON.stringify({ type: 'assistant', uuid: `u-${i}`, message: { content: `made-up reply ${i} ${words.join(' ')}` } }) + '\n'
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-read-back-')))
  const projects = path.join(root, 'claude', 'projects')
  proj = path.join(projects, '-made-up-repo')
  fs.mkdirSync(proj, { recursive: true })
  main = path.join(proj, `${SID}.jsonl`)
  // About 7 MB: twenty-some pages and several segments.
  plain = Buffer.from(Array.from({ length: 26_000 }, (_, i) => line(i)).join(''))
  expect(plain.length).toBeGreaterThan(PAGE * (PAGES + 2))
  fs.writeFileSync(main, plain)
  const old = (Date.now() - 5 * DAY) / 1000
  fs.utimesSync(main, old, old)
  setArchiveInfo(() => {})
  const opts = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
  expect((await archiveTranscripts([projects], opts)).failed).toBe(0)
  await archiveTranscripts([projects], opts)
  expect(fs.existsSync(main)).toBe(false)
  expect(fs.existsSync(main + '.gz')).toBe(true)
  const cmds = createDaemonFsRead({ HOME_DIR: root, CLAUDE_CONFIG_HOME: path.join(root, 'claude'), CLAUDE_PROJECTS_DIRS: [projects], childUse: {} as never })
  range = async (start, length) => {
    const got = await cmds.readRangeBytes(main, start, length)
    if (!got.ok) throw new Error(got.error)
    return got.bytes
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  resetReadThrough()
  fs.rmSync(root, { recursive: true, force: true })
})

/** The work of `job`: how often the `.gz` was opened, and the plain bytes that came out of gunzip streams. */
async function workOf(job: () => Promise<void>): Promise<{ opens: number; streamed: number }> {
  const opened = vi.spyOn(fs, 'createReadStream')
  const before = streamedBytesSoFar()
  await job()
  const opens = opened.mock.calls.filter((c) => String(c[0]).endsWith('.jsonl.gz')).length
  opened.mockRestore()
  return { opens, streamed: streamedBytesSoFar() - before }
}

/** PAGES pages of PAGE bytes from the file's end toward its start, each checked against the plain bytes. */
async function pageBackward(): Promise<void> {
  for (let i = 1; i <= PAGES; i++) {
    const start = plain.length - i * PAGE
    const got = await range(start, PAGE)
    expect(got.equals(plain.subarray(start, start + PAGE))).toBe(true)
  }
}

describe('ranges of an archived file that go back', () => {
  it('twenty pages read backward decompress the file once, not once per page', async () => {
    const work = await workOf(pageBackward)
    expect(work.opens).toBe(1)
    expect(work.streamed).toBeLessThanOrEqual(plain.length)
    // What is kept is the file packed again, a fraction of its size.
    expect(seekStats().heldBytes).toBeLessThan(plain.length)
    expect(seekStats().heldBytes).toBeGreaterThan(0)
  })

  it('without the kept bytes every page starts over (what this file guards against)', async () => {
    setSeekKeep(0)
    const work = await workOf(pageBackward)
    expect(work.opens).toBe(PAGES)
    expect(work.streamed).toBeGreaterThan(plain.length * 8)
  })

  it('reads that alternate between the end, the middle and the start are answered from one pass', async () => {
    const at = [plain.length - PAGE, 3 * MB, plain.length - 3 * PAGE, 100, 2 * MB + 12_345, plain.length - 50, 0, 4 * MB - 7]
    const work = await workOf(async () => {
      for (const start of at) {
        const got = await range(start, PAGE)
        expect(got.equals(plain.subarray(start, start + PAGE))).toBe(true)
      }
    })
    expect(work.opens).toBe(1)
    expect(work.streamed).toBeLessThanOrEqual(plain.length)
  })

  it('a range that crosses from kept segments into the one the stream stopped inside is whole', async () => {
    // The stream stops inside segment 2; the range starts in segment 1 and ends just behind the stream.
    const stop = 2 * MB + 700_000
    await range(stop - 10, 10)
    const work = await workOf(async () => {
      const got = await range(MB + 500_000, MB + 100_000)
      expect(got.equals(plain.subarray(MB + 500_000, 2 * MB + 600_000))).toBe(true)
    })
    expect(work.opens).toBe(0)
    expect(work.streamed).toBe(0)
  })

  it('two readers of the file at once, both going back: every page of both is right', async () => {
    const pages = (offset: number) => Array.from({ length: PAGES }, (_, i) => plain.length - offset - (i + 1) * PAGE)
    const read = async (starts: number[]) => {
      for (const start of starts) {
        const got = await range(start, PAGE)
        expect(got.equals(plain.subarray(start, start + PAGE))).toBe(true)
      }
    }
    await Promise.all([read(pages(0)), read(pages(77_777)), read(pages(131_313).reverse())])
  })

  it('a reader of its own (a host-local read) that goes back is answered from what it passed too', async () => {
    const fh = await openForRead(main)
    try {
      const read = async (start: number, length: number) => {
        const buf = Buffer.alloc(length)
        const { bytesRead } = await fh.read(buf, 0, length, start)
        return buf.subarray(0, bytesRead)
      }
      const work = await workOf(async () => {
        for (let i = 1; i <= PAGES; i++) {
          const start = plain.length - i * PAGE
          expect((await read(start, PAGE)).equals(plain.subarray(start, start + PAGE))).toBe(true)
        }
      })
      // Its stream was open already (the open reads the first byte) and went forward once.
      expect(work.opens).toBe(0)
      expect(work.streamed).toBeLessThanOrEqual(plain.length)
    } finally { await fh.close() }
  })
})

describe('what is kept is bounded, and only a reader that seeks pays for it', () => {
  it('a walk of the file from its start in order keeps nothing', async () => {
    const got: Buffer[] = []
    for (let start = 0; start < plain.length; start += PAGE) got.push(await range(start, PAGE))
    expect(Buffer.concat(got).equals(plain)).toBe(true)
    expect(seekStats()).toMatchObject({ files: 0, heldBytes: 0, segmentsPacked: 0 })
  })

  it('never more than its ceiling: a file larger than it keeps the part being read, and every page is still right', async () => {
    // Room for the few segments being packed at once (plain until they are) and some packed ones.
    const ceiling = 1024 * 1024
    const segment = 128 * 1024
    setSeekKeep(ceiling, segment)
    let most = 0
    const work = await workOf(async () => {
      for (let i = 1; i <= PAGES; i++) {
        const start = plain.length - i * PAGE
        const got = await range(start, PAGE)
        expect(got.equals(plain.subarray(start, start + PAGE))).toBe(true)
        most = Math.max(most, seekStats().heldBytes)
      }
    })
    expect(most).toBeLessThanOrEqual(ceiling)
    expect(most).toBeGreaterThan(0)
    // Going back past what is kept costs a pass now and then, never one per page.
    expect(work.opens).toBeLessThan(PAGES / 2)
  })

  it('another content of the same path is another file: its kept bytes are never answered for it', async () => {
    await range(plain.length - PAGE, PAGE)
    expect(seekStats().files).toBe(1)
    // The session is restored and written, then archived again: the same path, other bytes.
    const other = Buffer.from(Array.from({ length: 26_000 }, (_, i) => line(i + 500_000)).join(''))
    const projects = path.dirname(proj)
    for (const name of fs.readdirSync(proj)) fs.rmSync(path.join(proj, name), { recursive: true, force: true })
    fs.writeFileSync(main, other)
    const old = (Date.now() - 5 * DAY) / 1000
    fs.utimesSync(main, old, old)
    const opts = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
    await archiveTranscripts([projects], opts)
    await archiveTranscripts([projects], opts)
    expect(fs.existsSync(main)).toBe(false)
    const start = other.length - 2 * PAGE
    expect((await range(start, PAGE)).equals(other.subarray(start, start + PAGE))).toBe(true)
  })
})
