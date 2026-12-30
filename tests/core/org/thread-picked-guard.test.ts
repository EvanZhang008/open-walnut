/**
 * Guard: whatever settles a decision by his choice keeps what he picked with it (src/core/org/thread-picked.ts choseOn),
 * and whatever says a letter or a Board choice ended with his answer says which option, or here why there is none.
 * 2026-12-26: the page could only read his pick out of the line "You answered: ...". Read from the source.
 */
import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => path.join('src', f))
const code = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
/** Each line of the source that says it, a type's own union left out. */
const saying = (what: RegExp) => files.flatMap((f) => { const text = code(f); return what.test(text) ? text.split('\n').filter((l) => what.test(l)).map((l) => ({ f, l: l.trim() })) : [] })

it('an asking message is settled by a choice in one place', () => {
  // In thread-requests-write.ts a message of his is only told apart as a choice: settling it goes through choseOn.
  const at = saying(/how: 'choice'(?! \|)/).filter(({ f, l }) => !(f === 'src/core/org/thread-requests-write.ts' && l.includes('reactions.push(')))
  expect(at.map((x) => x.f), 'settle it with thread-picked.ts choseOn, which keeps his pick').toEqual(['src/core/org/thread-picked.ts'])
})

it('an answer in his own words is kept on the asking message in one place', () => {
  // `ended` is what tells that answer from a reply that only read the decision's words (decision-mark.ts decisionSettled).
  expect(saying(/\bended: true\b(?!;)/).filter(({ l }) => /how: 'reply'/.test(l)).map((x) => x.f), 'settle it with thread-picked.ts choseOn').toEqual(['src/core/org/thread-picked.ts'])
  const raw = saying(/\bactSettlesDecision\(/).map((x) => x.f).filter((f) => f !== 'src/core/org/decision-mark.ts')
  expect(raw.sort(), 'read a stored decision with decisionSettled: an act alone does not say his words answered it').toEqual(['src/core/org/thread-merged-back.ts', 'src/core/org/thread-requests-write.ts'])
})

/** Ends with his answer and no option, with why. */
const NO_PICK: ReadonlyArray<{ f: string; has: string; why: string }> = [
  { f: 'src/core/human-inbox/letter-threads.ts', has: 'You wrote back:', why: 'he pressed no button: his own words are the answer' },
  { f: 'src/core/human-inbox/letter-threads.ts', has: 'ack: true', why: 'he acknowledged it and chose nothing' },
  { f: 'src/core/org/choice-thread-model.ts', has: 'ack: true', why: 'he acknowledged it and chose nothing' },
]

it('a letter or a Board choice he answered says which option', () => {
  const his = saying(/\{ kind: 'his'(?:;|,)/).filter(({ l }) => !l.startsWith('|'))
  expect(his.length).toBeGreaterThan(2)
  const bare = his.filter(({ f, l }) => !/\bpick\b/.test(l) && !NO_PICK.some((x) => x.f === f && l.includes(x.has)))
  expect(bare, 'give the option he picked as `pick` (held-thread-model.ts HeldOutcome), or say in NO_PICK why there is none').toEqual([])
  for (const x of NO_PICK) expect(his.some(({ f, l }) => f === x.f && l.includes(x.has)), x.has).toBe(true)
})
