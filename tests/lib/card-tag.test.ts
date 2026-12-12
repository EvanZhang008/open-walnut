/**
 * The card line a session ends its reply with (src/lib/card-tag.ts; experiment threads_reply_tag,
 * 2026-11-25, the user: the chat reply is "both its reply to me and its reply to the thread"):
 * every form it may take, every reason a wrong one gives, where it counts, and that no reader of a
 * reply's text shows it, while the reply streams in too.
 */
import { describe, expect, it } from 'vitest'
import { CARD_ALIASES, CARD_MAX, CARD_TAG_FORM, CARD_TAIL_LINES, cardLinesOf, cardTagLine, hasCardLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { stripInternalLines, splitInternalLines } from '../../src/lib/internal-lines.js'
import { NO_ACTION_TAG, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { hasWordsBeyondControl, withoutWalnutControl } from '../../src/lib/walnut-control-text.js'

const FENCE = 'th-1a2b3c4d5e6f'
const SEEDS = 'th-0f9e8d7c6b5a'
const WORDS = 'Two metres keeps the deer out.'

describe('the forms a card line takes', () => {
  it('writes the line a session is told to write', () => {
    expect(cardTagLine(FENCE)).toBe(`<walnut-card thread="${FENCE}" state="answered"/>`)
    expect(cardTagLine(FENCE, 'working')).toBe(`<walnut-card thread="${FENCE}" state="working"/>`)
    expect(CARD_TAG_FORM).toBe('<walnut-card thread="th-..." state="answered"/>')
  })

  it.each(['working', 'waiting', 'answered', 'done'] as const)('a state alone: %s', (state) => {
    const read = readCardTags(`${WORDS}\n\n${cardTagLine(FENCE, state)}`)
    expect(read).toEqual({ text: WORDS, cards: [{ thread: FENCE, state }], errors: [], unread: [], unnamed: [], tagged: true })
  })

  it('a title, a summary and a reaction ride the line; entities and spaces read as written', () => {
    const read = readCardTags(`${WORDS}\n<walnut-card thread="${FENCE}" state="answered" title="Orchard  fence" summary="Two metres: &quot;deer&quot; stay out, a -> b &amp; c" seen="yes" />`)
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: FENCE, state: 'answered', title: 'Orchard fence', summary: 'Two metres: "deer" stay out, a -> b & c', seen: true }])
  })

  it('a decision carries what he decides, the choices in order, his kind and why', () => {
    const read = readCardTags(`Which wood?\n<walnut-card thread="${FENCE}" state="needs" ask="Which wood for the fence?" options="Larch; Oak\uff1b Pine ;" kind="spending" why="The oak costs twice the budget he set"/>`)
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: FENCE, state: 'needs', ask: 'Which wood for the fence?', options: ['Larch', 'Oak', 'Pine'], kind: 'spending', why: 'The oak costs twice the budget he set' }])
  })

  // 2026-11-25, a live session marked its choice the status answer's way, and his button read
  // "Raised bed (recommended)" beside the card's own mark.
  it('a choice marked "(recommended)" is the recommended one: the mark leaves its label and it goes first', () => {
    const options = (text: string) => readCardTags(`Which wood?\n<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" options="${text}"/>`).cards[0]?.options
    expect(options('Larch (recommended); Oak')).toEqual(['Larch', 'Oak'])
    expect(options('Larch; Oak (Recommended); Pine')).toEqual(['Oak', 'Larch', 'Pine'])
    // Brackets that say something else stay, and a choice that is only the mark is none.
    expect(options('Larch (local); Oak (recommended) posts; (recommended)')).toEqual(['Oak posts', 'Larch (local)'])
  })

  it('a merge names the open thread this one joins, alone', () => {
    expect(readCardTags(`Same subject.\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`).cards).toEqual([{ thread: SEEDS, merge: FENCE }])
  })

  // 2026-11-29: a reply answered his question and merged its thread; a session that says both writes them on one line.
  it('a merge may say state="answered" (the reply answers his question there): read as the merge alone', () => {
    expect(readCardTags(`It holds.\n<walnut-card thread="${SEEDS}" state="answered" merge="${FENCE}"/>`).cards).toEqual([{ thread: SEEDS, merge: FENCE }])
    expect(readCardTags(`It holds.\n<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" words="put them together"/>`).cards)
      .toEqual([{ thread: SEEDS, merge: FENCE, words: 'put them together' }])
    for (const state of ['working', 'waiting', 'done']) {
      expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="${state}"/>`).errors[0], state).toMatch(/merge goes alone/)
    }
    expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" summary="Holds."/>`).errors[0]).toMatch(/merge goes alone/)
    // A decision line names its ask: a needs riding a merge with none is refused as a decision line is.
    expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="needs"/>`).errors[0]).toMatch(/state="needs" takes ask/)
  })

  // QA r23 (2026-12-12): every real session that joined a follow-up wrote its thread's state line with merge= on it, the
  // card's latest and title too; refused, its words went on no card. Then a plain merge line of the same thread: one line.
  it('a merge may carry the card\'s latest and title; the same merge line written twice in a message is one line', () => {
    const reply = `<walnut-card open="${SEEDS}"/>\n${WORDS}\n<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" latest="Deer kept out" title="Fence height"/>\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`
    // latest is read only with threads_reply_is_card (CardReadOptions reply), as on any line.
    for (const opts of [{ reply: true }, { reply: true, mergeCloses: true }]) {
      const read = readCardTags(reply, opts)
      expect(read.errors, JSON.stringify(opts)).toEqual([])
      expect(read.cards, JSON.stringify(opts)).toEqual([{ thread: SEEDS, merge: FENCE, part: WORDS }])
    }
    expect(readCardTags(reply.replace(' latest="Deer kept out"', '')).cards).toEqual([{ thread: SEEDS, merge: FENCE }])
    // Either order, with no opening: the words above are the one merge line's.
    for (const lines of [[`<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`, `<walnut-card thread="${SEEDS}" merge="${FENCE}" latest="Deer kept out"/>`], [`<walnut-card thread="${SEEDS}" merge="${FENCE}" latest="Deer kept out"/>`, `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`]]) {
      const read = readCardTags(`${WORDS}\n\n${lines.join('\n')}`, { reply: true })
      expect(read.errors).toEqual([])
      expect(read.cards).toEqual([{ thread: SEEDS, merge: FENCE, part: WORDS }])
    }
    // Two merges of one thread into two threads are two lines of it, refused as before.
    expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n<walnut-card thread="${SEEDS}" merge="th-00000000000c"/>`).errors[0]).toMatch(/2 card lines name/)
  })

  // QA r23 item 2: a decision on a thread the same message merges was dropped; the card read For your information.
  it('a decision riding a merge is the decision of the thread it ends on, with the words above it', () => {
    const needs = `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="needs" ask="Wire or wood?" options="Wire (recommended); Wood" kind="user_own" why="He picks the fence" latest="Waits on him" title="Fence kind"/>`
    for (const tail of [needs, `${needs}\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`, `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n${needs}`]) {
      const read = readCardTags(`${WORDS}\n\n${tail}`, { reply: true })
      expect(read.errors, tail).toEqual([])
      expect(read.cards, tail).toEqual([
        { thread: SEEDS, merge: FENCE, part: '' },
        { thread: FENCE, state: 'needs', ask: 'Wire or wood?', options: ['Wire', 'Wood'], kind: 'user_own', why: 'He picks the fence', latest: 'Waits on him', part: WORDS },
      ])
    }
    // The decision's thread named by another line of the message too: one line per thread, refused and told.
    const twice = readCardTags(`${WORDS}\n\n${needs}\n<walnut-card thread="${FENCE}" state="answered"/>`, { reply: true })
    expect(twice.errors.join(' ')).toMatch(new RegExp(`2 card lines name ${FENCE}`))
    expect(twice.unread.find((u) => u.thread === FENCE)?.needs).toBe(true)
  })

  it('several lines, one per thread, in the reply\'s order', () => {
    const read = readCardTags(`${WORDS}\n\n${cardTagLine(FENCE)}\n${cardTagLine(SEEDS, 'working')}\n`)
    expect(read.cards.map((c) => [c.thread, c.state])).toEqual([[FENCE, 'answered'], [SEEDS, 'working']])
    expect(read.text).toBe(WORDS)
  })

  it('a reply that is only the line leaves no words', () => {
    expect(readCardTags(cardTagLine(FENCE))).toMatchObject({ text: '', tagged: true })
    expect(hasCardLine(cardTagLine(FENCE))).toBe(true)
    expect(hasCardLine(WORDS)).toBe(false)
  })

  it('Windows line ends read the same', () => {
    expect(readCardTags(`${WORDS}\r\n${cardTagLine(FENCE)}\r\n`)).toMatchObject({ text: WORDS, cards: [{ thread: FENCE, state: 'answered' }], errors: [] })
  })
})

describe('a wrong line is not read, and says why in one line', () => {
  const reasonOf = (line: string) => {
    const read = readCardTags(`${WORDS}\n${line}`)
    expect(read.cards, line).toEqual([])
    expect(read.errors, line).toHaveLength(1)
    expect(read.errors[0], line).not.toContain('\n')
    // The line still leaves his screen.
    expect(read.text, line).toBe(WORDS)
    return read.errors[0]
  }
  it.each([
    ['an unknown attribute', `<walnut-card thread="${FENCE}" state="answered" colour="red"/>`, /"colour" is no attribute/],
    ['a state that is none', `<walnut-card thread="${FENCE}" state="finished"/>`, /state is working, waiting, answered, done, needs, not "finished"/],
    ['no state', `<walnut-card thread="${FENCE}"/>`, /state is .* not ""/],
    ['a decision with no thread id: it would be lost', '<walnut-card thread="none" state="needs" ask="Larch or oak?" options="Larch; Oak" kind="user_own" why="his fence"/>', /a decision line names its thread by id .* not "none": find the thread's id with thread_list, .* thread_create/],
    ['a decision with no thread id and a wrong state: still a decision', '<walnut-card thread="none" state="need" ask="Larch or oak?" options="Larch; Oak"/>', /a decision line names its thread by id/],
    ['what only a decision carries, with no thread id and no state', '<walnut-card thread="th-placeholder" ask="Larch or oak?"/>', /a decision line names its thread by id/],
    ['an attribute named twice', `<walnut-card thread="${FENCE}" state="working" state="done"/>`, /names state once/],
    ['a tag left open', `<walnut-card thread="${FENCE}" state="answered">`, /one self-closing tag/],
    ['a tag with a closing tag', `<walnut-card thread="${FENCE}" state="answered"></walnut-card>`, /one self-closing tag/],
    ['a quote inside a value', `<walnut-card thread="${FENCE}" state="answered" summary="he said "ok" to it"/>`, /could not be read from .*&quot;/],
    ['a value in single quotes', `<walnut-card thread='${FENCE}' state='answered'/>`, /could not be read/],
    ['seen with another word', `<walnut-card thread="${FENCE}" state="answered" seen="no"/>`, /seen is "yes" or left out/],
    ['a decision with nothing to decide', `<walnut-card thread="${FENCE}" state="needs" options="Larch; Oak"/>`, /state="needs" takes ask=/],
    ['choices on a line that asks nothing', `<walnut-card thread="${FENCE}" state="answered" options="Larch; Oak" kind="spending"/>`, /options, kind go with state="needs" only/],
    ['a merge with more beside it', `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="done"/>`, /merge goes alone/],
    ['a merge into itself', `<walnut-card thread="${FENCE}" merge="${FENCE}"/>`, /merge names another open thread/],
    ['a merge into no thread', `<walnut-card thread="${FENCE}" merge="the fence one"/>`, /merge names another open thread/],
  ])('%s', (_label, line, reason) => {
    expect(reasonOf(line)).toMatch(reason)
  })

  // 2026-11-26, the first hours of real use: 6 of 17 replies with a line named no thread, in turns
  // no message of his started (no note gave the session an id).
  it.each([
    ['the word none', '<walnut-card thread="none" state="answered"/>', 'none'],
    ['a placeholder', '<walnut-card thread="th-placeholder" state="working" summary="The report is updated."/>', 'th-placeholder'],
    ['a made-up id', '<walnut-card thread="th-p572934668" state="done"/>', 'th-p572934668'],
    ['the form copied as it is', '<walnut-card thread="th-..." state="answered"/>', 'th-...'],
    ['a ref of the status question in place of an id', '<walnut-card thread="t1" state="answered"/>', 't1'],
    ['no thread at all', '<walnut-card state="answered"/>', ''],
  ])('a state line with no thread id names no thread, and is no error: %s', (_label, line, value) => {
    const read = readCardTags(`${WORDS}\n${line}\n${cardTagLine(SEEDS, 'working')}`)
    expect(read.unnamed).toEqual([value])
    expect(read.errors).toEqual([])
    expect(read.unread).toEqual([])
    // The other lines still read, and the line leaves his screen like any card line.
    expect(read.cards).toEqual([{ thread: SEEDS, state: 'working' }])
    expect(read.text).toBe(WORDS)
  })

  it('a thread named twice gives no card for it and one reason; the others still read', () => {
    const read = readCardTags(`${WORDS}\n${cardTagLine(FENCE)}\n${cardTagLine(FENCE, 'done')}\n${cardTagLine(SEEDS, 'working')}`)
    expect(read.cards).toEqual([{ thread: SEEDS, state: 'working' }])
    expect(read.errors).toEqual([`2 card lines name ${FENCE}: one line per thread`])
    expect(read.unread).toEqual([{ thread: FENCE, needs: false, error: `2 card lines name ${FENCE}: one line per thread` }])
  })

  it(`more than ${CARD_MAX} lines is a status list: none is read, all leave the text`, () => {
    const ids = Array.from({ length: CARD_MAX + 1 }, (_, i) => `th-00000000000${i}`)
    const read = readCardTags(`${WORDS}\n${ids.map((id) => cardTagLine(id)).join('\n')}`)
    expect(read.cards).toEqual([])
    expect(read.errors).toEqual([`a reply holds at most ${CARD_MAX} card lines, not ${CARD_MAX + 1}`])
    expect(read.text).toBe(WORDS)
    expect(readCardTags(`${WORDS}\n${ids.slice(0, CARD_MAX).map((id) => cardTagLine(id)).join('\n')}`).cards).toHaveLength(CARD_MAX)
  })
})

// 2026-11-25, a live walk: told by the store to "Pass since_you_wrote", a session wrote
// since_you_wrote="..." into its line, and the whole line was dropped as an unknown attribute.
describe('a decision line carries what a write after his words needs', () => {
  const NEEDS = `thread="${FENCE}" state="needs" ask="One big pot or three small ones?" options="One big pot; Three small pots" kind="spending" why="the big pot costs twice the budget he set"`

  it('since and decision ride a decision line', () => {
    const read = readCardTags(`${WORDS}\n<walnut-card ${NEEDS} since="Dropped the planter comparison as he asked." decision="new"/>`)
    expect(read.errors).toEqual([])
    expect(read.cards[0]).toMatchObject({ since: 'Dropped the planter comparison as he asked.', decision: 'new' })
    expect(readCardTags(`<walnut-card ${NEEDS} decision="same"/>`).cards[0]?.decision).toBe('same')
  })

  // 2026-11-29, real use: a turn closed one thread with a thread_update call and wrote a line for
  // another; a line carries his words now, so neither a close he asked for nor a combine needs a call.
  it('a line carries his own words: a close with done, a combine with merge, nowhere else', () => {
    const close = readCardTags(`<walnut-card thread="${FENCE}" state="done" words="the fence is done, close it" summary="Posts are in."/>`)
    expect(close.errors).toEqual([])
    expect(close.cards).toEqual([{ thread: FENCE, state: 'done', words: 'the fence is done, close it', summary: 'Posts are in.' }])
    // The op's own name for them reads the same.
    expect(readCardTags(`<walnut-card thread="${FENCE}" state="done" user_words="close it"/>`).cards).toEqual([{ thread: FENCE, state: 'done', words: 'close it' }])
    const other = 'th-0000000000b2'
    expect(readCardTags(`<walnut-card thread="${FENCE}" merge="${other}" words="put these two together"/>`).cards).toEqual([{ thread: FENCE, merge: other, words: 'put these two together' }])
    // A merge still goes alone otherwise, and words mean nothing on any other state.
    expect(readCardTags(`<walnut-card thread="${FENCE}" merge="${other}" words="together" summary="Fence"/>`).errors[0]).toMatch(/merge goes alone/)
    for (const state of ['working', 'waiting', 'answered', 'needs']) {
      const read = readCardTags(`<walnut-card thread="${FENCE}" state="${state}" ask="Which wood?" words="close it"/>`)
      expect(read.cards, state).toEqual([])
      expect(read.errors[0], state).toMatch(/words="\.\.\." quotes him asking to close the thread, with state="done"/)
    }
  })

  it('the op\'s own field names read as the same attributes, one table', () => {
    expect(CARD_ALIASES).toEqual({ since_you_wrote: 'since', user_kind: 'kind', user_kind_why: 'why', user_words: 'words' })
    const read = readCardTags(`<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" options="Larch; Oak" user_kind="spending" user_kind_why="oak costs twice the budget" since_you_wrote="Checked both suppliers."/>`)
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: FENCE, state: 'needs', ask: 'Which wood?', options: ['Larch', 'Oak'], kind: 'spending', why: 'oak costs twice the budget', since: 'Checked both suppliers.' }])
  })

  it.each([
    ['a field and its alias both', `<walnut-card ${NEEDS} since="Checked." since_you_wrote="Checked again."/>`, /names since once/],
    ['kind and user_kind both', `<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" kind="spending" user_kind="spending"/>`, /names kind once/],
    ['a decision that is neither', `<walnut-card ${NEEDS} decision="maybe"/>`, /decision is "same" or "new", not "maybe"/],
    ['since on a line that asks nothing', `<walnut-card thread="${FENCE}" state="answered" since="Checked."/>`, /since go with state="needs" only/],
    ['decision on a line that asks nothing', `<walnut-card thread="${FENCE}" state="working" decision="same"/>`, /decision go with state="needs" only/],
    ['an alias beside a merge', `<walnut-card thread="${FENCE}" merge="${SEEDS}" since_you_wrote="Checked."/>`, /merge goes alone/],
    ['a field of the op a line does not carry', `<walnut-card ${NEEDS} supersedes="${SEEDS}"/>`, /"supersedes" is no attribute/],
  ])('%s is refused', (_label, line, reason) => {
    const read = readCardTags(line)
    expect(read.cards).toEqual([])
    expect(read.errors[0]).toMatch(reason)
  })

  it('a line not read still names its thread, and whether it asked him to decide', () => {
    const read = readCardTags(`${WORDS}\n<walnut-card ${NEEDS} colour="red"/>\n<walnut-card thread="${SEEDS}" state="finished"/>`)
    expect(read.cards).toEqual([])
    expect(read.unread.map(({ thread, needs }) => ({ thread, needs }))).toEqual([{ thread: FENCE, needs: true }, { thread: SEEDS, needs: false }])
    // Each with why it was not read, one of the reasons the reply gets.
    expect(read.unread.map((u) => u.error)).toEqual(read.errors)
    expect(readCardTags('<walnut-card thread="fence" state="needs"/>').unread).toEqual([])
  })
})

describe('where a card line counts', () => {
  it(`with at most ${CARD_TAIL_LINES} other lines after it: the tasks line and the agent-ack line may follow`, () => {
    const after = ['<walnut-about tasks="abc-123"/>', NO_ACTION_TAG, 'One more line.']
    expect(readCardTags([WORDS, cardTagLine(FENCE), ...after].join('\n'))).toMatchObject({ cards: [{ thread: FENCE }], text: [WORDS, ...after].join('\n') })
    const tooFar = readCardTags([WORDS, cardTagLine(FENCE), ...after, 'And another.'].join('\n'))
    expect(tooFar.cards).toEqual([])
    // It was meant, in the wrong place: the reason says where it goes. He does not see it there either.
    expect(tooFar.errors).toEqual([`the card line for ${FENCE} is not among the reply's last lines: move it to the end`])
    expect(tooFar).toMatchObject({ tagged: true, text: [WORDS, ...after, 'And another.'].join('\n') })
  })

  it('a line further up leaves one blank line between what stood around it', () => {
    const rest = 'Then the beds.\nThen the gate.\nThen the path.\nThen the shed.'
    for (const [text, shown] of [
      [`${WORDS}\n\n${cardTagLine(FENCE)}\n\n${rest}`, `${WORDS}\n\n${rest}`],
      [`${WORDS}\n${cardTagLine(FENCE)}\n\n${rest}`, `${WORDS}\n\n${rest}`],
      [`${WORDS}\n\n${cardTagLine(FENCE)}\n${rest}`, `${WORDS}\n\n${rest}`],
      [`${WORDS}\n${cardTagLine(FENCE)}\n${rest}`, `${WORDS}\n${rest}`],
      [`${cardTagLine(FENCE)}\n\n${rest}`, rest],
    ]) {
      expect(readCardTags(text).text, text).toBe(shown)
      expect(stripInternalLines(text), text).toBe(shown)
      expect(stripInternalLines(text, true), text).toBe(shown)
    }
  })

  it('a line further up for a thread the last lines name again is not an error', () => {
    const read = readCardTags([cardTagLine(FENCE, 'working'), 'One.', 'Two.', 'Three.', 'Four.', cardTagLine(FENCE)].join('\n'))
    expect(read.cards).toEqual([{ thread: FENCE, state: 'answered' }])
    expect(read.errors).toEqual([])
  })

  it('never inside a code fence, an indented block or a sentence', () => {
    for (const text of [
      `The line looks like this:\n\`\`\`\n${cardTagLine(FENCE)}\n\`\`\``,
      `The line looks like this:\n~~~xml\n${cardTagLine(FENCE)}\n~~~`,
      `The line looks like this:\n\n    ${cardTagLine(FENCE)}`,
      `The line looks like this:\n\t${cardTagLine(FENCE)}`,
      `I end my replies with ${cardTagLine(FENCE)} now.`,
      `${cardTagLine(FENCE)} is the line.`,
      // A fence still open at the reply's end: what follows it is code.
      `Here:\n\`\`\`\ncode\n${cardTagLine(FENCE)}`,
    ]) {
      expect(readCardTags(text), text).toEqual({ text, cards: [], errors: [], unread: [], unnamed: [], tagged: false })
      expect(stripInternalLines(text), text).toBe(text)
    }
  })

  it('right after a code block that closed', () => {
    const text = `Here is the plan:\n\`\`\`\nplant\n\`\`\`\n${cardTagLine(FENCE)}`
    expect(readCardTags(text)).toMatchObject({ text: 'Here is the plan:\n```\nplant\n```', cards: [{ thread: FENCE }] })
  })

  it('a tag of another name is not one', () => {
    for (const line of [`<walnut-cards thread="${FENCE}" state="answered"/>`, `<walnut-card-x thread="${FENCE}" state="answered"/>`, `<walnut-thread id="${FENCE}" title="Fence"/>`]) {
      expect(readCardTags(`${WORDS}\n${line}`).tagged, line).toBe(false)
    }
  })
})

describe('he never sees the line', () => {
  const REPLIES: Array<[string, string, string]> = [
    ['after the words', `${WORDS}\n\n${cardTagLine(FENCE)}`, WORDS],
    ['two of them', `${WORDS}\n${cardTagLine(FENCE)}\n${cardTagLine(SEEDS, 'working')}`, WORDS],
    ['a decision, which asks him something', `${WORDS}\n<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" options="Larch; Oak" kind="spending" why="twice the budget"/>`, WORDS],
    ['one that cannot be read', `${WORDS}\n<walnut-card thread="oops" state="answered"/>`, WORDS],
    ['a value with a ">" in it', `${WORDS}\n<walnut-card thread="${FENCE}" state="answered" summary="a -> b"/>`, WORDS],
    ['before the tasks line', `${WORDS}\n${cardTagLine(FENCE)}\n<walnut-about tasks="abc-123"/>`, `${WORDS}\n<walnut-about tasks="abc-123"/>`],
    ['after a status report older habits still write', `${WORDS}\n${cardTagLine(FENCE)}\nFOR_USER_STATE: working\nFOR_USER_NOW: a\nFOR_USER_NEXT: b\nFOR_USER_WAITING_ON: c`, WORDS],
    ['before a thread line older habits still write', `Done. It is on the board.\n${cardTagLine(FENCE)}\n${SEEDS}: working \u00b7 comparing`, 'Done. It is on the board.'],
    ['one line of words, then the line: the words are the whole reply', `Done.\n${cardTagLine(FENCE)}`, 'Done.'],
    ['alone', cardTagLine(FENCE), ''],
  ]
  it.each(REPLIES)('stripInternalLines: %s', (_label, text, shown) => {
    expect(stripInternalLines(text)).toBe(shown)
    expect(stripInternalLines(text, true)).toBe(shown)
    expect(splitInternalLines(text).text).toBe(shown)
    expect(splitInternalLines(text).hidden).toContain('<walnut-card')
  })

  it('the web chat, the thread cards and the session find (stripTurnMarker) drop it, with the tasks line and the marker', () => {
    expect(stripTurnMarker(`${WORDS}\n${cardTagLine(FENCE)}\n<walnut-about tasks="abc-123"/>`)).toBe(WORDS)
    expect(stripTurnMarker(`${WORDS}\n<walnut-about tasks="abc-123"/>\n${cardTagLine(FENCE)}`)).toBe(WORDS)
    expect(stripTurnMarker(`${cardTagLine(FENCE)}\n${NO_ACTION_TAG}`)).toBe('')
  })

  it('the agent-ack line still folds its turn with a card line after it', () => {
    expect(readTurnMarker(`${NO_ACTION_TAG}\n${cardTagLine(FENCE)}`)).toEqual({ text: '', noAction: true })
    expect(readTurnMarker(`${WORDS}\n${cardTagLine(FENCE)}`)).toEqual({ text: WORDS, noAction: false })
  })

  it('words read for a person (a status line, an approval\'s reason) never hold it, whatever its values hold', () => {
    const line = `<walnut-card thread="${FENCE}" state="answered" summary="a -> b, then c > d"/>`
    expect(withoutWalnutControl(`${WORDS}\n${line}`).trim()).toBe(WORDS)
    expect(hasWordsBeyondControl(line)).toBe(false)
    expect(hasWordsBeyondControl(`  ${line}\r\n`)).toBe(false)
  })

  it('while a reply streams in, no step of the line shows, and the words before it stay', () => {
    for (const reply of [`${WORDS}\n\n${cardTagLine(FENCE)}`, `${WORDS}\n${cardTagLine(FENCE)}\n<walnut-card thread="${SEEDS}" state="working" summary="a -> b"/>\n${NO_ACTION_TAG}`, cardTagLine(FENCE)]) {
      for (let end = 1; end <= reply.length; end++) {
        const part = reply.slice(0, end)
        // The first two leave the agent-ack line to the layer that holds it (turn-end-marker.ts); the chat's own reader shows no tag at all.
        const CARD = /walnut-c|thread=|th-1a|th-0f/
        for (const [name, shown, never] of [['stripCardTags', stripCardTags(part, true), CARD], ['stripInternalLines', stripInternalLines(part, true), CARD], ['stripTurnMarker', stripTurnMarker(part, true), /<|walnut|thread=|th-1a/]] as const) {
          expect(shown, `${name} at ${end}: ${JSON.stringify(part)}`).not.toMatch(never)
          if (end >= WORDS.length && reply.startsWith(WORDS)) expect(shown.startsWith(WORDS), `${name} at ${end}`).toBe(true)
        }
      }
    }
  })

  it('while a reply streams in, a line that began the tag but is another tag, or is code, shows', () => {
    expect(stripCardTags(`${WORDS}\n<walnut-cards are`, true)).toBe(`${WORDS}\n<walnut-cards are`)
    expect(stripCardTags('```xml\n<walnut-card thread="th', true)).toBe('```xml\n<walnut-card thread="th')
    // A finished reply holds nothing back: a start that never closed is a card line that cannot be read, hidden and named.
    expect(stripCardTags(`${WORDS}\n<walnut-card thread="th`)).toBe(WORDS)
    expect(stripCardTags(`${WORDS}\n<walnut-cards are`)).toBe(`${WORDS}\n<walnut-cards are`)
  })

  it('while a reply streams in, a last line indented as code is never held back: it would show again at the end', () => {
    // Four spaces, or a tab: an indented block, where the whole line is not a card line either.
    for (const lead of ['    ', '     ', '\t', ' \t', '\u00a0']) {
      const whole = `Run this:\n\n${lead}${cardTagLine(FENCE)}`
      for (let end = whole.length - cardTagLine(FENCE).length; end <= whole.length; end++) {
        const part = whole.slice(0, end)
        expect(stripCardTags(part, true), JSON.stringify(part)).toBe(part)
        // The chat's whole strip too, for the leads its report layer does not hold on its own (it takes up to three of any space as a tag's indent).
        if (/^(?: {4,}|\t)$/.test(lead)) expect(stripInternalLines(part, true), JSON.stringify(part)).toBe(part)
      }
      expect(readCardTags(whole).tagged, JSON.stringify(lead)).toBe(false)
    }
    // Up to three spaces in it is a card line, held from its first characters on.
    for (const lead of ['', ' ', '   ']) {
      expect(stripCardTags(`${WORDS}\n${lead}<walnut-card thr`, true), JSON.stringify(lead)).toBe(WORDS)
      expect(readCardTags(`${WORDS}\n${lead}${cardTagLine(FENCE)}`).cards, JSON.stringify(lead)).toHaveLength(1)
    }
  })

  it('a reader that goes line by line is told which lines are card lines by the same rule', () => {
    const line = cardTagLine(FENCE)
    expect(cardLinesOf([WORDS, line, '```', line, '```', `    ${line}`, `see ${line}`, ` ${line}\r`])).toEqual([false, true, false, false, false, false, false, true])
  })
})
