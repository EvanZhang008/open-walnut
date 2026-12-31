/**
 * A card line beside a thread_update of the same turn loses neither (src/core/org/reply-card.ts cardLines,
 * opWroteThisTurn). The op is the node's fuller word, so its text is never lost. The reply above the
 * line is what the user reads in the chat, so it is the card's newest words, and the op's text
 * stands whole beside it, a reply of its own (each message is its own card); the next turn's line
 * writes the card anew.
 *
 * Nothing is called by hand but the op itself, which the session calls through the real route with
 * its own session id, as a CLI's walnut tool does: the user types through the phone's send route, the CLI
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
import { cardOf, cliTakes, flow, listed, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000b0a75'
const LONG = 'Two metres keeps the deer out. The posts go in on Monday and the wire on Tuesday, both from the timber yard by the station; the gate comes last.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true)
}, 40_000)

afterAll(stopFlow)

const fenceNow = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
/** Every reply the thread holds, in thread order: its words, and whether the user still has it to read. */
const repliesOf = (t: Awaited<ReturnType<typeof fenceNow>>) => t.messages.flatMap((m) => m.replies ?? []).map((x) => ({ text: x.text, unread: !x.acted }))

describe('a card line beside the same turn\'s thread_update keeps both texts on the card', () => {
  let fence = ''

  it('a first turn: the line writes the thread', async () => {
    await say('How tall should the orchard fence be?')
    const rows = await cliTakes()
    fence = await cardOf(rows[0])
    await questionAfter(await turnEnds(rows, `Two metres.\n\n<walnut-card thread="${fence}" state="answered" title="Orchard fence"/>`))
    expect(await fenceNow(fence)).toMatchObject({ state: 'answered', reply: 'Two metres.' })
  }, 40_000)

  it('the session\'s thread_update in the turn, then its line: the reply is the card\'s newest words, the op\'s text whole beside it, unread, and the question asks nothing of it', async () => {
    await say('When do the posts go in?', fence)
    const rows = await cliTakes()
    // The session calls the op while its turn runs, as itself.
    const r = await executeOp('thread_update', { id: fence, reply: LONG, state: 'answered' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    // What the op stores: the summary, written by no line, with the calling session as its writer.
    expect(await fenceNow(fence)).toMatchObject({ reply: LONG, reply_sid: SID, lineReplyAt: '1970-01-01T00:00:00.000Z', state: 'answered' })
    const q = await questionAfter(await turnEnds(rows, `The posts go in on Monday.\n\n<walnut-card thread="${fence}" state="wip" needs="nothing"/>`))
    const now = await fenceNow(fence)
    expect(now.state).toBe('answered')
    expect(now.reply).toBe('The posts go in on Monday.')
    // A line that needs nothing from the user is only told, never left unread; what the op answered is unread.
    expect(repliesOf(now)).toEqual(expect.arrayContaining([{ text: LONG, unread: true }, { text: 'The posts go in on Monday.', unread: false }]))
    expect(listed(q.prompt)).not.toContain('Orchard fence')
  }, 40_000)

  it('the op says "started" early in the turn, the line gives the result: the result is the card\'s newest words, unread', async () => {
    await say('Can you put up the gate today?', fence)
    const rows = await cliTakes()
    const r = await executeOp('thread_update', { id: fence, reply: 'Started on the gate.', state: 'working' }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await questionAfter(await turnEnds(rows, `Gate is up, photo at /tmp/gate.png.\n\n<walnut-card thread="${fence}" state="answered"/>`))
    const now = await fenceNow(fence)
    expect(now.state).toBe('answered')
    expect(now.reply).toBe('Gate is up, photo at /tmp/gate.png.')
    expect(repliesOf(now)).toContainEqual({ text: 'Gate is up, photo at /tmp/gate.png.', unread: true })
    expect(repliesOf(now).map((x) => x.text)).toContain('Started on the gate.')
  }, 60_000)

  it('the next turn\'s line writes as before', async () => {
    await say('And the wire?', fence)
    const rows = await cliTakes()
    await questionAfter(await turnEnds(rows, `Wire on Tuesday, after the posts.\n\n<walnut-card thread="${fence}" state="answered"/>`))
    expect(await fenceNow(fence)).toMatchObject({ reply: 'Wire on Tuesday, after the posts.', state: 'answered' })
  }, 40_000)
})
