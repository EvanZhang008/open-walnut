/**
 * A task that asks the user is never parked by Walnut or by its own session (src/core/user-ask-park.ts).
 *
 * 2026-12-02, the org reflection for the Walnut VP: task mvbddhrq-6617 waited on the user's Touch ID
 * with a thread in needs and a 3-minute trigger armed. Its 4-hour clock woke it at 04:28, 08:33 and
 * 12:56 UTC; each time its turn moved it to NEED_ACTION, and minutes later a restart's stored-report
 * pass (report-phase.ts applyStoredReports) parked it again with a new clock, from a report whose
 * state its other thread's wait had turned into "waiting" (status-threads.ts settleStateFromThreads).
 *
 * The class is every write that parks a task, so the rule sits in the two phase writes every writer
 * goes through (task-manager.ts updateTask, updateTaskRaw), and only a person's own pick is let
 * through, by name (byPerson). The ratchets at the end fail when a new way of writing a task's phase
 * appears, or a new writer claims to be a person.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-user-ask-park'))

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, getTask, setPhaseBulk, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { applyStoredReports } from '../../src/core/sessions/report-phase.js'
import { settleStateFromThreads } from '../../src/core/sessions/status-threads.js'
import { findStatusMismatches, handBackAskingPark } from '../../src/core/status-consistency.js'
import { asksUserNow, parkOnUserAsk } from '../../src/core/user-ask-park.js'
import type { StatusReport, UserStatus } from '../../src/core/user-status.js'
import type { Task } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const threadNeeds: UserStatus = { state: 'needs', source: 'thread', ask: 'Press Touch ID on the Mac', threads: { shown: 1, needs: 1, title: 'Old passwords in the browser' } }
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString()

describe('parkOnUserAsk: what a park of a task becomes', () => {
  const base = { phase: 'IN_PROGRESS' as const, org_role: undefined }
  it('a thread waiting on him turns any writer\'s park into Needs you; only his own pick parks it', () => {
    const t = { ...base, user_status: threadNeeds }
    expect(parkOnUserAsk(t, 'WAITING', {})).toBe('NEED_ACTION')
    expect(parkOnUserAsk(t, 'WAITING', { session: true })).toBe('NEED_ACTION')
    expect(parkOnUserAsk({ ...t, phase: 'NEED_ACTION' }, 'WAITING', {})).toBe('keep')
    expect(parkOnUserAsk(t, 'WAITING', { person: true })).toBeNull()
    expect(parkOnUserAsk(t, 'NEED_ACTION', {})).toBeNull()
  })

  it('a fact the caller read fresh wins over the stored count (a thread this turn just answered)', () => {
    expect(parkOnUserAsk({ ...base, user_status: threadNeeds }, 'WAITING', { asksUser: false })).toBeNull()
    expect(parkOnUserAsk(base, 'WAITING', { asksUser: true })).toBe('NEED_ACTION')
  })

  it('the stored row is read for its threads only: a stored report\'s ask may be an older turn\'s', () => {
    const t = { ...base, status_report: { state: 'needs', ask: 'Which supplier gets the seed order?', at: 'x' } as StatusReport }
    expect(asksUserNow(t)).toBe(true)
    expect(parkOnUserAsk(t, 'WAITING', {})).toBeNull()
    // An ask folded under another task's is no ask of its own here.
    expect(asksUserNow({ ...t, status_report: { ...t.status_report!, same_as: 'other' } })).toBe(false)
  })

  it('Main, the leads and a task he snoozed are left as they are', () => {
    expect(parkOnUserAsk({ ...base, org_role: 'lead', user_status: threadNeeds }, 'WAITING', {})).toBeNull()
    expect(parkOnUserAsk({ ...base, org_role: 'main', user_status: threadNeeds }, 'WAITING', {})).toBeNull()
    expect(parkOnUserAsk({ ...base, user_status: threadNeeds, start_date: '2999-01-01' }, 'WAITING', {})).toBeNull()
  })
})

describe('the phase writes', () => {
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
  })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  const asking = async (phase: Task['phase'] = 'NEED_ACTION') => {
    const id = (await addTask({ title: 'Clear the old garden passwords', project: 'Garden' })).task.id
    await updateTaskRaw(id, { phase, user_status: threadNeeds }, { source: 'test', byPerson: true })
    return id
  }

  it('a raw park (a turn\'s report, an idle reap, an error) keeps it Needs you with no clock, its unread mark as it was', async () => {
    const id = await asking()
    await updateTaskRaw(id, { phase: 'WAITING', unread: false }, { source: 'status-report', leaveHeld: true })
    const t = await getTask(id)
    expect(t.phase).toBe('NEED_ACTION')
    expect(t.wait_until).toBeUndefined()
    const running = await asking('IN_PROGRESS')
    await updateTaskRaw(running, { unread: false }, { source: 'test' })
    // A routine's fire turn ending every few minutes: Needs you, never lit again each time.
    await updateTaskRaw(running, { phase: 'WAITING', wait_until: '2026-12-02T16:59:00.000Z' }, { source: 'session:idle-reap' })
    expect(await getTask(running)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
    expect((await getTask(running)).wait_until).toBeUndefined()
  })

  it('a session\'s call and Walnut\'s own \'api\' writes (a set report, a trigger) do not park it; his own pick does', async () => {
    const id = await asking('IN_PROGRESS')
    await updateTask(id, { phase: 'WAITING' }, { source: 'api', actorSid: 'sid-of-its-session', byPerson: true })
    expect((await getTask(id)).phase).toBe('NEED_ACTION')
    await updateTaskRaw(id, { phase: 'IN_PROGRESS' }, { source: 'test' })
    await updateTask(id, { phase: 'WAITING' }, { source: 'api' })
    expect((await getTask(id)).phase).toBe('NEED_ACTION')
    await updateTask(id, { phase: 'WAITING' }, { source: 'api', byPerson: true })
    expect((await getTask(id)).phase).toBe('WAITING')
    const phone = await asking()
    await updateTaskRaw(phone, { phase: 'WAITING' }, { source: 'offline-handover', byPerson: true })
    expect((await getTask(phone)).phase).toBe('WAITING')
  })

  it('a batch park (the phase picker on several tasks) is Needs you for a session or Walnut; his own parks', async () => {
    const bySession = await asking('IN_PROGRESS')
    const byWalnut = await asking('IN_PROGRESS')
    const byHim = await asking('IN_PROGRESS')
    await setPhaseBulk([bySession], 'WAITING', { actorSid: 'sid-of-its-session', byPerson: true })
    await setPhaseBulk([byWalnut], 'WAITING')
    await setPhaseBulk([byHim], 'WAITING', { byPerson: true })
    expect((await getTask(bySession)).phase).toBe('NEED_ACTION')
    expect((await getTask(byWalnut)).phase).toBe('NEED_ACTION')
    expect((await getTask(byHim)).phase).toBe('WAITING')
  })

  it('a task that asks nothing parks as before, with the default clock', async () => {
    const id = (await addTask({ title: 'Wait for the seed delivery', project: 'Garden' })).task.id
    await updateTaskRaw(id, { phase: 'IN_PROGRESS' }, { source: 'test' })
    await updateTaskRaw(id, { phase: 'WAITING' }, { source: 'status-report' })
    const t = await getTask(id)
    expect(t.phase).toBe('WAITING')
    expect(t.wait_until).toBeTruthy()
  })

  it('the incident: a restart\'s stored-report pass no longer parks it again', async () => {
    const id = await asking()
    // Its thread that waits on his Touch ID, in the thread store the report's writers read.
    const { openNodeThread } = await import('../../src/core/org/threads-store.js')
    await openNodeThread(id, {
      title: 'Old passwords in the browser', text: 'Press Touch ID on the Mac', reply: 'The browser asks for Touch ID before it shows the saved passwords.', from: 'node', state: 'needs',
      ask: 'Press Touch ID on the Mac', options: [{ label: 'I pressed it', recommended: true }], user_kind: 'user_own', user_kind_why: 'only his finger can pass the Touch ID check',
    }, `task:${id}`)
    // As on 12-02: its session set NEED_ACTION at 12:56:03, its turn ended at 12:56:07, its report came at 12:56:17.
    const report = { state: 'waiting', at: ago(50), turn_ended_at: ago(60), from_threads: true, waiting_kind: 'outside', waiting_on: 'The password extension saves passkeys' } as StatusReport
    await updateTaskRaw(id, { status_report: report, phase_changed_at: ago(64) }, { source: 'test' })
    await applyStoredReports()
    const t = await getTask(id)
    expect(t.phase).toBe('NEED_ACTION')
    expect(t.wait_until).toBeUndefined()
  })

  it('a park its own report made under an older build is found by the status check and handed back; his own is left', async () => {
    const old = ago(3600)
    const id = await asking()
    // As an older build stored it: parked by its turn's own report (the report as new as the park).
    const report = { state: 'waiting', at: ago(3590), waiting_kind: 'outside', waiting_on: 'The password extension saves passkeys' } as StatusReport
    await updateTaskRaw(id, { status_report: report, phase: 'WAITING', wait_until: '2026-12-02T16:59:00.000Z' }, { source: 'test', byPerson: true })
    const t = await getTask(id)
    const check = (x: Task) => findStatusMismatches([{ ...x, updated_at: old, phase_changed_at: old }], { derive: (y) => y.user_status!, outside: async () => true })
    expect((await check(t)).map((m) => m.kind)).toEqual(['parked-asking-user'])
    // His own park of it is his: no waiting report behind it, or one older than the park (he
    // clicked Waiting three minutes after the turn's report).
    expect(await check({ ...t, status_report: undefined })).toEqual([])
    expect(await check({ ...t, status_report: { ...report, at: ago(3780) } })).toEqual([])
    expect(await handBackAskingPark(id)).toBe(true)
    expect(await getTask(id)).toMatchObject({ phase: 'NEED_ACTION' })
    expect((await getTask(id)).wait_until).toBeUndefined()
  })
})

describe('a needs-you whose ask a thread carries stays needs-you', () => {
  const lines = [{ id: 'th-wait', title: 'The password extension saves passkeys', state: 'waiting' as const }]
  it('another thread\'s wait never turns it into Waiting', () => {
    const report = { state: 'needs', at: '2026-12-02T12:56:17.502Z', threads: lines } as StatusReport
    expect(settleStateFromThreads(report, { asksUser: true }).state).toBe('needs')
    // With no thread waiting on him it is the waiting the lines say, as before.
    expect(settleStateFromThreads(report).state).toBe('waiting')
  })
})

describe('every phase write goes through the rule', () => {
  const read = (f: string) => fss.readFileSync(path.join(ROOT, f), 'utf-8')
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const fnBody = (text: string, start: string) => {
    const i = text.indexOf(start)
    expect(i, start).toBeGreaterThanOrEqual(0)
    return text.slice(i, text.indexOf('\n}\n', i))
  }
  const srcFiles = (): string[] => {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const e of fss.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (e.name.endsWith('.ts')) out.push(rel)
      }
    }
    walk('src')
    return out
  }

  it('updateTask and updateTaskRaw both judge a park; the bulk copy writes and the board items path do not', () => {
    const tm = read('src/core/task-manager.ts')
    expect(fnBody(tm, 'export async function updateTask(')).toMatch(/parkOnUserAsk\(task, updates\.phase, \{/)
    expect(fnBody(tm, 'function prepareRawUpdate(')).toMatch(/opts\?\.writer \? parkOnUserAsk\(/)
    // updateTaskRaw and updateTasksRaw (a status pass's chunks) judge their writes by the one rule.
    expect(fnBody(tm, 'function rawPrepareOptions(')).toMatch(/writer: \{ person: opts\?\.byPerson === true && !opts\.actorSid/)
    expect(fnBody(tm, 'function judgeRawRow(')).toMatch(/prepareRawUpdate\(task, patch, rawPrepareOptions\(opts\)\)/)
    expect(fnBody(tm, 'export async function updateTaskRaw(')).toMatch(/judgeRawRow\(task, updates, opts\)/)
    expect(fnBody(tm, 'export async function updateTasksRaw(')).toMatch(/judgeRawRow\(task, row\.patch, /)
    // The other callers: sync pulls and the follower's projection (copies of rows already judged),
    // and board item edits (pins and tiers, never a phase).
    const calls = [...code(tm).matchAll(/prepareRawUpdate\(task, patch(?:, opts)?\)/g)]
    expect(calls).toHaveLength(2)
  })

  it('every in-place phase write in task-manager.ts is a known one, and the batch one judges a park', () => {
    const tm = code(read('src/core/task-manager.ts'))
    // completeTask and toggleComplete (COMPLETE or TODO, never a park: 3), setPhaseBulk (judged: 1),
    // updateTask (judged: 3), a sync plugin's dedup of a row its service already holds (2).
    expect([...tm.matchAll(/\bapplyPhase\(/g)]).toHaveLength(9)
    expect(fnBody(tm, 'export async function setPhaseBulk(')).toMatch(/parkOnUserAsk\(t, phase, \{ person: writer\?\.byPerson === true && !writer\.actorSid \}\)/)
  })

  it('every row write in task-manager.ts is a known one', () => {
    const tm = code(read('src/core/task-manager.ts'))
    const writers = [...tm.matchAll(/UPDATE tasks SET \$\{/g)].map((m) => [...tm.slice(0, m.index).matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].at(-1)?.[1])
    expect(writers).toEqual([
      // The save of the whole store: a stored row's columns that differ (it was the upsert beside it). Each phase in
      // it was written by an applyPhase the test above counts.
      'writeStore',
      // Board edits: project, folder and pins, never a phase.
      'fileTasksLocked',
      // The follower's copy of rows the leader already judged.
      'writeReplicaRows',
      // updateTaskRaw's and updateTasksRaw's, judged there.
      'judgeRawRow',
      'updateTasksBulk',
    ])
    expect(fnBody(tm, 'async function writeStore(')).toMatch(/if \(!stored\) upsertStmt\.run\(bound\);\s*else \{\s*const changes = rowChanges\(stored, bound\);/)
  })

  it('outside task-manager.ts only migrations and the session hook write the phase column, and the hook never parks', () => {
    const files = srcFiles().filter((f) => /UPDATE tasks SET[^`]*\bphase\s*=|'\$\.phase'/s.test(read(f)))
    expect(files.sort()).toEqual(['src/core/task-db.ts', 'src/hooks/shared.ts'])
    expect(code(read('src/hooks/shared.ts'))).not.toMatch(/WAITING/)
  })

  it('only the writers that know a person wrote claim to be one', () => {
    // Each updateTask/updateTaskRaw call read whole (to its closing parenthesis).
    const callsOf = (text: string) => [...text.matchAll(/\bupdateTask(?:Raw)?\(/g)].map((m) => {
      let depth = 0
      for (let i = m.index! + m[0].length - 1; i < text.length; i++) {
        if (text[i] === '(') depth++
        else if (text[i] === ')' && --depth === 0) return text.slice(m.index!, i + 1)
      }
      return text.slice(m.index!)
    })
    // task-manager.ts defines the two writes (their options name it); every other file is a caller.
    const claims = srcFiles().filter((f) => f !== 'src/core/task-manager.ts' && callsOf(code(read(f))).some((c) => /\bbyPerson\b/.test(c)))
    expect(claims.sort()).toEqual([
      // A route with no session caller (the phase picker); a set report with no setter (his own).
      'src/core/sessions/report-set.ts',
      // A phone's vetted pick, a companion op (it judged its own writers), the primary's copied phase.
      'src/core/task-outbox.ts',
      // An away host's replay of a device's write.
      'src/core/offline-merge/apply-fields.ts',
      'src/web/routes/api-v1.ts',
      'src/web/routes/tasks.ts',
    ].sort())
    // A route's caller with no session is the person only by the one rule (person-caller.ts): never a script or a test browser.
    expect(read('src/web/routes/tasks.ts')).toMatch(/: noSessionIsPerson\(req\) \? \{ byPerson: true \} : \{\}\)/)
    expect(read('src/web/routes/api-v1.ts')).toMatch(/: noSessionIsPerson\(req\) \? \{ byPerson: true \} : \{\}\)/)
  })

  it('the writers that decide a park from a report read the ask fresh', () => {
    expect(read('src/core/sessions/report-phase.ts')).toMatch(/asksUserFresh\(task, \{ report \}\)/)
    expect(read('src/core/sessions/report-set.ts')).toMatch(/setter && await asksUserFresh\(/)
    expect(read('src/core/sessions/status-question.ts')).toMatch(/settleStateFromThreads\(report, \{ asksUser \}\)/)
  })
})
