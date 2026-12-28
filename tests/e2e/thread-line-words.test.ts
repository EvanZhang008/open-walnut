/**
 * A status line's newer words go on a card he has not read, above its result (experiment
 * threads_line_words_current, src/core/sessions/status-thread-line.ts; 2026-12-01: a card took 13
 * waiting lines with new words in 28 hours and showed a five-day-old summary the whole time, and the
 * session was never told). On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 *
 *   - his question is answered on a card, which he has not read;
 *   - the next turn's waiting line with a new summary: his view shows the card answered, the new
 *     words above the earlier result;
 *   - a second line replaces only the words, the same result under them;
 *   - he acknowledges the card; a working line whose needs="nothing" says its words are only a step of the work: they are on
 *     the card, counted as handled;
 *   - a card Walnut closed by itself (settled) opens again for an answered line with new words: his
 *     view shows it again, with those words.
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-line-words', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { shownToHim } from '../../src/core/org/thread-view.js'
import { lineWordsCurrentNow } from '../../src/core/sessions/status-thread-line.js'
import { cardOf, cliTakes, flow, noticeTurnEnds, of, questionAfter, repliesOf, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f02e'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting the balcony.'
const NOTICE = '<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The planter order was placed.</walnut-message>'
const RESULT = 'The balcony gets six hours of sun: basil and thyme go on the rail, mint stays in the shade.'
const WAIT1 = 'The rail planter comes in green or in grey, and the nursery holds one of each for us until Friday noon; the green one is a little deeper.'
const WAIT2 = 'The green rail planter is paid for and shipped: it arrives on Saturday morning with two bags of soil, and the brackets for the rail are in the box.'
const WORK3 = 'The basil and the thyme are in the green planter now, the basil on the sunny side; both had water, and the brackets sit tight on the balcony rail.'

const threads = async (): Promise<OrgThread[]> => (await readThreads(flow.taskId)).threads
/** His Threads as his clients read them, kept to what his view shows (thread-view.ts shownToHim). */
async function inHisView(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => shownToHim(t))
}
/** A thread's words and its line: the reply above the line is the card. */
const line = (thread: string, state: string, words: string, title = '', more = '') => `${words}\n\n<walnut-card thread="${thread}" state="${state}"${title ? ` title="${title}"` : ''}${more}/>`

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony garden helper', project: 'Garden' })
  await setTag(true, { threads_line_words_current: true, ack_means_known: true, threads_conversation_status: true })
  await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = WORKING
}, 40_000)
afterAll(stopFlow)

describe('a status line\'s newer words on a card he has not read', () => {
  it('go above the earlier result, a second line replaces only the words, and a working line on a card he acknowledged asks him nothing', async () => {
    // His question, answered on its card; he has not read it.
    await say('What grows on our balcony?')
    const rows = await cliTakes()
    const basil = await cardOf(rows[0])
    await questionAfter(await turnEnds(rows, line(basil, 'answered', RESULT, 'Balcony garden')))
    expect((await inHisView()).map((t) => [t.id, t.state, t.reply])).toEqual([[basil, 'answered', RESULT]])

    // The next turn's waiting line with new words: on the card, above the result, still in his sight by the
    // result he has not read, whatever state the line gives the card.
    await questionAfter(await noticeTurnEnds(NOTICE, line(basil, 'waiting', WAIT1)))
    let view = await inHisView()
    expect(view.map((t) => [t.id, t.state])).toEqual([[basil, 'pending']])
    // The result is a numbered reply of its own on his page, so the note that carries it is not drawn beside it.
    expect(view[0].reply).toBe(WAIT1)
    expect(repliesOf(view[0]).filter((x) => x === RESULT)).toHaveLength(1)

    // A second line replaces only the words; the same result stays under them, never nested.
    await questionAfter(await noticeTurnEnds(NOTICE, line(basil, 'waiting', WAIT2)))
    view = await inHisView()
    expect(view[0].reply).toBe(WAIT2)
    expect(repliesOf(view[0]).filter((x) => x === RESULT)).toHaveLength(1)

    // He acknowledges it: Acknowledged (ack_means_known), its result known.
    const ack = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${basil}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(ack.status, await ack.clone().text()).toBe(200)
    expect(of(await threads(), basil)).toMatchObject({ state: 'pending', ackedAt: expect.any(String) })

    // A working line's words that its own needs="nothing" calls a step of the work: on the card, handled by the agent's own word; what he read stays read.
    await questionAfter(await noticeTurnEnds(NOTICE, line(basil, 'working', WORK3, '', ' needs="nothing"')))
    const after = of(await threads(), basil)!
    expect(after.reply).toBe(WORK3)
    const said = after.messages.flatMap((m) => m.replies ?? [])
    expect(said.map((r) => [r.text, !!r.acted])).toEqual([[RESULT, true], [WAIT1, true], [WAIT2, true], [WORK3, true]])
    expect(said.at(-1)).toMatchObject({ acted: { how: 'told' } })
    expect((await inHisView()).map((t) => t.id)).not.toContain(basil)

    // A card Walnut closed by itself as settled (he read its answer in the chat and went on).
    const SETTLED = 'th-5e7100c1'
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, {
      id: SETTLED, title: 'Shade box', titled: true, state: 'answered', reply: 'The shade box goes on the north rail.', replyAt: ago(60), reply_by: `task:${flow.taskId}`,
      messages: [{ id: 'tm-5e7100c1', at: ago(61), text: 'where does the shade box go?', via: 'chat', sid: SID, answer: { text: 'On the north rail.', at: ago(60), sid: SID } }],
      known: { through: 'tm-5e7100c1', by: 'human', at: ago(30) }, createdAt: ago(61), updatedAt: ago(30),
      closed: { how: 'acked', at: ago(30), by: 'agent', settled: 'chat' },
    } as OrgThread] }, out: null }))
    expect((await inHisView()).map((t) => t.id)).not.toContain(SETTLED)
    const MINT = 'The mint went into the shade box; it is watered.'
    await questionAfter(await noticeTurnEnds(NOTICE, line(SETTLED, 'answered', MINT)))
    expect(of(await threads(), SETTLED)?.closed).toBeUndefined()
    expect((await inHisView()).find((t) => t.id === SETTLED)).toMatchObject({ state: 'answered', reply: MINT })
  }, 120_000)
})
