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
 * again, whole words, in the title or anything the card draws (a sentence of it, or three words or more
 * in a row: "Done." is not said again by "Two rows are done"). Each kind also keeps a TLDR that says new
 * words: a folded card draws its head alone, and a title inside a TLDR that adds words keeps them.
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

/** The reader's own check: the TLDR's words, case and marks aside, said again by the title or a drawn text: one of its sentences, or 3+ words in a row inside it. */
const wordsOf = (s: string) => (s.toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').match(/\p{Script=Han}|[\p{L}\p{N}']+/gu) ?? []).join(' ')
const sentencesOf = (s: string) => s.split(/[.?!:;]+(?=\s|$)|[\u3002\uff1f\uff01]|\n/u).map(wordsOf).filter(Boolean)
const saysAgain = (tldr: string, title: string, drawn: readonly Drawn[]) => {
  const x = wordsOf(tldr)
  return [title, ...drawn].some((d) => !!d && (sentencesOf(d).includes(x) || wordsOf(d) === x || (x.split(' ').length >= 3 && ` ${wordsOf(d)} `.includes(` ${x} `))))
}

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
  { kind: 'node card, a title its TLDR holds with only filler around it', t: { title: 'Order compost for the bed', state: 'needs', ask: 'Should we order compost for the bed?' }, drawn: drawnOnNodeCard({}) },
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
  { kind: 'node card, folded in Watching, its latest line', t: { title: 'Tulip bed', state: 'working', reply: 'Planting the last row now. Two rows are done.' },
    drawn: drawnOnNodeCard({ folded: true, latest: 'Planting the last row now.' }) },
  // CJK reads each character as a word (invented words: "the tulips are planted" inside a longer line).
  { kind: 'node card, a CJK TLDR its body says inside a longer line', t: { title: 'Tulip bed', state: 'answered', reply: '\u90c1\u91d1\u9999\u79cd\u597d\u4e86' },
    drawn: drawnOnNodeCard({ body: '\u4eca\u5929\u90c1\u91d1\u9999\u79cd\u597d\u4e86' }) },
]

/** Cards that draw other words: the TLDR says something new and stays. */
const KEEPS: Array<Kind & { tldr: string }> = [
  { kind: 'node card, a question under a subject title, drawn nowhere else', t: { title: 'Orchard', state: 'needs', ask: 'Net the cherries now or in May?' }, drawn: drawnOnNodeCard({}), tldr: 'Net the cherries now or in May?' },
  { kind: 'node card, a short subject its TLDR names', t: { title: 'Roses', state: 'needs', ask: 'Roses need pruning now?' }, drawn: drawnOnNodeCard({}), tldr: 'Roses need pruning now?' },
  // The conversation-status spec: the summary he acknowledged sits behind Earlier, not drawn open.
  { kind: 'node card, boxed, its summary behind Earlier', t: { title: 'Tulip bed', state: 'working', reply: 'The tulip bed is planned for October. Bone meal is still to decide.' }, drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Early singles, in March.' }] } }), tldr: 'The tulip bed is planned for October.' },
  { kind: 'sub-thread card, boxed', t: { title: 'Mulch', state: 'answered', reply: 'Mulched the whole bed. Two bags are left.' }, drawn: drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: 'Bark, not straw.' }] } }), tldr: 'Mulched the whole bed.' },
  { kind: 'chat card, full, other words', t: { title: 'Tulip bed', state: 'working', reply: 'The tulip bed is planned for October.' }, drawn: drawnOnChatCard({ words: 'Plant them three times as deep as the bulb is tall.' }), tldr: 'The tulip bed is planned for October.' },
  // Review r1 (1): folded in Watching it draws no decision box, body or held ask: its question shows only here.
  { kind: 'node card, a decision folded in Watching', t: { title: 'Orchard', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ folded: true, boxes: { decision: {}, open: [] }, decision: { questions: [undefined, undefined, 'Net the cherries now or in May?'] }, held: 'Net the cherries now or in May?' }), tldr: 'Net the cherries now or in May?' },
  // Review r1 (2): a short TLDR is not said by a longer sentence that only uses its word.
  { kind: 'node card, "No." under a title with "now"', t: { title: 'Cover the beds now', state: 'answered', reply: 'No. The frost has passed.' }, drawn: drawnOnNodeCard({}), tldr: 'No.' },
  { kind: 'node card, "Done." under a latest line that says done', t: { title: 'Tulip bed', state: 'answered', reply: 'Done. All four rows are in.' }, drawn: drawnOnNodeCard({ latest: 'Two rows are done' }), tldr: 'Done.' },
  { kind: 'node card, a short CJK TLDR inside a longer line', t: { title: 'Tulip bed', state: 'answered', reply: '\u597d\u4e86' }, drawn: drawnOnNodeCard({ latest: '\u4e24\u884c\u79cd\u597d\u4e86' }), tldr: '\u597d\u4e86' },
  // Review r1 (3): a title inside a TLDR that adds words keeps them ("before Friday").
  { kind: 'node card, a title its TLDR holds with new words', t: { title: 'Order compost for the bed', state: 'needs', ask: 'Order compost for the bed before Friday?' }, drawn: drawnOnNodeCard({}), tldr: 'Order compost for the bed before Friday?' },
  // A CJK title (six characters: three words) inside its TLDR: CJK words around it are never filler ("tonight", a question mark word).
  { kind: 'node card, a CJK title its TLDR holds with new words', t: { title: '\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf', state: 'needs', ask: '\u4eca\u665a\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' }, drawn: drawnOnNodeCard({}), tldr: '\u4eca\u665a\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' },
  { kind: 'node card, a CJK title its TLDR holds with one word more', t: { title: '\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf', state: 'needs', ask: '\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' }, drawn: drawnOnNodeCard({}), tldr: '\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' },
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

/** A head's `drawn` is a kind's helper call, or a name the same file sets from one (thread-tldr.ts CardDrawn: tsc refuses any other list too). */
const HELPER = /^drawnOn(NodeCard|PoppedCard|ChatCard)\(/
function handsHelperList(use: string, src: string): boolean {
  const arg = use.match(/ drawn=\{([^}]*)/)?.[1]?.trim()
  if (!arg) return false
  if (HELPER.test(arg)) return true
  const made = /^[A-Za-z_]\w*$/.test(arg) ? src.match(new RegExp(`const ${arg} = ([^\\n]*)`))?.[1] : undefined
  return !!made && HELPER.test(made.trim())
}

describe('every card kind hands its head the words it draws', () => {
  it('the node\'s own card: one list from drawnOnNodeCard, its decision\'s question, its boxes and its body in it', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/<CardHeadName t=\{t\} drawn=\{headDrawn\} \/>/)
    const at = src.indexOf('const headDrawn = drawnOnNodeCard(')
    const made = src.slice(at, src.indexOf('});', at))
    for (const part of ['folded,', 'body: bodyWhole', 'latest: fold.latestHeld ? null : headLatest?.text', 'boxes: boxed ? boxes : null', 'questions: [held?.ask, heldQuestion, t.ask]', 'held: held && !boxed ? heldText : null']) expect(made, part).toContain(part)
    // It reads the fold, made just before it: what a folded card and a held latest line draw.
    expect(src.indexOf('const fold = useThreadFold('), 'the fold is read before the list').toBeLessThan(at)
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
  it('no CardHeadName anywhere without its card\'s drawn words, made by its kind\'s helper', () => {
    const dirs = ['web/src/components/org', 'web/src/components/sessions']
    const uses = dirs.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.tsx')).flatMap((f) => { const src = read(`${d}/${f}`); return [...src.matchAll(/<CardHeadName\b[^>]*\/>/g)].map((m) => ({ use: `${f}: ${m[0]}`, src })) }))
    expect(uses.length).toBe(3)
    for (const { use, src } of uses) expect(handsHelperList(use, src), use).toBe(true)
    // Review r1 (4): a list of the card's own making passed the old check; an empty one says the card draws nothing.
    expect(handsHelperList('X.tsx: <CardHeadName t={t} drawn={[]} />', '')).toBe(false)
    expect(handsHelperList('X.tsx: <CardHeadName t={t} drawn={[t.ask]} />', '')).toBe(false)
    expect(handsHelperList('X.tsx: <CardHeadName t={t} drawn={headDrawn} />', 'const headDrawn = [];')).toBe(false)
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
