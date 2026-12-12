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
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeUsageWatchStore, readHours, readToolErrors, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { BAD_ARGS_CODE, _resetUsageRecorderForTesting, flushUsage, recordToolError } from '../../../src/core/usage-watch/record.js'
import { NO_SESSION_SID, badArgsKeptSettled, recordGatewayCall } from '../../../src/core/usage-watch/gateway-record.js'
import { toolErrorsReport } from '../../../src/core/usage-watch/tool-errors.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'

let dir: string
const SID = '5f852e1b-0000-4ebb-b45f-05ed25fdefb9'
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

  it('a flood from one script lists at most 100 a minute and leaves room for other failures; the alarm still counts them all', async () => {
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
