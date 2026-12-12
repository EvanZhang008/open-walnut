/**
 * A session's under= line to a card Walnut closed by itself as settled (src/core/org/thread-layers.ts
 * openedForBranch), on a real server and the real turn-end path (tests/helpers/reply-card-flow.ts):
 * he types, the CLI takes it, the Stop hook reads the reply, the turn ends, the card lines are written.
 *
 * 2026-12-12, a walk with threads_followup_joins on: a second piece of work of his matter, put under its
 * card by the line's under= with apart=, became a sub-card th-2d1c939a1ff9 while the matter card
 * th-5e5a9d9ddba5 (closed by the settle rule) stayed closed. The rule now, with threads_branch_keeps_parent on
 * (off: as before, tests/e2e/thread-closed-lines.test.ts):
 *   - closed by Walnut, within the day: the card opens again in the same write, the new sub-card under
 *     it, with the joins switch on (a line with apart=) and off (a plain under= line);
 *   - closed by him (acked by his own hand): it stays closed, the line refused and told as before;
 *   - closed by Walnut over a day ago: the branch stands, the card stays closed.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-under-walnut-closed-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing here: the session's lines are what is watched.
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { readThreads, writeThreadsFor, BRANCH_OPENED_PARENT_LOG } from '../../src/core/org/threads-store.js'
import { closedBy, REOPEN_WINDOW_MS } from '../../src/core/org/thread-closed-by.js'
import { branchKeepsParentNow, followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { settleNode } from '../../src/core/org/thread-settle-run.js'
import { log } from '../../src/logging/index.js'
import type { OrgThread, ThreadClosed } from '../../src/core/org/threads-model.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000c127'
/** The switches of the walk that showed it (ids only), plus the joins switch under test. */
const PROD = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'threads_one_card', 'threads_audit',
  'threads_done_has_result', 'threads_one_matter', 'threads_card_whole', 'threads_close_settled', 'threads_done_group', 'threads_modes', 'ask_threads', 'threads_card_check',
  'threads_join_later', 'threads_decision_one_card', 'threads_line_words_current', 'threads_card_full', 'threads_layers', 'threads_layers_auto', 'threads_close_motion',
  'threads_merge_lossless', 'threads_reply_is_card', 'threads_hand_quoted', 'threads_fold_by_state', 'threads_card_stream', 'threads_card_boxes', 'threads_ask_is_needs',
  'threads_ack_stays', 'threads_box_input', 'threads_feed_stable', 'threads_holding_ack', 'threads_card_reasons', 'threads_reply_said']

async function switches(joins: boolean): Promise<void> {
  await setTag(true, { ...Object.fromEntries(PROD.map((k) => [k, true])), threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_followup_joins: joins, threads_branch_keeps_parent: true })
  await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins); expect(branchKeepsParentNow()).toBe(true) }, { timeout: 5000 })
}

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let seq = 0
/** A matter card of his, answered and read, closed `closedMin` minutes ago by Walnut's settle rule or by his own Acknowledge. */
async function closedMatter(who: 'walnut' | 'him', title: string, closedMin = 5): Promise<string> {
  seq += 1
  const th = `th-c127${String(seq).padStart(8, '0')}`
  const tm = `tm-c127${String(seq).padStart(8, '0')}`
  const closed: ThreadClosed = who === 'walnut' ? { how: 'acked', at: ago(closedMin), by: 'agent', settled: 'chat' } : { how: 'acked', at: ago(closedMin), by: 'human' }
  const t: OrgThread = {
    id: th, title, titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(closedMin), by: `task:${flow.taskId}`,
    messages: [{ id: tm, at: ago(40), text: `How should the ${title.toLowerCase()} be laid out?`, via: 'chat', sid: SID, answer: { text: `In rows a spade apart (${seq}).`, at: ago(39), sid: SID }, readAt: ago(30) }],
    known: { through: tm, by: 'human', at: ago(30) }, reactedAt: ago(30), closed,
  }
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, t] }, out: null }))
  expect(closedBy(t)).toBe(who)
  return th
}

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const rows = (msg: string) => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === msg).map(([, d]) => d as Record<string, any>)

/** One turn: he asks, the CLI answers with `reply`, the turn ends and its lines are written. */
async function turn(p: string, reply: (f: string) => string) {
  await say(`And the edging for bed ${p}?`)
  const taken = await cliTakesAndAnswers()
  const f = filedUnder(taken[0])
  const done = rows('reply card lines applied').length + rows('reply card lines: refused').length
  const text = reply(f)
  await stopHook(text)
  await turnEnds(taken, text)
  await vi.waitFor(() => expect(rows('reply card lines applied').length + rows('reply card lines: refused').length).toBeGreaterThan(done), { timeout: 20_000, interval: 100 })
  await vi.waitFor(async () => expect((await thread(f)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
  return f
}

/** A second piece of work of his matter: apart= keeps it its own sub-card with the joins switch on; off, a line is under= alone (card-tag.ts). */
const subCardLine = (p: string, f: string, joins: boolean) =>
  `I will order a brick edging for it.\n<walnut-card thread="${f}" state="answered" under="${p}"${joins ? ' apart="ordering brick edging from the builder\'s yard"' : ''}/>`

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  vi.spyOn(log.task, 'info')
  setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} UNSURE: not read`).join('\n'))
  await startFlow({ sid: SID, title: 'Kitchen garden helper', project: 'Allotment' })
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('an under= line to a card Walnut closed', () => {
  for (const joins of [true, false]) {
    it(`joins ${joins ? 'on' : 'off'}: the card opens again with the new sub-card under it`, async () => {
      await switches(joins)
      const p = await closedMatter('walnut', `Raised bed ${seq + 1}`)
      const before = await thread(p)
      const since = rows(BRANCH_OPENED_PARENT_LOG).length
      const f = await turn(p, (f) => subCardLine(p, f, joins))
      const F = await thread(f)
      expect(F.branchOf?.id, 'a sub-card under the matter card').toBe(p)
      expect(F.mergedInto).toBeUndefined()
      expect(F.closed).toBeUndefined()
      const P = await thread(p)
      expect(P.closed, 'the matter card opened again').toBeUndefined()
      expect(P.state).toBe('answered')
      // The answer he read stands: only the close went.
      expect(P.messages.map((m) => m.answer?.text)).toEqual(before.messages.map((m) => m.answer?.text))
      expect(rows(BRANCH_OPENED_PARENT_LOG).slice(since)).toContainEqual(expect.objectContaining({ threadId: f, parent: p }))
      // The settle rule's next sweep (the turn end's, a start's) leaves it open while its sub-card is.
      await settleNode(flow.taskId, 'start')
      expect((await thread(p)).closed, 'still open after a settle').toBeUndefined()
    }, 120_000)

    it(`joins ${joins ? 'on' : 'off'}: a card he closed himself stays closed and the line is refused`, async () => {
      await switches(joins)
      const p = await closedMatter('him', `Raised bed ${seq + 1}`)
      const told = rows('reply card lines: refused').length
      const f = await turn(p, (f) => subCardLine(p, f, joins))
      expect((await thread(f)).branchOf, 'not put under his closed card').toBeUndefined()
      const P = await thread(p)
      expect(P.closed).toBeDefined()
      expect(closedBy(P)).toBe('him')
      const refused = rows('reply card lines: refused').slice(told).flatMap((r) => r.refused as Array<{ thread?: string; kind: string; reason: string }>)
      expect(refused.some((r) => r.thread === f && r.kind === 'under' && r.reason.includes(p)), 'its line told').toBe(true)
    }, 120_000)
  }

  it('closed by Walnut over a day ago: the branch stands and the card stays closed', async () => {
    await switches(false)
    const p = await closedMatter('walnut', `Raised bed ${seq + 1}`, Math.ceil(REOPEN_WINDOW_MS / 60_000) + 60)
    const f = await turn(p, (f) => subCardLine(p, f, false))
    expect((await thread(f)).branchOf?.id).toBe(p)
    expect((await thread(p)).closed).toBeDefined()
  }, 120_000)
})
