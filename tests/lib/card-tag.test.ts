/**
 * The card line a session ends its reply with (src/lib/card-tag.ts; experiment threads_reply_tag,
 * 2026-11-25: one chat reply serves as the answer in the chat and as the update to the thread):
 * every form it may take, every reason a wrong one gives, where it counts, and that no reader of a
 * reply's text shows it, while the reply streams in too.
 */
import { describe, expect, it } from 'vitest'
import { CARD_ALIASES, CARD_MAX, CARD_TAG_FORM, CARD_TAIL_LINES, cardLinesOf, cardTagLine, hasCardLine, readCardTags, stripCardTags } from '../../src/lib/card-tag.js'
import { readCardTurn } from '../../src/lib/card-turn.js'
import { stripInternalLines, splitInternalLines } from '../../src/lib/internal-lines.js'
import { NO_ACTION_TAG, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { hasWordsBeyondControl, withoutWalnutControl } from '../../src/lib/walnut-control-text.js'

const FENCE = 'th-1a2b3c4d5e6f'
const SEEDS = 'th-0f9e8d7c6b5a'
const WORDS = 'Two metres keeps the deer out.'
/** The server's reading of a merge line that carries more (lib/card-merge-line.ts), the reply as the card. */
const RIDES = { reply: true, mergeRides: true } as const

describe('the forms a card line takes', () => {
  it('writes the line a session is told to write', () => {
    expect(cardTagLine(FENCE)).toBe(`<walnut-card thread="${FENCE}" state="done"/>`)
    expect(cardTagLine(FENCE, 'working')).toBe(`<walnut-card thread="${FENCE}" state="wip"/>`)
    expect(CARD_TAG_FORM).toBe('<walnut-card thread="th-..." state="done"/>')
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
    // Any other state, or more beside it: the merge alone, and what was beside it is told once.
    const alone = (line: string, what: string) => {
      const read = readCardTags(line)
      expect([read.cards, read.errors], line).toEqual([[{ thread: SEEDS, merge: FENCE }], []])
      expect(read.left, line).toEqual([{ thread: SEEDS, error: expect.stringMatching(new RegExp(`^${SEEDS}: ${what} beside a merge: it goes alone`)), part: 'besideMerge' }])
    }
    for (const state of ['working', 'waiting', 'done" needs="nothing', 'needs']) alone(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="${state}"/>`, 'state')
    alone(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" summary="Holds."/>`, 'summary')
    // With mergeRides (the server's readers) a decision may ride it (below); one with no ask is refused as a decision line
    // is, its error naming the line's own thread, the one the session wrote (review r23a r1, A L5).
    expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}" state="needs" options="Wire; Wood"/>`, RIDES).errors[0]).toMatch(new RegExp(`^${SEEDS} \\(the decision on ${FENCE} its merge line carries\\): a decision takes latest=`))
  })

  // QA r23 (2026-12-12): every real session that joined a follow-up wrote its thread's state line with merge= on it, the
  // card's latest and title too; refused, its words went on no card. Then a plain merge line of the same thread: one line.
  it('with mergeRides a merge may carry the card\'s latest and title; the same merge line written twice in a message is one line', () => {
    const reply = `<walnut-card open="${SEEDS}"/>\n${WORDS}\n<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" latest="Deer kept out" title="Fence height"/>\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`
    // latest is read only with threads_reply_is_card (CardReadOptions reply), as on any line.
    for (const opts of [RIDES, { ...RIDES, mergeCloses: true }]) {
      const read = readCardTags(reply, opts)
      expect(read.errors, JSON.stringify(opts)).toEqual([])
      expect(read.cards, JSON.stringify(opts)).toEqual([{ thread: SEEDS, merge: FENCE, part: WORDS }])
      // latest is not written (the target keeps its own newest line) and the session is told so, once (review r23a r1, A M2, B 5).
      expect(read.notes, JSON.stringify(opts)).toEqual([{ thread: SEEDS, error: expect.stringMatching(new RegExp(`^${SEEDS}: latest="\\.\\.\\." on its merge line was not written`)) }])
    }
    expect(readCardTags(reply.replace(' latest="Deer kept out"', ''), { mergeRides: true }).cards).toEqual([{ thread: SEEDS, merge: FENCE }])
    // Without mergeRides the merge goes alone: what is beside it is left out and told once, and the same merge line again is that line.
    const bare = readCardTags(reply, { reply: true })
    expect([bare.cards, bare.errors]).toEqual([[{ thread: SEEDS, merge: FENCE, part: WORDS }], []])
    expect(bare.left).toEqual([{ thread: SEEDS, error: expect.stringMatching(/latest, title beside a merge: it goes alone/), part: 'besideMerge' }])
    // Either order, with no opening: the words above are the one merge line's.
    for (const lines of [[`<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`, `<walnut-card thread="${SEEDS}" merge="${FENCE}" latest="Deer kept out"/>`], [`<walnut-card thread="${SEEDS}" merge="${FENCE}" latest="Deer kept out"/>`, `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`]]) {
      const read = readCardTags(`${WORDS}\n\n${lines.join('\n')}`, RIDES)
      expect(read.errors).toEqual([])
      expect(read.cards).toEqual([{ thread: SEEDS, merge: FENCE, part: WORDS }])
    }
    // Two merges of one thread into two threads are two lines of it, refused as before.
    expect(readCardTags(`<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n<walnut-card thread="${SEEDS}" merge="th-00000000000c"/>`, RIDES).errors[0]).toMatch(/2 card lines name/)
    // Written twice above other words each: one line, and both its words, once each, in order (none lost unsaid).
    const spread = readCardTags(`Posts first.\n\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n\n${WORDS}\n\n<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered"/>`, RIDES)
    expect(spread.cards).toEqual([{ thread: SEEDS, merge: FENCE, part: `Posts first.\n\n${WORDS}` }])
    // A plain state line of a thread written twice is two lines: the first is read, the later one refused alone (2026-12-15).
    const plainTwice = readCardTags(`${WORDS}\n\n${cardTagLine(FENCE)}\n${cardTagLine(FENCE)}`, RIDES)
    expect(plainTwice.errors).toEqual([`2 card lines name ${FENCE}: the first was read, the later one was not`])
    expect(plainTwice.cards).toEqual([{ thread: FENCE, state: 'answered', part: WORDS }])
  })

  // 2026-12-14, a real reply: its body, the thread's answered line (title, no latest), a few lines of the agent's own,
  // then a merge line for the same thread. Both were refused as two lines of one thread, the answer filed nowhere. A
  // merge line takes its own slot (card-merge-line.ts slotsAmong): the merge goes on and the state line's words file under
  // the thread it joins (the writer's turn rule, reply-card-merged.ts). Another thread's line beside them still reads.
  it('an answered line and a merge line of one thread in one message are both read; a conflicting line is dropped alone', () => {
    const BEDS = 'th-00000000000b'
    const body = 'The tomato beds are dug:\n\n- two beds\n- the plan is in `garden/beds.md`'
    const list = `${FENCE}: answered | title Fence | posts in | unknown`
    const shape = `${body}\n\n<walnut-card thread="${SEEDS}" state="answered" title="Tomato beds"/>\n${list}\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`
    for (const opts of [RIDES, { ...RIDES, mergeCloses: true }, { reply: true }]) {
      const read = readCardTags(shape, opts)
      expect(read.errors, JSON.stringify(opts)).toEqual([])
      expect(read.cards, JSON.stringify(opts)).toEqual([
        { thread: SEEDS, state: 'answered', title: 'Tomato beds', part: body },
        { thread: SEEDS, merge: FENCE, part: list },
      ])
      expect(read.text).not.toContain('<walnut-card')
    }
    // Either order, with no reply option too (the tail rule): both lines read.
    expect(readCardTags(`${WORDS}\n\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n${cardTagLine(SEEDS)}`).errors).toEqual([])
    // A third line of the thread that takes a slot again (a second state line) is refused with the other state line and
    // the merge (review rawcard r2, m1); another thread's line still reads.
    const third = readCardTags(`${shape}\n${cardTagLine(SEEDS, 'working')}\n${cardTagLine(BEDS)}`, RIDES)
    expect(third.errors).toEqual([expect.stringMatching(new RegExp(`^3 card lines name ${SEEDS} and only one of them can stand`))])
    expect(third.cards.map((c) => [c.thread, c.state ?? `merge ${c.merge}`])).toEqual([[BEDS, 'answered']])
  })

  // Review rawcard r1, M1: only a PLAIN state line (working, waiting, answered) lets a merge line of its thread stand
  // beside it. A decision (needs) beside a merge of its own thread would be merged away under the id the merge removes
  // and never put to him; a close (done) beside it says two things of the thread. Both are refused in the read itself,
  // so the Stop check names them back while the turn runs; another thread's line still reads.
  it.each([
    ['a decision', `<walnut-card thread="${SEEDS}" state="needs" ask="Wire or wood?" options="Wire (recommended); Wood" kind="user_own" why="He picks the fence"/>`],
    ['a close', cardTagLine(SEEDS, 'done')],
  ])('%s line and a merge line of one thread in one message are refused, told at once', (_kind, line) => {
    const BEDS = 'th-00000000000b'
    // Alone the line reads, so the refusal below is the merge beside it.
    expect(readCardTags(`${WORDS}\n\n${line}`, RIDES).errors).toEqual([])
    for (const order of [[line, `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`], [`<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`, line]]) {
      for (const opts of [RIDES, { ...RIDES, mergeCloses: true }, { reply: true }]) {
        const read = readCardTags(`${WORDS}\n\n${order.join('\n')}\n${cardTagLine(BEDS)}`, opts)
        expect(read.errors, JSON.stringify(opts)).toEqual([expect.stringMatching(new RegExp(`^2 card lines name ${SEEDS} and only one of them can stand`))])
        expect(read.cards.map((c) => c.thread), JSON.stringify(opts)).toEqual([BEDS])
        expect(read.unread.map((u) => u.thread)).toEqual([SEEDS])
        expect(read.text).not.toContain('<walnut-card')
      }
    }
  })

  // Review rawcard r2, m1 and m2: a merge line stands beside ONE plain state line of its thread only. Beside two (their
  // slot refused) it is refused with them, never read alone under a thread the session is told to write again; a merge
  // line that says state="answered" itself is that thread's state line, so beside a working line all are refused.
  it.each([
    ['beside two plain state lines', `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n${cardTagLine(SEEDS)}\n${cardTagLine(SEEDS, 'working')}`, 3],
    ['saying answered, beside a working line', `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered"/>\n${cardTagLine(SEEDS, 'working')}`, 2],
  ])('a merge line %s is refused with them, told once', (_name, lines, n) => {
    const BEDS = 'th-00000000000b'
    for (const opts of [RIDES, { ...RIDES, mergeCloses: true }]) {
      const read = readCardTags(`${WORDS}\n\n${lines}\n${cardTagLine(BEDS)}`, opts)
      expect(read.errors, JSON.stringify(opts)).toEqual([expect.stringMatching(new RegExp(`^${n} card lines name ${SEEDS} and only one of them can stand`))])
      expect(read.cards.map((c) => c.thread), JSON.stringify(opts)).toEqual([BEDS])
    }
    // A merge line saying answered alone, or beside its own plain line with no state of its own: read.
    expect(readCardTags(`${WORDS}\n\n<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered"/>`, RIDES).errors).toEqual([])
  })

  // QA r23 item 2: a decision on a thread the same message merges was dropped; the card read For your information.
  // Review r23a r1: read as its two ordinary lines, one unit, the words above it the decision's.
  const NEEDS_MERGE = `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="needs" ask="Wire or wood?" options="Wire (recommended); Wood" kind="user_own" why="He picks the fence" latest="Waits on him" title="Fence kind"/>`
  const DECISION = { thread: FENCE, state: 'needs', ask: 'Wire or wood?', options: ['Wire', 'Wood'], kind: 'user_own', why: 'He picks the fence', latest: 'Waits on him', rides: SEEDS }
  it('a decision riding a merge is the plain merge and the decision of the thread it ends on, with the words above it', () => {
    const plain = `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`
    // Alone, then a plain merge line, after one, or written twice: one merge and one decision (review r23a r1, A L1, B 1).
    for (const tail of [NEEDS_MERGE, `${NEEDS_MERGE}\n${plain}`, `${plain}\n${NEEDS_MERGE}`, `${NEEDS_MERGE}\n${NEEDS_MERGE}`]) {
      for (const head of [`${WORDS}\n\n`, `<walnut-card open="${SEEDS}"/>\n${WORDS}\n`]) {
        const read = readCardTags(`${head}${tail}`, RIDES)
        expect(read.errors, tail).toEqual([])
        expect(read.cards, tail).toEqual([{ thread: SEEDS, merge: FENCE, part: '' }, { ...DECISION, part: WORDS }])
      }
    }
    // Words above a plain merge line, and other words above the decision: each keeps its own, so the writer tells the first (A L3).
    expect(readCardTags(`Posts first.\n\n${plain}\n\n${WORDS}\n\n${NEEDS_MERGE}`, RIDES).cards).toEqual([{ thread: SEEDS, merge: FENCE, part: 'Posts first.' }, { ...DECISION, part: WORDS }])
  })

  // Review r23a r1 (A L1, B 1, B 2): one half refused refuses the other, told once; never the merge without its decision or the reverse.
  it.each([
    ['the target named by another line', `<walnut-card thread="${FENCE}" state="answered"/>`, FENCE],
    ['the follow-up thread\'s own line first', `<walnut-card thread="${SEEDS}" state="answered"/>`, SEEDS],
    ['its thread merged into another thread too', `<walnut-card thread="${SEEDS}" merge="th-00000000000c"/>`, SEEDS],
    ['another quote of his on a plain merge line', `<walnut-card thread="${SEEDS}" merge="${FENCE}" words="combine them"/>`, SEEDS],
  ])('a decision merge line is one unit: %s refuses both halves', (_name, other, twice) => {
    const one = other.includes(`thread="${SEEDS}" state=`) ? `${other}\n${NEEDS_MERGE.replace('state="needs"', 'words="join them" state="needs"')}` : `${NEEDS_MERGE.replace('state="needs"', 'words="join them" state="needs"')}\n${other}`
    const read = readCardTags(`${WORDS}\n\n${one}`, { ...RIDES, mergeCloses: true })
    expect(read.cards).toEqual([])
    expect(read.errors).toHaveLength(1)
    expect(read.errors[0]).toMatch(new RegExp(`^2 card lines name ${twice} and only one of them can stand \\(.*not read either\\); the words above them went on no card`))
    expect(read.unread.map((u) => [u.thread, u.needs]).sort()).toEqual([[SEEDS, false], [FENCE, true]])
  })

  // Review r23a r2, N2: the target's own decision line, identical to the one a merge line carries, folds into it; the
  // decision keeps `rides` in either order, so the writer puts it only when the merge goes through (never by line order).
  it('the same decision written on the target and on a merge line keeps rides in either order', () => {
    const own = `<walnut-card thread="${FENCE}" state="needs" ask="Wire or wood?" options="Wire (recommended); Wood" kind="user_own" why="He picks the fence" latest="Waits on him"/>`
    for (const tail of [`${NEEDS_MERGE}\n${own}`, `${own}\n${NEEDS_MERGE}`]) {
      const read = readCardTags(`${WORDS}\n\n${tail}`, RIDES)
      expect(read.errors, tail).toEqual([])
      expect(read.cards.filter((c) => !c.merge), tail).toEqual([{ ...DECISION, part: WORDS }])
      expect(read.cards.filter((c) => c.merge), tail).toEqual([{ thread: SEEDS, merge: FENCE, part: '' }])
    }
  })

  // Review r23a r2, N4 (review B 4, T21): a merge line saying state="answered" and the same merge carrying a decision say two
  // things of one thread: never folded in silence, both refused with the decision, one error naming it, in either order.
  it('an answered merge line and a decision merge line for one thread are refused as one unit, told once', () => {
    const answered = `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="answered" latest="Posts are in"/>`
    for (const tail of [`${answered}\n${NEEDS_MERGE}`, `${NEEDS_MERGE}\n${answered}`, `${answered}\n${NEEDS_MERGE}\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`]) {
      const read = readCardTags(`${WORDS}\n\n${tail}`, { ...RIDES, mergeCloses: true })
      expect(read.cards, tail).toEqual([])
      expect(read.errors, tail).toHaveLength(1)
      expect(read.errors[0], tail).toMatch(new RegExp(`^\\d card lines name ${SEEDS} and only one of them can stand \\(one merge line into ${FENCE} says state="done", another carries a decision on it: give one; neither, nor the decision, was read\\); the words above them went on no card`))
      expect(read.unread.map((u) => [u.thread, u.needs]).sort(), tail).toEqual([[SEEDS, false], [FENCE, true]])
      expect(read.notes ?? [], 'no note of a latest that nothing reads').toEqual([])
    }
    // A plain merge line (no state) beside the decision merge line is still the same line, folded (review r23a r1, A L1).
    expect(readCardTags(`${WORDS}\n\n<walnut-card thread="${SEEDS}" merge="${FENCE}"/>\n${NEEDS_MERGE}`, RIDES).errors).toEqual([])
  })

  it('a held claim and a misplaced line count the decision a merge line carries (review r23a r1, A L4, L6)', () => {
    // His target's words, then the decision on it carried by a merge line, then the target's working line in the next
    // message: the interim words are the decision's (lib/card-turn.ts grants them to it, not to the merge).
    const [first] = readCardTurn([`<walnut-card open="${FENCE}"/>\nPosts are up so far.\n${NEEDS_MERGE}`, `<walnut-card open="${FENCE}"/>\nStill on it.\n<walnut-card thread="${FENCE}" state="working"/>`], { ...RIDES, mergeCloses: true })
    expect(first!.cards).toEqual([{ thread: SEEDS, merge: FENCE, part: '' }, { ...DECISION, part: 'Posts are up so far.' }])
    // With the reply as the card off (latest is no attribute then), a decision merge line further up is named misplaced for both threads.
    const off = readCardTags(`${NEEDS_MERGE.replace(' latest="Waits on him"', '')}\none\ntwo\nthree\nfour\n${cardTagLine('th-00000000000c')}`, { mergeRides: true })
    expect(off.errors).toEqual([SEEDS, FENCE].map((id) => `the card line for ${id} is not among the reply's last lines: move it to the end`))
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

describe('a line nothing can be taken from is not read, and says why in one line; one with a wrong part is read without it', () => {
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
    ['a decision with no thread id: it would be lost', '<walnut-card thread="none" state="needs" ask="Larch or oak?" options="Larch; Oak" kind="user_own" why="his fence"/>', /a decision line names its thread by id .* not "none": find the thread's id with thread_list, .* thread_create/],
    ['a decision with no thread id and a wrong state: still a decision', '<walnut-card thread="none" state="need" ask="Larch or oak?" options="Larch; Oak"/>', /a decision line names its thread by id/],
    ['what only a decision carries, with no thread id and no state', '<walnut-card thread="th-placeholder" ask="Larch or oak?"/>', /a decision line names its thread by id/],
    ['a tag left open', `<walnut-card thread="${FENCE}" state="answered">`, /one self-closing tag/],
    ['a tag with a closing tag', `<walnut-card thread="${FENCE}" state="answered"></walnut-card>`, /one self-closing tag/],
    ['a quote inside a value', `<walnut-card thread="${FENCE}" state="answered" summary="the tag "oak" is on it"/>`, /could not be read from .*&quot;/],
    ['a value in single quotes', `<walnut-card thread='${FENCE}' state='answered'/>`, /could not be read/],
    ['a decision with nothing to decide', `<walnut-card thread="${FENCE}" state="needs" options="Larch; Oak"/>`, /a decision takes latest=/],
    ['choices with no question on a line that asks nothing: never a line that asks nothing', `<walnut-card thread="${FENCE}" state="answered" options="Larch; Oak"/>`, /a decision takes latest=/],
    ['two threads: which card it means cannot be known', `<walnut-card thread="${FENCE}" thread="${SEEDS}" state="answered"/>`, /names one thread, not/],
    ['a merge into itself', `<walnut-card thread="${FENCE}" merge="${FENCE}"/>`, /merge names another open thread/],
    ['a merge into no thread', `<walnut-card thread="${FENCE}" merge="the fence one"/>`, /merge names another open thread/],
  ])('%s', (_label, line, reason) => {
    expect(reasonOf(line)).toMatch(reason)
  })

  // A send-back for one wrong word makes the session write its whole reply again: two nearly equal messages in the chat.
  it.each([
    ['an unknown attribute', `<walnut-card thread="${FENCE}" state="answered" colour="red"/>`, { thread: FENCE, state: 'answered' }, /"colour" is no attribute/, 'stray'],
    ['a state that is none: wip, never done by a guess', `<walnut-card thread="${FENCE}" state="finished"/>`, { thread: FENCE, state: 'working' }, /state is wip, snoozed, done, not "finished": read as wip/, 'state'],
    ['no state', `<walnut-card thread="${FENCE}"/>`, { thread: FENCE, state: 'working' }, /state is .* not "": read as wip/, 'state'],
    ['an attribute named twice: the first one', `<walnut-card thread="${FENCE}" state="working" summary="One coat." summary="Two coats."/>`, { thread: FENCE, state: 'working', summary: 'One coat.' }, /names summary once: the first one is read/, 'twice'],
    ['two states: wip, never done by a guess', `<walnut-card thread="${FENCE}" state="done" state="wip"/>`, { thread: FENCE, state: 'working' }, /names state once, not "done" and "wip": read as wip/, 'state'],
    ['seen with another word', `<walnut-card thread="${FENCE}" state="answered" seen="no"/>`, { thread: FENCE, state: 'answered' }, /seen is "yes" or left out/, 'yesOnly'],
    ['choices on a line that asks nothing: a decision, its title its question', `<walnut-card thread="${FENCE}" state="answered" options="Larch; Oak" kind="spending" title="Which wood for the fence?"/>`, { thread: FENCE, state: 'needs', title: 'Which wood for the fence?', ask: 'Which wood for the fence?', kind: 'spending', options: ['Larch', 'Oak'], noAsk: true }, /options goes with needs="you": read as a decision/, 'asDecision'],
    ['a merge with more beside it: the merge alone', `<walnut-card thread="${SEEDS}" merge="${FENCE}" state="done" needs="nothing"/>`, { thread: SEEDS, merge: FENCE }, /state beside a merge: it goes alone/, 'besideMerge'],
  ] as const)('read without what it got wrong, told once, sent back for nothing: %s', (_label, line, card, reason, part) => {
    const read = readCardTags(`${WORDS}\n${line}`)
    expect(read.cards, line).toEqual([card])
    expect([read.errors, read.unread], line).toEqual([[], []])
    expect(read.left, line).toEqual([{ thread: card.thread, error: expect.stringMatching(reason), part }])
    expect(read.left![0]!.error, line).not.toContain('\n')
    expect(read.text, line).toBe(WORDS)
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
    expect(read.errors).toEqual([`2 card lines name ${FENCE} and only one of them can stand`])
    expect(read.unread).toEqual([{ thread: FENCE, needs: false, error: `2 card lines name ${FENCE} and only one of them can stand` }])
  })

  // 2026-12-15, QA (3 of 3 runs, a real session, cards on): one reply opened its thread, said a sentence, wrote the working
  // line, the tasks line, then a second working line for the same thread with title and apart. Both lines were refused, so
  // no card was drawn and the thread the opening named was never made. The org's rule: a conflicting line drops only itself.
  it('a second plain state line for one thread drops only itself: the first is read, one error names the later one', () => {
    const said = 'The compost bins are turned and the beds are mulched.'
    const shape = [`<walnut-card open="${SEEDS}"/>`, said, cardTagLine(SEEDS, 'working'), '<walnut-about tasks="task-garden1"/>',
      `<walnut-card thread="${SEEDS}" state="working" title="Compost bins" apart="the shed roof is another matter"/>`].join('\n')
    for (const opts of [{ ...RIDES, mergeCloses: true, under: true, said: true, underApart: true }, RIDES, { reply: true }]) {
      const read = readCardTags(shape, opts)
      expect(read.cards, JSON.stringify(opts)).toEqual([{ thread: SEEDS, state: 'working', part: said }])
      expect(read.errors, JSON.stringify(opts)).toEqual([`2 card lines name ${SEEDS}: the first was read, the later one was not`])
      expect(read.unread, JSON.stringify(opts)).toEqual([])
      expect(read.opens).toEqual([SEEDS])
      expect(read.text).not.toContain('<walnut-card')
    }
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
  it('a line carries his own words: a close with done, a combine with merge, his answer to a waiting decision with any state', () => {
    const close = readCardTags(`<walnut-card thread="${FENCE}" state="done" words="the fence is done, close it" summary="Posts are in."/>`)
    expect(close.errors).toEqual([])
    expect(close.cards).toEqual([{ thread: FENCE, state: 'done', words: 'the fence is done, close it', summary: 'Posts are in.' }])
    // The op's own name for them reads the same.
    expect(readCardTags(`<walnut-card thread="${FENCE}" state="done" user_words="close it"/>`).cards).toEqual([{ thread: FENCE, state: 'done', words: 'close it' }])
    const other = 'th-0000000000b2'
    expect(readCardTags(`<walnut-card thread="${FENCE}" merge="${other}" words="put these two together"/>`).cards).toEqual([{ thread: FENCE, merge: other, words: 'put these two together' }])
    // A merge still goes alone otherwise: what is beside it is left out and told.
    for (const [line, opts] of [[`<walnut-card thread="${FENCE}" merge="${other}" words="together" title="Fence"/>`, {}], [`<walnut-card thread="${FENCE}" merge="${other}" words="together" summary="Fence"/>`, RIDES]] as const) {
      const read = readCardTags(line, opts)
      // With reply the line carries its part too (none here): only what the merge says is checked.
      expect(read.cards.map(({ part: _part, ...c }) => c), line).toEqual([{ thread: FENCE, merge: other, words: 'together' }])
      expect(read.left?.[0]?.error, line).toMatch(/beside a merge: it goes alone/)
    }
    // On a thread whose decision waits they answer it, with whatever state the line gives it; the id names one of several (2026-12-27).
    for (const state of ['working', 'waiting', 'answered', 'done']) {
      const read = readCardTags(`<walnut-card thread="${FENCE}" state="${state}" decision="ak-1cedar22" words="cedar, please"/>`)
      expect(read.errors, state).toEqual([])
      expect(read.cards[0], state).toMatchObject({ words: 'cedar, please', answersId: 'ak-1cedar22' })
    }
    const bare = readCardTags(`<walnut-card thread="${FENCE}" state="working" decision="ak-1cedar22"/>`)
    expect([bare.cards, bare.left?.[0]?.error]).toEqual([[{ thread: FENCE, state: 'working' }], expect.stringMatching(/decision go with/)])
  })

  it('the op\'s own field names read as the same attributes, one table', () => {
    expect(CARD_ALIASES).toEqual({ since_you_wrote: 'since', user_kind: 'kind', user_kind_why: 'why', user_words: 'words' })
    const read = readCardTags(`<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" options="Larch; Oak" user_kind="spending" user_kind_why="oak costs twice the budget" since_you_wrote="Checked both suppliers."/>`)
    expect(read.errors).toEqual([])
    expect(read.cards).toEqual([{ thread: FENCE, state: 'needs', ask: 'Which wood?', options: ['Larch', 'Oak'], kind: 'spending', why: 'oak costs twice the budget', since: 'Checked both suppliers.' }])
  })

  it('supersedes names the questions a decision replaces, by their ids, as thread_update does', () => {
    const read = readCardTags(`<walnut-card ${NEEDS} supersedes="ask-0a1b2c; ak-0123456789"/>`)
    expect(read.errors).toEqual([])
    expect(read.cards[0]).toMatchObject({ thread: FENCE, state: 'needs', supersedes: ['ask-0a1b2c', 'ak-0123456789'] })
  })

  it.each([
    ['a field and its alias both: the first', `<walnut-card ${NEEDS} since="Checked." since_you_wrote="Checked again."/>`, /names since once: the first one is read/, { state: 'needs', since: 'Checked.' }, 'twice'],
    ['kind and user_kind both: the first', `<walnut-card thread="${FENCE}" state="needs" ask="Which wood?" kind="spending" user_kind="user_own"/>`, /names kind once: the first one is read/, { state: 'needs', kind: 'spending' }, 'twice'],
    ['a decision that is neither', `<walnut-card ${NEEDS} decision="maybe"/>`, /decision is "same", "new" or the task's decision id \(ask-\.\.\.\), not "maybe"/, { state: 'needs', decision: undefined }, 'decisionId'],
    ['a decision id of no report\'s kind', `<walnut-card ${NEEDS} decision="ak-0123456789"/>`, /decision is "same", "new" or the task's decision id/, { state: 'needs', decision: undefined }, 'decisionId'],
    ['since on a line that asks nothing', `<walnut-card thread="${FENCE}" state="answered" since="Checked."/>`, /since go with needs="you" only/, { state: 'answered', since: undefined }, 'needsOnly'],
    ['decision on a line that asks nothing', `<walnut-card thread="${FENCE}" state="working" decision="same"/>`, /decision go with needs="you" only/, { state: 'working', decision: undefined }, 'needsOnly'],
    ['an alias beside a merge', `<walnut-card thread="${FENCE}" merge="${SEEDS}" since_you_wrote="Checked."/>`, /since beside a merge: it goes alone/, { merge: SEEDS, since: undefined }, 'besideMerge'],
    ['a field of the op a line does not carry', `<walnut-card ${NEEDS} ask_owner="${SEEDS}"/>`, /"ask_owner" is no attribute/, { state: 'needs', ask: 'One big pot or three small ones?' }, 'stray'],
    ['supersedes that names no question', `<walnut-card ${NEEDS} supersedes="${SEEDS}"/>`, /supersedes names the ids of the questions this one replaces/, { state: 'needs', ask: 'One big pot or three small ones?', supersedes: undefined }, 'decisionId'],
    ['supersedes on a line that asks nothing', `<walnut-card thread="${FENCE}" state="working" supersedes="ask-0a1b2c"/>`, /supersedes go with needs="you" only/, { state: 'working', supersedes: undefined }, 'needsOnly'],
  ] as const)('%s: read without it, told once', (_label, line, reason, card, part) => {
    const read = readCardTags(line)
    expect(read.errors).toEqual([])
    expect(read.cards).toHaveLength(1)
    expect(read.cards[0]).toMatchObject({ thread: FENCE, ...Object.fromEntries(Object.entries(card).filter(([, v]) => v !== undefined)) })
    for (const [k, v] of Object.entries(card)) if (v === undefined) expect(read.cards[0], k).not.toHaveProperty(k)
    expect(read.left).toEqual([{ thread: FENCE, error: expect.stringMatching(reason), part }])
  })

  it('a line read without a wrong part still says which thread and why; one nothing can be taken from names its thread, and whether it asked him to decide', () => {
    const read = readCardTags(`${WORDS}\n<walnut-card ${NEEDS} colour="red"/>\n<walnut-card thread="${SEEDS}" state="finished"/>`)
    expect(read.cards.map((c) => [c.thread, c.state])).toEqual([[FENCE, 'needs'], [SEEDS, 'working']])
    expect([read.errors, read.unread]).toEqual([[], []])
    expect(read.left?.map((x) => x.thread)).toEqual([FENCE, SEEDS])
    const none = readCardTags(`${WORDS}\n<walnut-card thread="${FENCE}" state="needs" options="Larch; Oak"/>\n<walnut-card thread="${SEEDS}" state="answered" summary="the tag "oak" is on it"/>`)
    expect(none.cards).toEqual([])
    expect(none.unread.map(({ thread, needs }) => ({ thread, needs }))).toEqual([{ thread: FENCE, needs: true }, { thread: SEEDS, needs: false }])
    // Each with why it was not read, one of the reasons the reply gets.
    expect(none.unread.map((u) => u.error)).toEqual(none.errors)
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
    ['before a line of its own words naming a thread, which stays', `Done. It is on the board.\n${cardTagLine(FENCE)}\n${SEEDS}: working \u00b7 comparing`, `Done. It is on the board.\n${SEEDS}: working \u00b7 comparing`],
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
