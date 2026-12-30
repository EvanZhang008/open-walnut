/**
 * The check before a turn's end owes a line for his message only when the whole turn gave none
 * (src/core/org/reply-card-stop.ts; decision B of the one-matter plan, 2026-12-11):
 *  - a line in an earlier message of the turn (threads_reply_is_card: the turn's end writes every
 *    message's lines) names his thread: no `missing`;
 *  - a thread this session wrote (thread_update) after his message carries its mark: no `missing`;
 *    a merge brings the marks of the thread it took, which count the same;
 *  - only what came after his message reached the turn counts (review step 2b r1): a write the turn
 *    before made, or one made before the CLI took his line mid-turn, and a line in a message written
 *    before that take, answer nothing; his message neither taken nor written as the line that began
 *    the turn (a CLI that tells no takes, a take with no row ids, a restart mid-turn that emptied the
 *    window) counts nothing earlier than the reply's last lines, as before (review step 2b r2);
 *  - after a restart, the turn starts at the session record's read mark (reply-turn-read.ts
 *    replyTurnOf): his message an earlier turn read is owed no line;
 *  - the earlier messages cannot be read: the reply's last lines alone are, as before, and it is logged.
 * Each case has its control: the same turn without what it adds is asked the line.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-stop-turn'))

const SID = 'garden-turn-session'
const TASK = 'garden-turn-task'
const BED = 'th-0000000c01'
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()

const state: { replyIsCard: boolean; earlier: string[] | Error; win?: TurnWindow; rec: Record<string, unknown> } = { replyIsCard: true, earlier: [], rec: {} }

vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<object>()),
  getSessionByClaudeId: async () => ({ taskId: TASK, ...state.rec }),
}))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<object>()),
  listTasksByIds: async () => [{ id: TASK, phase: 'IN_PROGRESS', threads_on: true }],
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { cardLinesAtStop, resetCardNudges } from '../../../src/core/org/reply-card-stop.js'
import { resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import { log } from '../../../src/logging/index.js'
import { setTurnWindow, type TurnWindow } from '../../../src/core/session-hooks/turn-window.js'
import { noteTurnEnd } from '../../../src/core/sessions/turn-ends.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { stopSentRead } from '../../../src/core/org/reply-card-again.js'
import { readRefusals } from '../../../src/core/org/reply-card-told.js'
import { readTurnBlocks } from '../../../src/lib/card-turn-blocks.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'

const MISSING = `your reply holds no card line for thread ${BED}`
/** The queue row his message went under (hints/hint-send.ts: his message is filed under its row's id). */
const ROW = 'qm-0000000c02'
const ms = (minAgo: number) => NOW - minAgo * 60_000
const LINE = `Thirty centimetres.\n\n<walnut-card thread="${BED}" state="answered"/>`

/** One thread of his: answered long ago, then his message of `hisAt` minutes ago, sent to this session, with no answer yet. */
function bed(more: Partial<OrgThread> = {}, hisAt = 5): OrgThread {
  return {
    id: BED, title: 'Raised bed soil', titled: true, state: 'working', reply: 'Mixing the soil.', replyAt: at(40), createdAt: at(60), updatedAt: at(hisAt), by: `task:${TASK}`,
    messages: [
      { id: 'tm-0000000c01', at: at(60), text: 'What soil for the raised bed?', via: 'chat', sid: SID, answer: { text: 'Loam and compost.', at: at(40) } },
      { id: 'tm-0000000c02', at: at(hisAt), text: 'And how deep should it be?', via: 'chat', sid: SID, key: ROW },
    ],
    ...more,
  } as OrgThread
}

async function threads(...ts: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.promises.mkdir(dir, { recursive: true })
  await fs.promises.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify({ version: 1, taskId: TASK, threads: ts }))
}

const CLOSING = 'I will look at the shed next.'
const stop = async () => (await cardLinesAtStop(SID, CLOSING, NOW))?.reason ?? ''

// The check's first run loads its modules: once here, so no case meets the check's own deadline.
beforeAll(async () => {
  // The dispatcher's window of the turn's messages so far (session-hooks/derive/session.ts peekTurnReplies).
  setTurnWindow((sid) => {
    if (state.earlier instanceof Error) throw state.earlier
    if (sid !== SID) return { messages: [], takes: [], opening: [] }
    // By default his row was the line that began the turn (session-hooks/derive/turn-marks.ts markWritten).
    return state.win ?? { messages: state.earlier.map((text, i) => ({ text, seq: i + 1 })), takes: [], opening: [ROW] }
  })
  await threads(bed())
  for (let i = 0; i < 5 && !(await cardLinesAtStop(SID, CLOSING, NOW)); i++) { /* loading: try again */ }
}, 60_000)

beforeEach(() => {
  resetCardNudges(); resetHeldCards(); resetReadMarks(); resetTurnEnds()
  state.replyIsCard = true; state.earlier = []; state.win = undefined; state.rec = {}
})

describe('the Stop check reads the whole turn for the lines his message is owed', () => {
  it('a line in an earlier message of the turn names his thread: no missing line (threads_reply_is_card)', async () => {
    await threads(bed())
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    state.earlier = [`Thirty centimetres is enough for most vegetables.\n\n<walnut-card thread="${BED}" state="answered"/>`, CLOSING]
    expect(await stop()).not.toContain(MISSING)
  })

  it('the session wrote the thread after his message (thread_update, its turn mark): no missing line', async () => {
    await threads(bed({ turnWrites: [{ sid: SID, at: at(10), op: 'thread_update' }] }))
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    await threads(bed({ reply: 'Thirty centimetres deep.', replyAt: at(2), turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] }))
    expect(await stop()).not.toContain(MISSING)
    // Another session's write answers nothing of this one's.
    resetCardNudges()
    await threads(bed({ turnWrites: [{ sid: 'other-session', at: at(2), op: 'thread_update' }] }))
    expect(await stop()).toContain(MISSING)
  })

  it('after a restart, the record\'s read mark is the turn\'s start: his message an earlier turn read is owed no line', async () => {
    await threads(bed())
    // Nothing in memory, no mark: the turn's start is unknown, and the message is owed.
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    state.rec = { threadsReadAt: at(5) }
    expect(await stop()).not.toContain(MISSING)
    // A mark older than his message: this turn read it, so it is owed.
    resetCardNudges()
    state.rec = { threadsReadAt: at(30) }
    expect(await stop()).toContain(MISSING)
  })

  it('the earlier messages cannot be read: the last lines alone decide, logged, never thrown', async () => {
    const warn = vi.spyOn(log.task, 'warn')
    await threads(bed())
    state.earlier = new Error('window gone')
    expect(await stop()).toContain(MISSING)
    expect(warn.mock.calls.some(([m]) => /earlier messages could not be read/.test(String(m)))).toBe(true)
    warn.mockRestore()
  })

  it('a write the turn before made, while his message waited in the queue, answers nothing; one after that turn\'s end does (review step 2b r1, blocker a)', async () => {
    // He wrote at 5 minutes ago; the turn then running wrote the thread at 4 and ended at 4, so this turn read his message.
    noteTurnEnd(SID, ms(4))
    await threads(bed({ turnWrites: [{ sid: SID, at: at(4), op: 'thread_update' }] }))
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    await threads(bed({ turnWrites: [{ sid: SID, at: at(4), op: 'thread_update' }, { sid: SID, at: at(2), op: 'thread_update' }] }))
    expect(await stop()).not.toContain(MISSING)
  })

  it('a write before the CLI took his line mid-turn answers nothing; one after the take does (blocker b)', async () => {
    // The turn began at 8 minutes ago; he wrote at 5; the CLI took his row at 3.
    const win: TurnWindow = { messages: [{ text: 'Digging the bed.', seq: 1 }, { text: CLOSING, seq: 3 }], takes: [{ rowIds: [ROW], seq: 2, at: ms(3) }], opening: [] }
    state.win = win
    await threads(bed({ turnWrites: [{ sid: SID, at: at(4), op: 'thread_update' }] }))
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    await threads(bed({ turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] }))
    expect(await stop()).not.toContain(MISSING)
  })

  it('a line in a message written before his line was taken mid-turn names nothing for it; one in a later message does (M2)', async () => {
    await threads(bed())
    state.win = { messages: [{ text: LINE, seq: 1 }, { text: CLOSING, seq: 3 }], takes: [{ rowIds: [ROW], seq: 2, at: ms(3) }], opening: [] }
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    state.win = { messages: [{ text: 'Digging the bed.', seq: 1 }, { text: LINE, seq: 3 }, { text: CLOSING, seq: 4 }], takes: [{ rowIds: [ROW], seq: 2, at: ms(3) }], opening: [] }
    expect(await stop()).not.toContain(MISSING)
  })

  it('his message with no take seen and not the line that began the turn: neither an earlier line nor a write answers it, as before (M2 fallback)', async () => {
    // The turn began with tools only, he wrote at 5, the first text came at 3 (review step 2b r2, M2): no clock places him.
    await threads(bed({ turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] }))
    state.win = { messages: [{ text: LINE, seq: 1 }, { text: CLOSING, seq: 2 }], takes: [], opening: [] }
    expect(await stop()).toContain(MISSING)
    // Control: his row was the line that began the turn, so it began with his message in hand.
    resetCardNudges()
    state.win = { ...state.win, opening: [ROW] }
    expect(await stop()).not.toContain(MISSING)
  })

  it('an older CLI\'s take carries no row id: it places nothing of his, so neither an earlier line nor a write answers him', async () => {
    await threads(bed({ turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] }))
    state.win = { messages: [{ text: 'Digging the bed.', seq: 1 }, { text: LINE, seq: 3 }, { text: CLOSING, seq: 4 }], takes: [{ rowIds: [], seq: 2, at: ms(3) }], opening: [] }
    expect(await stop()).toContain(MISSING)
    // Control: the same take naming his row.
    resetCardNudges()
    state.win = { ...state.win, takes: [{ rowIds: [ROW], seq: 2, at: ms(3) }] }
    expect(await stop()).not.toContain(MISSING)
  })

  it('a server restart mid-turn empties the window: a write after his message answers nothing, as before (minor 4)', async () => {
    await threads(bed({ turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] }))
    state.win = { messages: [], takes: [], opening: [] }
    expect(await stop()).toContain(MISSING)
    // Control: the window that saw his row begin the turn.
    resetCardNudges()
    state.win = { messages: [], takes: [], opening: [ROW] }
    expect(await stop()).not.toContain(MISSING)
  })

  it('his message with no queue row (paired by his words only) is placed nowhere: a write answers nothing', async () => {
    const t = bed({ turnWrites: [{ sid: SID, at: at(2), op: 'thread_update' }] })
    delete (t.messages[1] as { key?: string }).key
    await threads(t)
    expect(await stop()).toContain(MISSING)
  })

  it('a merge brings the marks of the thread it took: this session\'s write there after his message counts for it (minor 4)', async () => {
    // His message on the bed; this session wrote the compost thread, then that thread was merged into the bed.
    const merged = (wroteAgo: number): OrgThread => {
      const compost = { ...bed(), id: 'th-0000000c02', title: 'Compost mix', messages: [{ id: 'tm-0000000c09', at: at(30), text: 'Which compost?', via: 'chat', sid: SID, answer: { text: 'Leaf mould.', at: at(25) } }], turnWrites: [{ sid: SID, at: at(wroteAgo), op: 'thread_update' }] } as OrgThread
      return mergeThreads({ version: 1, taskId: TASK, threads: [bed(), compost] } as ThreadsFile, compost.id, BED, 'human', at(1)).thread
    }
    await threads(merged(2))
    expect(await stop()).not.toContain(MISSING)
    // The control: the merged thread was written before his message.
    resetCardNudges()
    await threads(merged(10))
    expect(await stop()).toContain(MISSING)
  })
})

// A line the check sent back and that still fails at the turn's end is told there short, once the session read the check (reply-card-again.ts).
describe('a line the check sends back is kept for the turn\'s end, with the message it was read in', () => {
  const BAD = `<walnut-card thread="${BED}" state="finished"/>`
  const REPLY = `Thirty centimetres.\n\n${BAD}`

  it('under the key the turn\'s end gives its refusal; read only when the turn went on after that message', async () => {
    await threads(bed())
    state.win = { messages: [{ text: REPLY, seq: 1 }], takes: [], opening: [ROW] }
    expect((await cardLinesAtStop(SID, REPLY, NOW))?.reason ?? '').toContain('was not read')
    const atEnd = readRefusals(readTurnBlocks([REPLY], cardReadNow()).reads).map((r) => r.key)
    expect(atEnd).toHaveLength(1)
    expect([...stopSentRead(SID, [REPLY, BAD])]).toEqual(atEnd)
    expect(stopSentRead(SID, [REPLY, BAD]).size, 'taken once').toBe(0)
    // The hook may have timed out at the CLI: the message it judged ended the turn.
    resetCardNudges()
    await cardLinesAtStop(SID, REPLY, NOW)
    expect(stopSentRead(SID, ['Digging.', REPLY]).size).toBe(0)
    // The hook asked again without the lines (its first call failed at the CLI): the session never read that answer.
    resetCardNudges()
    await cardLinesAtStop(SID, REPLY, NOW)
    await cardLinesAtStop(SID, undefined, NOW)
    expect(stopSentRead(SID, [REPLY, BAD]).size).toBe(0)
    // A window that has not heard the message whole yet holds nothing for it.
    resetCardNudges()
    state.win = { messages: [{ text: 'Thirty', seq: 1 }], takes: [], opening: [ROW] }
    await cardLinesAtStop(SID, REPLY, NOW)
    expect(stopSentRead(SID, ['Thirty', REPLY, BAD]).size).toBe(0)
  })
})
