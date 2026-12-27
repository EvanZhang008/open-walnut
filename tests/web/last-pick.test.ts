/** His last press on a decision counts (web/src/components/org/last-pick.ts), whatever is on its way as he presses. Invented garden words. */
import { describe, expect, it } from 'vitest'
import { sendPick } from '../../web/src/components/org/last-pick'

let n = 0
/** A decision he picked "gravel" on, its sends held until `answer`. */
function decision() {
  const key = `th-path\n${n += 1}`, sent: string[] = [], held: Array<(ok: boolean) => void> = []
  const press = (label: string) => sendPick(key, label, 'gravel', () => { sent.push(label); return new Promise<boolean>((r) => { held.push(r) }) })
  const answer = async (ok: boolean) => { held.shift()!(ok); for (let i = 0; i < 6; i++) await Promise.resolve() }
  return { sent, press, answer }
}

describe('two picks of one decision, the second before the server answered the first', () => {
  it('go one after the other, the last one last; one between them never goes', async () => {
    const d = decision(), all = [d.press('bark'), d.press('slate'), d.press('sand')]
    expect(d.sent).toEqual(['bark'])
    await d.answer(true)
    expect(d.sent).toEqual(['bark', 'sand'])
    await d.answer(true)
    expect(await Promise.all(all)).toEqual([true, true, true])
  })
  it('the one the server has by then is not told again', async () => {
    const d = decision(), all = [d.press('bark'), d.press('slate'), d.press('bark')]
    await d.answer(true)
    expect(await Promise.all(all)).toEqual([true, true, true])
    expect(d.sent).toEqual(['bark'])
  })
  it('back to the pick that stands as the change was refused: nothing more goes', async () => {
    const d = decision(), all = [d.press('bark'), d.press('gravel')]
    await d.answer(false)
    expect(await Promise.all(all)).toEqual([true, true])
    expect(d.sent).toEqual(['bark'])
  })
  it('the first refused, the last still goes; both refused, both say so, the last one first', async () => {
    const a = decision(), all = [a.press('bark'), a.press('slate')]
    await a.answer(false)
    expect(a.sent).toEqual(['bark', 'slate'])
    await a.answer(true)
    expect(await Promise.all(all)).toEqual([true, true])
    const b = decision(), told: string[] = []
    const both = [b.press('bark').then((ok) => told.push(`bark ${ok}`)), b.press('slate').then((ok) => told.push(`slate ${ok}`))]
    await b.answer(false)
    await b.answer(false)
    await Promise.all(both)
    expect(told).toEqual(['slate false', 'bark false'])
  })
  it.each([3, 4, 5])('%i refused: each says so after every one pressed later, so each takes off its own mark', async (many) => {
    const d = decision(), told: number[] = []
    const all = Array.from({ length: many }, (_, i) => d.press(`choice ${i}`).then((ok) => { expect(ok).toBe(false); told.push(i) }))
    await d.answer(false)
    await d.answer(false)
    await Promise.all(all)
    expect(told).toEqual(Array.from({ length: many }, (_, i) => many - 1 - i))
  })
  it('a press after all of it is a press of its own', async () => {
    const d = decision(), first = d.press('bark')
    await d.answer(true)
    await first
    const next = d.press('slate')
    expect(d.sent).toEqual(['bark', 'slate'])
    await d.answer(true)
    expect(await next).toBe(true)
  })
})
