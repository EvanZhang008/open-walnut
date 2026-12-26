/**
 * One write of the node is one record, though it opened the card and answers him too
 * (src/core/org/thread-requests-replies.ts filedBefore, storedOnce). 2026-12-26: a turn's line opened a card with its
 * answer as the first post, his question joined it, and the turn's end filed the same words under that question: two
 * replies of one `write`, a second apart, one of them read and the other his to read. Every door that files an answer, on
 * both stores, then every way to order them through the pure layer. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-write'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import type { SaidLine } from '../../../src/core/org/reply-said.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { exchangesOf } from '../../../src/core/org/thread-view.js'

const NODE = 'node-garden-write', BY = `task:${NODE}` as const, SID = 'sess-garden'
const CHAT = 'th-00000000cf01', HIS = 'tm-0000000000f1', NEXT = 'tm-0000000000f2'
const ANSWER = 'Six trays fit on the south shelf, and the north shelf takes four more once the pots are out.'
const switches = (on: boolean) => { setThreadsRequests(on); setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

type Holds = { id?: string; req?: number; replies?: ThreadReply[] }
/** Every reply stored on the thread: where it is, its words, its write and what he did with it. */
const stored = (t: OrgThread) => [{ ...(t.opener as Holds | undefined), id: 'opener' }, ...(t.messages as Holds[])].flatMap((m) => (m.replies ?? []).map((r) => ({ on: m.id!, r })))
const saying = (t: OrgThread, text = ANSWER) => stored(t).filter(({ r }) => r.text === text).map(({ on, r }) => [on, r.from, r.acted?.how])
/** THE rule: no two records of one write with the same words, but where the node named two Requests. */
const twice = (t: OrgThread) => { const seen = new Map<string, number>(); for (const { r } of stored(t)) if (r.write) { const k = `${r.write} ${r.text}`; seen.set(k, (seen.get(k) ?? 0) + 1) } return [...seen].filter(([, n]) => n > 1).map(([k]) => k) }

describe.each([['files', false], ['the database', true]] as const)('one write, one record, on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb); _forgetNumberMarks(); switches(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { threads_reply_is_card: true, reply_turn_threads: true } })
    const asked = new Date(Date.now() - 60_000).toISOString()
    const his = (id: string, text: string) => ({ id, at: asked, text, via: 'chat', readsNothing: true }) as ThreadMessage
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [
      { id: CHAT, title: 'How many trays?', state: 'working', createdAt: asked, updatedAt: asked, messages: [his(HIS, 'How many trays fit on the shelves?')] },
    ] }))
  })
  afterAll(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(undefined); switches(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })
  const threadOf = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
  const turn = <T>(fn: () => Promise<T>) => writtenByTurn({ sid: SID, row: 'row-of-the-reply' }, fn)
  const open = (more: { reply?: string } = {}, text = ANSWER) => turn(() => store.openNodeThread(NODE, { title: 'Trays', text, from: 'node', state: 'answered', ...more } as never, BY, { sid: SID }))
  const join = (into: string) => turn(() => store.mergeThread(NODE, CHAT, into, BY))
  const end = (text = ANSWER, ids = [HIS]) => turn(() => store.setThreadAnswers(NODE, new Map(ids.map((id) => [id, { text, at: new Date().toISOString(), part: true as const, sid: SID }])), { replace: true, continued: new Set(ids) } as never))
  const summary = (id: string, said?: SaidLine) => turn(() => store.patchThread(NODE, id, { state: 'answered', reply: ANSWER }, BY, { sid: SID }, said ? { said: [said] } as never : {}))

  it.each([
    ['the first post alone, then the turn\'s end', async () => { const t = await open(); await join(t.id); await end(); return t.id }],
    ['the first post and the summary, then the turn\'s end', async () => { const t = await open({ reply: ANSWER }); await join(t.id); await end(); return t.id }],
    ['his question joins, the line says it again, then the turn\'s end', async () => { const t = await open(); await join(t.id); await summary(t.id); await end(); return t.id }],
    ['the turn\'s end, then the line says it again', async () => { const t = await open(); await join(t.id); await end(); await summary(t.id); return t.id }],
    ['the turn\'s end twice', async () => { const t = await open({ reply: ANSWER }); await join(t.id); await end(); await end(); return t.id }],
  ])('%s: the words stand once, under what he asked, his to read', async (_what, go) => {
    const t = await threadOf(await go())
    expect(twice(t)).toEqual([])
    expect(saying(t)).toEqual([[HIS, expect.stringMatching(/^(answer|summary)$/), undefined]])
    // The old readers count the post as read with it: one message of the node waits for him, not two.
    expect(exchangesOf(t as never).filter((x) => (x.opener || x.answer) && !x.known).map((x) => x.opener ? 'opener' : x.messages.map((m) => m.id).join())).toEqual([HIS])
    expect(t.opener!.text).toBe(ANSWER)
  })

  it('his question joins and a write says the card\'s own words again, naming none: still one record', async () => {
    const { id } = await open({ reply: ANSWER })
    await join(id)
    await summary(id)
    expect(saying(await threadOf(id))).toHaveLength(1)
  })

  it('what he pressed on the first post before the turn\'s end stays on it: it is not his to read again', async () => {
    const { id } = await open({ reply: ANSWER })
    await join(id)
    await store.patchThread(NODE, id, { ack_answers: [{ id: 'opener', at: (await threadOf(id)).opener!.at }] }, 'human')
    await end()
    const t = await threadOf(id)
    expect(twice(t)).toEqual([])
    expect(saying(t)).toEqual([[HIS, 'answer', 'ack']])
  })

  it.each([`The shelves are up.\n\n${ANSWER}`, 'The shelves are up.'])('a first post that says more, or other words, keeps its own record: %s', async (text) => {
    const { id } = await open({}, text)
    await join(id)
    await end()
    const t = await threadOf(id)
    expect(saying(t, text)).toEqual([['opener', 'opener', undefined]])
    expect(saying(t)).toEqual([[HIS, 'answer', undefined]])
  })

  it('the same words in a later turn, to a question he asked after the post, are an answer of their own', async () => {
    const { id } = await open({ reply: ANSWER })
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, messages: [{ id: NEXT, at: new Date().toISOString(), text: 'Say it once more?', via: 'chat', readsNothing: true } as ThreadMessage] } : t)) }, out: null }))
    await writtenByTurn({ sid: SID, row: 'row-of-the-next' }, () => store.setThreadAnswers(NODE, new Map([[NEXT, { text: ANSWER, at: new Date().toISOString(), part: true as const, sid: SID }]]), { replace: true, continued: new Set([NEXT]) } as never))
    expect(saying(await threadOf(id)).map(([on]) => on)).toEqual(['opener', NEXT])
  })

  it.each([['the line that names his question', false], ['that line, then the turn\'s end', true]] as const)('taken back out of the card it was merged into, an answer he has not read stands under what he asked, still his to read: filed by %s', async (_w, atEnd) => {
    const { id } = await open()
    await join(id)
    await summary(id, { thread: id, kind: 'answer', reqs: [((await threadOf(id)).messages[0] as Holds).req!] })
    if (atEnd) await end()
    const before = await threadOf(id)
    expect(saying(before)).toEqual([[HIS, 'summary', undefined]])
    expect(status5Of(before as never, Date.now()).thread).toBe('read')
    const other = await turn(() => store.openNodeThread(NODE, { title: 'Pots', text: 'The pots are out in the yard.', from: 'node', state: 'answered' } as never, BY, { sid: SID }))
    await store.mergeThread(NODE, id, other.id, 'human')
    await splitBack(NODE, other.id, id, 'human')
    const after = await threadOf(id)
    expect(saying(after)).toEqual(saying(before))
    expect(status5Of(after as never, Date.now()).thread).toBe('read')
  })

  it('merged into another card, the words stay once', async () => {
    const { id } = await open({ reply: ANSWER })
    await join(id)
    await end()
    const other = await turn(() => store.openNodeThread(NODE, { title: 'Pots', text: 'The pots are out in the yard.', from: 'node', state: 'answered' } as never, BY, { sid: SID }))
    await store.mergeThread(NODE, id, other.id, 'human')
    const merged = await threadOf(other.id)
    expect(saying(merged).map(([on]) => on)).toEqual([HIS])
  })
})

describe('one write by any doors in any order', () => {
  const T = 'th-00000000cf02', T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (s: number) => new Date(T0 + s * 1000).toISOString()
  const file = (t: OrgThread | null): ThreadsFile => ({ version: 1, taskId: NODE, threads: t ? [t] : [] })
  const msg = (n: number): ThreadMessage => ({ id: `tm-0000000000e${n}`, at: at(n), text: `Question ${n}`, via: 'chat', readsNothing: true } as ThreadMessage)
  /** The same draws on every run: one that fails names its seed. */
  const draws = (seed: number) => { let x = (seed * 2654435761) >>> 0 || 1; return (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n } }

  it('leaves no two records of one write with the same words, unless its line named two Requests', () => {
    switches(true)
    for (let seed = 1; seed <= 600; seed++) {
      const n = draws(seed), marks = { req: 100, thread: 2 }, count = 1 + n(3)
      let clock = 100, t: OrgThread | null = null, said: SaidLine | undefined
      const write = (change: (x: OrgThread | null) => OrgThread) => { clock += n(3); const next = change(t); const r = withRequests(file(t), file(next), { node: NODE, marks, at: at(clock), turn: { sid: SID, at: at(clock), row: 'row-1' }, ...(said ? { said: [said] } : {}) }); Object.assign(marks, r.marks); t = r.file.threads[0]!; said = undefined }
      const slot = (m: ThreadMessage) => ({ ...m, answer: { text: ANSWER, at: at(clock), part: true as const, sid: SID } })
      const his = Array.from({ length: count }, (_, i) => msg(i + 1)), early = n(2) === 0
      // The write that opens the card, with his questions on it already or not.
      write(() => ({ id: T, title: 'Trays', titled: true, state: 'answered', createdAt: at(clock), updatedAt: at(clock), messages: early ? his : [], opener: { text: ANSWER, at: at(clock), from: 'node', by: BY, sid: SID }, ...(n(2) ? { reply: ANSWER, replyAt: at(clock), reply_sid: SID, reply_by: BY } : {}) } as OrgThread))
      if (!early) write((x) => ({ ...x!, messages: his }))
      for (let k = 0; k < 2; k++) {
        if (n(2)) { said = n(2) ? { thread: T, kind: 'answer' } : undefined; write((x) => ({ ...x!, state: 'answered', reply: ANSWER, replyAt: at(clock), reply_sid: SID, reply_by: BY } as OrgThread)) }
        const some = his.filter(() => n(2))
        if (some.length) write((x) => ({ ...x!, messages: x!.messages.map((m) => (some.some((y) => y.id === m.id) ? slot(m) : m)) }))
      }
      write((x) => ({ ...x!, messages: x!.messages.map((m) => (m.id === his.at(-1)!.id ? slot(m) : m)) }))
      expect(twice(t!), `seed ${seed}`).toEqual([])
      expect(saying(t!).map(([on]) => on), `seed ${seed}`).toEqual([his.at(-1)!.id])
    }
    switches(false)
  })
})
