/**
 * Organize, "Bring stale cards up to date": the request to an agent goes out ONCE
 * (src/core/org/organize/stale.action.ts, its record in stale-record.ts). The four ways it used to
 * go out twice, each on a real threads store and the real record store, with the send itself and the
 * session lookup replaced:
 *
 *   (a) two nodes whose piles overlap (a press on a node, then on a node below it): a card is asked
 *       once, and only a card not asked yet goes out;
 *   (b) a restart between the send and the retry: the record is on disk before the first request
 *       leaves, so the same run id after the process forgot everything sends nothing;
 *   (c) the same run id on two nodes is two presses;
 *   (d) a request that could not be handed over is not kept as asked: the result names it, the same
 *       run id tries only that row again, and once it went out it is never sent again.
 * And the preview leaves out what was asked, counts the cards no agent takes, and names who a send
 * would reach and whose cards it would leave out (the confirm says them before he sends).
 * After review round 2:
 *   O2  the record written before the send names each request `unsure`, and `sent` only once it was
 *       handed over: the same run id after a kill in the middle says `sent` for nothing it did not
 *       see leave, names the rest `unsure` and sends none again; and when the record cannot be
 *       written, nothing is sent and the press is refused (503 `not_recorded`);
 *   O3  a new run id whose cards were all asked within the hour answers its own empty `sent`, with
 *       how many were left out and whose Organize asked them, never another press's rows.
 * Invented garden data.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-stale-once'))

const world = vi.hoisted(() => ({
  /** Every request handed to a session, in order. */
  sends: [] as Array<{ sid: string; message: string }>,
  /** Sessions a send to fails for. */
  failing: new Set<string>(),
  /** Tasks with no agent session. */
  noSession: new Set<string>(),
  /** Per node, the tasks below it that keep Threads. */
  below: new Map<string, string[]>(),
  /** Run when a send starts (the first request about to leave). */
  onSend: null as null | (() => Promise<void>),
}))

vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendMessageToSession: async (sid: string, message: string) => {
    await world.onSend?.()
    if (world.failing.has(sid)) throw new Error(`no session ${sid} takes a message now`)
    world.sends.push({ sid, message })
    return { id: `qm-${world.sends.length}` }
  },
}))
vi.mock('../../../src/core/session-tracker.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSessionsForTask: async (task: string) => (world.noSession.has(task) ? [] : [{ claudeSessionId: `sid-${task}`, taskId: task, process_status: 'idle' }]),
}))
vi.mock('../../../src/core/routines/session-target.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  pickDeliverySession: (sessions: unknown[]) => sessions[0] ?? null,
}))
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id, title: TITLES[id] ?? id })),
}))
vi.mock('../../../src/core/org/thread-same-subject.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  treeOpenThreads: async (node: string) => {
    const { readThreads } = await import('../../../src/core/org/threads-store.js')
    return Promise.all((world.below.get(node) ?? []).map(async (id) => ({ task: { id, title: TITLES[id] ?? id }, threads: (await readThreads(id)).threads, below: true })))
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { _resetAuditWritesForTesting, flushAuditWrites, readAudit } from '../../../src/core/org/thread-audit-store.js'
import { resetStaleSentForTests, staleAction, stalePreview, staleSend, staleWho, whoTitle, StaleRunError } from '../../../src/core/org/organize/stale.action.js'
import { WHO_MAX, WHO_TITLE_MAX } from '../../../src/core/org/organize/types.js'
import { askedKey } from '../../../src/core/org/organize/stale-record.js'
import { organizePreview } from '../../../src/core/org/organize/preview.js'

const LEAD = 'node-allotment'
const WATER = 'task-water'
const SHED = 'node-shed'
const TITLES: Record<string, string> = { [LEAD]: 'Allotment VP', [WATER]: 'Water system', [SHED]: 'Shed' }
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.now()
const DAY = 24 * 60
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const PROMPT = 'Bring each card below up to date with how the garden stands now.'

let seq = 0
const hex = (n: number) => n.toString(16).padStart(8, '0')
/** Answered four days ago with a reply he has not reacted to: stale. */
const stale = (task: string, title: string): OrgThread => ({
  id: `th-${hex(++seq)}`, title, titled: true, state: 'answered', createdAt: ago(6 * DAY), updatedAt: ago(4 * DAY), by: `task:${task}`,
  messages: [{ id: `tm-${hex(++seq)}`, at: ago(5 * DAY), text: 'What came of it?', via: 'chat', readsNothing: true, answer: { text: 'It was fixed last week.', at: ago(5 * DAY - 1), part: true } }],
}) as unknown as OrgThread

async function seed(task: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${task}.json`), JSON.stringify({ version: 1, taskId: task, threads }))
}
const send = (node: string, run: string) => staleSend(node, run, { by: 'human', prompt: PROMPT })
const sentTo = (task: string) => world.sends.filter((s) => s.sid === `sid-${task}`)
/** As after a restart: nothing this process held is left, the record comes from the disk. */
async function restart(): Promise<void> {
  await flushAuditWrites()
  _resetAuditWritesForTesting()
  resetStaleSentForTests()
}
const AUDIT_FILE = () => path.join(WALNUT_HOME, 'org', 'thread-audit.json')
type RunOnDisk = { result: { sent: Array<{ task: string }>; unsure?: Array<{ task: string }>; failed: unknown[] } }
const onDisk = async (): Promise<{ nodes?: Record<string, { organize?: { stale?: { asked?: Record<string, string>; runs?: Record<string, RunOnDisk> } } }> }> =>
  JSON.parse(await fsp.readFile(AUDIT_FILE(), 'utf8').catch(() => '{}'))
const row = (task: string, cards: number) => ({ task, title: TITLES[task]!, session: `sid-${task}`, cards })

let rain: OrgThread, seeds: OrgThread, drip: OrgThread, pump: OrgThread, roof: OrgThread

beforeEach(async () => {
  closeThreadsDb()
  _resetAuditWritesForTesting()
  resetStaleSentForTests()
  world.sends.length = 0
  world.failing.clear()
  world.noSession.clear()
  world.below.clear()
  world.onSend = null
  seq = 0
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_organize: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
  rain = stale(LEAD, 'Rain gauge readings'); seeds = stale(LEAD, 'Seed order status')
  drip = stale(WATER, 'Drip line pressure'); pump = stale(WATER, 'Pond pump noise'); roof = stale(SHED, 'Shed roof felt')
  await seed(LEAD, [rain, seeds])
  await seed(WATER, [drip, pump])
  await seed(SHED, [roof])
  // The water task keeps its Threads below the lead; it is a node of its own too.
  world.below.set(LEAD, [WATER])
})
afterAll(async () => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the request to an agent goes out once', () => {
  it('one request per agent, with its own cards', async () => {
    const r = await send(LEAD, 'run-1')
    expect(r).toMatchObject({ agents: 2, cards: 4, failed: [], unreached: [] })
    expect(r.already).toBeUndefined()
    expect(r.sent).toEqual([{ task: LEAD, title: 'Allotment VP', session: `sid-${LEAD}`, cards: 2 }, { task: WATER, title: 'Water system', session: `sid-${WATER}`, cards: 2 }])
    expect(world.sends.map((s) => s.sid)).toEqual([`sid-${LEAD}`, `sid-${WATER}`])
    expect(sentTo(WATER)[0]!.message).toContain(`${drip.id} "Drip line pressure"`)
    expect(sentTo(WATER)[0]!.message).not.toContain(rain.id)
  }, 60_000)

  it('(a) a press on a node, then on a node below it: the same agent is not asked about the same cards twice', async () => {
    await send(LEAD, 'run-lead')
    const below = await send(WATER, 'run-water')
    // O3: this press sent nothing and says so with its own rows, and whose Organize asked the cards.
    expect(below).toEqual({ agents: 0, cards: 0, unreached: [], sent: [], failed: [], at: expect.any(String), already: true, askedBefore: 2, askedBy: [{ node: LEAD, title: 'Allotment VP', cards: 2 }] })
    expect(world.sends.length).toBe(2)
    // A card that went stale since is the only one asked about.
    const filter = stale(WATER, 'Filter mesh size')
    await store.writeThreadsFor(WATER, (cur) => ({ file: { ...cur, threads: [...cur.threads, filter] }, out: undefined }))
    const more = await send(WATER, 'run-water-2')
    expect(more).toMatchObject({ agents: 1, cards: 1, askedBefore: 2, askedBy: [{ node: LEAD, title: 'Allotment VP', cards: 2 }], sent: [row(WATER, 1)] })
    expect(more.already).toBeUndefined()
    expect(sentTo(WATER).length).toBe(2)
    const second = sentTo(WATER)[1]!.message
    expect(second).toContain(`${filter.id} "Filter mesh size"`)
    for (const old of [drip, pump]) expect(second).not.toContain(old.id)
    // And the other way: the lead's next press, under a new id, asks nobody again.
    const lead = await send(LEAD, 'run-lead-2')
    // Four by its own earlier press, one by the press on the node below: most cards first. Nothing of the earlier press is answered as sent.
    expect(lead).toMatchObject({ already: true, askedBefore: 5, sent: [], agents: 0, cards: 0, askedBy: [{ node: LEAD, title: 'Allotment VP', cards: 4 }, { node: WATER, title: 'Water system', cards: 1 }] })
    expect(world.sends.length).toBe(3)
  }, 60_000)

  it('(b) the record is on disk before the first request leaves, and the same run id after a restart sends nothing', async () => {
    let seen: Awaited<ReturnType<typeof onDisk>> | undefined
    world.onSend = async () => { seen ??= await onDisk() }
    const first = await send(LEAD, 'run-1')
    const kept = seen?.nodes?.[LEAD]?.organize?.stale
    expect(Object.keys(kept?.runs ?? {})).toEqual(['run-1'])
    expect(Object.keys(kept?.asked ?? {}).sort()).toEqual([askedKey(LEAD, rain.id), askedKey(LEAD, seeds.id), askedKey(WATER, drip.id), askedKey(WATER, pump.id)].sort())
    // O2: before the first request leaves, the record says `sent` for none of them.
    expect(kept!.runs!['run-1']!.result).toMatchObject({ sent: [], unsure: [row(LEAD, 2), row(WATER, 2)], failed: [] })
    world.onSend = null
    await restart()
    const again = await send(LEAD, 'run-1')
    expect(again).toEqual({ ...first, already: true })
    // Another id after the restart: every card was asked within the hour.
    await restart()
    const other = await send(LEAD, 'run-2')
    expect(other).toMatchObject({ already: true, askedBefore: 4, sent: [], agents: 0, cards: 0, askedBy: [{ node: LEAD, title: 'Allotment VP', cards: 4 }] })
    expect(other.unsure).toBeUndefined()
    expect(world.sends.length).toBe(2)
    // Once every request was handed over, the record on disk names them sent and none unsure.
    const done = (await onDisk()).nodes![LEAD]!.organize!.stale!.runs!['run-1']!.result
    expect(done.sent.map((r) => r.task)).toEqual([LEAD, WATER])
    expect(done.unsure).toBeUndefined()
  }, 60_000)

  it('O2: a row is `sent` in the record once its request was handed over, the rest still `unsure`', async () => {
    let between: unknown
    // While the second request leaves: the first is confirmed, the second is not yet.
    world.onSend = async () => { if (world.sends.length === 1) between = ((await readAudit()).nodes[LEAD]!.organize as { stale: { runs: Record<string, RunOnDisk> } }).stale.runs['run-1']!.result }
    const first = await send(LEAD, 'run-1')
    expect(between).toMatchObject({ sent: [row(LEAD, 2)], unsure: [row(WATER, 2)], failed: [] })
    expect(first.sent).toEqual([row(LEAD, 2), row(WATER, 2)])
    expect(first.unsure).toBeUndefined()
  }, 60_000)

  it('O2: the server is killed after the record was written and before a request was confirmed: the same run id says `unsure`, never `sent`, and sends none again', async () => {
    // The disk as a kill between the record's write and the first hand-over leaves it: captured when the first request is about to leave.
    let atKill: string | undefined
    world.onSend = async () => { atKill ??= await fsp.readFile(AUDIT_FILE(), 'utf8') }
    await send(LEAD, 'run-1')
    world.onSend = null
    expect(atKill).toBeDefined()
    // A new process over that disk: nothing this one learned after the kill is there.
    await restart()
    await fsp.writeFile(AUDIT_FILE(), atKill!)
    _resetAuditWritesForTesting()
    world.sends.length = 0

    const again = await send(LEAD, 'run-1')
    expect(again).toMatchObject({ already: true, agents: 2, cards: 4, sent: [], unsure: [row(LEAD, 2), row(WATER, 2)], failed: [] })
    expect(world.sends).toEqual([])
    // Another press within the hour sends none of them either, and claims nothing as sent.
    const other = await send(LEAD, 'run-2')
    expect(other).toMatchObject({ already: true, askedBefore: 4, sent: [] })
    expect(other.unsure).toBeUndefined()
    expect(world.sends).toEqual([])
    // The preview counts none of them as still to ask.
    expect(await stalePreview(LEAD)).toMatchObject({ agents: 0, cards: 0 })
  }, 60_000)

  it('O2: the record cannot be written before the send: nothing is sent, the press is refused, and the same run id sends once the disk takes it', async () => {
    // The folder of the record takes no new file: its write fails.
    const dir = path.dirname(AUDIT_FILE())
    await fsp.chmod(dir, 0o500)
    let refused: unknown
    try {
      refused = await send(LEAD, 'run-1').then(() => null, (err: unknown) => err)
    } finally {
      await fsp.chmod(dir, 0o700)
    }
    expect(refused).toBeInstanceOf(StaleRunError)
    expect(refused).toMatchObject({ status: 503, code: 'not_recorded' })
    expect((refused as Error).message).toMatch(/^Nothing was sent/)
    expect(world.sends).toEqual([])
    // Nothing is kept as asked: the preview still counts every card.
    expect(await stalePreview(LEAD)).toMatchObject({ agents: 2, cards: 4 })
    // The same press again, the disk writable: every request goes out, once.
    const retried = await send(LEAD, 'run-1')
    expect(retried.sent).toEqual([row(LEAD, 2), row(WATER, 2)])
    expect(retried.failed).toEqual([])
    expect(retried.already).toBeUndefined()
    expect(world.sends.map((s) => s.sid)).toEqual([`sid-${LEAD}`, `sid-${WATER}`])
    expect(await send(LEAD, 'run-1')).toMatchObject({ already: true, sent: [row(LEAD, 2), row(WATER, 2)] })
    expect(world.sends.length).toBe(2)
  }, 60_000)

  it('(c) the same run id on two nodes is two presses: the second node is not answered the first one\'s result', async () => {
    await send(LEAD, 'run-1')
    const shed = await send(SHED, 'run-1')
    expect(shed.already).toBeUndefined()
    expect(shed.sent).toEqual([{ task: SHED, title: 'Shed', session: `sid-${SHED}`, cards: 1 }])
    expect(sentTo(SHED).length).toBe(1)
    // Each node answers its own press again.
    expect((await send(LEAD, 'run-1')).sent.map((s) => s.task)).toEqual([LEAD, WATER])
    expect((await send(SHED, 'run-1'))).toMatchObject({ already: true, sent: shed.sent })
    expect(world.sends.length).toBe(3)
  }, 60_000)

  it('(d) a request that could not be handed over is named, not kept as asked, tried again by the same run id, and never sent twice', async () => {
    world.failing.add(`sid-${WATER}`)
    const first = await send(LEAD, 'run-1')
    expect(first.sent.map((s) => s.task)).toEqual([LEAD])
    expect(first.failed).toEqual([{ task: WATER, title: 'Water system', error: `no session sid-${WATER} takes a message now` }])
    const record = (await readAudit()).nodes[LEAD]!.organize as { stale?: { asked: Record<string, string> } }
    expect(Object.keys(record.stale!.asked).sort()).toEqual([askedKey(LEAD, rain.id), askedKey(LEAD, seeds.id)].sort())
    // Still failing: tried again, the lead's own agent is not.
    const still = await send(LEAD, 'run-1')
    expect(still.failed.map((f) => f.task)).toEqual([WATER])
    expect(world.sends.map((s) => s.sid)).toEqual([`sid-${LEAD}`])
    // Reachable again: the same press hands over that one row.
    world.failing.clear()
    const retried = await send(LEAD, 'run-1')
    expect(retried.failed).toEqual([])
    expect(retried.sent.map((s) => s.task)).toEqual([LEAD, WATER])
    expect(retried.already).toBeUndefined()
    expect(world.sends.map((s) => s.sid)).toEqual([`sid-${LEAD}`, `sid-${WATER}`])
    // And not twice: the press is answered from its record, after a restart too.
    expect(await send(LEAD, 'run-1')).toMatchObject({ already: true, failed: [] })
    await restart()
    expect(await send(LEAD, 'run-1')).toMatchObject({ already: true, failed: [] })
    expect(world.sends.length).toBe(2)
  }, 60_000)
})

describe('the preview', () => {
  it('counts what a send would reach, the cards no agent takes, and nothing that was asked within the hour', async () => {
    world.noSession.add(WATER)
    const before = await stalePreview(LEAD)
    expect(before).toMatchObject({ agents: 1, cards: 2, unreached: [{ task: WATER, title: 'Water system', cards: 2, why: 'no_session' }] })
    expect((await organizePreview(LEAD)).stale).toEqual({ agents: 1, cards: 2, unreached: 2 })
    expect(world.sends).toEqual([])
    await send(LEAD, 'run-1')
    expect((await organizePreview(LEAD)).stale).toEqual({ agents: 0, cards: 0, unreached: 2 })
  }, 60_000)

  it('names who a send would reach and whose cards it would leave out, with why, from the read its counts come from', async () => {
    // Both agents run: both are named with their cards, nobody is left out.
    expect((await organizePreview(LEAD)).who).toEqual({ stale: { agents: [{ title: 'Allotment VP', cards: 2 }, { title: 'Water system', cards: 2 }], unreached: [] } })
    // The water task has no session: it is named as left out, with why, and is no agent of the request.
    world.noSession.add(WATER)
    const p = await organizePreview(LEAD)
    expect(p.who).toEqual({ stale: { agents: [{ title: 'Allotment VP', cards: 2 }], unreached: [{ title: 'Water system', cards: 2, why: 'no_session' }] } })
    expect(p.stale).toEqual({ agents: p.who!.stale!.agents.length, cards: 2, unreached: 2 })
    // Asked within the hour: nobody is left to name as an agent, the task with no session still is.
    await send(LEAD, 'run-1')
    expect((await organizePreview(LEAD)).who).toEqual({ stale: { agents: [], unreached: [{ title: 'Water system', cards: 2, why: 'no_session' }] } })
    // A node with no stale card at all names nobody: no `who` in its preview.
    await seed(SHED, [])
    expect((await organizePreview(SHED)).who).toBeUndefined()
    expect(world.sends.length).toBe(1)
  }, 60_000)

  it('a preview cut short names nobody: never half the agents under counts of zero', async () => {
    // The count takes longer than the preview has; the names alone would have been ready.
    const slow = { ...staleAction, preview: async (...a: Parameters<typeof staleAction.preview>) => { await new Promise((r) => setTimeout(r, 200)); return staleAction.preview(...a) } }
    const p = await organizePreview(LEAD, { ms: 20, actions: [slow] })
    expect(p.partial).toBe(true)
    expect(p.stale).toEqual({ agents: 0, cards: 0, unreached: 0 })
    expect(p.who).toBeUndefined()
  }, 60_000)

  it('a task whose cards were asked within the hour and whose session then stopped is not named as not reached, in the preview or in the result', async () => {
    await send(LEAD, 'run-1')
    expect(sentTo(WATER).length).toBe(1)
    // Its agent was asked; then its session went away.
    world.noSession.add(WATER)
    expect((await organizePreview(LEAD)).who).toBeUndefined()
    const next = await send(LEAD, 'run-2')
    expect(next).toMatchObject({ already: true, sent: [], unreached: [] })
    // A card of its own that was never asked is still named, with only that card counted.
    const hose = stale(WATER, 'Hose reel')
    await seed(WATER, [drip, pump, hose])
    expect((await organizePreview(LEAD)).who).toEqual({ stale: { agents: [], unreached: [{ title: 'Water system', cards: 1, why: 'no_session' }] } })
    expect((await send(LEAD, 'run-3')).unreached).toEqual([{ task: WATER, title: 'Water system', cards: 1, why: 'no_session' }])
    expect(world.sends.length).toBe(2)
  }, 60_000)

  it('a name is the title on one line, cut at WHO_TITLE_MAX characters', () => {
    expect(whoTitle('  Water\n  system\t pump ')).toBe('Water system pump')
    const long = whoTitle(`Greenhouse ${'heater '.repeat(20)}`)
    expect(long.length).toBeLessThanOrEqual(WHO_TITLE_MAX)
    expect(long.endsWith('…')).toBe(true)
    expect(whoTitle('')).toBe('')
    expect(staleWho({ rows: [{ task: 't', title: 'Bean\nrows', cards: [] }], unreached: [{ task: 'u', title: ' Compost   bin ', cards: 1, why: 'stopped' }] })).toEqual({ agents: [{ title: 'Bean rows', cards: 0 }], unreached: [{ title: 'Compost bin', cards: 1, why: 'stopped' }] })
  })

  it(`staleWho names at most ${WHO_MAX} of each kind and counts the rest`, () => {
    const rows = Array.from({ length: WHO_MAX + 3 }, (_, i) => ({ task: `task-${i}`, title: `Plot ${i + 1}`, cards: [{ thread: `th-${hex(i + 1)}`, title: 'Bean rows' }] }))
    const unreached = Array.from({ length: WHO_MAX + 1 }, (_, i) => ({ task: `task-u${i}`, title: `Bed ${i + 1}`, cards: 2, why: i % 2 ? 'stopped' as const : 'no_session' as const }))
    const who = staleWho({ rows, unreached })
    expect(who.agents).toEqual(rows.slice(0, WHO_MAX).map((r) => ({ title: r.title, cards: 1 })))
    expect([who.more, who.moreUnreached]).toEqual([3, 1])
    expect(who.unreached[1]).toEqual({ title: 'Bed 2', cards: 2, why: 'stopped' })
    // Within the cap nothing is counted as more.
    expect(staleWho({ rows: rows.slice(0, 2), unreached: [] })).toEqual({ agents: [{ title: 'Plot 1', cards: 1 }, { title: 'Plot 2', cards: 1 }], unreached: [] })
  })
})
