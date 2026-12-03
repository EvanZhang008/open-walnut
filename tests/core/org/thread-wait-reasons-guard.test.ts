/**
 * Every way into Waiting and into Working names its reason (src/core/org/thread-groups.ts WAIT_REASONS,
 * WORK_REASONS). The rule read from its source: no bare `return 'waiting'` or `return 'working'` in
 * threadGroupWhy, every `waits('reason')` and `works('reason')` names a reason of its table, every reason
 * of each table is used and says in words what the thread waits on or what stands behind it. A new way
 * into either group fails here until it is in a table with its words.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { WAIT_REASONS, WORK_REASONS } from '../../../src/core/org/thread-groups.js'

const source = readFileSync(new URL('../../../src/core/org/thread-groups.ts', import.meta.url), 'utf8')
const body = (() => {
  const from = source.indexOf('export function threadGroupWhy')
  const to = source.indexOf('/** The group a thread is drawn in (threadGroupWhy). */')
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return source.slice(from, to)
})()

describe.each([
  ['Waiting', 'waiting', 'waits', WAIT_REASONS],
  ['Working', 'working', 'works', WORK_REASONS],
] as const)('the ways into %s', (_name, group, helper, table) => {
  it('never return the group bare: each goes through the helper with a reason', () => {
    expect(body).not.toMatch(new RegExp(`return\\s+'${group}'`))
    expect(body).not.toMatch(new RegExp(`[?:]\\s*'${group}'`))
    expect(body).not.toMatch(new RegExp(`group:\\s*'${group}'`))
    expect(body).not.toMatch(new RegExp(`only\\('${group}'\\)`))
  })

  it('each named reason is in the table, and each reason of the table is used', () => {
    const used = new Set([...body.matchAll(new RegExp(`${helper}\\('([a-z_]+)'\\)`, 'g'))].map((m) => m[1]))
    expect(used.size).toBeGreaterThan(0)
    for (const r of used) expect(Object.keys(table), `${helper}('${r}') is not in its table`).toContain(r)
    for (const r of Object.keys(table)) expect(used, `${r} is in its table but no path uses it`).toContain(r)
  })

  it('each reason says in words what stands behind it', () => {
    for (const [r, words] of Object.entries(table)) expect(words.length, r).toBeGreaterThan(20)
  })
})
