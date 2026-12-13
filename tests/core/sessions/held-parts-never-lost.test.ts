/**
 * The fold of a held notice (src/core/sessions/held-notices-store.ts setFolded, capParts) never
 * pushes out a batched part (his words below a thread, a direction), whatever the count or the bytes
 * held, below HELD_ID_HARD_MAX_BYTES: past WHOLE_HELD_MAX_BYTES of words the oldest are cut to a line
 * naming their message (cutPart), since their words are on a thread or in a chat; the newest keep
 * their words, and the words held stay within the bound. A script's note (its words live nowhere
 * else) is pushed out with its fate instead; a task's own note is never pushed out. Only Walnut's own
 * notices (no id) go by the count. 2026-12-13: 3 of his thread messages copied to a stopped Main
 * (12-12) and 38 to a leader (12-09) were pushed out unread, with nothing left of them.
 */
import { describe, it, expect } from 'vitest'
import { FOLD_PARTS_MAX, HELD_ID_HARD_MAX_BYTES, WHOLE_HELD_MAX_BYTES, setFolded, type Held } from '../../../src/core/sessions/held-notices-store.js'

type P = { at: number; text: string; mid?: string; by?: string; batch?: { afterMs: number; count: number }; whole?: boolean; from?: string; title?: string; task?: string; cut?: true }

const BATCHED: Record<string, (i: number, text: string) => P> = {
  'his words below a thread': (i, text) => ({ at: i, text, mid: `tm-${i}@sid`, batch: { afterMs: 1, count: 20 }, title: `Beds (task-${i}) · thread th-${i} "Rhubarb"`, task: `task-${i}` }),
  'a direction': (i, text) => ({ at: i, text, mid: `qm-dir-${i}@sid`, by: 'walnut', batch: { afterMs: 1, count: 10 }, task: `worker-${i}` }),
}
const bytes = (p: P) => Buffer.byteLength(p.text)
const fold = (all: P[]) => {
  const slot = new Map<string, Held>()
  const out = setFolded(slot, 'k', all, 0, (parts) => parts.map((p) => (p as P).text).join('\n'), Date.now()) as P[]
  return { out, kept: (slot.get('k')!.parts ?? []) as P[] }
}

describe.each(Object.keys(BATCHED).map((k) => [k]))('%s', (kind) => {
  it.each([[4000], [300], [100]])('of %i bytes each: never pushed out; the oldest cut to a line naming it, the newest whole, the words within the bound', (size) => {
    const text = 'x'.repeat(size)
    // Past the words bound, below the hard one (past it the oldest go: tested below).
    const n = Math.min(Math.max(FOLD_PARTS_MAX * 3, Math.ceil((WHOLE_HELD_MAX_BYTES * 1.5) / size)), Math.floor((HELD_ID_HARD_MAX_BYTES * 0.9) / (size + 100)))
    const all: P[] = []
    // Walnut's own notices (no id) mixed in: only they go by the count.
    for (let i = 0; i < n; i++) all.push(BATCHED[kind]!(i, text), { at: i, text: `status ${i}` })
    const { out, kept } = fold(all)
    expect(out.every((p) => !p.mid)).toBe(true)
    expect(kept.filter((p) => p.mid).map((p) => p.mid)).toEqual(all.filter((p) => p.mid).map((p) => p.mid))
    // What the parts cost the notice (words, title, a line each): within the words bound for what was
    // cut, within the hard bound in all, short parts included.
    const cost = (p: P) => bytes(p) + Buffer.byteLength(p.title ?? '') + 64
    expect(kept.filter((p) => p.mid).reduce((b, p) => b + cost(p), 0)).toBeLessThanOrEqual(HELD_ID_HARD_MAX_BYTES)
    if (size > 300) expect(kept.filter((p) => p.mid && !p.cut).reduce((b, p) => b + cost(p), 0)).toBeLessThanOrEqual(WHOLE_HELD_MAX_BYTES)
    expect(kept.filter((p) => p.mid).at(-1)!.text).toBe(text)
    for (const p of kept.filter((x) => x.cut)) {
      expect(p.text).toContain(`message ${p.mid!.split('@')[0]}`)
      expect(bytes(p)).toBeLessThan(size)
    }
    // Held in all, cut lines included, it is no bigger than before the fold.
    expect(kept.reduce((b, p) => b + bytes(p), 0)).toBeLessThanOrEqual(all.reduce((b, p) => b + bytes(p), 0))
  })

  it('past the hard bound the oldest go, each to be recorded with its fate: the hold never grows without end', () => {
    const text = 'x'.repeat(4000)
    const n = Math.ceil((HELD_ID_HARD_MAX_BYTES * 4) / 200)
    const all: P[] = []
    for (let i = 0; i < n; i++) all.push({ ...BATCHED[kind]!(i, text), cut: true, text: 'y'.repeat(200) })
    const { out, kept } = fold(all)
    expect(out.length).toBeGreaterThan(0)
    expect(out[0]!.mid).toBe(all[0]!.mid)
    expect(kept.reduce((b, p) => b + bytes(p) + Buffer.byteLength(p.title ?? '') + 64, 0)).toBeLessThanOrEqual(HELD_ID_HARD_MAX_BYTES)
  })
})

describe('a script\'s no-reply note, whose words live nowhere else', () => {
  it('past the bound the oldest go (to be recorded dropped), never cut to a line', () => {
    const text = 'x'.repeat(2000)
    const n = Math.ceil((WHOLE_HELD_MAX_BYTES * 1.5) / text.length)
    const all: P[] = Array.from({ length: n }, (_, i) => ({ at: i, text, mid: `qm-script-${i}`, by: 'script' }))
    const { out, kept } = fold(all)
    expect(out.length).toBeGreaterThan(0)
    expect(kept.some((p) => p.cut)).toBe(false)
    expect(kept.at(-1)!.mid).toBe(`qm-script-${n - 1}`)
  })
})

describe('a task\'s own note (kept whole)', () => {
  it('is never pushed out or cut', () => {
    const all: P[] = Array.from({ length: FOLD_PARTS_MAX * 3 }, (_, i) => ({ at: i, text: 'x'.repeat(3000), mid: `qm-task-${i}`, by: 'session', whole: true, from: 'sender' }))
    const { out, kept } = fold(all)
    expect(out).toEqual([])
    expect(kept.every((p) => !p.cut)).toBe(true)
  })
})
