/**
 * A very large answer is cut to its first rows and short texts before any of it is written out
 * (src/ops/answer.ts coarseCopy): a read of every task, 63 MB, held the server's one thread 1.1 s.
 */
import { describe, expect, it } from 'vitest'
import { agentAnswer, cutToFit } from '../../../src/ops/answer.js'

describe('a very large answer', () => {
  it('writes out only the rows it keeps', () => {
    const written = new Set<number>()
    const row = (i: number) => ({ toJSON: () => { written.add(i); return { id: `row-${i}`, text: 'plum '.repeat(30) } } })
    const out = cutToFit({ note: 'pear '.repeat(100_000), rows: Array.from({ length: 5_000 }, (_, i) => row(i)) }, 3_000) as { rows: Array<{ id: string }>; _cut: { fields: Record<string, string> } }
    expect(out.rows[0]!.id).toBe('row-0')
    expect(Math.max(...written)).toBe(39)
    const more = Number(/^(\d+) more items/.exec(out._cut.fields.rows!)![1])
    expect(more).toBe(5_000 - out.rows.length)
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(3_000)
  })

  it('keeps the newest rows of a conversation, and says how many older ones it left', () => {
    const rows = Array.from({ length: 900 }, (_, i) => ({ role: 'user', timestamp: new Date(1_790_000_000_000 + i * 1_000), text: `${i} ${'plum '.repeat(120)}` }))
    const out = cutToFit(rows, 6_000) as { result: Array<{ text: string }>; _cut: { fields: Record<string, string> } }
    expect(out.result.at(-1)!.text.startsWith('899 ')).toBe(true)
    expect(out._cut.fields.result).toContain(`${900 - out.result.length} older items`)
  })

  it('cuts one long text, a text of escapes, and leaves the value it was given as it was', () => {
    for (const text of ['plum '.repeat(200_000), '\n"'.repeat(150_000)]) {
      const value = { id: 'a-1', body: { text } }
      const out = cutToFit(value, 2_000) as { id: string }
      expect(out.id).toBe('a-1')
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(2_000)
      expect(value.body.text).toBe(text)
      expect(JSON.stringify(cutToFit(text, 2_000)).length).toBeLessThanOrEqual(2_000)
    }
  })

  it('gives a value that holds itself back at once, as it is', () => {
    const root: { byId: Record<string, unknown> } = { byId: {} }
    for (let i = 0; i < 200; i++) root.byId[`k${i}`] = { parent: root }
    expect(() => cutToFit(root, 3_000)).toThrow(TypeError)
    expect(agentAnswer({ name: 'any_op', tags: [] } as unknown as Parameters<typeof agentAnswer>[0], {}, root)).toBe(root)
  })

  it('reads a value by its own toJSON', () => {
    class Plot { private soil = 'clay '.repeat(150_000); toJSON() { return { id: 'plot-1', text: this.soil } } }
    const out = cutToFit(new Plot(), 3_000) as Record<string, unknown>
    expect(out.id).toBe('plot-1')
    expect(out.soil).toBeUndefined()
  })
})
