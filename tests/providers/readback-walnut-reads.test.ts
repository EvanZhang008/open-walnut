/**
 * Every read-only Walnut op is classed for the readback check (src/providers/readback-guard-hook.ts wop):
 * a source op, a source read, a read of another's words, or a read of Walnut's own state. A new read-only
 * op that is none of them fails here until it is classed (2026-12-11: a task_sessions read was no read). An op
 * that writes with some actions and reads with others lists the reading ones (WALNUT_READ_ACTIONS).
 */
import { describe, it, expect } from 'vitest'
import { listOps, opInputJsonSchema } from '../../src/ops/index.js'
import { WALNUT_SOURCE_OPS, WALNUT_SOURCE_READS, WALNUT_RELAYED_READS, WALNUT_STATE_READ, WALNUT_READ_ACTIONS } from '../../src/lib/readback-kinds.js'

/** The words an action that only reads is named with: a write op with one of them is a mixed op. */
const READ_ACTION_WORDS = new Set(['get', 'list', 'report', 'errors', 'read', 'status', 'view', 'show', 'search', 'check', 'history', 'inspect', 'query', 'find', 'count'])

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

  it('an op that writes with some actions and reads with others lists its reading actions (2026-12-13)', () => {
    // The actions of an op: the values of its `action` field in the schema a caller reads (optional or with a default too).
    const actionsOf = (op: (typeof ops)[number]): string[] => {
      const action = (opInputJsonSchema(op).properties as Record<string, { enum?: unknown[] }> | undefined)?.action
      return (action?.enum ?? []).filter((a): a is string => typeof a === 'string')
    }
    const found: Record<string, string[]> = {}
    let withActions = 0
    for (const op of ops) {
      const actions = actionsOf(op)
      if (actions.length) withActions++
      if (op.tags.readonly || listed.has(op.name)) continue
      const reading = actions.filter((a) => READ_ACTION_WORDS.has(a))
      if (reading.length) found[op.name] = reading.sort()
    }
    // The schema is read: ops with an action list are found, the one known mixed op among them.
    expect(withActions).toBeGreaterThan(1)
    expect(Object.keys(found)).toContain('usage_watch')
    expect(found).toEqual(Object.fromEntries(Object.entries(WALNUT_READ_ACTIONS).map(([op, acts]) => [op, [...acts].sort()])))
  })

  it('a relayed read is a read-only op of the registry', () => {
    const byName = new Map(ops.map((op) => [op.name, op]))
    for (const name of WALNUT_RELAYED_READS) expect(byName.get(name)?.tags.readonly, name).toBe(true)
  })
})
