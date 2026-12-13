/**
 * The check before a turn's end owes a line for his message only when the whole turn gave none
 * (src/core/org/reply-card-stop.ts; decision B of the one-matter plan, 2026-12-11):
 *  - a line in an earlier message of the turn (threads_reply_is_card: the turn's end writes every
 *    message's lines) names his thread: no `missing`;
 *  - a thread this session wrote (thread_update) after his message carries its mark: no `missing`;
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

const state: { replyIsCard: boolean; earlier: string[] | Error; rec: Record<string, unknown> } = { replyIsCard: true, earlier: [], rec: {} }

vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => ({ ...(await orig<object>()), replyTagOn: async () => true, replyTagNow: () => true }))
vi.mock('../../../src/core/org/reply-is-card-switch.js', async (orig) => ({ ...(await orig<object>()), replyIsCardNow: () => state.replyIsCard }))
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
import { setTurnWindow } from '../../../src/core/session-hooks/turn-window.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const MISSING = `your reply holds no card line for thread ${BED}`

/** One thread of his: answered long ago, then his message of `hisAt` minutes ago, sent to this session, with no answer yet. */
function bed(more: Partial<OrgThread> = {}, hisAt = 5): OrgThread {
  return {
    id: BED, title: 'Raised bed soil', titled: true, state: 'working', reply: 'Mixing the soil.', replyAt: at(40), createdAt: at(60), updatedAt: at(hisAt), by: `task:${TASK}`,
    messages: [
      { id: 'tm-0000000c01', at: at(60), text: 'What soil for the raised bed?', via: 'chat', sid: SID, answer: { text: 'Loam and compost.', at: at(40) } },
      { id: 'tm-0000000c02', at: at(hisAt), text: 'And how deep should it be?', via: 'chat', sid: SID },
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
    return sid === SID ? state.earlier : []
  })
  await threads(bed())
  for (let i = 0; i < 5 && !(await cardLinesAtStop(SID, CLOSING, NOW)); i++) { /* loading: try again */ }
}, 60_000)

beforeEach(() => {
  resetCardNudges(); resetHeldCards(); resetReadMarks(); resetTurnEnds()
  state.replyIsCard = true; state.earlier = []; state.rec = {}
})

describe('the Stop check reads the whole turn for the lines his message is owed', () => {
  it('a line in an earlier message of the turn names his thread: no missing line (threads_reply_is_card)', async () => {
    await threads(bed())
    expect(await stop()).toContain(MISSING)
    resetCardNudges()
    state.earlier = [`Thirty centimetres is enough for most vegetables.\n\n<walnut-card thread="${BED}" state="answered"/>`, CLOSING]
    expect(await stop()).not.toContain(MISSING)
  })

  it('with threads_reply_is_card off the turn\'s end reads the reply alone, so an earlier line names nothing here either', async () => {
    state.replyIsCard = false
    await threads(bed())
    state.earlier = [`Thirty centimetres.\n\n<walnut-card thread="${BED}" state="answered"/>`, CLOSING]
    expect(await stop()).toContain(MISSING)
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
})
