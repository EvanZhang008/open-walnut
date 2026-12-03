/**
 * Every way into Waiting names what it waits on (src/core/org/thread-groups.ts WAIT_REASONS). The
 * rule read from its source: no bare `return 'waiting'` in threadGroupOf, every `waits('reason')` names
 * a reason of the table, every reason of the table is used and says in words what the thread waits on.
 * A new reason that puts a thread in Waiting fails here until it is in the table with its words.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { WAIT_REASONS } from '../../../src/core/org/thread-groups.js'

const source = readFileSync(new URL('../../../src/core/org/thread-groups.ts', import.meta.url), 'utf8')
const body = (() => {
  const from = source.indexOf('export function threadGroupOf')
  const to = source.indexOf('/** Every thread in its group')
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return source.slice(from, to)
})()

describe('the ways into Waiting', () => {
  it('never return the group bare: each goes through waits(reason)', () => {
    expect(body).not.toMatch(/return\s+'waiting'/)
    expect(body).not.toMatch(/\?\s*'waiting'|:\s*'waiting'/)
    expect(body).not.toMatch(/placedSinceAck\([^)]*\)\??\.to === 'working' \? 'working' : 'waiting'/)
  })

  it('each named reason is in the table, and each reason of the table is used', () => {
    const used = new Set([...body.matchAll(/waits\('([a-z_]+)'\)/g)].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(0)
    for (const r of used) expect(Object.keys(WAIT_REASONS), `waits('${r}') is not in WAIT_REASONS`).toContain(r)
    for (const r of Object.keys(WAIT_REASONS)) expect(used, `${r} is in WAIT_REASONS but no path uses it`).toContain(r)
  })

  it('each reason says in words what the thread waits on', () => {
    for (const [r, words] of Object.entries(WAIT_REASONS)) expect(words.length, r).toBeGreaterThan(20)
  })
})
