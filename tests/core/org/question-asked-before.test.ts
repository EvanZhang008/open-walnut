/**
 * A question of his says "No reply yet" until its own Request is answered, from the update that brought that rule on: what was
 * stored before it reads exactly as it did, status, box and count, for nobody read his threads to look for more,
 * until an answer comes while one still says so: from then on it is like the others (unnamed-answer.ts asItWaits)
 * (request-groups.ts answerStands, ThreadMessage.ownAnswer). Random threads of the old shape, and the store on both backends.
 * Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

const rule = vi.hoisted(() => ({ before: false }))
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-question-asked-before'))
vi.mock('../../../src/core/org/request-groups.js', async (real) => {
  const m = await real<typeof import('../../../src/core/org/request-groups.js')>()
  return { ...m, answerStands: (t: never) => (rule.before ? Object.assign(() => true, { own: () => false }) : m.answerStands(t)) }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const ALARM = tm(1), ROSES = tm(2)

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
beforeEach(async () => {
  rule.before = false
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
})

/** Threads as they were stored before the rule: several Requests, his later questions in some of them, answers under a few. */
function oldThreads(count: number, mark: boolean): Raw[] {
  let seed = 20261226
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
  const pick = <T,>(...of: T[]): T => of[rnd(of.length)]!
  return Array.from({ length: count }, (_x, i) => {
    let min = 0, n = i * 20
    const ids: string[] = []
    const messages = Array.from({ length: 2 + rnd(6) }, (_y, k) => {
      const asked = (min += 1 + rnd(9)), id = tm(++n), req = k + 1
      const said = (kind: string, more: Raw = {}): Raw => { const t = at((min += 1 + rnd(4))); return { name: `A${n}`, id: `rp-${String(n).padStart(12, '0')}`, at: t, filedAt: t, text: `The ${pick('wire', 'gate', 'post')} is ${pick('up', 'oiled', 'measured')} (${n}).`, from: 'answer', kind, ...pick({}, { placed: true }), ...pick({}, { acted: { at: at(min + 1), how: pick('ack', 'reply') } }), ...more } }
      const replies = pick<() => Raw[]>(() => [], () => [], () => [said('answer')], () => [said('answer')], () => [said('update')], () => [said('update', { noAnswer: true, from: 'summary' })],
        () => [said('update', { told: true, acted: { at: at(min), how: 'told' } })], () => [said('answer', k ? { for: [1 + rnd(k)] } : {})], () => [said('ask', { ask: 'Oak or pine?', options: ['Oak', 'Pine'], askId: `ask-${n}` })])()
      const m = { id, at: at(asked), text: pick('How wide is it?', 'and the other one?', 'ok, thanks'), via: 'chat', req, round: String.fromCharCode(65 + k), ...pick({}, { readsNothing: true }), ...(k && rnd(3) ? { sameAs: pick(...ids) } : { asks: `Question ${n}` }), ...(mark ? { ownAnswer: true } : {}), ...(replies.length ? { replies } : {}) }
      ids.push(id)
      return m
    })
    const state = pick('answered', 'answered', 'pending', 'needs', 'working')
    return { id: `th-${String(i + 1).padStart(12, '0')}`, title: 'Fence', titled: true, state, by: BY, tno: i + 1, createdAt: at(0), updatedAt: at(min), messages,
      ...(state === 'needs' ? { ask: 'Oak or pine?', needsAt: at(min) } : {}), ...pick<Raw>({}, {}, { reply: 'The fence stands.', replyAt: at(rnd(min + 1)), reply_by: BY }), ...pick<Raw>({}, {}, {}, { closed: { how: 'acked', at: at(min), by: 'human' } }) }
  })
}
const NOW = T0 + 1e9
const says = (t: Raw) => status5Of(t as never, NOW)

it('400 random threads stored before the rule say what they said: thread, messages, boxes, and what waits', () => {
  const was = (rule.before = true, oldThreads(400, false).map(says)), is = (rule.before = false, oldThreads(400, false).map(says))
  expect(is).toEqual(was)
  expect(was.filter((s) => s.unanswered?.length).length).toBeGreaterThan(50)
  // The same threads asked since the rule: more of his questions wait, so the comparison above sees the rule.
  const asked = oldThreads(400, true).map(says), count = (xs: typeof was) => xs.reduce((n, s) => n + (s.unanswered?.length ?? 0), 0)
  expect(count(asked)).toBeGreaterThan(count(was) + 20)
})

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const reply = (n: number, min: number): Raw => ({ name: `A${n}`, id: `rp-${String(n).padStart(12, '0')}`, at: at(min), filedAt: at(min), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { at: at(min + 1), how: 'ack' } })
  const first = (n: number, min: number, asks: string): Raw => ({ id: tm(n), at: at(min), text: asks, asks, via: 'chat', req: n, round: String.fromCharCode(64 + n), replies: [reply(n, min + 1)], answer: { text: `Answer ${n}.`, at: at(min + 1) }, answerFiled: 'x' })
  const put = async (...more: Raw[]) => {
    const threads = [{ id: 'th-00000000000a', title: 'Two beds', titled: true, state: 'answered', by: BY, tno: 1, createdAt: at(0), updatedAt: at(20), messages: [first(1, 1, 'Can the old alarm go off?'), first(2, 3, 'Did the roses freeze?'), ...more] }]
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  const thread = async (): Promise<Raw> => (await readThreads(N)).threads[0]!
  const waits = async () => status5Of(await thread() as never, Date.now()).unanswered ?? []
  const ask = async (text: string, re: string, on: number) => (await fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: 'th-00000000000a', re, reReply: `rp-${String(on).padStart(12, '0')}` } as never)).message.id

  it('a question he asks from the update on carries the mark; one stored before it that still waits gets it with the next answer', async () => {
    await put({ id: tm(3), at: at(10), text: 'and who hears the bell', via: 'chat', readsNothing: true, sameAs: ALARM, req: 3, round: 'C' })
    expect(await waits()).toEqual([tm(3)])
    const tulips = await ask('and the tulips', ROSES, 2)
    expect(((await storedThreads(N)).stored as Raw).threads[0].messages.map((m: Raw) => !!m.ownAnswer)).toEqual([false, false, false, true])
    expect(await waits()).toEqual([tm(3), tulips])
    await patchThread(N, 'th-00000000000a', { state: 'answered', reply: 'They all stand, and the bell is new.' } as never, BY)
    expect(await waits()).toEqual([tm(3), tulips])
    expect(((await storedThreads(N)).stored as Raw).threads[0].messages.map((m: Raw) => !!m.ownAnswer)).toEqual([false, false, true, true])
  })
  it('two he asks in two Requests: an answer under the one leaves the other waiting', async () => {
    await put()
    const bell = await ask('and who hears the bell', ALARM, 1), tulips = await ask('and the tulips', ROSES, 2)
    const { setThreadAnswers } = await import('../../../src/core/org/threads-store.js')
    await setThreadAnswers(N, new Map([[tulips, { text: 'The tulips are fine too.', at: new Date().toISOString() }]]) as never)
    await patchThread(N, 'th-00000000000a', { state: 'answered' } as never, BY)
    expect(await waits()).toEqual([bell])
  })
})
