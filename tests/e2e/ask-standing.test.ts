/**
 * Two places that ask him one decision at the same time: the one that gives way is told once
 * (src/core/ask-standing.ts, src/core/sessions/standing-asks.ts, experiments asks_once_across_org and
 * asks_standing_tell).
 *
 * A replay of 2026-12-22 on invented garden data: a lead's card and the card of the task it had
 * handed the work to asked him one decision, in other words, for two weeks. Both were opened before
 * the write check existed, the lead's card lists the task, and both are older than the 14 days an
 * open ask is held against a new write.
 *
 *   Orchard lead: its card "own delivery account?" lists the Seed orders task        (opened first)
 *     Seed orders task: its own card asks the same, with one more choice            (opened later)
 *   Allotment lead -> Bed planning task: asks, word for word, what the Compost task of the Orchard asks
 *
 * What's real: server, task store, threads store, the switches, the pass. Mocked: constants, the
 * Claude CLI (no session runs), the send into a session (kept, to read the note) and the fast model
 * (setMeaningJudgeOverride).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-standing-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { clearMeaningCache, meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'
import { __resetStandingAsks, runStandingAsks, standingTellOn, JUDGED_PER_PASS, TOLD_PER_PASS } from '../../src/core/sessions/standing-asks.js'

const LEAD_TITLE = 'Should the orchard get a delivery account of its own for seed orders'
const TASK_TITLE = 'Seed orders without the shared account: live. Apply for an account of the orchard as well? Suggest not yet'
const TASK_ASK = 'Do we apply to the supplier for full automatic ordering, or keep today\'s way where your own login places each order?'
const COMPOST_ASK = 'Turn the compost heap behind the north greenhouse this week, or leave it until the frost has passed?'

let base = ''
let n = 0
const daysAgo = (d: number) => new Date(Date.now() - d * 24 * 60 * 60_000).toISOString()

async function call(method: string, p: string, body: unknown): Promise<number> {
  return (await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status
}
const setSwitches = async (flags: Record<string, boolean>) => expect(await call('PUT', '/api/config', { experimental: flags })).toBe(200)

/** A task at work with an idle session of its own; no parent: a team's lead. */
async function taskWithSession(title: string, project: string, parent?: string, over: Record<string, unknown> = {}): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project, ...(parent ? { parent_task_id: parent } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true, ...over } as never, { source: 'test' })
  return { id, sid }
}

/** A card of `taskId` waiting on him since `days` ago. */
function needsCard(taskId: string, id: string, title: string, days: number, over: Partial<OrgThread> = {}): OrgThread {
  const at = daysAgo(days)
  return {
    id, title, titled: true, state: 'needs', needsAt: at, createdAt: at, updatedAt: at, by: `task:${taskId}`,
    reply: 'Orders go out through the shared login today, which works while that machine is on.', replyAt: at, reply_by: `task:${taskId}`,
    opener: { text: 'The seed orders need a way out that does not depend on one machine.', at, from: 'node', by: `task:${taskId}` }, messages: [], ...over,
  } as OrgThread
}
const cardsPut = new Set<string>()
const putCard = (taskId: string, card: OrgThread) => { cardsPut.add(taskId); return writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== card.id), card] }, out: null })) }
/** Every card of the cases before is gone: the next case's asks meet only each other. */
async function clearCards(): Promise<void> {
  for (const taskId of cardsPut) await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [] }, out: null }))
}
const dropCard = (taskId: string, id: string) => writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.filter((t) => t.id !== id) }, out: null }))

/** The model's stand-in: SAME for the listed open request whose line holds `needle`, else NONE; every input kept. */
const judged: string[] = []
function sameAs(needle: string | null): void {
  setMeaningJudgeOverride(async (input) => {
    judged.push(input)
    if (!needle) return 'NONE'
    const m = input.split('\n').map((l) => /^(\d+)\. From .*$/.exec(l)).find((x) => x && x[0].includes(needle))
    return m ? `SAME: ${m[1]}` : 'NONE'
  })
}
/** A pass with nothing remembered from the one before but the marks on disk. */
async function pass(): Promise<string[]> {
  sent.length = 0
  judged.length = 0
  clearMeaningCache()
  return runStandingAsks()
}

let lead: { id: string; sid: string }
let seeds: { id: string; sid: string }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await setSwitches({ ask_threads: true, asks_once_across_org: true, asks_same_by_meaning: true, asks_standing_tell: true })
  await vi.waitFor(async () => expect(await asksOnceOn() && await meaningCheckOn() && await standingTellOn()).toBe(true), { timeout: 5000 })
  lead = await taskWithSession('Orchard lead', 'Orchard')
  seeds = await taskWithSession('Seed orders', 'Orchard', lead.id)
  // The lead's card came first and lists the task; the task's own card came a few hours later. Both older than 14 days.
  await putCard(lead.id, needsCard(lead.id, 'th-1ead0001', LEAD_TITLE, 15, { tasks: [seeds.id] }))
  await putCard(seeds.id, needsCard(seeds.id, 'th-5eed0001', TASK_TITLE, 14.8, { ask: TASK_ASK }))
}, 120_000)

afterAll(async () => {
  setMeaningJudgeOverride(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a lead\'s card and its task\'s card ask one decision in other words (the 2026-12-22 replay)', () => {
  it('the model says they are other decisions: nobody is told, and the pair is read once', async () => {
    __resetStandingAsks()
    sameAs(null)
    expect(await pass()).toEqual([])
    expect(judged).toHaveLength(1)
    expect(await pass()).toEqual([])
    expect(judged, 'a pair the model read is not read again').toHaveLength(0)
  })

  it('telling is off: the pair is found and nobody is told, nothing is recorded; on, it is told', async () => {
    await setSwitches({ asks_standing_tell: false })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(false), { timeout: 5000 })
    __resetStandingAsks()
    sameAs('Seed orders')
    expect(await pass()).toEqual([])
    // Read, and the SAME read once more before it counts.
    expect(judged, 'the pair was read').toHaveLength(2)
    expect(sent).toHaveLength(0)
    expect((await getTask(lead.id)).standing_asks ?? []).toHaveLength(0)
    await setSwitches({ asks_standing_tell: true })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(true), { timeout: 5000 })
  })

  it('the model says one decision: the lead, whose card lists the task, is told once where it is asked', async () => {
    __resetStandingAsks()
    sameAs('Seed orders')
    expect(await pass()).toEqual([lead.id])
    expect(sent.map((m) => m.sid)).toEqual([lead.sid])
    const note = sent[0]!.text
    expect(note).toContain('th-1ead0001')
    expect(note).toContain('th-5eed0001')
    expect(note).toContain(seeds.id)
    expect(note).toContain(TASK_ASK.slice(0, 60))
    expect(note).toContain('Your card lists that task')
    expect(note).toContain('thread_update th-1ead0001')
    // The model read the lead's card against the task's, never the other way round, and its SAME once more.
    expect(judged).toHaveLength(2)
    expect(judged[0]).toContain(LEAD_TITLE)
    expect((await getTask(lead.id)).standing_asks).toHaveLength(1)
    expect((await getTask(seeds.id)).standing_asks ?? []).toHaveLength(0)
  })

  it('told once: a later pass, a pass after a restart, and the same card reworded say nothing more', async () => {
    expect(await pass()).toEqual([])
    __resetStandingAsks()
    expect(await pass()).toEqual([])
    // A session rewrites its question at every turn: the same card in other words is the same place.
    for (const words of ['Does the orchard need an account of its own with the seed supplier?', 'Own supplier account for the orchard: yes or no?']) {
      await putCard(lead.id, needsCard(lead.id, 'th-1ead0001', LEAD_TITLE, 15, { tasks: [seeds.id], ask: words }))
      __resetStandingAsks()
      expect(await pass()).toEqual([])
    }
    expect(sent).toHaveLength(0)
    expect(judged, 'a pair already told is never sent to the model').toHaveLength(0)
  })

  it('the lead took its card off him: nothing is left to tell', async () => {
    await putCard(lead.id, needsCard(lead.id, 'th-1ead0001', LEAD_TITLE, 15, { tasks: [seeds.id], state: 'answered', reply: 'Asked on the card of the Seed orders task.' }))
    await updateTaskRaw(lead.id, { standing_asks: null } as never, { source: 'test' })
    __resetStandingAsks()
    expect(await pass()).toEqual([])
    expect(judged).toHaveLength(0)
  })
})

describe('another team asks, word for word, what a team already asks', () => {
  let compost: { id: string; sid: string }
  let beds: { id: string; sid: string }

  beforeAll(async () => {
    const allotment = await taskWithSession('Allotment lead', 'Allotment')
    compost = await taskWithSession('Compost heap', 'Orchard', lead.id)
    beds = await taskWithSession('Bed planning', 'Allotment', allotment.id)
    await putCard(compost.id, needsCard(compost.id, 'th-c0de0001', 'Compost heap', 3, { ask: COMPOST_ASK }))
    await putCard(beds.id, needsCard(beds.id, 'th-bed00001', 'North beds', 1, { ask: COMPOST_ASK }))
  })

  it('the later one is told, by the words alone; the first asker hears nothing', async () => {
    __resetStandingAsks()
    sameAs(null)
    expect(await pass()).toEqual([beds.id])
    expect(sent.map((m) => m.sid)).toEqual([beds.sid])
    expect(sent[0]!.text).toContain('th-c0de0001')
    expect(sent[0]!.text).toContain('That place asked first')
    expect(sent[0]!.text).toContain('The same decision')
    expect(judged, 'the same words need no model').toHaveLength(0)
    expect(await pass()).toEqual([])
  })

  it('a private task is told nothing and nothing of it is told', async () => {
    const quiet = await taskWithSession('Greenhouse lock', 'Allotment', undefined, { sync_hold: { reason: 'private', at: new Date().toISOString() } })
    await putCard(quiet.id, needsCard(quiet.id, 'th-10c00001', 'Greenhouse lock', 0.5, { ask: COMPOST_ASK }))
    __resetStandingAsks()
    expect(await pass()).toEqual([])
    await dropCard(quiet.id, 'th-10c00001')
  })

  it.each([
    ['one project, the first asker private', 'Orchard', true],
    ['two projects, the first asker private', 'Allotment', false],
  ] as const)('two tasks of %s', async (which, project, paired) => {
    const ask = paired ? 'Whitewash the greenhouse glass before the heat, or hang the old shade cloth again?' : 'Drain the lily pond for the winter, or float a ball on it against the ice?'
    const first = await taskWithSession(`First of ${which}`, 'Orchard', lead.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: daysAgo(4) } })
    const later = await taskWithSession(`Later of ${which}`, project, lead.id)
    const [a, b] = paired ? ['th-5ade0001', 'th-5ade0002'] : ['th-1c100001', 'th-1c100002']
    await putCard(first.id, needsCard(first.id, a, 'The first asker', 3, { ask }))
    await putCard(later.id, needsCard(later.id, b, 'The later asker', 1, { ask }))
    __resetStandingAsks()
    sameAs(null)
    // Asks of the cases before may be told in the same pass.
    expect((await pass()).filter((id) => id === later.id || id === first.id)).toEqual(paired ? [later.id] : [])
    if (paired) expect(sent.find((m) => m.sid === later.sid)!.text).toContain(`on the card "The first asker" (${a}) of ${`First of ${which}`.slice(0, 40)}`)
    await dropCard(first.id, a)
    await dropCard(later.id, b)
  })

  it('the switch off: the pass reads nothing', async () => {
    const late = await taskWithSession('Tool shed', 'Allotment')
    await putCard(late.id, needsCard(late.id, 'th-70010001', 'Tool shed', 0.2, { ask: COMPOST_ASK }))
    await setSwitches({ asks_once_across_org: false })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(false), { timeout: 5000 })
    expect(await pass()).toEqual([])
    await setSwitches({ asks_once_across_org: true })
    await vi.waitFor(async () => expect(await asksOnceOn()).toBe(true), { timeout: 5000 })
    expect(await pass()).toEqual([late.id])
    // Of the two places that ask it already, it is pointed at the one that asked first.
    expect(sent[0]!.text).toContain('th-c0de0001')
  })
})

describe('the pass under trouble', () => {
  const ASK = 'Buy the cedar posts for the vineyard trellis this month, or wait for the spring sale?'
  const OTHER_WORDS = 'The trellis in the vineyard needs posts. Shall the cedar ones be bought this month?'
  let vines: { id: string; sid: string }

  beforeAll(async () => {
    await clearCards()
    vines = await taskWithSession('Vineyard trellis', 'Orchard', lead.id)
    await putCard(vines.id, needsCard(vines.id, 'th-71ee0001', 'Trellis posts', 5, { ask: ASK }))
  })

  it('the model gave no answer: the pair is read again at the next pass, and told then', async () => {
    const w = await taskWithSession('Fence repair', 'Allotment')
    await putCard(w.id, needsCard(w.id, 'th-fe0ce001', 'Posts for the trellis', 1, { ask: OTHER_WORDS }))
    __resetStandingAsks()
    setMeaningJudgeOverride(async () => { throw new Error('no model') })
    expect(await pass()).toEqual([])
    sameAs('Trellis posts')
    expect(await pass()).toEqual([w.id])
    expect(sent[0]!.text).toContain('th-71ee0001')
  })

  it('a task with no session to tell: the model is not asked; once it has one, it is told', async () => {
    const id = (await addTask({ title: 'Gate repair', project: 'Allotment' } as never)).task.id
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
    await putCard(id, needsCard(id, 'th-9a7e0002', 'Posts again', 0.5, { ask: OTHER_WORDS }))
    __resetStandingAsks()
    sameAs('Trellis posts')
    expect(await pass()).toEqual([])
    expect(judged).toHaveLength(0)
    const sid = '00000099-aaaa-4bbb-8ccc-dddddddddddd'
    await createSessionRecord(sid, id, 'Allotment', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'idle' } as never)
    expect(await pass()).toEqual([id])
    // Pointed at the place that keeps the decision, never at the one told to give way before it.
    expect(sent[0]!.text).toContain('th-71ee0001')
    expect(sent[0]!.text).not.toContain('th-fe0ce001')
  })

  it('more places share words with it than one call lists: the rest are listed by the next pass', async () => {
    await clearCards()
    // The vineyard's card shares one word with the new ask; nine cards of one other task share many, and ask something else.
    await putCard(vines.id, needsCard(vines.id, 'th-71ee0001', 'Trellis posts', 5, { ask: 'Pay the carpenter for the trellis now, or after the harvest?' }))
    const plots = await taskWithSession('Plot sheds', 'Orchard', lead.id)
    for (let i = 0; i < 9; i++) {
      await putCard(plots.id, needsCard(plots.id, `th-d0c0${String(i).padStart(4, '0')}`, `Plot ${i + 1}`, 6, { ask: `Before the rains: is the leaking roof at plot ${i + 1} for the usual carpenter to mend, or shall we hire the roofer from the village instead?` }))
    }
    const SHED = 'Hire the usual carpenter to mend the leaking shed roof before the rains, or patch it with tar ourselves?'
    const w = await taskWithSession('Shed roof', 'Allotment')
    await putCard(w.id, needsCard(w.id, 'th-5bed0001', 'Roof', 0.2, { ask: SHED }))
    __resetStandingAsks()
    // The model: the shed's ask is the vineyard's decision, and nothing else is anything else's.
    setMeaningJudgeOverride(async (input) => {
      judged.push(input)
      const m = input.split('\n').map((l) => /^(\d+)\. From .*$/.exec(l)).find((x) => x && x[0].includes('Trellis posts'))
      return m && input.includes(SHED) ? `SAME: ${m[1]}` : 'NONE'
    })
    const shedRead = () => judged.filter((i) => i.includes(SHED))
    const listsVines = (i: string) => /^\d+\. From .*Trellis posts/m.test(i)
    expect(await pass(), sent[0]?.text).toEqual([])
    expect(shedRead()).toHaveLength(1)
    expect(listsVines(shedRead()[0]!), 'the first call lists the eight that share the most words').toBe(false)
    expect(await pass()).toEqual([w.id])
    expect(listsVines(shedRead()[0]!)).toBe(true)
    expect(sent[0]!.text).toContain('th-71ee0001')
  })

  it('a model that answers nothing still spends the calls of a pass, and two passes never run at once', async () => {
    await clearCards()
    // Six tasks each asking in words of their own, so every pair is the model's to read.
    const asks = ['Prune the pear trees before the frost?', 'Order straw for the strawberry beds now?', 'Mend the pump by the pond this week?', 'Paint the beehives white again?', 'Sow the winter rye on the east field?', 'Move the hens to the far paddock?']
    for (let i = 0; i < asks.length; i++) {
      const t = await taskWithSession(`Chore ${i + 1}`, 'Allotment')
      await putCard(t.id, needsCard(t.id, `th-c40e${String(i).padStart(4, '0')}`, `Chore ${i + 1} before the frost this week now again`, 2 - i * 0.1, { ask: `${asks[i]} Before the frost, this week, now, again, on the field?` }))
    }
    __resetStandingAsks()
    let calls = 0
    setMeaningJudgeOverride(async () => { calls += 1; throw new Error('no model') })
    clearMeaningCache()
    const [one, two] = await Promise.all([runStandingAsks(), runStandingAsks()])
    expect([...one, ...two]).toEqual([])
    expect(calls).toBeGreaterThan(0)
    expect(calls).toBeLessThanOrEqual(JUDGED_PER_PASS)
  })

  it('never more than TOLD_PER_PASS tasks a pass', async () => {
    await clearCards()
    await putCard(vines.id, needsCard(vines.id, 'th-71ee0001', 'Trellis posts', 5, { ask: ASK }))
    const later: string[] = []
    for (let i = 0; i < TOLD_PER_PASS + 1; i++) {
      const t = await taskWithSession(`Row ${i + 1}`, 'Allotment')
      later.push(t.id)
      await putCard(t.id, needsCard(t.id, `th-a0a0${String(i).padStart(4, '0')}`, `Row ${i + 1}`, 1, { ask: ASK }))
    }
    __resetStandingAsks()
    sameAs(null)
    const first = await pass()
    expect(first).toHaveLength(TOLD_PER_PASS)
    // The ones told first are pointed at no second place: the next pass tells only the one left.
    const second = await pass()
    expect([...first, ...second].sort()).toEqual([...later].sort())
    expect(await pass()).toEqual([])
  })
})

describe('two repair plans sent to one inspector (the 2026-12-23 false pair, on invented data)', () => {
  const A_ASK = 'Send the repair plan to inspector Marlow for his review now, and with or without a trial week on the test bed first?'
  const A_MORE = 'Repair plan RP-2291 gives the pump controller its own power line, so one pump keeps its timer when the fans start. Also open, on its own card: repair plan RP-2264 for the valve watcher.'
  const B_ASK = 'Repair plan RP-2264 (restart the valve watcher when its link to the well goes quiet): send it to inspector Marlow for review, keep it as a draft, or drop it?'
  const B_MORE = 'RP-2264 restarts the valve watcher when the link to the well stops answering. Draft since Monday.'
  let pump: { id: string; sid: string }
  let valve: { id: string; sid: string }

  beforeAll(async () => {
    await clearCards()
    valve = await taskWithSession('Valve watcher', 'Orchard')
    pump = await taskWithSession('Pump controller', 'Allotment')
    await putCard(valve.id, needsCard(valve.id, 'th-7a1e0001', 'Valve watcher repair plan', 5, { ask: B_ASK, reply: B_MORE }))
    await putCard(pump.id, needsCard(pump.id, 'th-9c3d0001', 'Pump controller repair plan', 1, { ask: A_ASK, reply: A_MORE }))
  })

  it('the model reads what each question is about, and a SAME it does not say again tells nobody', async () => {
    __resetStandingAsks()
    // The first read says SAME, the second read of that place alone says they are two decisions.
    setMeaningJudgeOverride(async (input) => { judged.push(input); return judged.length === 1 ? 'SAME: 1' : 'NONE' })
    expect(await pass()).toEqual([])
    expect(judged).toHaveLength(2)
    // Each side with its detail: the headline of one names no plan, its detail does.
    expect(judged[0]).toContain('Detail: Repair plan RP-2291')
    expect(judged[0]).toContain('Detail: RP-2264 restarts the valve watcher')
    expect(judged[1]!.split('\n').filter((l) => /^\d+\. From /.test(l))).toHaveLength(1)
    expect(sent).toHaveLength(0)
    expect((await getTask(pump.id)).standing_asks ?? []).toHaveLength(0)
    // The pair was judged: not read again.
    expect(await pass()).toEqual([])
    expect(judged).toHaveLength(0)
  })

  it('a SAME the model says twice is told', async () => {
    __resetStandingAsks()
    sameAs('Valve watcher')
    expect(await pass()).toEqual([pump.id])
    expect(judged).toHaveLength(2)
  })

  it('a second read the model does not answer leaves the pair for a later pass', async () => {
    await updateTaskRaw(pump.id, { standing_asks: [] } as never, { source: 'test' })
    __resetStandingAsks()
    setMeaningJudgeOverride(async (input) => { judged.push(input); if (judged.length === 1) return 'SAME: 1'; throw new Error('no model') })
    expect(await pass()).toEqual([])
    expect(sent).toHaveLength(0)
    sameAs('Valve watcher')
    expect(await pass()).toEqual([pump.id])
  })
})

describe('what the review of the second read found', () => {
  let pump: { id: string; sid: string }
  let a: { id: string; sid: string }
  let b: { id: string; sid: string }
  const Q = 'Send the repair plan to inspector Marlow for his review now, or keep it as a draft?'
  beforeAll(async () => {
    await clearCards()
    a = await taskWithSession('Valve watcher', 'Orchard')
    b = await taskWithSession('Pump twin', 'Meadow')
    pump = await taskWithSession('Pump controller', 'Allotment')
    await putCard(a.id, needsCard(a.id, 'th-aaaa0001', 'Valve plan', 5, { ask: 'Repair plan RP-2264: let inspector Marlow see it?', reply: 'RP-2264 valve' }))
    await putCard(b.id, needsCard(b.id, 'th-bbbb0001', 'Pump plan', 4, { ask: 'Marlow gets the pump repair plan today, yes or no?', reply: 'RP-2291 pump' }))
    await putCard(pump.id, needsCard(pump.id, 'th-cccc0001', 'Pump controller plan', 1, { ask: Q, reply: 'RP-2291 pump' }))
  })
  it('a first SAME the second read refuses does not hide a true duplicate in the same list: it is found by a later pass', async () => {
    __resetStandingAsks()
    setMeaningJudgeOverride(async (input) => {
      judged.push(input)
      const own = input.split('new request\n')[1]!.split('\n')[0]!
      const rows = input.split('\n').map((l) => /^(\d+)\. From (.*)$/.exec(l)).filter(Boolean) as RegExpExecArray[]
      if (!own.includes('RP-2291')) return 'NONE'
      const valve = rows.find((r) => r[2]!.includes('Valve watcher'))
      const twin = rows.find((r) => r[2]!.includes('Pump twin'))
      if (valve && rows.length > 1) return `SAME: ${valve[1]}`
      return twin ? `SAME: ${twin[1]}` : 'NONE'
    })
    const told: string[][] = []
    for (let i = 0; i < 4; i++) told.push(await pass())
    expect(told.flat()).toContain(pump.id)
  })
  it('a pair found while telling is off is told once it is on, with no restart', async () => {
    await updateTaskRaw(pump.id, { standing_asks: [] } as never, { source: 'test' })
    await setSwitches({ asks_standing_tell: false })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(false), { timeout: 5000 })
    __resetStandingAsks()
    sameAs('Pump twin')
    expect(await pass()).toEqual([])
    await setSwitches({ asks_standing_tell: true })
    await vi.waitFor(async () => expect(await standingTellOn()).toBe(true), { timeout: 5000 })
    const told = [await pass(), await pass()]
    expect(told.flat()).toContain(pump.id)
  })
  it('the pass never makes more than JUDGED_PER_PASS calls, second reads included', async () => {
    await clearCards()
    for (let i = 0; i < 9; i++) {
      const t = await taskWithSession(`Bed ${i}`, `Plot ${i}`)
      await putCard(t.id, needsCard(t.id, `th-dddd000${i}`, `Bed ${i} plan`, 9 - i, { ask: `Plan ${i}: ${['dig', 'sow', 'rake', 'hoe', 'mow', 'prune', 'mulch', 'weed', 'stake'][i]} with the inspector?`, reply: `Bed ${i}` }))
    }
    __resetStandingAsks()
    const seen: number[] = []
    // One NONE, then each place: SAME, and its second read NONE.
    let last = ''
    setMeaningJudgeOverride(async (input) => {
      judged.push(input)
      const own = input.split('new request\n')[1]!.split('\n')[0]!
      const again = own === last
      last = own
      return judged.length === 1 || again ? 'NONE' : 'SAME: 1'
    })
    for (let i = 0; i < 5; i++) { await pass(); seen.push(judged.length) }
    expect(Math.max(...seen)).toBeLessThanOrEqual(JUDGED_PER_PASS)
  })
})
