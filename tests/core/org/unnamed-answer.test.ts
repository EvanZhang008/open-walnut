/**
 * An answer that names none of his Requests (src/core/org/unnamed-answer.ts): while one Request of his waits it is its answer,
 * however old that question is; while several wait it is the answer of none, and the write says which wait and how to name one.
 * Through the store's own doors, on both backends; the running session: tests/e2e/unanswered-live.test.ts. Invented garden
 * data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unnamed-answer'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { withMergeSaid } from '../../../src/core/org/merge-message.js'
import { unnamedAnswer } from '../../../src/core/org/unnamed-answer.js'
import { pickedOf, status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { noteRead, resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { writeRequestWords } from '../../../src/core/org/request-words-write.js'
import { fileThreadMessage, patchThread, readThreads, setThreadAnswers } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a', SID = '5e55104a-0000-4000-8000-0000000b0a01'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const ALARM = tm(1), ROSES = tm(2)
const WORDS = 'The neighbour hears the bell first, then the house at the corner.'

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const first = (n: number, min: number, asks: string): Raw => ({ id: tm(n), at: at(min), text: asks, asks, via: 'chat', req: n, round: String.fromCharCode(64 + n), answer: { text: `Answer ${n}.`, at: at(min + 1) },
    replies: [{ name: `${String.fromCharCode(64 + n)}1`, id: rp(n), at: at(min + 1), filedAt: at(min + 1), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { at: at(min + 2), how: 'ack' } }] })
  beforeEach(async () => {
    // The last case's write of its cards to the file may be under way (threads-sync.ts scheduleExport): it would land over what this one puts there.
    await flushThreadsExports()
    resetReadMarks(); closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [{ id: ID, title: 'Two beds', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(0), updatedAt: at(20), messages: [first(1, 1, 'Can the old alarm go off?'), first(2, 3, 'Did the roses freeze?')] }] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  })
  const thread = async (): Promise<Raw> => (await readThreads(N)).threads[0]!
  /** A Request that waits, as the agent is told of it: its number, and his newest message of it by id. */
  const named = async (req: number) => `#${req} (${(await thread()).messages.filter((m: Raw) => m.req === req).at(-1).id})`
  const waits = async () => status5Of(await thread() as never, Date.now()).unanswered ?? []
  /** Where each reply with these words stands: the message of his, and whether it answers none. */
  const stands = async (words = WORDS) => (await thread()).messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.text === words).map((r: Raw) => [m.id, !!r.noAnswer]))
  const ask = async (text: string, on: number) => (await fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, re: tm(on), reReply: rp(on), sid: SID } as never)).message as Raw
  const update = async (patch: Raw) => { const told: string[] = []; await patchThread(N, ID, patch as never, BY, { sid: SID, host: '__local__' }, { author: true, placesOut: told }); return told }
  const line = async (reqs: number[], text = WORDS) => { const saidOut: Raw[] = []; await patchThread(N, ID, { state: 'answered', reply: text, reply_is: 'reply' } as never, BY, { sid: SID, host: '__local__' }, { author: true, line: true, said: [{ thread: ID, kind: 'answer', readTo: new Date().toISOString(), ...(reqs.length ? { reqs } : { answeredNone: true }) }], saidOut: saidOut as never }); return saidOut.map((x) => x.text) }

  it.each([['done', { state: 'answered', done: true }], ['with no state', {}], ['done in a word', { state: 'answered', done: true, reply: 'Yes.' }]])('one waits, asked before the newest answer: a thread_update %s is its answer', async (_how, patch) => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    await setThreadAnswers(N, new Map([[tulips.id, { text: 'The tulips are fine too.', at: new Date().toISOString(), sid: SID }]]) as never)
    await patchThread(N, ID, { state: 'answered' } as never, BY)
    expect(await waits()).toEqual([bell.id])
    const words = (patch as Raw).reply ?? WORDS
    expect(await update({ reply: words, ...patch })).toEqual([])
    expect(await waits()).toEqual([])
    expect(await stands(words)).toEqual([[bell.id, false]])
  })

  it('several wait: a thread_update answers none, stands once on the card, and the write says which wait and how to name one', async () => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    const told = await update({ reply: WORDS, state: 'answered', done: true })
    expect(await waits()).toEqual([bell.id, tulips.id])
    expect(await stands()).toEqual([[tulips.id, true]])
    const [b, t] = (await thread()).messages.slice(-2).map((m: Raw) => m.req)
    expect(told).toEqual([`${ID}: ${await named(b)}, ${await named(t)} wait for an answer; these words name none, so they answer none. If they answer any, say them over a line with request="<its id>", one for each.`])
    expect(Buffer.byteLength(told[0]!)).toBeLessThanOrEqual(210)
    // The same again changes nothing.
    await update({ reply: WORDS, state: 'answered', done: true })
    expect([await waits(), await stands()]).toEqual([[bell.id, tulips.id], [[tulips.id, true]]])
    // Named on its line, those very words are that one's answer, and still one message; the last one waits alone then.
    expect(await line([b])).toEqual([])
    expect([await waits(), await stands()]).toEqual([[tulips.id], [[bell.id, false]]])
    expect(await update({ reply: 'The tulips are up.', state: 'answered', done: true })).toEqual([])
    expect(await waits()).toEqual([])
  })

  it('two questions in one Request are one that waits: one answer is both\'s', async () => {
    const bell = await ask('and who hears the bell', 1), night = await ask('also at night', 1)
    expect(await waits()).toEqual([bell.id, night.id])
    await update({ reply: WORDS, state: 'answered', done: true })
    expect(await waits()).toEqual([])
    expect(await stands()).toEqual([[night.id, false]])
  })

  /** The store holds `threads`, and nothing else. */
  const restore = async (threads: Raw[]) => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  /** His questions as a version before the rule stored them. */
  const asBefore = async () => restore((await readThreads(N) as Raw).threads.map(({ status5: _s, ...t }: Raw) => ({ ...t, messages: t.messages.map(({ ownAnswer: _o, passedAt: _p, ...m }: Raw) => m) })))
  const req = async (id: string): Promise<number> => (await thread()).messages.find((m: Raw) => m.id === id).req

  it.each(['none', 'the other Request'])('two questions stored before the rule wait: an answer that names %s leaves the other its "No reply yet"', async (names) => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    await asBefore()
    expect((await thread()).messages.some((m: Raw) => m.ownAnswer)).toBe(false)
    expect(await waits()).toEqual([bell.id, tulips.id])
    if (names === 'none') await update({ reply: WORDS, state: 'answered', done: true })
    else await turnEnd(new Date().toISOString(), [(await thread()).messages.at(-1).req])
    expect(await waits()).toEqual(names === 'none' ? [bell.id, tulips.id] : [bell.id])
    expect(await stands()).toEqual([[tulips.id, names === 'none']])
    // One is left, or was named: words that name none are the last one's.
    if (names === 'none') await line([(await thread()).messages.at(-1).req], 'The tulips are up.')
    expect(await waits()).toEqual([bell.id])
    await update({ reply: 'The house at the corner hears it.', state: 'answered', done: true })
    expect(await waits()).toEqual([])
  })

  it('a question stored before the rule that an answer elsewhere was taken for stays so: no finished card comes back', async () => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    await setThreadAnswers(N, new Map([[tulips.id, { text: 'The tulips are fine too.', at: new Date().toISOString(), sid: SID }]]) as never)
    await patchThread(N, ID, { state: 'answered' } as never, BY)
    await asBefore()
    expect(await waits()).toEqual([])
    // Work goes on again, and the old one reads as waiting only while it does.
    await update({ state: 'working' })
    expect(await waits()).toEqual([bell.id])
    const lilies = await ask('and the lilies', 2)
    await turnEnd(new Date().toISOString(), [(await thread()).messages.at(-1).req])
    expect(await waits()).toEqual([])
    expect(await stands()).toEqual([[lilies.id, false]])
  })

  it('an old question that never reached the agent is not held for it: the card it was over on closes as before', async () => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    await restore((await readThreads(N) as Raw).threads.map(({ status5: _s, ...t }: Raw) => ({ ...t, messages: t.messages.map(({ ownAnswer: _o, passedAt: _p, ...m }: Raw) => (m.id === bell.id ? { ...m, delivery: { ...m.delivery, state: 'dropped', at: at(30) } } : m)) })))
    await turnEnd(new Date().toISOString(), [await req(tulips.id)])
    expect(await waits()).toEqual([])
    expect((await thread()).messages.find((m: Raw) => m.id === bell.id)).not.toHaveProperty('ownAnswer')
    expect((await thread()).messages.some((m: Raw) => m.passedAt)).toBe(false)
  })

  /** He asks in Request 1 (nobody answers it) and in Request 2 (answered), then again in Request 1. */
  const passed = async (): Promise<{ bell: string; night: string; b: number; n: number }> => {
    const q = await two()
    await turnEnd(q.t, [q.u], 'The tulips froze on the first night.')
    await later()
    const night = await ask('and who hears it at night', 1)
    expect(await waits()).toEqual([q.bell, night.id])
    return { bell: q.bell, night: night.id, b: q.b, n: (await thread()).messages.at(-1).req }
  }

  it.each(['thread_update', 'a line of a later turn'])('a sentence passed over and a new one in its Request are two that wait: %s that names none answers neither', async (how) => {
    const q = await passed()
    await later()
    const told = how === 'thread_update' ? await update({ reply: WORDS, state: 'answered', done: true }) : await line([])
    expect(told).toEqual([expect.stringContaining(`${await named(q.b)}, ${await named(q.n)} wait for an answer; these words name none`)])
    expect([await waits(), await stands()]).toEqual([[q.bell, q.night], [[q.night, true]]])
    // Named, both are answered by those very words, still one message.
    await later()
    expect(await turnEnd(new Date().toISOString(), [q.b, q.n])).toEqual([])
    expect([await waits(), await stands()]).toEqual([[], [[q.night, false]]])
  })

  it('a question an answer stands for is never passed over: work that goes on after it is finished does not bring it back', async () => {
    const start = at(30), bell = await ask('and who hears the bell', 1); await later()
    const tulips = await ask('and the tulips', 2); await later()
    const night = await ask('and who hears it at night', 1); await later()
    // It asks the bell again, so an answer that names it stands for the bell too; with nothing said it would not (the next test).
    expect(await writeRequestWords(N, [{ thread: ID, same: [await req(bell.id)] } as never], () => true)).toEqual([])
    await turnEnd(start, [await req(night.id)]); await later()
    await turnEnd(new Date().toISOString(), [await req(tulips.id)], 'The tulips are fine, all of them stand.')
    expect(await waits()).toEqual([])
    await later()
    const lilies = await ask('and the lilies', 2); await later()
    noteRead(SID, await readThreads(N), () => true)
    await update({ state: 'working', reply: 'I am looking at the lilies now, two beds are left.' }); await later()
    // Only while the work goes on does an answered one read as waiting.
    expect(await waits()).toContain(bell.id)
    await turnEnd(new Date().toISOString(), [await req(lilies.id)], 'The lilies are up, white ones first.')
    expect(await waits()).toEqual([])
    expect((await thread()).messages.some((m: Raw) => m.passedAt)).toBe(false)
  })

  it('an answer that names one of two questions of a Request leaves the other waiting', async () => {
    const start = at(30), bell = await ask('and who hears the bell', 1); await later()
    await ask('and the tulips', 2); await later()
    const night = await ask('and who hears it at night', 1); await later()
    await turnEnd(start, [await req(night.id)])
    expect(await waits()).toContain(bell.id)
    expect(await waits()).not.toContain(night.id)
  })

  it.each(['in no box', 'in the box of the first one\'s Request'])('the same question asked again %s, and the agent says same=: one answer is both\'s', async (where) => {
    const q = await two()
    await turnEnd(q.t, [q.u], 'The tulips froze on the first night.')
    await later()
    const t = new Date().toISOString(); await later()
    const again = where === 'in no box' ? (await fileThreadMessage(N, { text: 'who hears the bell??', at: new Date().toISOString(), via: 'chat', threadId: ID, sid: SID } as never)).message as Raw : await ask('who hears the bell??', 1)
    expect(await waits()).toEqual([q.bell, again.id])
    await later()
    // As a turn's end does it: its words first, then what its line says of his message.
    await turnEnd(t)
    expect(await waits()).toEqual([q.bell])
    expect(await writeRequestWords(N, [{ thread: ID, same: [q.b] } as never], () => true)).toEqual([])
    expect(await waits()).toEqual([])
    // Taken back, they are two again.
    await writeRequestWords(N, [{ thread: ID, same: [] } as never], () => true)
    expect(await waits()).toEqual([q.bell])
  })

  it('said the same before the answer: words that name none are both\'s', async () => {
    const q = await passed()
    await writeRequestWords(N, [{ thread: ID, same: [q.b] } as never], () => true)
    expect(await update({ reply: WORDS, state: 'answered', done: true })).toEqual([])
    expect([await waits(), await stands()]).toEqual([[], [[q.night, false]]])
  })

  it.each([['had not read yet', false], ['had read in an earlier turn', true]])('a line of his the agent %s when it wrote', async (_what, read) => {
    const before = at(30), q = await two()
    // The turn that ends answers the tulips; what the ended turns before it had read is all it can have passed over.
    await turnEnd(read ? q.t : before, [q.u], 'The tulips froze on the first night.')
    expect(await waits()).toEqual([q.bell])
    await later()
    const night = await ask('and who hears it at night', 1); await later()
    await update({ reply: WORDS, state: 'answered', done: true })
    expect(await waits()).toEqual(read ? [q.bell, night.id] : [])
  })

  it('a thread_update passes over what the session\'s last ended turn had read', async () => {
    const q = await two()
    noteRead(SID, await readThreads(N), (_t, m) => m.at <= q.t)
    await update({ reply: WORDS, state: 'answered' })
    expect((await thread()).messages.slice(-2).map((m: Raw) => !!m.passedAt)).toEqual([true, false])
  })

  it('one a merge brought in after the read was not passed over', async () => {
    const q = await two()
    const { threads } = await readThreads(N) as Raw
    await later()
    const moved = threads.map(({ status5: _s, ...t }: Raw) => ({ ...t, messages: t.messages.map((m: Raw) => (m.id === q.bell ? { ...m, arrivedAt: new Date().toISOString() } : m)) }))
    await restore(moved)
    await turnEnd(q.t, [q.u], 'The tulips froze on the first night.')
    expect(await waits()).toEqual([q.bell])
    expect((await thread()).messages.some((m: Raw) => m.passedAt)).toBe(false)
  })

  it('what he types right after one passed over has a number of its own, and the write names each once', async () => {
    const tulips = await ask('and the tulips', 2); await later()
    const bell = await ask('and who hears the bell', 1); const t = new Date().toISOString(); await later()
    await turnEnd(t, [await req(tulips.id)], 'The tulips froze on the first night.'); await later()
    const night = await ask('and who hears it at night', 1); await later()
    const [b, n] = [await req(bell.id), await req(night.id)]
    expect(n).not.toBe(b)
    expect(await update({ reply: WORDS, state: 'answered', done: true })).toEqual([expect.stringContaining(`${await named(b)}, ${await named(n)} wait for an answer`)])
    expect(await waits()).toEqual([bell.id, night.id])
  })

  it('in the new one\'s own turn a plain line is its answer alone, and the one passed over waits on', async () => {
    const q = await passed(), before = (await thread()).messages.at(-2).at
    await later()
    // It was told of the older one when it passed it over: once.
    expect(await turnEnd(before)).toEqual([])
    expect([await waits(), await stands()]).toEqual([[q.bell], [[q.night, false]]])
    expect(await update({ reply: 'The bell is heard first next door.', state: 'answered', done: true })).toEqual([])
    expect(await waits()).toEqual([])
  })

  it('a line whose turn answered none of his and names none goes by the same rule', async () => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    expect(await line([])).toEqual([expect.stringContaining('they answer none')])
    expect(await waits()).toEqual([bell.id, tulips.id])
  })

  /** The next write is of a later time than what stands. */
  const later = async () => { const t = Date.now(); await vi.waitFor(() => { if (Date.now() <= t) throw new Error('the same time still') }, { interval: 1 }) }
  /** A turn's end as reply-card.ts writes it: the line, then its words as the answers of his messages `after`. */
  const turnEnd = async (after: string, reqs: number[] = [], text = WORDS) => {
    const began = new Date().toISOString(), src = { sid: SID, host: '__local__' }, saidOut: Raw[] = [], said = [{ thread: ID, kind: 'answer', readTo: after, ...(reqs.length ? { reqs } : {}) }] as never
    await patchThread(N, ID, { state: 'answered', reply: text, reply_is: 'reply' } as never, BY, src, { author: true, line: true, said, saidOut: saidOut as never })
    const parts = partAnswers(await readThreads(N), [{ thread: ID, part: text, state: 'answered', ...(reqs.length ? { continues: reqs } : {}) } as never], () => true, { after, upTo: began }, began)
    if (parts.length) await setThreadAnswers(N, byMessage(parts, src as never), { said, saidOut: saidOut as never, asked: { sid: SID, began, since: began, replies: new Map() } })
    return saidOut.map((x) => x.text)
  }
  /** Two Requests wait: the bell first, then the tulips. `t`: a time between them. */
  const two = async () => {
    const start = at(30), bell = await ask('and who hears the bell', 1), t = new Date().toISOString()
    await later()
    const tulips = await ask('and the tulips', 2), [b, u] = (await thread()).messages.slice(-2).map((m: Raw) => m.req) as [number, number]
    return { bell: bell.id, tulips: tulips.id, b, u, t, start }
  }
  const slots = async () => (await thread()).messages.slice(-2).map((m: Raw) => m.answer?.text)

  it('a line in the newer question\'s turn that names the older one answers that one alone, and is told the newer waits', async () => {
    const q = await two()
    expect(await turnEnd(q.t, [q.b])).toEqual([expect.stringContaining(`these words went to #${q.b}; ${await named(q.u)} waits`)])
    expect([await waits(), await stands(), await slots()]).toEqual([[q.tulips], [[q.bell, false]], [WORDS, undefined]])
  })

  it('a plain line answers the newest of the turn, and is told once that the other waits', async () => {
    const q = await two()
    const told = await turnEnd(q.start)
    expect(told).toEqual([`${ID}: these words went to #${q.u}; ${await named(q.b)} waits for an answer. If they answer it too, end with a line there of no words: state="done" request="#${q.u} #${q.b}".`])
    expect(Buffer.byteLength(told[0]!)).toBeLessThanOrEqual(190)
    expect([await waits(), await stands()]).toEqual([[q.bell], [[q.tulips, false]]])
    // Another answer on it later says it no second time.
    expect(await turnEnd(new Date().toISOString(), [q.u], 'The red tulips opened first, the white ones a day after them.')).toEqual([])
    expect(await waits()).toEqual([q.bell])
  })

  it.each([['both', true], ['the other one instead', false]])('told so, the agent says those words again for %s', async (_how, both) => {
    const q = await two()
    await turnEnd(q.start)
    await later()
    const told = await turnEnd(new Date().toISOString(), both ? [q.b, q.u] : [q.b])
    expect([await waits(), (await stands()).length]).toEqual([both ? [] : [q.tulips], 1])
    expect((await stands())[0]).toEqual([both ? q.tulips : q.bell, false])
    if (!both) expect(await slots()).toEqual([WORDS, undefined])
    // What it was told of, it named: nothing more is said of the one it left.
    if (both) expect(told).toEqual([])
  })

  it('told by its thread_update, the agent names one at the turn\'s end, and hears nothing more of the other', async () => {
    const q = await two()
    expect(await update({ reply: WORDS, state: 'answered' })).toHaveLength(1)
    await later()
    expect(await turnEnd(q.t, [q.b])).toEqual([])
    expect([await waits(), await stands()]).toEqual([[q.tulips], [[q.bell, false]]])
  })

  it('a question out with a task is left out while another waits: a thread_update answers that other one', async () => {
    const bell = await ask('and who hears the bell', 1)
    await setThreadAnswers(N, new Map([[bell.id, { text: 'Handed to the bell task.', at: new Date().toISOString(), part: true, interim: true, handedTo: ['bell-1'], handedAsks: ['rq-1'], sid: SID }]]) as never, { said: [{ thread: ID, kind: 'update', told: true }] })
    const tulips = await ask('and the tulips', 2)
    expect(await waits()).toEqual([bell.id, tulips.id])
    expect(await update({ reply: WORDS, state: 'answered' })).toEqual([])
    expect([await waits(), await stands()]).toEqual([[bell.id], [[tulips.id, false]]])
  })

  const ASKS = { state: 'needs', reply: 'The bell can be brass or steel, and both are loud.', ask: 'Brass or steel?', options: ['Brass', 'Steel'], recommend: 'Brass', user_kind: 'user_own', user_kind_why: 'He asked to choose the bell himself.' }
  /** The decision put to him: the message of his it stands under, whether it answers none, and the other Requests it names. */
  const asked = async () => (await thread()).messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.kind === 'ask' && !r.acted).map((r: Raw) => [m.id, !!r.noAnswer, r.for ?? []]))
  /** The same as a card line of a later turn, which answered no message of his. */
  const askLine = async (reqs: number[] = []) => { const saidOut: Raw[] = []; await patchThread(N, ID, { ...ASKS, reply_is: 'reply' } as never, BY, { sid: SID, host: '__local__' }, { author: true, line: true, said: [{ thread: ID, kind: 'ask', answeredNone: true, ...(reqs.length ? { reqs } : {}) }], saidOut: saidOut as never }); return saidOut.map((x) => x.text) }
  const word = async () => status5Of(await thread() as never, Date.now()).thread

  it.each([['a thread_update', () => update(ASKS)], ['a line of a later turn', () => askLine()]])('one waits, asked before the newest answer: a decision asked by %s is its reply', async (_how, put) => {
    const bell = await ask('and who hears the bell', 1), tulips = await ask('and the tulips', 2)
    await setThreadAnswers(N, new Map([[tulips.id, { text: 'The tulips are fine too.', at: new Date().toISOString(), sid: SID }]]) as never)
    await patchThread(N, ID, { state: 'answered' } as never, BY)
    expect(await waits()).toEqual([bell.id])
    expect(await put()).toEqual([])
    expect([await waits(), await asked(), await word()]).toEqual([[], [[bell.id, false, []]], 'decide'])
  })

  it.each([['a thread_update', () => update(ASKS)], ['a line of a later turn', () => askLine()]])('several wait: a decision asked by %s that names none answers none, is told so as any words are, and goes to those a line names', async (_how, put) => {
    const q = await two()
    expect(await put()).toEqual([`${ID}: ${await named(q.b)}, ${await named(q.u)} wait for an answer; these words name none, so they answer none. If they answer any, say them over a line with request="<its id>", one for each.`])
    expect([await waits(), await asked(), await word()]).toEqual([[q.bell, q.tulips], [[q.tulips, true, []]], 'decide'])
    expect(await askLine([q.b])).toEqual([])
    expect([await waits(), await asked(), await word()]).toEqual([[q.tulips], [[q.bell, false, []]], 'decide'])
    expect(await askLine([q.b, q.u])).toEqual([])
    expect([await waits(), await asked()]).toEqual([[], [[q.tulips, false, [q.b]]]])
  })

  /** The bell's answer is taken off beside a decision, and he picks one of its choices. */
  const pickedBesideOne = async () => {
    const bell = await ask('and who hears the bell', 1)
    await setThreadAnswers(N, new Map([[bell.id, { text: WORDS, at: new Date().toISOString(), sid: SID }]]) as never)
    await update({ ...ASKS, reply: undefined })
    await patchThread(N, ID, { answer_off: bell.id } as never, BY)
    await fileThreadMessage(N, { text: 'Steel', at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID, chose: true } as never)
    return bell
  }
  it.each([['a thread_update', (reply: string) => update({ reply, state: 'answered' })], ['a line of the pick\'s own turn', (reply: string) => line([], reply)]])('he picked, and a question waits beside it: words by %s that name none are no answer to it, and the write says it waits', async (_how, say) => {
    const bell = await pickedBesideOne()
    expect(await waits()).toEqual([bell.id])
    const STEEL = 'The steel hinge goes on the gate.'
    expect(await say(STEEL)).toEqual([expect.stringMatching(new RegExp(`${bell.id}\\) waits for an answer; these words name none`))])
    expect([await waits(), (await stands(STEEL)).map(([, none]: Raw) => none)]).toEqual([[bell.id], [true]])
    // The choice was taken up by those words, so it holds nothing more: named, the question has its answer.
    expect(pickedOf(await thread() as never)).toEqual([])
    expect(await line([bell.req], 'The house at the corner hears it.')).toEqual([])
    expect(await waits()).toEqual([])
  })

  it('a turn on his pick alone that also answers another Request by name: the words that name none are no answer to the one that waits', async () => {
    const bell = await pickedBesideOne(); await later()
    const { writeAlso } = await import('../../../src/core/org/thread-requests-also.js'), STEEL = 'The steel hinge goes on the gate.', MORE = 'The tulips froze on the first night.', other = (await thread()).messages.find((m: Raw) => m.id === tm(2)).req, said: Raw[] = []
    const line = { thread: ID, state: 'done', part: STEEL, also: [{ thread: ID, state: 'done', part: MORE, continues: [other] }] }
    await writeAlso(N, [line as never], new Date().toISOString(), { said: said as never }, { readHis: () => 'press' })
    expect([await waits(), (await stands(STEEL)).map(([, none]: Raw) => none), (await stands(MORE)).map(([, none]: Raw) => none)]).toEqual([[bell.id], [true], [false]])
    expect(said.map((x) => x.text)).toEqual([expect.stringMatching(new RegExp(`${bell.id}\\) waits for an answer; these words name none`))])
  })
  it('he picked and asked something new in one turn: its line answers the new question, and never the one that waits beside the choice', async () => {
    const after = new Date().toISOString(); await later()
    const bell = await pickedBesideOne(); await later()
    const tulips = await ask('and the tulips', 2), since = (await thread()).messages.find((m: Raw) => m.text === 'Steel').at
    expect(await waits()).toEqual([bell.id, tulips.id])
    // The turn read the choice and the new question; the older one was read by a turn before it.
    const from = new Date(Date.parse(since) - 1).toISOString(), told = await turnEnd(from > after ? from : after, [], 'The tulips froze on the first night.')
    // Said in one write of the two that file them, that the words went to the new one: never that they answer none.
    expect(told.at(-1)).toContain(`these words went to #${tulips.req}; ${await named(bell.req)} waits`)
    expect(await waits()).toEqual([bell.id])
  })
  it('beside a choice he pressed, a close refused for the question says how to name it, and a merge\'s note takes no choice up', async () => {
    const bell = await pickedBesideOne()
    const { closed, message } = await patchThread(N, ID, { close: 'acked' } as never, BY).then(() => ({ closed: true, message: '' }), (e: Error) => ({ closed: false, message: e.message }))
    expect([closed, message]).toEqual([false, expect.stringContaining(`request="${bell.id}"`)])
    const t = await thread(), pick = pickedOf(t as never)
    expect(pick).toHaveLength(1)
    const noted = withMergeSaid(t as never, { id: 'th-00000000000b', title: 'The hedge' } as never, BY, new Date(Date.now() + 1000).toISOString()) as Raw
    expect(noted.messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.mergeOf))).toHaveLength(1)
    expect(pickedOf(noted as never)).toEqual(pick)
    expect(unnamedAnswer(noted as never)).toMatchObject({ to: [], which: [{ id: bell.id }] })
  })
  it('words that only told how the choice goes, said again with more once it is done, still answer no question', async () => {
    const bell = await pickedBesideOne(), GOES = 'The steel one goes on the gate.', DONE = `${GOES} It hangs well.`
    await update({ reply: GOES, state: 'working' })
    expect(await waits()).toEqual([bell.id])
    await update({ reply: DONE, state: 'answered', done: true })
    expect([await waits(), (await stands(DONE)).map(([, none]: Raw) => none)]).toEqual([[bell.id], [true]])
  })
  it('the turn on his choice files its words under that choice alone, however the older question is owed', async () => {
    const bell = await pickedBesideOne(), t = await readThreads(N), pick = (await thread()).messages.at(-1), began = new Date(Date.now() + 1000).toISOString()
    // The chat's own read filed the same words first, as answering none: the choice reads as taken up by then.
    const read = { ...t, threads: t.threads.map((x) => ({ ...x, messages: x.messages.map((m) => (m.id === bell.id ? { ...m, replies: [...((m as Raw).replies ?? []), { id: rp(90), name: 'C9', at: new Date(Date.parse(pick.at) + 1).toISOString(), filedAt: began, kind: 'answer', text: WORDS, from: 'answer', placed: true, noAnswer: true }] } : m)) })) }
    const parts = partAnswers(read as never, [{ thread: ID, part: WORDS, state: 'answered' } as never], () => true, { after: new Date(Date.parse(pick.at) - 1).toISOString(), upTo: began }, began)
    expect(parts.flatMap((p: Raw) => p.messages ?? p.ids ?? [p.message])).not.toContain(bell.id)
    expect(parts).toHaveLength(1)
  })
  it('a choice pressed on a letter counts the same', async () => {
    const bell = await ask('and who hears the bell', 1), t = await thread()
    expect(unnamedAnswer(t as never)?.which).toEqual([])
    const press = { id: tm(9), text: 'Steel', at: new Date(Date.now() + 1000).toISOString(), via: 'letter', picked: true }
    expect(unnamedAnswer({ ...t, messages: [...t.messages, press] } as never)).toMatchObject({ to: [], which: [{ id: bell.id }] })
  })

  it('the very same decision sent again after he asked another question is not filed twice, and the write says which waits', async () => {
    await ask('and the tulips', 2)
    await update(ASKS)
    const bell = await ask('and who hears the bell', 1), b = (await thread()).messages.at(-1).req
    expect(await update(ASKS)).toEqual([expect.stringContaining(`were there already and are not filed again; ${await named(b)} waits`)])
    expect([await waits(), (await asked()).length]).toEqual([[bell.id], 1])
  })

  it('a line that asks a decision and names the older question at once is that one\'s reply', async () => {
    const q = await two()
    expect(await askLine([q.b])).toEqual([expect.stringContaining(`these words went to #${q.b}; ${await named(q.u)} waits`)])
    expect([await waits(), await asked()]).toEqual([[q.tulips], [[q.bell, false, []]]])
  })

  it('the very words of an answer sent again while another question waits: told so with no name, filed for the one a line names', async () => {
    const tulips = await ask('and the tulips', 2)
    await update({ reply: WORDS, state: 'answered' })
    const bell = await ask('and who hears the bell', 1), b = (await thread()).messages.at(-1).req
    expect(await update({ reply: WORDS, state: 'answered' })).toEqual([`${ID}: these words were there already and are not filed again; ${await named(b)} waits for an answer. If they answer it, say them over a line with request="<its id>", one for each.`])
    expect([await waits(), await stands()]).toEqual([[bell.id], [[tulips.id, false]]])
    expect(await line([b])).toEqual([])
    expect([await waits(), await stands()]).toEqual([[], [[tulips.id, false], [bell.id, false]]])
  })

  it('a line of his in no box, then his Reply in an older Request, answered: the line waits on', async () => {
    const bulbs = (await fileThreadMessage(N, { text: 'where do the bulbs go this year', at: new Date().toISOString(), via: 'chat', threadId: ID, sid: SID } as never)).message as Raw
    const bell = await ask('and who hears the bell', 1)
    await setThreadAnswers(N, new Map([[bell.id, { text: WORDS, at: new Date().toISOString(), sid: SID }]]) as never)
    await patchThread(N, ID, { state: 'answered' } as never, BY)
    expect(await waits()).toEqual([bulbs.id])
  })

  it('a card that cannot close for one of several says how to answer that one', async () => {
    const bell = await ask('and who hears the bell', 1); await ask('and the tulips', 2)
    await patchThread(N, ID, { state: 'answered' } as never, BY)
    await expect(patchThread(N, ID, { close: 'acked', close_why: 'It is over.' } as never, BY, { sid: SID, host: '__local__' }, { author: true })).rejects.toThrow(`Answer it: on your card line, request="${bell.id}"`)
  })
})
