/**
 * A lead hears what moved in its teams before its next message (src/core/org/team-note.ts), on a
 * real server: the words come from each task's own status report through the user-status sync,
 * never from a worker writing to its lead.
 *   - the first message says where the teams stand now
 *   - nothing moved: no note; a turn that only ended is no news
 *   - a task that needs the user, a finished task: one note, told once; new progress words and a
 *     new task are no news
 *   - a note with nothing the lead must act on waits an hour after the last; a wait on the lead goes at once
 *   - the note rides the queued row of an ordinary send, and only that one
 *   - a worker that waits on the lead wakes it with the note, once (lead-waits.ts), its own trigger's
 *     turns included (own-turns.ts)
 *   - an ask into a team task from outside the team is listed; the team's own is not (team-asks.ts)
 *   - one question asked over several messages is one line, in the question's own words
 *   - after a compaction the lead reads its teams back in full (open-items.ts)
 * Only the Claude CLI is mocked (no session is started here).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { recordTold } from '../helpers/session-told.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-team-note'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, completeTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead, pendingOrgDigest } from '../../src/core/org/org-store.js'
import { _resetTeamNoteClaimsForTesting, _setTeamNoteGapMsForTesting } from '../../src/core/org/team-note.js'
import { deleteMessage, getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import { _setLeadWaitClocksForTesting, tellLead } from '../../src/core/org/lead-waits.js'
import { noteTeamAsk, pendingTeamAsks } from '../../src/core/org/team-asks.js'
import { statusReportAt } from '../../src/core/report-written.js'
import { withTestRun } from '../../src/core/test-run.js'
import { collectOpenItems } from '../../src/core/sessions/open-items.js'
import { pendingRiding, ridingKeys } from '../../src/core/sessions/status-riding.js'

const LEAD_SID = '33333333-4444-4555-8666-777777777777'

async function until(what: string, ok: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 15_000
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** A turn's own report, as the session hook stores it; the server's sync derives the status. A wait
 *  outside the task: a wait on the user is Needs you in every phase (user-status.ts openAskOf). */
async function report(taskId: string, now: string, atMs: number): Promise<void> {
  await updateTaskRaw(taskId, {
    status_report: { state: 'waiting', waiting_kind: 'outside', waiting_on: 'The label printer', now, at: new Date(atMs).toISOString() },
  }, { emitEvent: true, source: 'status-report' })
  await until(`${taskId} reads "${now}"`, async () => (await getTask(taskId)).user_status?.now === now)
}

let leadId = ''
const ids: Record<string, string> = {}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await startServer({ port: 0, dev: true })
  for (const title of ['Label the seed tins', 'Plan the beds']) ids[title] = (await addTask({ title, project: 'Garden' })).task.id
  ids['Order seeds'] = (await addTask({ title: 'Order seeds', project: 'Garden', parent_task_id: ids['Plan the beds'] })).task.id
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  // The hour between notes is its own case below; the rest read each note as it comes.
  _setTeamNoteGapMsForTesting(0)
})

afterAll(async () => {
  _setTeamNoteGapMsForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a lead\'s team note', () => {
  it('first says where the teams stand, then only what moved, each once', async () => {
    const t0 = Date.now()
    await report(ids['Label the seed tins']!, 'Sent the label list to the printer.', t0 - 60_000)

    const first = await pendingOrgDigest(LEAD_SID, t0)
    expect(first).not.toBeNull()
    expect(first!.text).toContain('outcome="org-update"')
    expect(first!.text).toContain(`about-task="${leadId}"`)
    expect(first!.text).toContain('Your teams now, from their own status:')
    expect(first!.text).toContain('"Label the seed tins" (waiting, 1 min ago): Sent the label list to the printer.')
    await first!.markTold()
    expect(await pendingOrgDigest(LEAD_SID, t0 + 500)).toBeNull()

    // A turn that only ended moves the phase, not the news.
    await updateTask(ids['Plan the beds']!, { phase: 'NEED_ACTION' }, { source: 'api' })
    expect(await pendingOrgDigest(LEAD_SID, t0 + 800)).toBeNull()

    // New words (progress, no news), a worker that needs the user, one done, one new (no news).
    await report(ids['Label the seed tins']!, 'The first labels are printed; only the large tins are left.', t0 + 1_000)
    // Its turn ends on the user (its own status), with a decision letter that says what.
    await updateTask(ids['Order seeds']!, { phase: 'NEED_ACTION' }, { source: 'api' })
    await sendLetter({
      subject: 'Which supplier?', type: 'action_required', markdown: 'A or B?',
      actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { taskId: ids['Order seeds'] },
    } as never)
    await until('the worker needs the user', async () => (await getTask(ids['Order seeds']!)).user_status?.state === 'needs')
    const fresh = (await addTask({ title: 'Fix the fence', project: 'Garden' })).task.id
    await completeTask(ids['Plan the beds']!)
    // A task the lead was never told about finished before it heard of it: not "done" news.
    await completeTask(fresh)

    _resetTeamNoteClaimsForTesting()
    const note = await pendingOrgDigest(LEAD_SID, t0 + 61_000)
    expect(note).not.toBeNull()
    expect(note!.text).toContain('Team update (last note 1 min ago)')
    expect(note!.text).toContain('Needs the user:\n- "Order seeds": Which supplier?')
    expect(note!.text).not.toContain('The first labels are printed')
    // A top-level task's completion reaches the lead as its own notice (sessions/org-follow.ts),
    // riding the same message: the note does not say it again.
    expect(note!.text).not.toContain('Done: "Plan the beds"')
    expect(pendingRiding(LEAD_SID)?.text).toContain('A task you follow, "Plan the beds"')
    expect(note!.text).not.toContain('Fix the fence')
    expect(note!.text).not.toMatch(/\(working[,)]/)
    // Two sends at the same moment: one carries it.
    expect(await pendingOrgDigest(LEAD_SID, t0 + 61_100)).toBeNull()
    await note!.markTold()
    expect(await pendingOrgDigest(LEAD_SID, t0 + 61_200)).toBeNull()
  })

  it('rides the queued row of an ordinary send, and only that one', async () => {
    // Progress words alone: no note.
    await report(ids['Label the seed tins']!, 'Last labels received; sticking them on now.', Date.now())
    _resetTeamNoteClaimsForTesting()
    const quiet = await sendMessageToSession(LEAD_SID, 'Anything new?', { source: 'peer' })
    expect((await getQueue(LEAD_SID)).find((m) => m.id === quiet.id)?.message).not.toContain('outcome="org-update"')
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    // A worker's completion is the note's; a top-level task's rides as its own notice, once.
    await completeTask(ids['Order seeds']!)
    await completeTask(ids['Label the seed tins']!)
    await until('the completion notice rides', async () => ridingKeys(LEAD_SID).includes(ids['Label the seed tins']!))
    _resetTeamNoteClaimsForTesting()
    const sent = await sendMessageToSession(LEAD_SID, 'How is Garden going?', { source: 'peer' })
    const rows = await getQueue(LEAD_SID)
    const row = rows.find((m) => m.id === sent.id)!
    expect(row.message).toContain('outcome="org-update"')
    expect(row.message).toContain('Done: "Order seeds"')
    expect(row.message).not.toContain('Done: "Label the seed tins"')
    expect(row.message.match(/A task you follow, "Label the seed tins"/g)).toHaveLength(1)
    expect(row.message).not.toContain('Last labels received')
    // The note goes in front of the message, in the same row.
    expect(row.message.indexOf('outcome="org-update"')).toBeLessThan(row.message.indexOf('How is Garden going?'))
    const again = await sendMessageToSession(LEAD_SID, 'And the fence?', { source: 'peer' })
    const second = (await getQueue(LEAD_SID)).find((m) => m.id === again.id)
    // A repeat may collapse onto the queued row; a row of its own carries no second note.
    if (second && second.id !== row.id) expect(second.message).not.toContain('outcome="org-update"')
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
  })

  it('a first look that told nothing starts no hour', async () => {
    _setTeamNoteGapMsForTesting()
    try {
      const quietLead = (await ensureProjectLead('Pond')).id
      const sid = '88888888-9999-4aaa-8bbb-cccccccccccc'
      await createSessionRecord(sid, quietLead, 'Pond', WALNUT_HOME)
      // A worker, as 'Order seeds' is: a top-level task's completion rides the lead's next
      // message as its own notice and leaves the note (the test above), and on a loaded runner
      // that notice was recorded before this read, so the note said nothing (2026-11-02, CI).
      const pond = (await addTask({ title: 'Keep the pond clear', project: 'Pond' })).task.id
      const pump = (await addTask({ title: 'Clean the pump', project: 'Pond', parent_task_id: pond })).task.id
      const t0 = Date.now()
      _resetTeamNoteClaimsForTesting()
      expect(await pendingOrgDigest(sid, t0)).toBeNull()
      await completeTask(pump)
      _resetTeamNoteClaimsForTesting()
      const note = await pendingOrgDigest(sid, t0 + 5 * 60_000)
      expect(note?.text).toContain('Done: "Clean the pump"')
      await note!.markTold()
    } finally {
      _setTeamNoteGapMsForTesting(0)
    }
  })

  it('any other session never gets one', async () => {
    const other = '44444444-5555-4666-8777-888888888888'
    await createSessionRecord(other, ids['Label the seed tins']!, 'Garden', WALNUT_HOME)
    expect(await pendingOrgDigest(other)).toBeNull()
  })
})

describe('the hour between notes', () => {
  afterAll(() => { _setTeamNoteGapMsForTesting(0) })

  it('a note with nothing to act on waits an hour after the last, then carries all that piled up; a wait on the lead goes at once', async () => {
    _setTeamNoteGapMsForTesting()
    // Two hours after the note the case before told, on the clock the plan reads.
    const t0 = Date.now() + 2 * 60 * 60_000
    // A note just went out.
    // The lead's own workers: their news is the note's (a top-level task's rides as its own notice).
    const a = (await addTask({ title: 'Mulch the path', project: 'Garden', parent_task_id: leadId })).task.id
    await updateTask(a, { phase: 'NEED_ACTION' }, { source: 'api' })
    await sendLetter({ subject: 'Bark or straw?', type: 'action_required', markdown: 'Which?', actions: [{ id: 'b', label: 'Bark' }], sender: { taskId: a } } as never)
    await until('it needs the user', async () => (await getTask(a)).user_status?.state === 'needs')
    _resetTeamNoteClaimsForTesting()
    const first = await pendingOrgDigest(LEAD_SID, t0)
    expect(first?.text).toContain('"Mulch the path": Bark or straw?')
    await first!.markTold()
    // Something done ten minutes later is held, and so is a second thing at forty minutes.
    await completeTask(a)
    _resetTeamNoteClaimsForTesting()
    expect(await pendingOrgDigest(LEAD_SID, t0 + 10 * 60_000)).toBeNull()
    const b = (await addTask({ title: 'Sharpen the shears', project: 'Garden', parent_task_id: leadId })).task.id
    await updateTask(b, { phase: 'NEED_ACTION' }, { source: 'api' })
    await sendLetter({ subject: 'New blades?', type: 'action_required', markdown: 'Buy?', actions: [{ id: 'y', label: 'Yes' }], sender: { taskId: b } } as never)
    await until('it needs the user', async () => (await getTask(b)).user_status?.state === 'needs')
    _resetTeamNoteClaimsForTesting()
    expect(await pendingOrgDigest(LEAD_SID, t0 + 40 * 60_000)).toBeNull()
    // An hour after the last note: one note with both.
    _resetTeamNoteClaimsForTesting()
    const hour = await pendingOrgDigest(LEAD_SID, t0 + 60 * 60_000 + 1_000)
    expect(hour?.text).toContain('Done: "Mulch the path"')
    expect(hour?.text).toContain('"Sharpen the shears": New blades?')
    await hour!.markTold()
    // A worker waiting on the lead a minute later is not held.
    const c = (await addTask({ title: 'Oil the hinge', project: 'Garden', parent_task_id: leadId })).task.id
    await updateTask(c, { phase: 'WAITING' }, { source: 'api' })
    await updateTaskRaw(c, { status_report: { state: 'done', now: 'Oiled both hinges.', at: new Date(Date.now() + 1_000).toISOString() } }, { emitEvent: true, source: 'status-report' })
    await until('the worker waits on its lead', async () => (await getTask(c)).user_status?.kind === 'lead')
    _resetTeamNoteClaimsForTesting()
    const now = await pendingOrgDigest(LEAD_SID, t0 + 61 * 60_000 + 1_000)
    expect(now?.text).toContain('Waiting on you:')
    expect(now?.text).toContain('"Oil the hinge"')
    await now!.markTold()
    await completeTask(b)
    await completeTask(c)
    _resetTeamNoteClaimsForTesting()
    // Leaves the next cases a told state with these gone.
    const rest = await pendingOrgDigest(LEAD_SID, t0 + 3 * 60 * 60_000)
    await rest?.markTold()
  })
})

describe('what reaches the lead without a message from anyone', () => {
  it('a worker that waits on the lead wakes it with the note, once', async () => {
    // The watcher's own timer stays long here, so the test's call is the one that tells it.
    _setLeadWaitClocksForTesting(10 * 60_000, 0)
    const hose = (await addTask({ title: 'Check the hose', project: 'Garden', parent_task_id: leadId })).task.id
    // Its turn said it is done, which parks it for its lead to check the result
    // (sessions/report-phase.ts), and the status says on whom it waits (src/core/user-status.ts).
    await updateTask(hose, { phase: 'WAITING' }, { source: 'api' })
    await updateTaskRaw(hose, { status_report: { state: 'done', now: 'The hose holds; replaced one clamp.', at: new Date(Date.now() + 1_000).toISOString() } },
      { emitEvent: true, source: 'status-report' })
    await until('the worker waits on its lead', async () => (await getTask(hose)).user_status?.kind === 'lead')
    _resetTeamNoteClaimsForTesting()
    // Without the write permission (leader switch) no session is woken and the note stays untold.
    const doors = await import('../../src/core/leader/switch/doors.js')
    const asked: string[] = []
    doors.setOutwardDoorChecker((kind, opId) => {
      asked.push(`${kind} ${opId}`)
      throw Object.assign(new Error('not the leader'), { name: 'PermitNotHeld' })
    }, () => false)
    try {
      expect(await tellLead(leadId)).toBe(false)
    } finally {
      doors.setOutwardDoorChecker(null)
    }
    // Other doors may be asked meanwhile (an upload of a task to the companion): only a wake counts here.
    expect(asked.filter((a) => a.startsWith('session-wake '))).toEqual([`session-wake lead-wait:${leadId}`])
    expect((await getQueue(LEAD_SID)).find((m) => m.message.includes('Waiting on you:'))).toBeUndefined()
    // With it, the same wake goes, once.
    expect(await tellLead(leadId)).toBe(true)
    const row = (await getQueue(LEAD_SID)).find((m) => m.message.includes('Waiting on you:'))
    expect(row?.message).toContain('"Check the hose"')
    expect(row?.message).toContain('It said: The hose holds; replaced one clamp.')
    expect(row?.message).toContain('You lead "Garden".')
    // Told: nothing wakes it again for the same wait.
    expect(await tellLead(leadId)).toBe(false)
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    _setLeadWaitClocksForTesting()
  })

  it('another question in the same wait wakes it again, in a message of its own; the same one does not', async () => {
    _setLeadWaitClocksForTesting(10 * 60_000, 0)
    const bed = (await addTask({ title: 'Fill the bed', project: 'Garden', parent_task_id: leadId })).task.id
    await updateTask(bed, { phase: 'WAITING' }, { source: 'api' })
    const began = (await getTask(bed)).phase_changed_at
    let n = 0
    const log = recordTold()
    const asks = async (waiting_on: string) => {
      const at = new Date(Date.now() + ++n * 1_000).toISOString()
      await updateTaskRaw(bed, { status_report: { state: 'waiting', waiting_kind: 'lead', waiting_on, now: 'The frame stands.', at } }, { emitEvent: true, source: 'status-report' })
      await until('the status is read from that report', async () => { const s = (await getTask(bed)).user_status; return s?.kind === 'lead' && statusReportAt(s) === at })
      expect((await getTask(bed)).phase_changed_at, 'the same wait').toBe(began)
      _resetTeamNoteClaimsForTesting()
      return await tellLead(leadId) ? (await log.rowsTo(LEAD_SID)).filter((m) => m.message.includes(`"Fill the bed" (just now): ${waiting_on}`)).map((m) => m.id) : null
    }
    const soil = await asks('Which soil goes in the bed?')
    expect(soil).toHaveLength(1)
    expect(await asks('which soil goes in the bed')).toBeNull()
    const gravel = await asks('May I order the gravel?')
    expect(gravel).toHaveLength(1)
    // Its own id: under the first one's it would be merged into that message.
    expect(gravel).not.toEqual(soil)
    log.stop()
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    await completeTask(bed)
    _setLeadWaitClocksForTesting()
  })

  // A question to the user that stays open past its turn's report keeps the status at Needs you. That must not hide from the lead
  // that the task is done, waits on the lead, or has stopped. `due`: when the lead is due to be woken, minutes from now.
  it.each([
    ['is done', 'Paint the gate', { state: 'done', now: 'The gate is painted.' }, 0, /Waiting on you:\n(?:- .*\n)*- "Paint the gate".*It said: The gate is painted\./],
    ['waits on it', 'Paint the shed', { state: 'waiting', waiting_kind: 'lead', waiting_on: 'the lead, to merge the shed change', now: 'The shed is painted.' }, 0, /Waiting on you:\n(?:- .*\n)*- "Paint the shed".*: the lead, to merge the shed change\. It said: The shed is painted\./],
    ['stopped though its report says it works on', 'Paint the bench', { state: 'working', now: 'The second coat dries.' }, 11, /Waiting on you:\n(?:- .*\n)*- "Paint the bench".*its session stopped before it said it needs anything\. It said: The second coat dries\./],
    ['stopped inside a turn of its own watch', 'Paint the arbor', { state: 'working', now: 'The first coat dries.' }, 2, /Stuck \(nothing will wake it\):\n- "Paint the arbor"|"Paint the arbor" \(stuck: it stopped/],
  ] as const)('a worker with a question open to the user that %s tells the lead, once, and his Needs you keeps the question', async (_what, title, said, due, line) => {
    _setLeadWaitClocksForTesting(10 * 60_000, 0, 60_000)
    const sid = `55555555-6666-4777-8888-${Buffer.from(title).toString('hex').slice(-12)}`, ask = `Which green for "${title}"?`
    const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
    await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
    const stuck = title === 'Paint the arbor'
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await updateTaskRaw(id, { session_id: sid, phase: 'IN_PROGRESS' } as never, { source: 'test' })
    const { setTaskReport } = await import('../../src/core/sessions/report-set.js')
    const self = { sessionId: sid, taskId: id } as never
    await setTaskReport(id, { state: 'needs', ask, user_kind: 'user_own', user_kind_why: 'it is his own garden' }, self)
    await until('it asks him', async () => (await getTask(id)).user_status?.ask === ask)
    _resetTeamNoteClaimsForTesting()
    // The question alone is no wait on the lead.
    expect(await tellLead(leadId, Date.now() + due * 60_000)).toBe(false)
    const { withOpenQuestion } = await import('../../src/core/open-ask-kept.js')
    const { applyReportPhase } = await import('../../src/core/sessions/report-phase.js')
    // Its next turn's end, as the status question stores it.
    const turnEnds = async () => {
      const at = new Date().toISOString(), prev = (await getTask(id)).status_report!
      const { report: stored, kept } = withOpenQuestion({ ...said, at, session_id: sid }, prev, {}, `task:${id}`, at)
      expect(kept).toBe(true)
      await updateTaskRaw(id, { status_report: stored, ...(stuck ? { phase: 'IN_PROGRESS' } : {}) } as never, { emitEvent: true, source: 'status-report' })
      if (!stuck) await applyReportPhase(id, sid, stored, Date.now())
      await until('its work stands beside the question', async () => !!(await getTask(id)).user_status?.work)
    }
    await turnEnds()
    expect((await getTask(id)).user_status).toMatchObject({ state: 'needs', ask, work: { state: 'waiting', kind: stuck ? 'stuck' : 'lead' } })
    _resetTeamNoteClaimsForTesting()
    expect(await tellLead(leadId, Date.now() + due * 60_000)).toBe(true)
    const text = (await getQueue(LEAD_SID)).map((m) => m.message).join('\n')
    expect(text).toMatch(line)
    expect(text.split(ask).length - 1, 'the question itself is told once').toBeLessThanOrEqual(1)
    _resetTeamNoteClaimsForTesting()
    expect(await tellLead(leadId, Date.now() + (due + 2) * 60_000)).toBe(false)
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    await completeTask(id)
    _setLeadWaitClocksForTesting()
  })

  // 2026-12-25: a lead was listed one unchanged task five times in a night, once per fire of its triggers.
  it('its own trigger\'s turns tell the lead nothing again; the turn after a message does', async () => {
    _setLeadWaitClocksForTesting(10 * 60_000, 0)
    const { applySessionPhase } = await import('../../src/core/phase.js')
    const pump = (await addTask({ title: 'Watch the pump', project: 'Garden', parent_task_id: leadId })).task.id
    let turns = 0
    const turn = async (sendSource: string | null, ends: 'WAITING' | 'NEED_ACTION' = 'WAITING') => {
      const now = `The pump runs, look ${++turns}.`
      if (sendSource) await applySessionPhase(pump, 'session:input', 'session-send', { sendSource })
      // The CLI's own turn start: after a send it finds the phase moved already.
      await applySessionPhase(pump, 'session:turn-start', 'session-runner:test')
      expect((await getTask(pump)).phase).toBe('IN_PROGRESS')
      await updateTask(pump, { phase: ends }, { source: 'api' })
      await updateTaskRaw(pump, { status_report: { state: 'done', now, at: new Date(Date.now() + 50).toISOString() } }, { emitEvent: true, source: 'status-report' })
      // This turn's own status, not the one of the turn before that the sync has not replaced yet.
      await until('it waits on its lead', async () => { const s = (await getTask(pump)).user_status; return s?.kind === 'lead' && s.now === now })
    }
    const told = async () => { _resetTeamNoteClaimsForTesting(); return tellLead(leadId) }
    await turn('peer')
    expect(await told()).toBe(true)
    for (let i = 0; i < 3; i++) {
      await turn('routine-trigger')
      expect(await told(), `fire ${i + 1}`).toBe(false)
    }
    await turn('peer')
    expect(await told()).toBe(true)
    // Not parked: a park stays through a turn no message opened.
    await turn('routine-trigger', 'NEED_ACTION')
    expect(await told()).toBe(false)
    // The turn start read first, its send just after: still its own.
    await applySessionPhase(pump, 'session:turn-start', 'session-runner:test')
    await turn('routine-trigger', 'NEED_ACTION')
    expect(await told()).toBe(false)
    await turn(null, 'NEED_ACTION')
    expect(await told(), 'a turn no message opened').toBe(true)
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    await completeTask(pump)
    _setLeadWaitClocksForTesting()
  })

  // 2026-11-13, the org reflection: a worker stopped with its status saying its tests still ran
  // (the watch it waited on had fired), and its lead heard nothing all night.
  it('a stuck worker wakes the lead once it stayed stuck, once', async () => {
    _setLeadWaitClocksForTesting(10 * 60_000, 0, 60_000)
    const sid = '44444444-5555-4666-8777-888888888888'
    const worker = (await addTask({ title: 'Fix the first message label', project: 'Garden', parent_task_id: leadId })).task.id
    await createSessionRecord(sid, worker, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await updateTask(worker, { phase: 'IN_PROGRESS' }, { source: 'api' })
    await updateTaskRaw(worker, {
      session_id: sid,
      status_report: { state: 'working', now: 'Full tests and review still running.', at: new Date(Date.now() - 60 * 60_000).toISOString() },
    }, { emitEvent: true, source: 'status-report' })
    await until('the worker reads stuck', async () => (await getTask(worker)).user_status?.kind === 'stuck')
    _resetTeamNoteClaimsForTesting()
    // Stuck for less than the settle time: Walnut's own recovery may still bring it back.
    expect(await tellLead(leadId)).toBe(false)
    expect(await tellLead(leadId, Date.now() + 2 * 60_000)).toBe(true)
    const row = (await getQueue(LEAD_SID)).find((m) => m.message.includes('Fix the first message label'))
    // Under the later notes' "Stuck" heading, or marked stuck on a first note's line.
    expect(row?.message).toMatch(/Stuck \(nothing will wake it\):\n- "Fix the first message label"|"Fix the first message label" \(stuck: it stopped, and nothing will wake it/)
    // Told: the same stop wakes it no more.
    _resetTeamNoteClaimsForTesting()
    expect(await tellLead(leadId, Date.now() + 4 * 60_000)).toBe(false)
    for (const m of await getQueue(LEAD_SID)) await deleteMessage(LEAD_SID, m.id)
    await completeTask(worker)
    _setLeadWaitClocksForTesting()
  })

  it('a wait the worker told the lead in its own message is no news; one after the lead wrote back is', async () => {
    _setLeadWaitClocksForTesting(10 * 60_000, 0)
    const gate = (await addTask({ title: 'Paint the gate', project: 'Garden', parent_task_id: leadId })).task.id
    const gateSid = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
    await createSessionRecord(gateSid, gate, 'Garden', WALNUT_HOME)
    // The worker sends its lead the land line, then its turn ends waiting on the lead.
    const up = `<walnut-message kind="peer-note" from="Paint the gate [99999999]" from-task="${gate}" title="Land the gate fix">\nwalnut-cloud land ${gate}\n</walnut-message>`
    await sendMessageToSession(LEAD_SID, 'walnut-cloud land', { source: 'peer', enqueueMessage: up })
    const waitOnLead = async (atMs: number) => {
      // Its turn is over: no process runs (a queued send may have tried to start one).
      await updateSessionRecord(gateSid, { process_status: 'stopped', last_status_change: new Date().toISOString() })
      await updateTask(gate, { phase: 'WAITING' }, { source: 'api' })
      await updateTaskRaw(gate, { status_report: { state: 'done', now: 'Painted; land it please.', at: new Date(atMs).toISOString() } }, { emitEvent: true, source: 'status-report' })
      await until('the worker waits on its lead', async () => (await getTask(gate)).user_status?.kind === 'lead')
    }
    await waitOnLead(Date.now() + 1_000)
    _resetTeamNoteClaimsForTesting()
    expect(await tellLead(leadId)).toBe(false)
    const quiet = await pendingOrgDigest(LEAD_SID)
    expect(quiet?.text ?? '').not.toContain('"Paint the gate"')
    await quiet?.markTold()
    // The lead answers it; the worker's next wait, with nothing new from it, is news and wakes the lead.
    await updateTask(gate, { phase: 'IN_PROGRESS' }, { source: 'api' })
    const down = `<walnut-message kind="peer-note" from="Garden lead [33333333]" from-task="${leadId}" title="Landed">\nLanded; check prod.\n</walnut-message>`
    await sendMessageToSession(gateSid, 'Landed; check prod.', { source: 'peer', enqueueMessage: down })
    await new Promise((r) => setTimeout(r, 20))
    await waitOnLead(Date.now() + 2_000)
    _resetTeamNoteClaimsForTesting()
    expect(await tellLead(leadId)).toBe(true)
    const row = (await getQueue(LEAD_SID)).find((m) => m.message.includes('Waiting on you:') && m.message.includes('"Paint the gate"'))
    expect(row).toBeDefined()
    await completeTask(gate)
    for (const sid of [LEAD_SID, gateSid]) for (const m of await getQueue(sid)) await deleteMessage(sid, m.id)
    _setLeadWaitClocksForTesting()
  })

  it('an ask into a team task from outside the team is the lead\'s to know; the team\'s own is not', async () => {
    const sid = '55555555-6666-4777-8888-999999999999'
    const roses = (await addTask({ title: 'Water the roses', project: 'Garden' })).task.id
    await createSessionRecord(sid, roses, 'Garden', WALNUT_HOME)
    await sendMessageToSession(sid, 'Please also refill the watering can.\nIt runs out by noon.', { source: 'ui' })
    await until('the ask is recorded', async () => (await pendingTeamAsks(leadId)).length === 1)
    // The lead's own message to its worker is the team working.
    const own = `<walnut-message kind="peer-note" from="Garden lead [33333333]" from-task="${leadId}" title="Next step">\nGo on\n</walnut-message>`
    await noteTeamAsk(sid, 'Go on', own, 'peer')
    // The main agent's is from outside.
    const main = '<walnut-message kind="peer-note" from="Main [0000aaaa]" from-task="main-task" title="Check the fence too">\nAlso the fence.\n</walnut-message>'
    await noteTeamAsk(sid, 'Also the fence.', main, 'peer')
    // A test run's words (a phone or browser under automation) are never the user's.
    await withTestRun('ios-uitest', () => noteTeamAsk(sid, 'Water the tulips too.', 'Water the tulips too.', 'mobile'))
    expect((await pendingTeamAsks(leadId)).map((a) => [a.from, a.gist])).toEqual([
      ['the user', 'Please also refill the watering can.'], ['Main', 'Check the fence too'],
    ])
    _resetTeamNoteClaimsForTesting()
    const note = await pendingOrgDigest(LEAD_SID)
    expect(note!.text).toContain('Asked of your teams by others:\n- "Water the roses": the user is talking with it in its own chat (just now): "Please also refill the watering can."; Main added (just now): "Check the fence too"\n')
    await note!.markTold()
    expect(await pendingTeamAsks(leadId)).toEqual([])
    for (const m of await getQueue(sid)) await deleteMessage(sid, m.id)
  })

  it('one question asked over several messages is one line, in the question\'s own words', async () => {
    // A lead's note must not repeat a bare label such as "[Question Q1]" for each message about it.
    const sid = '66666666-7777-4888-9999-aaaaaaaaaaaa'
    const beds = (await addTask({ title: 'Plan the raised beds', project: 'Garden' })).task.id
    await createSessionRecord(sid, beds, 'Garden', WALNUT_HOME)
    const now = new Date().toISOString()
    await updateSessionRecord(sid, { threadMeta: [{ headId: 'head-12', status: 'open', seq: 12, question: 'How deep should the beds be?\nFor carrots.', title: 'Bed depth', updatedAt: now }] })
    const banner = (n: number) => `[Question Q${n}]\nThis message is question ${n} of this conversation. Begin your reply with the line "[Q${n}]" (nothing else on that line) so the reply is filed under question ${n}.\n[/Question Q${n}]`
    // Each one recorded before the next goes in (a recording runs beside its send).
    const counted = async () => (await pendingTeamAsks(leadId)).reduce((n, a) => n + (a.count ?? 1), 0)
    const say = async (text: string, total: number) => {
      await sendMessageToSession(sid, text, { source: 'ui' })
      await until(`${total} messages counted`, async () => (await counted()) === total)
    }
    // The question's first message here is a follow-up: the line still shows the question's own words.
    await say(`${banner(12)}\n\nand for potatoes?`, 1)
    await say(`${banner(12)}\n\nand for carrots?`, 2)
    await say(`${banner(13)}\n\n(Back to the earlier question about \u201cSoil\u201d)\n\n> Mix in compost.\n\nHow much compost?`, 3)
    await say(`${banner(12)}\n\nand for leeks?`, 4)
    await say('(Back to the main conversation)\n\nOrder the timber too.', 5)
    await say('Pine is fine.', 6)
    expect((await pendingTeamAsks(leadId)).map((a) => [a.question ?? null, a.latest ? `${a.gist} / ${a.latest}` : a.gist, a.count ?? 1])).toEqual([
      [13, 'How much compost?', 1], [12, 'How deep should the beds be?', 3], [null, 'Order the timber too. / Pine is fine.', 2],
    ])
    _resetTeamNoteClaimsForTesting()
    const note = await pendingOrgDigest(LEAD_SID)
    const asked = note!.text.slice(note!.text.indexOf('Asked of your teams by others:'))
    // One line for the task, however many questions and messages it was.
    expect(asked).toMatch(/^Asked of your teams by others:\n- "Plan the raised beds": the user is talking with it in its own chat \(6 messages, the latest just now\): "Pine is fine\."\n(?!- "Plan)/)
    expect(note!.text).not.toContain('[Question')
    // A message that comes in while the note is on its way is not cleared with it: the next note tells it.
    await say('And stain it.', 7)
    await note!.markTold()
    expect((await pendingTeamAsks(leadId)).map((a) => [a.gist, a.count, a.latest])).toEqual([['And stain it.', 1, undefined]])
    _resetTeamNoteClaimsForTesting()
    const next = await pendingOrgDigest(LEAD_SID)
    expect(next!.text).toContain('- "Plan the raised beds": the user is talking with it in its own chat (just now): "And stain it."\n')
    await next!.markTold()
    expect(await pendingTeamAsks(leadId)).toEqual([])
    for (const m of await getQueue(sid)) await deleteMessage(sid, m.id)
  })

  it('what the user said in a task\'s own chat that the task answered is no ask of the team', async () => {
    const sid = '77777777-8888-4999-aaaa-bbbbbbbbbbbb'
    const hedge = (await addTask({ title: 'Trim the hedge', project: 'Garden' })).task.id
    await createSessionRecord(sid, hedge, 'Garden', WALNUT_HOME)
    await sendMessageToSession(sid, 'Keep it at waist height.', { source: 'ui' })
    await until('the ask is recorded', async () => (await pendingTeamAsks(leadId)).some((a) => a.taskId === hedge))
    // A failed delivery or a reap moves the session's status, which is no answer: still listed.
    await updateSessionRecord(sid, { process_status: 'idle', last_status_change: new Date(Date.now() + 1000).toISOString() })
    _resetTeamNoteClaimsForTesting()
    const before = await pendingOrgDigest(LEAD_SID)
    expect(before?.text ?? '').toContain('"Trim the hedge": the user is talking with it in its own chat')
    _resetTeamNoteClaimsForTesting()
    // Its turn-end report came after the message: it answered.
    // A report read after the message about a turn that ended before it answers nothing.
    await updateTaskRaw(hedge, { status_report: { state: 'done', now: 'Trimmed', at: new Date(Date.now() + 1000).toISOString(), turn_ended_at: new Date(Date.now() - 60_000).toISOString() } })
    _resetTeamNoteClaimsForTesting()
    const stale = await pendingOrgDigest(LEAD_SID)
    expect(stale?.text ?? '').toContain('"Trim the hedge": the user is talking with it in its own chat')
    await updateTaskRaw(hedge, { status_report: { state: 'done', now: 'Trimmed to waist height', at: new Date(Date.now() + 1000).toISOString(), turn_ended_at: new Date(Date.now() + 1000).toISOString() } })
    _resetTeamNoteClaimsForTesting()
    const note = await pendingOrgDigest(LEAD_SID)
    expect(note?.text ?? '').not.toContain('"Trim the hedge": the user')
    await note?.markTold()
    expect((await pendingTeamAsks(leadId)).some((a) => a.taskId === hedge)).toBe(false)
    for (const m of await getQueue(sid)) await deleteMessage(sid, m.id)
  })

  it('after a compaction the lead reads its teams back in full', async () => {
    const items = await collectOpenItems(LEAD_SID, Date.now(), { afterCompaction: true })
    expect(items.text).toContain('Your teams now, from their own status:')
    expect(items.text).toContain('You lead "Garden".')
    expect(items.text).toContain('"Check the hose"')
  })
})

