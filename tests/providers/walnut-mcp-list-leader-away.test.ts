/**
 * The class: a session's Walnut tools survive the leader being briefly away or slow (a cold start, a
 * restart, a deploy). A session that starts then is never left with no Walnut tool for a minute:
 * a new one starts with the host's last whole list of its own name (another session's of the same
 * role, router and plugins, tool-listing-key.ts), else of the next name its spawner gave it, never a
 * list it was not named, and one with nothing on its host asks again within seconds, not at the slow
 * pace.
 *
 * 2026-12-17 07:03Z, the Mac's cold start (load 339): two sessions started on a dev box asked for
 * their list; the leader judged one 89 KB answer too slow for the link to that host ("cannot go up
 * in time", bad_request) and the other's came after the gateway's 15 s. Both were given no tool,
 * the agent's turn began with none (tools_missing, tools_gone), and the list came only at the next
 * ask, 60 s later, though other sessions on that host had held the whole list all along.
 *
 * Real pieces: the MCP handler and the on-disk list cache in a temp directory. Stand-in: the gateway
 * request (what the hub answers). MACHINE SAFETY: files under a temp directory only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWalnutMcpHandler, fileToolListCache, MCP_LIST_RETRY_FIRST_MS, MCP_LIST_RETRY_MS,
} from '../../src/providers/walnut-mcp-stdio.js'
import type { GatewayResponse } from '../../src/providers/gateway-core.js'
import { toolListingKey } from '../../src/core/sessions/tool-listing-key.js'

const formatError = (e: { code: string; message: string }) => [`walnut: ${e.code}: ${e.message}`]
const tool = (name: string) => ({ name, inputSchema: { type: 'object' } })
const names = (reply: unknown) => ((reply as { result: { tools: Array<{ name: string }> } }).result.tools).map((t) => t.name)
/** The leader's word when its answer cannot reach the host before the caller stops waiting (daemon-frame-cap.ts tooSlowGatewayReply). */
const tooSlow: GatewayResponse = { ok: false, error: { code: 'bad_request', message: 'The answer is 87 KB, and the upload link from the leader to newbox runs at 13.7 KB/s: it was not sent.' } } as GatewayResponse

/** Two listing names as the hub writes them (tool-listing-key.ts). */
const WORKER_LIST = toolListingKey(undefined, { role: 'worker' })
const ORG_LIST = toolListingKey(undefined, { role: 'org' })

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe("a session's Walnut tools while the leader is briefly away or slow", () => {
  it('a new session starts with the host\'s last whole list, is told only when the hub\'s differs, and nothing counts it short', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mcp-host-list-')), 'lists')
    dirs.push(path.dirname(dir))
    // An earlier session on this host was given the whole list.
    const whole = [tool('task_get'), tool('task_send'), tool('host_exec')]
    const earlier = createWalnutMcpHandler({
      formatError, notify: () => {}, listCache: fileToolListCache(dir, 'sess-earlier'),
      request: async () => ({ ok: true, result: { ops: whole, listingKey: WORKER_LIST } }) as GatewayResponse,
    })
    expect(names(await earlier({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toEqual(['task_get', 'task_send', 'host_exec'])

    // The leader just started: its answer cannot go up in time, then the whole list (one tool more).
    const told: string[] = []
    const reports: unknown[] = []
    let asks = 0
    let release: (() => void) | undefined
    const handle = createWalnutMcpHandler({
      formatError, listRetryMs: 20, notify: (m) => told.push(m), listCache: fileToolListCache(dir, 'sess-new'), listingKeys: [WORKER_LIST],
      request: (_op, args) => {
        if (args.report) { reports.push(args.report); return Promise.resolve({ ok: true, result: { recorded: true } } as GatewayResponse) }
        asks += 1
        if (asks === 1) return Promise.resolve(tooSlow)
        return new Promise((resolve) => { release = () => resolve({ ok: true, result: { ops: [...whole, tool('trigger_list')], listingKey: WORKER_LIST } } as GatewayResponse) })
      },
    })
    // Answered at once, with the host's whole list: the turn starts with its Walnut tools.
    expect(names(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toEqual(['task_get', 'task_send', 'host_exec'])
    await vi.waitFor(() => { if (!release) throw new Error('not asked again yet') }, { timeout: 5_000, interval: 5 })
    release?.()
    await vi.waitFor(() => { if (!told.length) throw new Error('not told yet') }, { timeout: 5_000, interval: 5 })
    expect(told).toEqual(['notifications/tools/list_changed'])
    expect(names(await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }))).toEqual(['task_get', 'task_send', 'host_exec', 'trigger_list'])
    // Its own list is kept now, and no short list was told (it never ran without its tools).
    expect(fileToolListCache(dir, 'sess-new').read()?.map((t) => t.name)).toEqual(['task_get', 'task_send', 'host_exec', 'trigger_list'])
    expect(reports).toEqual([])
  })

  it('never a list of another name, nor any host list for a session its spawner did not name', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mcp-host-key-')), 'lists')
    dirs.push(path.dirname(dir))
    // An org session on this host was given its whole list, org tools included.
    const orgList = [tool('task_get'), tool('org_get'), tool('brief_write')]
    const org = createWalnutMcpHandler({
      formatError, notify: () => {}, listCache: fileToolListCache(dir, 'sess-org'),
      request: async () => ({ ok: true, result: { ops: orgList, listingKey: ORG_LIST } }) as GatewayResponse,
    })
    await org({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    // A list the hub named nothing (an older hub) is kept for its session only.
    const older = createWalnutMcpHandler({
      formatError, notify: () => {}, listCache: fileToolListCache(dir, 'sess-older'),
      request: async () => ({ ok: true, result: { ops: [tool('task_get')] } }) as GatewayResponse,
    })
    await older({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    // A new worker, a new session with no name, and one with a malformed name: the leader cannot answer yet.
    for (const listingKeys of [[WORKER_LIST], undefined, ['../sess-org']]) {
      const handle = createWalnutMcpHandler({
        formatError, listRetryMs: 60_000, notify: () => {}, listCache: fileToolListCache(dir, `sess-${String(listingKeys)}`),
        ...(listingKeys ? { listingKeys } : {}),
        request: async (_op, args) => (args.report ? { ok: true, result: { recorded: true } } : tooSlow) as GatewayResponse,
      })
      expect(names(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })), String(listingKeys)).toEqual([])
    }
    // The org session's own name still finds its list.
    expect(fileToolListCache(dir, 'sess-other').readHost?.(ORG_LIST)?.map((t) => t.name)).toEqual(['task_get', 'org_get', 'brief_write'])
  })

  it('the first of its role on a host starts with the next list its spawner named, is told once its own came, and what it lacked meanwhile is counted', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-mcp-stand-in-')), 'lists')
    dirs.push(path.dirname(dir))
    // Only an org session ran on this host so far.
    const org = createWalnutMcpHandler({
      formatError, notify: () => {}, listCache: fileToolListCache(dir, 'sess-org'),
      request: async () => ({ ok: true, result: { ops: [tool('task_get'), tool('org_get')], listingKey: ORG_LIST } }) as GatewayResponse,
    })
    await org({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const told: string[] = []
    const reports: Array<Record<string, unknown>> = []
    let slow = true
    const handle = createWalnutMcpHandler({
      formatError, listRetryMs: 20, notify: (m) => told.push(m), listCache: fileToolListCache(dir, 'sess-new'), listingKeys: [WORKER_LIST, 'ffffffffffffffff', ORG_LIST],
      request: async (_op, args) => {
        if (args.report) { reports.push(args.report as Record<string, unknown>); return { ok: true, result: { recorded: true } } as GatewayResponse }
        return slow ? tooSlow : { ok: true, result: { ops: [tool('task_get'), tool('task_send')], listingKey: WORKER_LIST } } as GatewayResponse
      },
    })
    expect(names(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toEqual(['task_get', 'org_get'])
    // Its process ends before the hub's list came, and its host brings it back with no names: it starts with the same list.
    const back = createWalnutMcpHandler({
      formatError, listRetryMs: 60_000, notify: () => {}, listCache: fileToolListCache(dir, 'sess-new'),
      request: async (_op, args) => (args.report ? { ok: true, result: { recorded: true } } : tooSlow) as GatewayResponse,
    })
    expect(names(await back({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toEqual(['task_get', 'org_get'])
    slow = false
    await vi.waitFor(() => { if (!told.length) throw new Error('not told yet') }, { timeout: 5_000, interval: 5 })
    expect(names(await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }))).toEqual(['task_get', 'task_send'])
    // Its own list is the host's of its own name now: the next of its role needs no stand-in.
    expect(fileToolListCache(dir, 'sess-next').readHost?.(WORKER_LIST)?.map((t) => t.name)).toEqual(['task_get', 'task_send'])
    // One of its two tools was not in the org's list: that gap is the monitor's to count.
    expect(reports).toEqual([{ short_list: { given: 1, full: 2, ms: expect.any(Number), why: 'short' } }])
  })

  it('with nothing on the host, a list the leader could not give is asked for again within seconds, then twice as long each time', async () => {
    vi.useFakeTimers()
    const told: string[] = []
    const askedAt: number[] = []
    const t0 = Date.now()
    const handle = createWalnutMcpHandler({
      formatError, notify: (m) => told.push(m), listingKeys: [WORKER_LIST], listCache: { read: () => null, write: () => {}, readHost: () => null },
      request: async (_op, args) => {
        if (args.report) return { ok: true, result: { recorded: true } } as GatewayResponse
        askedAt.push(Date.now() - t0)
        return askedAt.length <= 2 ? tooSlow : { ok: true, result: { ops: [tool('task_get')] } } as GatewayResponse
      },
    })
    expect(names(await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toEqual([])
    expect(askedAt).toEqual([0])
    await vi.advanceTimersByTimeAsync(MCP_LIST_RETRY_FIRST_MS)
    expect(askedAt).toEqual([0, MCP_LIST_RETRY_FIRST_MS])
    await vi.advanceTimersByTimeAsync(2 * MCP_LIST_RETRY_FIRST_MS)
    expect(askedAt).toEqual([0, MCP_LIST_RETRY_FIRST_MS, 3 * MCP_LIST_RETRY_FIRST_MS])
    expect(told).toEqual(['notifications/tools/list_changed'])
    // Well inside the slow pace the gap was before.
    expect(3 * MCP_LIST_RETRY_FIRST_MS).toBeLessThan(MCP_LIST_RETRY_MS / 5)
  })

  it('a partial answer between short ones is asked again soon, and moves the backoff on not at all', async () => {
    vi.useFakeTimers()
    const askedAt: number[] = []
    const t0 = Date.now()
    const partial = { ok: true, result: { ops: [tool('task_get')], partial: true } } as GatewayResponse
    const handle = createWalnutMcpHandler({
      formatError, notify: () => {}, partialRetryMs: 100, listCache: { read: () => null, write: () => {} },
      request: async (_op, args) => {
        if (args.report) return { ok: true, result: { recorded: true } } as GatewayResponse
        askedAt.push(Date.now() - t0)
        // short, partial, short, then the whole list
        return [tooSlow, partial, tooSlow][askedAt.length - 1] ?? ({ ok: true, result: { ops: [tool('task_get'), tool('task_send')] } } as GatewayResponse)
      },
    })
    await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    await vi.advanceTimersByTimeAsync(MCP_LIST_RETRY_FIRST_MS + 100 + 2 * MCP_LIST_RETRY_FIRST_MS)
    // The ask after the partial one waits the second step (2 x), not a third (4 x).
    expect(askedAt).toEqual([0, MCP_LIST_RETRY_FIRST_MS, MCP_LIST_RETRY_FIRST_MS + 100, MCP_LIST_RETRY_FIRST_MS + 100 + 2 * MCP_LIST_RETRY_FIRST_MS])
  })
})
