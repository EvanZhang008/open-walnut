/**
 * Who ended a session, on its record (src/core/sessions/end-cause.ts). Every stop of a whole session
 * goes through one path, and it wrote `user_terminated` by `user` for all of them: a session Walnut
 * ended after its task completed read as one a person stopped (2026-12-29).
 *
 * Real: the session store, terminateSession, the stop coordinator. Stubbed: the host's answer. The
 * last block is the class guard: every caller names who and why, and only end-cause.ts stamps an end
 * as a person's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { blankComments } from '../../helpers/source-literals.js'
import { sourceFiles } from '../../helpers/source-sites.js'

const m = vi.hoisted(() => ({ reply: {} as Record<string, unknown> }))
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-end-cause'))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<object>()),
  getConnectedDaemonConnection: () => ({ connected: true, hasCapability: () => true, send: async () => m.reply }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { personStopped } from '../../../src/core/org/thread-recheck.js'
import { completeTaskSessions, createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { classifySessionError, isRescuableStoppedRecord } from '../../../src/core/session-error-kind.js'
import { askerFrom, endCauseOf, PERSON_BY_TEAM, stopWasAsked } from '../../../src/core/sessions/end-cause.js'
import { handleSessionControlRelay } from '../../../src/core/sessions/session-controls.js'
import { endedByPerson, endedOnPurpose } from '../../../src/core/sessions/ended-since.js'
import { sessionWaitHoldsOff } from '../../../src/core/sessions/endpoint-wait.js'
import { END_DECIDED_REASONS } from '../../../src/core/sessions/owner-stop.js'
import { heldByPersonStop, _resetPersonStopForTesting } from '../../../src/core/sessions/person-stop.js'
import { restartWitness } from '../../../src/core/sessions/restart-death.js'
import { terminateSession } from '../../../src/core/sessions/session-lifecycle.js'
import { sessionStops } from '../../../src/core/sessions/session-stop.js'
import { shutdownCheckApplies } from '../../../src/core/sessions/shutdown-death.js'
import type { SessionRecord } from '../../../src/core/types.js'

const SID = '6e1d4f63-2e5f-4c9b-8d32-6f7a8b9c0d1e'
const CONFIRMED = { ok: true, stopped: true }
const NOT_YET = { ok: false, error: 'stop: process identity changed; no further signals sent' }
const record = async (): Promise<SessionRecord> => (await getSessionByClaudeId(SID))!

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetPersonStopForTesting()
  m.reply = CONFIRMED
  await createSessionRecord(SID, 'task-end', 'Marina', '/w', { host: 'devbox', title: 'Ended', pid: 4242 })
  await updateSessionRecord(SID, { process_status: 'idle', status_reason: 'turn_completed', status_changed_by: 'session-runner' })
})
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('what the record says of an end', () => {
  it('a person who pressed Stop: user_terminated, by the user, and it waits for their word', async () => {
    await terminateSession(SID, { by: 'human', why: 'asked' })
    const rec = await record()
    expect(rec).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(rec.endCause).toBeUndefined()
    expect(endedByPerson(rec)).toBe(true)
    expect(heldByPersonStop(rec)).toBeTruthy()
    expect(personStopped(rec)).toBe(true)
    expect(await sessionWaitHoldsOff(rec)).toBe('person-stopped')
  })

  it.each([
    ['its chat was cleared', 'walnut', 'chat_cleared', false],
    ['another session took its place', 'walnut', 'session_replaced', false],
    ['another task stopped it', 'task:mk1', 'asked', true],
    ['its lead stopped the team', 'task:mk1', 'team_stopped', true],
  ] as const)('%s: who and why, never the user', async (_what, by, why, asked) => {
    await terminateSession(SID, { force: true, by, why })
    const rec = await record()
    expect(rec).toMatchObject({
      process_status: 'stopped', status_reason: 'expected_teardown', status_changed_by: 'system',
      endCause: { by, why }, stopRequest: { state: 'confirmed', by, why },
    })
    expect(rec.status_history![0]).toMatchObject({ reason: 'expected_teardown', changed_by: 'system', endCause: { by, why } })
    expect(endedByPerson(rec)).toBe(false)
    // The process it ended still reports: no late word of it takes the end back.
    expect(endedOnPurpose(rec)).toBe(true)
    expect(heldByPersonStop(rec)).toBeNull()
    // Walnut's own reminders leave alone what someone asked to stop, and nothing else.
    expect(personStopped(rec)).toBe(asked)
    // No recovery brings it back.
    expect(await sessionWaitHoldsOff(rec)).toBe('ended-on-purpose')
    expect(classifySessionError(rec)).toBe('terminal')
    expect(isRescuableStoppedRecord({ ...rec, errorKind: 'infra' })).toBe(false)
    expect(shutdownCheckApplies(rec)).toBe(false)
    expect(restartWitness(rec, 'reconnect', Date.now())).toBeNull()
    expect(END_DECIDED_REASONS.has(rec.status_reason!)).toBe(true)
  })

  it('a person who stopped the team ended it, and the team\'s resume may start it again', async () => {
    // Never 'human': an older host reads that as a Stop only the person's next message ends.
    await terminateSession(SID, { by: PERSON_BY_TEAM, why: 'team_stopped' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(heldByPersonStop(rec)).toBeNull()
  })

  it('a completed or deleted task\'s session stopped by this server says which', async () => {
    await completeTaskSessions([SID], { why: 'task_deleted' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: 'walnut', why: 'task_deleted' } })
    // The cut turn's own end comes after it and writes no idle over it.
    expect(endedOnPurpose(rec)).toBe(true)
  })

  it('a completed task holds its session by the task, not by the end: reopened, a subagent\'s result reaches it', async () => {
    await terminateSession(SID, { force: true, by: 'walnut', why: 'task_completed' })
    await updateSessionRecord(SID, { taskId: undefined })
    expect(await sessionWaitHoldsOff(await record())).toBeNull()
  })

  it('the cause goes when the session runs again', async () => {
    await terminateSession(SID, { force: true, by: 'walnut', why: 'side_thread_ended' })
    await updateSessionRecord(SID, { process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner' })
    await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'idle_timeout', status_changed_by: 'health-monitor' })
    const rec = await record()
    expect(rec.endCause).toBeUndefined()
    expect(endedOnPurpose(rec)).toBe(false)
  })
})

describe('two ends of one session', () => {
  it('a person\'s end stays theirs when Walnut ends or archives the session after it', async () => {
    await terminateSession(SID, { by: 'human', why: 'asked' })
    await terminateSession(SID, { force: true, by: 'walnut', why: 'task_completed' })
    await sessionStops.request(SID, { by: 'walnut', why: 'archived' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(rec.endCause).toBeUndefined()
    expect(endedByPerson(rec)).toBe(true)
  })

  it('a person\'s Stop over Walnut\'s end is theirs', async () => {
    await terminateSession(SID, { force: true, by: 'walnut', why: 'session_replaced' })
    await terminateSession(SID, { by: 'human', why: 'asked' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
    expect(rec.endCause).toBeUndefined()
    expect(endedByPerson(rec)).toBe(true)
  })

  it('another task\'s stop over Walnut\'s own end is that task\'s, and Walnut\'s never over it', async () => {
    await terminateSession(SID, { force: true, by: 'walnut', why: 'start_failed' })
    await terminateSession(SID, { force: true, by: 'task:mk1', why: 'asked' })
    await terminateSession(SID, { force: true, by: 'walnut', why: 'session_replaced' })
    const rec = await record()
    expect(rec.endCause).toEqual({ by: 'task:mk1', why: 'asked' })
    expect(rec.status_history![0]!.endCause).toEqual(rec.endCause)
    expect(personStopped(rec)).toBe(true)
  })

  it('archiving a session that had stopped by itself keeps why it stopped', async () => {
    await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'idle_timeout', status_changed_by: 'health-monitor' })
    await sessionStops.request(SID, { by: 'walnut', why: 'archived' })
    expect(await record()).toMatchObject({ status_reason: 'idle_timeout', status_changed_by: 'health-monitor' })
  })

  it('the CLI\'s own exit, written before the host confirms, does not hide the cause', async () => {
    m.reply = NOT_YET
    await sessionStops.request(SID, { by: 'walnut', why: 'task_completed' })
    await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'snapshot_projection', status_changed_by: 'snapshot' })
    m.reply = CONFIRMED
    await sessionStops.request(SID, { by: 'walnut', why: 'task_completed' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'expected_teardown', endCause: { by: 'walnut', why: 'task_completed' } })
    expect(endedOnPurpose(rec)).toBe(true)
  })
})

describe('a stop its host confirms later', () => {
  it('keeps who asked for it across the wait', async () => {
    m.reply = NOT_YET
    expect(await sessionStops.request(SID, { by: 'task:mk1', why: 'asked' })).toMatchObject({ state: 'pending', by: 'task:mk1', why: 'asked' })
    m.reply = CONFIRMED
    // Whoever tries next, the end is of the stop that was asked.
    await sessionStops.request(SID, { by: 'walnut', why: 'archived' })
    expect((await record()).endCause).toEqual({ by: 'task:mk1', why: 'asked' })
  })

  it('is the person\'s once they press Stop while it waits', async () => {
    m.reply = NOT_YET
    await sessionStops.request(SID, { by: 'walnut', why: 'task_completed' })
    m.reply = CONFIRMED
    await terminateSession(SID, { by: 'human', why: 'asked' })
    expect(await record()).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
  })

  it('one an older Walnut left waiting names nobody: recorded as not known, never as a person\'s, and never resumed by itself', async () => {
    m.reply = CONFIRMED
    await updateSessionRecord(SID, { stopRequest: { id: 'old-stop', requestedAt: new Date().toISOString(), state: 'pending' } })
    await sessionStops.request(SID, { by: 'walnut', why: 'archived' })
    const rec = await record()
    expect(rec).toMatchObject({ status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: 'unknown', why: 'asked' } })
    expect(stopWasAsked(rec)).toBe(true)
  })
})

it('a stop an older leader hands over: its author alone, or nobody, which is not a person', async () => {
  expect(endCauseOf({ by: 'task_completed' })).toEqual({ by: 'walnut', why: 'task_completed' })
  expect(endCauseOf({ by: 'walnut' })).toEqual({ by: 'walnut', why: 'unknown' })
  expect(endCauseOf({ by: 'task:mk1' })).toEqual({ by: 'task:mk1', why: 'asked' })
  await terminateSession(SID, { force: true } as never)
  expect(await record()).toMatchObject({ status_changed_by: 'system', endCause: { by: 'unknown', why: 'asked' } })
  await updateSessionRecord(SID, { process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner' })
  await terminateSession(SID, { force: true, by: 'human' } as never)
  expect(await record()).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
})

describe('a stop the companion relays', () => {
  it.each([
    ['names its asker', { by: 'task:mk1', person: false }, { by: 'task:mk1', why: 'asked' }],
    ['of a build that says only that it was no person', { person: false }, { by: 'agent', why: 'asked' }],
    ['of a build that says nothing', {}, { by: 'unknown', why: 'asked' }],
  ])('%s', async (_name, params, endCause) => {
    await handleSessionControlRelay('terminate', SID, { force: true, ...params })
    expect(await record()).toMatchObject({ status_changed_by: 'system', endCause })
  })

  it.each([['names them', { by: 'human', person: true }], ['of a build before names', { person: true }]])('a person\'s, %s', async (_name, params) => {
    await handleSessionControlRelay('terminate', SID, { force: true, ...params })
    expect(await record()).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user' })
  })

  it('a word that is no name is nobody, and never a person', () => {
    for (const said of [undefined, null, '', ' human', 'a\nb', 'x'.repeat(301), 1, true, {}]) expect(askerFrom(said)).toBe('unknown')
    for (const said of ['human', 'task:mk1', 'agent via host:devbox (unproven)']) expect(askerFrom(said)).toBe(said)
  })
})

describe('the class: no new way of ending a session reads as a person\'s', () => {
  const root = path.resolve(__dirname, '../../..')
  const files = sourceFiles(path.join(root, 'src')).map((f) => ({ file: path.relative(root, f), code: blankComments(readFileSync(f, 'utf8')) }))
  const count = (re: RegExp): Record<string, number> => Object.fromEntries(files
    .map(({ file, code }) => [file, [...code.matchAll(re)].length] as const).filter(([, n]) => n > 0))

  it('only the one stamp, and the runner\'s Stop of a turn, write a person\'s end', () => {
    expect(count(/status_reason: '(?:user_terminated|user_stopped)'/g)).toEqual({ 'src/providers/claude-code-session.ts': 1 })
    // The rest are a Retry and a session gone on in a new folder (they bring a session back, and end none).
    expect(count(/status_changed_by: 'user'/g)).toEqual({
      'src/core/sessions/end-cause.ts': 1, 'src/core/sessions/folder-gone.ts': 1, 'src/core/sessions/session-lifecycle.ts': 2, 'src/providers/claude-code-session.ts': 1,
    })
  })

  it('every caller of the stop says who asked and why', () => {
    const silent = files.flatMap(({ file, code }) => [...code.matchAll(/\b(?:terminateSession|terminateOnHost|sessionStops\.request)\(([^\n]*)/g)]
      .filter((c) => !/^\s*$/.test(c[1]!) && !/\bwhy\b/.test(c[1]!) && !/, (?:opts|cause)\)|\bEndCause\b/.test(c[1]!))
      .map((c) => `${file}: ${c[0].slice(0, 90)}`))
    expect(silent).toEqual([])
  })

  it('every stop that goes to another machine, or is kept for one, carries who asked for it', () => {
    const at: string[] = [], silent: string[] = []
    for (const { file } of files) {
      const text = readFileSync(path.join(root, file), 'utf8')
      if (!/requestedAt|'terminate'|'terminateSession'/.test(text)) continue
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      const names = (o: ts.ObjectLiteralExpression): string[] => o.properties.map((p) => (p.name ? p.name.getText(sf) : p.getText(sf)))
      const note = (what: ts.Node, carries: boolean): void => {
        at.push(file)
        if (!carries) silent.push(`${file}:${sf.getLineAndCharacterOfPosition(what.getStart(sf)).line + 1}`)
      }
      const visit = (n: ts.Node): void => {
        if (ts.isObjectLiteralExpression(n) && names(n).includes('requestedAt')) {
          const own = names(n), parent = n.parent
          // A stop's own fields: on the wire, in a journal, handed to what keeps it, or written on a record. Not the
          // answer to a stop or a withdrawn one (it says the state the stop reached), nor an act that is no stop (an actId).
          const kept = ts.isCallExpression(parent) && /(?:noteStop|\.stop)$/.test(parent.expression.getText(sf))
          const stop = own.includes('stopRequestId') || kept || (own.includes('id') && !own.includes('actId') && !/state: (?:'confirmed'|'failed'|request\.state)/.test(n.getText(sf)))
          if (stop) note(n, /\bby\b/.test(n.getText(sf)))
        }
        if (ts.isCallExpression(n) && n.arguments.some((a) => ts.isStringLiteral(a) && a.text === 'terminate')) note(n, /\bby\b/.test(n.getText(sf)))
        if (ts.isObjectLiteralExpression(n) && /member: 'terminateSession'/.test(n.getText(sf)) && names(n).includes('member')) note(n, /\bby\b/.test(n.getText(sf)))
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    // The doors known today: the companion's route, its ask of a host, that host's journal (two engines), its record here, the relay.
    expect([...new Set(at)]).toEqual(expect.arrayContaining([
      'src/core/leader/host-session-control.ts', 'src/core/offline-handover.ts', 'src/core/session-channel/companion-host-ops.ts',
      'src/providers/daemon-standalone.ts', 'src/providers/offline-host-core.ts', 'src/web/routes/session-stop-v1.ts',
    ]))
    expect(silent, 'say who asked for the stop (sessions/end-cause.ts): `by`, or the session it ends reads as stopped by nobody known').toEqual([])
  })
})
