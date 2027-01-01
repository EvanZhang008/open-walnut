/**
 * The opening line (src/lib/card-tag.ts; experiment threads_card_stream): `<walnut-card open="th-..."/>`
 * before a thread's words names the thread, and the thread's end line closes them. Between the pair
 * is that thread's card, whole; text outside every pair is no card's. The parser reads and hides an
 * opening line whatever the switch says. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { cardOpenLine, cardTagLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { cardStreamParts } from '../../src/lib/card-stream.js'
import { chatCardPieces } from '../../src/lib/card-chat-pieces.js'
import { joinTurnWords, pieceOf, readCardTurn, textOutside } from '../../src/lib/card-turn.js'
import { stripInternalLines } from '../../src/lib/internal-lines.js'

/** The turn's text outside every thread's words, its messages in order. */
const turnTextOutsidePairs = (reads: ReturnType<typeof readCardTurn>, texts: string[]): string => reads.map((r, i) => textOutside(r, texts[i])).filter(Boolean).join('\n\n')

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const C = 'th-cccccccccccc'
const end = (id: string, state = 'answered', more = '') => `<walnut-card thread="${id}" state="${state}"${more}/>`
const reply = (...lines: string[]) => lines.join('\n')
const parts = (text: string) => readCardTags(text, { reply: true }).cards.map((c) => [c.thread, c.part])
/** A turn's messages read as one (card-turn.ts): each message's cards with their parts, and every fault. */
const turn = (...messages: string[]) => {
  const reads = readCardTurn(messages, { reply: true })
  return { parts: reads.map((r) => r.cards.map((c) => [c.thread, c.part])), faults: reads.flatMap((r) => r.faults ?? []) }
}

describe('the opening line is a card tag every reader hides', () => {
  it('is written as a self-closing walnut-card tag with only open', () => {
    expect(cardOpenLine(A)).toBe(`<walnut-card open="${A}"/>`)
  })

  it('is no card, no error, and is gone from the text, with the switch read or not', () => {
    const text = reply('Hello.', cardOpenLine(A), 'The fence is up.', end(A))
    for (const opts of [{}, { reply: true }, { reply: true, under: true }]) {
      const read = readCardTags(text, opts)
      expect(read.errors).toEqual([])
      expect(read.cards.map((c) => c.thread)).toEqual([A])
      expect(read.opens ?? []).toEqual([A])
      expect(read.text).not.toContain('walnut-card')
      expect(read.text).toContain('The fence is up.')
    }
    // As an end line in the middle does: the lines around it stay as written.
    expect(stripInternalLines(text)).toBe('Hello.\nThe fence is up.')
  })

  it('never counts as a card line: six pairs are six cards, and an opening far up is not misplaced', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `th-${x.repeat(12)}`)
    const text = ids.map((id) => reply(cardOpenLine(id), `Words for ${id}.`, end(id))).join('\n')
    const read = readCardTags(text, { reply: true })
    expect(read.errors).toEqual([])
    expect(read.cards).toHaveLength(6)
    // Off (no reply option): an opening at the top is no misplaced card line.
    expect(readCardTags(reply(cardOpenLine(A), 'One.', 'Two.', 'Three.', 'Four.', 'Five.', end(A))).errors).toEqual([])
  })

  it('in a code fence or in inline code it stays text (bare mid-sentence it is an opening there: card-open-inline.test.ts)', () => {
    const fenced = reply('The opening looks like this:', '```', cardOpenLine(A), '```', 'Done.', end(A))
    expect(readCardTags(fenced, { reply: true }).opens ?? []).toEqual([])
    expect(stripCardTags(fenced)).toContain(cardOpenLine(A))
    const quoted = `Write \`${cardOpenLine(A)}\` before the words.\n${end(A)}`
    expect(readCardTags(quoted, { reply: true }).opens ?? []).toEqual([])
    expect(stripCardTags(quoted)).toContain(cardOpenLine(A))
  })

  it('may run over several lines, as any card tag', () => {
    const text = reply('<walnut-card', `  open="${A}"`, '/>', 'The gate is hung.', end(A))
    const read = readCardTags(text, { reply: true })
    expect(read.opens ?? []).toEqual([A])
    expect(parts(text)).toEqual([[A, 'The gate is hung.']])
    expect(read.text).toBe('The gate is hung.')
  })

  it('while it streams, no step of it shows', () => {
    const text = reply('Here is where things stand.', cardOpenLine(A), 'The fence')
    for (let n = 1; n <= text.length; n++) expect(stripInternalLines(text.slice(0, n), true), `after ${n}`).not.toMatch(/<walnut-c/)
  })
})

describe('the bounds: the text between a pair is the card, outside every pair no card', () => {
  it('one thread', () => {
    expect(parts(reply('Hi, quick update.', cardOpenLine(A), 'The fence is up.', '', end(A), 'Anything else?'))).toEqual([[A, 'The fence is up.']])
  })

  it('two threads, each its own words, the words between pairs on neither', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), 'Meanwhile, the weather turned.', cardOpenLine(B), 'Seeds arrive Friday.', end(B, 'working'))
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds arrive Friday.']])
  })

  it('three threads with their end lines grouped at the end: each card holds only its own words', () => {
    // Without openings whose the words are cannot be told: no line takes them, and the session is told (card-merge-line.ts sharedRuns).
    const bare = reply('Fence: two metres.', 'Seeds: Friday.', 'Hedge: trimmed.', end(A), end(B), end(C))
    expect(parts(bare).map(([, p]) => p)).toEqual(['', '', ''])
    expect(readCardTags(bare, { reply: true }).shared).toEqual([{ text: 'Fence: two metres.\nSeeds: Friday.\nHedge: trimmed.', threads: [A, B, C] }])
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), cardOpenLine(B), 'Seeds: Friday.', end(B), cardOpenLine(C), 'Hedge: trimmed.', end(C))
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds: Friday.'], [C, 'Hedge: trimmed.']])
  })

  it('R1: each thread opened, then every end line at the end: the openings bound each one\'s words', () => {
    // 2026-12-05 review, M1: each opening starts its thread's words, which run to the next opening or the first end line.
    const text = reply('Here is where all three stand.', cardOpenLine(A), 'Fence: two metres.', cardOpenLine(B), 'Seeds: Friday.', cardOpenLine(C), 'Hedge: trimmed.', end(A), end(B), end(C), 'Ask me anything.')
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds: Friday.'], [C, 'Hedge: trimmed.']])
    expect(read.faults ?? []).toEqual([])
  })

  it('an end line of a thread not opened ends the open words there; their own line later still takes them', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(B, 'working'), 'For him alone.', end(A))
    expect(parts(text)).toEqual([[B, ''], [A, 'Fence: two metres.']])
    expect(readCardTags(text, { reply: true }).faults ?? []).toEqual([])
  })

  it('a lone end line in a reply with pairs takes no words (its state and latest only), and is no fault', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(A), 'Words for him alone.', end(B, 'working', ' latest="On the seeds"'))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, 'Fence: two metres.'], [B, '']])
    expect(read.faults ?? []).toEqual([])
  })

  it('a reply with no opening line reads exactly as before', () => {
    const text = reply('Fence: two metres.', end(A), 'Seeds: Friday.', end(B))
    const read = readCardTags(text, { reply: true })
    expect(parts(text)).toEqual([[A, 'Fence: two metres.'], [B, 'Seeds: Friday.']])
    expect(read.opens ?? []).toEqual([])
    expect(read.faults ?? []).toEqual([])
  })
})

describe('faults: one clear behaviour each, told once, his card never guessed', () => {
  const faultsOf = (text: string) => readCardTags(text, { reply: true }).faults ?? []

  it('an opening with no end line by the end of the turn: its words go on no card', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.')
    const read = readCardTags(text, { reply: true })
    expect(read.cards).toEqual([])
    expect(read.errors).toEqual([])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringMatching(new RegExp(`${A}.*no end line`)) }])
    expect(read.text).toBe('Fence: two metres.')
  })

  it('only an end line of another thread, and no own line by the turn\'s end: the words go on no card, that line has none', () => {
    const text = reply(cardOpenLine(A), 'Fence: two metres.', end(B))
    expect(parts(text)).toEqual([[B, '']])
    // Both told (review round 2, L6): A's words have no end line, and B, whose line stood in them, no opening.
    expect(faultsOf(text)).toEqual([
      { thread: A, error: expect.stringMatching(new RegExp(`${A}.*no end line.*turn`)) },
      { thread: B, error: expect.stringMatching(new RegExp(`${B} has a line but no opening line.*went on no card`)) },
    ])
  })

  it('the same thread opened twice: the first pair is the card, the second pair is not read', () => {
    const text = reply(cardOpenLine(A), 'Fence first.', end(A), cardOpenLine(A), 'Fence again.', end(A, 'working'))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.state, c.part])).toEqual([[A, 'answered', 'Fence first.']])
    // Not "two card lines name it": that would drop the right card too.
    expect(read.errors).toEqual([])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringMatching(/opened twice/) }])
    expect(read.text).not.toContain('walnut-card')
  })

  // Real use, 2026-12-05: an interim message before the tool calls and the final reply each opened the
  // thread. The later message's opening starts the thread over: its pair is the card, nothing is told
  // (tests/e2e/reply-card-stream.test.ts shows the card through the server).
  it('the same thread opened in two messages of one turn: each message gives its words, those left open stay, no fault', () => {
    const texts = [reply(cardOpenLine(A), 'Checking now.', end(A, 'working')), reply(cardOpenLine(A), 'The fence is up.', end(A))]
    const turn = readCardTurn(texts, { reply: true })
    expect(turn.map((r) => r.cards.map((c) => [c.thread, c.state, c.part]))).toEqual([[[A, 'working', 'Checking now.']], [[A, 'answered', 'The fence is up.']]])
    expect(turn.flatMap((r) => r.faults ?? [])).toEqual([])
    expect(turnTextOutsidePairs(turn, texts)).toBe('')
    // The interim message with no end line: its words stay above the later ones (2026-12-23: none of the agent's words goes by itself).
    const open = readCardTurn([reply(cardOpenLine(A), 'Checking now.'), reply(cardOpenLine(A), 'The fence is up.', end(A))], { reply: true })
    expect(open.map((r) => r.cards.map((c) => [c.thread, c.part]))).toEqual([[], [[A, 'Checking now.\n\nThe fence is up.']]])
    expect(open.flatMap((r) => r.faults ?? [])).toEqual([])
    // A message cut off and written again says the same from its start: once.
    const again = [reply(cardOpenLine(A), 'The fence is'), reply(cardOpenLine(A), 'The fence is up.', end(A))]
    expect(readCardTurn(again, { reply: true })[1].cards.map((c) => c.part)).toEqual(['The fence is up.'])
    // A short word left open is no start of another word: both stay.
    expect(readCardTurn([reply(cardOpenLine(A), 'No'), reply(cardOpenLine(A), 'Note the gate.', end(A))], { reply: true })[1].cards.map((c) => c.part)).toEqual(['No\n\nNote the gate.'])
    // An answer said again while it streams waits until it differs, never twice on the card.
    const said = 'The fence is up. The gate hangs on the new post.'
    const twice = (words: string) => cardStreamParts([reply(cardOpenLine(A), said, end(A)), reply(cardOpenLine(A), words)]).map((c) => c.words)
    expect([twice('The fence is'), twice(said), twice('The fence is painted.')]).toEqual([[said], [said], [`${said}\n\nThe fence is painted.`]])
    // The later opening left open: today's rule for an opening left open, for that later pair.
    const left = readCardTurn([reply(cardOpenLine(A), 'Checking now.', end(A, 'working')), reply(cardOpenLine(A), 'The fence is')], { reply: true })
    expect(left[1].cards).toEqual([])
    expect(left.flatMap((r) => r.faults ?? []).map((f) => f.error)).toEqual([expect.stringMatching(/no end line/)])
    // Twice in ONE message stays a fault, told as before.
    const one = readCardTurn([reply('Checking now.'), reply(cardOpenLine(A), 'The fence is up.', end(A), cardOpenLine(A), 'Again.', end(A))], { reply: true })
    expect(one[1].cards.map((c) => c.part)).toEqual(['The fence is up.'])
    expect(one.flatMap((r) => r.faults ?? []).map((f) => f.error)).toEqual([expect.stringMatching(/opened twice in one reply/)])
    // A third message opens it again: it starts over once more.
    const three = readCardTurn([reply(cardOpenLine(A), 'One.', end(A, 'working')), reply(cardOpenLine(A), 'Two.', end(A, 'working')), reply(cardOpenLine(A), 'Three.', end(A))], { reply: true })
    expect(three[2].cards.map((c) => c.part)).toEqual(['Three.'])
    expect(three.flatMap((r) => r.faults ?? [])).toEqual([])
  })

  // Review r5. M1: a double opening in the earlier message no longer drops the later message's line.
  it('a double opening with no line in one message, then a full pair in the next: its first words and the later pair are the card, only the double opening told', () => {
    const turn = readCardTurn([reply(cardOpenLine(A), 'w1', cardOpenLine(A), 'w2'), reply(cardOpenLine(A), 'w3', end(A))], { reply: true })
    expect(turn[1].cards.map((c) => [c.thread, c.part])).toEqual([[A, 'w1\n\nw3']])
    expect(turn[1].carry?.again).toEqual([])
    expect(turn.flatMap((r) => r.faults ?? []).map((f) => f.error)).toEqual([expect.stringMatching(/opened twice in one reply/)])
    expect(cardStreamParts([reply(cardOpenLine(A), 'w1', cardOpenLine(A), 'w2'), reply(cardOpenLine(A), 'w3', end(A))])).toEqual([{ thread: A, words: 'w1\n\nw3', closed: true }])
  })

  // Review r5, F1: a later message's line for a thread an earlier message's pair closed, with no opening there.
  it('a later message with words and the line but no opening: the words above the line are the card, nothing told', async () => {
    const msgs = [reply(cardOpenLine(A), 'Still looking.', end(A, 'working')), reply('Checked the gauge.', 'The fence is up.', end(A))]
    const turn = readCardTurn(msgs, { reply: true })
    expect(turn[1].cards.map((c) => [c.thread, c.state, c.part])).toEqual([[A, 'answered', 'Checked the gauge.\nThe fence is up.']])
    expect(turn.flatMap((r) => r.faults ?? [])).toEqual([])
    expect(turnTextOutsidePairs(turn, msgs)).toBe('')
    const { partsFromTurn } = await import('../../src/core/org/reply-card-earlier.js')
    expect(partsFromTurn([{ thread: A, state: 'answered' }], msgs)[0].part).toBe('Still looking.\n\nChecked the gauge.\nThe fence is up.')
    // The words after the previous tag only: a closed pair of another thread before them keeps its own.
    const after = readCardTurn([msgs[0], reply(cardOpenLine(B), 'Tulips in November.', end(B), 'The fence is up.', end(A))], { reply: true })
    expect(after[1].cards.map((c) => [c.thread, c.part])).toEqual([[B, 'Tulips in November.'], [A, 'The fence is up.']])
    // In the same message as its pair, a second line is no start over: two lines name it, the first is read, the later refused (2026-12-15).
    const same = readCardTags(reply(cardOpenLine(A), 'One.', end(A), 'Two.', end(A)), { reply: true })
    expect(same.errors).toEqual([`2 card lines name ${A}: the first was read, the later one was not`])
    expect(same.cards.map((c) => [c.thread, c.part])).toEqual([[A, 'One.']])
    // Live: the earlier words, then the words above the line below them once it comes.
    expect(cardStreamParts([msgs[0], 'Checked the gauge.'])).toEqual([{ thread: A, words: 'Still looking.', closed: true }])
    expect(cardStreamParts(msgs)).toEqual([{ thread: A, words: 'Still looking.\n\nChecked the gauge.\nThe fence is up.', closed: true }])
  })

  // Review r5, F2 (pinned, not changed): a later pair with no words keeps the words the thread had.
  it('a later message opens and closes the thread with no words: the card keeps its words and takes the later line\'s state and latest', async () => {
    const msgs = [reply(cardOpenLine(A), 'The posts are in.', end(A, 'working')), reply(cardOpenLine(A), `<walnut-card thread="${A}" state="answered" latest="Posts in, wire next"/>`)]
    const turn = readCardTurn(msgs, { reply: true })
    expect(turn[1].cards.map((c) => [c.thread, c.state, c.latest, c.part])).toEqual([[A, 'answered', 'Posts in, wire next', '']])
    expect(turn.flatMap((r) => r.faults ?? [])).toEqual([])
    const { partsFromTurn } = await import('../../src/core/org/reply-card-earlier.js')
    expect(partsFromTurn(turn[1].cards, msgs)[0]).toMatchObject({ state: 'answered', latest: 'Posts in, wire next', part: 'The posts are in.' })
    expect(cardStreamParts(msgs)).toEqual([{ thread: A, words: 'The posts are in.', closed: true }])
  })

  it('the live card while a later message starts a thread over: the old words stay, the new ones grow below them', () => {
    const first = reply(cardOpenLine(A), 'Checking now.', end(A, 'working'))
    expect(cardStreamParts([first, cardOpenLine(A)])).toEqual([{ thread: A, words: 'Checking now.', closed: false }])
    expect(cardStreamParts([first, reply(cardOpenLine(A), '<walnut-c')])).toEqual([{ thread: A, words: 'Checking now.', closed: false }])
    expect(cardStreamParts([first, reply(cardOpenLine(A), 'The fence')])).toEqual([{ thread: A, words: 'Checking now.\n\nThe fence', closed: false }])
    expect(cardStreamParts([first, reply(cardOpenLine(A), 'The fence is up.', end(A))])).toEqual([{ thread: A, words: 'Checking now.\n\nThe fence is up.', closed: true }])
  })

  it('an opening that names no thread id: ignored as an opening, told, its words on no card', () => {
    for (const value of ['none', 'th-...']) {
      const text = reply(`<walnut-card open="${value}"/>`, 'Fence words.', end(A))
      const read = readCardTags(text, { reply: true })
      expect(read.opens ?? []).toEqual([])
      expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, '']])
      expect(read.faults ?? []).toEqual([{ error: expect.stringContaining(JSON.stringify(value)) }])
      expect(read.text).not.toContain('walnut-card')
    }
  })

  it('an opening with other attributes is told, and its end line takes no words', () => {
    const text = reply(`<walnut-card open="${A}" state="working"/>`, 'Fence words.', end(A))
    const read = readCardTags(text, { reply: true })
    expect(read.cards.map((c) => [c.thread, c.part])).toEqual([[A, '']])
    expect(read.faults ?? []).toEqual([{ thread: A, error: expect.stringContaining('alone') }])
  })

  it('faults are no read errors: the check before the turn\'s end never holds a turn for them', () => {
    const text = reply(cardOpenLine(A), 'Fence words.', cardOpenLine(B), 'More.')
    expect(readCardTags(text, { reply: true }).errors).toEqual([])
  })

  it('with the reply switch off the opening is only hidden: no bounds, no faults', () => {
    const read = readCardTags(reply(cardOpenLine(A), 'Fence words.'))
    expect(read.faults ?? []).toEqual([])
    expect(read.text).toBe('Fence words.')
  })
})

describe('the live reader: the pairs of a reply as it streams', () => {
  it('names the open thread and its words so far, then closed with the same words as the card', () => {
    const head = reply('Quick update.', cardOpenLine(A), 'The fence is')
    expect(cardStreamParts([head])).toEqual([{ thread: A, words: 'The fence is', closed: false }])
    const full = reply('Quick update.', cardOpenLine(A), 'The fence is up.', end(A), cardOpenLine(B), 'Seeds')
    expect(cardStreamParts([full])).toEqual([{ thread: A, words: 'The fence is up.', closed: true }, { thread: B, words: 'Seeds', closed: false }])
    // The words of a closed pair are exactly the card's part.
    expect(cardStreamParts([full])[0].words).toBe(readCardTags(full, { reply: true }).cards[0].part)
  })

  it('a half-written end line or opening never shows among the words', () => {
    const text = reply(cardOpenLine(A), 'The fence is up.', '<walnut-card thread="th-aaa')
    expect(cardStreamParts([text])).toEqual([{ thread: A, words: 'The fence is up.', closed: false }])
    expect(cardStreamParts([reply('Hi.', '<walnut-card open="th-aa')])).toEqual([])
  })

  it('a reply with no opening line streams no card, and a duplicate gives no words to the wrong card', () => {
    expect(cardStreamParts([reply('Fence: two metres.', end(A))])).toEqual([])
    const dup = reply(cardOpenLine(A), 'First.', end(A), cardOpenLine(A), 'Again.')
    expect(cardStreamParts([dup])).toEqual([{ thread: A, words: 'First.', closed: true }])
    // R1 as it streams: each opened thread's words, waiting for its line.
    const grouped = reply(cardOpenLine(A), 'Fence.', cardOpenLine(B), 'Seeds.')
    expect(cardStreamParts([grouped])).toEqual([{ thread: A, words: 'Fence.', closed: false }, { thread: B, words: 'Seeds.', closed: false }])
  })

  it('across the turn\'s messages, as the reader: a pair split by a tool call streams as one', () => {
    const first = reply('Checking the fence.', cardOpenLine(A), 'Let me measure it.')
    expect(cardStreamParts([first, 'It is two metres.'])).toEqual([{ thread: A, words: 'Let me measure it.\n\nIt is two metres.', closed: false }])
    expect(cardStreamParts([first, 'It is two metres.', end(A)])).toEqual([{ thread: A, words: 'Let me measure it.\n\nIt is two metres.', closed: true }])
  })
})

describe('a turn read as one (card-turn.ts): a pair may span its messages', () => {
  it('a pair split by a tool call: the end line in a later message takes the words from the opening on, no fault', () => {
    const t = turn(reply('Checking the fence.', cardOpenLine(A), 'Let me measure it.'), 'It is two metres.', reply('Done.', end(A)))
    expect(t.parts).toEqual([[], [], [[A, 'Let me measure it.\n\nIt is two metres.\n\nDone.']]])
    expect(t.faults).toEqual([])
  })

  it('R2: an unclosed pair, then the Stop check\'s send-back answered with the line alone: the line takes the pair\'s words', () => {
    const t = turn(reply(cardOpenLine(A), 'Fence: two metres.', cardOpenLine(B), 'Seeds: Friday.'), reply(end(A), end(B, 'working')))
    expect(t.parts).toEqual([[], [[A, 'Fence: two metres.'], [B, 'Seeds: Friday.']]])
    expect(t.faults).toEqual([])
  })

  it('an earlier message\'s open words with no line by the turn\'s end: told once, from the last message only', () => {
    const t = turn(reply(cardOpenLine(A), 'Fence: two metres.'), 'More about the weather.')
    expect(t.parts).toEqual([[], []])
    expect(t.faults).toEqual([{ thread: A, error: expect.stringMatching(/no end line.*turn/) }])
  })

  it('a turn with no opening line: each message as readCardTags reads it alone', () => {
    const msgs = [reply('Fence: two metres.', end(A)), reply('Seeds: Friday.', end(B))]
    expect(turn(...msgs).parts).toEqual(msgs.map((m) => parts(m)))
  })
})

// Review round 2, L6: a session that forgets one thread's opening is told which thread it is and
// where its words went, so it can give them again; and the turn reads by pairs from its first
// opening on, so words after a closed pair are no card's in the next message as in the same one.
/**
 * 2026-12-24, real use: an agent wrote each answer first, then the opening and the line right under it, and 17 of 19
 * answers were on no card. Such an opening opens nothing: its line reads as one written with no opening.
 */
describe('an opening right over its own line', () => {
  const FENCE = 'The fence is up.', TULIPS = 'The tulips wait.', PEAS = 'The peas are in.'
  const under = (id: string, state = 'answered') => reply(cardOpenLine(id), end(id, state))
  const lost = (id: string, lines: string) => [id, `${id}: the opening line goes above the words, not under them; the ${lines} above it went on no card: give them again between its opening line and its line`]
  const told = (r: ReturnType<typeof turn>) => r.faults.map((f) => [f.thread, f.error])

  it.each<[string, string[], Array<[string, string]>]>([
    ['one answer above it, of several lines', [FENCE, '', TULIPS, under(A)], [[A, `${FENCE}\n\n${TULIPS}`]]],
    ['a blank line between the two', [FENCE, cardOpenLine(A), '', end(A)], [[A, FENCE]]],
    ['the opening at the end of the words\' own line', [`${FENCE} ${cardOpenLine(A)}`, end(A)], [[A, FENCE]]],
    ['two threads, each written so: each its own words', [FENCE, under(A), TULIPS, under(B, 'working')], [[A, FENCE], [B, TULIPS]]],
    ['beside a thread written the right way, before it', [cardOpenLine(A), FENCE, end(A), TULIPS, under(B)], [[A, FENCE], [B, TULIPS]]],
    ['beside a thread written the right way, after it', [FENCE, under(A), cardOpenLine(B), TULIPS, end(B)], [[A, FENCE], [B, TULIPS]]],
    ['nothing above it but another thread\'s pair: that thread\'s words stay its own', [cardOpenLine(A), FENCE, end(A), under(B)], [[A, FENCE], [B, '']]],
    ['the first of two lines of its thread, the words above the second', [under(A, 'working'), FENCE, end(A)], [[A, FENCE]]],
  ])('%s', (_name, lines, want) => {
    const text = reply(...lines)
    expect(turn(text)).toEqual({ parts: [want], faults: [] })
    expect(readCardTags(text, { reply: true }).errors.filter((x) => !x.startsWith('2 card lines name'))).toEqual([])
    // The chat draws the same words on the same cards, and no word twice or lost.
    const pieces = chatCardPieces(text) ?? []
    expect(pieces.flatMap((p) => (p.kind === 'card' ? [[p.thread, p.text]] : []))).toEqual(want.filter(([, words]) => words))
    expect(pieces.map((p) => p.text).join('\n')).not.toContain('walnut-card')
    // The live card never shows other words than the stored one.
    for (const p of cardStreamParts([text])) expect(want).toContainEqual([p.thread, p.words])
  })

  it('words that are another thread\'s never move: under them, open or lost, the line takes none', () => {
    expect(turn(reply(cardOpenLine(A), FENCE, under(B), end(A)))).toEqual({ parts: [[[B, ''], [A, FENCE]]], faults: [] })
    const open = turn(reply(cardOpenLine(A), FENCE, TULIPS, under(B)))
    expect(open.parts).toEqual([[[B, '']]])
    expect(told(open)[0]![0]).toBe(A)
    expect(told(open)[1]).toEqual(lost(B, '2 lines'))
  })

  // Review of 2026-12-26: a line in between stopped A's words, and "three" went on B's card with nothing told.
  it('another thread\'s words still open, stopped by a line in between, never go on its card: told', () => {
    const r = turn(reply(cardOpenLine(A), FENCE, under(C), TULIPS, under(B), PEAS, end(A)))
    expect(r.parts).toEqual([[[C, ''], [B, ''], [A, FENCE]]])
    expect(told(r)).toEqual([lost(B, 'line')])
  })

  // The same review: the first message's pair held no words, and the next message's line under words took none.
  it.each<[string, string[], Array<[string, string]>]>([
    ['before a full pair', [under(C), reply(FENCE, end(C), cardOpenLine(B), TULIPS, end(B))], [[C, FENCE], [B, TULIPS]]],
    ['after a full pair', [under(C), reply(cardOpenLine(B), TULIPS, end(B), FENCE, end(C))], [[B, TULIPS], [C, FENCE]]],
    ['the full pair in the first message', [reply(cardOpenLine(B), TULIPS, end(B), under(C)), reply(FENCE, end(C))], [[C, FENCE]]],
    ['alone', [under(C), reply(FENCE, end(C))], [[C, FENCE]]],
  ])('its thread\'s line in a later message still takes the words above it: %s', (_name, msgs, want) => {
    const r = turn(...msgs)
    expect(r.parts[1]).toEqual(want)
    expect(r.faults).toEqual([])
  })

  it('after a message that opened its thread twice, the first words there are its part, as below any opening of a later message', () => {
    const r = turn(reply(cardOpenLine(A), FENCE, cardOpenLine(A), TULIPS), under(A))
    expect(r.parts[1]).toEqual([[A, FENCE]])
    expect(r.faults.map((f) => f.error)).toEqual([expect.stringContaining('was opened twice in one reply')])
  })

  it('below an opening that names no thread the words are on no card, and that fault alone is told', () => {
    const r = turn(reply('<walnut-card open="the fence"/>', FENCE, under(B)))
    expect(r.parts).toEqual([[[B, '']]])
    expect(r.faults).toHaveLength(1)
  })

  it('across the turn\'s messages', async () => {
    // Opened in an earlier message: its words there and above the line are one part.
    expect(turn(reply(cardOpenLine(A), FENCE), reply(TULIPS, under(A))).parts[1]).toEqual([[A, `${FENCE}\n\n${TULIPS}`]])
    // Beside another thread's pair of an earlier message, as in the same one.
    expect(turn(reply(cardOpenLine(A), FENCE, end(A)), reply(PEAS, under(B)))).toEqual({ parts: [[[A, FENCE]], [[B, PEAS]]], faults: [] })
    // The answer in one message, the two lines alone in the next: read as the line alone is.
    const { partsFromTurn } = await import('../../src/core/org/reply-card-earlier.js')
    const { setCardStream } = await import('../../src/core/org/card-stream-switch.js') as unknown as { setCardStream: (on: boolean) => void }
    setCardStream(true)
    try {
      expect(partsFromTurn([{ thread: A, state: 'answered' }], [FENCE, under(A)])[0]!.part).toBe(FENCE)
      expect(partsFromTurn([{ thread: A, state: 'answered' }], [FENCE, end(A)])[0]!.part).toBe(FENCE)
      // One that opened words is never filed whole.
      expect(partsFromTurn([{ thread: B, state: 'answered' }], [TULIPS, reply(cardOpenLine(A), FENCE, end(A), end(B))]).find((c) => c.thread === B)!.part ?? '').toBe('')
    } finally { setCardStream(false) }
  })

  it('still names every thread it opens, for a reader of stored lines whose words were cut out', () => {
    expect(readCardTags(under(A), { reply: true }).opens).toEqual([A])
  })
})

describe('a line of a thread the turn never opened', () => {
  const faults = (msgs: string[]) => readCardTurn(msgs, { reply: true }).flatMap((r) => (r.faults ?? []).map((f) => [f.thread, f.error]))

  it('its words inside the pair above it (open A, words, words about B, A\'s line, B\'s line): they went on A\'s card', () => {
    expect(faults([reply(cardOpenLine(A), 'The fence is up.', 'The tulips wait.', end(A), end(B))])).toEqual([
      [B, `${B} has a line but no opening line <walnut-card open="${B}"/> before its words: the words for it went on ${A}'s card; give its words again between its opening line and its line`],
    ])
  })

  it('its words where A\'s ran on, with no line for A (open A, words, words about B, B\'s line): on no card, and A told too', () => {
    const told = faults([reply(cardOpenLine(A), 'The fence is up.', 'The tulips wait.', end(B))])
    expect(told.map(([t]) => t)).toEqual([A, B])
    expect(told[1][1]).toContain(`the words for it went on no card`)
    expect(told[1][1]).toContain(`<walnut-card open="${B}"/>`)
  })

  it('words after a closed pair take no card in the next message either, and its line is told the same', () => {
    const one = faults([reply(cardOpenLine(A), 'The fence is up.', end(A), 'The tulips wait.', end(B))])
    const two = faults([reply(cardOpenLine(A), 'The fence is up.', end(A)), reply('The tulips wait.', end(B))])
    expect(two).toEqual(one)
    expect(readCardTurn([reply(cardOpenLine(A), 'The fence is up.', end(A)), reply('The tulips wait.', end(B))], { reply: true })[1].cards.map((c) => [c.thread, c.part])).toEqual([[B, '']])
  })

  it('a merge line and a close on his words need no words, so no opening', () => {
    expect(faults([reply(cardOpenLine(A), 'The fence is up.', end(A), `<walnut-card thread="${B}" merge="${A}" state="answered"/>`)])).toEqual([])
    expect(faults([reply(cardOpenLine(A), 'The fence is up.', end(A), `<walnut-card thread="${B}" state="done" words="close it"/>`)])).toEqual([])
  })

  // QA r13: sessions join his follow-up by opening the target and ending with only his thread's merge line.
  // The server's readers only (mergeCloses: core/org/card-read-now.ts); the live card waits for the phone's port.
  const merged = (...messages: string[]) => {
    const reads = readCardTurn(messages, { reply: true, mergeCloses: true })
    return { parts: reads.map((r) => r.cards.map((c) => [c.thread, c.part])), faults: reads.flatMap((r) => r.faults ?? []) }
  }
  it('a merge line standing in its target\'s open words closes that pair: the words are the merge line\'s part, nothing told', () => {
    const merge = `<walnut-card thread="${B}" merge="${A}"/>`
    const one = merged(reply(cardOpenLine(A), 'The fence is up.', merge))
    expect(one.parts).toEqual([[[B, 'The fence is up.']]])
    expect(one.faults).toEqual([])
    // Over two messages the same.
    expect(merged(reply(cardOpenLine(A), 'The fence is up.'), merge).parts[1]).toEqual([[B, 'The fence is up.']])
    // A merge line into another thread than the one open takes nothing: A's words stay open and are told.
    const other = merged(reply(cardOpenLine(A), 'The fence is up.', `<walnut-card thread="${B}" merge="${C}"/>`))
    expect(other.parts).toEqual([[[B, '']]])
    expect(other.faults.map((f) => f.thread)).toEqual([A])
    // Without the option (the live card, the phone): the pair stays open, as before.
    expect(turn(reply(cardOpenLine(A), 'The fence is up.', merge)).faults.map((f) => f.thread)).toEqual([A])
    expect(cardStreamParts([reply(cardOpenLine(A), 'The fence is up.', merge)])).toEqual([{ thread: A, words: 'The fence is up.', closed: false }])
  })

  // Review answer-once r1, B1 (and B's M1): the target's own line after the merge line keeps its words, as before
  // the merge rule: in the same message or a later one, whatever its state. Only a pair no line of its own closes goes to the merge.
  it('the target\'s own later line closes its pair, never the merge line before it', () => {
    const merge = `<walnut-card thread="${B}" merge="${A}"/>`
    for (const state of ['answered', 'needs', 'done', 'working']) {
      const own = end(A, state, state === 'needs' ? ' ask="Cover the fence?" options="Cover it (recommended); Leave it" user_kind="user_own" user_kind_why="He picks it himself"' : '')
      expect(merged(reply(cardOpenLine(A), 'The fence is up.', merge, own)).parts, state).toEqual([[[B, ''], [A, 'The fence is up.']]])
      expect(merged(reply(cardOpenLine(A), 'The fence is up.', merge), own).parts, `${state}, split`).toEqual([[[B, '']], [[A, 'The fence is up.']]])
      expect(merged(reply(cardOpenLine(A), 'The fence is up.', merge), own).faults, state).toEqual([])
      // As without the option.
      expect(merged(reply(cardOpenLine(A), 'The fence is up.', merge, own)).parts).toEqual(turn(reply(cardOpenLine(A), 'The fence is up.', merge, own)).parts)
    }
    // A opened again in a later message: the merge closed the first pair, the new one is A's own.
    const again = merged(reply(cardOpenLine(A), 'The fence is up.', merge), reply(cardOpenLine(A), 'The gate is hung.', end(A)))
    expect(again.parts).toEqual([[[B, 'The fence is up.']], [[A, 'The gate is hung.']]])
    expect(again.faults).toEqual([])
  })

  // Review answer-once r2, M1: a merge line the reader refuses claims nothing, so A's words stay open and A's fault
  // tells them, as without the option, in one message or with the turn going on in a later one.
  it('a merge line not read as a card (a value it cannot read) leaves its target\'s words open and told', () => {
    const shapes: Array<[string, string[]]> = [
      ['a value it cannot read', [reply(cardOpenLine(A), 'The fence is up.', `<walnut-card thread="${B}" merge="${A}" words="the tag "oak" is on it"/>`)]],
      ['a value it cannot read, split', [reply(cardOpenLine(A), 'The fence is up.', `<walnut-card thread="${B}" merge="${A}" words="the tag "oak" is on it"/>`), 'More.']],
    ]
    for (const [name, msgs] of shapes) {
      const reads = readCardTurn(msgs, { reply: true, mergeCloses: true })
      expect(reads.flatMap((r) => (r.faults ?? []).map((f) => f.thread)), name).toEqual([A])
      expect(reads.flatMap((r) => r.cards.filter((c) => c.merge)), name).toEqual([])
      expect(reads.flatMap((r) => r.faults ?? []), `${name}: as without the option`).toEqual(turn(...msgs).faults)
    }
    // A merge line read as a card after the refused one stands in no open words: it takes none, and A is told.
    const second = merged(reply(cardOpenLine(A), 'The fence is up.', `<walnut-card thread="${B}" merge="${A}" words="the tag "oak" is on it"/>`, `<walnut-card thread="${C}" merge="${A}"/>`))
    expect(second.parts).toEqual([[[C, '']]])
    expect(second.faults.map((f) => f.thread)).toEqual([A])
  })

  // QA round 4's shape (a merge line, then a state line of the same thread): until 2026-12-14 two lines of one thread,
  // both refused, the target's words open and told. A plain merge line takes its own slot now (lib/card-merge-line.ts
  // slotsOf), as in two messages of one turn: both lines read, the merge takes its target's open words, no fault.
  it('a merge line beside a state line of its own thread is read as a card and takes its target\'s open words', () => {
    const merge = `<walnut-card thread="${B}" merge="${A}"/>`
    for (const msgs of [[reply(cardOpenLine(A), 'The fence is up.', merge, end(B, 'waiting'))], [reply(cardOpenLine(A), 'The fence is up.', merge, end(B, 'waiting')), 'More.']]) {
      const reads = readCardTurn(msgs, { reply: true, mergeCloses: true })
      expect(reads.flatMap((r) => r.faults ?? [])).toEqual([])
      expect(reads.flatMap((r) => r.errors)).toEqual([])
      expect(reads[0]!.cards).toEqual([{ thread: B, merge: A, part: 'The fence is up.' }, { thread: B, state: 'waiting', part: '' }])
    }
  })

  // Review answer-once r2, M2: words a reopening gives a merge line were the interim words before the tool calls:
  // held, so the target's later answer replaces them (lib/card-turn.ts pieceOf), as without the option.
  it('a claim granted by its target\'s reopening keeps its words, and the target\'s later answer is added below them', () => {
    const reads = readCardTurn([reply(cardOpenLine(A), 'Looking into it now.', `<walnut-card thread="${B}" merge="${A}"/>`), reply(cardOpenLine(A), 'The fence is up.', end(A))], { reply: true, mergeCloses: true })
    const m = reads[0]!.cards.find((c) => c.merge)!
    expect(m.part).toBe('Looking into it now.')
    expect(joinTurnWords([pieceOf(m), pieceOf(reads[1]!.cards[0]!)]).words).toBe('Looking into it now.\n\nThe fence is up.')
  })
})

// Review round 3: the text outside every pair of a turn that opened cards is the only text that could
// answer a thread it never opened (read by the answered check, removed 2026-12-19).
describe('the turn\'s text outside every pair', () => {
  const j = (...l: string[]) => l.join('\n')
  const outside = (msgs: string[]) => turnTextOutsidePairs(readCardTurn(msgs, { reply: true }), msgs)

  it('before, between and after the pairs, in order; never a pair\'s words or a line', () => {
    expect(outside([j('First the gate.', cardOpenLine(A), 'Words for A.', cardTagLine(A), 'Between them.', cardOpenLine(B), 'Words for B.', cardTagLine(B), 'Last of all.')]))
      .toBe(j('First the gate.', 'Between them.', 'Last of all.'))
  })

  it('across the turn\'s messages, a message before the first opening whole', () => {
    expect(outside(['Looking at the gate now.', j(cardOpenLine(A), 'Words for A.'), j('more for A', cardTagLine(A), 'And the hinge is oiled.')]))
      .toBe('Looking at the gate now.\n\nAnd the hinge is oiled.')
  })

  it('a pair not read (a thread opened twice, a malformed opening) is inside a pair, never outside', () => {
    expect(outside([j(cardOpenLine(A), 'Words for A.', cardTagLine(A), cardOpenLine(A), 'again for A', cardTagLine(A), 'After it.')])).toBe('After it.')
    expect(outside([j('<walnut-card open="oops"/>', 'lost words', cardTagLine(A), 'After it.')])).toBe('After it.')
  })

  it('none outside: empty', () => {
    expect(outside([j(cardOpenLine(A), 'Words for A.', cardTagLine(A))])).toBe('')
  })

  // 2026-12-16 review of the misanswer fix: plain lines (no opening) part the words above each line.
  it('plain lines: only the words after the last line, never a part above a line', () => {
    expect(outside([j('Words for A.', cardTagLine(A, 'working'), '', 'After it.')])).toBe('After it.')
    expect(outside([j(cardTagLine(A), 'Yes, once a week.')])).toBe('Yes, once a week.')
    expect(outside([j('Words for A.', cardTagLine(A), 'Words for B.', cardTagLine(B))])).toBe('')
  })
})
