/**
 * foldAfterWatermark folds the stretch after a watermark a step at a time and yields to the event
 * loop between steps (2026-12-04 review M1: an 8 MB stretch of delta lines, decoded and folded in one
 * go, held the server's loop for about 65 ms). Its answer is the one folding the stretch at once
 * gives (foldSessionTail with a synthetic anchor). Invented garden lines; no wall clock.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-fold-steps'))

import { foldAfterWatermark, foldSessionTail } from '../../src/core/session-reconcile.js'

const sid = '00000000-0000-4000-8000-00000000f01d'
const pad = (k: number) => 'garden bed soil compost '.repeat(Math.ceil(k / 24)).slice(0, k)
const delta = (i: number, text = pad(40)) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, session_id: sid, parent_tool_use_id: null, uuid: `u-${i}` })
const said = (text: string) => JSON.stringify({ type: 'assistant', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text }] }, session_id: sid, parent_tool_use_id: null })
const started = (id: string) => JSON.stringify({ type: 'system', subtype: 'task_started', session_id: sid, task_id: id, task_type: 'local_agent' })
const result = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: text, session_id: sid })
const idle = () => JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' })

/** A reader of an in-memory file whose reads resolve at once (no I/O turn of their own). */
function memReader(file: Buffer) {
  const reads: number[] = []
  return {
    reads,
    readRangeBytes: async (_p: string, start: number, length: number) => {
      reads.push(length)
      const buf = file.subarray(Math.min(start, file.length), Math.min(start + length, file.length))
      return { buf: Buffer.from(buf), eof: start + buf.length >= file.length }
    },
  }
}

/** The head the runner judged, then `rest`: the file, and the watermark at the head's end. */
function stream(rest: string): { file: Buffer; watermark: number } {
  const head = [said('Morning.'), result('Morning.')].map((l) => l + '\n').join('')
  return { file: Buffer.from(head + rest), watermark: Buffer.byteLength(head) }
}

async function both(rest: string) {
  const { file, watermark } = stream(rest)
  const r = memReader(file)
  const stepped = await foldAfterWatermark(sid, null, { path: '/s.jsonl', size: file.length }, watermark, { reader: r })
  const whole = file.subarray(watermark).toString('utf8')
  const done = whole.slice(0, whole.lastIndexOf('\n') + 1)
  const atOnce = foldSessionTail(done, watermark, { syntheticAnchor: true })
  if (whole.slice(whole.lastIndexOf('\n') + 1).trim()) { atOnce.sawTurnActivity = true; atOnce.turnEnded = false; delete atOnce.workStatus }
  return { stepped, atOnce, reads: r.reads }
}

describe('foldAfterWatermark: a step at a time, the answer of a fold at once', () => {
  it('an 8 MB stretch of delta lines: the event loop turns between its steps, and each step reads at most 512 KB', async () => {
    const lines: string[] = []
    let n = 0
    for (let i = 0; n < 8 * 1024 * 1024; i++) { const l = delta(i); lines.push(l); n += l.length + 1 }
    const rest = [...lines, said('The beds are weeded.'), result('The beds are weeded.'), idle()].map((l) => l + '\n').join('')
    const { file, watermark } = stream(rest)
    const r = memReader(file)
    let turns = 0
    let folding = true
    const tick = () => { if (!folding) return; turns++; setImmediate(tick) }
    setImmediate(tick)
    const out = await foldAfterWatermark(sid, null, { path: '/s.jsonl', size: file.length }, watermark, { reader: r })
    folding = false
    expect(typeof out).toBe('object')
    const steps = r.reads.length
    expect(steps, '8 MB in steps of 512 KB').toBeGreaterThanOrEqual(16)
    expect(Math.max(...r.reads)).toBeLessThanOrEqual(512 * 1024)
    // The reads resolve at once: without a yield the whole fold would run before a single turn.
    expect(turns, 'a loop turn between every two steps').toBeGreaterThanOrEqual(steps - 1)
    if (typeof out === 'object') expect(out.fold.turnEnded).toBe(true)
  })

  it('the same answer as a fold at once: a result, its idle, a helper still running, a character cut across a step', async () => {
    // A three-byte character placed across the first step's end.
    const filler = delta(0, pad(512 * 1024 - 200))
    const cut = delta(1, '☃'.repeat(400))
    const rest = [filler, cut, started('agent-a'), said('A helper waters the beans.'), result('A helper waters the beans.'), idle()].map((l) => l + '\n').join('')
    const { stepped, atOnce } = await both(rest)
    expect(stepped).toMatchObject({ fold: atOnce })
    if (typeof stepped === 'object') expect(stepped.fold.lastResult?.endOffset).toBe(atOnce.lastResult?.endOffset)
  })

  it('the same answer for a line still being written at the end, and for a torn first line', async () => {
    const open = await both([delta(0), said('Half way.')].map((l) => l + '\n').join('') + '{"type":"assistant","mess')
    expect(open.stepped).toMatchObject({ fold: open.atOnce })
    if (typeof open.stepped === 'object') expect(open.stepped.fold.sawTurnActivity).toBe(true)
    const { file, watermark } = stream([result('Done.'), idle()].map((l) => l + '\n').join(''))
    // A watermark two bytes into the next line: the torn part is dropped, as the fold at once drops it.
    const torn = await foldAfterWatermark(sid, null, { path: '/s.jsonl', size: file.length }, watermark + 2, { reader: memReader(file) })
    const whole = file.subarray(watermark + 2).toString('utf8')
    const atOnce = foldSessionTail(whole.slice(whole.indexOf('\n') + 1), watermark + 2 + whole.indexOf('\n') + 1, { syntheticAnchor: true })
    expect(torn).toMatchObject({ fold: atOnce })
  })

  it('nothing after the watermark: the no-result verdict a fold at once gives', async () => {
    const { stepped, atOnce } = await both(idle() + '\n')
    expect(stepped).toMatchObject({ fold: atOnce })
  })

  it('reads exactly the stretch the stat measured: a result written after the stat is not in it, and a cancel stops it between steps', async () => {
    const { file, watermark } = stream([delta(0), said('Still weeding.')].map((l) => l + '\n').join(''))
    const grown = Buffer.concat([file, Buffer.from([result('Weeded.'), idle()].map((l) => l + '\n').join(''))])
    const r = memReader(grown)
    const out = await foldAfterWatermark(sid, null, { path: '/s.jsonl', size: file.length }, watermark, { reader: r })
    expect(typeof out === 'object' && out.fold.lastResult, 'the result past the stat is not read').toBeNull()
    expect(r.reads.reduce((a, b) => a + b, 0)).toBe(file.length - watermark)
    const big = Buffer.concat([file, Buffer.alloc(2 * 1024 * 1024, delta(1) + '\n')])
    const cancel = new AbortController()
    const reads: number[] = []
    const stopping = { readRangeBytes: async (p: string, start: number, length: number) => { reads.push(length); cancel.abort(); return memReader(big).readRangeBytes(p, start, length) } }
    expect(await foldAfterWatermark(sid, null, { path: '/s.jsonl', size: big.length }, watermark, { reader: stopping, signal: cancel.signal })).toBe('fold-cancelled')
    expect(reads, 'one step, then it stops').toHaveLength(1)
  })
})
