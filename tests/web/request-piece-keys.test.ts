/** A message of a Request keeps the key it was first drawn with, whatever part of its box it plays since (request-piece-keys.ts). */
import { describe, expect, it } from 'vitest'
import { keptKeys } from '../../web/src/components/org/request-piece-keys'

const box = { key: 'tm-1' }
const own = (text?: string) => ({ key: 'tm-1/own', b: box, p: { ...(text ? { text } : {}) } })
const beside = (at: number, text: string) => ({ key: `tm-1/${at}/${text.length}`, b: box, p: { text } })
const keys = (list: ReadonlyArray<{ key: string }>) => list.map((x) => x.key)

describe('the keys of the messages of a Request', () => {
  it('stay as another message becomes the words of the box', () => {
    const kept = new Map<string, string>()
    const first = keys(keptKeys(kept, [own('The beds are dug.'), beside(2, 'Which tub?')]))
    expect(keys(keptKeys(kept, [beside(1, 'The beds are dug.'), own('Which tub?')]))).toEqual(first)
  })
  it('are no older one\'s for what comes since', () => {
    const kept = new Map<string, string>()
    const [first] = keys(keptKeys(kept, [own('The beds are dug.')]))
    const next = keys(keptKeys(kept, [beside(1, 'The beds are dug.'), own('And watered.')]))
    expect(next[0]).toBe(first)
    expect(new Set(next).size).toBe(2)
    expect(keys(keptKeys(kept, [beside(1, 'The beds are dug.'), own('And watered.')]))).toEqual(next)
  })
  it('hold for words still being written, and for none yet', () => {
    const kept = new Map<string, string>()
    for (const text of [undefined, 'The', 'The beds', 'The beds are dug.']) expect(keys(keptKeys(kept, [own(text)]))).toEqual(['tm-1/own'])
    expect(kept.size, 'its last words alone are kept').toBe(1)
  })
  it('are one each for two messages of the same words', () => {
    const all = [beside(1, 'Done.'), beside(2, 'Done.'), own('Done.')], kept = new Map<string, string>()
    const first = keys(keptKeys(kept, all))
    expect(new Set(first).size).toBe(3)
    for (let n = 0; n < 3; n++) expect(keys(keptKeys(kept, all)), 'the same at every draw').toEqual(first)
  })
})
