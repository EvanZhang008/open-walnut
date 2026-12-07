/**
 * After a server restart, a person's line behind a foreground call is read as soon as it is in
 * steady state (person_line_backgrounds_tool). Before this, both halves were unknown after a
 * restart: the call that was already running (the attach reads only what the CLI writes next, so
 * its tool_use line was never read, and a read-on's caught-up line was skipped as history), and the
 * first lines written after the restart (counted only once the session had seen the process name
 * its lines, which an attach often had not). These tests pin each entry point that closes that gap:
 * one rule for what a stream line does to the open calls (observeCallLine, used by the live stream
 * and the attach's fold), the fold's openCalls, the read-on to the attach's cursor
 * (person-line-adopt.ts), the wait's adopt, and a line counted once the CLI names it queued.
 */
import { describe, expect, it } from 'vitest'
import {
  OpenCallFold, PERSON_LINE_GRACE_MS, PersonLineWait, TOOL_MIN_AGE_MS, LINE_FORGET_MS, type OpenCall,
} from '../../src/providers/person-line-wait.js'
import { CALL_GAP_MAX_BYTES, openCallsAtCursor, type CallGapReader } from '../../src/providers/person-line-adopt.js'
import { foldSessionTail } from '../../src/core/session-reconcile.js'

function rig(opts: { running?: boolean } = {}) {
  let now = 1_000_000
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = []
  const moved: string[] = []
  const registry = new Set<string>()
  const state = { running: opts.running ?? true }
  const wait = new PersonLineWait({
    now: () => now,
    setTimer: (fn, ms) => { const t = { at: now + ms, fn, live: true }; timers.push(t); return t },
    clearTimer: (t) => { (t as { live: boolean }).live = false },
    enabled: async () => true,
    turnRunning: () => state.running,
    lineAwaited: (uuid) => registry.has(uuid),
    background: async (id) => { moved.push(id); return true },
    log: () => {},
  })
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      now = Math.max(now, next.at)
      next.live = false
      next.fn()
      for (let i = 0; i < 5; i++) await Promise.resolve()
    }
    now = end
  }
  return { wait, moved, registry, state, advance, now: () => now }
}

const toolUse = (id: string, name: string, input: Record<string, unknown>, o: { msg?: string; parent?: string; ts?: string } = {}) => ({
  type: 'assistant', parent_tool_use_id: o.parent ?? null, ...(o.ts ? { timestamp: o.ts } : {}),
  message: { id: o.msg ?? 'msg-1', role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
})
const toolResult = (id: string, parent?: string) => ({
  type: 'user', parent_tool_use_id: parent ?? null,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
})
const text = (msg: string) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: msg, role: 'assistant', content: [{ type: 'text', text: 'hi' }] } })
const result = { type: 'result', subtype: 'success', is_error: false }
const init = { type: 'system', subtype: 'init', session_id: 's' }

describe('one rule for the open calls (observeCallLine through OpenCallFold)', () => {
  it('a main-lane foreground Bash or Agent call is open until its result', () => {
    const f = new OpenCallFold()
    f.observe(toolUse('tu-1', 'Bash', { command: 'make' }, { ts: '2026-12-06T00:00:00.000Z' }))
    expect(f.list()).toEqual([{ id: 'tu-1', tool: 'Bash', msgId: 'msg-1', startedAt: Date.parse('2026-12-06T00:00:00.000Z') }])
    f.observe(toolResult('tu-1'))
    expect(f.list()).toEqual([])
  })

  it('a subagent\'s own call, a background call and a tool the CLI cannot move are never open', () => {
    const f = new OpenCallFold()
    f.observe(toolUse('tu-inner', 'Bash', { command: 'curl x' }, { parent: 'tu-agent' }))
    f.observe(toolUse('tu-bg', 'Bash', { command: 'make', run_in_background: true }))
    f.observe(toolUse('tu-read', 'Read', { file_path: '/x' }))
    expect(f.list()).toEqual([])
  })

  it('a result, an init or the daemon\'s spawn line closes every call', () => {
    for (const end of [result, init, { type: 'system', subtype: 'walnut_process', walnutPid: 7 }]) {
      const f = new OpenCallFold()
      f.observe(toolUse('tu-1', 'Agent', { prompt: 'x' }))
      f.observe(end)
      expect(f.list()).toEqual([])
    }
  })

  it('a newer main-lane message means every call of the older one returned', () => {
    const f = new OpenCallFold()
    f.observe(toolUse('tu-a', 'Bash', { command: 'a' }, { msg: 'msg-a' }))
    f.observe(toolUse('tu-b', 'Bash', { command: 'b' }, { msg: 'msg-a' }))
    expect(f.list().map((c) => c.id)).toEqual(['tu-a', 'tu-b'])
    f.observe(text('msg-b'))
    expect(f.list()).toEqual([])
  })
})

describe('the attach\'s fold names the calls open at its end (SessionTailFold.openCalls)', () => {
  const lines = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n'
  const anchor = { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: 'build it' } }
  const marker = { type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: 'quick question' } }

  it('the running call, also when a line written behind it is the fold\'s last anchor', () => {
    expect(foldSessionTail(lines(anchor, toolUse('tu-build', 'Bash', { command: 'make' }))).openCalls?.map((c) => c.id)).toEqual(['tu-build'])
    // A person line written into the CLI behind the call is itself an anchor: the call before it still counts.
    expect(foldSessionTail(lines(anchor, toolUse('tu-build', 'Bash', { command: 'make' }), marker)).openCalls?.map((c) => c.id)).toEqual(['tu-build'])
  })

  it('says where the calls hold: the end of the last whole line it folded', () => {
    const content = lines(anchor, toolUse('tu-build', 'Bash', { command: 'make' }))
    expect(foldSessionTail(content, 1_000).openCallsAt).toBe(1_000 + Buffer.byteLength(content))
  })

  it('none once the call returned, the turn ended, or for a subagent\'s call', () => {
    expect(foldSessionTail(lines(anchor, toolUse('tu-1', 'Bash', { command: 'ls' }), toolResult('tu-1'))).openCalls).toBeUndefined()
    expect(foldSessionTail(lines(anchor, toolUse('tu-1', 'Bash', { command: 'ls' }), result)).openCalls).toBeUndefined()
    expect(foldSessionTail(lines(anchor, toolUse('tu-1', 'Bash', { command: 'ls' }, { parent: 'tu-agent' }))).openCalls).toBeUndefined()
  })
})

describe('read on to the attach\'s cursor (openCallsAtCursor)', () => {
  const calls: OpenCall[] = [{ id: 'tu-build', tool: 'Bash', msgId: 'msg-1' }]
  const reader = (gap: string, o: { epoch?: string; size?: number; hang?: boolean } = {}) => {
    let reads = 0
    let stats = 0
    const r: CallGapReader = {
      stat: async () => { stats++; return { path: '/s.jsonl', size: o.size ?? 100 + Buffer.byteLength(gap), ...(o.epoch ? { epoch: o.epoch } : {}) } },
      read: async (_p, start, length) => {
        reads++
        if (o.hang) await new Promise(() => {})
        // The read on starts where the fold's last whole line ended, never at the size it reported.
        expect(start).toBe(100)
        return { buf: Buffer.from(gap).subarray(0, length) }
      },
    }
    return { r, reads: () => reads, stats: () => stats }
  }
  // The fold read 130 bytes, but its last 30 were a partial line it did not fold.
  const tail = { fold: { openCalls: calls, openCallsAt: 100 }, fileSize: 130, streamEpoch: 'e1' }

  it('a fold that ended at the cursor is the answer, once the file is still the one it read', async () => {
    const same = reader('', { epoch: 'e1' })
    expect(await openCallsAtCursor(tail, 100, () => same.r)).toEqual(calls)
    expect(same.reads()).toBe(0)
    expect(await openCallsAtCursor(tail, 100, () => reader('', { epoch: 'e2' }).r)).toBeNull()
    const noEpoch = reader('')
    expect(await openCallsAtCursor({ ...tail, streamEpoch: undefined }, 100, () => noEpoch.r)).toEqual(calls)
    expect(noEpoch.stats()).toBe(0)
  })

  it('a cursor short of a fold read before the attach is another file: nothing; a late fold past the cursor is the answer', async () => {
    expect(await openCallsAtCursor(tail, 90, () => reader('', { epoch: 'e1' }).r)).toBeNull()
    expect(await openCallsAtCursor(tail, 90, () => reader('', { epoch: 'e1' }).r, { late: true })).toEqual(calls)
    expect(await openCallsAtCursor({ ...tail, fold: { openCalls: calls } }, 100, () => reader('').r)).toBeNull()
  })

  it('the lines between the fold and the cursor are folded on top: a subagent\'s lines keep the call, its result or a turn end does not', async () => {
    const keep = JSON.stringify(toolUse('tu-inner', 'Bash', { command: 'x' }, { parent: 'tu-build' })) + '\n'
    expect(await openCallsAtCursor(tail, 100 + keep.length, () => reader(keep, { epoch: 'e1' }).r)).toEqual(calls)
    const back = JSON.stringify(toolResult('tu-build')) + '\n'
    expect(await openCallsAtCursor(tail, 100 + back.length, () => reader(back, { epoch: 'e1' }).r)).toEqual([])
    const end = JSON.stringify(result) + '\n'
    expect(await openCallsAtCursor(tail, 100 + end.length, () => reader(end, { epoch: 'e1' }).r)).toEqual([])
  })

  it('cannot be told: another file, a stretch that starts inside a line, too long, or past its deadline', async () => {
    const keep = JSON.stringify(text('msg-1')) + '\n'
    expect(await openCallsAtCursor(tail, 100 + keep.length, () => reader(keep, { epoch: 'e2' }).r)).toBeNull()
    expect(await openCallsAtCursor(tail, 100 + keep.length - 3, () => reader(keep.slice(3), { epoch: 'e1' }).r)).toBeNull()
    expect(await openCallsAtCursor(tail, 100 + CALL_GAP_MAX_BYTES + 1, () => reader(keep).r)).toBeNull()
    expect(await openCallsAtCursor(tail, 100 + keep.length, () => reader(keep, { epoch: 'e1', hang: true }).r, { deadlineMs: 20 })).toBeNull()
  })
})

describe('PersonLineWait after a restart', () => {
  it('an adopted call is moved for a line written after the attach, from the time its line carries', async () => {
    const r = rig()
    const turn = r.wait.turn
    expect(r.wait.adopt([{ id: 'tu-build', tool: 'Bash', msgId: 'msg-1', startedAt: r.now() - 60_000 }], turn)).toEqual(['tu-build'])
    r.registry.add('line-1')
    r.wait.lineWritten('line-1')
    await r.advance(PERSON_LINE_GRACE_MS)
    expect(r.moved).toEqual(['tu-build'])
  })

  it('a call with no time of its own counts from its adoption', async () => {
    const r = rig()
    r.registry.add('line-1')
    r.wait.lineWritten('line-1')
    await r.advance(30_000)
    r.wait.adopt([{ id: 'tu-build', tool: 'Bash' }], r.wait.turn)
    await r.advance(TOOL_MIN_AGE_MS - 1)
    expect(r.moved).toEqual([])
    await r.advance(1)
    expect(r.moved).toEqual(['tu-build'])
  })

  it('never adopts a call that returned, a turn that ended, or a call of an older message, while the attach read', async () => {
    const r = rig()
    const turn = r.wait.turn
    r.wait.observe(toolResult('tu-done'))
    expect(r.wait.adopt([{ id: 'tu-done', tool: 'Bash' }], turn)).toEqual([])
    r.wait.observe(text('msg-new'))
    expect(r.wait.adopt([{ id: 'tu-old', tool: 'Bash', msgId: 'msg-old' }], turn)).toEqual([])
    r.wait.observe(result)
    expect(r.wait.adopt([{ id: 'tu-any', tool: 'Bash', msgId: 'msg-new' }], turn)).toEqual([])
    r.registry.add('line-1')
    r.wait.lineWritten('line-1')
    await r.advance(10 * 60_000)
    expect(r.moved).toEqual([])
  })

  it('a call read again after it returned is never opened again', async () => {
    const r = rig()
    r.wait.observe(toolUse('tu-1', 'Bash', { command: 'make' }))
    r.wait.observe(toolResult('tu-1'))
    r.wait.observe(toolUse('tu-1', 'Bash', { command: 'make' }))
    expect(r.wait.snapshot().calls).toEqual([])
  })

  it('a line written before the CLI was seen naming its lines counts from its write once the CLI names it queued', async () => {
    const r = rig()
    r.wait.observe(toolUse('tu-build', 'Bash', { command: 'make' }))
    r.wait.lineBehindTurn('line-1')
    await r.advance(PERSON_LINE_GRACE_MS * 2)
    // Not counted yet: the CLI may not report its queue at all.
    expect(r.moved).toEqual([])
    expect(r.wait.snapshot().lines).toBe(0)
    // Named queued: it has waited since its write, so the move is due now. Not in the line
    // registry (written untracked): the CLI's own word holds it until it names it again.
    r.wait.lineQueued('line-1')
    await r.advance(0)
    expect(r.moved).toEqual(['tu-build'])
  })

  it('a line kept that way and then read moves nothing, and one never named lets go', async () => {
    const r = rig()
    r.wait.observe(toolUse('tu-build', 'Bash', { command: 'make' }))
    r.wait.lineBehindTurn('line-read')
    r.wait.lineQueued('line-read')
    r.wait.lineSettled('line-read')
    r.wait.lineBehindTurn('line-never')
    await r.advance(LINE_FORGET_MS + 1)
    r.wait.lineQueued('line-never')
    await r.advance(60_000)
    expect(r.moved).toEqual([])
  })

  it('a line written again after a restart waits since its first write, never since a time to come', async () => {
    const r = rig()
    r.wait.observe(toolUse('tu-build', 'Bash', { command: 'make' }))
    r.registry.add('line-1')
    r.wait.lineWritten('line-1')
    r.wait.lineQueued('line-1', r.now() - PERSON_LINE_GRACE_MS)
    await r.advance(TOOL_MIN_AGE_MS)
    expect(r.moved).toEqual(['tu-build'])
    const s = rig()
    s.wait.observe(toolUse('tu-build', 'Bash', { command: 'make' }))
    s.registry.add('line-2')
    s.wait.lineWritten('line-2')
    s.wait.lineQueued('line-2', s.now() + 60_000)
    await s.advance(PERSON_LINE_GRACE_MS - 1)
    expect(s.moved).toEqual([])
    await s.advance(1)
    expect(s.moved).toEqual(['tu-build'])
  })

  it('a turn that is not running when the move is due asks nothing; its next turn start arms it again', async () => {
    const r = rig({ running: false })
    r.registry.add('line-1')
    r.wait.lineWritten('line-1')
    r.wait.observe(toolUse('tu-build', 'Bash', { command: 'make' }))
    await r.advance(PERSON_LINE_GRACE_MS)
    expect(r.moved).toEqual([])
    r.state.running = true
    // The turn's next edge (another call of the same message opened) arms the due move again.
    r.wait.observe(toolUse('tu-next', 'Bash', { command: 'make test' }, { msg: 'msg-1' }))
    await r.advance(0)
    expect(r.moved).toEqual(['tu-build'])
  })
})
