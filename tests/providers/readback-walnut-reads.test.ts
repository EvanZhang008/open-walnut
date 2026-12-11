/**
 * Every read-only Walnut op is classed for the readback check (src/providers/readback-guard-hook.ts wop):
 * a source op, a source read, a read of another's words, or a read of Walnut's own state. A new read-only
 * op that is none of them fails here until it is classed (2026-12-11: a task_sessions read was no read).
 */
import { describe, it, expect } from 'vitest'
import { listOps } from '../../src/ops/index.js'
import { WALNUT_SOURCE_OPS, WALNUT_SOURCE_READS, WALNUT_RELAYED_READS, WALNUT_STATE_READ } from '../../src/lib/readback-kinds.js'

describe('readback check: every read-only Walnut op is classed', () => {
  const ops = listOps({ includeDeprecated: true })
  const listed = new Set<string>([...WALNUT_SOURCE_OPS, ...WALNUT_SOURCE_READS, ...WALNUT_RELAYED_READS])
  const state = new RegExp(WALNUT_STATE_READ)

  it('a read-only op is a source, a source read, a relayed read or a state read; a write op is none of the state reads', () => {
    expect(ops.length).toBeGreaterThan(100)
    const wrong = ops.filter((op) => !listed.has(op.name) && state.test(op.name) !== !!op.tags.readonly)
      .map((op) => `${op.name} (${op.tags.readonly ? 'read-only, not classed' : 'a write, read as state'})`)
    expect(wrong).toEqual([])
  })

  it('a relayed read is a read-only op of the registry', () => {
    const byName = new Map(ops.map((op) => [op.name, op]))
    for (const name of WALNUT_RELAYED_READS) expect(byName.get(name)?.tags.readonly, name).toBe(true)
  })
})
