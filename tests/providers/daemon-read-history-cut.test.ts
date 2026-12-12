/**
 * A tail read of `read-history` says whether its window cut the file (`cut`), and fills a `lean`
 * window with the lines a reader of the conversation uses (daemon-session-state.ts cmdReadHistory).
 *
 * 2026-12-11: a tail read is a request, never `truncated`, so a reader of the last 512 KB of a busy
 * 31 MB stream file (two minutes of token deltas) could not tell it from a whole small file, and
 * answered 12 rows as the whole conversation. The process manager knows: it saw the file's size.
 *
 * The command itself, created with the runtime's own factory over a temp streams dir; no process
 * is started. The same reply against a booted process manager: daemon-bounded-reads-twins-e2e.test.ts.
 * The lean scan's own edges: stream-lean-tail-core.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonSessionState } from '../../src/providers/daemon-session-state.js'
import { ADVERTISED_DAEMON_CAPABILITIES, REQUIRED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'

let streams = ''

/** The command's reply, and whether it came before the command returned (a lean read answers after its scan). */
async function readHistory(cmd: Record<string, unknown>): Promise<Record<string, unknown> & { sync: boolean }> {
  let returned = false
  const reply = await new Promise<Record<string, unknown> & { sync: boolean }>((resolve) => {
    const state = createDaemonSessionState({
      STREAMS_DIR: streams, sessions: new Map(), followerReads: { ownerOf: () => undefined, ownRows: (_home: string | null, rows: unknown[]) => rows },
      logMsg: () => {},
      sendOk: (_ws: unknown, _id: number | null, data: Record<string, unknown>) => { resolve({ ok: true, ...data, sync: !returned }) },
      sendError: (_ws: unknown, _id: number | null, error: string, data?: Record<string, unknown>) => { resolve({ ok: false, error, ...data, sync: !returned }) },
    } as never)
    state.cmdReadHistory({ data: {} } as never, 1, { cmd: 'read-history', ...cmd })
    returned = true
  })
  return reply
}

const L = (o: unknown): string => JSON.stringify(o) + '\n'
const delta = L({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'tidying the next batch, ' } }, session_id: 's' })
const counter = L({ type: 'system', subtype: 'thinking_tokens', tokens: 4321, session_id: 's' })
const ask = L({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: 'tidy the marina records' }, walnutMessageId: 'qm-1', timestamp: '2026-12-11T17:00:00.000Z' })
const reply = L({ type: 'assistant', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'done' }] }, timestamp: '2026-12-11T17:00:05.000Z' })
const write = (sid: string, text: string): number => { fs.writeFileSync(path.join(streams, `${sid}.jsonl`), text); return Buffer.byteLength(text) }
const WINDOW = 512 * 1024

beforeEach(() => { streams = fs.mkdtempSync(path.join(os.tmpdir(), 'read-history-cut-')) })
afterEach(() => { fs.rmSync(streams, { recursive: true, force: true }) })

describe('a tail read of read-history says whether its window cut the file', () => {
  it('a file smaller than the window: whole, not cut', async () => {
    write('small', ask + reply)
    expect(await readHistory({ sid: 'small', tailBytes: WINDOW })).toEqual({ ok: true, main: ask + reply, subagents: {}, cut: false, sync: true })
    // With no window asked it is whole too: no `truncated`, no `size`, and no `cut` (a tail read's word only).
    expect(await readHistory({ sid: 'small' })).toEqual({ ok: true, main: ask + reply, subagents: {}, sync: true })
  })

  it('a file exactly the window is whole; one byte more is cut, and the partial first line goes', async () => {
    const size = write('edge', ask + reply)
    expect(await readHistory({ sid: 'edge', tailBytes: size })).toMatchObject({ main: ask + reply, cut: false })
    expect(await readHistory({ sid: 'edge', tailBytes: size - 1 })).toMatchObject({ main: reply, cut: true })
  })

  it('a busy turn, the raw tail: the person\'s words are megabytes of deltas before the window, and the reply says so', async () => {
    write('busy', ask + delta.repeat(20_000) + reply)
    const r = await readHistory({ sid: 'busy', tailBytes: WINDOW })
    expect(r.cut).toBe(true)
    // A tail read is a request, not a capped reply: no `truncated`, no `size`, as before.
    expect(r.truncated).toBeUndefined()
    expect(r.size).toBeUndefined()
    const main = String(r.main)
    expect(Buffer.byteLength(main)).toBeLessThanOrEqual(WINDOW)
    expect(main.endsWith(reply)).toBe(true)
    expect(main).not.toContain('tidy the marina records')
    // Whole lines only.
    for (const line of main.split('\n').filter(Boolean)) expect(() => JSON.parse(line)).not.toThrow()
  })

  it('a file of only deltas, the raw tail: cut, and every line it answers is a whole delta', async () => {
    write('deltas', delta.repeat(20_000))
    const r = await readHistory({ sid: 'deltas', tailBytes: WINDOW })
    expect(r.cut).toBe(true)
    const lines = String(r.main).split('\n').filter(Boolean)
    expect(lines.length).toBeGreaterThan(1_000)
    expect(new Set(lines)).toEqual(new Set([delta.trimEnd()]))
  })

  it('a last line longer than the window: no line to answer, and still cut', async () => {
    const long = L({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'x'.repeat(700 * 1024) }] } })
    write('long', ask + long)
    expect(await readHistory({ sid: 'long', tailBytes: WINDOW })).toMatchObject({ ok: true, main: '', subagents: {}, cut: true })
    expect(await readHistory({ sid: 'long', tailBytes: WINDOW, lean: true })).toMatchObject({ ok: true, main: '', subagents: {}, cut: true, lean: true })
  })

  it('no file: an empty answer that is not cut', async () => {
    expect(await readHistory({ sid: 'none', tailBytes: WINDOW })).toMatchObject({ ok: true, main: '', subagents: {}, cut: false })
    expect(await readHistory({ sid: 'none', tailBytes: WINDOW, lean: true })).toMatchObject({ ok: true, main: '', subagents: {}, cut: false, lean: true })
  })

  it('an invalid session id is refused before any read, lean or not', async () => {
    expect(await readHistory({ sid: '../etc/hosts', tailBytes: 100 })).toMatchObject({ ok: false })
    expect(await readHistory({ sid: '../etc/hosts', tailBytes: 100, lean: true })).toMatchObject({ ok: false, sync: true })
  })
})

describe('a lean tail read fills its window with the lines a reader uses', () => {
  it('a busy turn: the person\'s words and the reply, whatever the deltas between them, and not cut when the scan saw the whole file', async () => {
    write('busy', ask + (delta.repeat(4) + counter).repeat(5_000) + reply + delta.repeat(100))
    const r = await readHistory({ sid: 'busy', tailBytes: WINDOW, lean: true })
    expect(r).toEqual({ ok: true, main: ask + reply, subagents: {}, cut: false, lean: true, sync: false })
  })

  it('a file of only deltas: no line, not cut', async () => {
    write('deltas', delta.repeat(20_000))
    expect(await readHistory({ sid: 'deltas', tailBytes: WINDOW, lean: true })).toMatchObject({ main: '', cut: false, lean: true })
  })

  it('more lines than the window holds: the newest that fit, and cut', async () => {
    const lines = Array.from({ length: 600 }, (_, i) => L({ type: 'assistant', message: { id: `m${i}`, role: 'assistant', content: [{ type: 'text', text: `line ${i} ` + 'x'.repeat(2000) }] } }))
    write('many', lines.map((l) => delta.repeat(10) + l).join(''))
    const r = await readHistory({ sid: 'many', tailBytes: WINDOW, lean: true })
    expect(r.cut).toBe(true)
    expect(Buffer.byteLength(String(r.main))).toBeLessThanOrEqual(WINDOW)
    const got = String(r.main).split('\n').filter(Boolean)
    expect(got.map((l) => l + '\n')).toEqual(lines.slice(-got.length))
    expect(got.length).toBeGreaterThan(200)
  })

  it('`lean` without a window is the plain read: only a tail is lean', async () => {
    write('whole', ask + delta + reply)
    expect(await readHistory({ sid: 'whole', lean: true })).toEqual({ ok: true, main: ask + delta + reply, subagents: {}, sync: true })
  })

  it('a 30 MB file: the reply is the window at most, read chunk by chunk after the command returned (cost printed)', async () => {
    let text = ask
    for (let c = 0; c < 12; c++) text += (delta.repeat(4) + counter).repeat(Math.round((2.6 * 1024 * 1024) / (delta.length * 4 + counter.length))) + reply
    const size = write('big', text)
    expect(size).toBeGreaterThan(30 * 1024 * 1024)
    const time = async (cmd: Record<string, unknown>) => {
      const startedAt = performance.now()
      const r = await readHistory(cmd)
      return { r, ms: Math.round((performance.now() - startedAt) * 10) / 10, textBytes: Buffer.byteLength(String(r.main)), frameBytes: Buffer.byteLength(JSON.stringify(r)) }
    }
    const raw = await time({ sid: 'big', tailBytes: WINDOW })
    const lean = await time({ sid: 'big', tailBytes: WINDOW, lean: true })
    expect(raw.r.cut).toBe(true)
    expect(raw.textBytes).toBeLessThanOrEqual(WINDOW)
    expect(lean.textBytes).toBeLessThanOrEqual(WINDOW)
    // The lean window holds the person's words and all twelve replies; the raw one the last reply only.
    expect(String(lean.r.main)).toBe(ask + reply.repeat(12))
    expect(String(raw.r.main).split('\n').filter((l) => l && !l.includes('"stream_event"') && !l.includes('thinking_tokens'))).toEqual([reply.trimEnd()])
    expect(lean.r.sync).toBe(false)
    console.log(`[read-history cost] ${JSON.stringify({ fileBytes: size, windowBytes: WINDOW, raw: { ms: raw.ms, textBytes: raw.textBytes, frameBytes: raw.frameBytes, cut: raw.r.cut }, lean: { ms: lean.ms, textBytes: lean.textBytes, frameBytes: lean.frameBytes, cut: lean.r.cut } })}`)
  })

  it('the capability is advertised, and is not one of the required ones', () => {
    expect(ADVERTISED_DAEMON_CAPABILITIES).toContain('read-history-lean-v1')
    expect(REQUIRED_DAEMON_CAPABILITIES as readonly string[]).not.toContain('read-history-lean-v1')
  })
})
