/**
 * A card's head line is never read again as the opening of a box under it (2026-12-19, QA on the
 * user's data: a card whose stored `latest` was word for word the first sentence of its newest reply
 * read that sentence under the title and again in the reply box; his rules of 12-18: the thread's own
 * TLDR is always shown, nothing is read twice). web/src/components/org/thread-tldr.ts headTldrOf and
 * bodyWithoutHead; the cards hand the line to their boxes through CardHeadLine (thread-card-text.tsx).
 *
 * The rule: the head keeps its line; a reply, answer or summary whose leading sentence(s) say the line
 * word for word draws from the next sentence on; one that is nothing but the line keeps its words and
 * the head takes the next candidate of its chain (or no line); the folded row, drawing no reply, keeps
 * the line. Every card kind is run with the words it draws, listed by that kind's own helper, and each
 * box is drawn as the card draws it (title out, then the head's line out). The check is the reader's
 * own: the box's leading sentences, read whole words, never say the head's line.
 *
 * Review r1 of 2026-12-19: the boxes read the line the head DRAWS (useHeadLine, held while the head is
 * held), only what a card draws counts (a shut fold, closed Load earlier: not; entries drawn without
 * boxes: yes), the line taken after the latest gave way is never the question the decision box draws,
 * a streaming box draws as it comes, and a colon or a semicolon never ends the opening.
 *
 * Fails when any card kind draws its head line again as a box's opening, empties a box, reads a
 * sentence nowhere (a held head with a box that dropped it), or when a card that names its thread
 * stops handing the line it draws to the words it draws. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { bodyWithoutHead, bodyWithoutTitle, drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, everyBoxText, headTldrOf, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'

// The head names its thread (threads_conversation_status) in the hold case below.
vi.mock('@/hooks/useExperimental', async (orig) => ({ ...(await orig<object>()), useExperimental: () => true }))

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

/** The reader's own words: case, marks and a link's target aside. */
const wordsOf = (s: string) => s.toLowerCase().replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').match(/\p{Script=Han}|[\p{L}\p{N}']+/gu) ?? []
/** Does the drawn text open with the line: its first n sentences, together, the line's words. */
function opensWith(drawn: string, line: string): boolean {
  const want = wordsOf(line).join(' ')
  const sentences = drawn.split(/(?<=[.?!:;\u3002\uff1f\uff01])\s+|\n+/u).map((x) => wordsOf(x)).filter((w) => w.length)
  let got: string[] = []
  for (const s of sentences) {
    got = [...got, ...s]
    if (got.join(' ') === want) return true
    if (got.length > want.split(' ').length) return false
  }
  return false
}

const LATEST_AT = '2026-12-19T09:00:00.000Z'
const DESC = { at: '2026-12-19T08:00:00.000Z' }

type Kind = {
  kind: string; t: HeadThread; ask?: string; drawn: CardDrawn
  /** The reply texts its boxes draw, as stored. */
  boxes: string[]
  /** The line the head draws. */
  line: string | null
}

const mulch = 'Two beds are mulched. The third waits for rain.'
const only = 'Two beds are mulched.'
const thread = (reply: string, extra: Partial<HeadThread> = {}): HeadThread => ({ title: 'Mulch the rose beds', state: 'answered', reply, latest: only, latest_at: LATEST_AT, ...extra })

const CASES: Kind[] = [
  // The red of 2026-12-19: its latest is its newest reply's first sentence.
  { kind: 'node card, boxed (formal), its newest box opens with its latest', t: thread(mulch),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Bark from the yard.' }, { text: mulch }] } }), boxes: ['Bark from the yard.', mulch], line: only },
  { kind: 'node card, boxed, a box that opens with the title then the latest', t: thread(`Mulch the rose beds\n\n${mulch}`),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: `Mulch the rose beds\n\n${mulch}` }] } }), boxes: [`Mulch the rose beds\n\n${mulch}`], line: only },
  { kind: 'node card, boxed, a bold first sentence', t: thread(`**${only}** The third waits for rain.`),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: `**${only}** The third waits for rain.` }] } }), boxes: [`**${only}** The third waits for rain.`], line: only },
  { kind: 'node card, boxed, a heading that holds the latest and more', t: thread(`## ${mulch}`),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: `## ${mulch}` }] } }), boxes: [`## ${mulch}`], line: only },
  { kind: 'node card, boxed, a latest of two sentences the box opens with', t: thread(`${mulch} Straw is left over.`, { latest: mulch }),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: `${mulch} Straw is left over.` }] } }), boxes: [`${mulch} Straw is left over.`], line: mulch },
  // A box that is nothing but the line keeps it: the head takes the next of its chain.
  { kind: 'node card, boxed, a box that is only its latest: the head takes its summary\'s next sentence', t: thread(mulch),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: only }] } }), boxes: [only], line: 'The third waits for rain.' },
  { kind: 'node card, boxed, a box that is only its latest and nothing else: no line', t: thread(only),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: only }] } }), boxes: [only], line: null },
  { kind: 'node card, plain, its summary drawn under the head', t: thread(mulch), drawn: drawnOnNodeCard({ body: mulch }), boxes: [mulch], line: only },
  // No latest: the chain's line, and the box under it draws from its next sentence on.
  { kind: 'node card, boxed, no latest: its summary\'s first sentence', t: thread(mulch, { latest: undefined, latest_at: undefined }),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: mulch }] } }), boxes: [mulch], line: only },
  { kind: 'sub-thread card, boxed', t: thread(mulch), drawn: drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: mulch }] } }), boxes: [mulch], line: only },
  { kind: 'sub-thread card, its detail', t: thread(mulch), drawn: drawnOnPoppedCard({ ask: '', detail: mulch }), boxes: [mulch], line: only },
  { kind: 'sub-thread card, a link in its summary', t: thread(`[${only}](https://example.com/beds) The third waits for rain.`),
    drawn: drawnOnPoppedCard({ ask: '', summary: `[${only}](https://example.com/beds) The third waits for rain.` }), boxes: [`[${only}](https://example.com/beds) The third waits for rain.`], line: only },
  { kind: 'chat card, full', t: thread(mulch), drawn: drawnOnChatCard({ words: mulch }), boxes: [mulch], line: only },
  { kind: 'chat card, its words only the latest', t: thread(mulch), drawn: drawnOnChatCard({ words: only }), boxes: [only], line: 'The third waits for rain.' },
  // Drawn without boxes (threads_card_boxes off): its entries, each its own row (review r1, P2).
  { kind: 'node card without boxes, an entry that opens with its latest', t: thread(mulch), drawn: drawnOnNodeCard({ entries: [mulch] }), boxes: [mulch], line: only },
  { kind: 'node card without boxes, an entry that is only its latest', t: thread(mulch), drawn: drawnOnNodeCard({ entries: ['Bark from the yard.', only] }), boxes: ['Bark from the yard.', only], line: 'The third waits for rain.' },
  { kind: 'sub-thread card, its entries (ThreadReplyBody)', t: thread(mulch), drawn: drawnOnPoppedCard({ ask: '', detail: mulch, entries: [mulch] }), boxes: [mulch], line: only },
  { kind: 'sub-thread card, an entry that is only its latest', t: thread(mulch), drawn: drawnOnPoppedCard({ ask: '', detail: mulch, entries: [only] }), boxes: [only], line: 'The third waits for rain.' },
  // Load earlier open: its boxes are drawn and count.
  { kind: 'node card, boxed, Load earlier open: an earlier box that is only its latest', t: thread(mulch),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Bark from the yard.' }], earlier: [{ text: only }] }, earlierOpen: true }), boxes: ['Bark from the yard.', only], line: 'The third waits for rain.' },
  { kind: 'sub-thread card, boxed, Load earlier open: an earlier box that opens with its latest', t: thread(mulch),
    drawn: drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: 'Bark from the yard.' }], earlier: [{ text: mulch }] }, earlierOpen: true }), boxes: ['Bark from the yard.', mulch], line: only },
  { kind: 'node card, a CJK latest its box opens with', t: thread('\u4e24\u5757\u82b1\u575b\u94fa\u597d\u4e86\u3002\u7b2c\u4e09\u5757\u7b49\u96e8\u3002', { latest: '\u4e24\u5757\u82b1\u575b\u94fa\u597d\u4e86\u3002' }),
    drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: '\u4e24\u5757\u82b1\u575b\u94fa\u597d\u4e86\u3002\u7b2c\u4e09\u5757\u7b49\u96e8\u3002' }] } }), boxes: ['\u4e24\u5757\u82b1\u575b\u94fa\u597d\u4e86\u3002\u7b2c\u4e09\u5757\u7b49\u96e8\u3002'], line: '\u4e24\u5757\u82b1\u575b\u94fa\u597d\u4e86\u3002' },
]

describe('no card kind draws its head line again as a box\'s opening', () => {
  it.each(CASES)('$kind', ({ t, ask, drawn, boxes, line }) => {
    const head = headTldrOf(t, { ...(ask ? { ask } : {}), drawn, desc: DESC })
    expect(head).toBe(line)
    for (const box of boxes) {
      const shown = bodyWithoutHead(bodyWithoutTitle(box, t.title), head)
      // Never emptied: a box keeps words.
      expect(shown.trim(), box).not.toBe('')
      if (head) expect(opensWith(shown, head), `"${shown}" under "${head}"`).toBe(false)
    }
  })

  // With no latest, a card whose every word is one box: the box says it, the head says it no second time
  // (review r1 of 2026-12-20, B3: the one-sentence summary's fallback said the box's words at once; before
  // 12-18 it kept that line, the 12-18 rule of a line on every card). The box keeps its words.
  it('no latest, a one-sentence summary its box draws whole: no head line, the box keeps its words', () => {
    const t = thread(only, { latest: undefined, latest_at: undefined })
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: only }] } }), desc: DESC })).toBeNull()
    expect(bodyWithoutHead(only, null)).toBe(only)
  })

  it('the folded row, drawing no reply, keeps the thread\'s own line', () => {
    expect(headTldrOf(thread(only), { drawn: drawnOnFoldedRow(), desc: DESC })).toBe(only)
  })

  // Only what is drawn counts (review r1, P2).
  it('a folded chat card, its fold shut, draws no words: its head keeps its latest', () => {
    expect(headTldrOf(thread(mulch), { drawn: drawnOnChatCard({ words: null }), desc: DESC })).toBe(only)
    expect(read('web/src/components/sessions/chat-thread-card.tsx')).toMatch(/const wordsDrawn = folded && !opened \? null : shown;\n\s+const headDrawn = drawnOnChatCard\(\{ words: wordsDrawn,/)
  })
  it('Load earlier shut: its boxes are not drawn, the head keeps its latest', () => {
    const drawn = drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Bark from the yard.' }], earlier: [{ text: only }] }, earlierOpen: false })
    expect(headTldrOf(thread(mulch), { drawn, desc: DESC })).toBe(only)
    const popped = drawnOnPoppedCard({ ask: '', boxes: { decision: null, open: [{ text: 'Bark from the yard.' }], earlier: [{ text: only }] } })
    expect(headTldrOf(thread(mulch), { drawn: popped, desc: DESC })).toBe(only)
  })
  it('a sub-thread card drawing its entries does not draw its detail: a detail that is only its latest is not counted', () => {
    expect(headTldrOf(thread(only), { drawn: drawnOnPoppedCard({ ask: '', detail: only, entries: [mulch] }), desc: DESC })).toBe(only)
  })

  // Review r1, P3: the line after its latest gave way is never the question its decision box draws.
  it('a latest its decision box draws whole: the head takes the next line, never the box\'s question', () => {
    const t = { title: 'Compost order', state: 'needs', ask: 'Order 180 litres of compost or 240?', reply: 'Two sizes fit the bed.', latest: 'Waiting on your pick of the compost size', latest_at: LATEST_AT }
    const boxes = { decision: { text: 'Waiting on your pick of the compost size' }, open: [] }
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ boxes, decision: {}, questions: [t.ask] }), desc: DESC })).toBe('Two sizes fit the bed.')
    expect(headTldrOf(t, { drawn: drawnOnPoppedCard({ ask: null, boxes, questions: [t.ask] }), desc: DESC })).toBe('Two sizes fit the bed.')
    // With nothing else left: no line.
    expect(headTldrOf({ ...t, reply: undefined }, { drawn: drawnOnNodeCard({ boxes, decision: {}, questions: [t.ask] }), desc: DESC })).toBe(null)
  })
})

// Review r1, P1: the box reads the line the head draws, held while the head is held.
describe('the line the head draws is the one its boxes read, through a hold', () => {
  let root: { render: (n: unknown) => void; unmount: () => void } | null = null
  beforeAll(() => {
    const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
    const g = globalThis as unknown as Record<string, unknown>
    g.window = dom.window
    g.document = dom.document
    g.Node = dom.window.Node
    g.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => { if (root) { await act(async () => { root!.unmount() }); root = null } })

  it('a head held empty while a new answer comes with a new latest: the box draws that sentence, so it is read somewhere', async () => {
    const { useHeadLine } = await import('../../web/src/components/org/ConversationStatus')
    let seen: { line: string | null; box: string } = { line: null, box: '' }
    function Card({ t, box, hold }: { t: HeadThread; box: string; hold: boolean }) {
      const line = useHeadLine(t as never, { drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: box }] } }), desc: DESC, hold })
      seen = { line, box: bodyWithoutHead(bodyWithoutTitle(box, t.title), line) }
      return null
    }
    root = createRoot(document.createElement('div'))
    // Its only box is its latest: the head has no line.
    await act(async () => { root!.render(createElement(Card, { t: thread(only), box: only, hold: false })) })
    expect(seen.line).toBe(null)
    // He follows up; the turn holds the head (its line as it was: none). The answer comes with its latest.
    await act(async () => { root!.render(createElement(Card, { t: thread(only), box: only, hold: true })) })
    await act(async () => { root!.render(createElement(Card, { t: thread(mulch), box: mulch, hold: true })) })
    expect(seen.line, 'the head still held empty').toBe(null)
    expect(seen.box, 'the box keeps the sentence the head does not draw').toBe(mulch)
    // The hold ends: the head draws its latest, the box from its next sentence on.
    await act(async () => { root!.render(createElement(Card, { t: thread(mulch), box: mulch, hold: false })) })
    expect(seen).toEqual({ line: only, box: 'The third waits for rain.' })
  })
})

describe('bodyWithoutHead: only a leading run of whole sentences, never more', () => {
  it.each([
    ['the line inside a longer sentence', 'Two beds are mulched with bark. The third waits.', only],
    ['a list that opens with it', `- ${only}\n- The third waits.`, only],
    ['code that opens with it', '```\nTwo beds are mulched.\n```\nThe third waits.', only],
    ['the line later in the reply', `The third waits. ${only}`, only],
    ['nothing but the line', only, only],
    ['no head line', mulch, null],
  ])('%s stays whole', (_n, text, head) => {
    expect(bodyWithoutHead(text, head)).toBe(text)
  })
  it('a colon or a semicolon never ends the opening (review r1): what follows is the same sentence', () => {
    expect(bodyWithoutHead('Yes: two beds are mulched.', 'Yes')).toBe('Yes: two beds are mulched.')
    expect(bodyWithoutHead('Two beds are mulched; the third waits.', only)).toBe('Two beds are mulched; the third waits.')
  })
  it.each([
    ['plain', mulch, 'The third waits for rain.'],
    ['the next paragraph', `${only}\n\nThe third waits for rain.`, 'The third waits for rain.'],
    ['bold that runs on', `**${only} The third waits.**`, '**The third waits.**'],
    ['a heading', `## ${mulch}`, '## The third waits for rain.'],
    ['case and marks aside', `two beds ARE mulched! The third waits for rain.`, 'The third waits for rain.'],
  ])('%s draws from the next sentence on', (_n, text, want) => {
    expect(bodyWithoutHead(text, only)).toBe(want)
  })
})

describe('every card that names its thread hands its line to what it draws', () => {
  it('the two components every box and answer draws through read CardHeadLine', () => {
    const text = read('web/src/components/org/thread-card-text.tsx')
    expect(text).toMatch(/export const CardHeadLine = createContext/)
    expect(text).toMatch(/bodyWithoutHead\(bodyWithoutTitle\(/)
    expect(read('web/src/components/org/thread-reply-card.tsx')).toMatch(/const text = bodyWithoutHead\(bodyWithoutTitle\(given, title\), writing \? null : head\);/)
    // A streaming box draws as it comes (review r1, P3): its opening goes once the turn ended.
    expect(read('web/src/components/org/card-live-words.tsx')).toMatch(/<ThreadReplyDescription text=\{words\} title=\{t\.title\} source=\{[^\n]*\} writing \/>/)
    // The boxes behind Load earlier open with the card's own state, which its head reads.
    expect(read('web/src/components/org/thread-card-boxes.tsx')).toMatch(/const \[earlierOpen, setEarlierOpen\] = useContext\(CardEarlierOpen\) \?\? own;/)
  })
  // Each file that draws a card head: how its line reaches the words under it. A new one must be listed.
  const WIRED: Record<string, RegExp[]> = {
    // One line from useHeadLine: the head draws it (`line`), its replies read it.
    'web/src/components/org/OrgThreads.tsx': [/const headLine = useHeadLine\(t, \{ drawn: headDrawn, desc, hold: fold\.nameHeld \}\);/, /<CardHeadName t=\{t\} drawn=\{headDrawn\} desc=\{desc\} hold=\{fold\.nameHeld\} line=\{headLine\} \/>/, /<CardHeadLine\.Provider value=\{headLine\}>\n\s+<CardEarlierOpen\.Provider value=\{earlier\}>/, /bodyWithoutHead\(summaryShown, headLine\)/, /earlierOpen,/],
    'web/src/components/org/PoppedThreadCard.tsx': [/const headLine = useHeadLine\(t, /, /drawn=\{headDrawn\} desc=\{desc\} line=\{headLine\} \/>/, /<CardHeadLine\.Provider value=\{headLine\}>\n\s+<CardEarlierOpen\.Provider value=\{earlier\}>/, /bodyWithoutHead\(detailShown, headLine\)/, /entries: entriesDrawn/],
    // Its head line is read over the same words its CardHeadName is handed.
    'web/src/components/sessions/chat-thread-card.tsx': [/bodyWithoutHead\(shown, headLine\)/, /const lineNow = useHeadLine\(t, \{ drawn: headDrawn, desc: headDesc \}\);/, /const lineLive = past \|\| going \|\| \(lineThen && t && lineBeforeReply\(t, rowAt, lineThen\)\) \? lineThen : lineNow;/, /const ownLine = over \? \(lineAsked\.current === undefined \? lineThen : lineAsked\.current\) : lineLive;/, /const headLine = askedBelow \? null : ownLine;/, /<CardHeadName t=\{t\} drawn=\{headDrawn\} desc=\{headDesc\} line=\{headLine\} \/>/],
    // A closed reference row draws its head's line alone, or its latest line when it has none.
    // Its state is the open card's, from the same inputs (2026-12-22: folded it said Done over a card that said Need you to read).
    'web/src/components/sessions/ChatThreadRef.tsx': [/useHeadBadge\(t \? threadBadge\(t, true, now, working, backing, shared\) : null, useHeadStatus\(t\)\)/, /const headLine = useHeadLine\(t, \{ drawn: headDrawn \}, open\);/, /headLine \? '' : refLineOf\(t!\)/, /<CardHeadName t=\{t\} drawn=\{headDrawn\} line=\{headLine\} \/>/],
    // A merged record's row draws no reply under its head.
    'web/src/components/org/MergedThreadRow.tsx': [/drawnOnFoldedRow\(\)/],
  }
  it.each(Object.entries(WIRED))('%s', (file, rules) => {
    const src = read(file)
    for (const r of rules) expect(src, String(r)).toMatch(r)
  })
  it('no other file draws a card head', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (/\.tsx$/.test(e.name) && read(rel).includes('<CardHeadName')) found.push(rel)
      }
    }
    walk('web/src')
    expect(found.sort()).toEqual(Object.keys(WIRED).sort())
  })
})

// Review r1 of 2026-12-20, B3: a thread with no Description takes its summary's first sentence as its line
// (the approved fallback). When a box draws that summary whole (shown, or behind Load earlier, one press
// away) the head never says it too: the sentence is skipped, and with nothing else left there is no line.
describe('the summary fallback never says what a box draws whole', () => {
  // A summary of its own (no replyIs: not a part of a reply filed again, which is never the line) and no description.
  const t: HeadThread = { title: 'Mulch for the roses', state: 'answered', reply: 'The bark is delivered and spread.' } as HeadThread
  const box = { text: 'The bark is delivered and spread.' }
  it.each([
    ['in an open box', { decision: null, open: [box], earlier: [] }, false],
    ['behind Load earlier, shut', { decision: null, open: [{ text: 'Five centimetres, clear of the stems.' }], earlier: [box] }, false],
    ['behind Load earlier, open', { decision: null, open: [{ text: 'Five centimetres, clear of the stems.' }], earlier: [box] }, true],
  ] as const)('%s', (_name, boxes, earlierOpen) => {
    const drawn = drawnOnNodeCard({ boxes, earlierOpen })
    expect(headTldrOf(t, { drawn })).not.toBe(box.text)
  })
  it('a summary sentence no box draws stays the line', () => {
    const drawn = drawnOnNodeCard({ boxes: { decision: null, open: [{ text: 'Five centimetres, clear of the stems.' }], earlier: [] } })
    expect(headTldrOf(t, { drawn })).toBe('The bark is delivered and spread.')
  })
  // Review r2 of 2026-12-20, finding 3: a summary of several sentences drawn as one box. A box leaves out a
  // head line it opens with (bodyWithoutHead), so that one may be the line; one it says further in never is.
  const many: HeadThread = { title: 'Mulch for the roses', state: 'answered', reply: 'The bark is delivered. It is spread five centimetres deep.' } as HeadThread
  it.each([
    ['drawn whole: the box opens with the line and leaves it out', 'The bark is delivered. It is spread five centimetres deep.', 'The bark is delivered.'],
    ['its first sentence inside the box, not its opening', 'Spread it before the rain. The bark is delivered.', 'It is spread five centimetres deep.'],
    ['every sentence inside the box', 'Good news. The bark is delivered. It is spread five centimetres deep.', null],
  ] as const)('a multi-sentence summary, a box %s: the line is never read twice', (_name, text, line) => {
    const boxes = { decision: null, open: [{ text }], earlier: [] }
    const head = headTldrOf(many, { drawn: drawnOnNodeCard({ boxes }) })
    expect(head).toBe(line)
    if (head) expect(bodyWithoutHead(text, head).includes(head), `"${bodyWithoutHead(text, head)}" under "${head}"`).toBe(false)
    expect(headTldrOf(many, { drawn: drawnOnPoppedCard({ boxes }) })).toBe(head)
    // Review r2 finding 4: the folded row is handed the same box words, so folded and open say one line.
    expect(headTldrOf(many, { drawn: drawnOnFoldedRow(undefined, everyBoxText(boxes)) })).toBe(head)
  })
  it('the folded rows hand their card\'s box words to their line (review r2 finding 4)', () => {
    // Handed nothing, the row says the summary's first sentence, which the open card's box says inside its words.
    expect(headTldrOf(many, { drawn: drawnOnFoldedRow() })).toBe('The bark is delivered.')
    expect(read('web/src/components/org/thread-fold.tsx')).toContain('drawnOnFoldedRow(description, boxWords)')
    for (const f of ['OrgThreads.tsx', 'PoppedThreadCard.tsx']) {
      const card = read(`web/src/components/org/${f}`)
      expect(card, f).toMatch(/<ThreadFoldedItem t=\{t\}[^\n]*boxWords: headBoxWords/)
      expect(card, `${f}: its boxes' own words`).toMatch(/const headBoxWords = useMemo\(\(\) => everyBoxText\(/)
    }
  })
})
