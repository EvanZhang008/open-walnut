/**
 * Every call the bad-arguments alarm counts can be found by session, op, code and host.
 *
 * 2026-12-08, 22:15 UTC: a subagent's shell loop made 16 skill_read calls the gateway refused for
 * their arguments; skill_read rang "Agents often call a tool wrong" at 80 %, and `usage_watch
 * errors` by session or by code found none of them: only the session hook kept failed calls, and it
 * reads one result per Bash line, none of a loop whose output went to a file. The gateway refuses
 * every such call itself, so it keeps each one by its caller (usage-watch/gateway-record.ts); the
 * hook reading the same refusal afterwards is told once (record.ts toldTwiceFamily).
 *
 * The invariant pinned here: the bad-argument calls the alarm counts (the op's hourly badArgs) are
 * as many as the rows `errors` lists for them, up to 100 a minute from the gateway.
 *
 * 2026-12-26, 16:25 UTC: a practice run of a prompt, its session taken out of its environment, called
 * thread_create 49 times for a made-up task. 25 of those were refused for having no task of their
 * own, and "Agents often call a tool wrong" rang at 43.9%, though sessions had made 8 calls, one of
 * them refused. So the share is of the calls sessions made; the rest is counted apart.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeUsageWatchStore, readEvents, readHours, readToolErrors, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { emptyAgg, mergeAgg, sessionCalls, type Agg } from '../../../src/core/usage-watch/agg.js'
import { callerLine, judgeTarget } from '../../../src/core/usage-watch/watches.js'
import { BAD_ARGS_CODE, NO_SESSION_BAD_ARGS, badArgShareSince, _resetUsageRecorderForTesting, flushUsage, recordToolError } from '../../../src/core/usage-watch/record.js'
import { NO_SESSION_SID, badArgsKeptSettled, recordGatewayCall } from '../../../src/core/usage-watch/gateway-record.js'
import { alarmLine } from '../../../src/core/usage-watch/runtime.js'
import { runUsageWatchAction, type ActionContext } from '../../../src/core/usage-watch/actions.js'
import { USAGE_ALARMS } from '../../../src/core/health-monitor/usage-alarms.js'
import { setGaugeSink } from '../../../src/core/health-monitor/gauges.js'
import { toolErrorsReport } from '../../../src/core/usage-watch/tool-errors.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'

let dir: string
const SID = 'ab0304cd-0000-4ebb-b45f-05ed25fdefb9'
const TASK = 'mtaskaaa-0001'

const deps = (): CapabilityRouterDeps => ({ throttle: new PeerThrottle(), cloudMode: false, taskOfCaller: async (sid) => (sid === SID ? TASK : undefined) })
/** The rows are written after the caller's task is looked up: wait for those writes. */
const settle = badArgsKeptSettled

async function badCall(sid: string, host: string, client: 'cli' | 'mcp' = 'cli'): Promise<void> {
  const r = await handleGatewayCapability('tools.call', sid, { name: 'skill_read', args: { dirName: 'walnut', offset: 0, lmt: 12_000 }, client }, host, deps())
  expect(r.ok).toBe(false)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-args-by-session-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('a call refused for its arguments is kept by its caller', () => {
  it('every refused call of a loop is a row with its session, task, host and code, as many as the alarm counts', async () => {
    for (let i = 0; i < 16; i++) await badCall(SID, 'clouddev')
    await settle()
    flushUsage()
    const counted = readHours(0, { kind: 'op', name: 'skill_read' }).reduce((n, h) => n + h.agg.badArgs, 0)
    const rows = readToolErrors({ since: 0 }).filter((r) => r.op === 'skill_read')
    expect(counted).toBe(16)
    expect(rows).toHaveLength(counted)
    for (const r of rows) expect({ sid: r.sid, taskId: r.taskId, host: r.host, code: r.code, client: r.client }).toEqual({ sid: SID, taskId: TASK, host: 'clouddev', code: BAD_ARGS_CODE, client: 'cli' })
    // What the VP asked and got none of: errors by session and by code name them.
    const bySession = toolErrorsReport({ range: '24h', by: 'session', op: 'skill_read' })
    expect(bySession.rows.map((r) => [r.key, r.errors])).toEqual([[SID, 16]])
    const byCode = toolErrorsReport({ range: '24h', by: 'code', op: 'skill_read' })
    expect(byCode.rows.map((r) => [r.key, r.errors])).toEqual([[BAD_ARGS_CODE, 16]])
  })

  it('a call no session made is kept under no-session, by its host; the Mac\'s own daemon is local', async () => {
    await badCall('', 'devbox')
    await badCall(SID, '__local__', 'mcp')
    await settle()
    flushUsage()
    const rows = readToolErrors({ since: 0 }).map((r) => [r.sid, r.host, r.client]).sort()
    expect(rows).toEqual([[NO_SESSION_SID, 'devbox', 'cli'], [SID, 'local', 'mcp']].sort())
  })

  it('the session hook reading the same refusal afterwards is told once; a refusal only it saw still counts', async () => {
    await badCall(SID, 'clouddev')
    await settle()
    // The agent read its CLI's failure JSON (code invalid_arguments) for the call the gateway kept.
    expect(recordToolError({ sid: SID, taskId: TASK, host: 'clouddev', op: 'skill_read', client: 'cli', code: 'invalid_arguments' }, 'hook')).toBe(false)
    // A second refusal the hook read with no gateway row to match is its own.
    expect(recordToolError({ sid: SID, taskId: TASK, host: 'clouddev', op: 'skill_read', client: 'mcp', code: BAD_ARGS_CODE }, 'hook')).toBe(true)
    // Claude Code refusing the input before it was sent is not the gateway's refusal: never matched.
    expect(recordToolError({ sid: SID, host: 'clouddev', op: 'skill_read', client: 'mcp', code: 'client_bad_args' }, 'hook')).toBe(true)
    flushUsage()
    expect(readToolErrors({ since: 0 }).map((r) => r.code).sort()).toEqual([BAD_ARGS_CODE, BAD_ARGS_CODE, 'client_bad_args'])
  })

  it('an API refusal of the arguments keeps its own code, and the hook reading it is told once', async () => {
    const who = { sid: SID, host: 'clouddev', taskOf: async () => TASK }
    recordGatewayCall('task_update', 'mcp', { ok: false, message: 'Walnut API error (missing_field): phase', status: 400, code: 'missing_field' }, 3, false, false, who)
    await settle()
    expect(recordToolError({ sid: SID, taskId: TASK, host: 'clouddev', op: 'task_update', client: 'mcp', code: 'missing_field' }, 'hook')).toBe(false)
    flushUsage()
    expect(readToolErrors({ since: 0 }).map((r) => [r.op, r.code])).toEqual([['task_update', 'missing_field']])
  })

  it('a flood from one script lists at most 100 a minute and leaves room for other failures; the tool still counts them all', async () => {
    const who = { host: 'devbox' }
    for (let i = 0; i < 300; i++) recordGatewayCall('skill_read', 'cli', { ok: false, message: 'Invalid arguments for skill_read: x', invalidArgs: true }, 1, false, false, who)
    await settle()
    expect(recordToolError({ sid: SID, host: 'clouddev', op: 'task_get', client: 'mcp', code: 'hub_timeout' }, 'hook')).toBe(true)
    flushUsage()
    const rows = readToolErrors({ since: 0 })
    expect(rows.filter((r) => r.op === 'skill_read')).toHaveLength(100)
    expect(rows.some((r) => r.code === 'hub_timeout')).toBe(true)
    expect(readHours(0, { kind: 'op', name: 'skill_read' }).reduce((n, h) => n + h.agg.badArgs, 0)).toBe(300)
  })
})

describe('how agents use a tool is read from the calls sessions made', () => {
  const REFUSED = { ok: false, message: 'No task of your own: pass task.', status: 400, code: 'bad_input' }
  const ALARM = USAGE_ALARMS.find((d) => d.id === 'usage.bad_args')!
  const agent = { sid: SID, host: 'clouddev', taskOf: async () => TASK }
  const calls = (n: number, r: Parameters<typeof recordGatewayCall>[2], who: Parameters<typeof recordGatewayCall>[6]) => {
    for (let i = 0; i < n; i++) recordGatewayCall('thread_create', 'cli', r, 3, false, false, who)
  }
  /** The share the alarm reads for `op`: null when none is reported. */
  const shareOf = (op: string): number | null => {
    const seen = new Map<string, number | null>()
    setGaugeSink((k, v) => { seen.set(k, v) })
    try { flushUsage() } finally { setGaugeSink(null) }
    return seen.get(`usage.op.bad_args_pct{op=${op}}`) ?? null
  }
  const report = async (target?: string) => await runUsageWatchAction({ action: 'report', range: '24h', ...(target ? { target } : {}) }, {} as ActionContext) as { rows: Array<Record<string, unknown>>; caller_side?: Array<Record<string, unknown>> }

  it('the day that rang: 25 of 49 calls with no session refused, 1 of 8 by sessions, reports no share', async () => {
    calls(25, REFUSED, { host: 'clouddev' })
    calls(24, { ok: false, message: 'Task not found', status: 404, code: 'not_found' }, { host: 'clouddev' })
    calls(1, REFUSED, agent)
    calls(1, { ok: false, message: 'which kind', status: 409, code: 'user_kind' }, agent)
    calls(6, { ok: true, result: { id: 'th-1' } }, agent)
    await settle()
    expect(shareOf('thread_create')).toBeNull()
    const [row] = (await report('op:thread_create')).rows
    // Nothing is lost: every call is in the row, the ones with no session named beside it.
    expect(row).toMatchObject({ calls: 57, bad_args: 26, refused: 25, caller_side: 2, no_session: { calls: 49, bad_args: 25, refused: 24 } })
    expect((await report()).caller_side).toEqual([{ name: 'thread_create', calls: 8, bad_args: 1, refused: 1, pct: 25 }])
    expect(readEvents({ since: 0, kind: 'op', name: 'thread_create', problems: [NO_SESSION_BAD_ARGS] })).toHaveLength(25)
    // A watch's verdict says the sessions' part, and names no code only a script met.
    const verdict = judgeTarget('op:thread_create', {}, Date.now() - 3_600_000, Date.now() + 1)
    expect(verdict.callerSide).toMatchObject({ calls: 2, badArgs: 1, refused: 1, pct: 25, of: 8 })
    expect(verdict.callerSide!.newCodes).not.toContain('not_found')
    expect(callerLine(verdict)).toContain('1 with bad arguments, 1 refused by design, 25% of the 8 uses by sessions')
  })

  it('agents that do call it wrong still ring, at their own share, and the note names their codes alone', async () => {
    for (const sid of [SID, 'b', 'c', 'd']) calls(3, { ...REFUSED, code: 'missing_title' }, { ...agent, sid })
    calls(8, { ok: true, result: { id: 'th-1' } }, agent)
    calls(200, { ok: true, result: { id: 'th-1' } }, { host: 'clouddev' })
    calls(30, REFUSED, { host: 'clouddev' })
    await settle()
    // Of all 250 calls it would read 16.8%, under the alarm's line: a busy script hid the agents.
    expect(shareOf('thread_create')).toBe(60)
    expect(ALARM.threshold).toBeLessThanOrEqual(60)
    const line = alarmLine({ def: ALARM, inst: { id: 'usage.bad_args{x}', defId: 'usage.bad_args', value: 60 } as never }, { kind: 'op', name: 'thread_create' })
    expect(line).toContain('missing_title')
    expect(line).not.toContain('bad_input')
  })

  // Fourteen days of real alarms, by their shapes (usage-watch/wrong-calls.ts): only the tool that led
  // twelve sessions wrong was a fault of the tool; the others were one session's loop each.
  it('one session\'s loop never rings, however long; several sessions\' mistakes do', async () => {
    const wrongBy = (...n: number[]) => n.forEach((times, i) => calls(times, { ...REFUSED, code: 'missing_title' }, { ...agent, sid: `session-${i}` }))
    const right = (n: number) => calls(n, { ok: true, result: { id: 'th-1' } }, agent)
    const share = async () => { await settle(); return shareOf('thread_create') }
    wrongBy(9, 1); right(40)
    expect(await share()).toBeNull()
    _resetUsageRecorderForTesting(true)
    wrongBy(80, 2, 1)
    expect(await share()).toBeNull()
    _resetUsageRecorderForTesting(true)
    // Enough other sessions with it (3, 3, 1, 2 and 2 count): they ring at the share the loop's three calls leave.
    wrongBy(0, 0, 0, 2, 2)
    expect(await share()).toBe(Math.round((11 / 51) * 1000) / 10)
  })

  // The review of 2026-12-29: 100 rows a minute were kept for all callers together, so another
  // session's loop took the rows of twelve sessions' slips and their tool stopped ringing.
  it('one session\'s flood takes no other session\'s place in the count', async () => {
    for (let i = 0; i < 150; i++) recordGatewayCall('task_list', 'cli', REFUSED, 1, false, false, { ...agent, sid: 'loop' })
    for (let s = 0; s < 12; s++) calls(1, REFUSED, { ...agent, sid: `session-${s}` })
    await settle()
    expect(shareOf('thread_create')).toBe(100)
    expect(shareOf('task_list')).toBeNull()
  })

  // 2026-12-27, 03:05 UTC: task_list rang as "Agents often call a tool wrong", and 14 of its 15 wrong
  // calls were one session's, 12 of them one shell loop of 2.5 seconds.
  describe('the alarm says whose calls they were', () => {
    const NOW = Date.now()
    const OTHER = '0a1b2c3d-0000-4ebb-b45f-05ed25fdefb9'
    const wrong = (sid: string, at: number, code = BAD_ARGS_CODE, taskId?: string, op = 'task_list') =>
      recordToolError({ sid, ...(taskId ? { taskId } : {}), host: 'clouddev', op, client: 'cli', code, at }, 'client')
    const lineOf = (op = 'task_list') => {
      flushUsage()
      return alarmLine({ def: ALARM, inst: { id: 'usage.bad_args{x}', defId: 'usage.bad_args', value: 24.5 } as never }, { kind: 'op', name: op }, NOW)
    }

    it('one session\'s loop reads as one session, with its task and the minute', () => {
      for (let i = 0; i < 12; i++) wrong(SID, NOW - 3_600_000 + i * 200, BAD_ARGS_CODE, TASK)
      wrong(SID, NOW - 5 * 3_600_000)
      wrong(SID, NOW - 7 * 3_600_000)
      wrong(OTHER, NOW - 9 * 3_600_000)
      // Not of this count: another tool's, a script's, one older than the day, and a rule's refusal.
      wrong(OTHER, NOW - 60_000, BAD_ARGS_CODE, undefined, 'task_get')
      wrong(NO_SESSION_SID, NOW - 60_000)
      wrong(OTHER, NOW - 30 * 3_600_000)
      wrong(OTHER, NOW - 60_000, 'same_ask')
      expect(lineOf()).toBe(`24.5 % of sessions' calls had bad arguments in the last 24 h; 14 of the 15 wrong calls came from one session, ${SID} (task ${TASK}), 12 of them within one minute.`)
    })

    it('many sessions read as many, and slips far apart as no loop', () => {
      for (let s = 0; s < 9; s++) wrong(`${s}`.repeat(8), NOW - (s + 1) * 3_600_000)
      wrong('0'.repeat(8), NOW - 11 * 3_600_000)
      wrong('0'.repeat(8), NOW - 12 * 3_600_000)
      expect(lineOf()).toContain('; the 11 wrong calls came from 9 sessions, at most 3 from one.')
      for (let i = 0; i < 12; i++) wrong(SID, NOW - (i + 1) * 3_600_000, BAD_ARGS_CODE, undefined, 'task_get')
      expect(lineOf('task_get')).toContain(`; all 12 wrong calls came from one session, ${SID}.`)
    })

    it('a refusal of the arguments that keeps its own code counts for its session, through the gateway too', async () => {
      calls(12, { ...REFUSED, code: 'missing_title' }, agent)
      calls(30, REFUSED, { host: 'clouddev' })
      await settle()
      flushUsage()
      const line = alarmLine({ def: ALARM, inst: { id: 'usage.bad_args{x}', defId: 'usage.bad_args', value: 60 } as never }, { kind: 'op', name: 'thread_create' })
      expect(line).toContain(`error code missing_title; all 12 wrong calls came from one session, ${SID} (task ${TASK}), all within one minute.`)
    })

    // 2026-12-27 review, both reproduced: the line read a whole day and the share 23 hours and some
    // minutes, so a loop at the edge took the blame for twelve sessions' slips; and a code a rule
    // refuses with too gave its refusals to the wrong calls.
    it('names only calls the share counts: not a loop from before its first hour, nor a rule\'s refusal under the same code', async () => {
      const edge = badArgShareSince(NOW)
      for (let i = 0; i < 40; i++) wrong(OTHER, edge - 60_000 + i)
      for (let s = 0; s < 12; s++) wrong(`${s % 10}`.repeat(8 + s), edge + (s + 1) * 60_000)
      expect(lineOf()).toContain('; the 12 wrong calls came from 12 sessions, at most 1 from one.')
      calls(11, { ...REFUSED, code: 'missing_title' }, agent)
      calls(1, { ...REFUSED, code: 'unknown_task' }, agent)
      calls(20, { ok: false, message: 'gone', status: 404, code: 'unknown_task' }, { sid: OTHER, host: 'clouddev' })
      await settle()
      expect(lineOf('thread_create')).toContain(`; all 11 wrong calls whose caller was kept (12 in all) came from one session, ${SID}`)
    })

    it('a flood past what is kept by its caller says so, with the whole count', async () => {
      calls(300, { ...REFUSED, code: 'missing_title' }, agent)
      await settle()
      expect(lineOf('thread_create')).toContain(`; all 100 wrong calls whose caller was kept (300 in all) came from one session, ${SID}`)
    })

    it('no usage alarm\'s title says who called: only its line knows', () => {
      for (const d of USAGE_ALARMS) expect(d.title, d.id).not.toMatch(/\b(agents|sessions)\b/i)
    })
  })

  it.each([['', 'a bare walnut'], ['external', 'the gateway\'s own name for no session']])('through the gateway, sid %j (%s) is no session', async (sid) => {
    for (let i = 0; i < 12; i++) await badCall(sid, 'clouddev')
    await settle()
    expect(shareOf('skill_read')).toBeNull()
    const [row] = (await report('op:skill_read')).rows
    expect(row).toMatchObject({ calls: 12, no_session: { calls: 12, bad_args: 12 } })
  })

  it('a row from before the counts were kept, or merged by a version without them, reads as all made by sessions', () => {
    const { noSessionCalls: _c, noSessionBadArgs: _b, noSessionRefused: _r, ...old } = { ...emptyAgg(), calls: 20, badArgs: 12, refused: 3 }
    expect(sessionCalls(old)).toEqual({ calls: 20, badArgs: 12, refused: 3 })
    const now = { ...emptyAgg(), calls: 10, badArgs: 5, noSessionCalls: 10, noSessionBadArgs: 5 }
    expect(sessionCalls(mergeAgg(old as Agg, now))).toEqual({ calls: 20, badArgs: 12, refused: 3 })
  })

  it('a session through the gateway is an agent', async () => {
    for (let i = 0; i < 12; i++) await badCall(`${SID.slice(0, -1)}${i % 4}`, 'clouddev')
    await settle()
    expect(shareOf('skill_read')).toBe(100)
    expect((await report('op:skill_read')).rows[0]).not.toHaveProperty('no_session')
  })
})
