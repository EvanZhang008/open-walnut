/**
 * A line aimed at a closed thread, by who closed it (src/core/org/thread-closed-by.ts), on a real
 * server and the real turn-end path (tests/helpers/reply-card-flow.ts): he types, the CLI takes it,
 * the Stop hook reads the reply, the turn ends, and the node's own ops reach the routes.
 *
 * Every card line kind (src/lib/card-tag.ts: each state and each attribute that is a kind; the
 * opening line; the thread_update and thread_create doors) x {closed by Walnut's settle, closed by
 * him, closed by a session} x threads_followup_joins on and off, with the production switches:
 *   - closed by Walnut: the thread opens again and holds what the line said (a join or a branch of
 *     his follow-up, a state line's words, a decision with its question and options); his follow-up
 *     never becomes a top-level card of its own;
 *   - closed by him or by a session: it stays closed, and the session is told (the Stop check's
 *     block, a refusal after the turn told once, or the op's own error); his follow-up stays a card;
 *   - nothing is stored nowhere: every line is written, or told.
 * A new kind in card-tag.ts fails the first test until it has a case here.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-closed-lines-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing here: the session's lines are what is watched.
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { CARD_ATTRIBUTES, CARD_STATES, SAID_STATE } from '../../src/lib/card-tag.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { closedBy, type ClosedBy } from '../../src/core/org/thread-closed-by.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import type { OrgThread, ThreadClosed } from '../../src/core/org/threads-model.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000c105'
/** The switches production ran with when the loss was seen (ids only), plus the joins switch under test. */
const PROD = ['task_threads', 'threads_sqlite', 'threads_pop_up', 'letters_as_threads', 'top_thread', 'reply_thread_line', 'threads_one_card', 'threads_audit',
  'threads_done_has_result', 'threads_one_matter', 'threads_card_whole', 'threads_close_settled', 'threads_done_group', 'threads_modes', 'ask_threads', 'threads_card_check',
  'threads_join_later', 'threads_decision_one_card', 'threads_line_words_current', 'threads_card_full', 'threads_layers', 'threads_layers_auto', 'threads_close_motion',
  'threads_merge_lossless', 'threads_reply_is_card', 'threads_hand_quoted', 'threads_fold_by_state', 'threads_card_stream', 'threads_card_boxes', 'threads_ask_is_needs',
  'threads_ack_stays', 'threads_box_input', 'threads_feed_stable', 'threads_holding_ack', 'threads_card_reasons', 'threads_reply_said']

async function switches(joins: boolean): Promise<void> {
  await setTag(true, { ...Object.fromEntries(PROD.map((k) => [k, true])), threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_followup_joins: joins })
  await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins) }, { timeout: 5000 })
}

const CLOSERS = ['walnut', 'him', 'session'] as const satisfies readonly ClosedBy[]
type Closer = typeof CLOSERS[number]
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const closeOf = (who: Closer): ThreadClosed => who === 'walnut' ? { how: 'acked', at: ago(5), by: 'agent', settled: 'chat' }
  : who === 'him' ? { how: 'acked', at: ago(5), by: 'human' }
  : { how: 'dropped', at: ago(5), by: `task:${flow.taskId}` }

let seq = 0
/** A thread of his, answered and read a while ago, closed by `who`. */
async function closedThread(who: Closer, title: string): Promise<string> {
  seq += 1
  const id = `th-c105${String(seq).padStart(8, '0')}`
  const t: OrgThread = {
    id, title, titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(5), by: `task:${flow.taskId}`,
    messages: [{ id: `tm-c105${String(seq).padStart(8, '0')}`, at: ago(40), text: `How should the ${title.toLowerCase()} be planted?`, via: 'chat', sid: SID, answer: { text: `In rows a spade apart (${seq}).`, at: ago(39), sid: SID } }],
    closed: closeOf(who),
  }
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, t] }, out: null }))
  expect(closedBy(t)).toBe(who)
  return id
}

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID })
const rows = (msg: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === msg && (d as { sessionId?: string }).sessionId === SID).map(([, d]) => d as Record<string, any>)
/** Refusals told after a turn's end (reply-card-told.ts tellRefusals), each `now` once. */
const toldNow = (since: number, thread: string) => rows('reply card lines: refused').slice(since).flatMap((r) => (r.refused as Array<{ thread?: string; kind: string; told: string }>)).filter((r) => r.thread === thread && r.told === 'now')

/** His follow-up's own line, placing it as its own card when the case's line is for the closed thread. */
const own = (f: string) => `Garlic goes in next month.\n<walnut-card thread="${f}" state="answered" title="Garlic" apart="garlic is another crop, planted another month"/>`

/**
 * One case per kind: the reply (or the op) aimed at closed thread `p` in the turn that answered his
 * follow-up `f`. `follow`: the line is his follow-up's own (it names `p` as where it goes).
 */
interface Case { follow?: true; reply?: (p: string, f: string, joins: boolean) => string; door?: (p: string) => Promise<{ ok: boolean; message?: string; result?: { outcome?: string } }>; aims?: (joins: boolean) => boolean }
const CASES: Record<string, Case> = {
  working: { reply: (p, f) => `${own(f)}\nI am sowing a test row of ${p} seed to see what comes up.\n<walnut-card thread="${p}" state="working"/>` },
  waiting: { reply: (p, f) => `${own(f)}\nI wrote to the seed shop and wait for their answer.\n<walnut-card thread="${p}" state="waiting"/>` },
  answered: { reply: (p, f) => `${own(f)}\nThe soil test came back: the bed needs lime before sowing.\n<walnut-card thread="${p}" state="answered"/>` },
  done: { reply: (p, f) => `${own(f)}\n<walnut-card thread="${p}" state="done"/>` },
  needs: { reply: (p, f) => `${own(f)}\nThe shop has two seed mixes left.\n<walnut-card thread="${p}" state="needs" ask="Which seed mix for the bed?" options="Early mix;Late mix" kind="user_own" why="his own garden and his own choice of crop"/>` },
  [SAID_STATE]: { reply: (p, f) => `${own(f)}\nThe first shoots are up in the test row.\n<walnut-card thread="${p}" state="update"/>` },
  merge: { follow: true, reply: (p, f) => `A bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${f}" merge="${p}"/>` },
  under: { follow: true, reply: (p, f) => `A bucket of sand per metre keeps the roots straight.\n<walnut-card thread="${f}" state="answered" under="${p}"/>` },
  // With the joins switch off a line is under= or apart=, never both (card-tag.ts): apart then names no thread, so it aims at none.
  apart: {
    follow: true, aims: (joins) => joins,
    reply: (p, f, joins) => `I will order a mesh frame for it.\n<walnut-card thread="${f}" state="answered" ${joins ? `under="${p}" ` : 'title="Mesh frame" '}apart="ordering a mesh frame from the hardware shop"/>`,
  },
  // Not a kind of its own: his decision asked on his follow-up, hung under the closed thread (the decision a refused under= lost, 2026-12-11).
  needs_under: { follow: true, reply: (p, f) => `Both mixes grow well there.\n<walnut-card thread="${f}" state="needs" under="${p}" ask="Which seed mix for the bed?" options="Early mix;Late mix" kind="user_own" why="his own garden and his own choice of crop"/>` },
  continues: { reply: (p, f) => `${own(f)}\nMore on that: water the rows weekly.\n<walnut-card thread="${p}" state="answered" continues="#1"/>` },
  replaces: { reply: (p, f) => `${own(f)}\nA correction: the rows go two spades apart, not one.\n<walnut-card thread="${p}" state="answered" replaces="#1"/>` },
  open: { reply: (p, f) => `${own(f)}\n<walnut-card open="${p}"/>\nThe seed shop answered: the stock is back next week.\n<walnut-card thread="${p}" state="answered"/>` },
  thread_update: { door: async (p) => asSession('thread_update', { id: p, state: 'working', reply: 'Sowing a test row to see what comes up.' }) as Promise<{ ok: boolean; message?: string; result?: { outcome?: string } }> },
  thread_create: { door: async (p) => asSession('thread_create', { title: 'Seed shop order', text: 'The seed shop wrote that the order is ready.', from: 'mail', state: 'answered', reply: 'The order is ready to collect at the shop.', branch_of: p }) as Promise<{ ok: boolean; message?: string; result?: { outcome?: string } }> },
}
/** The attributes that only ride on a kind above (a title, words, a decision's parts): no case of their own. */
const RIDES_ON_A_KIND = ['thread', 'state', 'title', 'summary', 'seen', 'ask', 'options', 'kind', 'why', 'since', 'decision', 'words', 'latest']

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

describe('a line aimed at a closed thread', () => {
  it('every kind card-tag.ts knows has a case', () => {
    for (const s of [...CARD_STATES, SAID_STATE]) expect(CASES, `state ${s}`).toHaveProperty(s)
    const kinds = CARD_ATTRIBUTES.filter((a) => !RIDES_ON_A_KIND.includes(a))
    for (const a of kinds) expect(CASES, `attribute ${a}`).toHaveProperty(a)
    expect([...kinds, ...RIDES_ON_A_KIND].sort()).toEqual([...CARD_ATTRIBUTES].sort())
  })

  for (const joins of [true, false]) {
    for (const who of CLOSERS) {
      it(`joins ${joins ? 'on' : 'off'}, closed by ${who}: reopened or told, never lost`, async () => {
        await switches(joins)
        for (const [kind, c] of Object.entries(CASES)) {
          const label = `${kind}, joins ${joins}, closed by ${who}`
          const p = await closedThread(who, `Bed ${seq + 1}`)
          await say(`And what about the bed for ${kind}?`)
          const taken = await cliTakesAndAnswers()
          const f = filedUnder(taken[0])
          const his = (await thread(f)).messages[0]!.id
          const done = rows('reply card lines applied').length
          const told = rows('reply card lines: refused').length
          const op = c.door ? await c.door(p) : undefined
          const reply = c.reply ? c.reply(p, f, joins) : own(f)
          const stop = await stopHook(reply)
          await turnEnds(taken, reply)
          // The turn's lines are written (a row of what was applied, or of what was refused when none could be read).
          await vi.waitFor(() => expect(rows('reply card lines applied').length + rows('reply card lines: refused').length, label).toBeGreaterThan(done + told), { timeout: 20_000, interval: 100 })
          await vi.waitFor(async () => expect((await thread(f)).forNow, label).toBeUndefined(), { timeout: 20_000, interval: 200 })
          const P = await thread(p)
          const F = await thread(f)
          // His follow-up is never lost: on a card, its own or the one it joined.
          const home = F.mergedInto ? await thread(F.mergedInto.id) : F
          expect(home.closed, `${label}: his follow-up's card`).toBeUndefined()
          expect(home.messages.map((m) => m.id), label).toContain(his)
          // Told at most once after the turn, for each line.
          for (const id of [p, f]) {
            const now = toldNow(told, id)
            expect(new Set(now.map((r) => r.kind)).size, `${label}: ${id} told once`).toBe(now.length)
          }
          // A decision always carries its question and options, wherever it hangs.
          const decision = kind === 'needs_under' ? F : kind === 'needs' && who === 'walnut' ? P : null
          if (decision) {
            expect(decision.state, label).toBe('needs')
            expect(decision.ask, label).toBe('Which seed mix for the bed?')
            expect(decision.options?.map((o) => o.label), label).toEqual(['Early mix', 'Late mix'])
          }
          if (c.aims && !c.aims(joins)) {
            // A line that names no closed thread: it stays as it was, and his follow-up is its own card.
            expect(P.closed, label).toBeDefined()
            expect(F.mergedInto ?? F.branchOf, label).toBeUndefined()
            continue
          }
          if (who === 'walnut') {
            if (kind === 'done') { expect(P.closed, label).toBeDefined(); continue }
            expect(P.closed, `${label}: opened again`).toBeUndefined()
            if (op) expect(op.ok, `${label}: ${op.message}`).toBe(true)
            if (c.follow) {
              if (kind === 'needs_under') expect(F.branchOf?.id, label).toBe(p)
              // Never a top-level card of its own: joined into it, or hung under it.
              if (F.mergedInto) expect(F.mergedInto.id, label).toBe(p)
              else expect(F.branchOf?.id, label).toBe(p)
              if (kind === 'apart') expect(F.branchOf?.id, label).toBe(p)
              if (kind === 'under' && joins) expect(F.mergedInto?.id, label).toBe(p)
            }
            if (kind === 'needs') {
              expect(P.state, label).toBe('needs')
              expect(P.ask, label).toBe('Which seed mix for the bed?')
              expect(P.options?.map((o) => o.label), label).toEqual(['Early mix', 'Late mix'])
            }
            if (kind === 'thread_create') {
              const made = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Seed shop order' && t.branchOf?.id === p && !t.closed)
              expect(made, label).toBeDefined()
            }
            if (!c.follow && !c.door && kind !== 'needs') expect(`${P.reply ?? ''} ${P.latest ?? ''} ${P.messages.map((m) => m.answer?.text ?? '').join(' ')}`, `${label}: its words on the card`).toMatch(/test row|seed shop|lime|first shoots|weekly|two spades|stock is back/)
          } else {
            expect(P.closed, `${label}: stays closed`).toBeDefined()
            expect(closedBy(P), label).toBe(who)
            if (kind === 'done') continue
            // The op's own answer says it, once: refused as closed, or (thread_update, as before) its words kept on the closed card with the outcome naming the close.
            if (op) {
              if (op.ok) { expect(op.result?.outcome ?? '', label).toMatch(/: closed \(/); expect(P.reply ?? '', label).toContain('test row') } else expect(op.message ?? '', label).toMatch(/closed/i)
              continue
            }
            if (kind === 'thread_update' || kind === 'thread_create') continue
            // Told: the Stop check's block names it, or a refusal after the turn does.
            const said = (stop.reason ?? '').includes(p) || toldNow(told, c.follow ? f : p).length > 0 || toldNow(told, p).length > 0
            expect(said, `${label}: told (stop: ${stop.reason ?? 'none'})`).toBe(true)
            if (c.follow) expect(F.mergedInto, `${label}: his follow-up stays its own card`).toBeUndefined()
          }
        }
      }, 600_000)
    }
  }
})
