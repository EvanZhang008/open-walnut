/**
 * Class guard: a host MCP server starts a new session with the host's last whole tool list of the
 * same name (walnut-mcp-stdio.ts readHost), so two sessions the hub would give different lists must
 * never share a name. Every input that decides a session's list on the hub (a router's own ops, a
 * role, its task's plugin, the threads switch, and any field a listing gains later) changes the key,
 * and the hub stamps each whole list with exactly the key of the listing it filtered by.
 *
 * MACHINE SAFETY: pure functions and the gateway router with stand-in deps; no file, socket or process.
 */
import { describe, expect, it } from 'vitest'
import { toolListingKey } from '../../../src/core/sessions/tool-listing-key.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'
import type { ToolListing } from '../../../src/ops/op-groups.js'

const CALLER = 'a1b2c3d4-1111-2222-3333-444455556666'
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
  it('differs for every listing and every router, and is the same for the same one', () => {
    const keys = [
      ...LISTINGS.map((l) => toolListingKey(undefined, l)),
      toolListingKey(new Set(['task_get']), undefined),
      toolListingKey(new Set(['task_get', 'task_send']), undefined),
      // A router's ops decide its list, whatever its role would list.
      toolListingKey(new Set(['task_get', 'task_send', 'org_get']), { role: 'org' }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[0-9a-f]{16}$/)
    expect(toolListingKey(undefined, { role: 'worker', plugins: ['b', 'a'] })).toBe(toolListingKey(undefined, { role: 'worker', plugins: ['a', 'b'] }))
    expect(toolListingKey(new Set(['b', 'a']), undefined)).toBe(toolListingKey(new Set(['a', 'b']), undefined))
    // A field a listing gains later names another list too.
    expect(toolListingKey(undefined, { role: 'worker', extra: 1 } as unknown as ToolListing)).not.toBe(toolListingKey(undefined, { role: 'worker' }))
  })

  it('the hub stamps each whole list with its listing\'s key, so lists that differ never share one', async () => {
    const seen = new Map<string, string>()
    for (const listing of LISTINGS) {
      const deps: CapabilityRouterDeps = { throttle: new PeerThrottle(), cloudMode: false, listingRole: async () => listing }
      const r = await handleGatewayCapability('tools.list', CALLER, { schemas: true, listing: 'role' }, 'devbox', deps)
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.result.listingKey).toBe(toolListingKey(undefined, listing))
      const ops = (r.result.ops as Array<{ name: string }>).map((o) => o.name).sort().join(',')
      const before = seen.get(r.result.listingKey as string)
      if (before !== undefined) expect(ops).toBe(before)
      seen.set(r.result.listingKey as string, ops)
    }
    expect(seen.size).toBe(LISTINGS.length)
  })
})
