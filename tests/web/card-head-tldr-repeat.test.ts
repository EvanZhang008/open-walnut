/**
 * A card head's TLDR never says again what its card already draws (experiment
 * threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf). 2026-12-17: a
 * Board choice's card read its question twice, its title and a TLDR that was its ask, which is also
 * its title (thread-decision-card.spec.ts "a letter decision and a Board choice", review P8).
 *
 * Every card kind is run with the words it draws, listed by that kind's own helper as the card
 * calls it: the node's own card (a Board choice, a letter decision, its own decision, a held ask,
 * plain, boxed), a thread of a task below (a sub-thread card, with a decision and with its question
 * row) and the chat card (full or light). The check is the plain one he makes: the TLDR's words found
 * again in the title or anything the card draws. Each kind also keeps a TLDR that says new words.
 *
 * Fails when a card kind's head repeats its title, its decision's question or its body; when a kind
 * stops handing its drawn words to its head (the wiring below); or when any card draws a raw thread
 * id outside the developer switch's mark (ThreadIdMark, tests/web/hidden-card-lines-guard.test.ts).
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, type Drawn } from '../../web/src/components/org/thread-tldr'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** The reader's own check: the TLDR's words, case and end marks aside, found in the title or a drawn text. */
const flat = (s: string) => s.toLowerCase().replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').replace(/[.?!]+$/, '').trim()
const saysAgain = (tldr: string, title: string, drawn: readonly Drawn[]) => [title, ...drawn].some((d) => !!d && flat(d).includes(flat(tldr)))

type Kind = { kind: string; t: { title: string; state?: string; ask?: string; reply?: string }; ask?: string; drawn: Drawn[] }

/** Cards whose TLDR would only repeat them: each must draw none. */
const REPEATS: Kind[] = [
  // The red of 2026-12-17: a Board choice titled with its question, whose ask is that question.
  { kind: 'node card, Board choice (title = its question)', t: { title: 'Net the cherries now or in May?', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, 'Net the cherries now or in May?'] } }) },
  { kind: 'node card, Board choice with a title cut short', t: { title: 'Net the cherries now or…', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, 'Net the cherries now or in May?'] } }) },
  { kind: 'node card, letter decision (title = its subject)', t: { title: 'Open the garden gate to visitors this weekend?', state: 'needs', ask: 'Open the garden gate to visitors this weekend?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, 'Open the garden gate to visitors this weekend?'] } }) },
  { kind: 'node card, letter decision whose box asks in other words', t: { title: 'Open the garden gate to visitors this weekend?', state: 'needs', ask: 'Should visitors come through the garden gate this weekend?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, 'Should visitors come through the garden gate this weekend?'] } }) },
  { kind: 'node card, its own decision (the box draws the question)', t: { title: 'Compost order', state: 'needs', ask: 'Order 180 litres of compost or 240?\nThe bed is 4 m long.' },
    drawn: drawnOnNodeCard({ boxes: { decision: { text: 'Two sizes fit the bed.' }, open: [] }, decision: { questions: [undefined, undefined, 'Order 180 litres of compost or 240?\nThe bed is 4 m long.'] } }) },
  { kind: 'node card, a decision whose box takes the summary', t: { title: 'Compost order', state: 'needs', ask: '', reply: 'Two sizes fit the bed. The 240 litre one is cheaper per litre.' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, ''], summary: 'Two sizes fit the bed. The 240 litre one is cheaper per litre.' } }) },
  { kind: 'node card, a held ask drawn without boxes', t: { title: 'Rose bed', state: 'needs', ask: 'Prune the roses now?' },
    drawn: drawnOnNodeCard({ held: 'Prune the roses now?\n\nThey flowered late this year.' }) },
  { kind: 'node card, a title its TLDR holds', t: { title: 'Order compost for the bed', state: 'needs', ask: 'Order compost for the bed before Friday?' }, drawn: drawnOnNodeCard({}) },
  { kind: 'node card, plain (its summary whole under the head)', t: { title: 'Tulip bed', state: 'answered', reply: '## The tulips are in. They went in at 15 cm, pointed end up.' },
    drawn: drawnOnNodeCard({ body: '## The tulips are in. They went in at 15 cm, pointed end up.' }) },
  { kind: 'node card, boxed (its summary an open box)', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.' },
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'The tulips are in. They went in at 15 cm.' }] } }) },
  { kind: 'node card, its head latest line', t: { title: 'Tulip bed', state: 'working', reply: 'Planting the last row now. Two rows are done.' },
    drawn: drawnOnNodeCard({ latest: 'Planting the last row now.' }) },
  { kind: 'sub-thread card with a decision (its box draws the held ask)', t: { title: 'Berry nets', state: 'needs', ask: 'Old question' }, ask: 'Net the berries fine or coarse?',
    drawn: drawnOnPoppedCard({ ask: 'Net the berries fine or coarse?', detail: 'Birds took half the crop last June.', boxes: { decision: {}, open: [] } }) },
  { kind: 'sub-thread card, its question row', t: { title: 'Berry nets', state: 'needs', ask: '**Net the berries fine or coarse?**\nThe birds came back.' },
    drawn: drawnOnPoppedCard({ ask: '**Net the berries fine or coarse?**\nThe birds came back.' }) },
  { kind: 'sub-thread card, its detail', t: { title: 'Mulch', state: 'answered', reply: 'Mulched the whole bed. Two bags are left.' },
    drawn: drawnOnPoppedCard({ ask: '', detail: 'Mulched the whole bed. Two bags are left.' }) },
  { kind: 'popped card with a link in its words', t: { title: 'Seed order', state: 'answered', reply: 'Ordered the seeds. They come Friday.' },
    drawn: drawnOnPoppedCard({ ask: '', summary: '[Ordered the seeds](https://example.com/seeds). They come Friday.' }) },
  { kind: 'chat card, full', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.' },
    drawn: drawnOnChatCard({ words: 'The tulips are in. They went in at 15 cm.' }) },
  { kind: 'chat card, light (title = its question)', t: { title: 'Water the seedlings tonight?', state: 'needs', ask: 'Water the seedlings tonight?' }, drawn: drawnOnChatCard({ words: null }) },
]

/** Cards that draw other words: the TLDR says something new and stays. */
const KEEPS: Array<Kind & { tldr: string }> = [
  { kind: 'node card, a question under a subject title, drawn nowhere else', t: { title: 'Orchard', state: 'needs', ask: 'Net the cherries now or in May?' }, drawn: drawnOnNodeCard({}), tldr: 'Net the cherries now or in May?' },
  { kind: 'node card, a short subject its TLDR names', t: { title: 'Roses', state: 'needs', ask: 'Roses need pruning now?' }, drawn: drawnOnNodeCard({}), tldr: 'Roses need pruning now?' },
  // The conversation-status spec: the summary he acknowledged sits behind Earlier, not drawn open.
  { kind: 'node card, boxed, its summary behind Earlier', t: { title: 'Tulip bed', state: 'working', reply: 'The tulip bed is planned for October. Bone meal is still to decide.' }, drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Early singles, in March.' }] } }), tldr: 'The tulip bed is planned for October.' },
  { kind: 'sub-thread card, boxed', t: { title: 'Mulch', state: 'answered', reply: 'Mulched the whole bed. Two bags are left.' }, drawn: drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: 'Bark, not straw.' }] } }), tldr: 'Mulched the whole bed.' },
  { kind: 'chat card, full, other words', t: { title: 'Tulip bed', state: 'working', reply: 'The tulip bed is planned for October.' }, drawn: drawnOnChatCard({ words: 'Plant them three times as deep as the bulb is tall.' }), tldr: 'The tulip bed is planned for October.' },
]

describe('a card head\'s TLDR never repeats its card', () => {
  it.each(REPEATS)('$kind: no TLDR', ({ t, ask, drawn }) => {
    const tldr = headTldrOf(t, { ...(ask ? { ask } : {}), drawn })
    expect(tldr === null || !saysAgain(tldr, t.title, drawn), `TLDR "${tldr}" says again what the card draws`).toBe(true)
    expect(tldr).toBeNull()
  })
  it.each(KEEPS)('$kind: keeps its TLDR', ({ t, drawn, tldr }) => {
    expect(headTldrOf(t, { drawn })).toBe(tldr)
    expect(saysAgain(tldr, t.title, drawn)).toBe(false)
  })
  it('a code masked on the TLDR is masked the same way in the words drawn', () => {
    const ask = '739204\nUse it to open the greenhouse app?'
    expect(headTldrOf({ title: 'Greenhouse app', state: 'needs', ask }, { drawn: drawnOnPoppedCard({ ask }) })).toBeNull()
  })
})

describe('every card kind hands its head the words it draws', () => {
  it('the node\'s own card: one list from drawnOnNodeCard, its decision\'s question, its boxes and its body in it', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/<CardHeadName t=\{t\} drawn=\{headDrawn\} \/>/)
    const made = src.slice(src.indexOf('const headDrawn = drawnOnNodeCard('), src.indexOf('});', src.indexOf('const headDrawn = drawnOnNodeCard(')))
    for (const part of ['body: bodyWhole', 'latest: headLatest?.text', 'boxes: boxed ? boxes : null', 'questions: [held?.ask, heldQuestion, t.ask]', 'held: held && !boxed ? heldText : null']) expect(made, part).toContain(part)
  })
  it('a thread of a task below: one list from drawnOnPoppedCard, its question row in it on both branches', () => {
    const src = read('web/src/components/org/PoppedThreadCard.tsx')
    expect(src).toMatch(/<CardHeadName t=\{t\} title \{\.\.\.\(t\.heldAsk\?\.ask \? \{ ask: t\.heldAsk\.ask \} : \{\}\)\} drawn=\{headDrawn\} \/>/)
    const line = src.split('\n').find((l) => l.includes('const headDrawn = drawnOnPoppedCard('))!
    expect(line.match(/ask: askRow/g)?.length, 'the question row on the boxed and the plain branch').toBe(2)
  })
  it('the chat card: its words', () => {
    expect(read('web/src/components/sessions/chat-thread-card.tsx')).toContain('<CardHeadName t={t} drawn={drawnOnChatCard({ words })} />')
  })
  it('no CardHeadName anywhere without its card\'s drawn words', () => {
    const dirs = ['web/src/components/org', 'web/src/components/sessions']
    const uses = dirs.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.tsx')).flatMap((f) => [...read(`${d}/${f}`).matchAll(/<CardHeadName\b[^>]*\/>/g)].map((m) => `${f}: ${m[0]}`)))
    expect(uses.length).toBe(3)
    for (const u of uses) expect(u).toMatch(/ drawn=\{/)
  })
})

describe('no card draws a raw thread id', () => {
  it('no card file writes an id as text: only ThreadIdMark shows one, and only with the developer switch', () => {
    const dirs = ['web/src/components/org', 'web/src/components/sessions']
    const files = dirs.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.tsx')).map((f) => `${d}/${f}`))
    const hits = files.flatMap((f) => read(f).split('\n').filter((l) => />\s*\{[A-Za-z_.?!]*\.(id|thread|threadId)\}\s*</.test(l)).map((l) => `${f}: ${l.trim()}`))
    expect(hits).toEqual([])
    const mark = read('web/src/components/org/ThreadIdMark.tsx')
    expect(mark).toMatch(/if \(!on && !always\) return null/)
    expect(mark, 'the mark reads the developer switch, never an experiment').not.toMatch(/useExperimental/)
  })
})
