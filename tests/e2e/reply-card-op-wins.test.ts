/**
 * One turn writes a thread through one path (src/core/org/reply-card.ts cardLines, opWroteThisTurn;
 * experiment threads_reply_tag). 2026-11-30, his standing ask: a card line beside a thread_update of
 * the same turn must not change the thread twice. The op is the node's fuller word, so within the
 * turn that called it the line moves no state and writes no summary; the next turn's line writes.
 *
 * Nothing is called by hand but the op itself, which the session calls through the real route with
 * its own session id, as a CLI's walnut tool does: he types through the phone's send route, the CLI
 * takes the line, the turn ends with the runner's event, and the status question is the one the
 * turn-complete hook arms.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-op-wins'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { yieldedText } from '../../src/core/org/reply-card-told.js'
import { cliTakes, filedUnder, flow, listed, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000b0a75'
const LONG = 'Two metres keeps the deer out. The posts go in on Monday and the wire on Tuesday, both from the timber yard by the station; the gate comes last.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true)
}, 40_000)

afterAll(stopFlow)

const fenceNow = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

describe('a card line beside the same turn\'s thread_update changes the thread once', () => {
  let fence = ''

  it('a first turn: the line writes the thread', async () => {
    await say('How tall should the orchard fence be?')
    const rows = await cliTakes()
    fence = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, `Two metres.\n\n<walnut-card thread="${fence}" state="answered" title="Orchard fence" summary="Two metres."/>`))
    expect(await fenceNow(fence)).toMatchObject({ state: 'answered', reply: 'Two metres.' })
  }, 40_000)

  it('the session\'s thread_update in the turn, then its line: the card keeps the op\'s summary and state, and the question asks nothing of it', async () => {
    await say('When do the posts go in?', fence)
    const rows = await cliTakes()
    // The session calls the op while its turn runs, as itself.
    const r = await executeOp('thread_update', { id: fence, reply: LONG, state: 'answered' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    // What the op stores: the summary, written by no line, with the calling session as its writer.
    expect(await fenceNow(fence)).toMatchObject({ reply: LONG, reply_sid: SID, lineReplyAt: '1970-01-01T00:00:00.000Z', state: 'answered' })
    const q = await questionAfter(await turnEnds(rows, `Monday.\n\n<walnut-card thread="${fence}" state="working" summary="Posts on Monday."/>`))
    expect(await fenceNow(fence)).toMatchObject({ reply: LONG, state: 'answered' })
    expect(listed(q.prompt)).not.toContain('Orchard fence')
    // The line said otherwise, so it is told: the op stands, and a newer word goes in with thread_update (review 2026-11-30).
    expect(ridingKeys(SID)).toContain(`card-line:${fence}:yielded`)
  }, 40_000)

  it('the review\'s case: the op said "started" early in the turn, the line gives the result; the session hears its op stands', async () => {
    await say('Can you put up the gate today?', fence)
    const rows = await cliTakes()
    const r = await executeOp('thread_update', { id: fence, reply: 'Started on the gate.', state: 'working' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await questionAfter(await turnEnds(rows, `Done.\n\n<walnut-card thread="${fence}" state="answered" summary="Gate is up, photo at /tmp/gate.png."/>`))
    expect(await fenceNow(fence)).toMatchObject({ reply: 'Started on the gate.', state: 'working' })
    // His next message carries it to the session.
    await say('Great, thanks.', fence)
    const next = await cliTakes()
    expect(next[0].message).toContain(yieldedText(fence))
    await questionAfter(await turnEnds(next, `Glad it works.\n\n<walnut-card thread="${fence}" state="answered" summary="Gate is up, photo at /tmp/gate.png."/>`))
  }, 60_000)

  it('the next turn\'s line writes as before', async () => {
    await say('And the wire?', fence)
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `Tuesday.\n\n<walnut-card thread="${fence}" state="answered" summary="Wire on Tuesday, after the posts."/>`))
    expect(await fenceNow(fence)).toMatchObject({ reply: 'Wire on Tuesday, after the posts.', state: 'answered' })
  }, 40_000)
})
