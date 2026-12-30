/**
 * A card that asks him and a card with a message of his become one, whichever way it is asked: the first call is refused and names the
 * one that goes; the decision waits on in its own Request, his message stays in its own, and what he writes next under it ends no decision
 * (but for the known gap named below).
 * Through the store's own writes, on both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-asking-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { requestGroups } from '../../../src/core/org/request-groups.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { beforeMerge } from '../../../src/core/org/thread-merge-left.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
let clock = Date.parse('2026-12-20T08:00:00.000Z')
const tick = () => vi.setSystemTime(clock += 60_000), iso = () => new Date().toISOString()
const LATER = ['his message came after the question', 'his message came before it'] as const, WAYS = ['the asking card is merged', 'the other card is merged'] as const
const OTHER = ['answered and unread', 'read', 'not answered yet', 'at work'] as const

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, db) => {
  beforeAll(async () => {
    _resetThreadsBackendForTesting(db)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  /** The two cards on a node of their own: `A` asks him, `B` holds the message HIS-B. */
  async function pair(other: typeof OTHER[number], later: typeof LATER[number]) {
    const node = (await addTask({ title: `Plot ${clock}`, category: 'Garden', project: 'Plot' } as Any)).task.id, by = `task:${node}` as Any, sid = `s-${node}`
    await updateTaskRaw(node, () => ({ threads_on: true, session_id: sid, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
    const patch = (id: string, p: Any) => { tick(); return store.patchThread(node, id, p, by, { sid, host: '__local__' } as Any, { author: true } as Any) }
    const his = async (w: string) => { tick(); return (await store.fileThreadMessage(node, { text: `HIS-${w}`, via: 'chat', at: iso(), sid } as Any) as Any).thread.id as string }
    let A = '', B = ''
    const asks = async () => { A = await his('A'); await patch(A, { title: 'Which wood', state: 'needs', ask: 'Which wood?', options: [{ label: 'Ash' }, { label: 'Oak' }], reply: 'WORDS-A', user_kind: 'user_own', user_kind_why: 'It is his garden' }) }
    const has = async () => {
      B = await his('B')
      if (other !== 'not answered yet') await patch(B, { title: 'The fence', state: other === 'at work' ? 'working' : 'answered', reply: 'WORDS-B' })
      if (other === 'read') { tick(); await store.patchThread(node, B, { ack: true } as Any, 'human') }
    }
    if (later === LATER[0]) { await asks(); await has() } else { await has(); await asks() }
    const threads = async () => JSON.parse(JSON.stringify((await store.readThreads(node)).threads)) as Any[]
    return { node, by, A, B, threads }
  }
  /** One write of the merge, as the route makes it: Walnut picks which card stays. */
  const write = async (p: { node: string; by: Any }, id: string, into: string, sameDecision = false) => {
    tick()
    const opts = sameDecision ? { sameDecision } : {}, w = await beforeMerge({ writer: p.node, id, into, by: p.by, left: 'none', opts } as Any) as Any
    await store.mergeThread(p.node, w.from.id, w.into ?? into, p.by, opts as Any)
    return (w.into ?? into) as string
  }
  /** Asked either way it is refused once, and the refusal names the call that goes. */
  const merge = async (p: { node: string; by: Any; A: string; B: string }, way: typeof WAYS[number]) => {
    const refused = await write(p, ...(way === WAYS[0] ? [p.A, p.B] as const : [p.B, p.A] as const)).then(() => '', (err) => (err as Error).message)
    const call = JSON.parse(/thread_update (\{.*\})\.$/.exec(refused)![1]!)
    expect(call).toMatchObject({ id: p.B, merge_into: p.A, decision: 'same' })
    return write(p, call.id, call.merge_into, true)
  }
  /** Each reply of these cards, and how it stands to him. */
  const stands = (threads: Any[]) => Object.fromEntries(threads.filter((t) => !t.mergedInto).flatMap((t) => {
    const m = status5Of(t, Date.now()).messages as Any
    return t.messages.flatMap((x: Any) => validReplies(x.replies).filter((r) => /^WORDS|\?$/.test(r.text) || r.kind === 'ask').map((r) => [r.id, m[r.id!] ?? m[r.name]]))
  }))
  const asking = (t: Any) => t.messages.flatMap((x: Any) => validReplies(x.replies)).filter((r: Any) => r.kind === 'ask' && !r.acted).map((r: Any) => r.ask)
  const requests = (t: Any) => requestGroups(t).map((g) => g.ids.map((id) => t.messages.find((m: Any) => m.id === id).text).filter((x: string) => /^HIS/.test(x))).filter((x) => x.length)

  const cases = OTHER.flatMap((other) => LATER.flatMap((later) => WAYS.map((way) => [other, later, way] as const)))
  const made = async (other: typeof OTHER[number], later: typeof LATER[number], way: typeof WAYS[number]) => {
    const p = await pair(other, later), was = stands(await p.threads()), kept = await merge(p, way)
    const card = async () => (await p.threads()).find((t) => t.id === kept)!
    const writes = async (more: Any) => { tick(); await store.fileThreadMessage(p.node, { via: 'follow-up', threadId: kept, at: iso(), ...more } as Any) }
    return { p, was, kept, card, writes }
  }
  it.each(cases)('his message %s, %s; %s: the asking card stays and asks, each reply stands to him as it did, his pick ends it', async (other, later, way) => {
    const { p, was, kept, card, writes } = await made(other, later, way), t = await card()
    expect(kept).toBe(p.A)
    expect(t.messages.map((m: Any) => m.text)).toEqual(expect.arrayContaining(['HIS-A', 'HIS-B']))
    expect(asking(t)).toEqual(['Which wood?'])
    expect(stands([t])).toEqual(was)
    const ask = t.messages.flatMap((x: Any) => validReplies(x.replies)).find((r: Any) => r.kind === 'ask') as Any
    await writes({ text: 'Ash', press: { ask: ask.askId, pick: 'Ash', drewTo: iso() } })
    expect(asking(await card())).toEqual([])
  })

  /** Two messages of his nobody answered between are read as one Request, on whichever cards he wrote them. */
  const gap = (other: string, later: string) => other === 'not answered yet' && later === LATER[1]
  const apart = async (...c: typeof cases[number]) => {
    const { card, writes } = await made(...c), t = await card()
    expect(requests(t).sort()).toEqual([['HIS-A'], ['HIS-B']])
    await writes({ text: 'HIS-next', re: t.messages.find((m: Any) => m.text === 'HIS-B').id, drewTo: iso() })
    expect(asking(await card())).toEqual(['Which wood?'])
  }
  it.each(cases.filter(([o, l]) => !gap(o, l)))('his message %s, %s; %s: a Request of its own, and what he writes on under it ends no decision', apart)
  // `it.fails` turns red the day each message keeps its own Request through a merge: then these are cases like the others.
  it.fails.each(cases.filter(([o, l]) => gap(o, l)))('KNOWN GAP, his message %s, %s; %s: it is one Request with the question, and what he writes on under it ends the decision', apart)

  it('taken back, both cards are as they were', async () => {
    const p = await pair('not answered yet', LATER[1]), was = stands(await p.threads()), kept = await merge(p, WAYS[1])
    tick()
    await splitBack(p.node, kept, p.B, 'human')
    const back = (await p.threads()).filter((t) => !t.closed)
    expect(back.map((t) => [t.id, t.messages.map((m: Any) => m.text)]).sort()).toEqual([[p.A, ['HIS-A']], [p.B, ['HIS-B']]].sort())
    expect(stands(back)).toEqual(was)
    expect(asking(back.find((t) => t.id === p.A))).toEqual(['Which wood?'])
  })
})
