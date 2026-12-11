/**
 * ORG rules live in each node's artifacts folder (src/core/org/org-rules-store.ts), which no host
 * replica copies: read on a replica while the Mac is away they would answer an empty list that looks
 * real. Every GET the ORG rules router mounts, read from its source so a new one is covered too,
 * must need the leader.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { classify } from '../../src/replica/route-table.js'

const SOURCE = path.resolve(__dirname, '../../src/web/routes/org-rules-v1.ts')

describe('the ORG rules reads need the leader on a replica', () => {
  const routes = [...fs.readFileSync(SOURCE, 'utf-8').matchAll(/orgRulesV1Router\.get\('([^']+)'/g)].map((m) => m[1]!)

  it('reads every GET route of the router from its source', () => {
    expect(routes).toEqual(['/org/rules'])
  })

  it('each one answers needs_leader while away, never the empty copy', () => {
    for (const r of routes) {
      const p = `/api/v1${r}`
      expect([p, classify('GET', p)]).toMatchObject([p, { cls: 'leader', away: 'needs-leader', why: 'org_rules_need_leader' }])
    }
  })
})
