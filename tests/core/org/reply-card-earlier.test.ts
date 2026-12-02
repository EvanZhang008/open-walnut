/**
 * Every card of a turn that has no words of its own speaks for the words the turn gave its thread
 * (threads_reply_is_card; fix pass 1 F2, then review round 1 M1, M2, M4; src/core/org/reply-card-earlier.ts),
 * from the turn's messages as the live stream gave them, card lines where they stood.
 * A line the Stop check held, or a line of the final message with no words above it, takes the part
 * of the newest message of the turn that holds a line for its thread with words above it; with none,
 * the turn's last message with words gives its whole text only when it holds no card line at all;
 * otherwise no part, so another thread's words never land on a card. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { dropTurnTexts, forgetTurnTexts, MESSAGES_MAX, noteTurnText, partsFromTurn, SESSIONS_MAX, startTurnTexts, turnWords, withEarlierParts } from '../../../src/core/org/reply-card-earlier.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const FENCE = 'th-aaaaaaaaaaaa'
const SEEDS = 'th-bbbbbbbbbbbb'
const WIRE = 'th-cccccccccccc'
const on = () => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true) }
afterEach(() => { forgetTurnTexts(); setReplyIsCard(false); setReplyTag(false); setOneMatter(false) })

const fencePart = 'Fence: the posts are in, two metres all round.'
const seedsPart = 'Seeds: Larch Seeds delivers on Friday.'
const line = (thread: string, state = 'answered', more = '') => `<walnut-card thread="${thread}" state="${state}"${more}/>`
const cards = (text: string): CardTag[] => readCardTags(text, { reply: true }).cards
/** A card held from the Stop check: no part (the hook's shape holds no words). */
const held = (text: string): CardTag[] => cards(text).map(({ part: _p, ...c }) => c as CardTag)
const ms = (min: number) => Date.parse(at(min))

describe('a card with no words of its own takes the words the turn gave its thread', () => {
  it('A answered in message 1 and held, the turn ends on B\'s words and B\'s line: A gets message 1\'s part for A', () => {
    const first = `${fencePart}\n\n${line(FENCE)}`
    const final = `${seedsPart}\n\n${line(SEEDS)}`
    const out = partsFromTurn([...held(line(FENCE)), ...cards(final)], [first, final])
    expect(out.map((c) => [c.thread, c.part?.trim()])).toEqual([[FENCE, fencePart], [SEEDS, seedsPart]])
  })

  it('the newest message that holds a line for the thread with words above it wins', () => {
    const out = partsFromTurn(held(line(FENCE)), [`Older: posts ordered.\n${line(FENCE, 'working')}`, `${fencePart}\n${line(FENCE)}`, `${seedsPart}\n${line(SEEDS)}`])
    expect(out[0].part?.trim()).toBe(fencePart)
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

describe('the turn\'s messages come from the live stream, with their lines where they stood', () => {
  it('a message per id, pieces joined; only messages of this turn; taken once', () => {
    on()
    noteTurnText('s-1', 'Before the turn.', 'm0', ms(0))
    noteTurnText('s-1', 'Fence: the posts ', 'm1', ms(2))
    noteTurnText('s-1', `are in.\n${line(FENCE)}`, 'm1', ms(2))
    noteTurnText('s-1', `${seedsPart}\n${line(SEEDS)}`, 'm2', ms(4))
    noteTurnText('s-1', 'The next turn already.', 'm3', ms(9))
    expect(turnWords('s-1', at(5), at(1))).toEqual([`Fence: the posts are in.\n${line(FENCE)}`, `${seedsPart}\n${line(SEEDS)}`])
    expect(turnWords('s-1', at(5), at(1))).toEqual([])
    expect(turnWords('s-1', at(10), at(5))).toEqual(['The next turn already.'])
  })

  it('with no previous end known it looks LOOK_BACK_MS back; a sent-back reply never counts; switch off: nothing is kept', () => {
    on()
    noteTurnText('s-2', 'Long ago.', 'm0', ms(0))
    noteTurnText('s-2', 'Held back for its language.', 'm1', ms(40))
    noteTurnText('s-2', fencePart, 'm2', ms(41))
    dropTurnTexts('s-2', ['m1'])
    expect(turnWords('s-2', at(45))).toEqual([fencePart])
    setReplyIsCard(false)
    noteTurnText('s-3', fencePart, 'm0', ms(1))
    expect(turnWords('s-3', at(5))).toEqual([])
  })

  it('bounded: sessions and messages beyond their caps let the oldest go', () => {
    on()
    for (let i = 0; i <= SESSIONS_MAX; i++) noteTurnText(`s-cap-${i}`, 'Words.', 'm0', ms(1))
    expect(turnWords('s-cap-0', at(5), at(0))).toEqual([])
    expect(turnWords(`s-cap-${SESSIONS_MAX}`, at(5), at(0))).toEqual(['Words.'])
    for (let i = 0; i <= MESSAGES_MAX; i++) noteTurnText('s-many', `Words ${i}.`, `m${i}`, ms(1))
    const got = turnWords('s-many', at(5), at(0))
    expect(got.length).toBe(MESSAGES_MAX)
    expect(got[0]).toBe('Words 1.')
  })

  it('the stream\'s main lane is kept; a subagent\'s words and other sessions\' are not mixed in', async () => {
    on()
    const h = await startTurnTexts()
    try {
      bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: 's-4', delta: `${fencePart}\n${line(FENCE)}`, msgId: 'm1' }, ['main-ai'], { source: 'test' })
      bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: 's-4', delta: 'A subagent says hello.', msgId: 'm2', parentToolUseId: 'tu-1' }, ['main-ai'], { source: 'test' })
      bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: 's-5', delta: seedsPart, msgId: 'm3' }, ['main-ai'], { source: 'test' })
      await new Promise((r) => setTimeout(r, 20))
      expect(turnWords('s-4', new Date(Date.now() + 1000).toISOString())).toEqual([`${fencePart}\n${line(FENCE)}`])
    } finally { h.stop() }
  })

  it('a turn\'s end gives the held line its part from what was kept, and lets the turn go', () => {
    on()
    noteTurnText('s-6', `${fencePart}\n\n${line(FENCE)}`, 'm1', ms(2))
    noteTurnText('s-6', `${seedsPart}\n\n${line(SEEDS)}`, 'm2', ms(3))
    const out = withEarlierParts([...held(line(FENCE)), ...cards(`${seedsPart}\n\n${line(SEEDS)}`)], { sessionId: 's-6', endedAt: at(5), since: at(0) })
    expect(out.map((c) => c.part?.trim())).toEqual([fencePart, seedsPart])
    expect(turnWords('s-6', at(5), at(0))).toEqual([])
  })

  it('every card with words of its own: kept as they are, and the turn is let go all the same', () => {
    on()
    noteTurnText('s-7', 'Other words.', 'm1', ms(2))
    const lines = cards(`Posts in.\n${line(FENCE)}`)
    expect(withEarlierParts(lines, { sessionId: 's-7', endedAt: at(5), since: at(0) })).toEqual(lines)
    expect(turnWords('s-7', at(5), at(0))).toEqual([])
  })
})

describe('a decision line held from the Stop check', () => {
  it('takes the earlier reply\'s part as its description', () => {
    on()
    const ask = 'Which wire for the fence?'
    const words = 'Two wires fit the posts: welded mesh lasts twenty years, chicken wire costs half. I pick welded mesh.'
    const decision = `<walnut-card thread="${WIRE}" state="needs" ask="${ask}" options="Welded mesh; Chicken wire" kind="spending" why="it is over the budget"/>`
    noteTurnText('s-8', `${words}\n${decision}`, 'm1', ms(2))
    const out = withEarlierParts([...held(decision), ...cards(line(FENCE, 'working'))], { sessionId: 's-8', endedAt: at(5), since: at(0) })
    const t = { title: 'Fence wire', titled: true, state: 'working', messages: [] } as unknown as OrgThread
    expect(needsPatch(t, out[0])).toMatchObject({ state: 'needs', ask, reply: words, reply_is: 'reply' })
  })
})
