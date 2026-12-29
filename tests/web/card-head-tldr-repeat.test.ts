/**
 * A card head's line never says its title again, and is never empty while the thread has other words
 * (experiment threads_conversation_status; web/src/components/org/thread-tldr.ts headTldrOf).
 * 2026-12-17: a Board choice's card read its question twice, its title and a TLDR that was its ask,
 * which is also its title. 2026-12-18 (the approved rule, then the user's correction): the line is the
 * thread's own `latest` when it has one, else what he decides while it waits on him, else the first
 * sentence of its summary that is not the title; a line a box starts with stays (the head sums the
 * card up, the boxes are its conversation), one that is a drawn text whole gives way to the next.
 *
 * Every card kind is run with the words it draws, listed by that kind's own helper as the card
 * calls it: the node's own card (a Board choice, a letter decision, its own decision, a held ask,
 * plain, boxed), a thread of a task below (a sub-thread card, with a decision and with its question
 * row) and the chat card (full or light). The title check is the plain one he makes: the line's words
 * found again, whole words, in the title.
 *
 * Fails when a card kind's head repeats its title, goes empty while another line is there, takes a
 * drawn text whole when another line is there; when a kind stops handing its drawn words to its head
 * (the wiring below); or when any card draws a raw thread id outside the developer switch's mark
 * (ThreadIdMark, tests/web/hidden-card-lines-guard.test.ts). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { drawnOnChatCard, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, heldTldrOf, type Drawn, type HeldTldr } from '../../web/src/components/org/thread-tldr'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** The reader's own check: the line's words, case and marks aside, said again by the title: one of its sentences, or 3+ words in a row inside it. */
const wordsOf = (s: string) => (s.toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').match(/\p{Script=Han}|[\p{L}\p{N}']+/gu) ?? []).join(' ')
const sentencesOf = (s: string) => s.split(/[.?!:;]+(?=\s|$)|[\u3002\uff1f\uff01]|\n/u).map(wordsOf).filter(Boolean)
const saysTitle = (line: string, title: string) => {
  const x = wordsOf(line)
  return sentencesOf(title).includes(x) || wordsOf(title) === x || (x.split(' ').length >= 3 && ` ${wordsOf(title)} `.includes(` ${x} `))
}
const wholeOf = (line: string, drawn: readonly Drawn[]) => drawn.some((d) => !!d && wordsOf(d) === wordsOf(line))

type Kind = { kind: string; t: { title: string; state?: string; ask?: string; reply?: string; latest?: string }; ask?: string; drawn: Drawn[]; line: string | null }

const CASES: Kind[] = [
  // The red of 2026-12-17: a Board choice titled with its question, whose ask is that question, and no other words: no line.
  { kind: 'node card, Board choice (title = its question, nothing else)', t: { title: 'Net the cherries now or in May?', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }), line: null },
  // Review r1 of 2026-12-19: a card waiting on his decision says what he decides unless its ask is word for word the title.
  { kind: 'node card, Board choice with a title cut short', t: { title: 'Net the cherries now or\u2026', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }), line: 'Net the cherries now or in May?' },
  { kind: 'node card, letter decision (title = its subject)', t: { title: 'Open the garden gate to visitors this weekend?', state: 'needs', ask: 'Open the garden gate to visitors this weekend?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }), line: null },
  // Asked in other words than its title: the head says them, and the box drops its question (questionRepeatsHead).
  { kind: 'node card, letter decision whose box asks in other words', t: { title: 'Open the garden gate to visitors this weekend?', state: 'needs', ask: 'Should visitors come through the garden gate this weekend?' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: {} }), line: 'Should visitors come through the garden gate this weekend?' },
  { kind: 'node card, a title its ask holds with only filler around it', t: { title: 'Order compost for the bed', state: 'needs', ask: 'Should we order compost for the bed?' }, drawn: drawnOnNodeCard({}), line: 'Should we order compost for the bed?' },
  { kind: 'chat card, light (title = its question)', t: { title: 'Water the seedlings tonight?', state: 'needs', ask: 'Water the seedlings tonight?' }, drawn: drawnOnChatCard({ words: null }), line: null },
  // What he decides, while it waits on him: the decision box drops the question (questionRepeatsHead), never the head its line.
  { kind: 'node card, its own decision', t: { title: 'Compost order', state: 'needs', ask: 'Order 180 litres of compost or 240?\nThe bed is 4 m long.' },
    drawn: drawnOnNodeCard({ boxes: { decision: { text: 'Two sizes fit the bed.' }, open: [] }, decision: {} }), line: 'Order 180 litres of compost or 240?' },
  { kind: 'node card, a decision with no ask: its box\'s words', t: { title: 'Compost order', state: 'needs', ask: '', reply: 'Two sizes fit the bed. The 240 litre one is cheaper per litre.' },
    drawn: drawnOnNodeCard({ boxes: { decision: {}, open: [] }, decision: { summary: 'Two sizes fit the bed. The 240 litre one is cheaper per litre.' } }), line: 'Two sizes fit the bed.' },
  { kind: 'node card, a decision whose title is its ask: its box\'s own words', t: { title: 'Net the cherries now or in May?', state: 'needs', ask: 'Net the cherries now or in May?', reply: 'The birds came early. Nets cost 12 euros.' },
    drawn: drawnOnNodeCard({ boxes: { decision: { text: 'Fine mesh keeps the starlings off. It costs 12 euros.' }, open: [] }, decision: { summary: 'The birds came early. Nets cost 12 euros.' } }), line: 'Fine mesh keeps the starlings off.' },
  { kind: 'node card, a held ask drawn without boxes', t: { title: 'Rose bed', state: 'needs', ask: 'Prune the roses now?' },
    drawn: drawnOnNodeCard({ held: 'Prune the roses now?\n\nThey flowered late this year.' }), line: 'Prune the roses now?' },
  { kind: 'sub-thread card with a decision (its box holds the held ask)', t: { title: 'Berry nets', state: 'needs', ask: 'Old question' }, ask: 'Net the berries fine or coarse?',
    drawn: drawnOnPoppedCard({ ask: null, detail: 'Birds took half the crop last June.', boxes: { decision: {}, open: [] } }), line: 'Net the berries fine or coarse?' },
  { kind: 'sub-thread card, its question row says more', t: { title: 'Berry nets', state: 'needs', ask: '**Net the berries fine or coarse?**\nThe birds came back.' },
    drawn: drawnOnPoppedCard({ ask: '**Net the berries fine or coarse?**\nThe birds came back.' }), line: 'Net the berries fine or coarse?' },
  // A line a box starts with stays: the head sums the card up.
  { kind: 'node card, plain (its summary whole under the head)', t: { title: 'Tulip bed', state: 'answered', reply: '## The tulips are in. They went in at 15 cm, pointed end up.' },
    drawn: drawnOnNodeCard({ body: '## The tulips are in. They went in at 15 cm, pointed end up.' }), line: 'The tulips are in.' },
  { kind: 'node card, boxed (its summary an open box)', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.' },
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'The tulips are in. They went in at 15 cm.' }] } }), line: 'The tulips are in.' },
  { kind: 'sub-thread card, its detail', t: { title: 'Mulch', state: 'answered', reply: 'Mulched the whole bed. Two bags are left.' },
    drawn: drawnOnPoppedCard({ ask: '', detail: 'Mulched the whole bed. Two bags are left.' }), line: 'Mulched the whole bed.' },
  { kind: 'popped card with a link in its words', t: { title: 'Seed order', state: 'answered', reply: 'Ordered the seeds. They come Friday.' },
    drawn: drawnOnPoppedCard({ ask: '', summary: '[Ordered the seeds](https://example.com/seeds). They come Friday.' }), line: 'Ordered the seeds.' },
  { kind: 'chat card, full', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in. They went in at 15 cm.' },
    drawn: drawnOnChatCard({ words: 'The tulips are in. They went in at 15 cm.' }), line: 'The tulips are in.' },
  { kind: 'node card, a CJK line its body says inside a longer line', t: { title: 'Tulip bed', state: 'answered', reply: '\u90c1\u91d1\u9999\u79cd\u597d\u4e86' },
    drawn: drawnOnNodeCard({ body: '\u4eca\u5929\u90c1\u91d1\u9999\u79cd\u597d\u4e86' }), line: '\u90c1\u91d1\u9999\u79cd\u597d\u4e86' },
  // A drawn text whole gives way to the next sentence.
  { kind: 'node card, its head latest line', t: { title: 'Tulip bed', state: 'working', reply: 'Planting the last row now. Two rows are done.' },
    drawn: drawnOnNodeCard({ latest: 'Planting the last row now.' }), line: 'Two rows are done.' },
  { kind: 'node card, folded in Watching, its latest line', t: { title: 'Tulip bed', state: 'working', reply: 'Planting the last row now. Two rows are done.' },
    drawn: drawnOnNodeCard({ folded: true, latest: 'Planting the last row now.' }), line: 'Two rows are done.' },
  // Review r1 of 2026-12-20, B3: the box says it, so the head says it no second time (before: still the line).
  { kind: 'node card, a one-sentence summary a box draws whole: no line, the box says it, nothing else is left', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in.' },
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'The tulips are in.' }] } }), line: null },
  { kind: 'node card, boxed, its summary behind Earlier', t: { title: 'Tulip bed', state: 'working', reply: 'The tulip bed is planned for October. Bone meal is still to decide.' }, drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Early singles, in March.' }] } }), line: 'The tulip bed is planned for October.' },
  { kind: 'sub-thread card, boxed', t: { title: 'Mulch', state: 'answered', reply: 'Mulched the whole bed. Two bags are left.' }, drawn: drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: 'Bark, not straw.' }] } }), line: 'Mulched the whole bed.' },
  { kind: 'node card, a question under a subject title', t: { title: 'Orchard', state: 'needs', ask: 'Net the cherries now or in May?' }, drawn: drawnOnNodeCard({}), line: 'Net the cherries now or in May?' },
  { kind: 'node card, a decision folded in Watching', t: { title: 'Orchard', state: 'needs', ask: 'Net the cherries now or in May?' },
    drawn: drawnOnNodeCard({ folded: true, boxes: { decision: {}, open: [] }, decision: {}, held: 'Net the cherries now or in May?' }), line: 'Net the cherries now or in May?' },
  // Review r1 (2): a short line is not said by a title that only uses its word.
  { kind: 'node card, "No." under a title with "now"', t: { title: 'Cover the beds now', state: 'answered', reply: 'No. The frost has passed.' }, drawn: drawnOnNodeCard({}), line: 'No.' },
  { kind: 'node card, "Done." under a latest line that says done', t: { title: 'Tulip bed', state: 'answered', reply: 'Done. All four rows are in.' }, drawn: drawnOnNodeCard({ latest: 'Two rows are done' }), line: 'Done.' },
  // Review r1 (3): a title inside a line that adds words keeps them ("before Friday").
  { kind: 'node card, a title its ask holds with new words', t: { title: 'Order compost for the bed', state: 'needs', ask: 'Order compost for the bed before Friday?' }, drawn: drawnOnNodeCard({}), line: 'Order compost for the bed before Friday?' },
  { kind: 'node card, a CJK title its ask holds with new words', t: { title: '\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf', state: 'needs', ask: '\u4eca\u665a\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' }, drawn: drawnOnNodeCard({}), line: '\u4eca\u665a\u6d47\u82d7\u5e8a\u7684\u6c34\u91cf\u5417' },
  // The user's correction of 2026-12-18: the thread's own latest, always, whatever the boxes say.
  { kind: 'node card, its own latest over an ask and boxes', t: { title: 'Compost order', state: 'needs', ask: 'Order 180 litres of compost or 240?', reply: 'Two sizes fit the bed.', latest: 'Waiting on your pick of the compost size' },
    drawn: drawnOnNodeCard({ latest: 'Waiting on your pick of the compost size', boxes: { decision: { text: 'Waiting on your pick of the compost size' }, open: [] }, decision: {}, questions: ['Order 180 litres of compost or 240?'] }), line: 'Two sizes fit the bed.' },
  // 2026-12-19 (head-line-box-echo-guard.test.ts): a latest its box draws whole gives way to the next of its chain; a latest beside other words stays.
  { kind: 'node card, its own latest over an ask and a box that says more', t: { title: 'Compost order', state: 'needs', ask: 'Order 180 litres of compost or 240?', reply: 'Two sizes fit the bed.', latest: 'Waiting on your pick of the compost size' },
    drawn: drawnOnNodeCard({ boxes: { decision: { text: 'Two sizes fit the bed.' }, open: [] }, decision: {} }), line: 'Waiting on your pick of the compost size' },
  { kind: 'sub-thread card, its own latest', t: { title: 'Berry nets', state: 'answered', reply: 'Netted both rows.', latest: 'Both rows netted, fine mesh' }, drawn: drawnOnPoppedCard({ ask: '', detail: 'Netted both rows.' }), line: 'Both rows netted, fine mesh' },
  { kind: 'chat card, its own latest', t: { title: 'Tulip bed', state: 'working', reply: 'Planting now.', latest: '\u7b2c\u4e09\u884c\u5728\u79cd' }, drawn: drawnOnChatCard({ words: 'Planting now.' }), line: '\u7b2c\u4e09\u884c\u5728\u79cd' },
  { kind: 'node card, a latest that is its title word for word gives way', t: { title: 'Tulip bed', state: 'answered', reply: 'The tulips are in.', latest: 'Tulip bed' }, drawn: drawnOnNodeCard({}), line: 'The tulips are in.' },
]

describe('a card head\'s line: its own latest, else never its title again and never empty while other words are there', () => {
  it.each(CASES)('$kind', ({ t, ask, drawn, line }) => {
    const got = headTldrOf(t, { ...(ask ? { ask } : {}), drawn })
    expect(got).toBe(line)
    if (got && !t.latest) expect(saysTitle(got, t.title), `line "${got}" says the title again`).toBe(false)
  })
  it('a line that is a drawn text whole is taken only when nothing else is left', () => {
    for (const { kind, t, ask, drawn } of CASES) {
      const got = headTldrOf(t, { ...(ask ? { ask } : {}), drawn })
      if (!got || t.latest || !wholeOf(got, drawn)) continue
      const sentences = [t.reply ?? ''].flatMap((r) => r.split(/(?<=[.!?])\s+/)).map((x) => x.trim()).filter(Boolean)
      expect(sentences.filter((x) => !wholeOf(x, drawn) && !saysTitle(x, t.title)), kind).toEqual([])
    }
  })
  it('a code masked on the line is masked the same way in the words drawn', () => {
    const ask = '739204\nUse it to open the greenhouse app?'
    // The code is never on the line; its question row's words are the only ones left, so they are the line.
    expect(headTldrOf({ title: 'Greenhouse app', state: 'needs', ask }, { drawn: drawnOnPoppedCard({ ask }) })).toBe('Use it to open the greenhouse app?')
    expect(headTldrOf({ title: 'Greenhouse app', state: 'working', latest: 'Code 739204 sent' }, { drawn: drawnOnPoppedCard({}) })).not.toContain('739204')
  })
})

/** A head's `drawn` is a kind's helper call, or a name the same file sets from one (thread-tldr.ts CardDrawn: tsc refuses any other list too). */
const HELPER = /^drawnOn(NodeCard|PoppedCard|ChatCard|FoldedRow)\(/
function handsHelperList(use: string, src: string): boolean {
  const arg = use.match(/ drawn=\{([^}]*)/)?.[1]?.trim()
  if (!arg) return false
  if (HELPER.test(arg)) return true
  const made = /^[A-Za-z_]\w*$/.test(arg) ? src.match(new RegExp(`const ${arg} = ([^\\n]*)`))?.[1] : undefined
  return !!made && HELPER.test(made.trim())
}

describe('every card kind hands its head the words it draws', () => {
  it('the node\'s own card: one list from drawnOnNodeCard, its decision\'s words, its boxes and its body in it', () => {
    const src = read('web/src/components/org/OrgThreads.tsx')
    expect(src).toMatch(/<CardHeadName t=\{t\} drawn=\{headDrawn\} desc=\{desc\} hold=\{fold\.nameHeld\} line=\{headLine\} \/>/)
    const at = src.indexOf('const headDrawn = drawnOnNodeCard(')
    const made = src.slice(at, src.indexOf('});', at))
    for (const part of ['folded,', 'body: bodyWhole', 'latest: names || fold.latestHeld ? null : headLatest?.text', 'boxes: boxed ? boxes : null', 'decision: decisionKind ? { detail: heldWords?.detail, summary: desc?.text }', 'held: held && !boxed ? heldText : null']) expect(made, part).toContain(part)
    // It reads the fold, made just before it: what a folded card and a held latest line draw.
    expect(src.indexOf('const fold = useThreadFold('), 'the fold is read before the list').toBeLessThan(at)
  })
  it('a thread of a task below: one list from drawnOnPoppedCard, its question row in it on both branches', () => {
    const src = read('web/src/components/org/PoppedThreadCard.tsx')
    expect(src).toMatch(/<CardHeadName t=\{t\} title=\{readWhole \? true : state\} \{\.\.\.\(t\.heldAsk\?\.ask \? \{ ask: t\.heldAsk\.ask \} : \{\}\)\} \{\.\.\.watchKey\} drawn=\{headDrawn\} desc=\{desc\} line=\{headLine\} \/>/)
    const line = src.split('\n').find((l) => l.includes('const headDrawn = drawnOnPoppedCard('))!
    // Its question row, drawn only while it decides nothing (a decision says its question in its box), on the boxed and the plain branch.
    expect(line.match(/ask: (decides \? null : )?askRow/g)?.length, 'the question row on the boxed and the plain branch').toBe(2)
  })
  it('the chat card: its words', () => {
    const chat = read('web/src/components/sessions/chat-thread-card.tsx')
    expect(chat).toContain('<CardHeadName t={t} drawn={headDrawn} desc={headDesc} line={headLine} />')
    // Its words while drawn (none while its fold is shut, review r1 of 2026-12-19).
    expect(chat).toContain('const headDrawn = drawnOnChatCard({ words: wordsDrawn, description: !folded && !light ? description?.text : null, questions: t && decides ? questionsDrawn(t, !t.heldAsk, t.heldAsk?.ask) : [] });')
  })
  it('no CardHeadName anywhere without its card\'s drawn words, made by its kind\'s helper', () => {
    const dirs = ['web/src/components/org', 'web/src/components/sessions']
    const uses = dirs.flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.tsx')).flatMap((f) => { const src = read(`${d}/${f}`); return [...src.matchAll(/<CardHeadName\b[^>]*\/>/g)].map((m) => ({ use: `${f}: ${m[0]}`, src })) }))
    // The node's card, a thread of a task below, the chat card, a merge's record (its line from the thread
    // it went into, 2026-12-18), and a row of another task's thread under a reply (threads_ref_cards, folded as that record is).
    expect(uses.length).toBe(5)
    expect(uses.some((u) => u.use.startsWith('MergedThreadRow.tsx: <CardHeadName t={t} drawn={drawnOnFoldedRow()} />'))).toBe(true)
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

describe('a head\'s TLDR line is drawn, or not, as it was when its hold began (heldTldrOf)', () => {
  /** A head's TLDR line through renders: each step the line the card would draw now and whether it is held. */
  const walk = (steps: Array<[string | null, boolean]>): Array<string | null> => {
    let was: HeldTldr = { held: false, line: null }
    return steps.map(([now, hold]) => { const line = heldTldrOf(was, now, hold); was = { held: hold, line }; return line })
  }
  it('none at the hold\'s start: none while held, though the card stops drawing the words that said it (2026-12-18: 21 px after a decision\'s stay)', () => {
    expect(walk([[null, false], [null, true], ['Mulch the south beds.', true], ['Mulch the south beds.', false]])).toEqual([null, null, null, 'Mulch the south beds.'])
  })
  it('one at the hold\'s start: kept while held with its newest words, though the card draws them now', () => {
    expect(walk([['Water at six.', false], ['Water at six.', true], [null, true], ['Water at six, then mulch.', true], [null, false]])).toEqual(['Water at six.', 'Water at six.', 'Water at six.', 'Water at six, then mulch.', null])
  })
  it('not held: the line the card draws now, every render', () => {
    expect(walk([['Stake the beans.', false], [null, false], ['Stake the beans.', false]])).toEqual(['Stake the beans.', null, 'Stake the beans.'])
  })
  it('the node\'s card holds it for the stretch its latest line is held, and the head reads the hold through the one rule', () => {
    const fold = read('web/src/components/org/thread-fold.tsx')
    expect(fold).toMatch(/const nameHeld = inList && kept && !drawnFolded;/)
    expect(fold).toMatch(/const latestHeld = nameHeld && !had;/)
    const head = read('web/src/components/org/ConversationStatus.tsx')
    expect(head).toMatch(/const tldr = heldTldrOf\(was, now, hold, words\);/)
  })
  it('a sentence the decision\'s box leaves out for the head stays there while that box draws those words (2026-12-29: 21 px at 390 as a reply came)', () => {
    const asks = 'The bench is old. Which one goes?', was: HeldTldr = { held: false, line: 'The bench is old.', leftOut: asks }
    expect(heldTldrOf(was, 'The path is swept.', false, asks)).toBe('The bench is old.')
    expect(heldTldrOf(was, null, false, asks)).toBe('The bench is old.')
    // Another decision, or none any more: the newest line. So for words the box drew whole.
    expect(heldTldrOf(was, 'The path is swept.', false, 'Which gate goes?')).toBe('The path is swept.')
    expect(heldTldrOf(was, 'The path is swept.', false)).toBe('The path is swept.')
    expect(heldTldrOf({ held: false, line: 'The bench is old.' }, 'The path is swept.', false, asks)).toBe('The path is swept.')
  })
})
