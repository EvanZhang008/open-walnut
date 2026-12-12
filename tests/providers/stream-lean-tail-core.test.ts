/**
 * The lean tail of a stream file (providers/stream-lean-tail-core.ts): the newest lines a reader of
 * the conversation uses, found by scanning back over the token deltas between them.
 *
 * 2026-12-11: the newest 512 KB of a busy 31 MB stream file was two minutes of token deltas, so a
 * phone's read of it held 12 rows and none of the person's own messages, megabytes of deltas back.
 *
 * What these pin: the scan is bounded (bytes read, bytes kept, chunk by chunk); no line a reader
 * uses is ever dropped (by the parser's own answer, and by every line type the parser names); and
 * `cut` is right at the edges: a file smaller than the window, a file of only deltas, a line
 * longer than a chunk, a window that fills, a scan that stops at its bound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readLeanTail, STREAM_ONLY_LINE_PREFIXES, LEAN_TAIL_SCAN_BYTES, LEAN_TAIL_CHUNK_BYTES } from '../../src/providers/stream-lean-tail-core.js'
import { transcriptFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const KB = 1024
const MB = 1024 * 1024
let dir = ''
const file = (name: string, text: string): string => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p }

const L = (o: unknown): string => JSON.stringify(o) + '\n'
const delta = L({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'tidying the next batch, ' } }, session_id: 's', parent_tool_use_id: null })
const counter = L({ type: 'system', subtype: 'thinking_tokens', tokens: 4321, session_id: 's' })
const ask = (id: string, text: string) => L({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: text }, walnutMessageId: id, timestamp: '2026-12-11T17:00:00.000Z' })
const say = (id: string, text: string) => L({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, timestamp: '2026-12-11T17:00:05.000Z' })
const call = (id: string) => L({ type: 'assistant', message: { id: `m-${id}`, role: 'assistant', content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command: `step ${id}` } }] }, timestamp: '2026-12-11T17:00:06.000Z' })
  + L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: 'ok' }] }, timestamp: '2026-12-11T17:00:07.000Z' })
/** About `bytes` of a streaming turn's own lines. */
const streaming = (bytes: number): string => (delta.repeat(4) + counter).repeat(Math.max(1, Math.round(bytes / (delta.length * 4 + counter.length))))
const rows = (text: string): string[] => (transcriptFromJsonl('s', text).messages as Array<{ text: string }>).map((m) => m.text)

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lean-tail-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('the lean tail of a stream file', () => {
  it('a busy turn: megabytes of deltas since the person\'s message do not push it out of the window', async () => {
    const conversation = ask('qm-1', 'tidy the marina records') + call('a') + call('b') + say('m1', 'still going')
    const text = ask('qm-1', 'tidy the marina records') + streaming(3 * MB) + call('a') + streaming(3 * MB) + call('b') + streaming(2 * MB) + say('m1', 'still going') + streaming(200 * KB)
    const t = await readLeanTail(file('busy.jsonl', text), 512 * KB)
    // Every line of the conversation, in order, and nothing else.
    expect(t.text).toBe(conversation)
    expect(rows(t.text)).toEqual(['tidy the marina records', 'Bash', 'Bash', 'still going'])
    // The scan reached the start of the file and everything fit: nothing older exists.
    expect(t.cut).toBe(false)
    expect(t.scanned).toBe(Buffer.byteLength(text))
    expect(t.droppedBytes).toBe(Buffer.byteLength(text) - Buffer.byteLength(conversation))
    // The raw tail of the same size holds none of it but the last line: the defect.
    const raw = text.slice(-512 * KB)
    expect(rows(raw.slice(raw.indexOf('\n') + 1))).toEqual(['still going'])
  })

  it('a file smaller than the window: every line a reader uses, not cut', async () => {
    const text = ask('qm-1', 'one short ask') + delta + say('m1', 'done')
    const t = await readLeanTail(file('small.jsonl', text), 512 * KB)
    expect(t.text).toBe(ask('qm-1', 'one short ask') + say('m1', 'done'))
    expect(t).toMatchObject({ cut: false, size: Buffer.byteLength(text), scanned: Buffer.byteLength(text), dropped: 1 })
  })

  it('a file of only deltas: no line to answer, and not cut when the scan reached its start', async () => {
    const text = streaming(3 * MB)
    const t = await readLeanTail(file('deltas.jsonl', text), 512 * KB)
    expect(t).toMatchObject({ text: '', bytes: 0, cut: false, scanned: Buffer.byteLength(text) })
    expect(t.droppedBytes).toBe(Buffer.byteLength(text))
  })

  it('a missing file and an empty file: nothing, not cut', async () => {
    expect(await readLeanTail(path.join(dir, 'none.jsonl'), 512 * KB)).toMatchObject({ text: '', cut: false, size: 0, scanned: 0 })
    expect(await readLeanTail(file('empty.jsonl', ''), 512 * KB)).toMatchObject({ text: '', cut: false, size: 0 })
  })

  it('the window fills: the newest lines that fit, whole, and cut', async () => {
    const lines = Array.from({ length: 400 }, (_, i) => say(`m${i}`, `line ${i} ` + 'x'.repeat(2000)))
    const t = await readLeanTail(file('full.jsonl', lines.map((l) => streaming(4 * KB) + l).join('')), 100 * KB)
    expect(t.cut).toBe(true)
    expect(t.bytes).toBeLessThanOrEqual(100 * KB)
    expect(Buffer.byteLength(t.text)).toBe(t.bytes)
    const got = t.text.split('\n').filter(Boolean)
    // The newest lines, none broken, in order, ending with the last.
    expect(got.length).toBeGreaterThan(40)
    expect(got.map((l) => l + '\n')).toEqual(lines.slice(-got.length))
    // It stopped once the window was full: most of the file was never read.
    expect(t.scanned).toBeLessThan(t.size / 2)
  })

  it('the scan stops at its bound: what it found, and cut, since it never saw the start', async () => {
    const text = ask('qm-1', 'far back') + streaming(3 * MB) + say('m1', 'newest')
    const t = await readLeanTail(file('bound.jsonl', text), 512 * KB, 1 * MB, 256 * KB)
    expect(t.text).toBe(say('m1', 'newest'))
    expect(t.cut).toBe(true)
    expect(t.scanned).toBe(1 * MB)
  })

  it('a line longer than a chunk is kept whole when it fits, across as many chunks as it spans', async () => {
    const long = L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-long', content: 'y'.repeat(300 * KB) }] } })
    const text = ask('qm-1', 'read the big file') + long + streaming(64 * KB) + say('m1', 'read it')
    const t = await readLeanTail(file('long.jsonl', text), 512 * KB, LEAN_TAIL_SCAN_BYTES, 64 * KB)
    expect(t.text).toBe(ask('qm-1', 'read the big file') + long + say('m1', 'read it'))
    expect(t.cut).toBe(false)
  })

  it('a first line longer than a chunk, and a line longer than the window: the window ends before it, cut', async () => {
    const first = L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-first', content: 'z'.repeat(700 * KB) }] } })
    const text = first + streaming(64 * KB) + say('m1', 'after it')
    const t = await readLeanTail(file('first.jsonl', text), 512 * KB, LEAN_TAIL_SCAN_BYTES, 64 * KB)
    expect(t.text).toBe(say('m1', 'after it'))
    expect(t.cut).toBe(true)
    // With room for it, the first line of the file is answered whole.
    const roomy = await readLeanTail(path.join(dir, 'first.jsonl'), 1 * MB, LEAN_TAIL_SCAN_BYTES, 64 * KB)
    expect(roomy.text).toBe(first + say('m1', 'after it'))
    expect(roomy.cut).toBe(false)
  })

  it('a stream-only line longer than the window is still only skipped', async () => {
    const hugeDelta = L({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'w'.repeat(300 * KB) } }, session_id: 's' })
    const text = ask('qm-1', 'before the big delta') + hugeDelta + say('m1', 'after it')
    const t = await readLeanTail(file('huge-delta.jsonl', text), 100 * KB, LEAN_TAIL_SCAN_BYTES, 64 * KB)
    expect(t.text).toBe(ask('qm-1', 'before the big delta') + say('m1', 'after it'))
    expect(t.cut).toBe(false)
  })

  it('a last line still being written (no newline yet) and blank lines change nothing a reader sees', async () => {
    const text = ask('qm-1', 'an ask') + '\n\n' + say('m1', 'a reply') + '{"type":"assistant","message":{"content":[{"type":"te'
    const t = await readLeanTail(file('partial.jsonl', text), 512 * KB)
    expect(rows(t.text)).toEqual(['an ask', 'a reply'])
    expect(t.cut).toBe(false)
  })

  it('chunk boundaries anywhere give the same answer', async () => {
    // Multi-byte text (two accented letters, two CJK characters) so that a chunk boundary can fall inside a character.
    const text = ask('qm-1', 'first') + streaming(3 * KB) + call('a') + streaming(2 * KB) + say('m1', 'second \u00e9t\u00e9 \u4f60\u597d') + delta
    const p = file('chunks.jsonl', text)
    const whole = await readLeanTail(p, 512 * KB)
    for (const chunk of [1, 2, 3, 7, 64, 255, 1000, 4096]) {
      const t = await readLeanTail(p, 512 * KB, LEAN_TAIL_SCAN_BYTES, chunk)
      expect(t.text, `chunk ${chunk}`).toBe(whole.text)
      expect(t.cut, `chunk ${chunk}`).toBe(false)
    }
  })
})

describe('no line a reader uses is ever dropped', () => {
  it('the parser answers the same rows from the lean text as from the whole file', async () => {
    const whole = ask('qm-1', 'tidy the marina records') + streaming(40 * KB)
      + L({ type: 'queue-operation', operation: 'enqueue', content: 'and the acme ones' })
      + call('a') + streaming(40 * KB)
      + L({ type: 'attachment', attachment: { type: 'hook_additional_context', content: 'a hook said so', hookEvent: 'UserPromptSubmit' } })
      + L({ type: 'user', isMeta: true, message: { role: 'user', content: 'Base directory for this skill: /x' }, timestamp: '2026-12-11T17:00:08.000Z' })
      + L({ type: 'system', subtype: 'init', session_id: 's', cwd: '/w', model: 'm', tools: [] })
      + say('m1', 'done') + L({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 's' })
    const t = await readLeanTail(file('parity.jsonl', whole), 512 * KB)
    expect(transcriptFromJsonl('s', t.text).messages).toEqual(transcriptFromJsonl('s', whole).messages)
    // Only the two stream-only kinds went.
    const keptTypes = new Set(t.text.split('\n').filter(Boolean).map((l) => { const o = JSON.parse(l) as { type: string; subtype?: string }; return o.subtype === 'thinking_tokens' ? 'thinking_tokens' : o.type }))
    expect(keptTypes.has('stream_event')).toBe(false)
    expect(keptTypes.has('thinking_tokens')).toBe(false)
    expect([...keptTypes].sort()).toEqual(['assistant', 'attachment', 'queue-operation', 'result', 'system', 'user'])
  })

  it('every line type the transcript parser names survives, whatever else the line holds', async () => {
    // The class: a type the parser starts to read later must not be one this read drops.
    const parser = fs.readFileSync(path.join(ROOT, 'src/core/sessions/transcript-from-jsonl.ts'), 'utf8')
    const named = new Set([...parser.matchAll(/\b(?:parsed\.type|type) (?:===|!==) '([a-z_-]+)'/g)].map((m) => m[1]))
    // Block types (`b.type === 'text'`) are not line types; the parser's line types are these.
    for (const blockType of ['text', 'tool_use', 'tool_result', 'queued_command', 'hook_additional_context']) named.delete(blockType)
    expect([...named].sort()).toEqual(['assistant', 'attachment', 'queue-operation', 'user'])
    for (const type of named) {
      const line = L({ type, subtype: 'thinking_tokens', event: { type: 'content_block_delta' }, message: { role: type, content: 'kept' } })
      const t = await readLeanTail(file(`type-${type}.jsonl`, delta + line + delta), 512 * KB)
      expect(t.text, type).toBe(line)
    }
  })

  it('a line is stream-only by how it begins, never by what it mentions', async () => {
    const mentions = [
      L({ type: 'user', message: { role: 'user', content: 'why is {"type":"stream_event", in my log?' } }),
      L({ type: 'assistant', subtype: 'thinking_tokens', message: { role: 'assistant', content: [{ type: 'text', text: 'the counter is {"type":"system","subtype":"thinking_tokens",' }] } }),
      L({ type: 'system', subtype: 'init', note: 'thinking_tokens' }),
      // Another key order than the CLI's is not recognised, so it is kept.
      L({ session_id: 's', type: 'stream_event', event: {} }),
    ]
    const t = await readLeanTail(file('mentions.jsonl', mentions.join('')), 512 * KB)
    expect(t.text).toBe(mentions.join(''))
    expect(t.dropped).toBe(0)
  })

  it('drops the same two kinds a stopped session\'s compaction drops', () => {
    const compact = fs.readFileSync(path.join(ROOT, 'src/providers/stream-compact-core.ts'), 'utf8')
    const dropBlock = /const DROP = \[([\s\S]*?)\]/.exec(compact)?.[1] ?? ''
    const compactPrefixes = [...dropBlock.matchAll(/Buffer\.from\('([^']+)'\)/g)].map((m) => m[1])
    expect(compactPrefixes).toEqual([...STREAM_ONLY_LINE_PREFIXES])
  })
})

describe('the scan is bounded', () => {
  it('a 30 MB file of a busy turn: one bounded scan, chunk by chunk, the window\'s bytes at most (cost printed)', async () => {
    // Twelve tool calls, megabytes of deltas before each, then the last two minutes.
    let text = ask('qm-0', 'start on the acme import')
    for (let c = 0; c < 12; c++) text += streaming(2.4 * MB) + call(`big-${c}`)
    for (let c = 0; c < 11; c++) text += streaming(40 * KB) + call(`late-${c}`)
    const p = file('big.jsonl', text)
    expect(Buffer.byteLength(text)).toBeGreaterThan(29 * MB)
    const startedAt = performance.now()
    const t = await readLeanTail(p, 512 * KB)
    const ms = performance.now() - startedAt
    expect(t.scanned).toBeLessThanOrEqual(LEAN_TAIL_SCAN_BYTES)
    expect(t.bytes).toBeLessThanOrEqual(512 * KB)
    expect(rows(t.text)[0]).toBe('start on the acme import')
    expect(rows(t.text)).toHaveLength(24)
    expect(t.cut).toBe(false)
    console.log(`[lean tail cost] ${JSON.stringify({ fileBytes: t.size, scannedBytes: t.scanned, chunkBytes: LEAN_TAIL_CHUNK_BYTES, keptBytes: t.bytes, droppedLines: t.dropped, rows: rows(t.text).length, ms: Math.round(ms * 10) / 10 })}`)
  })

  it('a file longer than the scan bound is never read past it', async () => {
    const p = file('past.jsonl', ask('qm-0', 'far back') + streaming(3 * MB))
    const t = await readLeanTail(p, 512 * KB, 2 * MB, 512 * KB)
    expect(t.scanned).toBe(2 * MB)
    expect(t).toMatchObject({ text: '', cut: true })
  })
})

describe('only what was read is the file\'s', () => {
  /** `readLeanTail` of `p` with a size that runs `ahead` bytes past the file's bytes (a file that shrank after its size was taken). */
  async function readWithSizeAhead(p: string, ahead: number, maxBytes: number, chunkBytes?: number) {
    const realOpen = fsp.open.bind(fsp)
    vi.spyOn(fsp, 'open').mockImplementation((async (f: string, flags: string) => {
      const h = await realOpen(f, flags)
      return new Proxy(h, {
        get(t, prop) {
          if (prop === 'stat') return async () => { const st = await t.stat(); return { ...st, size: st.size + ahead } }
          const v = (t as unknown as Record<string | symbol, unknown>)[prop]
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
        },
      })
    }) as never)
    return readLeanTail(p, maxBytes, undefined, chunkBytes)
  }

  it('a size that runs ahead of the bytes: the bytes not read are never a line (2026-12-11 review: 3000 NUL characters were kept as one)', async () => {
    const text = ask('qm-1', 'one short ask') + delta + say('m1', 'done')
    const t = await readWithSizeAhead(file('ahead.jsonl', text), 3000, 512 * KB)
    expect(t.text).toBe(ask('qm-1', 'one short ask') + say('m1', 'done'))
    expect(t.text).not.toContain('\u0000')
    expect(t).toMatchObject({ cut: false, scanned: Buffer.byteLength(text), dropped: 1 })
  })

  it('the same across chunks: reads that came wholly or partly short hold nothing, the file\'s own end is its end', async () => {
    const text = ask('qm-1', 'far back') + streaming(40 * KB) + say('m1', 'the newest line')
    // 5000 bytes ahead with 2 KB chunks: two reads past the end answer nothing, the third comes short.
    const t = await readWithSizeAhead(file('ahead-chunks.jsonl', text), 5000, 512 * KB, 2 * KB)
    expect(t.text).toBe(ask('qm-1', 'far back') + say('m1', 'the newest line'))
    expect(t.cut).toBe(false)
    expect(t.scanned).toBe(Buffer.byteLength(text))
  })
})
