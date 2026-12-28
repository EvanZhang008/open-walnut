/**
 * A wait a lead was told of is told again after any turn but one the task's own trigger or clock
 * opened (src/core/org/own-turns.ts, team-note.ts LEAD_MARK), on the real state file, through the
 * hook every message passes (phase.ts adoptOnInput) and the lead-waits subscriber. 2026-12-25: a
 * lead was listed one unchanged task five times in a night, once for each fire of its own triggers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { Task } from '../../../src/core/types.js'

vi.mock('../../../src/constants.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/constants.js')>(), ...createMockConstants('walnut-told-waits'),
}))
let tasks: Task[] = []
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/task-manager.js')>(), taskStoreSnapshot: async () => tasks,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { _setLeadWaitClocksForTesting, startLeadWaits, stopLeadWaits } from '../../../src/core/org/lead-waits.js'
import { _resetOwnTurnsForTesting, noteTurnInput, noteTurnStart, sameWaitQuestion, toldSameWait, withSameWait } from '../../../src/core/org/own-turns.js'
import { _resetTeamNoteClaimsForTesting, _setTeamNoteGapMsForTesting, pendingTeamNote } from '../../../src/core/org/team-note.js'
import { adoptOnInput } from '../../../src/core/phase.js'

const LEAD = { id: 'vp-1', title: 'Garden VP', phase: 'IN_PROGRESS', org_role: 'lead', project: 'Garden' } as Task
let clock = 0
const stamp = () => new Date((clock += 60_000)).toISOString()
const worker = () => tasks[1]!
function move(patch: Partial<Task>, event: string = EventNames.TASK_UPDATED): void {
  tasks[1] = { ...worker(), phase_changed_at: stamp(), ...patch } as Task
  bus.emit(event, { task: worker() }, ['web-ui'], { source: 'test' })
}
const LEAD_WAIT = { state: 'waiting', kind: 'lead', waitingOn: 'Its lead, to check the result and close it', now: 'Done', at: '' } as Task['user_status']
/** Its turn ends, its report comes: it waits on its lead. */
const endOnLead = (report: Partial<NonNullable<Task['status_report']>> = {}) => {
  move({ phase: 'NEED_ACTION', user_status: { state: 'working', at: stamp() } })
  reportLands(report)
  statusRead()
}
/** Its report is stored; the status on the row is still the one read before it. */
const reportLands = (report: Partial<NonNullable<Task['status_report']>> = {}) =>
  move({ phase_changed_at: worker().phase_changed_at, status_report: { state: 'done', now: `Done at ${stamp()}`, at: stamp(), ...report } as Task['status_report'] })
/** The status is read from the row as it is now: it carries its report's time, as every one does (user-status.ts words). */
const statusRead = (status: Partial<NonNullable<Task['user_status']>> = LEAD_WAIT!) =>
  move({ phase_changed_at: worker().phase_changed_at, user_status: { ...status, at: worker().status_report!.at } as Task['user_status'] })
/** A message into it, as every send reaches phase.ts, then the turn it opens. */
async function turn(source: string): Promise<void> {
  await adoptOnInput(worker().id, source, 'test', worker())
  move({ phase: 'IN_PROGRESS', user_status: { state: 'working', at: stamp() } })
}
/** The next message into the lead: does it list the worker? */
async function listed(): Promise<boolean> {
  _resetTeamNoteClaimsForTesting()
  const note = await pendingTeamNote(LEAD, 's-vp', (clock += 60_000))
  await note?.markTold()
  return !!note?.waitIds.includes('w-1')
}
/** The mark on disk is the wait's time now. */
const settled = () => vi.waitFor(async () => expect(await fsp.readFile(`${WALNUT_HOME}/org/team-notes.json`, 'utf-8'))
  .toContain(`+lead@${worker().phase_changed_at}`), { timeout: 15_000 })

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  clock = Date.now()
  _resetTeamNoteClaimsForTesting()
  _resetOwnTurnsForTesting()
  _setTeamNoteGapMsForTesting(0)
  // The watcher's own wake stays out: each case asks for the note itself.
  _setLeadWaitClocksForTesting(60 * 60_000)
  startLeadWaits({ ephemeral: false })
  tasks = [LEAD, { id: 'w-1', title: 'Worker', project: 'Garden', parent_task_id: LEAD.id } as Task]
  endOnLead()
  expect(await listed(), 'a new wait is told').toBe(true)
  expect(await listed(), 'and told once').toBe(false)
})
afterEach(() => {
  stopLeadWaits()
  _setLeadWaitClocksForTesting()
  _setTeamNoteGapMsForTesting()
})

describe('turns the task opened itself', () => {
  it.each(['routine-trigger', 'trigger-host-delivery', 'wait-until'])('five turns by %s list it no more, a note read mid-turn included', async (source) => {
    for (let i = 0; i < 5; i++) {
      await turn(source)
      if (i % 2) expect(await listed(), `inside turn ${i + 1}`).toBe(false)
      endOnLead()
      expect(await listed(), `after turn ${i + 1}`).toBe(false)
    }
    // On disk, so a restart after them repeats nothing.
    await settled()
    _resetOwnTurnsForTesting()
    expect(await listed()).toBe(false)
  })

  // 2026-12-26, seen on a busy host: the status was read between the turn's phase move and its report, so it said "not started"
  // from the report before; the new report was judged by it, the wait was forgotten, and the lead was woken for it again.
  it.each([
    ['of the report before', { state: 'waiting', kind: 'not-started', waitingOn: 'Not started yet' }, true],
    ['with no report of its own', { state: 'waiting', kind: 'other', waitingOn: 'A message (parked with no clock or watch)' }, false],
  ] as const)('a status read between the turn\'s end and its report, %s, does not end the wait', async (_what, status, dated) => {
    await turn('routine-trigger')
    move({ phase: 'WAITING' })
    if (dated) statusRead(status)
    else move({ phase_changed_at: worker().phase_changed_at, user_status: { ...status } as Task['user_status'] })
    reportLands()
    expect(await listed(), 'its status is not read yet').toBe(false)
    statusRead()
    expect(await listed()).toBe(false)
    await settled()
  })

  it('the phase move its own report makes is the same wait, also when the status was read before the move', async () => {
    await turn('routine-trigger')
    move({ phase: 'NEED_ACTION' })
    reportLands()
    statusRead()
    // The report's own move, seconds later (report-phase.ts applyReportPhase), marked on it (user-status.ts reportWithOwnMove).
    const at = stamp(), report = worker().status_report!
    move({ phase: 'WAITING', phase_changed_at: at, status_report: { ...report, own_move: { moved: at, report: report.at } } as Task['status_report'] })
    expect(await listed()).toBe(false)
    await settled()
  })

  it('a fire into the turn another fire opened changes nothing', async () => {
    await turn('routine-trigger')
    await adoptOnInput('w-1', 'routine-trigger', 'test', worker())
    endOnLead()
    expect(await listed()).toBe(false)
  })

  it('a restart inside such a turn tells it once more, never less', async () => {
    await turn('routine-trigger')
    _resetOwnTurnsForTesting()
    endOnLead()
    expect(await listed()).toBe(true)
    expect(await listed()).toBe(false)
  })

  it('a wait the lead was not told yet stays news', async () => {
    await turn('peer')
    endOnLead()
    await turn('routine-trigger')
    endOnLead()
    expect(await listed()).toBe(true)
  })
})

describe('every other way to a wait on the lead is a new one', () => {
  // Whatever the sender is called: only the three above are known to be the task's own.
  it.each(['peer', 'chat', 'walnut-notify', 'offline-handover', 'offline-peer-delivery', 'some-later-source'])('a message by %s', async (source) => {
    await turn(source)
    endOnLead()
    expect(await listed()).toBe(true)
  })

  it('a message into the turn its trigger opened', async () => {
    await turn('routine-trigger')
    await adoptOnInput('w-1', 'peer', 'test', worker())
    endOnLead()
    expect(await listed()).toBe(true)
  })

  it('it waited on something else in between', async () => {
    await turn('routine-trigger')
    move({ phase: 'WAITING' })
    reportLands({ state: 'waiting' })
    statusRead({ state: 'waiting', kind: 'outside', waitingOn: 'CI' })
    await turn('routine-trigger')
    endOnLead()
    expect(await listed()).toBe(true)
  })

  it('it was completed and opened again', async () => {
    await turn('routine-trigger')
    move({ phase: 'COMPLETE', user_status: { state: 'done', at: stamp() } as Task['user_status'] }, EventNames.TASK_COMPLETED)
    endOnLead()
    expect(await listed()).toBe(true)
  })

  it('a turn no message opened', async () => {
    noteTurnStart(worker())
    move({ phase: 'IN_PROGRESS', user_status: { state: 'working', at: stamp() } })
    endOnLead()
    expect(await listed()).toBe(true)
  })

  it('its trigger brought a question for the lead', async () => {
    await turn('routine-trigger')
    endOnLead({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Roll back or go on?' })
    expect(await listed(), 'it said done before').toBe(true)
    await turn('routine-trigger')
    endOnLead({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Roll back or go on?' })
    expect(await listed(), 'the same question').toBe(false)
    await turn('routine-trigger')
    endOnLead({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Which host first?' })
    expect(await listed(), 'another one').toBe(true)
  })
})

// The words of a status are written anew each turn, so the session itself says whether its wait is the one told.
it('the status question of its own turn shows the words its lead was told, and only then', async () => {
  const ask = { state: 'waiting', waiting_kind: 'lead', waiting_on: 'Roll back  or go on?' } as const
  expect(sameWaitQuestion('w-1'), 'no turn yet').toBe('')
  await turn('wait-until')
  expect(sameWaitQuestion('w-1'), 'a finished task asks for one look, whatever its words').toBe('')
  endOnLead(ask)
  expect(await listed()).toBe(true)
  await turn('wait-until')
  move({ phase: 'NEED_ACTION' })
  expect(sameWaitQuestion('w-1'), 'its turn ended, its report is not in').toContain('"Roll back or go on?"')
  expect(sameWaitQuestion('w-1')).toContain('FOR_USER_WAITING_ON: lead: same.')
  // It says the wait is the same: the report keeps the words its lead was told.
  const said = withSameWait('w-1', { ...ask, waiting_on: 'same', at: stamp() }, undefined)
  expect(said.waiting_on).toBe('Roll back or go on?')
  expect(withSameWait('w-1', { ...ask, at: 'x' }, undefined).waiting_on, 'its own words stay').toBe(ask.waiting_on)
  expect(withSameWait('w-9', { ...ask, waiting_on: 'same', at: 'x' }, { ...ask, at: 'x' }).waiting_on, 'nothing known: the report before').toBe('Roll back or go on?')
  endOnLead({ ...ask, waiting_on: said.waiting_on })
  expect(sameWaitQuestion('w-1'), 'its report is in').toBe('')
  expect(await listed(), 'the same wait').toBe(false)
  await turn('peer')
  expect(sameWaitQuestion('w-1'), 'a turn another task opened').toBe('')
})

it.each([['routine-trigger', false], ['peer', true]] as const)('the turn start is read before its send by %s', async (source, again) => {
  noteTurnStart(worker())
  move({ phase: 'IN_PROGRESS', user_status: { state: 'working', at: stamp() } })
  await adoptOnInput('w-1', source, 'test', worker())
  endOnLead()
  expect(await listed()).toBe(again)
})

it('a status still as it was before the turn does not end the wait early', async () => {
  const before = worker().user_status
  await adoptOnInput('w-1', 'routine-trigger', 'test', worker())
  for (const phase of ['IN_PROGRESS', 'NEED_ACTION'] as const) {
    tasks[1] = { ...worker(), phase, phase_changed_at: new Date((clock += 1_000)).toISOString(), user_status: before } as Task
    bus.emit(EventNames.TASK_UPDATED, { task: worker() }, ['web-ui'], { source: 'test' })
    await new Promise((r) => setImmediate(r))
  }
  endOnLead({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Roll back or go on?' })
  expect(await listed(), 'its new question is told').toBe(true)
})

it('two fires close together: the end of the first turn does not undo the second', async () => {
  await turn('routine-trigger')
  endOnLead()
  // No wait for the first turn's mark to reach the disk.
  await turn('routine-trigger')
  endOnLead()
  expect(await listed()).toBe(false)
})

it('a phase someone set by hand after such a turn is a new wait', async () => {
  await turn('routine-trigger')
  endOnLead()
  expect(await listed()).toBe(false)
  move({ phase: 'WAITING' })
  expect(await listed()).toBe(true)
})

it('what is known of its own turns ends by itself', () => {
  const now = Date.now(); const at = worker().phase_changed_at!
  noteTurnInput(worker(), 'routine-trigger', now)
  expect(toldSameWait('w-1', at, undefined, now + 5 * 60 * 60_000)).toBe(true)
  expect(toldSameWait('w-1', at, undefined, now + 7 * 60 * 60_000)).toBe(false)
})

describe('another question in the same wait', () => {
  const asks = (waiting_on: string) => ({ state: 'waiting', waiting_kind: 'lead', waiting_on }) as Partial<NonNullable<Task['status_report']>>
  const nothingMoved = (did: () => void) => { const at = worker().phase_changed_at; did(); expect(worker().phase_changed_at).toBe(at) }

  it('is told, once, with no turn and no phase move between; the same one again is not', async () => {
    nothingMoved(() => { reportLands(asks('Which soil goes in the bed?')); statusRead() })
    expect(await listed(), 'the finished task asks something now').toBe(true)
    expect(await listed()).toBe(false)
    nothingMoved(() => { reportLands(asks('Which soil goes in the bed?')); statusRead() })
    expect(await listed(), 'the same question, reported again').toBe(false)
    nothingMoved(() => { reportLands(asks('May I order the oak boards?')); statusRead() })
    expect(await listed(), 'another question').toBe(true)
    expect(await listed()).toBe(false)
  })

  it('is no other one for its case, its end marks or its spaces, in the same wait and after a turn of its own', async () => {
    nothingMoved(() => { reportLands(asks('Which soil goes in the bed?')); statusRead() })
    expect(await listed()).toBe(true)
    for (const same of ['which soil goes in the bed', 'Which soil  goes in the bed ?', 'Which soil goes in the BED...', 'Which soil goes in the bed\uff1f']) {
      nothingMoved(() => { reportLands(asks(same)); statusRead() })
      expect(await listed(), same).toBe(false)
    }
    await turn('routine-trigger')
    endOnLead(asks('which soil goes in the bed'))
    expect(await listed(), 'its own turn').toBe(false)
    await settled()
    nothingMoved(() => { reportLands(asks('Which soil goes in the box?')); statusRead() })
    expect(await listed(), 'one word is another question').toBe(true)
  })

  it('waits for the status read from its report: a note before that shows the old words and marks nothing told', async () => {
    reportLands(asks('Which soil goes in the bed?'))
    expect(await listed()).toBe(false)
    statusRead()
    expect(await listed()).toBe(true)
  })

  it('is told when the report comes after the lead was told of a wait with none', async () => {
    await turn('web-ui')
    move({ phase: 'NEED_ACTION', user_status: { ...LEAD_WAIT!, at: stamp() } })
    expect(await listed(), 'its turn ended, no report yet').toBe(true)
    nothingMoved(() => { reportLands(asks('Which soil goes in the bed?')); statusRead() })
    expect(await listed()).toBe(true)
  })

  it('stays told through a turn of its own that asks the same, and a new one after it is told', async () => {
    nothingMoved(() => { reportLands(asks('Which soil goes in the bed?')); statusRead() })
    expect(await listed()).toBe(true)
    await turn('routine-trigger')
    endOnLead(asks('Which soil goes in the bed?'))
    expect(await listed()).toBe(false)
    await settled()
    expect(await listed()).toBe(false)
    nothingMoved(() => { reportLands(asks('May I order the oak boards?')); statusRead() })
    expect(await listed()).toBe(true)
  })

  it('a mark an older release wrote, which names no question, tells nothing again', async () => {
    const file = `${WALNUT_HOME}/org/team-notes.json`, text = await fsp.readFile(file, 'utf-8')
    const old = text.replace(/(\+lead@[^"?]*)\?[^"]*/g, '$1')
    expect(old).not.toBe(text)
    await fsp.writeFile(file, old)
    expect(await listed()).toBe(false)
  })
})
