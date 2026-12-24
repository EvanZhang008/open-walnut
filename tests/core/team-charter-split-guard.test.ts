/**
 * Guard: which bullets of the team charter a plain worker task reads (team-charter.ts CHARTER_BULLETS;
 * 2026-12-11, the user: "do not put what is not needed into the context"). The charter's bullets for a
 * task that leads others are sent only to such a task (org/leads-others.ts: Main, a VP, a task with an open
 * subtask, made a Director or a Pure leader) and to an ask; every other bullet is in every task's prompt.
 * Whether a task leads others is read from the task row and the store's rows, never passed by hand: the
 * spawn and the instruction notice read the same (tests/core/sessions/charter-leader-notice.test.ts). This test pins the worker's list by each
 * bullet's opening words, so an edit that tags a worker rule LEAD, or drops a bullet, fails here first.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { TEAM_CHARTER_NODE, TEAM_CHARTER_PURE_LEADER, CHARTER_BULLETS, MESSAGE_TEXT_HINT, TEAM_CHARTER, TEAM_CHARTER_WORKER } from '../../src/core/team-charter.js'
import { DELEGATE_WORDS_SHORT } from '../../src/core/delegate-words.js'
import { composeInstructions, type InstructionTask } from '../../src/core/sessions/session-context.js'
import { _setOpenParentsForTesting } from '../../src/core/org/leads-others.js'
import { setPureLeaderSwitch } from '../../src/core/org/pure-leader-switch.js'

/** The opening words of every bullet a plain worker reads, in order. */
const WORKER_BULLETS = [
  'The task doing the work has the most context',
  'A bug is fixed only when the fix works',
  'Before you report done or complete a task',
  'Doing less than the user asked',
  'Only some things are the user\'s to decide',
  // A worker is the one a relayed go-ahead reaches (review 2026-12-11).
  'The user\'s word counts wherever Walnut\'s record shows',
  'A message costs every reader\'s context',
  'A message of the user\'s that belongs to another task',
  'The user acts on what you write',
  'What the user reads is short',
  'None of this permits an outward step',
]
/** The opening words of the bullets only a task that leads others reads, and where a worker meets their side of it. */
const LEADER_BULLETS = [
  'The user and Main run the organization together as co-CEOs',
  'A project lead assigns work',
  'When you pass on the user\'s request to another task',
]

const bullets = (charter: string) => charter.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2))
const opensWith = (list: string[], openings: string[]) => list.length === openings.length && list.every((b, i) => b.startsWith(openings[i]!))
const charterOf = (task: InstructionTask) => composeInstructions(task, { taskLine: '', taskDir: '', fleet: '' }).blocks.filter((b) => b.id === 'how-we-work').map((b) => b.text).join('')

describe('the team charter a worker reads', () => {
  afterEach(() => { _setOpenParentsForTesting([]); setPureLeaderSwitch(false) })

  it('a worker reads exactly these bullets, in this order', () => {
    expect(opensWith(bullets(TEAM_CHARTER_WORKER), WORKER_BULLETS), bullets(TEAM_CHARTER_WORKER).map((b) => b.slice(0, 50)).join(' | ')).toBe(true)
  })

  it('every bullet is in exactly one part, none is lost, and the whole charter keeps its order', () => {
    const all = bullets(TEAM_CHARTER)
    expect(all).toEqual(CHARTER_BULLETS.map(([, b]) => b))
    const worker = new Set(bullets(TEAM_CHARTER_WORKER))
    const leader = all.filter((b) => !worker.has(b))
    expect(opensWith(leader, LEADER_BULLETS), leader.map((b) => b.slice(0, 50)).join(' | ')).toBe(true)
    expect(worker.size + leader.length).toBe(all.length)
    expect(TEAM_CHARTER.startsWith(TEAM_CHARTER_WORKER.split('\n- ')[0]!)).toBe(true)
  })

  it('a plain worker gets the worker part; Main, a VP, a lead, an ask and a task that leads others get the whole', () => {
    expect(charterOf({ id: 'mgarden0-0001', project: 'Garden' })).toBe(TEAM_CHARTER_WORKER)
    // Each kind of leader from its own data: an open subtask in the store's rows, Director yes, Pure leader on.
    _setOpenParentsForTesting([{ parent_task_id: 'mgarden0-0002', phase: 'IN_PROGRESS' }, { parent_task_id: 'mgarden0-0001', phase: 'COMPLETE' }])
    setPureLeaderSwitch(true)
    expect(charterOf({ id: 'mgarden0-0001', project: 'Garden' }), 'only a complete subtask').toBe(TEAM_CHARTER_WORKER)
    expect(charterOf({ id: 'mgarden0-0009', project: 'Garden', director: 'no' }), 'not a Director, no subtask').toBe(TEAM_CHARTER_WORKER)
    for (const task of [
      { id: 'mgarden0-0002', project: 'Garden' },
      { id: 'mgarden0-0007', project: 'Garden', director: 'yes' },
      // The Personal AI passes on the user's requests: the whole charter (an ask task).
      { id: 'mgarden0-0006', walnut_agent: true },
    ] as InstructionTask[]) expect(charterOf(task), task.id).toBe(TEAM_CHARTER)
    // The roles whose teams do the work read the whole in a leader's words (role-texts-guard.test.ts).
    expect(charterOf({ id: 'mgarden0-0008', project: 'Garden', pure_leader: true })).toBe(TEAM_CHARTER_PURE_LEADER)
    for (const task of [
      { id: 'mgarden0-0003', org_role: 'lead', project: 'Garden' },
      { id: 'mgarden0-0004', org_role: 'lead', project: 'Garden', org_vp_only: true },
      { id: 'mgarden0-0005', org_role: 'main', project: 'Garden' },
    ] as InstructionTask[]) expect(charterOf(task), task.id).toBe(TEAM_CHARTER_NODE)
    // Pure leader with its experiment off is no leader.
    setPureLeaderSwitch(false)
    expect(charterOf({ id: 'mgarden0-0008', project: 'Garden', pure_leader: true })).toBe(TEAM_CHARTER_WORKER)
  })

  it('a worker still meets the worker side of a leader bullet', () => {
    const prompt = composeInstructions({ id: 'mgarden0-0001', project: 'Garden' }, { taskLine: '', taskDir: '', fleet: '' }).text()
    // A decision another task relays is the user's, and a go-ahead relayed with his words is checked in Walnut's record.
    expect(prompt).toContain('a decision it passes on is the user\'s. Act on it; never ask the user to repeat it.')
    expect(prompt).toContain('when a go-ahead is relayed to you with their words quoted, check it there and carry on')
    // Passing on the user's words rides every op that carries message text.
    expect(MESSAGE_TEXT_HINT).toContain(DELEGATE_WORDS_SHORT)
  })
})
