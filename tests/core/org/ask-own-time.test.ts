/**
 * A message's time is when that message was written. A decision that waits on him and is put otherwise (other words, other
 * choices, another id) is a new message with its own time, the older one history; since when he is waited for stays the
 * first (`needsAt`). What was stored before that with the first time gets its own by the step `asked_time`
 * (src/core/org/thread-one-shape-steps.ts). Through the store, on both backends. Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-own-time'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { decisionBoxSeen, questionAt } from '../../../src/core/org/choice-reads.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const T0 = Date.parse('2026-12-24T09:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const now = (min: number) => vi.setSystemTime(T0 + min * 60_000)
const setUp = async (onDb: boolean) => {
  _resetThreadsBackendForTesting(onDb)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
}
const tearDown = async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) }
const asksOf = (t: Any): Any[] => t.messages.flatMap((m: Any) => m.replies ?? []).filter((r: Any) => r.askId)
let n = 0

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  let id = '', T = ''
  const thread = async (): Promise<Any> => (await readThreads(id)).threads.find((t) => t.id === T)
  const ask = async (min: number, words: string, labels: readonly string[]) => {
    now(min); await patchThread(id, T, { state: 'needs', ask: words, reply: words, user_kind: 'user_own', user_kind_why: 'It is his garden and his plan', options: labels.map((label) => ({ label })) } as Any, `task:${id}` as Any)
  }
  const times = async () => asksOf(await thread()).map((r) => [r.at, r.acted?.how])

  beforeAll(() => setUp(onDb))
  afterAll(tearDown)
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); id = `garden1${++n}-aaaa`
    now(0); T = (await fileThreadMessage(id, { text: 'How is the gate?', via: 'chat', at: at(0) } as Any)).thread.id
    await ask(2, 'Oak or ash for the gate?', ['Oak', 'Ash'])
  })
  afterEach(() => { vi.useRealTimers() })

  it('a waiting decision put otherwise is a new message each time, with its own time; he is waited for since the first', async () => {
    await ask(30, 'Oak for the gate, or ash from the old barn?', ['Oak', 'Ash'])
    await ask(200, 'Oak for the gate, or ash from the old barn?', ['Oak', 'Ash', 'Neither'])
    await ask(420, 'The barn ash is gone. Oak for the gate, or wait for spring?', ['Oak', 'Wait'])
    expect(await times()).toEqual([[at(2), 'legacy'], [at(30), 'legacy'], [at(200), 'legacy'], [at(420), undefined]])
    const t = await thread()
    // Other words are another decision; other choices alone keep its id.
    expect(new Set(asksOf(t).map((r) => r.askId)).size).toBe(3)
    expect([t.needsAt, questionAt(t)]).toEqual([at(2), at(420)])
    // Words he sent before the newest asking are no reading of it; words sent after it are.
    expect([decisionBoxSeen(t, new Set(), at(410)), !!decisionBoxSeen(t, new Set(), at(430))]).toEqual([null, true])
  })

  it('the same decision put again unchanged stays one message with its first time', async () => {
    await ask(30, 'Oak or ash for the gate?', ['Oak', 'Ash'])
    await ask(60, 'Oak or ash for the gate?', ['Ash', 'Oak'])
    expect(await times()).toEqual([[at(2), undefined]])
    expect([(await thread()).needsAt, questionAt(await thread())]).toEqual([at(2), at(2)])
  })
})

describe('what stands with the time of the first asking', () => {
  const file = path.join(WALNUT_HOME, 'org', 'threads', 'bed-a.json'), T = 'th-00000000000a'
  const asked = (k: number, askId: string, filed: number, more: Any = {}): Any => ({ name: `A${k}`, id: `rp-00000000000${k}`, n: k, from: 'ask', at: at(2), filedAt: at(filed), text: `Which wood, round ${k}?`, kind: 'ask', askId, options: ['Oak', 'Ash'], ...more })
  const old = { acted: { at: at(30), how: 'legacy' } }
  const thread = (replies: Any[], more: Any = {}): Any => ({ id: T, title: 'Gate', state: 'needs', by: 'agent', askId: 'ask-b', needsAt: at(2), createdAt: at(0), updatedAt: at(60), reply: 'Which wood?', replyAt: at(30), options: [{ label: 'Oak' }, { label: 'Ash' }], messages: [{ id: 'tm-00000000000a', at: at(1), text: 'How is the gate?', via: 'chat', req: 1, replies }], ...more })
  beforeEach(() => setUp(false))
  afterEach(tearDown)

  it('is given the time it was filed, by a dry run first, and goes back', async () => {
    const t = thread([asked(1, 'ask-a', 3, old), asked(2, 'ask-b', 30)])
    await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: 'bed-a', threads: [t] }))
    const was = await fsp.readFile(file, 'utf8'), stored = async () => JSON.parse(await fsp.readFile(file, 'utf8')).threads[0]
    const plan = await runOneShape({ dryRun: true, step: 'asked_time' })
    expect([plan.timed, plan.steps, plan.nodes.to_write, plan.not_adding_up.count, await fsp.readFile(file, 'utf8')]).toEqual([[{ node: 'bed-a', thread: T, reply: 'rp-000000000002' }], ['asked_time'], 1, 0, was])
    const wrote = await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'asked_time' })
    expect([wrote.nodes.written, wrote.after]).toEqual([1, wrote.before])
    expect(asksOf(await stored()).map((r) => r.at)).toEqual([at(2), at(30)])
    expect((await stored()).needsAt).toBe(at(2))
    // Nothing more to do, and the way back is known.
    expect((await runOneShape({ dryRun: true, step: 'asked_time' })).timed).toEqual([])
    const back = await takeOneShapeBack('all', { step: 'asked_time', dryRun: true })
    await takeOneShapeBack('all', { step: 'asked_time', dryRun: false, dryRunAt: back.at })
    expect(asksOf(await stored())).toEqual(asksOf(t))
  })

  it.each([
    ['the only question, filed late', [asked(2, 'ask-b', 30)], {}],
    ['one filed in the same write as the other', [asked(1, 'ask-a', 30, old), asked(2, 'ask-b', 30)], {}],
    ['one asked before he was waited on this time', [asked(1, 'ask-a', 1, old), asked(2, 'ask-b', 30)], {}],
    ['one he answered', [asked(1, 'ask-a', 3, old), asked(2, 'ask-b', 30, { acted: { at: at(40), how: 'choice' } })], {}],
    ['one that waits no more', [asked(1, 'ask-a', 3, old), asked(2, 'ask-b', 30)], { state: 'working' }],
    ['one on a closed thread', [asked(1, 'ask-a', 3, old), asked(2, 'ask-b', 30)], { closed: { at: at(50), by: 'human' } }],
  ])('leaves %s', (_what, replies, more) => {
    const x = inShape(thread(replies, more), (t) => t as Any, T0, ['asked_time'], { named: new Set() })
    expect([x.changes, x.timed]).toEqual([false, undefined])
  })
})
