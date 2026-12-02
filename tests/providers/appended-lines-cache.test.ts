/**
 * appended-lines-cache.ts: a grown file is read from where the last read stopped, and the state it
 * keeps is the one a fresh read of the whole file builds (same lines, split as readline splits).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { appendedLinesReader } from '../../src/providers/appended-lines-cache'

let dir: string
let file: string
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'appended-lines-')); file = path.join(dir, 't.jsonl') })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

const collect = () => appendedLinesReader<{ lines: string[] }>(() => ({ lines: [] }))
const fold = (s: { lines: string[] }, t: string) => { s.lines.push(t) }

async function readlineLines(p: string): Promise<string[]> {
  const out: string[] = []
  const rl = readline.createInterface({ input: fs.createReadStream(p, { encoding: 'utf-8' }), crlfDelay: Infinity })
  for await (const t of rl) if (t) out.push(t)
  return out
}

describe('appendedLinesReader', () => {
  it('folds only the appended lines on the next read, ending with the fresh read\'s lines', async () => {
    await fsp.writeFile(file, '{"a":1}\n{"a":2}\n')
    const r = collect()
    const first = await r.read(file, await fsp.stat(file), fold)
    expect(first.fresh).toBe(true)
    await fsp.appendFile(file, '{"a":3}\n')
    const second = await r.read(file, await fsp.stat(file), fold)
    expect(second.fresh).toBe(false)
    expect(second.appendedBytes).toBe(8)
    expect(second.state.lines).toEqual(['{"a":1}', '{"a":2}', '{"a":3}'])
    expect(second.state.lines).toEqual(await readlineLines(file))
  })

  it('splits lines exactly as readline does (CRLF, a lone CR, U+2028 and U+2029, empty lines)', async () => {
    await fsp.writeFile(file, 'one\r\ntwo\rthree\n\nfour\u2028five\u2029six\n')
    const out = await collect().read(file, await fsp.stat(file), fold)
    expect(out.state.lines).toEqual(await readlineLines(file))
  })

  it('leaves a last line with no newline yet for the next read', async () => {
    await fsp.writeFile(file, '{"a":1}\n{"a":')
    const r = collect()
    const first = await r.read(file, await fsp.stat(file), fold)
    expect(first.state.lines).toEqual(['{"a":1}'])
    await fsp.appendFile(file, '2}\n')
    const second = await r.read(file, await fsp.stat(file), fold)
    expect(second.state.lines).toEqual(['{"a":1}', '{"a":2}'])
  })

  it('reads afresh a file that was rewritten (shorter, or changed before the kept offset)', async () => {
    await fsp.writeFile(file, '{"a":1}\n{"a":2}\n')
    const r = collect()
    await r.read(file, await fsp.stat(file), fold)
    await fsp.writeFile(file, '{"b":1}\n')
    const shorter = await r.read(file, await fsp.stat(file), fold)
    expect(shorter.fresh).toBe(true)
    expect(shorter.state.lines).toEqual(['{"b":1}'])
    await fsp.writeFile(file, '{"c":1}\n{"c":2}\n{"c":3}\n')
    const changed = await r.read(file, await fsp.stat(file), fold)
    expect(changed.fresh).toBe(true)
    expect(changed.state.lines).toEqual(['{"c":1}', '{"c":2}', '{"c":3}'])
  })

  it('reads afresh when the caller says the kept state no longer fits the file', async () => {
    await fsp.writeFile(file, 'x\n')
    const r = collect()
    await r.read(file, await fsp.stat(file), fold)
    await fsp.appendFile(file, 'y\n')
    const out = await r.read(file, await fsp.stat(file), fold, () => false)
    expect(out.fresh).toBe(true)
    expect(out.state.lines).toEqual(['x', 'y'])
  })

  it('two reads of one path at once fold each line once', async () => {
    await fsp.writeFile(file, Array.from({ length: 200 }, (_, i) => `{"i":${i}}`).join('\n') + '\n')
    const r = collect()
    const st = await fsp.stat(file)
    const [a, b] = await Promise.all([r.read(file, st, fold), r.read(file, st, fold)])
    expect(a.state.lines).toHaveLength(200)
    expect(b.state.lines).toHaveLength(200)
  })
})

describe('appendedLinesReader: memory', () => {
  it('lets a file nobody read for IDLE_MS go, without a read to notice it', async () => {
    const { IDLE_MS } = await import('../../src/providers/appended-lines-cache')
    let t = 0
    const r = appendedLinesReader<{ lines: string[] }>(() => ({ lines: [] }), () => t)
    await fsp.writeFile(file, 'x\n')
    const { vi } = await import('vitest')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await r.read(file, await fsp.stat(file), fold)
      expect(r.size()).toBe(1)
      t = IDLE_MS + 1
      await vi.advanceTimersByTimeAsync(IDLE_MS)
      expect(r.size()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a line far longer than a read chunk is folded whole', async () => {
    const long = 'y'.repeat(300_000)
    await fsp.writeFile(file, `a\n${long}\nb\n`)
    const out = await collect().read(file, await fsp.stat(file), fold)
    expect(out.state.lines).toEqual(['a', long, 'b'])
  })
})
