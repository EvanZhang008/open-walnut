/**
 * Every card of a turn that has no words of its own speaks for the words the turn gave its thread
 * (threads_reply_is_card; fix pass 1 F2, then review round 1 M1, M2, M4; src/core/org/reply-card-earlier.ts),
 * from the turn's messages its end hook carries, card lines where they stood.
 * A line the Stop check held, or a line of the final message with no words above it, takes the part
 * of the newest message of the turn that holds a line for its thread with words above it; with none,
 * the turn's last message with words gives its whole text only when it holds no card line at all;
 * otherwise no part, so another thread's words never land on a card. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { earlierLines, partsFromTurn, withEarlierParts } from '../../../src/core/org/reply-card-earlier.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { cardsNowRead, needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const FENCE = 'th-aaaaaaaaaaaa'
const SEEDS = 'th-bbbbbbbbbbbb'
const WIRE = 'th-cccccccccccc'
const on = () => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true) }
afterEach(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false) })

const fencePart = 'Fence: the posts are in, two metres all round.'
const seedsPart = 'Seeds: Larch Seeds delivers on Friday.'
const line = (thread: string, state = 'answered', more = '') => `<walnut-card thread="${thread}" state="${state}"${more}/>`
const cards = (text: string): CardTag[] => readCardTags(text, { reply: true }).cards
/** A card held from the Stop check: no part (the hook's shape holds no words). */
const held = (text: string): CardTag[] => cards(text).map(({ part: _p, ...c }) => c as CardTag)

describe('a card with no words of its own takes the words the turn gave its thread', () => {
  it('A answered in message 1 and held, the turn ends on B\'s words and B\'s line: A gets message 1\'s part for A', () => {
    const first = `${fencePart}\n\n${line(FENCE)}`
    const final = `${seedsPart}\n\n${line(SEEDS)}`
    const out = partsFromTurn([...held(line(FENCE)), ...cards(final)], [first, final])
    expect(out.map((c) => [c.thread, c.part?.trim()])).toEqual([[FENCE, fencePart], [SEEDS, seedsPart]])
  })

  it('every message that holds a line for the thread with words above it gives them, oldest first', () => {
    const out = partsFromTurn(held(line(FENCE)), [`Older: posts ordered.\n${line(FENCE, 'working')}`, `${fencePart}\n${line(FENCE)}`, `${seedsPart}\n${line(SEEDS)}`])
    expect(out[0].part?.trim()).toBe(`Older: posts ordered.\n\n${fencePart}`)
  })

  it('a placement line alone, after a message with another thread\'s result and line: no part, never that thread\'s words', () => {
    const placement = line(SEEDS, 'working', ' title="Seed potatoes" apart="another subject"')
    const out = partsFromTurn(cards(placement), [`${fencePart}\n\n${line(FENCE)}`, placement])
    expect(out[0].part ?? '').toBe('')
  })

  it('no message holds a line for the thread: the last message with words gives its whole text only when it holds no card line', () => {
    expect(partsFromTurn(held(line(FENCE)), [`${fencePart}\n\n${seedsPart}`, line(FENCE)])[0].part).toBe(`${fencePart}\n\n${seedsPart}`)
    expect(partsFromTurn(cards(line(WIRE)), [`${fencePart}\n${line(FENCE)}`])[0].part ?? '').toBe('')
  })

  it('a line naming an id a merge put under another thread speaks for that thread', () => {
    const OLD = 'th-dddddddddddd'
    const file = { version: 1, taskId: 'lead-1', threads: [{ id: FENCE, title: 'Orchard fence', state: 'working', was: [OLD], messages: [], createdAt: at(0), updatedAt: at(0), by: 'task:lead-1' }] } as never
    expect(partsFromTurn(held(line(FENCE)), [`${fencePart}\n${line(OLD)}`], file)[0].part?.trim()).toBe(fencePart)
  })

  it('a card with a part or a summary of its own keeps it', () => {
    const own = { thread: FENCE, state: 'answered', part: 'Posts in.' } as CardTag
    const older = { thread: SEEDS, state: 'answered', summary: 'Larch Seeds, Friday.' } as CardTag
    expect(partsFromTurn([own, older], [`${fencePart}\n${line(FENCE)}\n\n${seedsPart}\n${line(SEEDS)}`])).toEqual([own, older])
  })

})

describe('withEarlierParts: the turn\'s messages its end hook carries (tests/core/session-hooks/turn-replies.test.ts)', () => {
  it('a turn\'s end gives the held line its part from those messages', () => {
    const final = `${seedsPart}\n\n${line(SEEDS)}`
    const out = withEarlierParts([...held(line(FENCE)), ...cards(final)], [`${fencePart}\n\n${line(FENCE)}`, final])
    expect(out.map((c) => c.part?.trim())).toEqual([fencePart, seedsPart])
  })

  it('every card with words of its own, or no messages: the cards as they are', () => {
    const lines = cards(`Posts in.\n${line(FENCE)}`)
    expect(withEarlierParts(lines, ['Other words.'])).toBe(lines)
    const bare = held(line(FENCE))
    expect(withEarlierParts(bare, [])).toBe(bare)
  })
})

describe('a decision line held from the Stop check', () => {
  it('takes the earlier reply\'s part as its description', () => {
    on()
    const ask = 'Which wire for the fence?'
    const words = 'Two wires fit the posts: welded mesh lasts twenty years, chicken wire costs half. I pick welded mesh.'
    const decision = `<walnut-card thread="${WIRE}" state="needs" ask="${ask}" options="Welded mesh; Chicken wire" kind="spending" why="it is over the budget"/>`
    const out = withEarlierParts([...held(decision), ...cards(line(FENCE, 'working'))], [`${words}\n${decision}`, line(FENCE, 'working')])
    const t = { title: 'Fence wire', titled: true, state: 'working', messages: [] } as unknown as OrgThread
    expect(needsPatch(t, out[0])).toMatchObject({ state: 'needs', ask, reply: words, reply_is: 'reply' })
  })
})

describe('a merge line never takes the place of a state line for its thread (2026-12-10: the answer was stored nowhere)', () => {
  const thread = (id: string, more: Record<string, unknown> = {}) => ({ id, title: id, state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), by: 'task:lead-1', ...more })
  const file = { version: 1, taskId: 'lead-1', threads: [thread(FENCE), thread(SEEDS)] } as never
  const merge = `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`

  it('earlier messages: an answered line, then a merge-only line for the same thread, both kept', () => {
    const out = earlierLines(file, [cards(`${seedsPart}\n\n${line(SEEDS)}`), cards(merge)])
    expect(out.map((c) => [c.thread, c.state ?? `merge ${c.merge}`])).toEqual([[SEEDS, 'answered'], [SEEDS, `merge ${FENCE}`]])
  })

  it('a newer line of its own kind still wins: a later state line over an earlier one', () => {
    const out = earlierLines(file, [cards(`${seedsPart}\n\n${line(SEEDS)}`), cards(`Checking.\n\n${line(SEEDS, 'working')}`)])
    expect(out.map((c) => c.state)).toEqual(['working'])
  })

  // 2026-12-14: one message's lines as a turn's are, one line per thread of each kind (lineSlot).
  it.each([
    ['lines of several messages', true],
    ['the lines of one message', false],
  ])('%s: a state line and a merge line that name one thread now are both kept, in the order written', (_name, apart) => {
    const OLD = 'th-dddddddddddd'
    const moved = { version: 1, taskId: 'lead-1', threads: [thread(FENCE), thread(SEEDS, { was: [OLD] })] } as never
    const lines = apart ? [...cards(`${seedsPart}\n\n${line(OLD)}`), ...cards(merge)] : cards(`${seedsPart}\n\n${line(OLD)}\n${merge}`)
    const now = cardsNowRead(moved, lines)
    expect(now.cards.map((c) => [c.thread, c.state ?? `merge ${c.merge}`])).toEqual([[SEEDS, 'answered'], [SEEDS, `merge ${FENCE}`]])
    expect(now.dropped).toEqual([])
  })

  it('two state lines that name one thread now are still one line per thread, the other dropped (told)', () => {
    const OLD = 'th-dddddddddddd'
    const moved = { version: 1, taskId: 'lead-1', threads: [thread(FENCE), thread(SEEDS, { was: [OLD] })] } as never
    const now = cardsNowRead(moved, cards(`${seedsPart}\n\n${line(OLD)}\n${line(SEEDS, 'working')}`))
    expect(now.cards).toHaveLength(1)
    expect(now.dropped).toEqual([{ thread: OLD, under: SEEDS }])
  })

  // Review rawcard r2, M1 and M2: only one plain state line may stand beside a merge line of its thread, by any id
  // the thread has (one written before a merge put it under the thread) and across the messages of a turn: a decision
  // or a close beside the merge is one line per thread, deduped as two lines of one thread always were, and told.
  const NEEDS = (id: string) => `<walnut-card thread="${id}" state="needs" ask="Wire or wood?" options="Wire (recommended); Wood" kind="user_own" why="He picks the fence" latest="Waits on him"/>`
  it.each([
    ['one message', false],
    ['two messages of a turn', true],
  ])('%s: a decision or a close by an old id beside a merge of its thread is one line per thread, told', (_name, apart) => {
    const OLD = 'th-dddddddddddd'
    const moved = { version: 1, taskId: 'lead-1', threads: [thread(FENCE), thread(SEEDS, { was: [OLD] })] } as never
    for (const [other, kept, dropped] of [[NEEDS(OLD), 'needs', OLD], [line(OLD, 'done', ' needs="nothing"'), `merge ${FENCE}`, OLD], [NEEDS(SEEDS), 'needs', SEEDS]] as const) {
      // The reader sees two ids (or two messages): both lines are read, so the writer's rule decides.
      const lines = apart ? [...earlierLines(moved, [cards(`${seedsPart}\n\n${other}`)]), ...cardsNowRead(moved, cards(merge)).cards] : cards(`${seedsPart}\n\n${other}\n${merge}`)
      if (!apart && other.includes(SEEDS)) continue // one message, one id: the reader refuses both itself (tests/lib/card-tag.test.ts)
      expect(lines, other).toHaveLength(2)
      const now = cardsNowRead(moved, lines)
      expect(now.cards.map((c) => [c.thread, c.state ?? `merge ${c.merge}`]), other).toEqual([[SEEDS, kept]])
      expect(now.dropped, other).toEqual([{ thread: kept === 'needs' || apart ? SEEDS : dropped, under: SEEDS, crossed: true }])
    }
  })

  it('a merge line beside two state lines of its thread by its ids: the three are one line per thread', () => {
    const OLD = 'th-dddddddddddd'
    const moved = { version: 1, taskId: 'lead-1', threads: [thread(FENCE), thread(SEEDS, { was: [OLD] })] } as never
    const now = cardsNowRead(moved, cards(`${seedsPart}\n\n${line(OLD)}\n${line(SEEDS, 'working')}\n${merge}`))
    expect(now.cards).toHaveLength(1)
    expect(now.dropped.map((d) => d.crossed)).toEqual([true, true])
  })

  it('a merge line takes no words from the turn: its thread\'s state line holds them', () => {
    on()
    const out = partsFromTurn([...cards(`${seedsPart}\n\n${line(SEEDS)}`), ...cards(merge)], [`${seedsPart}\n\n${line(SEEDS)}`, merge])
    expect(out.map((c) => c.part?.trim() ?? '')).toEqual([seedsPart, ''])
  })
})

describe('a merge line with no words takes only a message of words with no line (2026-12-11, QA: merge line alone)', () => {
  const merge = `<walnut-card thread="${SEEDS}" merge="${FENCE}"/>`
  it('words with no line, then a merge-only message: the merge line takes those words, filed on its target after the merge', () => {
    on()
    const [m] = partsFromTurn(cards(merge), [seedsPart, merge])
    expect(m.part).toBe(seedsPart)
  })

  it('a state line of its thread with words: the merge line takes none of them (that line carries them)', () => {
    on()
    const out = partsFromTurn(cards(merge), [`${seedsPart}\n\n${line(SEEDS)}`, merge])
    expect(out[0].part ?? '').toBe('')
  })

  // Review answer-once r1, A m2: words with no line, then another thread's wordless line and the merge: those words go on one card.
  it('a message of words with no line that another wordless line takes: the merge line takes none', () => {
    on()
    const out = partsFromTurn([...cards(line(FENCE, 'working')), ...cards(merge)], [seedsPart, `${line(FENCE, 'working')}\n${merge}`])
    expect(out.map((c) => c.part ?? '')).toEqual([seedsPart, ''])
  })
})
