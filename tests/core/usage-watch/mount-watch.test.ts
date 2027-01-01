/**
 * A session whose Walnut MCP server went away is counted once per drop (usage-watch/mount-watch.ts).
 *
 * 2026-11-25 audit: Main resumed with "119 deferred tools are no longer available (MCP server
 * disconnected)" and `usage_watch` had no row; the MCP server cannot tell of its own end. Claude
 * Code's `mcp_status` at each turn end is judged here. A role's shorter list is a whole list, never
 * a drop (8 sessions moved to 84 to 88 tools that day: the worker and thread_keeper lists).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeUsageWatchStore, readToolErrors, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { _resetUsageRecorderForTesting, flushUsage, MOUNT_OP } from '../../../src/core/usage-watch/record.js'
import { initMountReply, judgeTurnTools, judgeWalnutMount, walnutServerBehind, recordToolsGone, recordToolsNotBack, TOOLS_GONE_CODE, walnutMountStatus, type MountSeen } from '../../../src/core/usage-watch/mount-watch.js'
import { addObserveTap } from '../../../src/core/observability/metrics.js'
import { hostWalnutMcpServer } from '../../../src/core/sessions/walnut-mcp-mount.js'
import { SHORT_LIST_OP } from '../../../src/core/usage-watch/gateway-record.js'

const status = (walnut: Record<string, unknown> | null) => ({ mcpServers: [{ name: 'other', status: 'connected' }, ...(walnut ? [{ name: 'walnut', ...walnut }] : [])] })

describe('what a turn end\'s mcp_status says of the mount', () => {
  it('connected is no drop; failed, absent and connected with no tool are', () => {
    expect(judgeWalnutMount(undefined, 1, status({ status: 'connected' })).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, status({ status: 'connected', tools: [{ name: 'task_get' }] })).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, status({ status: 'failed' })).gone).toBe('failed')
    expect(judgeWalnutMount(undefined, 1, status({ status: 'needs-auth' })).gone).toBe('needs-auth')
    expect(judgeWalnutMount(undefined, 1, status(null)).gone).toBe('absent')
    expect(judgeWalnutMount(undefined, 1, status({ status: 'connected', tools: [] })).gone).toBe('no_tools')
  })

  it('a mount turned off, or an answer that names no list, judges nothing', () => {
    expect(judgeWalnutMount(undefined, 1, status({ status: 'disabled' })).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, null).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, { error: 'unknown subtype' }).gone).toBeUndefined()
    expect(walnutMountStatus({ mcpServers: 'x' })).toBeNull()
  })

  it('pending at one turn end is a handshake; at the next one of the same process, a turn ran without it', () => {
    const a = judgeWalnutMount(undefined, 1, status({ status: 'pending' }))
    expect(a.gone).toBeUndefined()
    expect(judgeWalnutMount(a.seen, 1, status({ status: 'pending' })).gone).toBe('pending')
    // A new process starts its own handshake.
    expect(judgeWalnutMount(a.seen, 2, status({ status: 'pending' })).gone).toBeUndefined()
    // Connected in between: the next pending is a first one again.
    const up = judgeWalnutMount(a.seen, 1, status({ status: 'connected' }))
    expect(judgeWalnutMount(up.seen, 1, status({ status: 'pending' })).gone).toBeUndefined()
  })

  it('one drop counts once; seen connected again, the next drop counts; a new process\'s drop counts', () => {
    let seen: MountSeen | undefined
    const turn = (pid: number, s: Record<string, unknown> | null) => { const r = judgeWalnutMount(seen, pid, status(s)); seen = r.seen; return r.gone }
    expect(turn(7, { status: 'failed' })).toBe('failed')
    expect(turn(7, { status: 'failed' })).toBeUndefined()
    expect(turn(7, { status: 'connected' })).toBeUndefined()
    expect(turn(7, { status: 'failed' })).toBe('failed')
    expect(turn(8, { status: 'failed' })).toBe('failed')
  })
})

describe('a turn that starts without its Walnut tools (its init line)', () => {
  // 2026-11-29 audit: ab0084cd's one init with walnut connected and none of its 96 tools began a turn
  // of 4 h 08 min with no Walnut tool; the turn-end ask saw it connected again and counted nothing.
  const init = (walnut: Record<string, unknown> | null, tools: string[]) => ({
    tools: ['Bash', 'Read', 'mcp__other__x', ...tools],
    mcp_servers: [{ name: 'other', status: 'connected' }, ...(walnut ? [{ name: 'walnut', ...walnut }] : [])],
  })
  const walnutTools = ['mcp__walnut__task_get', 'mcp__walnut__task_send']

  it('is a drop when walnut is connected or failed and the turn has none of its tools', () => {
    expect(judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'connected' }, []))).gone).toBe('no_tools')
    expect(judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'failed' }, []))).gone).toBe('failed')
    // Its tools are the turn's: another server's tools are not Walnut's.
    expect(initMountReply(init({ status: 'connected' }, []))).toEqual({ mcpServers: [{ name: 'other', status: 'connected' }, { name: 'walnut', status: 'connected', tools: [] }] })
  })

  it('a turn with its tools, a mount still starting, one turned off, or a line with no servers is none', () => {
    expect(judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'connected' }, walnutTools))).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'pending' }, []))).gone).toBeUndefined()
    expect(judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'disabled' }, []))).gone).toBeUndefined()
    expect(initMountReply({ tools: ['Bash'] })).toBeNull()
  })

  it('counts once with the turn-end ask that follows, and again after a turn had them back', () => {
    const lost = judgeWalnutMount(undefined, 1, initMountReply(init({ status: 'connected' }, [])))
    expect(lost.gone).toBe('no_tools')
    // The turn-end ask of the same drop: already counted.
    expect(judgeWalnutMount(lost.seen, 1, status({ status: 'failed' })).gone).toBeUndefined()
    // The next turn starts with them: the drop is over, and a later one counts.
    const back = judgeWalnutMount(lost.seen, 1, initMountReply(init({ status: 'connected' }, walnutTools)))
    expect(back.gone).toBeUndefined()
    expect(judgeWalnutMount(back.seen, 1, initMountReply(init({ status: 'connected' }, []))).gone).toBe('no_tools')
  })
})

describe('a turn start against the turn before it in one process (judgeTurnTools)', () => {
  const init = (status: string, n: number) => ({
    tools: ['Bash', 'mcp__other__x', ...Array.from({ length: n }, (_, i) => `mcp__walnut__t${i}`)],
    mcp_servers: [{ name: 'other', status: 'connected' }, { name: 'walnut', status }],
  })
  const run = (steps: [number, string, number][]) => {
    let prev: ReturnType<typeof judgeTurnTools>['next'] | undefined
    return steps.map(([pid, st, n]) => { const r = judgeTurnTools(prev, pid, init(st, n)); prev = r.next; return r.dropped })
  }

  it('96 to 0 is a drop (the 2026-11-29 audit), with walnut connected or failed', () => {
    expect(run([[1, 'connected', 96], [1, 'connected', 0]])).toEqual([false, true])
    expect(run([[1, 'connected', 96], [1, 'failed', 0]])).toEqual([false, true])
  })

  it('a process\'s first turn with none is no drop: its first list may come within the turn (64 of 1,394 starts)', () => {
    expect(run([[1, 'connected', 0]])).toEqual([false])
    // A new process, after one that had them.
    expect(run([[1, 'connected', 96], [2, 'connected', 0]])).toEqual([false, false])
  })

  it('a server still starting, or the first turn after it started, is no drop', () => {
    expect(run([[1, 'connected', 96], [1, 'pending', 0], [1, 'connected', 0]])).toEqual([false, false, false])
    expect(run([[1, 'connected', 96], [1, 'disabled', 0], [1, 'connected', 0]])).toEqual([false, false, false])
  })

  it('tools that never come back are one drop, not one per turn; back and gone again is a second', () => {
    expect(run([[1, 'connected', 96], [1, 'connected', 0], [1, 'connected', 0], [1, 'connected', 0]])).toEqual([false, true, false, false])
    expect(run([[1, 'connected', 96], [1, 'connected', 0], [1, 'connected', 96], [1, 'connected', 0]])).toEqual([false, true, false, true])
  })

  it('a line with no servers keeps what the last one said', () => {
    let prev = judgeTurnTools(undefined, 1, init('connected', 96)).next
    prev = judgeTurnTools(prev, 1, { tools: ['Bash'] }).next
    expect(judgeTurnTools(prev, 1, init('connected', 0)).dropped).toBe(true)
  })
})

describe('a walnut server from an older build than its host runs', () => {
  // 2026-11-29 audit: servers started 11-26 and 11-28 still ran the code before the lost-list fix.
  const host = { type: 'stdio', ...hostWalnutMcpServer() }
  const row = (status: string, version?: string, config: unknown = host) => ({ mcpServers: [{ name: 'walnut', status, ...(version ? { serverInfo: { name: 'walnut', version } } : {}), ...(config ? { config } : {}) }] })
  const now = 'walnut-daemon-7fb7b7cc57dc'

  it('is named when its build differs from the host\'s, a server from before builds were named too', () => {
    expect(walnutServerBehind(row('connected', 'walnut-daemon-cd2f9ca5500f'), now)).toBe('walnut-daemon-cd2f9ca5500f')
    expect(walnutServerBehind(row('connected', '1'), now)).toBe('1')
  })

  it('is not when it runs the host\'s build, from source, not connected, or the host\'s build is not known', () => {
    expect(walnutServerBehind(row('connected', now), now)).toBeNull()
    expect(walnutServerBehind(row('connected', 'dev'), now)).toBeNull()
    expect(walnutServerBehind(row('connected'), now)).toBeNull()
    expect(walnutServerBehind(row('failed', '1'), now)).toBeNull()
    expect(walnutServerBehind(row('connected', '1'), null)).toBeNull()
    expect(walnutServerBehind(row('connected', '1'), 'dev')).toBeNull()
    expect(walnutServerBehind({ error: 'x' }, now)).toBeNull()
  })

  it('is never the hub\'s own mount (the Personal AI\'s lanes: it says "1" and names its install), nor a row with no config', () => {
    expect(walnutServerBehind(row('connected', '1', { type: 'stdio', command: '/usr/local/bin/node', args: ['/opt/walnut/dist/cli.js', 'mcp'] }), now)).toBeNull()
    expect(walnutServerBehind(row('connected', '1', null), now)).toBeNull()
  })
})

describe('the drop in usage_watch', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mount-watch-'))
    setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true, Date.now() - 3_600_000)
  })
  afterEach(() => {
    closeUsageWatchStore()
    setUsageWatchFile(null)
    _resetUsageRecorderForTesting(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a failed tools/list of the session, code tools_gone; a runner that just re-attached takes a recent row for it', () => {
    const sid = 'ab0030cd-1111-4111-8111-000000000030'
    expect(recordToolsGone({ sid, taskId: 'mtask-main', host: '__local__', why: 'failed' })).toBe(true)
    flushUsage()
    // A server restart: the runner knows nothing yet and sees the same drop.
    expect(recordToolsGone({ sid, host: null, why: 'failed', fresh: true })).toBe(false)
    // A runner that saw it connected and then a new drop counts it.
    expect(recordToolsGone({ sid, host: null, why: 'failed' })).toBe(true)
    flushUsage()
    expect(readToolErrors({ since: 0, limit: 10 }).map((r) => [r.sid, r.op, r.code, r.client, r.host])).toEqual([
      [sid, SHORT_LIST_OP, TOOLS_GONE_CODE, 'mcp', 'local'],
      [sid, SHORT_LIST_OP, TOOLS_GONE_CODE, 'mcp', 'local'],
    ])
  })

  it('tools that did not come back ring the mount alarm after a drop too, and once over a server restart', () => {
    const rang: string[] = []
    const off = addObserveTap((name, _v, labels) => { if (name === 'usage.op.mount_failed') rang.push(labels?.op ?? '') })
    try {
      const v = { sid: 's-rake', taskId: 'task-rake', host: '__local__', status: 'no_tools', ms: 120_000 }
      // The drop's own row rings nothing, and does not stand for the tools not coming back.
      recordToolsGone({ sid: v.sid, host: null, why: 'no_tools' })
      flushUsage()
      expect(rang).toEqual([])
      expect(recordToolsNotBack({ ...v, attached: true })).toBe(true)
      flushUsage()
      expect(rang).toEqual([MOUNT_OP])
      // The server restarted and its next runner tried in vain as well.
      expect(recordToolsNotBack({ ...v, attached: true })).toBe(false)
      // A process started since is another one.
      expect(recordToolsNotBack({ ...v, attached: false })).toBe(true)
      expect(rang).toHaveLength(2)
    } finally { off() }
  })
})
