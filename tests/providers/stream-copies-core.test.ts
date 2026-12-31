/**
 * The second look of stream compaction (src/providers/stream-copies-core.ts): a rested stream loses the
 * messages its transcript holds word for word, and nothing else. Pins what must stay: a message with no
 * copy or another content, what a person or Walnut sent, whatever the fold reads, the end of the file,
 * and an unfinished turn; and that counting changes no stream file.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createStreamCopies } from '../../src/providers/stream-copies-core.js'
import { createStreamCompact, type StreamCompactPrepared } from '../../src/providers/stream-compact-core.js'
import { foldLine, initialFoldState } from '../../src/providers/daemon-fold.js'

const L = (o: unknown) => JSON.stringify(o) + '\n'
interface Msg { type: 'user' | 'assistant'; uuid: string; content: unknown; result?: unknown; more?: Record<string, unknown> }
const inStream = (m: Msg) => L({ type: m.type, message: { role: m.type, content: m.content }, parent_tool_use_id: null, session_id: 's', uuid: m.uuid, ...(m.result !== undefined ? { tool_use_result: m.result } : {}), ...m.more })
const inTranscript = (m: Msg) => L({ parentUuid: null, isSidechain: false, type: m.type, message: { role: m.type, content: m.content }, uuid: m.uuid, ...(m.result !== undefined ? { toolUseResult: m.result } : {}) })
const says = (uuid: string, text: string): Msg => ({ type: 'assistant', uuid, content: [{ type: 'text', text }] })
const toolResult = (uuid: string, text: string, result: unknown = { stdout: text }): Msg => ({ type: 'user', uuid, content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: text }], result })
const init = L({ type: 'system', subtype: 'init', session_id: 's' })
const result = (n: number) => L({ duration_api_ms: 10, type: 'result', subtype: 'success', is_error: false, num_turns: n })
const idle = L({ type: 'system', subtype: 'session_state_changed', state: 'idle' })

let dir = ''
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stream-copies-'))) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const copiesOf = (chunkBytes?: number, maxLineBytes = 1024 * 1024) => createStreamCopies({ fs, createHash, maxLineBytes, chunkBytes, foldLine, initialFoldState: () => initialFoldState(0) })
const compactOf = (minBytes = 0) => createStreamCompact({ fs, now: () => 1000, pid: process.pid, minBytes, reserveBytes: 0, maxLineBytes: 1024 * 1024 })
const write = (name: string, text: string) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f }
const line = (m: Msg) => Buffer.from(inStream(m).slice(0, -1))
type Copies = ReturnType<typeof copiesOf>
/** The judgement of one line on its own, as the first of a file. */
const isCopy = (c: Copies, l: Buffer, held: ReadonlyMap<string, string>) => c.judgeOf(held).judge(l)
function fold(text: string) {
  let state = initialFoldState(0)
  let v = 0
  for (const l of text.split('\n').slice(0, -1)) { v += Buffer.byteLength(l) + 1; if (l.trim()) state = foldLine(state, l, v) }
  return { ...state, v: 0, lastResult: state.lastResult && { ...state.lastResult, endOffset: 0 } }
}

describe('which stream lines are copies', () => {
  it.each([undefined, 5])('a message of the transcript with the same content and tool result, and no other (chunk %s)', async (chunk) => {
    const c = copiesOf(chunk)
    const said = says('a1', 'caf\u00e9 \u4e2d')
    const ran = toolResult('u1', 'out')
    const held = (await c.readTranscripts([write('t.jsonl', inTranscript(said) + inTranscript(ran) + L({ type: 'summary' }))]))!
    expect(isCopy(c, line(said), held)).toBe(true)
    expect(isCopy(c, line(ran), held)).toBe(true)
    expect(isCopy(c, line(says('a1', 'other words')), held)).toBe(false)
    expect(isCopy(c, line(says('a2', 'caf\u00e9 \u4e2d')), held)).toBe(false)
    expect(isCopy(c, line(toolResult('u1', 'out', { stdout: 'longer than the transcript kept' })), held)).toBe(false)
  })

  it('never what a person or Walnut sent, nor a line the fold or the task state reads', async () => {
    const c = copiesOf()
    const kept: Msg[] = [
      { type: 'user', uuid: 'k1', content: 'typed' },
      { type: 'user', uuid: 'k2', content: [{ type: 'text', text: 'typed' }] },
      { type: 'user', uuid: 'k3', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }, { type: 'text', text: 'typed' }] },
      { type: 'user', uuid: 'k4', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }], more: { subtype: 'walnut-injected' } },
      { type: 'user', uuid: 'k5', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }], more: { isSynthetic: true } },
      { type: 'user', uuid: 'k6', content: [] },
      toolResult('k7', 'ok', { scheduledFor: 5 }),
      { type: 'assistant', uuid: 'k8', content: [{ type: 'tool_use', id: 'c', name: 'CronCreate', input: {} }] },
      { type: 'assistant', uuid: 'k9', content: [{ type: 'tool_use', id: 'c', name: 'TeamCreate', input: {} }] },
      says('k11', 'the word "task_id" is in it'),
      { ...says('k10', 'x'), more: { local_command_outcome: { kind: 'failed' } } },
    ]
    const held = (await c.readTranscripts([write('t.jsonl', kept.map(inTranscript).join(''))]))!
    expect(held.size).toBe(kept.length)
    expect(kept.filter((m) => isCopy(c, line(m), held)).map((m) => m.uuid)).toEqual([])
    expect(isCopy(c, Buffer.from(result(1).slice(0, -1)), held)).toBe(false)
    expect(isCopy(c, Buffer.from('{"type":"assistant","uuid":"k'), held)).toBe(false)
  })

  it.each([
    ['a one-shot reminder, whose confirmation names no tool', { id: 'job-1', recurring: false }, undefined],
    ['a create that was refused', undefined, true],
  ])('the lines that arm a cron job stay: %s', async (_, made, isError) => {
    const c = copiesOf()
    const lines: Msg[] = [
      { type: 'assistant', uuid: 'c1', content: [{ type: 'tool_use', id: 'tu-c', name: 'CronCreate', input: { cron: '7 9 1 1 *' } }] },
      { type: 'user', uuid: 'c2', content: [{ type: 'tool_result', tool_use_id: 'tu-c', content: 'It will fire once then auto-delete', ...(isError ? { is_error: true } : {}) }], result: made ?? 'refused' },
      says('c3', 'done'),
    ]
    const held = (await c.readTranscripts([write('t.jsonl', lines.map(inTranscript).join(''))]))!
    const judge = c.judgeOf(held)
    expect(lines.map((m) => judge.judge(line(m)))).toEqual([false, false, true])
  })

  it('a message line over the length it looks at stays, and is counted', async () => {
    const c = copiesOf(undefined, 8 * 1024 * 1024)
    const long = says('l1', 'x'.repeat(1024 * 1024))
    const judge = c.judgeOf((await c.readTranscripts([write('t.jsonl', inTranscript(long))]))!)
    expect(judge.judge(line(long))).toBe(false)
    expect(judge.longBytes()).toBe(line(long).length)
  })

  it('proves nothing by a transcript it could not read whole, nor by a last line still being written', async () => {
    const c = copiesOf(16, 64)
    expect(await c.readTranscripts([path.join(dir, 'absent.jsonl')])).toBeNull()
    expect(await c.readTranscripts([write('long.jsonl', inTranscript(says('a', 'x'.repeat(500))))])).toBeNull()
    expect((await copiesOf().readTranscripts([write('open.jsonl', inTranscript(says('a', 'x')).slice(0, -1))]))!.size).toBe(0)
  })

  it('reads the subagents\' transcripts beside the session\'s', async () => {
    const own = write('p/s.jsonl', inTranscript(says('a', 'x')))
    const sub = write('p/s/subagents/agent-1.jsonl', inTranscript(says('b', 'y')))
    write('p/s/subagents/agent-1.meta.json', '{}')
    expect(await copiesOf().filesOf(own)).toEqual([own, sub])
    expect(await copiesOf().filesOf(path.join(dir, 'p/none.jsonl'))).toEqual([path.join(dir, 'p/none.jsonl')])
  })
})

describe('the transcript, asked again before the stream gives up its copies', () => {
  it.each<[string, boolean, (file: string) => void]>([
    ['untouched', true, () => {}],
    ['longer by a new message', true, (f) => fs.appendFileSync(f, inTranscript(says('b', 'more')))],
    ['gone', false, (f) => fs.rmSync(f)],
    ['cut shorter', false, (f) => fs.truncateSync(f, 10)],
    ['another file under its name', false, (f) => { fs.copyFileSync(f, `${f}.new`); fs.renameSync(`${f}.new`, f) }],
  ])('%s: still held %s', async (_name, held, change) => {
    const own = write('s.jsonl', inTranscript(says('a', 'x'))), sub = write('s/subagents/agent-1.jsonl', inTranscript(says('c', 'y')))
    const record = await copiesOf().recordOf([own, sub])
    expect(record.bytes).toBe(fs.statSync(own).size + fs.statSync(sub).size)
    change(sub)
    expect(record.stillHeld()).toBe(held)
  })

  it('one that was not there to begin with holds nothing', async () => {
    expect((await copiesOf().recordOf([path.join(dir, 'absent.jsonl')])).stillHeld()).toBe(false)
  })
})

describe('a stream file without its copies', () => {
  /** Two finished turns, one message with no copy, then an unfinished third turn. */
  async function sample() {
    const typed: Msg = { type: 'user', uuid: 'typed', content: 'go' }
    const big = toolResult('u1', 'z'.repeat(300))
    const turn1 = [init, inStream(typed), inStream(says('a1', 'one')), inStream(big), inStream(says('lost', 'never reached the transcript')), result(1), idle]
    const turn2 = [inStream({ ...typed, uuid: 'typed2' }), inStream(says('a2', 'two')), result(2), idle]
    const turn3 = [inStream({ ...typed, uuid: 'typed3' }), inStream(says('a3', 'three'))]
    const c = copiesOf()
    const held = (await c.readTranscripts([write('t.jsonl', [typed, says('a1', 'one'), big, says('a2', 'two'), says('a3', 'three')].map(inTranscript).join(''))]))!
    return { turn1, turn2, turn3, text: [...turn1, ...turn2, ...turn3].join(''), judge: () => c.judgeOf(held).judge }
  }

  it('drops the finished turns\' copies, keeps the rest in order, and folds to the same state', async () => {
    const s = await sample()
    const file = write('s.jsonl', s.text)
    const sc = compactOf()
    const prepared = await sc.compact(file, { copies: { judge: s.judge(), keepTailBytes: 0 } }) as StreamCompactPrepared
    const expected = [s.turn1[0], s.turn1[1], ...s.turn1.slice(4), s.turn2[0], ...s.turn2.slice(2), ...s.turn3].join('')
    const after = fs.readFileSync(prepared.tmpPath, 'utf8')
    expect(after).toBe(expected)
    expect(prepared.copyBytes).toBe(Buffer.byteLength(s.text) - Buffer.byteLength(expected))
    expect(prepared.droppedBytes).toBe(prepared.copyBytes)
    expect(fold(after)).toEqual(fold(s.text))
    expect(sc.commit(file, prepared)).toBe(true)
    expect(sc.copiesDue(file, fs.statSync(file), false)).toBe(false)
  })

  it('leaves the last bytes of the file whole', async () => {
    const s = await sample()
    const file = write('s.jsonl', s.text)
    const tail = [...s.turn1.slice(3), ...s.turn2, ...s.turn3].join('')
    const prepared = await compactOf().compact(file, { copies: { judge: s.judge(), keepTailBytes: Buffer.byteLength(tail) } }) as StreamCompactPrepared
    expect(fs.readFileSync(prepared.tmpPath, 'utf8')).toBe(s.turn1[0]! + s.turn1[1]! + tail)
  })

  it('counting names the bytes on the mark, copies nothing, and keeps the epoch an earlier compaction named', async () => {
    const s = await sample()
    const delta = L({ type: 'stream_event', event: { d: 'x'.repeat(50) } })
    const file = write('s.jsonl', delta + s.text)
    const sc = compactOf()
    expect(sc.copiesDue(file, fs.statSync(file), true)).toBe(false) // the compaction looks first
    const first = await sc.compact(file) as StreamCompactPrepared
    expect(sc.commit(file, first)).toBe(true)
    const st = fs.statSync(file)
    const from = sc.rewrittenFrom(file, st)
    expect(from).toBeTruthy()
    expect(sc.copiesDue(file, st, true)).toBe(true)
    const counted = await sc.compact(file, { copies: { judge: s.judge(), keepTailBytes: 0, countOnly: true } })
    const bytes = [s.turn1[2], s.turn1[3], s.turn2[1]].reduce((n, l) => n + Buffer.byteLength(l!), 0)
    expect(counted).toEqual({ skipped: 'counted', copyBytes: bytes })
    expect(fs.readdirSync(dir).filter((f) => f.includes('compact-tmp'))).toEqual([])
    expect(fs.statSync(file).ino).toBe(st.ino)
    expect(sc.rewrittenFrom(file, st)).toBe(from)
    expect(sc.copyBytesCounted(file, st)).toBe(bytes)
    // The size the compaction grows from is its own: a count moves it no further.
    const mark = () => JSON.parse(fs.readFileSync(`${file}.compact`, 'utf8')) as { size: number; copiesSize: number }
    expect(mark()).toMatchObject({ size: st.size, copiesSize: st.size })
    // Counted once; dropping is still due.
    expect(sc.copiesDue(file, st, true)).toBe(false)
    expect(sc.copiesDue(file, st, false)).toBe(true)
    // Swapped a second time with no turn between: the file names both it replaced.
    const second = await sc.compact(file, { copies: { judge: s.judge(), keepTailBytes: 0 } }) as StreamCompactPrepared
    expect(sc.commit(file, second)).toBe(true)
    const last = fs.statSync(file)
    expect(sc.rewrittenFrom(file, last)).toBe(`${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}`)
    expect(sc.rewrittenEarlier(file, last)).toEqual([from])
    fs.appendFileSync(file, result(3))
    expect(sc.rewrittenEarlier(file, fs.statSync(file))).toEqual([])
  })

  it('a count of a file that grew since its compaction leaves the size the next compaction is due from', async () => {
    const s = await sample()
    const file = write('s.jsonl', L({ type: 'stream_event', event: { d: 'x'.repeat(50) } }) + s.text)
    const sc = compactOf()
    sc.commit(file, await sc.compact(file) as StreamCompactPrepared)
    const was = fs.statSync(file).size
    fs.appendFileSync(file, result(3))
    await sc.compact(file, { copies: { judge: s.judge(), keepTailBytes: 0, countOnly: true } })
    expect(JSON.parse(fs.readFileSync(`${file}.compact`, 'utf8'))).toMatchObject({ size: was, copiesSize: fs.statSync(file).size })
  })
})
