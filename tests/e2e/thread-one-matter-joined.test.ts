/**
 * One matter, one thread, on a real server with only the Claude CLI faked:
 *
 *   1. a node hears of the open threads of the tasks below it, also those that wait on nothing of his: in the whole list it is
 *      told (src/core/org/threads-held.ts) and in the answer of an open from his chat (thread-explicit-open.ts);
 *   2. a merge has no direction (thread-merge-way.ts keptInstead): asked either way, in one call, the card that waits on his decision
 *      stays with its choices, the other's unread reply comes with it, and the way back gives both as they were; also with a
 *      thread of a task below; two cards with a decision each stay two.
 *
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-one-matter-joined', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { openNodeThread, patchThread, readThreads, storedThreads } from '../../src/core/org/threads-store.js'
import { BENEATH_HEAD, resetThreadsHeldCacheForTests, threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { flow, setTag, startFlow, stopFlow } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000d0b7'
let below = ''
const op = (name: string, args: Record<string, unknown>) => executeOp(name, { task: flow.taskId, ...args }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN }) as Promise<{ ok: boolean; result?: Record<string, any>; error?: unknown }>
const thread = async (id: string, on = flow.taskId) => (await readThreads(on)).threads.find((t) => t.id === id)
const says = async (id: string, on = flow.taskId) => Object.values(status5Of((await thread(id, on))! as never, Date.now()).messages as Record<string, string>)
/** A thread of `on` with a result he has not read; `asks`: and then it waits on his decision. */
async function made(title: string, asks = false, on = flow.taskId): Promise<string> {
  const t = await openNodeThread(on, { title, text: `${title}: measured, and written down.`, from: 'node', state: 'answered' } as never, `task:${on}`)
  if (asks) await patchThread(on, t.id, { state: 'needs', ask: `${title}: ash or oak?`, options: [{ label: 'Ash' }, { label: 'Oak' }], reply: 'Both are dry.', user_kind: 'user_own', user_kind_why: 'only he knows' } as never, `task:${on}`)
  return t.id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Mend the fence', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  below = (await addTask({ title: 'Cut the rails', project: 'Garden', parent_task_id: flow.taskId })).task.id
  await updateTaskRaw(below, { threads_on: true } as never, { source: 'test' })
}, 180_000)
afterAll(async () => { await stopFlow() })

describe('the open threads of a task below', () => {
  it('are named before and as the node opens one of its own', async () => {
    const theirs = await made('Rail wood', false, below)
    // He read it, and the work on it goes on: nothing lists it above its task.
    const t = await thread(theirs, below)
    await patchThread(below, theirs, { state: 'working', latest: 'Sawing the ash rails' } as never, `task:${below}`)
    expect(t!.closed).toBeUndefined()
    resetThreadsHeldCacheForTests()
    const state = (await threadsHeldFor(await getTask(flow.taskId)))!, text = threadsHeldText(state)!
    expect([...state.below, ...(state.beneath ?? [])].map((r) => r.id)).toEqual([theirs])
    expect(text).toContain(`${theirs} "Rail wood": Sawing the ash rails`)
    expect(text).toContain(`"Cut the rails" ${below}:\n- ${theirs} "Rail wood"`)
    const r = await op('thread_create', { request: { title: 'Pick the wood for the rails' }, from: 'chat', title: 'Wood for the rails', tldr: 'Ash or oak', description: 'Which wood the rails are cut from.' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(r.result)).toContain(`${theirs} (on task ${below})`)
  })
})

describe('a merge asked either way', () => {
  it.each([['the one that waits into the other', false], ['the other into the one that waits', true]])('%s: the one that waits stays, in one call', async (_what, right) => {
    const waits = await made('Gate posts', true), other = await made('Post holes'), before = structuredClone((await storedThreads(flow.taskId)).stored) as { threads: Array<{ id: string }> }
    const askId = (await thread(waits))!.askId
    const r = await op('thread_update', { id: right ? other : waits, merge_into: right ? waits : other, left_open: right ? 'none' : 'The wood is not picked yet.' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const kept = (await thread(waits))!
    expect([kept.state, kept.askId, kept.options?.map((o) => o.label), !!kept.closed]).toEqual(['needs', askId, ['Ash', 'Oak'], false])
    expect((await thread(other))!.mergedInto?.id).toBe(waits)
    // Its decision, and the result of each he has not read; never the decision told again as words.
    expect((await says(waits)).sort().filter((x) => x === 'decide' || x === 'read')).toEqual(['decide', 'read', 'read'])
    expect(JSON.stringify(kept)).not.toContain('The wood is not picked yet.')
    const words = JSON.stringify(r.result)
    expect(words).toContain(waits)
    if (!right) expect(words).toContain(`so it stays and ${other} went under it`)
    const undo = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${waits}/undo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'merge', at: (await thread(other))!.mergedInto!.at, thread: other }) })
    expect(undo.status, await undo.clone().text()).toBe(200)
    for (const id of [waits, other]) {
      const [was, now] = [before.threads.find((t) => t.id === id)!, (await thread(id))!] as Array<Record<string, any>>
      expect([now.state, now.askId, !!now.closed, now.mergedInto, now.title]).toEqual([was.state, was.askId, false, undefined, was.title])
    }
    expect((await says(other)).filter((x) => x === 'read')).toHaveLength(1)
  })

  it('with a thread of a task below, the one that waits stays where it is', async () => {
    const waits = await made('Hinges', true), theirs = await made('Hinge screws', false, below)
    const r = await op('thread_update', { id: waits, merge_into: theirs, left_open: 'none' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect([(await thread(waits))!.state, !!(await thread(waits))!.closed]).toEqual(['needs', false])
    expect((await thread(theirs, below))!.closed ?? (await thread(theirs, below))!.movedTo).toBeTruthy()
    expect((await says(waits)).filter((x) => x === 'read')).toHaveLength(2)
  })

  it('two that each wait on a decision of their own stay two', async () => {
    const a = await made('Latch', true), b = await made('Lock', true)
    for (const [id, into] of [[a, b], [b, a]] as const) expect((await op('thread_update', { id, merge_into: into, left_open: 'none' })).ok).toBe(false)
    expect([(await thread(a))!.state, (await thread(b))!.state]).toEqual(['needs', 'needs'])
  })
})
