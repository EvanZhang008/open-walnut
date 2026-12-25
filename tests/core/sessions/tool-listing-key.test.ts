/**
 * Class guard: a host MCP server starts a new session with the host's last whole tool list of one of
 * the names it was given (walnut-mcp-stdio.ts readHost), its own first, so two sessions the hub would
 * give different lists must never share a name. Every input that decides a session's list on the hub (a router's own ops, a
 * role, its task's plugin, the threads switch, the session's host being the Walnut's own machine, and
 * any field a listing gains later) changes the key, as does the Walnut that answers (its home: one
 * host server serves several), and never its build (a release left every host with no list for each
 * role, 2026-12-24); the names after a session's own are lists that cover it before ones that do not,
 * and a router gets none; and the spawner names a session by its own task and profile, never by a
 * record that may not be written yet.
 *
 * MACHINE SAFETY: pure functions and the gateway router with stand-in deps; no file, socket or process.
 */
import { describe, expect, it } from 'vitest'
import { thisWalnut, toolListingKey, toolListingNames, toolListingNamesForSpawn, type ListingWalnut } from '../../../src/core/sessions/tool-listing-key.js'
import { toolListingOfTask } from '../../../src/core/sessions/tool-listing-role.js'
import { ROUTER_AREA_OPS } from '../../../src/core/router/gateway-policy.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'
import type { ToolListing } from '../../../src/ops/op-groups.js'

const CALLER = 'a1b2c3d4-1111-2222-3333-444455556666'
const W: ListingWalnut = { home: '/home/a/.open-walnut' }
const LISTINGS: Array<ToolListing | undefined> = [
  undefined,
  { role: 'worker' },
  { role: 'org' },
  { role: 'thread_keeper' },
  { role: 'worker', plugins: ['listing-sync'] },
  { role: 'worker', plugins: ['listing-mail'] },
  { role: 'worker', threads: false },
  { role: 'org', threads: false },
]

describe('the name of a session\'s tool list', () => {
  it('differs for every listing, router, host kind and Walnut, and is the same for the same one', () => {
    const keys = [
      ...LISTINGS.map((l) => toolListingKey(undefined, l, W)),
      ...LISTINGS.map((l) => toolListingKey(undefined, l, { ...W, local: true })),
      toolListingKey(new Set(['task_get']), undefined, W),
      toolListingKey(new Set(['task_get', 'task_send']), undefined, W),
      // A router's ops decide its list, whatever its role would list.
      toolListingKey(new Set(['task_get', 'task_send', 'org_get']), { role: 'org' }, W),
      // Another Walnut on the same host server.
      toolListingKey(undefined, { role: 'worker' }, { ...W, home: '/tmp/ephemeral-1/.open-walnut' }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[0-9a-f]{16}$/)
    expect(toolListingKey(undefined, { role: 'worker', plugins: ['b', 'a'] }, W)).toBe(toolListingKey(undefined, { role: 'worker', plugins: ['a', 'b'] }, W))
    expect(toolListingKey(new Set(['b', 'a']), undefined, W)).toBe(toolListingKey(new Set(['a', 'b']), undefined, W))
    // An update keeps the names: the last build's list stands in until the new one comes.
    expect(Object.keys(thisWalnut()).sort()).toEqual(['home', 'local'])
    // A field a listing gains later names another list too.
    expect(toolListingKey(undefined, { role: 'worker', extra: 1 } as unknown as ToolListing, W)).not.toBe(toolListingKey(undefined, { role: 'worker' }, W))
  })

  it('the hub stamps each whole list with its key: every listing and host it varies gives one, and lists that differ never share it', async () => {
    const seen = new Map<string, string>()
    let answers = 0
    for (const host of ['devbox', '__local__']) {
      for (const listing of LISTINGS) {
        const deps: CapabilityRouterDeps = { throttle: new PeerThrottle(), cloudMode: false, listingRole: async () => listing }
        const r = await handleGatewayCapability('tools.list', CALLER, { schemas: true, listing: 'role' }, host, deps)
        expect(r.ok).toBe(true)
        if (!r.ok) continue
        answers += 1
        const key = r.result.listingKey as string
        expect(key).toMatch(/^[0-9a-f]{16}$/)
        const ops = (r.result.ops as Array<{ name: string }>).map((o) => o.name).sort().join(',')
        const before = seen.get(key)
        if (before !== undefined) expect(ops).toBe(before)
        seen.set(key, ops)
        // A held catalog answered by `sameAs` carries this caller's key too.
        const again = await handleGatewayCapability('tools.list', CALLER, { schemas: true, listing: 'role', have: [r.result.catalogHash] }, host, deps)
        expect(again.ok && again.result).toEqual({ sameAs: r.result.catalogHash, listingKey: key })
      }
    }
    expect(seen.size).toBe(answers)
  })

  it('the spawner names a session by its own task and profile, never a record not written yet; with no task, by the whole list', async () => {
    const noLegacy = async () => undefined
    const lead = { id: 't-lead', org_role: 'lead' }
    const listing = { flagOn: async () => true, task: async () => lead }
    const policy = { readAreas: async () => ({ version: 1 as const, areas: [], routers: [], items: [] }), task: async () => lead, sessionsForTask: async () => [] }
    const deps = { policy, listing, walnut: W, legacyOf: noLegacy }
    // The tracker has no record of this session yet: only the spawn's own task can name its list.
    const names = await toolListingNamesForSpawn({ sid: 'sess-new', taskId: 't-lead' }, deps)
    expect(names).toEqual(toolListingNames(undefined, toolListingOfTask(lead), W))
    expect(names[0]).toBe(toolListingKey(undefined, toolListingOfTask(lead), W))
    // A start whose session has no id yet (a host mints it) is named the same.
    expect(await toolListingNamesForSpawn({ sid: null, taskId: 't-lead' }, deps)).toEqual(names)
    // A router task is named by its router ops.
    const router = { id: 't-router', org_role: 'router' }
    expect(await toolListingNamesForSpawn({ sid: 'sess-r', taskId: 't-router' }, { ...deps, policy: { ...policy, task: async () => router }, listing: { ...listing, task: async () => router } }))
      .toEqual([toolListingKey(ROUTER_AREA_OPS, undefined, W)])
    // A router known only by the legacy task its older record names gets the hub's router key too.
    const legacyRouter = { ...policy, task: async (id: string) => (id === 't-old-router' ? { id, org_role: 'router' } : { id: 't-new' }) }
    expect(await toolListingNamesForSpawn({ sid: 'sess-l', taskId: 't-new' }, { policy: legacyRouter, listing: { ...listing, task: async () => ({ id: 't-new' }) }, walnut: W, legacyOf: async () => 't-old-router' }))
      .toEqual([toolListingKey(ROUTER_AREA_OPS, undefined, W)])
    // No task (a side thread, a fork): 2026-12-25, three of them began with no Walnut tool behind a slow link,
    // for they were named no list and waited for the whole catalog.
    expect(await toolListingNamesForSpawn({ sid: 'sess-x', taskId: null }, deps)).toEqual(toolListingNames(undefined, undefined, W))
  })

  it('after its own list, a role\'s session may start with one that covers it, then the nearest; never a router\'s, never another Walnut\'s', async () => {
    const opsOf = async (listing: ToolListing | undefined): Promise<Set<string>> => {
      const deps: CapabilityRouterDeps = { throttle: new PeerThrottle(), cloudMode: false, listingRole: async () => listing }
      const r = await handleGatewayCapability('tools.list', CALLER, { schemas: true, listing: 'role' }, 'devbox', deps)
      if (!r.ok) throw new Error('no list')
      return new Set((r.result.ops as Array<{ name: string }>).map((o) => o.name))
    }
    const byKey = new Map(await Promise.all(LISTINGS.map(async (l) => [toolListingKey(undefined, l, W), await opsOf(l)] as const)))
    for (const listing of LISTINGS) {
      const names = toolListingNames(undefined, listing, W)
      expect(names[0]).toBe(toolListingKey(undefined, listing, W))
      expect(new Set(names).size).toBe(names.length)
      // Every session has a stand-in, one with no role too: a list on disk beats no Walnut tool at all.
      expect(names.length).toBeGreaterThanOrEqual(3)
      // Each name is one the hub gives this Walnut's sessions, with the same threads switch.
      for (const n of names) {
        const list = byKey.get(n) ?? await opsOf({ role: 'thread_keeper', threads: false })
        expect(list.size, JSON.stringify(listing)).toBeGreaterThan(0)
      }
    }
    // A worker's first stand-in lacks none of its tools.
    const worker = byKey.get(toolListingKey(undefined, { role: 'worker' }, W))!
    const standIn = byKey.get(toolListingNames(undefined, { role: 'worker' }, W)[1])!
    expect([...worker].filter((n) => !standIn.has(n))).toEqual([])
    // A plugin's task looks at the org list first, which holds every plugin's tools.
    expect(toolListingNames(undefined, { role: 'worker', plugins: ['listing-sync'] }, W)[1]).toBe(toolListingKey(undefined, { role: 'org' }, W))
    expect(toolListingNames(new Set(['task_get']), { role: 'org' }, W)).toEqual([toolListingKey(new Set(['task_get']), undefined, W)])
  })
})
