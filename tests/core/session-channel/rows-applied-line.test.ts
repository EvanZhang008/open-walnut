/**
 * The leader's one line per rows send applied (src/core/session-channel/channel.ts rowsApplied):
 * "session channel: a host's rows were applied" { hostId, op, rows, parts, gone, ms }, between a
 * HostChannel and a leader's channel over an in-memory ordered link, for each shape of send: rows in
 * parts and their end, the one rows frame (a leader that reads no parts), and an end with no part
 * (a host with no rows). The line's rows are the rows the host sent, its parts the parts on the wire.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FactLog } from '../../../src/core/session-channel/fact-log.js'
import { HostChannel, ROWS_PART_BYTES, attachLeaderChannel, type ChannelCursor, type ChannelFrame, type ChannelLink } from '../../../src/core/session-channel/channel.js'
import type { SessionRecord } from '../../../src/core/types.js'

const MESSAGE = 'session channel: a host\'s rows were applied'

let dir = ''
const logs: FactLog[] = []
const cuts: Array<() => void> = []
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-applied-line-')) })
afterEach(async () => {
  for (const cut of cuts.splice(0)) cut()
  for (const l of logs.splice(0)) await l.close().catch(() => {})
  await fsp.rm(dir, { recursive: true, force: true })
})

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await tick(2) }
}

const rowOf = (sid: string, chars: number): SessionRecord => ({
  claudeSessionId: sid, taskId: 't', project: 'P', process_status: 'idle', mode: 'default', host: 'devbox', judge: 'host', appliedAppendSystemPrompt: 'p'.repeat(chars),
} as SessionRecord)
const rowsOf = (n: number, chars: number): SessionRecord[] => Array.from({ length: n }, (_, i) => rowOf(`s${i}`, chars))

/**
 * A host with `rows` and a leader's channel over one ordered link (each frame delivered in a later
 * microtask, as JSON text). The leader knew the host under another log, so the host sends its rows
 * first. `parts`: the leader reads rows parts (else the host sends the one rows frame).
 */
async function send(rows: SessionRecord[], parts: boolean) {
  const factLog = await FactLog.open({ dir, walnutId: 'w1', flushMs: 1, durable: false })
  logs.push(factLog)
  const host = new HostChannel({ log: factLog, walnutId: 'w1', hostId: 'devbox', ownRows: async () => rows })
  const said: Array<{ level: string; msg: string; data: Record<string, unknown> }> = []
  const wire: ChannelFrame[] = []
  let cursor: ChannelCursor | null = { logId: 'old-log', seq: 3 }
  let settled = 0
  let up = true
  let hostSide: ReturnType<HostChannel['attach']> | null = null
  let leaderSide: ReturnType<typeof attachLeaderChannel> | null = null
  const cut = () => { if (!up) return; up = false; hostSide?.onClose(); leaderSide?.onClose() }
  const deliver = (text: string) => {
    if (!up) return
    const f = JSON.parse(text) as ChannelFrame
    wire.push(f)
    queueMicrotask(() => { if (up) leaderSide!.onFrame(f) })
  }
  const toLeader: ChannelLink = { send: (f) => deliver(JSON.stringify(f)), sendText: deliver, close: cut }
  const toHost: ChannelLink = { send: (f) => { if (up) { const g = JSON.parse(JSON.stringify(f)) as ChannelFrame; queueMicrotask(() => { if (up) hostSide!.onFrame(g) }) } }, close: cut }
  leaderSide = attachLeaderChannel(toHost, {
    walnutId: 'w1', hostId: 'devbox', permit: () => ({ permitNumber: 0, epoch: 1 }), ackEveryMs: 1,
    loadCursor: async () => cursor,
    apply: async (_h, _recs, next) => { cursor = next },
    applyRows: async (_h, _rows, next) => { cursor = next; settled++ },
    ...(parts ? {
      applyRowsPart: async () => {},
      applyRowsEnd: async (_h: string, _named: ReadonlySet<string>, next: ChannelCursor) => { cursor = next; settled++ },
    } : {}),
    onLog: (level, msg, data) => { said.push({ level, msg, data: data ?? {} }) },
  })
  hostSide = host.attach(toLeader)
  cuts.push(cut)
  await until(() => settled === 1)
  await leaderSide.idle()
  return { lines: said.filter((s) => s.msg === MESSAGE), wire }
}

describe('the leader says each rows send it applied, once', () => {
  it('rows in parts and their end: one line, the rows the parts carried, the parts on the wire', async () => {
    // Rows over two parts' worth of bytes: the host cuts them into three parts or more.
    const rows = rowsOf(30, Math.ceil((ROWS_PART_BYTES * 2.5) / 30))
    const { lines, wire } = await send(rows, true)
    const partsSent = wire.filter((f) => f.op === 'rows-part').length
    expect(partsSent).toBeGreaterThanOrEqual(3)
    expect(wire.filter((f) => f.op === 'rows-end')).toHaveLength(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.level).toBe('info')
    expect(Object.keys(lines[0]!.data).sort()).toEqual(['gone', 'hostId', 'ms', 'op', 'parts', 'rows'])
    expect(lines[0]!.data).toMatchObject({ hostId: 'devbox', op: 'rows-end', rows: 30, parts: partsSent, gone: 0 })
    expect(lines[0]!.data.ms as number).toBeGreaterThanOrEqual(0)
  })

  it('the one rows frame, to a leader that reads no parts: one line with its rows and no part', async () => {
    const { lines, wire } = await send(rowsOf(12, 50), false)
    expect(wire.filter((f) => f.op === 'rows')).toHaveLength(1)
    expect(lines).toHaveLength(1)
    expect(Object.keys(lines[0]!.data).sort()).toEqual(['gone', 'hostId', 'ms', 'op', 'parts', 'rows'])
    expect(lines[0]!.data).toMatchObject({ hostId: 'devbox', op: 'rows', rows: 12, parts: 0, gone: 0 })
  })

  it('an end with no part, from a host with no rows: one line of 0 rows', async () => {
    const { lines, wire } = await send([], true)
    expect(wire.filter((f) => f.op === 'rows-part')).toHaveLength(0)
    expect(wire.filter((f) => f.op === 'rows-end')).toHaveLength(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.data).toMatchObject({ hostId: 'devbox', op: 'rows-end', rows: 0, parts: 0, gone: 0 })
  })
})
