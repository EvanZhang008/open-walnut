/**
 * A turn of several messages files each message's part under the questions of his it answered
 * (threads_reply_is_card; src/core/org/reply-part-answers.ts partByMessage). 2026-12-03: a turn
 * answered his first question in one message; his second question reached it during the turn, in a
 * thread of its own, and a second message of the turn answered it and merged that thread in. The
 * second message's words were filed under both questions, the first message's never. With no merge
 * in the turn every message of his takes the turn's newest words, as before. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { linesByMessage } from '../../../src/core/org/turn-words.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const SAW = () => true
const TURN = { after: at(3), upTo: at(10) }
const BED = 'The raised bed takes 40 cm of soil: two parts topsoil, one part compost, over a layer of cardboard.'
const HOSE = 'A 15 m hose reaches the bed from the tap by the shed, with a metre to spare.'

/** "bed" (his question at 4) and "hose" (his question at 6, a thread of its own), the hose thread merged into the bed one. */
function merged(): { f: ThreadsFile; bed: string; hose: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the raised bed be?', via: 'chat', at: at(4) }).file
  const bed = f.threads[0].id
  f = fileMessage(f, { text: 'separately: how long a hose do I need?', via: 'chat', at: at(6) }).file
  const hose = f.threads.find((t) => t.id !== bed)!.id
  f = mergeThreads(f, hose, bed, 'human', at(8)).file
  return { f, bed, hose }
}
const lines = (text: string): CardTag[] => readCardTags(text, { reply: true }).cards
const file = (f: ThreadsFile, cards: CardTag[], blocks?: CardTag[][]) =>
  setAnswers(f, byMessage(partAnswers(f, cards, SAW, TURN, TURN.upTo, blocks && linesByMessage(blocks)), { sid: 'lead-session' })).file
const answers = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!.messages.map((m) => m.answer?.text)

describe('a turn of several messages: each question of his takes the part that answered it', () => {
  it('the incident order: the first message answers his first question, the second merges his second in and answers it', () => {
    const { f, bed, hose } = merged()
    const a = lines(`${BED}\n\n<walnut-card thread="${bed}" state="answered"/>`)
    const b = lines(`${HOSE}\n\n<walnut-card thread="${bed}" state="answered"/>\n\n<walnut-card thread="${hose}" merge="${bed}"/>`)
    const next = file(f, b, [a, b])
    expect(answers(next, bed)).toEqual([BED, HOSE])
    // On main: both took the second message's words.
    expect(answers(file(f, b), bed)).toEqual([HOSE, HOSE])
  })

  it('a holding first message: its words are held under his first question, the second question gets its own answer', () => {
    const { f, bed, hose } = merged()
    const a = lines(`Measuring the bed first.\n\n<walnut-card thread="${bed}" state="working"/>`)
    const b = lines(`${HOSE}\n\n<walnut-card thread="${bed}" state="answered"/>\n\n<walnut-card thread="${hose}" merge="${bed}"/>`)
    const [q1, q2] = file(f, b, [a, b]).threads.find((t) => t.id === bed)!.messages
    expect(q1.answer).toMatchObject({ text: 'Measuring the bed first.', interim: true })
    expect(q2.answer).toMatchObject({ text: HOSE, part: true })
    expect(q2.answer!.interim).toBeUndefined()
  })

  it('the merging message has no words for the thread: the thread\'s line speaks for the moved question', () => {
    const { f, bed, hose } = merged()
    const a = lines(`${BED}\n\n<walnut-card thread="${bed}" state="answered"/>`)
    const b = lines(`<walnut-card thread="${hose}" merge="${bed}"/>`)
    // The turn's line for the bed thread is the first message's (the reply holds none for it).
    expect(answers(file(f, a, [a, b]), bed)).toEqual([BED, BED])
  })

  it('no merge in the turn: every question takes the newest message\'s words, as before', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the raised bed be?', via: 'chat', at: at(4) }).file
    const bed = f.threads[0].id
    f = fileMessage(f, { text: 'and which compost?', via: 'chat', threadId: bed, at: at(6) }).file
    const a = lines(`Checking.\n\n<walnut-card thread="${bed}" state="working"/>`)
    const b = lines(`${BED}\n\n<walnut-card thread="${bed}" state="answered"/>`)
    expect(file(f, b, [a, b])).toEqual(file(f, b))
    expect(answers(file(f, b, [a, b]), bed)).toEqual([BED, BED])
  })

  it('one message only: the same as without the turn\'s messages', () => {
    const { f, bed, hose } = merged()
    const b = lines(`${HOSE}\n\n<walnut-card thread="${bed}" state="answered"/>\n\n<walnut-card thread="${hose}" merge="${bed}"/>`)
    expect(file(f, b, [b])).toEqual(file(f, b))
  })
})
