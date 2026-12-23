/**
 * A session its host runs (or is about to run) whose task's isolated workspace was released, woken
 * by a message: this leader makes the folder ready before it hands anything to the host, the way the
 * runner's own spawn does (src/providers/session-folder-prep.ts). 2026-11-24: the host's resume of
 * such a session failed with "Working directory no longer exists" on every wake and nothing made
 * the workspace again; the message never reached the model.
 *
 * Real: SessionRunner and its delivery, host-resume, host-judged-send, the session store, the disk
 * queue, judge-of, the folder preparation. Faked: the leader side's requests to the host, the
 * daemon's folder check and status probe (a flag says whether the folder is there), and the
 * workspace remake (it makes the folder, or cannot).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const disk = vi.hoisted(() => ({ present: true, remake: 'present' as 'present' | 'pending' | 'no', checks: [] as Array<{ cwd: string; host?: string }>, remakes: [] as unknown[][], noted: [] as unknown[][], leaderSees: undefined as undefined | 'present' | 'gone' }))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-folder-prep'))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  disconnectAllDaemons: vi.fn(),
  probeDaemonSession: vi.fn(async () => ({ alive: false })),
}))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))
vi.mock('../../src/providers/cwd-check.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkCwdExists: vi.fn(async (cwd: string, host?: string) => {
    disk.checks.push({ cwd, host })
    return disk.present ? { ok: true } : { ok: false, error: `Working directory no longer exists on ${host}: ${cwd}` }
  }),
}))
vi.mock('../../src/core/workspaces/remake.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  remakeForGoneFolder: vi.fn(async (...args: unknown[]) => {
    disk.remakes.push(args)
    if (disk.remake === 'present') disk.present = true
    return disk.remake
  }),
  // A remake on its way is the one Walnut brings the folder back with.
  remakeBringsBack: vi.fn(async () => disk.remake === 'pending'),
}))
vi.mock('../../src/core/sessions/folder-gone.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  noteFolderGone: vi.fn(async (...args: unknown[]) => { disk.noted.push(args); return null }),
}))
// What the leader sees of a host's folder through its daemon (no real ssh in a test); unset: the real look.
vi.mock('../../src/core/daemon-file-reader.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/daemon-file-reader.js')>()
  class SeenReader extends real.DaemonFileReader {
    override async stat(p: string) {
      if (disk.leaderSees === 'present') return { mtimeMs: 0, size: 0 }
      if (disk.leaderSees === 'gone') return null
      return super.stat(p)
    }
  }
  return { ...real, DaemonFileReader: SeenReader }
})

import { SID, harness, probeSetup, probeTeardown, settle, type Harness } from '../helpers/runner-probe-harness.js'
import { _resetHostResumeForTesting } from '../../src/providers/host-resume.js'
import { _resetHostJudgedRunnerForTesting, startOnJudgingHost } from '../../src/providers/host-judged-runner.js'
import { _resetJudgeOfForTesting, judgingHostOf, noteHostJudged, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting, _setHostResumesForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _setHostSwitchForTesting } from '../../src/core/session-channel/resume-hosts.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller, type HostCallBody } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { getTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { noteHostFolderGone } from '../../src/providers/session-folder-prep.js'
import { continueInNewFolder, folderIsBack, sendFolderWaiting } from '../../src/core/sessions/folder-gone.js'
import { parkMessages } from '../../src/core/session-message-queue.js'
import { folderIsBackFor, presentFolderWait } from '../../src/core/sessions/folder-wait.js'
import { FOLDER_COMING_REASON } from '../../src/core/sessions/folder-gone-words.js'
import { CwdMissingError } from '../../src/providers/cwd-check.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const WS = '/work/worktrees/released-ws'
/** The first import of a module a step loads can take a while under a full run: wait on the work, generously. */
const WAIT = { timeout: 10_000 }
const HOST_SID = '50000000-0000-4000-8000-0000000000f1'

function fakeSide() {
  const sent: Array<{ op: string; host: string; body: Record<string, any> }> = []
  const side = {
    startOnHost: async (host: string, body: Record<string, unknown>) => {
      sent.push({ op: 'start', host, body })
      return { ok: true, sessionId: (body.resumeSessionId as string) ?? (body.preassignedSessionId as string) ?? HOST_SID, title: '' }
    },
    sendToHost: async (host: string, body: Record<string, unknown>) => { sent.push({ op: 'send', host, body }); return { ok: true } },
    interruptOnHost: async () => ({ ok: true }),
    callHost: async () => null,
    linked: () => true,
    resyncNow: () => {},
  }
  _setActiveLeaderSideForTesting(side as unknown as LeaderSide)
  return { sent }
}

/** A legacy session of devbox that ended, in its task's released workspace. */
async function legacyAtRest(): Promise<Harness> {
  const h = harness({ running: false })
  Object.assign(h.session, { _active: false, _transport: undefined, pid: null })
  await updateSessionRecord(SID, { host: 'devbox', cwd: WS, process_status: 'stopped', pid: undefined } as never)
  h.runner.init()
  await h.runner.initialized
  await enqueueMessage(SID, 'wake up', { id: 'qm-fp-1', sentBy: 'person' })
  return h
}

/** A session devbox runs and judges, stopped there, in its task's released workspace. */
async function hostJudgedStopped(status: 'stopped' | 'idle' = 'stopped'): Promise<Harness> {
  const h = harness()
  h.runner.init()
  await h.runner.initialized
  await applyHanded({
    hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid: HOST_SID, born: true, patch: { claudeSessionId: HOST_SID, taskId: 'gate-task-b', project: 'p', host: 'devbox', cwd: WS, judge: 'host', process_status: status, startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
  })
  noteHostJudged(HOST_SID, 'devbox')
  return h
}

const send = (sid: string) => bus.emit(EventNames.SESSION_SEND, { sessionId: sid, message: 'wake up' }, ['*'], { source: 'ui' })

beforeEach(async () => {
  await probeSetup()
  await updateConfig({ hosts: { devbox: { hostname: 'devbox' } } } as never)
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetHostResumeForTesting()
  setHostJudgeProbe((host) => host === 'devbox')
  _setHostSwitchForTesting((host) => host === 'devbox')
  _setHostResumesForTesting('devbox', true)
  Object.assign(disk, { present: false, remake: 'present', checks: [], remakes: [], noted: [], leaderSees: undefined })
})
afterEach(async () => {
  _resetHostJudgedRunnerForTesting()
  _setActiveLeaderSideForTesting(null)
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  await probeTeardown()
})

describe('a woken session whose released workspace is made again before its host gets it', () => {
  it('a legacy session at rest: the workspace is made again on the leader, then the resume goes to the host with the message, once', async () => {
    const h = await legacyAtRest()
    const { sent } = fakeSide()
    send(SID)
    await vi.waitFor(() => expect(sent.filter((s) => s.op === 'start')).toHaveLength(1), WAIT)
    expect(disk.remakes).toHaveLength(1)
    expect(disk.remakes[0].slice(0, 3)).toEqual(['gate-task', WS, 'devbox'])
    expect(disk.remakes[0][3]).toMatchObject({ resume: true })
    // Checked on the host (with its target), not on this machine's disk.
    expect(disk.checks.every((c) => c.host === 'devbox' && c.cwd === WS)).toBe(true)
    expect(sent[0].body.queued).toEqual([{ id: 'qm-fp-1', message: 'wake up', sentBy: 'person' }])
    await vi.waitFor(async () => expect(await getQueue(SID)).toEqual([]), WAIT)
    expect(judgingHostOf(SID)).toBe('devbox')
    await settle(60)
    expect(sent.filter((s) => s.op === 'start')).toHaveLength(1)
    expect(h.resumes).toEqual([])
  })

  it('a legacy session whose folder cannot be made again stays legacy: delivered here, nothing goes to the host', async () => {
    disk.remake = 'no'
    const h = await legacyAtRest()
    const { sent } = fakeSide()
    send(SID)
    await vi.waitFor(() => expect(disk.remakes.length).toBeGreaterThan(0), WAIT)
    // Its legacy delivery runs here, whose own spawn takes the folder-gone way.
    await vi.waitFor(() => expect(h.resumes).toHaveLength(1), WAIT)
    expect(sent.filter((s) => s.op === 'start')).toEqual([])
    expect(judgingHostOf(SID)).toBeNull()
  })

  it('a host-judged session stopped on its host: the send makes the workspace again first, then its line goes to the host once', async () => {
    await hostJudgedStopped()
    const { sent } = fakeSide()
    await enqueueMessage(HOST_SID, 'wake up', { id: 'qm-fp-2', sentBy: 'person' })
    send(HOST_SID)
    await vi.waitFor(() => expect(sent.filter((s) => s.op === 'send')).toHaveLength(1), WAIT)
    expect(disk.remakes).toHaveLength(1)
    expect(disk.remakes[0].slice(0, 3)).toEqual(['gate-task-b', WS, 'devbox'])
    expect(sent[0].body.queued).toEqual([{ id: 'qm-fp-2', message: 'wake up', sentBy: 'person' }])
    await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]), WAIT)
    await settle(60)
    expect(sent.filter((s) => s.op === 'send')).toHaveLength(1)
  })

  it('a host-judged session whose folder cannot be made again: its line parks here the folder-gone way, nothing goes', async () => {
    disk.remake = 'no'
    await hostJudgedStopped()
    const { sent } = fakeSide()
    const errors: unknown[] = []
    bus.subscribe('test-folder-prep', (e) => { if (e.name === EventNames.SESSION_ERROR) errors.push(e.data) }, { global: true, interest: [EventNames.SESSION_ERROR] })
    await enqueueMessage(HOST_SID, 'wake up', { id: 'qm-fp-3', sentBy: 'person' })
    send(HOST_SID)
    await vi.waitFor(async () => expect((await getQueue(HOST_SID)).map((m) => `${m.id}:${m.status}`)).toEqual(['qm-fp-3:parked']), WAIT)
    const [row] = await getQueue(HOST_SID)
    expect((row as { parkedReason?: string }).parkedReason).toMatch(/Working directory no longer exists/)
    await vi.waitFor(() => expect(disk.noted).toEqual([[HOST_SID, { cwd: WS, host: 'devbox' }]]), WAIT)
    await vi.waitFor(() => expect(errors).toEqual([expect.objectContaining({ sessionId: HOST_SID, errorKind: 'delivery_failed', parked: true })]), WAIT)
    expect(sent).toEqual([])
    bus.unsubscribe('test-folder-prep')
  })

  it('a host-judged send never waits for the remake: its line waits parked here, quietly, and goes once the workspace is there', async () => {
    disk.remake = 'pending'
    await hostJudgedStopped()
    const { sent } = fakeSide()
    const errors: unknown[] = []
    const exits: Array<{ step: string; why?: string; via?: string }> = []
    bus.subscribe('test-folder-prep-exits', (e) => { exits.push(...Object.values((e.data as { exits: Record<string, { step: string }> }).exits)) }, { global: true, interest: [EventNames.SESSION_QUEUE_LEFT] })
    bus.subscribe('test-folder-prep-pending', (e) => { if (e.name === EventNames.SESSION_ERROR) errors.push(e.data) }, { global: true, interest: [EventNames.SESSION_ERROR] })
    try {
      await enqueueMessage(HOST_SID, 'wake up', { id: 'qm-fp-5', sentBy: 'person' })
      send(HOST_SID)
      await vi.waitFor(async () => expect((await getQueue(HOST_SID)).map((m) => `${m.id}:${m.status}`)).toEqual(['qm-fp-5:parked']), WAIT)
      // Asked for, never waited for here: the session's command chain (a Stop) is not held behind it.
      expect(disk.remakes[0][3]).toMatchObject({ waitMs: 0, resume: true })
      // The background remake follows it (noteFolderGone: kickRemake), and nothing failed yet.
      await vi.waitFor(() => expect(disk.noted).toEqual([[HOST_SID, { cwd: WS, host: 'devbox' }]]), WAIT)
      expect(errors).toEqual([])
      expect(sent).toEqual([])
      // A wait, never a failure (2026-12-23: ten such rows were recorded as "Working directory no
      // longer exists" for the 13 to 117 s of their remake): in the row, in the ledger, in the chat.
      const [row] = await getQueue(HOST_SID)
      expect(row.parkedReason).toBe(FOLDER_COMING_REASON)
      expect(exits).toEqual([expect.objectContaining({ step: 'parked', via: 'wait', why: FOLDER_COMING_REASON.slice(0, 200) })])
      expect(presentFolderWait(row)).toMatchObject({ status: 'pending', heldReason: expect.stringMatching(/making this session's folder again/) })
      // The remake ends: what waited goes to the host, once.
      disk.present = true
      await folderIsBack(HOST_SID, 'gate-task-b')
      await vi.waitFor(() => expect(sent.filter((s) => s.op === 'send')).toHaveLength(1), WAIT)
      expect(sent[0].body.queued).toEqual([expect.objectContaining({ id: 'qm-fp-5', message: 'wake up' })])
      await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]), WAIT)
      await settle(60)
      expect(sent.filter((s) => s.op === 'send')).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      bus.unsubscribe('test-folder-prep-pending')
      bus.unsubscribe('test-folder-prep-exits')
    }
  })

  it('a remake that fails: the line that waited says the folder is gone, and the task hears it once', async () => {
    disk.remake = 'pending'
    await hostJudgedStopped()
    const { sent } = fakeSide()
    const errors: unknown[] = []
    bus.subscribe('test-folder-prep-failed', (e) => { if (e.name === EventNames.SESSION_ERROR) errors.push(e.data) }, { global: true, interest: [EventNames.SESSION_ERROR] })
    try {
      await enqueueMessage(HOST_SID, 'wake up', { id: 'qm-fp-6', sentBy: 'person' })
      send(HOST_SID)
      await vi.waitFor(async () => expect((await getQueue(HOST_SID))[0]?.parkedReason).toBe(FOLDER_COMING_REASON), WAIT)
      expect(errors).toEqual([])
      // The remake failed while nothing followed it (a restart in between): the clock's look says so.
      disk.remake = 'no'
      disk.leaderSees = 'gone'
      expect(await folderIsBackFor(HOST_SID, Date.now(), { delayMs: () => 0 })).toBe(false)
      const [row] = await getQueue(HOST_SID)
      expect(row).toMatchObject({ status: 'parked', parkedReason: `Working directory no longer exists on devbox: ${WS}` })
      expect(row.folderWait).toBeUndefined()
      expect(presentFolderWait(row).status).toBe('parked')
      await vi.waitFor(() => expect(errors).toEqual([expect.objectContaining({ sessionId: HOST_SID, errorKind: 'delivery_failed', parked: true })]), WAIT)
      // Handed back to the user: a delivery failure's own event moves no phase.
      await vi.waitFor(async () => expect((await getTask('gate-task-b')).phase).toBe('NEED_ACTION'), WAIT)
      expect(sent).toEqual([])
    } finally {
      bus.unsubscribe('test-folder-prep-failed')
    }
  })

  it('a host-judged session whose CLI runs there: a send asks nothing about its folder', async () => {
    await hostJudgedStopped('idle')
    const { sent } = fakeSide()
    await enqueueMessage(HOST_SID, 'more', { id: 'qm-fp-4', sentBy: 'person' })
    send(HOST_SID)
    await vi.waitFor(() => expect(sent.filter((s) => s.op === 'send')).toHaveLength(1), WAIT)
    expect(disk.checks).toEqual([])
    expect(disk.remakes).toEqual([])
  })

  it('a new start on a host in a gone folder that cannot be made again fails here, as the spawn fails it; nothing goes', async () => {
    disk.remake = 'no'
    const { sent } = fakeSide()
    await expect(startOnJudgingHost({ taskId: 'gate-task', message: 'go', host: 'devbox', cwd: WS }, async () => {})).rejects.toBeInstanceOf(CwdMissingError)
    expect(disk.remakes).toHaveLength(1)
    expect(sent).toEqual([])
  })

  it('a new start on a host in a released workspace: made again, then started there', async () => {
    const { sent } = fakeSide()
    await startOnJudgingHost({ taskId: 'gate-task', message: 'go', host: 'devbox', cwd: WS, preassignedSessionId: HOST_SID } as never, async () => {})
    expect(disk.remakes).toHaveLength(1)
    expect(sent.filter((s) => s.op === 'start')).toHaveLength(1)
  })
})

describe('a host that still refuses on a gone folder', () => {
  it('a host-judged session takes the folder-gone way here; a legacy one is its runner\'s own', async () => {
    await hostJudgedStopped()
    await noteHostFolderGone(HOST_SID, `Working directory no longer exists: ${WS}`)
    expect(disk.noted).toEqual([[HOST_SID]])
    await noteHostFolderGone(HOST_SID, 'some other error')
    await noteHostFolderGone(SID, `Working directory no longer exists: ${WS}`)
    expect(disk.noted).toHaveLength(1)
  })

  it('once the folder is back, the host is asked to send what it parked on it (it holds those rows)', async () => {
    await hostJudgedStopped()
    const calls: HostCallBody[] = []
    setRemoteJudgedCaller(async (_host, body) => { calls.push(body); return body.member === 'sendFolderWaiting' ? 2 : null })
    try {
      expect(await folderIsBack(HOST_SID, 'gate-task-b')).toBe(2)
      expect(calls.filter((c) => c.member === 'sendFolderWaiting')).toEqual([expect.objectContaining({ sid: HOST_SID, target: 'lifecycle' })])
    } finally {
      setRemoteJudgedCaller(null)
    }
  })

  it('on the host: what it parked on the gone folder goes out again, and nothing it parked for another reason', async () => {
    harness({ running: false })
    await enqueueMessage(SID, 'parked on the folder', { id: 'qm-fp-h1', sentBy: 'person' })
    await enqueueMessage(SID, 'parked by a stop', { id: 'qm-fp-h2', sentBy: 'person' })
    const rows = await getQueue(SID)
    await parkMessages([rows[0]], `Working directory no longer exists: ${WS}`)
    await parkMessages([rows[1]], 'Stopped by the user')
    const kicks: unknown[] = []
    bus.subscribe('test-folder-back-kick', (e) => { if (e.name === EventNames.SESSION_SEND) kicks.push(e.data) }, { global: true, interest: [EventNames.SESSION_SEND] })
    try {
      expect(await sendFolderWaiting(SID, null, null)).toBe(1)
      expect((await getQueue(SID)).map((m) => `${m.id}:${m.status}`)).toEqual(['qm-fp-h1:pending', 'qm-fp-h2:parked'])
      await vi.waitFor(() => expect(kicks).toEqual([expect.objectContaining({ sessionId: SID })]), WAIT)
    } finally {
      bus.unsubscribe('test-folder-back-kick')
    }
  })
})

describe('a session its host judges, whose folder in its task directory is gone (2026-12-08)', () => {
  // Its folder fields are the host's (session-row-owner.ts): a move made here carried the history but
  // not the folder. The move goes to the host, which writes the row, and the leader takes its answer.
  const OWN = '/home/me/.local/state/open-walnut/tasks/gate-task-b'
  const CLONE = `${OWN}/walnut`
  // The leader sees the clone gone through the host's daemon; it is no workspace of the task.
  beforeEach(() => { Object.assign(disk, { leaderSees: 'gone', remake: 'no' }) })

  it('the move goes to the host; the leader takes the new folder into its copy and sends what it parked', async () => {
    await hostJudgedStopped()
    await applyHanded({ hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 2 }, rows: [{ sid: HOST_SID, patch: { cwd: CLONE } }] })
    await enqueueMessage(HOST_SID, 'parked on the leader', { id: 'qm-fp-c1', sentBy: 'person' })
    await parkMessages([(await getQueue(HOST_SID))[0]], `Working directory no longer exists on devbox: ${CLONE}`)
    const calls: HostCallBody[] = []
    const folderMoved = { from: CLONE, to: OWN, at: new Date().toISOString(), by: 'walnut:task-dir', why: 'task-dir' }
    setRemoteJudgedCaller(async (_host, body) => {
      calls.push(body)
      if (body.member === 'continueFolderHere') return { result: { status: 'continued', sessionId: HOST_SID, cwd: OWN, from: CLONE, history: 'kept', sent: 0 }, folderMoved }
      return 0
    })
    try {
      const r = await continueInNewFolder(HOST_SID, { by: 'walnut:task-dir', why: 'task-dir' })
      expect(r).toMatchObject({ status: 'continued', cwd: OWN, from: CLONE })
      // The host is told the folder this leader saw, so a late or second ask never moves it twice.
      expect(calls.filter((c) => c.member === 'continueFolderHere')).toEqual([expect.objectContaining({ sid: HOST_SID, target: 'lifecycle', args: [expect.objectContaining({ expectFrom: CLONE, pick: 'waited', why: 'task-dir' })] })])
      const row = await getSessionByClaudeId(HOST_SID)
      expect(row?.cwd).toBe(OWN)
      expect(row?.folderMoved).toMatchObject({ from: CLONE, to: OWN, why: 'task-dir' })
      // What this leader parked goes out, the notice first.
      const q = await getQueue(HOST_SID)
      expect(q.map((m) => m.status)).toEqual(['pending'])
      expect(q[0].message).toMatch(/outcome="folder-moved"[\s\S]*parked on the leader/)
      // Told in this copy, so the next message this leader queues does not carry it again.
      expect((await getSessionByClaudeId(HOST_SID))?.folderMoved?.told).toBe(true)
    } finally {
      setRemoteJudgedCaller(null)
    }
  })

  it('a late answer never moves back a row that moved on meanwhile', async () => {
    await hostJudgedStopped()
    await applyHanded({ hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 2 }, rows: [{ sid: HOST_SID, patch: { cwd: CLONE } }] })
    const NEWER = `${OWN}/elsewhere`
    setRemoteJudgedCaller(async (_host, body) => {
      if (body.member !== 'continueFolderHere') return 0
      // The channel's row record lands while the answer is on its way.
      await applyHanded({ hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 3 }, rows: [{ sid: HOST_SID, patch: { cwd: NEWER } }] })
      return { result: { status: 'continued', sessionId: HOST_SID, cwd: OWN, from: CLONE, history: 'kept', sent: 0 } }
    })
    try {
      await continueInNewFolder(HOST_SID, { by: 'walnut:task-dir', why: 'task-dir' })
      expect((await getSessionByClaudeId(HOST_SID))?.cwd).toBe(NEWER)
    } finally {
      setRemoteJudgedCaller(null)
    }
  })

  it('the host saw the folder there: what this leader parked on it goes from here', async () => {
    await hostJudgedStopped()
    await applyHanded({ hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 2 }, rows: [{ sid: HOST_SID, patch: { cwd: CLONE } }] })
    await enqueueMessage(HOST_SID, 'parked on the leader', { id: 'qm-fp-c2', sentBy: 'person' })
    await parkMessages([(await getQueue(HOST_SID))[0]], `Working directory no longer exists on devbox: ${CLONE}`)
    setRemoteJudgedCaller(async (_host, body) => {
      if (body.member === 'continueFolderHere') return { error: { message: `The folder ${CLONE} is there`, statusCode: 409, code: 'folder_present' } }
      return 0
    })
    try {
      const r = await continueInNewFolder(HOST_SID, {})
      expect(r).toMatchObject({ status: 'continued', cwd: CLONE, sent: 1 })
      expect((await getQueue(HOST_SID)).map((m) => m.status)).toEqual(['pending'])
      expect((await getSessionByClaudeId(HOST_SID))?.cwd).toBe(CLONE)
    } finally {
      setRemoteJudgedCaller(null)
    }
  })

  it('a host too old for the move answers host_needs_update, and nothing moves here', async () => {
    await hostJudgedStopped()
    await applyHanded({ hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 2 }, rows: [{ sid: HOST_SID, patch: { cwd: CLONE } }] })
    setRemoteJudgedCaller(async (_host, body) => {
      if (body.member === 'continueFolderHere') throw new Error('no_such_member: continueFolderHere')
      return 0
    })
    try {
      await expect(continueInNewFolder(HOST_SID, { by: 'walnut:task-dir', why: 'task-dir' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
      expect((await getSessionByClaudeId(HOST_SID))?.cwd).toBe(CLONE)
    } finally {
      setRemoteJudgedCaller(null)
    }
  })
})
