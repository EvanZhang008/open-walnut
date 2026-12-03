/**
 * Move under / Take out (experiment threads_layers): the card stays and its line changes, so no toast
 * says it again, and its Undo stays on mod+z with the result visible (standard.md, "Toasts"). The
 * Undo puts the old relation back exactly, and for a thread Walnut placed it takes his stored no off
 * too, so the one-click Take out is recoverable.
 */
import fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { layerMoveEntry, restorePatch } from '../../web/src/components/org/useThreadLayerMove'

const AT = '2026-12-02T10:00:00.000Z'
const thread = (branchOf?: { id: string; name?: string; by: string; at: string; via?: 'said' | 'moved' | 'split' | 'walnut' }) => ({ id: 'th-000000000001', title: 'Soil for the beds', branchOf })

describe('the Undo of a move puts the old relation back', () => {
  it('a thread that hung under a parent: the same parent and who hung it there', () => {
    expect(restorePatch({ id: 'th-000000000009', by: 'task:garden-lead', at: AT, via: 'said' })).toEqual({ branch_of: 'th-000000000009', branch_was: { by: 'task:garden-lead', at: AT, via: 'said' } })
  })
  it('a named parent: its name too, for the case no other thread carries it any more', () => {
    expect(restorePatch({ id: 'tp-aaaaaaaaaaaa', name: 'Spring orders', by: 'human', at: AT, via: 'moved' })).toEqual({ branch_of: 'tp-aaaaaaaaaaaa', branch_name: 'Spring orders', branch_was: { by: 'human', at: AT, via: 'moved' } })
  })
  it('a thread that hung under nothing goes back to hanging under nothing', () => {
    expect(restorePatch(undefined)).toEqual({ branch_of: '' })
  })
})

describe('Move under and Take out push one undo entry with no toast', () => {
  it('Move under: the entry is visible (mod+z only), keyed by the thread, and its undo restores the old parent', () => {
    const restore = vi.fn()
    const entry = layerMoveEntry(thread({ id: 'th-000000000009', by: 'human', at: AT, via: 'moved' }), { id: 'th-00000000000a', title: 'Fix the gate' }, restore)
    expect(entry.result).toBe('visible')
    expect(entry.key).toBe('thread-layer:th-000000000001')
    expect(entry.title).toBe('Moved under “Fix the gate”')
    entry.undo()
    expect(restore).toHaveBeenCalledWith({ branch_of: 'th-000000000009', branch_was: { by: 'human', at: AT, via: 'moved' } })
  })
  it('Take out: the entry is visible and its undo hangs the thread under its parent again', () => {
    const restore = vi.fn()
    const entry = layerMoveEntry(thread({ id: 'th-000000000009', by: 'task:garden-lead', at: AT, via: 'said' }), null, restore)
    expect(entry.result).toBe('visible')
    expect(entry.title).toBe('Taken out of its parent')
    entry.undo()
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ branch_of: 'th-000000000009' }))
  })
  it('the one-click Take out of a placement of Walnut\'s: its undo is the same entry, with Walnut as who placed it (his no is taken off by the route)', () => {
    const restore = vi.fn()
    layerMoveEntry(thread({ id: 'th-000000000009', by: 'agent', at: AT, via: 'walnut' }), null, restore).undo()
    expect(restore).toHaveBeenCalledWith({ branch_of: 'th-000000000009', branch_was: { by: 'agent', at: AT, via: 'walnut' } })
  })
  it('a move that had no parent: its undo takes it out again', () => {
    const restore = vi.fn()
    layerMoveEntry(thread(), { id: 'th-00000000000a', title: 'Fix the gate' }, restore).undo()
    expect(restore).toHaveBeenCalledWith({ branch_of: '' })
  })
  it('the hook raises no toast of its own', () => {
    const src = fs.readFileSync('web/src/components/org/useThreadLayerMove.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).not.toMatch(/notify\(|toast/i)
    expect(src).toMatch(/undo\?\.push\(layerMoveEntry/)
  })
})
