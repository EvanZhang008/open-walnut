/**
 * "This thread asks him" is read at one place (kept-question.ts asksHim, asAsked) by everything that keeps his answer on the
 * card and every field he answers in. A question his thread keeps open while its agent is at work again stands with the thread
 * in another state, so a file that read `state === 'needs'` off the thread did not know it: the picture of his answer and
 * his words were gone from the card once the server had them (2026-12-26).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ORG = join(__dirname, '../../web/src/components/org')
/** The files of a stay (what he pressed, held on the card) and of the fields, by name: a new one is read as it is added. */
const READS = /^(ack[-]stay|stay-|gone-stay|card-f(oot|ield)|thread-(decided|pressed|box-(draft|reply)|card-(field|answer|decision))|option-words|KeptAnswer|PoppedThreadCard|ThreadDecisionOnly)/
const RAW = /\bstate\s*[!=]==?\s*['"]needs['"]|['"]needs['"]\s*[!=]==?\s*[\w.?!()]*\bstate\b/
/** Reads that are no reading of what the thread asks: each with its reason. */
const OTHER: Record<string, { lines: number; why: string }> = {
  'thread-card-decision.tsx': { lines: 1, why: 'decisionKindOf is given the thread as asAsked has it' },
}

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\s\/\/ .*$/, ''))

describe('what a thread asks him', () => {
  const files = readdirSync(ORG).filter((f) => READS.test(f) && /\.tsx?$/.test(f))
  it('finds the files', () => { expect(files.length).toBeGreaterThan(20) })
  it.each(files)('%s asks asksHim, not the raw state', (f) => {
    const found = code(readFileSync(join(ORG, f), 'utf8')).filter((l) => RAW.test(l))
    expect(found.length, `read it with kept-question.ts asksHim:\n${found.join('\n')}`).toBe(OTHER[f]?.lines ?? 0)
  })
})
