/**
 * The shared cases of the live card (experiment threads_card_stream): turn texts and what
 * cardStreamParts (src/lib/card-stream.ts) reads from them. The phone's port
 * (ios-native/Walnut/Timeline/CardStream.swift) runs the same file in
 * ios-native/WalnutTests/CardStreamCasesTests.swift, and tests/lib/card-stream-cases.test.ts keeps
 * the file current. Regenerate with `bun tests/fixtures/card-stream/gen-cases.ts`.
 * Invented garden data; non-ASCII words are written as escapes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cardStreamParts, type CardStreamPart } from '../../../src/lib/card-stream.js'
import { cardOpenLine, cardTagLine } from '../../../src/lib/card-tag.js'

export interface CardStreamCase { label: string; texts: string[]; parts: CardStreamPart[] }

const A = 'th-0a1b2c3d4e5f'
const B = 'th-1b2c3d4e5f60'
const C = 'th-2c3d4e5f6071'
/** "OK, the raised bed takes 40 cm of soil." in Chinese. */
const CJK = '\u597d\u7684\uff0c\u82d7\u5e8a\u8981 40 \u5398\u7c73\u7684\u571f\u3002'
/** A seedling and a droplet emoji, one with a variation selector. */
const EMOJI = 'Water daily \u{1F331}\u{1F4A7} and mulch \u2764\ufe0f.'
const WORDS = 'The raised bed takes 40 cm of soil.'
const MORE = 'Two parts topsoil, one part compost.'
const HOSE = 'A 15 m hose reaches the bed from the tap.'

const lines = (...l: string[]) => l.join('\n')
const end = (id: string, latest = 'Bed depth set') => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`

/** Each prefix of a reply, one code point at a time, as it streams in. */
function prefixes(label: string, reply: string): Array<{ label: string; texts: string[] }> {
  const points = [...reply]
  return points.map((_p, i) => ({ label: `${label}: first ${i + 1} of ${points.length} code points`, texts: [points.slice(0, i + 1).join('')] }))
}

/** Each prefix of a turn's last message, one code point at a time, after its earlier messages. */
function laterPrefixes(label: string, earlier: string[], reply: string): Array<{ label: string; texts: string[] }> {
  return prefixes(label, reply).map((c) => ({ label: c.label, texts: [...earlier, ...c.texts] }))
}

/**
 * Seeded random turns (review dupline r2: the phone's port was checked against the server on 20,000 of them off the
 * simulator; these keep a share of that check in the file): one to three messages of openings, end lines of every
 * state, merge lines (with and without a state of their own), tasks lines, blank lines and words. Pure.
 */
function randomTurns(n: number): Array<{ label: string; texts: string[] }> {
  let seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!
  const ids = [A, B, C]
  const piece = (): string => {
    const t = pick(ids)
    const r = rnd()
    if (r < 0.18) return cardOpenLine(t)
    if (r < 0.5) return `<walnut-card thread="${t}" state="${pick(['working', 'waiting', 'answered', 'update', 'done', 'needs'])}" latest="x"/>`
    if (r < 0.58) return `<walnut-card thread="${t}" merge="${pick(ids)}" latest="x"/>`
    if (r < 0.63) return `<walnut-card thread="${t}" merge="${pick(ids)}" state="answered" latest="x"/>`
    if (r < 0.68) return '<walnut-about tasks="task-garden1"/>'
    if (r < 0.78) return ''
    return pick([WORDS, MORE, CJK, EMOJI])
  }
  return Array.from({ length: n }, (_x, i) => ({
    label: `random turn ${i + 1}`,
    texts: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Array.from({ length: 2 + Math.floor(rnd() * 8) }, piece).join('\n')),
  }))
}

/**
 * An opening right over its own line opens nothing (2026-12-24; src/lib/card-pairs.ts withoutEmptyOpenings): the line takes
 * the words above it, but for another thread's. The phone's port (CardPairs.swift `withoutEmptyOpenings`) reads them the same way.
 */
const emptyOpeningInputs: Array<{ label: string; texts: string[] }> = [
  { label: 'an opening right over its own line, the words above both', texts: [lines(WORDS, cardOpenLine(A), end(A))] },
  { label: 'the same with a blank line between, beside a full pair before it', texts: [lines(cardOpenLine(B), HOSE, end(B), WORDS, '', cardOpenLine(A), '', end(A))] },
  { label: 'the same before a full pair', texts: [lines(WORDS, cardOpenLine(A), end(A), cardOpenLine(B), HOSE, end(B))] },
  { label: 'the same in another thread\'s open words, which stay its own', texts: [lines(cardOpenLine(B), HOSE, cardOpenLine(A), end(A), end(B))] },
  { label: 'the same in a later message than a full pair', texts: [lines(cardOpenLine(B), HOSE, end(B)), lines(CJK, WORDS, cardOpenLine(A), end(A))] },
  { label: 'the same for words an earlier message left open', texts: [lines(cardOpenLine(A), WORDS), lines(MORE, cardOpenLine(A), end(A))] },
  { label: 'the same with another thread\'s words open, stopped by a line in between: they stay on no card', texts: [lines(cardOpenLine(A), WORDS, cardOpenLine(C), end(C), MORE, cardOpenLine(B), end(B), HOSE, end(A))] },
  { label: 'the same with nothing above it, then its line under words in the next message, before a full pair', texts: [lines(cardOpenLine(C), end(C)), lines(MORE, end(C), cardOpenLine(B), HOSE, end(B))] },
  { label: 'the same, the next message\'s line after the full pair', texts: [lines(cardOpenLine(C), end(C)), lines(cardOpenLine(B), HOSE, end(B), MORE, end(C))] },
  { label: 'the same, the full pair in the first message', texts: [lines(cardOpenLine(B), HOSE, end(B), cardOpenLine(C), end(C)), lines(MORE, end(C))] },
  { label: 'the same after a message that opened its thread twice', texts: [lines(cardOpenLine(A), WORDS, cardOpenLine(A), MORE), lines(cardOpenLine(A), end(A))] },
  { label: 'the same below a malformed opening', texts: [lines('<walnut-card open="bed"/>', WORDS, cardOpenLine(A), end(A))] },
]

/**
 * Two plain state lines of one thread in one message (2026-12-15, review dupline r1 N2): the reader keeps one, the first
 * with words above it, else the first (src/lib/card-merge-line.ts plainLineRead), where it refused both before. The phone's
 * port (ios-native CardPairs.swift `pieces`) reads them the same way, from cases.json, which they join (`inputs`).
 */
const plainTwiceInputs: Array<{ label: string; texts: string[] }> = [
  // Two cases of cases.json until 2026-12-15, moved here with the rule they read (both lines were refused there).
  { label: 'a later message\'s second line for one thread starts nothing over', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(MORE, end(A), HOSE, end(A))] },
  { label: 'a line for a pair closed in the same message starts nothing over', texts: [lines(cardOpenLine(A), WORDS, end(A), MORE, end(A))] },
  { label: 'a working line, the tasks line, a second working line with title and apart: the first is read', texts: [lines(cardOpenLine(A), WORDS, cardTagLine(A, 'working'), '<walnut-about tasks="task-garden1"/>', `<walnut-card thread="${A}" state="working" title="Raised bed" apart="the hose is another matter"/>`)] },
  { label: 'a working line, words after the pair, an answered line: the first is read, the words after are no card\'s', texts: [lines(cardOpenLine(A), WORDS, cardTagLine(A, 'working'), MORE, end(A))] },
  { label: 'the same, in a later message of the turn', texts: [lines(cardOpenLine(A), 'Let me measure.', cardTagLine(A, 'working')), lines(cardOpenLine(A), WORDS, cardTagLine(A, 'working'), MORE, end(A))] },
  { label: 'an opening right over its own line, then words and another line: the line with words is read', texts: [lines(cardOpenLine(A), cardTagLine(A, 'working'), MORE, end(A))] },
  { label: 'two plain lines of one thread beside another thread\'s pair', texts: [lines(cardOpenLine(B), HOSE, end(B), cardOpenLine(A), WORDS, cardTagLine(A, 'waiting'), end(A))] },
  // A message with no opening reads each line's part as the text above it, and a line with only blank lines above it
  // shares the part above: those are not its own words (review dupline r2, R1), so the later line with words is read.
  { label: 'a message with no opening: a working line right below another thread\'s, then its answered line with words: the answered one joins the later pair', texts: [lines(HOSE, cardTagLine(B, 'working'), '', cardTagLine(A, 'working'), WORDS, end(A)), lines(cardOpenLine(A), MORE, end(A))] },
  { label: 'the same with no blank line between the two threads\' lines', texts: [lines(HOSE, cardTagLine(B, 'working'), cardTagLine(A, 'working'), WORDS, end(A)), lines(cardOpenLine(A), MORE, end(A))] },
  { label: 'a message with no opening: a working line with only the tasks line above it, then its answered line with words: the answered one joins the later pair', texts: [lines(HOSE, cardTagLine(B, 'working'), '<walnut-about tasks="task-garden1"/>', cardTagLine(A, 'working'), WORDS, end(A)), lines(cardOpenLine(A), MORE, end(A))] },
  { label: 'a later message: a working line with no words above it, then its answered line with words: the answered one is read', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(cardTagLine(A, 'working'), MORE, end(A))] },
  { label: 'a message with no opening: two plain lines of one thread, each with words: the first is read, and its working words give way to the later pair', texts: [lines(HOSE, cardTagLine(A, 'working'), WORDS, end(A)), lines(cardOpenLine(A), MORE, end(A))] },
]

/**
 * A line in the words he sees (src/lib/card-line-words.ts), each state with and without needs=, choices and until, and
 * the older words with needs=: alone, before a plain line of its thread and beside its merge line, where a plain line, a
 * close, a decision and a line that is refused each give other parts. So the phone and the server never read one two ways.
 */
const STATE_WORDS = ['wip', 'snoozed', 'done', 'working', 'waiting', 'answered', 'needs', 'update', '']
const NEEDS_FORMS = ['', ' needs="you"', ' needs="nothing"', ' needs="him"']
const RIDERS = ['', ' options="Loam; Clay" kind="user_own" why="his garden"', ' ask="Which soil?"', ' until="4h"', ' until="later"', ' words="close it"', ' replaces="#57"']
const fewWordsInputs = STATE_WORDS.flatMap((s) => NEEDS_FORMS.flatMap((n) => RIDERS.flatMap((r) => {
  const line = `<walnut-card thread="${A}"${s && ` state="${s}"`}${n}${r} latest="Bed depth set"/>`
  const label = `the line${s && ` state ${s}`}${n}${r}`
  return [
    { label: `${label}, alone`, texts: [lines(cardOpenLine(A), WORDS, line)] },
    { label: `${label}, before a plain line of its thread`, texts: [lines(cardOpenLine(A), WORDS, line, MORE, cardTagLine(A, 'working'))] },
    { label: `${label}, beside its merge line`, texts: [lines(cardOpenLine(A), WORDS, line, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  ]
})))

const inputs: Array<{ label: string; texts: string[] }> = [
  { label: 'no tags at all', texts: [WORDS] },
  { label: 'an end line with no opening streams no card', texts: [lines(WORDS, cardTagLine(A))] },
  { label: 'no messages', texts: [] },
  { label: 'an empty message', texts: [''] },
  { label: 'one thread opened and closed', texts: [lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'opened, not closed yet', texts: [lines(cardOpenLine(A), WORDS)] },
  { label: 'opened, words mid-sentence', texts: [lines(cardOpenLine(A), 'The raised bed ta')] },
  { label: 'opened, no words yet', texts: [lines('Hi.', cardOpenLine(A), '')] },
  { label: 'the end line so far "<"', texts: [lines(cardOpenLine(A), WORDS, '<')] },
  { label: 'the end line so far "<walnut-"', texts: [lines(cardOpenLine(A), WORDS, '<walnut-')] },
  { label: 'the end line so far "<walnut-c"', texts: [lines(cardOpenLine(A), WORDS, '<walnut-c')] },
  { label: 'the end line so far, its thread half written', texts: [lines(cardOpenLine(A), WORDS, '<walnut-card thread="th-0a1')] },
  { label: 'the opening so far, no words', texts: [lines('Hi.', '<walnut-card open="th-0a')] },
  { label: 'an end line running over lines, closed', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}"`, '  state="answered"', '  latest="Bed depth set"/>')] },
  { label: 'an end line running over lines, still open', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}"`, '  state="answered"')] },
  { label: 'an opening running over lines', texts: [lines('<walnut-card', `  open="${A}"/>`, WORDS, end(A))] },
  { label: 'a summary holding a draft over lines', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="needs" ask="Approve?" summary="Line one.`, '', 'Line two."/>')] },
  { label: 'two threads, each closed right below', texts: [lines(cardOpenLine(A), WORDS, end(A), 'Between the pairs.', cardOpenLine(B), HOSE, end(B))] },
  { label: 'two threads, the second still streaming', texts: [lines(cardOpenLine(A), WORDS, end(A), cardOpenLine(B), 'A 15 m ho')] },
  { label: 'two threads, end lines grouped at the end', texts: [lines(cardOpenLine(A), WORDS, cardOpenLine(B), HOSE, end(A), end(B))] },
  { label: 'two threads opened, no end lines yet', texts: [lines(cardOpenLine(A), WORDS, cardOpenLine(B), HOSE)] },
  { label: 'three threads, one never closed', texts: [lines(cardOpenLine(A), WORDS, end(A), cardOpenLine(B), HOSE, cardOpenLine(C), MORE, end(C))] },
  { label: 'a pair across two messages', texts: [lines(cardOpenLine(A), 'Let me measure.'), lines(WORDS, end(A))] },
  { label: 'a pair across two messages, the second still streaming', texts: [lines(cardOpenLine(A), 'Let me measure.'), 'The raised']},
  { label: 'a pair across three messages, the line alone in the last', texts: [lines(cardOpenLine(A), 'Let me measure.'), WORDS, end(A)] },
  { label: 'a message before the opening', texts: ['Checking the bed.', lines(cardOpenLine(A), WORDS)] },
  { label: 'the same thread opened in two messages', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(cardOpenLine(A), 'Other words.', end(A))] },
  { label: 'an inline opening, Latin words', texts: [`${cardOpenLine(A)}${WORDS}`] },
  { label: 'an inline opening with a space, then the end line', texts: [lines(`${cardOpenLine(A)} ${WORDS}`, end(A))] },
  { label: 'an inline opening, CJK words', texts: [lines(`${cardOpenLine(A)}${CJK}`, MORE)] },
  { label: 'an inline opening mid-sentence', texts: [lines(`Here it is: ${cardOpenLine(A)} ${WORDS}`, end(A))] },
  { label: 'an inline opening after a list mark', texts: [lines(`- ${cardOpenLine(A)} ${WORDS}`, end(A))] },
  { label: 'an inline opening after a numbered mark', texts: [lines(`12. ${cardOpenLine(A)}${WORDS}`)] },
  { label: 'two inline openings on one line', texts: [lines(`${cardOpenLine(A)}${WORDS} ${cardOpenLine(B)}${HOSE}`, end(A), end(B))] },
  { label: 'an inline opening, then one alone', texts: [lines(`${cardOpenLine(A)}${WORDS}`, cardOpenLine(B), HOSE, end(B))] },
  { label: 'an inline opening across two messages', texts: [`${cardOpenLine(A)}${CJK}`, lines(MORE, end(A))] },
  { label: 'an inline opening in inline code stays text', texts: [`Write \`${cardOpenLine(A)}\` then words.`] },
  { label: 'an inline opening indented as code stays code', texts: [`    ${cardOpenLine(A)} words`] },
  { label: 'an inline opening with three spaces before it', texts: [`   ${cardOpenLine(A)}${WORDS}`] },
  { label: 'an inline opening being written after words', texts: [`${WORDS} <walnut-card open="th-0a`] },
  { label: 'an inline opening being written, just "<"', texts: [lines(cardOpenLine(A), `${WORDS} <`)] },
  { label: 'an inline opening being written, "<walnut-card o"', texts: [lines(cardOpenLine(A), `${WORDS} <walnut-card o`)] },
  { label: 'a second opening of the same thread', texts: [lines(cardOpenLine(A), 'First.', end(A), cardOpenLine(A), 'Second.', end(A))] },
  { label: 'a second opening, its words still streaming', texts: [lines(cardOpenLine(A), 'First.', end(A), cardOpenLine(A), 'Seco')] },
  { label: 'a second opening before the first closed', texts: [lines(cardOpenLine(A), 'First.', cardOpenLine(A), 'Second.', end(A))] },
  { label: 'a malformed opening: no thread id', texts: [lines('<walnut-card open="bed"/>', WORDS, end(A))] },
  { label: 'a malformed opening: other attributes', texts: [lines(`<walnut-card open="${A}" state="working"/>`, WORDS, end(A))] },
  { label: 'a malformed opening, then a good one', texts: [lines('<walnut-card open="th-xyz"/>', 'Lost words.', cardOpenLine(B), HOSE, end(B))] },
  { label: 'an end line of a thread never opened, inside a pair', texts: [lines(cardOpenLine(A), WORDS, end(B), MORE, end(A))] },
  { label: 'a merge line and a close on his words', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${B}" merge="${A}"/>`, `<walnut-card thread="${C}" state="done" words="close it"/>`)] },
  // The slot rule (src/lib/card-merge-line.ts slotsAmong): a plain merge line beside ONE plain state line of its own
  // thread takes only its merge slot, so the state line's words stay its card; beside a decision, a close, two state
  // lines, or saying a state itself, it shares the state slot and both are refused.
  { label: 'an answered line and a plain merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'a working line and a plain merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="working" latest="Measuring"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'a waiting line and a plain merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="waiting" latest="With the supplier"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'an update line and a plain merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="update" latest="Soil ordered"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'an answered line and a merge line on his words', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${A}" merge="${B}" words="put them together"/>`)] },
  { label: 'an answered line and two merge lines of its thread', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${A}" merge="${B}"/>`, `<walnut-card thread="${A}" merge="${C}"/>`)] },
  { label: 'an answered line and a merge line saying answered', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${A}" merge="${B}" state="answered"/>`)] },
  { label: 'a decision and a merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="needs" latest="Pick a soil" ask="Which soil" options="Loam; Clay" kind="user_own" why="his own garden"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'a close and a merge line of its thread', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="done" needs="nothing" latest="Bed built"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'two state lines and a merge line of their thread', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${A}" state="working" latest="Measuring"/>`, `<walnut-card thread="${A}" merge="${B}"/>`)] },
  { label: 'an answered line and a merge line of another thread into it', texts: [lines(cardOpenLine(A), WORDS, end(A), `<walnut-card thread="${B}" merge="${A}"/>`)] },
  { label: 'a tag quoted in a code fence', texts: [lines(cardOpenLine(A), 'Write it so:', '```', cardOpenLine(B), end(B), '```', end(A))] },
  { label: 'a tag quoted in a tilde fence, still open', texts: [lines(cardOpenLine(A), 'Write it so:', '~~~', end(A))] },
  { label: 'a code fence still streaming, a start inside it', texts: [lines(cardOpenLine(A), 'Example:', '```', '<walnut-c')] },
  { label: 'a tag quoted mid-sentence stays text', texts: [lines(cardOpenLine(A), `Its line looks like ${end(A)} at the end.`)] },
  { label: 'CJK words in a pair', texts: [lines(cardOpenLine(A), CJK, end(A, '\u571f 40 \u5398\u7c73'))] },
  { label: 'emoji words in a pair, still streaming', texts: [lines(cardOpenLine(A), EMOJI, 'More \u{1F33F}')] },
  { label: 'CRLF line ends', texts: [[cardOpenLine(A), WORDS, MORE, end(A)].join('\r\n')] },
  { label: 'CRLF line ends, still streaming', texts: [[cardOpenLine(A), WORDS, '<walnut-c'].join('\r\n')] },
  { label: 'blank lines around the words', texts: [lines(cardOpenLine(A), '', '', WORDS, '', '', MORE, '', end(A))] },
  { label: 'a sentence that starts with the tag name stays text', texts: [lines(cardOpenLine(A), '<walnut-card is the tag name.')] },
  // 2026-12-05 review: a line end followed by a combining mark is still a line end (the phone searches "\n" literally).
  { label: 'a combining mark right after a line end, still streaming', texts: [lines(cardOpenLine(A), '<walnut-card is the tag name.', '\u0301ok')] },
  { label: 'a list mark before an inline opening, still streaming', texts: [lines(`- ${cardOpenLine(A)} ${WORDS}`, MORE)] },
  { label: 'a code indent before an inline opening inside a pair, still streaming', texts: [lines(cardOpenLine(A), WORDS, `    ${cardOpenLine(B)} ${HOSE}`)] },
  { label: 'an opening being written mid-line inside a pair', texts: [lines(cardOpenLine(A), WORDS, end(A), `${MORE} <walnut-card open="th-1b`)] },
  // 2026-12-05: a later message of the turn that opens a thread again (card-pairs.ts): its earlier words stay,
  // the new ones below them (2026-12-23: the program drops none of the agent's words); twice in ONE message stays a fault.
  { label: 'opened again in a later message: the words of both are the card', texts: [lines(cardOpenLine(A), 'Let me measure.'), lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'opened again in a later message, no new words yet: the earlier words stay', texts: [lines(cardOpenLine(A), 'Let me measure.'), lines(cardOpenLine(A), '')] },
  { label: 'opened again in a later message, its new words streaming', texts: [lines(cardOpenLine(A), 'Let me measure.'), lines(cardOpenLine(A), 'The raised')] },
  { label: 'cut off, then written again from its start, so far shorter', texts: [lines(cardOpenLine(A), 'The raised bed takes'), lines(cardOpenLine(A), 'The raised')] },
  { label: 'cut off, then written again from its start, so far longer', texts: [lines(cardOpenLine(A), 'The raised bed takes'), lines(cardOpenLine(A), 'The raised bed takes 40')] },
  { label: 'a short word left open, then words that start with its letters: both', texts: [lines(cardOpenLine(A), 'No'), lines(cardOpenLine(A), 'Note the gate.', end(A))] },
  { label: 'one short word left open, then the sentence it starts: written again', texts: [lines(cardOpenLine(A), 'Yes'), lines(cardOpenLine(A), 'Yes, the gate is up.', end(A))] },
  { label: 'a short clause with no spaces left open, then written again whole', texts: [lines(cardOpenLine(A), '\u95e8\u5df2\u7ecf'), lines(cardOpenLine(A), '\u95e8\u5df2\u7ecf\u88c5\u597d\u4e86\u3002', end(A))] },
  { label: 'cut off, then written again whole', texts: [lines(cardOpenLine(A), 'The raised bed takes'), lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'a closed answer said again waits until it differs', texts: [lines(cardOpenLine(A), `${WORDS} ${MORE}`, end(A)), lines(cardOpenLine(A), 'The raised bed')] },
  { label: 'closed, then opened again in a later message with no words yet: the closed words stay', texts: [lines(cardOpenLine(A), WORDS, end(A)), cardOpenLine(A)] },
  { label: 'closed, then opened again in a later message, its end line half written', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(cardOpenLine(A), MORE, '<walnut-card thread="th-0a')] },
  { label: 'opened again in each of three messages: all their words are the card', texts: [lines(cardOpenLine(A), 'First.'), lines(cardOpenLine(A), 'Second.'), lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'opened again in a later message beside another thread', texts: [lines(cardOpenLine(A), 'Let me measure.', cardOpenLine(B), HOSE, end(B)), lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'opened again inline in a later message', texts: [lines(cardOpenLine(A), 'Let me measure.'), lines(`${cardOpenLine(A)}${CJK}`, end(A))] },
  { label: 'opened twice in one later message: the first start over holds', texts: [lines(cardOpenLine(A), 'First.', end(A)), lines(cardOpenLine(A), 'Second.', end(A), cardOpenLine(A), 'Third.', end(A))] },
  { label: 'opened twice in one later message, both still open', texts: [lines(cardOpenLine(A), 'First.'), lines(cardOpenLine(A), 'Second.', cardOpenLine(A), 'Third.')] },
  { label: 'a double opening left open in one message does not drop the next message\'s line', texts: [lines(cardOpenLine(A), 'First.', cardOpenLine(A), 'Dropped.'), lines(cardOpenLine(A), WORDS, end(A))] },
  // A later message's line for a thread an earlier message's pair closed, with no opening there, starts it over too.
  { label: 'a later message\'s line after a closed pair: the words above it are the card', texts: [lines(cardOpenLine(A), 'Let me measure.', end(A)), lines(WORDS, end(A))] },
  { label: 'a later message\'s line after a closed pair, no words above it: the earlier words stay', texts: [lines(cardOpenLine(A), WORDS, end(A)), end(A)] },
  { label: 'a later message\'s line after a closed pair takes its words back to the tag before them', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(cardOpenLine(B), HOSE, end(B), MORE, end(A))] },
  { label: 'a later message\'s line inside another thread\'s pair starts nothing over', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(cardOpenLine(B), HOSE, end(A), end(B))] },
  { label: 'a later message\'s line after a malformed opening starts nothing over', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines('<walnut-card open="bed"/>', MORE, end(A))] },
  { label: 'a later message\'s line after a closed pair, still streaming its words', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(MORE, '<walnut-card thread="th-0a')] },
  // Which end lines are card lines is the server's reader's (card-tag.ts parseCardLine): a line it refuses adds no words and counts for no thread.
  { label: 'a needs line with no ask is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="needs"/>`)] },
  { label: 'a line with an attribute no card has is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" note="x"/>`)] },
  // Stage 3d: the live card reads every attribute a switch may allow (card-stream.ts CARD_STREAM_READ), as the
  // web's hidden lines do, so a line the turn's end reads with its switch on closes its words while they stream.
  // Changed from "a line naming under is no card line for the live card": its words were dropped (closed, empty).
  { label: 'a line naming under closes its words in the live card', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" under="${B}"/>`)] },
  { label: 'an update line closes its words in the live card', texts: [lines(cardOpenLine(A), 'Bed 3 planted.', `<walnut-card thread="${A}" state="update" latest="Bed 3 planted"/>`)] },
  { label: 'a line naming the request it continues closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" latest="Bed depth set" continues="#1"/>`)] },
  { label: 'a line naming the answer it replaces closes its words', texts: [lines(cardOpenLine(A), 'Plant 15 cm deep, not 10.', `<walnut-card thread="${A}" state="answered" latest="15 cm, not 10" replaces="#1"/>`)] },
  // update is held words, as working (card-tag.ts reads it as working with its flag): a later message's result takes its place.
  { label: 'an update in one message, the result in the next: the result is the card', texts: [lines(cardOpenLine(A), 'Bed 3 planted.', `<walnut-card thread="${A}" state="update" latest="Bed 3 planted"/>`), lines(cardOpenLine(A), WORDS, end(A))] },
  { label: 'an update line still being written', texts: [lines(cardOpenLine(A), 'Bed 3 planted.', `<walnut-card thread="${A}" state="update"`)] },
  // The forms the server's reader refuses (card-tag.ts saidPlaces, the under checks): such a line is no card line, here too.
  { label: 'a continues naming no request number is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="57"/>`)] },
  { label: 'a continues of seven requests is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#1 #2 #3 #4 #5 #6 #7"/>`)] },
  { label: 'a continues of six requests, commas and repeats too, closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#1, #2 #3,#4 #5 #6 #6"/>`)] },
  { label: 'a replaces naming a reply closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="done" replaces="#57 A2"/>`)] },
  { label: 'a replaces naming a reply badly is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces="#57 a2"/>`)] },
  { label: 'a replaces with a third word is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces="#57 A2 B1"/>`)] },
  { label: 'a replaces on holding words is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="working" replaces="#57"/>`)] },
  { label: 'a replaces on an update closes its words', texts: [lines(cardOpenLine(A), 'Bed 3 planted.', `<walnut-card thread="${A}" state="update" replaces="#57"/>`)] },
  { label: 'a line naming under and apart is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" under="${B}" apart="another matter"/>`)] },
  { label: 'a line naming its own thread under is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" under="${A}"/>`)] },
  { label: 'a line naming under no thread id is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" under="parent"/>`)] },
  { label: 'a replaces naming no request first is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces="A2"/>`)] },
  { label: 'a replaces naming a number with no # is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces="57 A2"/>`)] },
  { label: 'a line grouping his messages closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" latest="Bed depth set" same="#1, #2"/>`)] },
  { label: 'a line taking a grouping off closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" same=""/>`)] },
  { label: 'a line saying what he asks and what it goes on from closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" follows="#1" asks="How much soil does the bed take?"/>`)] },
  { label: 'a follows of two messages closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" follows="#1 #2"/>`)] },
  { label: 'a same naming no message number is left out, its words closed', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" same="57"/>`)] },
  { label: 'a same of seven messages closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" same="#1 #2 #3 #4 #5 #6 #7"/>`)] },
  { label: 'an empty continues is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues=" , "/>`)] },
  { label: 'an empty replaces is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces=""/>`)] },
  { label: 'a replaces on a waiting line is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="waiting" replaces="#57"/>`)] },
  { label: 'a replaces on a needs line is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="needs" ask="Which soil?" replaces="#57"/>`)] },
  { label: 'a request number #0 is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#0"/>`)] },
  { label: 'a request number with a leading zero is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#05"/>`)] },
  { label: 'a request number of ten digits is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#1234567890"/>`)] },
  { label: 'a request number of nine digits closes its words', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#123456789"/>`)] },
  // Only JavaScript's white space splits a list: a NUL or U+0085 between two numbers makes one word, refused.
  { label: 'a continues split by a NUL is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#1\u0000#2"/>`)] },
  { label: 'a continues split by U+0085 is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" continues="#1\u0085#2"/>`)] },
  { label: 'a replaces split by a NUL is no card line', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state="answered" replaces="#57\u0000A2"/>`)] },
  { label: 'a later message\'s line quoting words with no done state adds nothing', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(MORE, `<walnut-card thread="${A}" state="answered" words="close"/>`)] },
  { label: 'a refused line beside a read one: the read one is the thread\'s only line', texts: [lines(cardOpenLine(A), WORDS, end(A), MORE, `<walnut-card thread="${A}" state="needs"/>`)] },
  { label: 'a state written with spaces around it is read', texts: [lines(cardOpenLine(A), WORDS, `<walnut-card thread="${A}" state=" answered "/>`)] },
  { label: 'a later message holding seven end lines reads none of them', texts: [lines(cardOpenLine(A), WORDS, end(A)), lines(MORE, end(A), end(B), end(C), `<walnut-card thread="th-3d4e5f607182" state="answered"/>`, `<walnut-card thread="th-4e5f60718293" state="answered"/>`, `<walnut-card thread="th-5f60718293a4" state="answered"/>`, `<walnut-card thread="th-60718293a4b5" state="answered"/>`)] },
  // Units compare as the server's strings do: a composed and a decomposed accent are two units, a word-final capital sigma lowers to a final sigma.
  { label: 'a later message with an accent written another way adds to the answer', texts: [lines(cardOpenLine(A), 'Caf\u00e9 opens at 9.', end(A)), lines(cardOpenLine(A), 'Cafe\u0301 opens at 9. Bring cash.', end(A))] },
  { label: 'a later message repeating a Greek word with a final sigma rewrites it', texts: [lines(cardOpenLine(A), '\u039f\u0394\u039f\u03a3.', end(A)), lines(cardOpenLine(A), '\u03bf\u03b4\u03bf\u03c2. More.', end(A))] },
  ...laterPrefixes('streaming a thread opened again', [lines(cardOpenLine(A), 'Let me measure.')], lines(cardOpenLine(A), CJK, end(A, 'Set'))),
  ...prefixes('streaming one pair with CJK', lines('Checking.', cardOpenLine(A), CJK, end(A, 'Set'))),
  ...prefixes('streaming an inline opening with emoji', lines(`${cardOpenLine(B)}${EMOJI}`, `<walnut-card thread="${B}"`, ' state="answered"/>')),
  ...plainTwiceInputs,
  ...emptyOpeningInputs,
  ...fewWordsInputs,
  ...prefixes('streaming a message with no opening, a working line right below another thread\'s', lines(HOSE, cardTagLine(B, 'working'), cardTagLine(A, 'working'), WORDS, end(A))),
  ...randomTurns(300),
]

/** Every case, its parts read now. Pure. */
export function cardStreamCases(): CardStreamCase[] {
  return inputs.map((c) => ({ ...c, parts: cardStreamParts(c.texts) }))
}

/** Cases as a file: every non-ASCII character as an escape, so it diffs and greps plainly. */
const escapedJson = (cases: CardStreamCase[]): string =>
  JSON.stringify(cases, null, 2).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n'

/** The file as written (escapedJson). */
export function casesJson(): string {
  return escapedJson(cardStreamCases())
}

export const CASES_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cases.json')

if (import.meta.main) {
  fs.writeFileSync(CASES_FILE, casesJson())
  console.log(`wrote ${cardStreamCases().length} cases to ${CASES_FILE}`)
}
