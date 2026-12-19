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
 * Fails when any card kind draws its head line again as a box's opening, empties a box, or when a card
 * that names its thread stops handing its line to the words it draws. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bodyWithoutHead, bodyWithoutTitle, drawnOnChatCard, drawnOnFoldedRow, drawnOnNodeCard, drawnOnPoppedCard, headTldrOf, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'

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

  // The bound of this rule: with no latest, a card whose every word is one box keeps that line on its
  // head (the 12-18 rule, a line on every card: card-head-tldr-repeat.test.ts, card-headline-guard.test.ts).
  it('no latest, a one-sentence summary its box draws whole: the head keeps it, the box keeps its words', () => {
    const t = thread(only, { latest: undefined, latest_at: undefined })
    expect(headTldrOf(t, { drawn: drawnOnNodeCard({ boxes: { decision: null, open: [{ text: only }] } }), desc: DESC })).toBe(only)
    expect(bodyWithoutHead(only, only)).toBe(only)
  })

  it('the folded row, drawing no reply, keeps the thread\'s own line', () => {
    expect(headTldrOf(thread(only), { drawn: drawnOnFoldedRow(), desc: DESC })).toBe(only)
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
    expect(read('web/src/components/org/thread-reply-card.tsx')).toMatch(/bodyWithoutHead\(bodyWithoutTitle\(given, title\), useContext\(CardHeadLine\)\)/)
  })
  // Each file that draws a card head: how its line reaches the words under it. A new one must be listed.
  const WIRED: Record<string, RegExp[]> = {
    'web/src/components/org/OrgThreads.tsx': [/<CardHeadLine\.Provider value=\{headLine\}>/, /bodyWithoutHead\(summaryShown, headLine\)/],
    'web/src/components/org/PoppedThreadCard.tsx': [/<CardHeadLine\.Provider value=\{headLine\}>/, /bodyWithoutHead\(detailShown, headLine\)/, /drawn=\{headDrawn\} desc=\{desc\}/],
    // Its head line is read over the same words its CardHeadName is handed.
    'web/src/components/sessions/chat-thread-card.tsx': [/bodyWithoutHead\(shown, headLine\)/, /const headDrawn = drawnOnChatCard\(\{ words: shown, description: !folded && !light \? description\?\.text : null \}\);/, /<CardHeadName t=\{t\} drawn=\{drawnOnChatCard\(\{ words: shown, description: !folded && !light \? description\?\.text : null \}\)\}/],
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
