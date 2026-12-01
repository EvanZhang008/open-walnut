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
 *   - at the Stop hook, such a tag that never closes is sent back with its reason, and a readable one
 *     passes and is written right then.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-over-lines', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { CARD_SPAN_MAX } from '../../src/lib/card-tag.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000c0a11e5'
const WORDS = 'The rye is booked for Monday.'
const DRAFT = ['Booked for Monday.', 'Suggested note:', 'Hello neighbour,', 'The loaves are ready at nine.', 'The bakery']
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
    const bread = filedUnder(rows[0])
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

  it('at the Stop hook a decision over lines that never closes is sent back with its reason; a readable one passes and is written', async () => {
    await say('And ask the mill about the spelt flour, as a decision for me.')
    const rows = await cliTakes()
    const flour = filedUnder(rows[0])
    const start = `<walnut-card thread="${flour}" state="needs" ask="Order spelt from the mill?" summary="The mill has spelt."`
    // The shape the hook sends: a line of words, then the tag's lines (its last one without "/>").
    const held = await stopHook(`x\n\n${start}\noptions="Order; Wait" kind="spending" why="it costs more than the usual flour"`)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`the card line that starts "${start.slice(0, 40)}" has no closing "/>" within ${CARD_SPAN_MAX} lines`)
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === flour)?.state).not.toBe('needs')

    const good = `${start}\n  options="Order; Wait"\n  kind="spending" why="it costs more than the usual flour"/>`
    const passed = await stopHook(`x\n\n${good}`)
    expect(JSON.stringify(passed)).not.toContain('card line')
    expect(of((await readThreads(flow.taskId)).threads, flour)).toMatchObject({ state: 'needs', ask: 'Order spelt from the mill?' })
    const endedAt = await turnEnds(rows, `The mill has it.\n\n${good}`)
    await questionAfter(endedAt)
    expect(of((await readThreads(flow.taskId)).threads, flour)).toMatchObject({ state: 'needs', ask: 'Order spelt from the mill?' })
  }, 60_000)
})
