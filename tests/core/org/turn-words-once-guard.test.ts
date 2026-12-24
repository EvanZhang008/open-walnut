/**
 * Class guard: every message of one agent turn keeps its words on the card, each exactly once, whatever line the
 * thread ends on and however its first message reached it (src/core/org/reply-card.ts applyReplyCards through the
 * real store; reply-card-merged.ts withCarriers).
 *
 * 2026-12-24: a turn's first message held interim words that a merge line gave the thread, its second the answer above
 * the thread's decision or close line. The line was written with the answer alone and his question was answered with
 * both, so the answer stood in two replies, and the session was told its interim words were filed nowhere. With no
 * merge the same came of a decision stored while its reply was held (thread-requests-replies.ts `waits`).
 * Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-words-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js' // loaded first: it hands the experiments its own reader when it loads
import { CARD_STATES, readCardTags, SAID_STATE } from '../../../src/lib/card-tag.js'
import type { Task } from '../../../src/core/types.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'

const INTERIM = 'Looking into it now.'
// It says what his pick starts, as a decision must (ask-choice.ts).
const ANSWER = 'Sow the leeks after the last frost, about two weeks in. Once you pick the bed, I sow them there.'
const QUESTION = 'When should the leeks be sown? Please join it with the bed question.'
const tag = (attrs: string) => `<walnut-card ${attrs}/>`
const endLine = (id: string, state: string) => tag(state === 'needs'
  ? `thread="${id}" state="needs" ask="Open bed or cold frame for the leeks?" options="Cold frame (recommended); Open bed" user_kind="user_own" user_kind_why="He picks the bed himself"`
  : `thread="${id}" state="${state}"`)

/** How the first message's words reach the thread `h` (`x`: his question's own thread, joined into it). */
// `last`: a line the second message adds: the merge made by the line itself, on his words, at the turn's end.
// `early`: the second message was held and its decision stored before the turn ended (reply-held-decision.ts).
const FIRST: Record<string, { joins?: true; last?: (h: string, x: string) => string; early?: true; msg: (h: string, x: string) => string }> = {
  'a merge line in the open words': { joins: true, msg: (h, x) => `${tag(`open="${h}"`)}\n${INTERIM}\n${tag(`thread="${x}" merge="${h}"`)}` },
  'a merge line under plain words': { joins: true, msg: (h, x) => `${INTERIM}\n\n${tag(`thread="${x}" merge="${h}"`)}` },
  'the thread opened, no line': { msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}` },
  'the thread\'s own working line': { msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}\n${tag(`thread="${h}" state="working"`)}` },
  'his thread\'s own answered line, joined by a later line': { joins: true, msg: (_h, x) => `${INTERIM}\n\n${tag(`thread="${x}" state="answered"`)}`, last: (h, x) => `\n${tag(`thread="${x}" merge="${h}" words="join it with the bed question"`)}` },
  'the thread opened, no line, the second message held': { early: true, msg: (h) => `${tag(`open="${h}"`)}\n${INTERIM}` },
}

let n = 0
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

async function turn(first: (typeof FIRST)[string], state: string, said: boolean) {
  setReplySaid(said)
  setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true, threads_reply_said: said } }))
  const node = `garden-${++n}`
  const by = `task:${node}` as const
  const task = { id: node, title: 'Kitchen garden', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as unknown as Task
  let h: string
  let x = ''
  if (first.joins) {
    const old = await store.fileThreadMessage(node, { text: 'How deep should the bed be dug?', via: 'chat', at: iso(60) })
    await store.setThreadAnswers(node, new Map([[old.message.id, { text: 'Dig it a spade deep.', at: iso(59) }]]))
    h = old.thread.id
    x = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
    expect(x).not.toBe(h)
    if (!first.last) await store.mergeThread(node, x, h, by)
  } else h = (await store.fileThreadMessage(node, { text: QUESTION, via: 'chat', at: iso(5) })).thread.id
  const second = `${tag(`open="${h}"`)}\n${ANSWER}\n${endLine(h, state)}${first.last?.(h, x) ?? ''}`
  if (first.early && state === 'needs') await store.patchThread(node, h, needsPatch((await store.readThreads(node)).threads.find((y) => y.id === h)!, readCardTags(second, cardReadNow(true)).cards[0]!), by, { sid: `sid-${node}` })
  const out = await applyReplyCards({ task, sessionId: `sid-${node}`, reply: second, replies: [first.msg(h, x), second], endedAt: iso(0), turn: { after: iso(30), upTo: iso(0) } })
  const file = await store.readThreads(node)
  const t = file.threads.find((y) => y.id === h)!
  const req = requestsOf(t).find((r) => r.no === (t.messages.find((m) => m.text === QUESTION) as { req?: number }).req)!
  return { t, req, out, all: file.threads.flatMap((y) => requestsOf(y).flatMap((r) => r.replies)) }
}

beforeEach(async () => {
  _resetThreadsBackendForTesting(false)
  for (const set of [setReplyTag, setOneMatter, setReplyIsCard, setCardStream, setThreadsRequests]) set(true)
})
afterAll(async () => {
  for (const set of [setReplyTag, setOneMatter, setReplyIsCard, setCardStream, setThreadsRequests, setReplySaid]) set(false)
  _resetThreadsBackendForTesting(undefined)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['on', true], ['off', false]] as const)('a turn of two messages, threads_reply_said %s', (_, said) => {
  const states = [...CARD_STATES, ...(said ? [SAID_STATE] : [])]
  it.each(Object.keys(FIRST).flatMap((how) => states.map((state) => [how, state] as const)))('interim words by %s, then the answer above a %s line: each message\'s words once', async (how, state) => {
    const { t, req, out, all } = await turn(FIRST[how]!, state, said)
    const shape = JSON.stringify(all.map((r) => [r.name, r.kind, r.from, r.text]))
    for (const words of [INTERIM, ANSWER]) {
      expect(req.replies.map((r) => r.text.split(words).length - 1).reduce((a, b) => a + b, 0), `"${words}" once on his request, got ${shape}`).toBe(1)
      expect(all.filter((r) => r.text.includes(words)), `"${words}" once on the node, got ${shape}`).toHaveLength(1)
    }
    // Nothing the turn's words are on is told as filed nowhere.
    expect(JSON.stringify(out.refused)).not.toContain('one line per thread')
    if (state !== 'needs') return
    expect(t).toMatchObject({ state: 'needs', ask: 'Open bed or cold frame for the leeks?' })
    expect(t.options?.map((o) => o.label)).toEqual(['Cold frame', 'Open bed'])
    expect(req.replies.filter((r) => r.kind === 'ask').map((r) => [r.ask, r.options])).toEqual([['Open bed or cold frame for the leeks?', ['Cold frame', 'Open bed']]])
  })
})
