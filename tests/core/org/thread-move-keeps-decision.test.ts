/**
 * A move changes who holds a card and nothing else: the decision waiting on him goes along as it is, its id, choices and kind on
 * the card and on the message that asks it, with no second message and no "legacy" end. Moved away and back, the card came back
 * to a file that still keeps its old record under the same id; that record is no new entry into needs (thread-popup-rules.ts
 * cameBack). After the move his pick, the agent's plain answer and a new question each act on the one decision they name.
 * Made-up garden data, both stores.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { vi } from 'vitest'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-move-keeps-decision'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { moveThreadTo } from '../../../src/core/org/thread-follow.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { Task } from '../../../src/core/types.js'

const OPTIONS = [{ label: 'North hedge' }, { label: 'South hedge' }]
const asksOf = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].filter(Boolean).flatMap((m) => validReplies((m as { replies?: unknown }).replies)).filter((r) => r.kind === 'ask')
const waitingOf = (t: OrgThread) => asksOf(t).filter((r) => !r.acted)
let n = 0
async function node(name: string): Promise<string> {
  const id = (await addTask({ title: `${name} ${++n}`, category: 'Garden', project: 'Plot' } as never)).task.id as string
  await updateTaskRaw(id, () => ({ threads_on: true, session_id: `s-${id}`, phase: 'IN_PROGRESS', status: 'in_progress' }) as never, { push: false })
  return id
}
/** His request, and the task's decision on it. */
async function asked(on: string, k: number): Promise<string> {
  const id = ((await store.fileThreadMessage(on, { text: `Which hedge is cut first, row ${k}?`, via: 'chat', at: new Date().toISOString(), sid: `s-${on}` } as never)) as unknown as { thread: { id: string } }).thread.id
  await store.patchThread(on, id, { state: 'needs', ask: `North or south first, row ${k}?`, reply: `Both can be cut this week, row ${k}.`, options: OPTIONS, user_kind: 'user_own', user_kind_why: 'His own hedge' } as never, `task:${on}` as never)
  return id
}
const card = async (on: string, id: string) => (await store.readThreads(on)).threads.find((t) => t.id === id && !t.movedTo && !t.closed)!
/** The card and its message say one decision: one ask waits, under the card's id, with its choices and kind. */
function oneDecision(t: OrgThread, was: { askId: string; asks: number }, what: string): void {
  const open = waitingOf(t)
  expect(open.map((r) => [r.askId, r.options, r.userKind, r.from]), `${what}: ${JSON.stringify(asksOf(t))}`).toEqual([[was.askId, OPTIONS.map((o) => o.label), 'user_own', 'ask']])
  expect([t.state, t.askId], what).toEqual(['needs', was.askId])
  expect(asksOf(t).length, `${what}: no second message`).toBe(was.asks)
  expect(asksOf(t).some((r) => (r.acted as { how?: string } | undefined)?.how === 'legacy'), what).toBe(false)
}

const MOVES = ['moved once', 'moved away and back'] as const
const THEN = ['an answer', 'a pick', 'a new question'] as const

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  describe.each(MOVES)('%s', (move) => {
    it.each([1, 2].flatMap((waiting) => THEN.map((then) => [waiting, then] as const)))('%i waiting, then %s', async (waiting, then) => {
      const home = await node('Beds'), away = await node('Hedge')
      const ids = []
      for (let k = 1; k <= waiting; k++) ids.push(await asked(home, k))
      const before = await Promise.all(ids.map(async (id) => { const t = await card(home, id); return { askId: t.askId!, asks: asksOf(t).length } }))
      for (const [i, id] of ids.entries()) oneDecision(await card(home, id), before[i]!, 'asked')
      // The first card goes; another that waits stays where it is.
      const went = await moveThreadTo({ from: (await getTask(home)) as Task, threadId: ids[0]!, to: away, by: 'human' })
      let at = away
      if (move === 'moved away and back') { await moveThreadTo({ from: (await getTask(away)) as Task, threadId: went.thread.id, to: home, by: 'human' }); at = home }
      oneDecision(await card(at, ids[0]!), before[0]!, move)
      for (const [i, id] of ids.slice(1).entries()) oneDecision(await card(home, id), before[i + 1]!, `${move}: the one that stayed`)

      const by = `task:${at}` as never
      if (then === 'an answer') {
        // The agent's words with no question in them answer his request; the decision still waits on him.
        await store.patchThread(at, ids[0]!, { state: 'answered', reply: 'The north hedge is cut back already, the south is still to do.' } as never, by)
        const t = (await store.readThreads(at)).threads.find((x) => x.id === ids[0])!
        expect(waitingOf(t).map((r) => r.askId), JSON.stringify(asksOf(t))).toEqual([before[0]!.askId])
      } else if (then === 'a pick') {
        await store.fileThreadMessage(at, { text: 'South hedge', via: 'follow-up', threadId: ids[0]!, at: new Date().toISOString(), sid: `s-${at}`, key: `pick-${n}`, answers: { ask_id: before[0]!.askId } } as never)
        const t = (await store.readThreads(at)).threads.find((x) => x.id === ids[0])!
        expect(waitingOf(t), JSON.stringify(asksOf(t))).toEqual([])
        expect(asksOf(t).map((r) => [r.askId, !!r.acted]), JSON.stringify(asksOf(t))).toEqual([[before[0]!.askId, true]])
      } else {
        await store.patchThread(at, ids[0]!, { state: 'needs', ask: 'Cut it to the old line, or lower?', reply: 'The north hedge has grown over the path.', options: [{ label: 'The old line' }, { label: 'Lower' }], user_kind: 'user_own', user_kind_why: 'His own hedge', decision: 'new' } as never, by)
        const t = (await store.readThreads(at)).threads.find((x) => x.id === ids[0])!
        // decision="new" names no question it replaces: the first, which he has not answered, waits on beside it, under its own id.
        const open = waitingOf(t), NEW = 'Cut it to the old line, or lower?'
        expect(open.map((r) => r.ask).filter((q) => q === NEW), JSON.stringify(asksOf(t))).toEqual([NEW])
        expect(open.map((r) => r.askId), JSON.stringify(asksOf(t))).toContain(before[0]!.askId)
        expect(open, JSON.stringify(asksOf(t))).toHaveLength(2)
        expect(t.askId, JSON.stringify(t)).toBe(open.find((r) => r.ask === NEW)!.askId)
        expect(asksOf(t).filter((r) => r.askId === before[0]!.askId).length, 'the first decision is one message').toBe(1)
      }
      // The card that stayed is untouched by all of it.
      for (const [i, id] of ids.slice(1).entries()) oneDecision(await card(home, id), before[i + 1]!, `${then}: the one that stayed`)
    })
  })
})
