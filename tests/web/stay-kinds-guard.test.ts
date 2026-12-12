/**
 * Guard: the table of stay kinds the browser guard walks (tests/e2e/browser/stay-kinds.ts, read by
 * thread-reply-stays.spec.ts) names every kind the source has: each press of the model
 * (web/src/components/org/ack-stay.ts and ack-stay-place.ts `export function stay*`) and each word a greyed card says
 * (stay-words.ts `export const *_WORD`), so a new kind of stay fails here until it has a case, walked
 * or left with its reason. Also: the words a held decision says beside his own words (stay-words-sent.ts)
 * are the ones stay-said.tsx draws.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { NOT_A_STAY, STAY_KINDS } from '../e2e/browser/stay-kinds'
import { blankComments } from '../helpers/source-literals'

const read = (f: string) => blankComments(fs.readFileSync(new URL(`../../web/src/components/org/${f}`, import.meta.url), 'utf8'))

describe('every kind of stay has a case in the browser guard', () => {
  it('names every press of the model', () => {
    // The model's presses live in ack-stay.ts and, for the stays with no grey of their own or a place alone, ack-stay-place.ts.
    const presses = ['ack-stay.ts', 'ack-stay-place.ts'].flatMap((f) => [...read(f).matchAll(/export function (stay[A-Z]\w*)/g)].map((m) => m[1]!))
    expect(presses.length).toBeGreaterThan(5)
    const named = new Set(Object.values(STAY_KINDS).flatMap((k) => k.press))
    expect(presses.filter((p) => !named.has(p))).toEqual([])
    // And no case names a press the source no longer has.
    expect([...named].filter((p) => !presses.includes(p))).toEqual([])
  })

  it('names every word of stay-words.ts', () => {
    const words = [...read('stay-words.ts').matchAll(/export const ([A-Z_]+)\s*=/g)].map((m) => m[1]!)
    expect(words.length).toBeGreaterThan(5)
    const named = new Set([...Object.values(STAY_KINDS).flatMap((k) => k.words), ...NOT_A_STAY])
    expect(words.filter((w) => !named.has(w))).toEqual([])
  })

  it('walks the kinds this change draws anew, and says why each other one is left', () => {
    for (const [name, k] of Object.entries(STAY_KINDS)) expect(!!k.walk !== !!k.left, `${name}: walked or left, one of them`).toBe(true)
    expect(STAY_KINDS.reply!.walk).toBeTruthy()
    expect(STAY_KINDS.choice!.walk).toBeTruthy()
  })

  it('the held decision draws its sent words from stay-words-sent.ts', () => {
    const said = read('stay-said.tsx')
    expect(said).toContain("from './stay-words-sent'")
    expect(said).toMatch(/SENT_WORD/)
  })
})
