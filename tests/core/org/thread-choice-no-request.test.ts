/**
 * Guard: his choice on a decision is an act on the request that asked it, never a new request
 * (experiment threads_requests; the lead's rule: "ok, thanks" or a choice is an act, not a request).
 * 2026-12-09, on the walk of the new Threads screen: his click on "180 litres" settled the decision
 * AND was filed as request #61, because a click on a card sends the option's label as plain words
 * (no ask_id), and only an ask_id made a message a choice.
 *
 * The rule now lives in the one write layer (thread-requests-write.ts askNamedBy): words that are,
 * whole, the label of an open decision's choice are his choice, whichever door filed them. Each way
 * of choosing is run here through the store, on both backends: a click on a choice (its label, the
 * Follow up's way), words he typed that name it, an agent's answer in his place, and an answer that
 * names the decision by its id. A question of his on the same card is still a request.
 *
 * The doors are found from the source: every call in src/ that files his message on a thread is in
 * DOORS with the way it files it. A new door fails here until its way is named and run below.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { blankComments } from '../../helpers/source-literals'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-choice-no-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { FileMessageInput, OrgThread } from '../../../src/core/org/threads-model.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'

let NODE = 'node-choice'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const ASK_ID = 'ak-0000000061'

/** The ways his choice reaches a thread, each as its door files it (DOORS below names the doors). */
const WAYS: Record<string, (t: OrgThread) => Omit<FileMessageInput, 'threadId'>> = {
  // A click on a choice on his card: the label, sent as his Follow up (thread-card-answer.tsx useThreadChoice).
  'a click on a choice': () => ({ text: '180 litres', via: 'follow-up', at: ago(5) }),
  // Words he typed in the chat that are the label (case and spaces aside).
  'typed words that name it': () => ({ text: '  180 LITRES ', via: 'chat', at: ago(5) }),
  // An agent's answer in his place, filed on his card (thread-reply.ts replyOnThread, by a session).
  'an agent choosing in his place': () => ({ text: '180 litres', via: 'follow-up', at: ago(5), delivery: { state: 'pending', at: ago(5), via: 'node-lead', by: 'node-lead' } }),
  // His answer on the card of a task below, naming the decision by its id (POST with ask_id).
  'an answer naming the decision': () => ({ text: 'The smaller one, by the shed', via: 'follow-up', at: ago(5), answers: { ask_id: ASK_ID } } as never),
  // A click on a choice whose label reads as a plain reaction ("Yes", "OK", "Done"), on a Yes/No decision (OPTIONS_OF).
  'a click on "Yes", which reads as a plain reaction': () => ({ text: 'Yes', via: 'follow-up', at: ago(5) }),
  // The decision card's own field on the new Threads screen: its box naming the decision reply (round 3, N2), his own words.
  'his words in the decision card\'s own field': (t) => ({ text: 'The smaller one, by the shed', via: 'follow-up', at: ago(5), re: t.messages[0]!.id, reReplies: ['A1'] }),
}
/**
 * Words typed in a box of the old card (`re`, no decision reply named), kept or refused: a question
 * on that box, never a choice, on both layers (round 4, D1). The old layer keeps the thread waiting
 * on him with its options (threads-model.ts fileMessage keepsDecision), so the request layer keeps
 * the decision open too; only the decision's own field answers it (the last row of WAYS).
 */
const BOX_QUESTIONS: Record<string, (t: OrgThread) => Omit<FileMessageInput, 'threadId'>> = {
  // The label typed in the box of the request that holds the decision (his card's box kept).
  'the label typed in its own request\'s box': (t) => ({ text: '180 litres', via: 'follow-up', at: ago(5), re: t.messages[0]!.id }),
  // The same box, refused: filed late (a drained send after the node wrote again), so `re` is dropped.
  'the label typed in a box, filed late': (t) => ({ text: '180 litres', via: 'follow-up', at: ago(5), re: t.messages[0]!.id, filedLate: { nodeTurnEnd: ago(2) } }),
  // The same box, refused: box input off for this send.
  'the label typed in a box with box input off': (t) => ({ text: '180 litres', via: 'follow-up', at: ago(5), re: t.messages[0]!.id, boxOff: true }),
  // A box the thread does not hold (an entry moved away since his card drew it).
  'the label typed in a box the thread no longer holds': () => ({ text: '180 litres', via: 'follow-up', at: ago(5), re: 'tm-00000000aa' }),
}

/** The decision's choices for a way that needs other ones than the water butt's sizes. */
const OPTIONS_OF: Partial<Record<keyof typeof WAYS, string[]>> = { 'a click on "Yes", which reads as a plain reaction': ['Yes', 'No'] }

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-choice-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })

  /** His question, then the node's decision on it (180 or 250 litres), as the node's write stores it. */
  async function asked(labels = ['180 litres', '250 litres']): Promise<OrgThread> {
    const q = await store.fileThreadMessage(NODE, { text: 'Which water butt for the greenhouse?', via: 'chat', at: ago(30) })
    await store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === q.thread.id ? { ...t, state: 'needs', ask: 'Which size of water butt?', askId: ASK_ID, needsAt: ago(20), reply: 'The roof fills 180 litres in a week of rain.', options: labels.map((label, i) => ({ id: `o${i + 1}`, label, ...(i === 0 ? { recommended: true } : {}) })) } as OrgThread : t)) },
      out: null,
    }))
    const t = await read(q.thread.id)
    expect(requestsOf(t).map((r) => [r.no, r.status, r.replies.map((x) => x.kind)])).toEqual([[1, 'needs', ['ask']]])
    return t
  }

  it.each(Object.keys(WAYS))('%s: settles the decision and files no request', async (way) => {
    const t = await asked(OPTIONS_OF[way])
    await store.fileThreadMessage(NODE, { ...WAYS[way]!(t), threadId: t.id })
    const after = await read(t.id)
    const reqs = requestsOf(after)
    expect(reqs.map((r) => r.no), 'no new request').toEqual([1])
    // Words of his own are kept as his reply on the decision; a choice, his or one made in his place, as the choice.
    expect(reqs[0]!.replies[0]!.acted?.how).toBe(WAYS[way]!(t).text === 'The smaller one, by the shed' ? 'reply' : 'choice')
    expect(reqs[0]!.status).toBe('working')
    expect(after.messages[after.messages.length - 1]).toMatchObject({ reactsTo: { req: 1 } })
    expect(after.messages[after.messages.length - 1]!.req).toBeUndefined()
    // The old layer agrees: the thread waits on him no more, its options gone.
    expect(after.state, 'old layer').toBe('working')
    expect(after.options, 'old layer').toBeUndefined()
  })

  it.each(Object.keys(BOX_QUESTIONS))('%s: a question on that box, the decision still waiting on both layers', async (way) => {
    const t = await asked()
    await store.fileThreadMessage(NODE, { ...BOX_QUESTIONS[way]!(t), threadId: t.id })
    const after = await read(t.id)
    expect(requestsOf(after)[0]!.replies.find((x) => x.kind === 'ask')!.acted?.how, 'request layer').not.toBe('choice')
    expect(requestsOf(after)[0]!.status, 'request layer').toBe('needs')
    expect(after.messages[after.messages.length - 1]!.reactsTo, 'no choice').toBeUndefined()
    expect(after.state, 'old layer').toBe('needs')
    expect(after.options?.map((o) => o.label), 'old layer').toEqual(['180 litres', '250 litres'])
  })

  it('a question of his on the same card is a request of its own', async () => {
    const t = await asked()
    await store.fileThreadMessage(NODE, { text: 'Is 180 litres enough for August?', via: 'chat', at: ago(5), threadId: t.id })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.map((r) => [r.no, r.status])).toEqual([[1, expect.any(String)], [2, 'working']])
    expect(reqs[0]!.replies[0]!.acted?.how).not.toBe('choice')
  })

  it('the label of a choice again once he answered the decision is a request: the node reads it', async () => {
    const t = await asked()
    await store.fileThreadMessage(NODE, { ...WAYS['a click on a choice']!(t), threadId: t.id })
    // His first answer took the decision (the thread waits on him no more): he changed his mind.
    await store.fileThreadMessage(NODE, { text: '250 litres', via: 'chat', at: ago(1), threadId: t.id })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.map((r) => r.no)).toEqual([1, 2])
    expect(reqs[0]!.replies[0]!.acted?.how).toBe('choice')
  })

  it('the label of a choice he wrote before the decision was asked is his request', async () => {
    const q = await store.fileThreadMessage(NODE, { text: '180 litres', via: 'chat', at: ago(40) })
    expect(requestsOf(await read(q.thread.id)).map((r) => r.no)).toEqual([1])
  })
})

/**
 * Every call in src/ that files his message on a thread, and the way of choosing it carries (a key of
 * WAYS, all run above), or why it carries none. All of them write through fileThreadMessage, whose
 * one write layer reads the choice; a new door fails until it is named here.
 */
const DOORS: Record<string, string> = {
  'src/web/routes/org-threads-v1.ts replyOnThread(': 'an answer naming the decision',
  'src/web/routes/org-threads-v1.ts fileThreadMessage(': 'a click on a choice',
  'src/core/org/thread-reply.ts fileThreadMessage(': 'an agent choosing in his place',
  'src/core/org/thread-follow.ts fileThreadMessage(': 'a click on a choice',
  'src/core/org/thread-capture.ts fileThreadMessage(': 'typed words that name it',
  'src/core/org/thread-capture.ts replyOnThread(': 'typed words that name it',
  'src/core/org/threads-store.ts fileThreadMessage(': 'a click on a choice',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts')) out.push(p.split(path.sep).join('/'))
  }
  return out
}

describe('every door that files his words on a thread is named', () => {
  it('is in DOORS with a way of choosing run above', () => {
    const found = new Set<string>()
    for (const f of walk('src')) {
      const code = blankComments(fs.readFileSync(f, 'utf8'))
      for (const m of code.matchAll(/(?<!function\s)\b(fileThreadMessage|replyOnThread)\(/g)) found.add(`${f} ${m[1]}(`)
    }
    expect([...found].sort(), 'a new door files his words: name the way a choice reaches it in DOORS and WAYS').toEqual(Object.keys(DOORS).sort())
    for (const way of Object.values(DOORS)) expect(Object.keys(WAYS)).toContain(way)
  })
})
