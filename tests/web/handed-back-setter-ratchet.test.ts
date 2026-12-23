/**
 * No new state setter is handed a function that may give back the value held:
 * `setX((prev) => (same ? prev : next))`.
 *
 * It looks free, since React starts no render for it, but React keeps the call in the hook's queue
 * and runs the component once more for it at a later draw (web/src/hooks/useSetOnChange.ts tells
 * the rule). 2026-12-23: the task store's folder registry and the chat panel's title row did this,
 * and left five calls on a page at rest (tests/e2e/browser/page-held-at-rest.ts).
 *
 * Instead: useSetOnChange (web/src/hooks/useSetOnChange.ts), or useHeldState
 * (web/src/hooks/held-state.ts) with a `keep` for a value compared by content or a write that
 * builds on the last one. Both make no call when nothing changed.
 *
 * Counted per file by tests/helpers/handed-back-setter-scan.ts and pinned in
 * handed-back-setter-ratchet.counts.json. Ratchet: counts only fall. A file that fell is lowered
 * in the pin file (the failure prints the row). Not every call pinned is one that repeats: the
 * pins say where the form is, not that each costs a draw.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { handedBackRows, handedBackSetters } from '../helpers/handed-back-setter-scan'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const PINS = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'handed-back-setter-ratchet.counts.json'), 'utf8')) as Record<string, number>

describe('setters handed a function that may give the held value back (web/src)', () => {
  const rows = handedBackRows(ROOT)

  it('no file has more than its pin', () => {
    const grew = Object.entries(rows).filter(([f, lines]) => lines.length > (PINS[f] ?? 0))
      .map(([f, lines]) => `${f}: ${lines.length} (pin ${PINS[f] ?? 0}), at lines ${lines.join(', ')}`)
    expect(grew, 'a new setter handed a function that may give the held value back: use useSetOnChange or useHeldState (web/src/hooks/held-state.ts)').toEqual([])
  })

  it('a file that fell is lowered in the pin file', () => {
    const fell = Object.entries(PINS).filter(([f, pin]) => (rows[f]?.length ?? 0) < pin)
      .map(([f]) => (rows[f] ? `"${f}": ${rows[f].length}` : `"${f}": remove the row`))
    expect(fell, 'lower these rows in tests/web/handed-back-setter-ratchet.counts.json').toEqual([])
  })

  it('counts each form it guards and leaves the others alone', () => {
    const count = (s: string) => handedBackSetters('Fake.tsx', s).length
    for (const held of [
      'setX((prev) => (prev === next ? prev : next))',
      'setX(p => same(p, n) ? p : n)',
      'setX((prev) => { if (prev === next) return prev; return next })',
      'setX(function (prev) { return ok ? next : prev })',
      'setX((prev) => prev ?? next)',
      'setX((prev) => keepEqual(prev, next))',
      'setX((prev: Row[]) => (changed ? next : prev) as Row[])',
      'api.setX((prev) => prev)',
    ]) expect(count(held), held).toBe(1)
    for (const free of [
      'setX(next)',
      'setX((n) => n + 1)',
      'setX((prev) => !prev)',
      'setX((prev) => ({ ...prev, a: 1 }))',
      'setX((prev) => prev.map((row) => { return row }))',
      'setX((prev) => (prev ? null : next))',
      'setX(() => kept)',
      'rows.map((prev) => prev)',
      '// setX((prev) => prev)',
    ]) expect(count(free), free).toBe(0)
  })
})
