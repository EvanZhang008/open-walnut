/**
 * A card line is never drawn bare as a hidden part (2026-12-14, the owner: a thread's card line never shows to him as
 * a raw tag, in any mode, with chat_hidden_parts on or off). QA saw a reply naming a thread id Walnut never gave
 * (`th-1`) draw its opening and its state line raw in the hidden-mark colour, and a line still streaming draw half
 * of itself there for about 2 s. Since the lead's fold (hidden-card-lines-model.ts hiddenRuns and replyDrawn,
 * 2026-12-15 owner's call) a card line of any shape is inside the reply's one closed line of Walnut's own lines, and
 * a card line still being written is in it from its first tag name on, at every character after (2026-12-15
 * review: it went in, out and in again as it was typed), never in the words or a mark.
 *
 * The class: every card-line shape (each attribute and alias, an opening alone or inline, a merge, a made-up id, a
 * tag over several lines, one that never closes, a wrong close), whole and at every character while it streams,
 * among other hidden lines. A new attribute, alias or form of the parser fails the pin below until a shape here
 * covers it. Also the reply's pieces while its end line streams (chat-cards-held.ts, src/lib/card-held-line.ts): the words stay where the card
 * will hold them once the line names its thread. Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as cardTag from '../../src/lib/card-tag'
import { CARD_ALIASES, CARD_ATTRIBUTES, CARD_OPEN_FORM, CARD_TAG_FORM, CARD_TAG_NAME, cardOpenLine, cardTagLine } from '../../src/lib/card-tag'
import { chatCards } from '../../src/lib/card-chat-pieces'
import { NO_ACTION_TAG } from '../../src/lib/turn-end-marker'
import { ABOUT_TAG_NAME } from '../../src/core/org/message-about'
import { hiddenItems, hiddenRuns, type HiddenRun } from '../../web/src/components/sessions/hidden-card-lines-model'
import { drawReply, trimmed } from './hidden-draw-reply'
import { hiddenWithoutCardLines, replyWithoutCardLines } from '../../src/lib/card-lines-out'
import { heldEndLine } from '../../src/lib/card-held-line'
import { chatCardsWhileWritten } from '../../web/src/components/sessions/chat-cards-held'

const BEDS = 'th-00000000be01'
const SOIL = 'th-00000000be02'
const HEAD = `<${CARD_TAG_NAME}`
const tag = (attrs: string) => `${HEAD} ${attrs}/>`
const VALUE: Record<string, string> = { thread: BEDS, merge: SOIL, under: SOIL, state: 'needs', seen: 'true', decision: 'same', apart: 'true', continues: 'true' }
const valueOf = (attr: string) => VALUE[attr] ?? 'The tomato beds are dug'

/** The attributes, aliases and forms the shapes below were written for: a new one fails here until a shape covers it. */
const COVERED_ATTRIBUTES = ['thread', 'state', 'title', 'summary', 'merge', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'words', 'apart', 'under', 'latest', 'continues', 'replaces']
const COVERED_ALIASES = ['since_you_wrote', 'user_kind', 'user_kind_why', 'user_words']
const COVERED_FORMS = ['CARD_OPEN_FORM', 'CARD_TAG_FORM']

/** Every card-line shape, as a reply's hidden lines hold it. */
const SHAPES: Array<[string, string]> = []
for (const state of cardTag.CARD_STATES) SHAPES.push([`state ${state}`, cardTagLine(BEDS, state)])
for (const attr of COVERED_ATTRIBUTES) SHAPES.push([`attribute ${attr}`, attr === 'thread' ? tag(`thread="${BEDS}"`) : tag(`thread="${BEDS}" ${attr}="${valueOf(attr)}"`)])
for (const alias of COVERED_ALIASES) SHAPES.push([`alias ${alias}`, tag(`thread="${BEDS}" state="needs" ${alias}="the hose is long"`)])
SHAPES.push(
  ['an opening line', cardOpenLine(BEDS)],
  ['the forms as the rules write them', `${CARD_OPEN_FORM}\n${CARD_TAG_FORM}`],
  ['an opening written inline after words', `The beds are dug. ${cardOpenLine(BEDS)}`],
  // Not here (review rawline r1 L4): an opening started mid-line and closed on the next line is text by the shared
  // rule (card-open-inline.ts reads a one-line tag only), drawn as the reply's words, so it never reaches hidden text.
  ['a merge line', tag(`thread="${SOIL}" merge="${BEDS}"`)],
  ['an opening with a made-up id', `${HEAD} open="th-1"/>`],
  ['a state line with a made-up id', tag('thread="th-1" state="answered"')],
  ['a line with no id at all', tag('thread="none" state="done"')],
  ['an attribute the parser does not know', tag(`thread="${BEDS}" color="green" state="done"`)],
  ['a tag closed with ">" alone', `${HEAD} thread="${BEDS}" state="done">`],
  ['a tag over several lines', `${HEAD}\n  thread="${BEDS}"\n  state="answered"\n  summary="Beds dug.\nMulch next."\n/>`],
  // Review rawline r2 M2: words after the close (a stray full stop); the line split hides it whole, so the hidden view must too.
  ['a state line with words after its close', `${tag(`thread="${BEDS}" state="done"`)}.`],
  ['a tag that never closes', `${HEAD} thread="${BEDS}" state="answered" summary="the beds are`],
  // 2026-12-14 amendment 1 (QA, a real session): one thread named twice, a working line, then a second working line
  // with a title and apart. (How the tasks line between them is drawn is the lead's: amendment 2.)
  ['one thread named twice', [cardOpenLine(BEDS), cardTagLine(BEDS, 'working'), tag(`thread="${BEDS}" state="working" title="Tomato beds" apart="the hose"`)].join('\n')],
)

const BEFORE = 'FOR_USER_STATE: working'
const AFTER = NO_ACTION_TAG
const noCardText = (out: string) => {
  expect(out).not.toContain(CARD_TAG_NAME)
  // No line ends in a start of the tag's head (a half line while it streams).
  for (const l of out.split('\n')) for (let k = 1; k < HEAD.length; k++) expect(l.trimEnd().endsWith(HEAD.slice(0, k)), JSON.stringify(l)).toBe(false)
}

/** The hidden view's runs (HiddenMarks): no item of a run of marks holds any card text; a folded run is in the reply's closed line. */
const noBareCardLine = (runs: HiddenRun[]) => {
  for (const run of runs) if (!run.folded) for (const item of run.items) noCardText(item)
}

describe('the hidden view never draws a bare card line: it is inside a fold, or not drawn while still written', () => {
  it('the shapes cover every attribute, alias and form the parser knows', () => {
    expect([...CARD_ATTRIBUTES]).toEqual(COVERED_ATTRIBUTES)
    expect(Object.keys(CARD_ALIASES)).toEqual(COVERED_ALIASES)
    expect(Object.keys(cardTag).filter((k) => /_FORM$/u.test(k)).sort()).toEqual(COVERED_FORMS)
  })

  it.each(SHAPES)('%s: whole, among other hidden lines, it is folded with the Walnut lines after it, opening to it as written', (_name, shape) => {
    const text = `${BEFORE}\n${shape}\n${AFTER}`
    const runs = hiddenRuns(hiddenItems(text))
    noBareCardLine(runs)
    // A tag that never closes is its start line alone once the text is whole, as the parser reads it (cardSpans).
    expect(runs.map((r) => r.folded)).toEqual([false, true])
    expect(runs[0].items).toEqual([BEFORE])
    expect(runs[1].items.slice(0, -1).join('\n')).toBe(shape)
    expect(runs[1].items.at(-1)).toBe(AFTER)
    noCardText(hiddenWithoutCardLines(text))
  })

  it.each(SHAPES)('%s: in a reply at every character while it streams, nothing of it in the words or a mark, and once in the closed line it stays', (_name, shape) => {
    const reply = `The tomato beds are dug.\n${shape}`
    let had = 0
    for (let n = 'The tomato beds are dug.'.length + 1; n <= reply.length; n++) {
      const live = drawReply(reply.slice(0, n), false, 'live')
      noCardText(live.words)
      for (const p of live.parts) if (p.kind === 'marks') for (const item of p.items) noCardText(item)
      if (had) expect(live.fold.length, `at ${n}: ${JSON.stringify(reply.slice(0, n).slice(-60))}`).toBeGreaterThan(0)
      had = live.fold.length
    }
    // Saved, the closed line holds it as written.
    const saved = drawReply(reply, false, 'ready')
    expect(saved.fold.join('\n')).toContain(trimmed(shape).at(-1)!)
  })

  it('a line merely starting a tag while it streams is in neither the words nor the closed line until it reads as one of Walnut\'s', () => {
    for (const half of ['<', '<w', '<walnut-']) {
      const live = drawReply(`The beds are dug.\n${half}`, false, 'live')
      expect([live.words, live.fold], half).toEqual(['The beds are dug.', []])
    }
    expect(drawReply('The beds are dug.\n<walnut-c', false, 'live').fold).toEqual(['<walnut-c'])
    expect(drawReply(`The beds are dug.\n${AFTER}`, false, 'live').fold).toEqual([AFTER])
  })
})

describe('every Walnut tag a reply\'s lines hold has its place in the hidden view (2026-12-14 amendment)', () => {
  // A tag name the readers of a reply's lines know: in the reply's closed line ('folded': since the lead's one
  // closed line per reply, 2026-12-15, every tag of Walnut's is). A new name fails here until placed.
  const PLACE: Record<string, 'folded' | 'not a reply line'> = {
    'walnut-card': 'folded', 'walnut-turn-status': 'folded', 'walnut-about': 'folded', 'walnut-turn': 'folded', 'walnut-status': 'folded',
    'walnut-message': 'not a reply line', // the envelope of a delivered message (message-about.ts envelopeFromTask)
  }
  const READERS = ['src/lib/card-tag.ts', 'src/core/org/message-about.ts', 'src/lib/turn-end-marker.ts', 'src/lib/internal-lines.ts']
  it('the names the readers know are each placed', () => {
    const names = new Set(READERS.flatMap((f) => [...fs.readFileSync(path.resolve(import.meta.dirname, '../..', f), 'utf8').matchAll(/<\/?(walnut-[a-z-]+)/gu)].map((m) => m[1])))
    // A start of a name held while it streams ("<walnut-c") is no name.
    const whole = [...names].filter((n) => n in PLACE || !Object.keys(PLACE).some((k) => k.startsWith(n)))
    expect(whole.sort()).toEqual(Object.keys(PLACE).sort())
  })
  it('the ones folded are in the fold, the status report stays marks', () => {
    const about = `<${ABOUT_TAG_NAME} tasks="garden-01"/>`
    expect(hiddenRuns(hiddenItems(`${BEFORE}\n${cardTagLine(BEDS)}\n${about}\n${AFTER}\n<walnut-status state="done"/>`))).toEqual([
      { folded: false, items: [BEFORE] }, { folded: true, items: [cardTagLine(BEDS), about, AFTER, '<walnut-status state="done"/>'] },
    ])
  })
})

describe('only real card lines are card lines: every other hidden line stays as written (review rawline r1 L1/L4)', () => {
  const NOT_CARD: Array<[string, string]> = [
    ['a line ending in "a<w"', 'compare a<w\nnext'],
    ['a line ending in "<"', 'value a <\nnext'],
    ['a tag\'s start quoted mid-sentence, the lines after it', `x ${HEAD} is quoted\nline two\n${AFTER}`],
    ['a card line inside a fenced code block', `${BEFORE}\n\`\`\`\n${cardTagLine(BEDS)}\n\`\`\`\n${AFTER}`],
    ['a start of the head inside a fenced code block', `\`\`\`\n${HEAD} thread="${BEDS}"\nline two\n<walnut-c`],
    ['an opening indented as code after words', `    ${cardOpenLine(BEDS)} The beds are dug.`],
    ['an opening quoted in inline code', `Write \`${cardOpenLine(BEDS)}\` first.\n${BEFORE}`],
  ]
  it.each(NOT_CARD)('%s: whole and while it streams, every line stays', (_name, text) => {
    expect(hiddenWithoutCardLines(text)).toBe(text)
    expect(hiddenWithoutCardLines(text, true)).toBe(text)
  })

  it('a half line is held only as the last line of a text still streaming', () => {
    for (const half of ['<', '<w', '<walnut-c', 'compare a<w', 'value a <', `The beds are dug. <walnut-card open="${BEDS.slice(0, 7)}`]) {
      expect(hiddenWithoutCardLines(`${BEFORE}\n${half}`, true), half).toBe(BEFORE)
      expect(hiddenWithoutCardLines(`${BEFORE}\n${half}`), half).toBe(`${BEFORE}\n${half}`)
      expect(hiddenWithoutCardLines(`${half}\n${BEFORE}`, true), half).toBe(`${half}\n${BEFORE}`)
    }
  })

  it('a start that never closes takes the lines after it only while the text streams', () => {
    const open = `${BEFORE}\n${HEAD} thread="${BEDS}" summary="the beds\n${AFTER}`
    expect(hiddenWithoutCardLines(open)).toBe(`${BEFORE}\n${AFTER}`)
    expect(hiddenWithoutCardLines(open, true)).toBe(BEFORE)
  })

  it('a reply sent back keeps the words of a line its opening was written on, never the tag', () => {
    expect(replyWithoutCardLines(`The beds are dug. ${cardOpenLine(BEDS)}\nMulch next.\n${cardTagLine(BEDS)}`)).toBe('The beds are dug.\nMulch next.')
  })
})

describe('a reply\'s pieces while its end line streams in (chat-cards-held.ts, src/lib/card-held-line.ts)', () => {
  const WORDS = 'The tomato beds are dug and edged.\n\nMulch goes on next week.'
  const END = tag(`thread="${BEDS}" state="answered" summary="Beds dug, mulch next"`)
  const REPLY = `${WORDS}\n\n${END}`

  it('once the line so far reads as its thread\'s card line the words are its card, still written; closed the same words in the same card', () => {
    // Its thread and its state written whole: the line written so far reads (card-held-line.ts lineSoFar).
    const named = REPLY.indexOf('state="answered"') + 'state="answered"'.length
    for (let n = WORDS.length + 1; n < REPLY.length; n++) {
      const got = chatCardsWhileWritten(REPLY.slice(0, n), true)
      if (n < named) { expect(got, `at ${n}`).toBeNull(); continue }
      expect(got?.pieces, `at ${n}`).toEqual([{ kind: 'card', thread: BEDS, text: WORDS, closed: false }])
    }
    const done = chatCardsWhileWritten(REPLY, false)
    expect(done?.pieces.map((p) => [p.kind, p.text])).toEqual([['card', WORDS]])
    expect(done).toEqual(chatCards(REPLY, false))
  })

  /** What the chat draws of the reply at each character while it streams, then once saved: 'card' or 'words'. */
  const kinds = (reply: string) => {
    const out: string[] = []
    for (let n = WORDS.length + 1; n < reply.length; n++) out.push(chatCardsWhileWritten(reply.slice(0, n), true) ? 'card' : 'words')
    out.push(chatCardsWhileWritten(reply, false) ? 'card' : 'words')
    return out
  }
  // Every line the parser refuses for what it holds by the time its thread and state are written: never a card while
  // it streams, so the words never go plain, then into a card, then back (review rawline r1 M1).
  const REFUSED: Array<[string, string]> = [
    ['an unknown attribute', tag(`thread="${BEDS}" color="green" state="done"`)],
    ['an unknown state', tag(`thread="${BEDS}" state="finished"`)],
    ['a decision with no ask', tag(`thread="${BEDS}" state="needs"`)],
    ['a made-up id', tag('thread="th-1" state="answered"')],
    ['no id at all', tag('thread="none" state="done"')],
    ['a merge of the thread into itself', tag(`thread="${BEDS}" merge="${BEDS}"`)],
    ['a seen that is not yes', tag(`thread="${BEDS}" seen="no" state="done"`)],
    ['words with a state that is not done', tag(`thread="${BEDS}" words="close it" state="answered"`)],
    ['an ask with a state that is not needs', tag(`thread="${BEDS}" ask="Oak or pine?" state="answered"`)],
  ]
  it.each(REFUSED)('%s: plain words at every character and once saved, never a card', (_name, line) => {
    const reply = `${WORDS}\n\n${line}`
    expect(chatCardsWhileWritten(reply, false)).toBeNull()
    expect(kinds(reply)).not.toContain('card')
  })

  it('what still moves: a fault written after the line already reads takes the words back out of the card', () => {
    // The line read as a card from its state on; only what comes after tells. The Stop check sends such a line back
    // (stage3/rawline-left.md). An unknown attribute after the state: back to words at the first character no
    // attribute's name starts with ("col"). A tag closed with ">" alone: back to words as it closes.
    const late = `${WORDS}\n\n${tag(`thread="${BEDS}" state="done" color="green"`)}`
    const got = kinds(late)
    expect(got[got.length - 1]).toBe('words')
    expect(got.indexOf('card')).toBeGreaterThan(-1)
    expect(got.lastIndexOf('card')).toBe(late.indexOf(' color') + ' co'.length - WORDS.length - 1)
    const gt = kinds(`${WORDS}\n\n${HEAD} thread="${BEDS}" state="done">`)
    expect(gt.slice(-2)).toEqual(['card', 'words'])
  })

  it('a readable line streams as one card from its state on: no character turns it back to words', () => {
    for (const line of [END, tag(`thread="${BEDS}" state="needs" ask="Oak or pine?" options="Oak; Pine"`), `${HEAD}\n  thread="${BEDS}"\n  state="done"\n  summary="Beds dug.\nMulch next."\n/>`]) {
      const got = kinds(`${WORDS}\n\n${line}`)
      const first = got.indexOf('card')
      expect(first, line).toBeGreaterThan(-1)
      expect(got.slice(first).every((k) => k === 'card'), line).toBe(true)
    }
  })

  it('a line naming a thread id Walnut never gave makes no card at any character: the words stay words', () => {
    const made = `${WORDS}\n\n${tag('thread="th-1" state="answered"')}`
    for (let n = WORDS.length + 1; n <= made.length; n++) expect(chatCardsWhileWritten(made.slice(0, n), n < made.length)).toBeNull()
  })

  it('a reply that opens its thread reads as before, its card from the opening on', () => {
    const opened = `${cardOpenLine(BEDS)}\n${WORDS}\n${END}`
    for (let n = 1; n <= opened.length; n++) expect(chatCardsWhileWritten(opened.slice(0, n), true)).toEqual(chatCards(opened.slice(0, n), true))
  })

  it('a state line with no words above draws nothing while written, as when closed', () => {
    const bare = tag(`thread="${BEDS}" state="done"`)
    for (let n = 1; n <= bare.length; n++) expect(chatCardsWhileWritten(bare.slice(0, n), true)).toBeNull()
  })
})

describe('the shared cases the phone ports (tests/fixtures/hidden-lines/no-card-lines.json)', () => {
  const { cases, held } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/hidden-lines/no-card-lines.json'), 'utf8')) as {
    cases: Array<{ name: string; hidden: string; streaming?: boolean; drawn: string }>
    held: Array<{ name: string; raw: string; line: string | null }>
  }
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => expect(hiddenWithoutCardLines(c.hidden, c.streaming ?? false)).toBe(c.drawn))
  it.each(held.map((c) => [`held: ${c.name}`, c] as const))('%s', (_name, c) => expect(heldEndLine(c.raw)?.text ?? null).toBe(c.line))
})

// Review rawline r2 H1: a rebase dropped the list switch on the way into the held cards; the chat then drew the
// agent's own thread list inside its card. The held path passes every argument chatCards takes.
describe('the held cards pass the thread-list switch on', () => {
  const list = `${SOIL}: working | the soil test is out | unknown`
  // A part that is only the agent's list, in a reply with words of its own: with the switch on it draws no card.
  const raw = ['The beds are dug. Mulch goes on next.', cardOpenLine(BEDS), list, cardTagLine(BEDS, 'answered')].join('\n')
  for (const listHidden of [false, true]) {
    it(`draws as chatCards does with the list ${listHidden ? 'hidden' : 'shown'}, whole and while written`, () => {
      expect(chatCardsWhileWritten(raw, false, listHidden)).toEqual(chatCards(raw, false, listHidden))
      expect(chatCardsWhileWritten(raw, true, listHidden)).toEqual(chatCards(raw, true, listHidden))
    })
  }
  it('the switch changes what is drawn (the case above can fail)', () => {
    expect(chatCards(raw, false, true)).not.toEqual(chatCards(raw, false, false))
  })
})
