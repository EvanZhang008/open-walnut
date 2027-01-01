/**
 * Whatever draws the options of a decision says, with his pick, how far its card went for him and which answers of it were never on
 * his screen (web/src/components/org/words-begun.ts hadTo, had-on-screen.ts notHad): with nothing said the server reads every answer
 * that stood by then, also those he never saw. Every surface that draws options, and every place that builds a press by hand, is
 * listed here with how it says so; a new one, or one that says it no more, fails. And an answer that nothing on the page says it draws
 * is one he has not had: a card that counts its older answers in a line, or shows the newest alone, need not remember to say so.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { hadTo, hadToAnswer } from '../../web/src/components/org/words-begun'
import { drewNot, drewTime } from '../../src/core/org/box-ref.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
const count = (code: string, what: RegExp): number => (code.match(what) ?? []).length
const ORG = 'web/src/components/org'

/** `n`: how many times it draws options. `says`: by what each pick of them says what he had. `none`: why it says nothing. */
const OPTIONS: Record<string, { n: number; says?: RegExp[]; none?: string }> = {
  // A letter, a Board choice and a task's own question; the thread's own options hand the pick to the card around them.
  [`${ORG}/OrgInlineAnswer.tsx`]: { n: 5, says: [/humanReplyToLetter\([^\n]*drewTo: had/, /answerLetter\([^\n]*drewTo: drewTo\(\)/, /threadDrewTo: had/, /threadPress: \{ ask: alert\.itemId,[^\n]*\.\.\.had,/, /const drewTo = thread && hadToAnswer\(thread\)/] },
  [`${ORG}/thread-card-answer.tsx`]: { n: 2, says: [/const drewTo = hadToAnswer\(t, draft\), had = drewTo \? \{ drewTo \} : \{\};/] },
  [`${ORG}/KeptAnswer.tsx`]: { n: 1, says: [/const drewTo = hadTo\(t, [^)]*\);/, /return to\.answer\(\{ \.\.\.box, \.\.\.\(drewTo/] },
  [`${ORG}/decided-parts.tsx`]: { n: 1, none: 'a decision that is over, drawn with its keys off' },
}

it('every surface that draws options is listed, and its pick says what he had on his screen', () => {
  const found = Object.fromEntries(walk('web/src').flatMap((f) => { const n = count(read(f), /<(?:AskOptions|ThreadOptions)\b/g); return n ? [[f, n]] : [] }))
  expect(found).toEqual(Object.fromEntries(Object.entries(OPTIONS).map(([f, x]) => [f, x.n])))
  for (const [f, { says = [], none }] of Object.entries(OPTIONS)) { expect(says.length > 0 || !!none, f).toBe(true); for (const s of says) expect(read(f), `${f} says ${s}`).toMatch(s) }
})

it('a press built by hand says it too, and an answer form takes the card, never its id alone', () => {
  const bad: string[] = []
  for (const f of walk('web/src')) for (const line of read(f).split('\n')) {
    // `hold` is what a closed task left him, and `of` a question its task asks no more (actions/ask-words.tsx): both stand on no thread, and read nothing. What is handed on as it came said it where it was built.
    for (const m of line.matchAll(/threadPress: (\{[^}]*\}|\w+)/g)) if (m[1]!.startsWith('{') ? !/\bask: (?:alert\.hold|of\.id)\b/.test(m[1]!) && !/\.\.\.had\b/.test(line) : !/^(?:press|had)$/.test(m[1]!)) bad.push(`${f}: ${m[0]}`)
    if (/<(?:AskCard|OrgInlineAnswer)\b[^>]*\bthreadId=/.test(line)) bad.push(`${f}: an answer form with a thread's id and no card`)
  }
  expect(bad, 'say what he had on his screen with it (words-begun.ts hadTo)').toEqual([])
})

it('what draws an answer on a card says so, with boxes or without', () => {
  for (const f of ['thread-card-text.tsx', 'thread-card-boxes.tsx', 'ThreadCompactBox.tsx', 'EachResponse.tsx', 'thread-light-answer.tsx']) expect(read(`${ORG}/${f}`), f).toMatch(/useHadOnScreen\(/)
  // Without boxes every row of words is a CardWords, which says whose they are where this names it.
  for (const f of ['thread-reply-entries.tsx', 'thread-reply-body.tsx', 'OrgThreads.tsx']) expect(read(`${ORG}/${f}`), f).toMatch(/<WordsSayContext\.Provider value=\{/)
})

const real = { doc: Object.getOwnPropertyDescriptor(globalThis, 'document'), io: Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver') }
beforeEach(() => {
  Object.defineProperty(globalThis, 'document', { value: { elementsFromPoint: () => [], visibilityState: 'visible' }, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'IntersectionObserver', { value: class { observe() {} unobserve() {} }, configurable: true, writable: true })
})
afterEach(() => { for (const [k, d] of [['document', real.doc], ['IntersectionObserver', real.io]] as const) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k) })

it('an answer nothing on the page says it draws is one he has not had', () => {
  const at = (n: number) => `2026-05-01T10:0${n}:00.000Z`
  const replies = [
    { id: 'rp-bed1', name: 'A1', at: at(1), kind: 'answer', from: 'answer', text: 'The bed is dug.' },
    { id: 'rp-bed2', name: 'A2', at: at(2), kind: 'answer', from: 'answer', text: 'The bed is edged.', acted: { at: at(3), how: 'ack' } },
    { id: 'rp-bed3', name: 'A3', at: at(4), kind: 'update', from: 'summary', text: 'The bed is raked.' },
    { id: 'rp-bed4', name: 'A4', at: at(5), kind: 'ask', from: 'ask', text: 'Larch is cheaper.', ask: 'Larch or oak?', options: ['Larch', 'Oak'] },
  ]
  const t = { id: 'th-bed', title: 'The bed', state: 'needs', ask: 'Larch or oak?', needsAt: at(5), drawn_to: at(5), messages: [{ id: 'tm-bed', at: at(0), text: 'How is the bed?', req: 1, round: 'A', replies }] }
  const said = hadTo(t as never)
  expect(drewTime(said!)).toBe(at(5))
  expect([...drewNot(said)]).toEqual(['rp-bed1', 'rp-bed3', 'rp-bed4'])
  // The question he answers is before him, whatever draws it.
  expect([...drewNot(hadToAnswer(t as never))]).toEqual(['rp-bed1', 'rp-bed3'])
})
