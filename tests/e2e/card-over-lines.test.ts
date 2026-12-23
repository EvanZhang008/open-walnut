/**
 * A card tag written over several lines reaches his card, through the real turn end and store
 * (experiment threads_reply_tag; src/lib/card-tag.ts cardSpans, src/core/org/reply-card.ts,
 * src/core/org/reply-card-stop.ts).
 *
 * 2026-12-01, production: a decision's summary held a short draft over several lines. The reader
 * took a card tag only on one line, so the reply read as holding none: nothing was written to his
 * card, nothing was refused, nothing went back to the session, and the raw tag stayed in the text he
 * reads. Here, with only the CLI faked (tests/helpers/reply-card-flow.ts):
 *   - a reply that is only a decision tag over several lines puts the decision on his card, the
 *     card's summary holds the draft's lines, and the reply he reads holds no part of the tag;
 *   - at the Stop hook a readable one passes and is written right then; a start with no end in the
 *     hook's shape is never sent back, since the shape may have cut a right tag (an older hook keeps
 *     only its first line); the turn's end, which reads the whole reply, writes the card or tells a
 *     tag that truly never closes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { AFTER_PICK, withAfterPick } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-over-lines', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { linesThatAsked } from '../../src/core/sessions/status-thread-asked.js'
import { getTask } from '../../src/core/task-manager.js'
import type { Task } from '../../src/core/types.js'
import { CARD_SPAN_MAX } from '../../src/lib/card-tag.js'
import { cardOf, cliTakes, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000c0a11e5'
const WORDS = 'The rye is booked for Monday.'
const DRAFT = ['Booked for Monday.', 'Suggested note:', 'Hello neighbour,', 'The loaves are ready at nine.', 'The bakery', AFTER_PICK]
/** A decision whose summary is a draft over several lines, as the session wrote it. */
const decision = (thread: string, ask: string) => [
  `<walnut-card thread="${thread}" state="needs" title="Rye order" ask="${ask}" summary="${DRAFT[0]}`,
  ...DRAFT.slice(1),
  '" options="Send; Not yet" kind="outward" why="the note goes to a neighbour in his name"/>',
].join('\n')

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
}, 40_000)

afterAll(stopFlow)

/** The reply as his clients read it from the history the server serves. */
async function shownReplies(): Promise<string[]> {
  const res = await fetch(`${flow.base}/api/v1/sessions/${SID}/history`)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { messages: Array<{ role: string; text?: string }> }
  return body.messages.filter((m) => m.role === 'assistant').map((m) => m.text ?? '')
}

describe('a card tag over several lines', () => {
  it('a reply that is only a decision over lines puts it on his card, the draft\'s lines in its summary, and shows him none of it', async () => {
    await setTag(true)
    await say('Can you order the rye for Monday and draft the note to the neighbour?')
    const rows = await cliTakes()
    const bread = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: needs-you\nFOR_USER_NOW: The note waits for his yes.'
    const endedAt = await turnEnds(rows, `${WORDS}\n\n${decision(bread, 'Send the note to the neighbour?')}`)
    await questionAfter(endedAt)
    const t = of((await readThreads(flow.taskId)).threads, bread)
    expect(t).toMatchObject({ state: 'needs', ask: 'Send the note to the neighbour?', reply: DRAFT.join('\n') })
    expect(t?.options?.map((o) => o.label)).toEqual(['Send', 'Not yet'])
    // What he reads: the words, and no part of the tag.
    const shown = (await shownReplies()).join('\n')
    expect(shown).toContain(WORDS)
    expect(shown).not.toContain('walnut-card')
    for (const l of DRAFT.slice(1)) expect(shown).not.toContain(l)
  }, 60_000)

  // Review 2026-12-01: a session started before the deploy keeps the older hook, whose shape keeps a
  // tag's first line only and the rest as words; the server read that as a start with no end.
  it('at the Stop hook a start with no end in the shape is never sent back nor noted; the whole reply at the turn end writes the card', async () => {
    await say('And ask the mill about the spelt flour, as a decision for me.')
    const rows = await cliTakes()
    const flour = await cardOf(rows[0])
    const start = `<walnut-card thread="${flour}" state="needs" ask="Order spelt from the mill?" summary="The mill has spelt.`
    const good = `${start}\n${withAfterPick('It costs more than the usual flour.')}"\n  options="Order; Wait"\n  kind="spending" why="it costs more than the usual flour"/>`
    // The older hook's shape of that reply: the tag's first line, the rest as words.
    const held = await stopHook(`x\n\n${start}\nx\nx\nx`)
    expect(held.decision).toBeUndefined()
    expect(JSON.stringify(held)).not.toContain('card line')
    expect(linesThatAsked(flow.taskId).has(flour)).toBe(false)
    expect(of((await readThreads(flow.taskId)).threads, flour)?.state).not.toBe('needs')
    // The turn's end reads the whole reply.
    const endedAt = await turnEnds(rows, `The mill has it.\n\n${good}`)
    await questionAfter(endedAt)
    expect(of((await readThreads(flow.taskId)).threads, flour)).toMatchObject({ state: 'needs', ask: 'Order spelt from the mill?', reply: `The mill has spelt.\n${withAfterPick('It costs more than the usual flour.')}` })
  }, 60_000)

  it('at the Stop hook a readable decision over lines passes and is written right then', async () => {
    await say('And the oat delivery, as a decision for me too.')
    const rows = await cliTakes()
    const oats = await cardOf(rows[0])
    const good = `<walnut-card thread="${oats}" state="needs" ask="Take the oat delivery on Friday?"\n  summary="${withAfterPick('The farm can come on Friday.')}"\n  options="Friday; Next week" kind="spending" why="it is a bigger order than usual"/>`
    expect(JSON.stringify(await stopHook(`x\n\n${good}`))).not.toContain('card line')
    expect(of((await readThreads(flow.taskId)).threads, oats)).toMatchObject({ state: 'needs', ask: 'Take the oat delivery on Friday?' })
    const endedAt = await turnEnds(rows, `The farm can come.\n\n${good}`)
    await questionAfter(endedAt)
    expect(of((await readThreads(flow.taskId)).threads, oats)).toMatchObject({ state: 'needs', ask: 'Take the oat delivery on Friday?' })
  }, 60_000)

  it('a tag that truly never closes is hidden from him and told at the turn end', async () => {
    await say('And the barley, as a decision for me.')
    const rows = await cliTakes()
    const barley = await cardOf(rows[0])
    const start = `<walnut-card thread="${barley}" state="needs" ask="Order barley?" summary="Two sacks are left.`
    const reply = `Barley is low.\n${start}\nOne is opened.`
    // The shape is not sent back for it...
    expect(JSON.stringify(await stopHook(`x\n${start}\nx`))).not.toContain('card line')
    const endedAt = await turnEnds(rows, reply)
    await questionAfter(endedAt)
    // ...the turn's end tells it, and he never reads the tag.
    const told = await applyReplyCards({ task: (await getTask(flow.taskId)) as Task, sessionId: SID, reply })
    expect(told.refused.map((r) => r.reason)).toContain(`the card line that starts "${start.slice(0, 40)}" has no closing "/>" within ${CARD_SPAN_MAX} lines: write the whole tag, ending in "/>", with &quot; for a quote inside a value`)
    expect(of((await readThreads(flow.taskId)).threads, barley)?.state).not.toBe('needs')
    const shown = (await shownReplies()).join('\n')
    expect(shown).toContain('Barley is low.')
    expect(shown).not.toContain('Order barley?')
  }, 60_000)
})
