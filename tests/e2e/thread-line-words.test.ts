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
 *   - he acknowledges the card; a line with new words there writes nothing, and the session is told
 *     on his next message.
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-line-words', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { shownToHim } from '../../src/core/org/thread-view.js'
import { unwrittenText } from '../../src/core/org/reply-card-told.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { lineWordsCurrentNow } from '../../src/core/sessions/status-thread-line.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f02e'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting the balcony.'
const NOTICE = '<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The planter order was placed.</walnut-message>'
const RESULT = 'The balcony gets six hours of sun: basil and thyme go on the rail, mint stays in the shade.'
const WAIT1 = 'Waiting on the rail planter, due on Friday.'
const WAIT2 = 'The rail planter shipped; it arrives on Saturday morning.'
const WORK3 = 'Potting the basil and thyme now.'
const HEAD = '**Earlier on this card:**'

const threads = async (): Promise<OrgThread[]> => (await readThreads(flow.taskId)).threads
/** His Threads as his clients read them, kept to what his view shows (thread-view.ts shownToHim). */
async function inHisView(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => shownToHim(t))
}
const line = (thread: string, state: string, summary: string, title = '') => `<walnut-card thread="${thread}" state="${state}"${title ? ` title="${title}"` : ''} summary="${summary}"/>`

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony garden helper', project: 'Garden' })
  await setTag(true, { threads_reminder: true, threads_line_words_current: true, ack_means_known: true })
  await vi.waitFor(() => { expect(lineWordsCurrentNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = WORKING
}, 40_000)
afterAll(stopFlow)

describe('a status line\'s newer words on a card he has not read', () => {
  it('go above the earlier result, a second line replaces only the words, and a line on a card he acknowledged is told', async () => {
    // His question, answered on its card; he has not read it.
    await say('What grows on our balcony?')
    const rows = await cliTakes()
    const basil = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, `Basil and thyme.\n\n${line(basil, 'answered', RESULT, 'Balcony garden')}`))
    expect((await inHisView()).map((t) => [t.id, t.state, t.reply])).toEqual([[basil, 'answered', RESULT]])

    // The next turn's waiting line with new words: on the card, above the result, still in his sight.
    await questionAfter(await noticeTurnEnds(NOTICE, `The order is in.\n\n${line(basil, 'waiting', WAIT1)}`))
    let view = await inHisView()
    expect(view.map((t) => [t.id, t.state])).toEqual([[basil, 'answered']])
    expect(view[0].reply).toBe(`${WAIT1}\n\n${HEAD} ${RESULT}`)

    // A second line replaces only the words; the same result stays under them, never nested.
    await questionAfter(await noticeTurnEnds(NOTICE, `It shipped.\n\n${line(basil, 'waiting', WAIT2)}`))
    view = await inHisView()
    expect(view[0].reply).toBe(`${WAIT2}\n\n${HEAD} ${RESULT}`)
    expect(of(await threads(), basil)?.wordsOver).toMatchObject({ result: RESULT })

    // He acknowledges it: Acknowledged (ack_means_known), its result known.
    const ack = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${basil}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(ack.status, await ack.clone().text()).toBe(200)
    expect(of(await threads(), basil)).toMatchObject({ state: 'pending', ackedAt: expect.any(String) })

    // A working line with new words there writes nothing, and the session is told.
    await questionAfter(await noticeTurnEnds(NOTICE, `Potting now.\n\n${line(basil, 'working', WORK3)}`))
    expect(of(await threads(), basil)?.reply).toBe(`${WAIT2}\n\n${HEAD} ${RESULT}`)
    expect(ridingKeys(SID)).toContain(`card-line:${basil}:unwritten`)
    await say('And the mint, where does it go?')
    const next = await cliTakes()
    expect(next[0].message).toContain(unwrittenText(basil, 'acked'))
  }, 120_000)
})
