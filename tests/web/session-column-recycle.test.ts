/**
 * A Home column taken by the session that replaces it (web/src/pages/sessionColumns.ts
 * recycleClosedColumn, experiment stable_chat_scrollers): one in, one out at the same place keeps
 * the closed column's key, so its panel and the chat's scroll box stay the same elements; an open
 * that moves any column keeps today's keys, and a key is never on the strip twice and never changes
 * on a column that stays (settleColumnKeys, which MainPage runs on every strip it sets).
 */
import { describe, expect, it } from 'vitest'
import { addSessionColumn, columnKey, keepColumnKeys, mergeUrlColumns, recycleClosedColumn, removeSessionColumn, settleColumnKeys, toggleLockSlot, type SessionSlot } from '../../web/src/pages/sessionColumns'

/** What MainPage's strip setter does with the experiment on, for any writer. */
const set = (before: SessionSlot[], after: SessionSlot[]) => settleColumnKeys(keepColumnKeys(before, after))
const open = (cols: SessionSlot[], id: string, max: number) => set(cols, addSessionColumn(cols, id, false, max))
const keys = (cols: SessionSlot[]) => cols.map(columnKey)
const keyOf = (cols: SessionSlot[], id: string) => columnKey(cols.find((c) => c.id === id)!)

describe('a column the next session takes in place', () => {
  it('a strip of one column keeps its key through several switches', () => {
    let cols: SessionSlot[] = [{ id: 'sess-a', locked: false }]
    cols = open(cols, 'sess-b', 1)
    expect(cols.map((c) => c.id)).toEqual(['sess-b'])
    expect(keys(cols)).toEqual(['sess-a'])
    cols = open(cols, 'sess-c', 1)
    cols = open(cols, 'sess-a', 1)
    expect(cols.map((c) => c.id)).toEqual(['sess-a'])
    expect(keys(cols)).toEqual(['sess-a'])
  })

  it('the free slot beside the pins is taken in place', () => {
    const cols: SessionSlot[] = [{ id: 'free', locked: false }, { id: 'pin-1', locked: true }, { id: 'pin-2', locked: true }]
    const next = open(cols, 'sess-b', 2)
    expect(next.map((c) => c.id)).toEqual(['sess-b', 'pin-1', 'pin-2'])
    expect(keys(next)).toEqual(['free', 'pin-1', 'pin-2'])
  })

  it('an open that moves a column keeps every key as before', () => {
    const cols: SessionSlot[] = [{ id: 'sess-a', locked: false }, { id: 'sess-b', locked: false }]
    const next = open(cols, 'sess-c', 2)
    expect(next.map((c) => c.id)).toEqual(['sess-c', 'sess-a'])
    expect(keys(next)).toEqual(['sess-c', 'sess-a'])
  })

  it('a session already on the strip, a growing strip and a refused open change no key', () => {
    const cols: SessionSlot[] = [{ id: 'sess-a', locked: false }, { id: 'sess-b', locked: false }]
    expect(keys(open(cols, 'sess-b', 2))).toEqual(['sess-b', 'sess-a'])
    expect(keys(open(cols, 'sess-c', 3))).toEqual(['sess-c', 'sess-a', 'sess-b'])
    const pinned: SessionSlot[] = Array.from({ length: 6 }, (_, i) => ({ id: `pin-${i}`, locked: true }))
    expect(open(pinned, 'sess-x', 6)).toBe(addSessionColumn(pinned, 'sess-x', false, 6))
  })

  it('the session that left a recycled column, opened again, gets a key of its own and keeps it', () => {
    // One column: A, then B takes A's column (it carries the key "sess-a").
    let cols: SessionSlot[] = open([{ id: 'sess-a', locked: false }], 'sess-b', 1)
    expect(keys(cols)).toEqual(['sess-a'])
    // B pinned, A opened again in the pins' free slot: a new column, never the key B carries.
    cols = settleColumnKeys(toggleLockSlot(cols, 'sess-b'))
    cols = open(cols, 'sess-a', 1)
    const aKey = keyOf(cols, 'sess-a')
    expect(aKey).toMatch(/^col:/)
    expect(keyOf(cols, 'sess-b')).toBe('sess-a')
    // C takes A's slot in place (A's column is kept for C), then B leaves: no column's key changes.
    cols = open(cols, 'sess-c', 1)
    expect(keyOf(cols, 'sess-c')).toBe(aKey)
    expect(keyOf(cols, 'sess-b')).toBe('sess-a')
    cols = settleColumnKeys(removeSessionColumn(cols, 'sess-b'))
    expect(keys(cols)).toEqual([aKey])
    // A opened once more, beside C: its own id is free again.
    cols = open(cols, 'sess-a', 2)
    expect(new Set(keys(cols)).size).toBe(cols.length)
    expect(keyOf(cols, 'sess-c')).toBe(aKey)
  })

  it('settles only a slot whose own id another column carries, and leaves a settled strip as it is', () => {
    const cols: SessionSlot[] = [{ id: 'sess-b', locked: false, key: 'sess-a' }, { id: 'sess-a', locked: false }]
    const settled = settleColumnKeys(cols)
    expect(settled[0]).toBe(cols[0])
    expect(columnKey(settled[1])).toMatch(/^col:/)
    expect(settleColumnKeys(settled)).toBe(settled)
    const plain: SessionSlot[] = [{ id: 'sess-a', locked: false }, { id: 'sess-b', locked: true }]
    expect(settleColumnKeys(plain)).toBe(plain)
  })

  it('every writer keeps the column: a strip rebuilt from the address, and a session swapped in by any writer', () => {
    let cols: SessionSlot[] = open([{ id: 'sess-a', locked: false }], 'sess-b', 1)
    expect(keys(cols)).toEqual(['sess-a'])
    // Back / Forward rebuild the strip from bare ids: the column keeps the key it had.
    const fromUrl = mergeUrlColumns(['sess-b'], cols)
    expect(fromUrl.every((c) => !c.key)).toBe(true)
    cols = set(cols, fromUrl)
    expect(keys(cols)).toEqual(['sess-a'])
    // Any writer that swaps the one column's session for a new one keeps the column.
    expect(keys(set(cols, [{ id: 'sess-c', locked: false }]))).toEqual(['sess-a'])
    // recycleClosedColumn alone needs the opened id; keepColumnKeys finds it.
    expect(keys(set(cols, addSessionColumn(cols, 'sess-d', false, 1)))).toEqual(keys(settleColumnKeys(recycleClosedColumn(cols, addSessionColumn(cols, 'sess-d', false, 1), 'sess-d'))))
  })
})
