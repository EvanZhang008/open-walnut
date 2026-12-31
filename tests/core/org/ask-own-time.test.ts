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
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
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
    expect(await times()).toEqual([[at(2), undefined], [at(30), 'legacy'], [at(200), undefined], [at(420), undefined]])
    const t = await thread()
    // Other words are another decision, which waits beside it (undecided.ts); other choices alone keep its id.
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

describe('words he has not read, under a question that is put otherwise', () => {
  const T = 'th-abababab0001', NODE = 'node-garden', Q = 'The hose leaks at its joint and the shed is wet. A washer, or a new hose?', MORE = `Both looked at.\n\n${Q}`
  const write = (f: Any, change: (t: Any) => Any, min: number, turn: Any = {}): Any =>
    withRequests(f, { ...f, threads: [change(f.threads[0])] }, { node: NODE, marks: { req: 9, thread: 9 }, at: at(min), turn: { sid: 's-1', at: at(min), op: 'thread_update', call: `op-${min}`, ...turn } } as Any).file
  const start = () => withRequests({ version: 1, taskId: NODE, threads: [] }, { version: 1, taskId: NODE, threads: [{ id: T, title: 'Hose', state: 'working', messages: [{ id: 'tm-a00001', at: at(1), text: 'How is the hose?', via: 'chat' }], createdAt: at(1), updatedAt: at(1) }] } as Any, { node: NODE, marks: { req: 9, thread: 9 }, at: at(1) } as Any).file
  const says = (reply: string, min: number) => (t: Any) => ({ ...t, state: 'answered', reply, replyAt: at(min), reply_sid: 's-1' })
  const asks = (min: number, labels: string[], more: Any = {}) => (t: Any) => ({ ...t, state: 'needs', ask: 'Washer or new hose?', askId: 'ask-hose01', needsAt: t.state === 'needs' ? t.needsAt : at(min), options: labels.map((label) => ({ label })), ...more })
  const goesOn = ({ ask: _a, options: _o, askId: _i, ...t }: Any) => ({ ...t, state: 'working' })
  const other = (min: number) => asks(min, ['Buy one'], { ask: 'Buy a hose?', askId: 'ask-hose03', reply: 'Buy a hose today?', replyAt: at(min) })
  /** The messages with these words in them that are his to read or to decide. */
  const open = (f: Any): Any[] => asksOf(f.threads[0]).filter((r) => r.text.includes('hose leaks') && !r.acted)

  it.each([
    ['other choices alone', {}],
    ['more words round them', { reply: MORE, replyAt: at(30) }],
    ['another id', { askId: 'ask-hose02' }],
    ['another id and more words', { askId: 'ask-hose02', reply: MORE, replyAt: at(30) }],
  ])('%s: they come back once, however that question ends without him', (_what, then) => {
    const first = write(write(start(), says(Q, 5), 5), asks(6, ['Washer', 'New hose']), 6)
    const again = write(first, asks(30, ['Washer', 'Tape it'], then), 30)
    expect(open(again).map((r) => [r.kind, r.at, r.options])).toEqual([['ask', at(30), ['Washer', 'Tape it']]])
    // A plain write of the agent leaves the question to him, its words with it (undecided.ts); so does another question with no word of which:
    // he has not answered it (thread-requests-write.ts keepWords reads what still waits).
    expect(open(write(again, goesOn, 40)).map((r) => [r.kind, r.undecided])).toEqual([['ask', true]])
    expect(open(write(again, other(40), 40)).map((r) => r.kind)).toEqual(['ask'])
    expect(open(write(write(again, goesOn, 40), other(45), 45)).map((r) => r.kind)).toEqual(['ask'])
    // Put a third time, too.
    const third = write(again, asks(35, ['Tape it'], then), 35)
    expect(open(write(third, goesOn, 40)).map((r) => [r.kind, r.at])).toEqual([['ask', at(35)]])
    expect(open(write(third, other(40), 40)).map((r) => [r.kind, r.at])).toEqual([['ask', at(35)]])
  })

  it('said to his message first and asked again in the same turn: never hidden, now or after', () => {
    const first = write(write(start(), says(Q, 5), 5), asks(6, ['Washer', 'New hose']), 6), row = { msgId: 'row-30' }
    const answered = write(first, (t) => ({ ...t, messages: t.messages.map((m: Any) => ({ ...m, answer: { text: MORE, at: at(30), sid: 's-1', ...row } })) }), 30, row)
    const again = write(answered, asks(30, ['Washer', 'Tape it'], { reply: MORE, replyAt: at(30), reply_msgId: 'row-30' }), 30, row)
    const newest = (f: Any) => open(f).filter((r) => r.text === MORE).map((r) => [r.kind, r.from])
    expect([newest(again), newest(write(again, goesOn, 40)), newest(write(again, other(40), 40))]).toEqual([[['ask', 'answer']], [['ask', 'answer']], [['ask', 'answer']]])
  })

  it('a changed detail under a choice is a new message, the older one keeps what it said; the recommended mark alone is not', () => {
    const oak = (detail: string, more: Any = {}) => ({ options: [{ label: 'Oak', detail, ...more }, { label: 'Ash', detail: 'From the barn' }] })
    const first = write(start(), asks(6, [], { reply: 'Oak or ash?', replyAt: at(6), ...oak('I order it on Friday') }), 6)
    const marked = write(first, (t) => ({ ...t, ...oak('I order it on Friday', { recommended: true }) }), 20)
    expect(asksOf(marked.threads[0]).map((r) => [r.at, r.choices[0].recommended])).toEqual([[at(6), true]])
    const turned = write(marked, (t) => ({ ...t, options: [...t.options].reverse() }), 22)
    expect(asksOf(turned.threads[0]).map((r) => r.at)).toEqual([at(6)])
    const changed = write(turned, (t) => ({ ...t, ...oak('I cut down the old oak') }), 30)
    expect(asksOf(changed.threads[0]).map((r) => [r.at, r.choices.find((c: Any) => c.label === 'Oak').detail, r.acted?.how])).toEqual([[at(6), 'I order it on Friday', 'legacy'], [at(30), 'I cut down the old oak', undefined]])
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
