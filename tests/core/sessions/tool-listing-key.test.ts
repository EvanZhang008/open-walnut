/**
 * Class guard: a host MCP server starts a new session with the host's last whole tool list of the
 * same name (walnut-mcp-stdio.ts readHost), so two sessions the hub would give different lists must
 * never share a name. Every input that decides a session's list on the hub (a router's own ops, a
 * role, its task's plugin, the threads switch, the session's host being the Walnut's own machine, and
 * any field a listing gains later) changes the key, as does the Walnut that answers (its home and
 * build: one host server serves several); and the spawner names a session by its own task and
 * profile, never by a record that may not be written yet.
 *
 * MACHINE SAFETY: pure functions and the gateway router with stand-in deps; no file, socket or process.
 */
import { describe, expect, it } from 'vitest'
import { toolListingKey, toolListingKeyForSpawn, type ListingWalnut } from '../../../src/core/sessions/tool-listing-key.js'
import { toolListingOfTask } from '../../../src/core/sessions/tool-listing-role.js'
import { ROUTER_AREA_OPS } from '../../../src/core/router/gateway-policy.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'
import type { ToolListing } from '../../../src/ops/op-groups.js'

const CALLER = 'a1b2c3d4-1111-2222-3333-444455556666'
const W: ListingWalnut = { home: '/home/a/.open-walnut', build: '1.0.0' }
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
      // Another Walnut on the same host server, or another build of it.
      toolListingKey(undefined, { role: 'worker' }, { ...W, home: '/tmp/ephemeral-1/.open-walnut' }),
      toolListingKey(undefined, { role: 'worker' }, { ...W, build: '1.0.1' }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[0-9a-f]{16}$/)
    expect(toolListingKey(undefined, { role: 'worker', plugins: ['b', 'a'] }, W)).toBe(toolListingKey(undefined, { role: 'worker', plugins: ['a', 'b'] }, W))
    expect(toolListingKey(new Set(['b', 'a']), undefined, W)).toBe(toolListingKey(new Set(['a', 'b']), undefined, W))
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

  it('the spawner names a session by its own task and profile, never a record not written yet; with no task, none', async () => {
    const noLegacy = async () => undefined
    const lead = { id: 't-lead', org_role: 'lead' }
    const listing = { flagOn: async () => true, task: async () => lead }
    const policy = { readAreas: async () => ({ version: 1 as const, areas: [], routers: [], items: [] }), task: async () => lead, sessionsForTask: async () => [] }
    // The tracker has no record of this session yet: only the spawn's own task can name its list.
    expect(await toolListingKeyForSpawn({ sid: 'sess-new', taskId: 't-lead' }, { policy, listing, walnut: W, legacyOf: noLegacy })).toBe(toolListingKey(undefined, toolListingOfTask(lead), W))
    expect(await toolListingKeyForSpawn({ sid: 'sess-new', taskId: 't-lead' }, { policy, listing, walnut: W, legacyOf: noLegacy })).not.toBe(toolListingKey(undefined, undefined, W))
    // A router task is named by its router ops.
    const router = { id: 't-router', org_role: 'router' }
    expect(await toolListingKeyForSpawn({ sid: 'sess-r', taskId: 't-router' }, { policy: { ...policy, task: async () => router }, listing: { ...listing, task: async () => router }, walnut: W, legacyOf: noLegacy }))
      .toBe(toolListingKey(ROUTER_AREA_OPS, undefined, W))
    // A router known only by the legacy task its older record names gets the hub's router key too.
    const legacyRouter = { ...policy, task: async (id: string) => (id === 't-old-router' ? { id, org_role: 'router' } : { id: 't-new' }) }
    expect(await toolListingKeyForSpawn({ sid: 'sess-l', taskId: 't-new' }, { policy: legacyRouter, listing: { ...listing, task: async () => ({ id: 't-new' }) }, walnut: W, legacyOf: async () => 't-old-router' }))
      .toBe(toolListingKey(ROUTER_AREA_OPS, undefined, W))
    expect(await toolListingKeyForSpawn({ sid: 'sess-x', taskId: null }, { policy, listing, walnut: W, legacyOf: noLegacy })).toBeNull()
    expect(await toolListingKeyForSpawn({ sid: '', taskId: 't-lead' }, { policy, listing, walnut: W, legacyOf: noLegacy })).toBeNull()
  })
})
