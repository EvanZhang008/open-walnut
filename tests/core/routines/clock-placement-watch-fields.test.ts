/**
 * A task:updated on a session routine's target re-places clocks only when it changes what the
 * placement reads (src/core/routines/clock-placement-watch.ts placementMayMove). 2026-12-06, the
 * Mac: the targets (Main, the leads) were updated many times a minute (notes, status, focus), and
 * each update re-placed every host's clocks, about 14 placements a minute, each a store list and a
 * cross-process lock cycle per host.
 *
 * The class: a placement input the watch does not know about. Guard: every task field the
 * placement's getTask dependency declares is one the watch re-places on.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PLACEMENT_TASK_FIELDS, placementMayMove } from '../../../src/core/routines/clock-placement-watch.js'

describe('which events re-place a watched task\'s clocks', () => {
  it('a task update that names only fields the placement never reads moves nothing', () => {
    expect(placementMayMove('task:updated', { task: { id: 't' }, fields: ['note'] })).toBe(false)
    expect(placementMayMove('task:updated', { task: { id: 't' }, fields: ['pinned', 'pin_order', 'focus_tier'] })).toBe(false)
  })

  it('a phase or transfer change, an update that names no fields, and every other event re-place', () => {
    expect(placementMayMove('task:updated', { task: { id: 't' }, fields: ['note', 'phase'] })).toBe(true)
    expect(placementMayMove('task:updated', { task: { id: 't' }, fields: ['transferred_to'] })).toBe(true)
    expect(placementMayMove('task:updated', { task: { id: 't' } })).toBe(true)
    expect(placementMayMove('task:updated', { task: { id: 't' }, fields: [] })).toBe(true)
    for (const name of ['session:started', 'session:result', 'task:completed', 'task:deleted']) {
      expect(placementMayMove(name, { taskId: 't' })).toBe(true)
    }
  })

  it('every task field the placement reads is one the watch re-places on', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/core/routines/clock-placement.ts'), 'utf-8')
    const decl = /getTask\(taskId: string\): Promise<\{([^}]*)\} \| null>/.exec(src)
    expect(decl, 'the placement deps declare the task fields getTask returns').toBeTruthy()
    const fields = decl![1].split(';').map((f) => f.trim().split(/\??:/)[0]!.trim()).filter((f) => f && f !== 'id')
    expect(fields.length).toBeGreaterThan(0)
    // A new field the placement reads joins PLACEMENT_TASK_FIELDS, or its updates are missed.
    for (const f of fields) expect(PLACEMENT_TASK_FIELDS.has(f), f).toBe(true)
  })
})
