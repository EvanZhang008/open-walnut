/**
 * A decision and a reply that says it again, in one turn of the node (src/core/org/thread-covered.ts withSaidByAsk,
 * ask-beside-reply.ts; 2026-12-25), in both stores. The turn end itself: tests/e2e/ask-said-twice.test.ts. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-said-twice'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { besideAskNote } from '../../../src/core/org/ask-beside-reply.js'
import { writeSaidByAsk } from '../../../src/core/org/thread-covered.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

let NODE = 'node-said-twice', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c03'
const NOW = Date.parse('2026-12-25T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const OLD = 'The bed is marked out.', NEWS = 'The pear bed is dug, its clay holds water.', DECISION = 'Clay holds water in the pear bed: break it by hand, or hire the digger?'
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const all = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies)
const acts = async (id: string) => (await all(id)).map((x) => [x.text, x.acted?.how ?? null])
/** The node's own session writes, `min` minutes ago. */
const write = (id: string, patch: ThreadPatch, min: number) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, patch, `task:${NODE}`, { sid: SID } as never) }
const ask = (id: string, min: number) => write(id, { state: 'needs', ask: 'By hand or digger?', reply: DECISION, options: [{ label: 'By hand' }, { label: 'Hire the digger' }], user_kind: 'user_own', user_kind_why: 'The digger costs him money.' } as never, min)

afterAll(async () => {
  vi.useRealTimers()
  setThreadsRequests(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-said-twice-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the pear bed?', via: 'chat', at: ago(60) })).thread.id
    await write(id, { state: 'answered', reply: OLD }, 50)
  })

  it('the receipt names what this turn wrote, and the call it gives leaves the decision alone to read', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    await ask(id, 4)
    const at = (await all(id)).find((r) => r.text === NEWS)!.at
    const note = besideAskNote(await read(id), ago(10), NOW)!
    expect(note).toContain(`2 replies, the newest of ${at} ("${NEWS}")`)
    const { covers } = JSON.parse(/thread_update (\{.*?\})/.exec(note)![1]!) as { covers: string }
    await write(id, { covers }, 3)
    expect(await acts(id)).toEqual([[OLD, 'done'], [NEWS, 'done'], [DECISION, null]])
    expect(besideAskNote(await read(id), ago(10), NOW)).toBeUndefined()
    expect((await read(id)).state).toBe('needs')
  })

  it('an unread reply of an earlier turn alone, or no decision: the receipt says nothing', async () => {
    await ask(id, 4)
    expect(besideAskNote(await read(id), ago(10), NOW)).toBeUndefined()
    await write(id, { state: 'answered', reply: NEWS }, 3)
    expect(besideAskNote(await read(id), ago(10), NOW)).toBeUndefined()
  })

  it('the reply that says the decision again is held by it; one before it stays his to read, and nothing is gone', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    await ask(id, 4)
    const replies = await all(id), at = replies.find((r) => r.text === NEWS)!.at, asked = replies.find((r) => r.kind === 'ask')!
    await writeSaidByAsk(NODE, [{ thread: id, at }])
    expect(await acts(id)).toEqual([[OLD, null], [NEWS, 'done'], [DECISION, null]])
    expect((await all(id)).find((r) => r.text === NEWS)!.acted).toMatchObject({ how: 'done', in: asked.at })
    const t = await read(id)
    await writeSaidByAsk(NODE, [{ thread: id, at }])
    expect(await read(id)).toEqual(t)
  })

  it('with no decision waiting nothing is held', async () => {
    await write(id, { state: 'answered', reply: NEWS }, 5)
    const t = await read(id)
    await writeSaidByAsk(NODE, [{ thread: id, at: (await all(id)).find((r) => r.text === NEWS)!.at }])
    expect(await read(id)).toEqual(t)
  })
})
