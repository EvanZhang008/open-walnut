/**
 * May a session's conversation be copied into another session (core/sessions/copy-scope.ts,
 * copy-scope-door.ts)? A host whose copy does not hold the session's task asks its leader. The
 * host's own client speaks over a byte stream into the leader's real door; both sides share one
 * store here, so a task "the copy lacks" is one the host's read is made to miss.
 */
import { randomUUID } from 'node:crypto'
import { duplexPair, type Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-copy-scope'))

import { acceptBackendLeaderStream } from '../../../src/core/plugins/backend-leader-door.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { answerHostCopyScope, installHostCopyScopeAsk } from '../../../src/core/sessions/copy-scope-door.js'
import { COPY_SCOPE_WAIT_MS, copyScopeOf, type CopySource } from '../../../src/core/sessions/copy-scope.js'
import * as taskManager from '../../../src/core/task-manager.js'
import { createBackendLeaderClient, setHostLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { patchLegacyTask } from '../../helpers/router-history-fixtures.js'

const HOST = 'devbox'
let SID = ''
/** Every byte that crossed the link, both ways. */
let wire = ''
let uninstall: () => void

/** The host's link: a stream into the leader's door, as the host key the leader knows it by. */
function linkAs(hostKey: string, linked = true): void {
  setHostLeaderClient(createBackendLeaderClient({
    linked: () => linked,
    open: async () => {
      const [near, far] = duplexPair() as [Duplex, Duplex]
      for (const end of [near, far]) {
        const write = end.write.bind(end) as (...a: unknown[]) => boolean
        end.write = ((chunk: unknown, ...rest: unknown[]) => { wire += String(chunk); return write(chunk, ...rest) }) as typeof end.write
      }
      acceptBackendLeaderStream({ hostKey, machineId: null }, far)
      return near
    },
  }))
}

/**
 * This process is the host, and its copy lacks `id` (a task kept local, or one made seconds ago).
 * The first read of the task is the host's and misses; the reads after it are the leader's, behind the door.
 */
function onHostWithout(id: string): void {
  process.env.WALNUT_HOST_SERVER = '1'
  _resetServerRoleForTesting()
  const real = taskManager.getTask
  let missed = false
  vi.spyOn(taskManager, 'getTask').mockImplementation(async (ref) => {
    if (ref === id && !missed) { missed = true; throw new Error(`No task found matching "${id}"`) }
    return real(ref)
  })
}

/** A task with a session of it on `host`; `router`: the task is a router's. */
async function sessionOfTask(over: { host?: string; router?: boolean; sid?: string; forkedFromSessionId?: string } = {}): Promise<{ taskId: string; source: CopySource }> {
  const { task } = await taskManager.addTask({ title: 'Kept title words', project: 'marina' })
  const sid = over.sid ?? SID
  await createSessionRecord(sid, task.id, 'marina', undefined, { host: over.host ?? HOST, ...(over.forkedFromSessionId ? { forkedFromSessionId: over.forkedFromSessionId } : {}) })
  // A router's task that holds an ordinary conversation is a row older than the write boundary
  // (router/history-write.ts refuses to make one today): the case the rule's read of the task is for.
  if (over.router) patchLegacyTask(task.id, { org_role: 'router' })
  return { taskId: task.id, source: (await getSessionByClaudeId(sid))! }
}

beforeEach(() => {
  SID = randomUUID()
  wire = ''
  uninstall = installHostCopyScopeAsk()
  linkAs(HOST)
})
afterEach(() => {
  uninstall()
  setHostLeaderClient(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete process.env.WALNUT_HOST_SERVER
  _resetServerRoleForTesting()
})

describe('the scope of a conversation for a copy, where this server can read it', () => {
  it('no row of the source says nothing, and a row that names no task is shared', async () => {
    expect(await copyScopeOf(null)).toEqual({ scope: 'shared' })
    expect(await copyScopeOf({ claudeSessionId: SID, taskId: '' })).toEqual({ scope: 'shared', read: 'here' })
  })

  it('a row that carries an area is scoped, before its task is read', async () => {
    const read = vi.spyOn(taskManager, 'getTask')
    expect(await copyScopeOf({ claudeSessionId: SID, taskId: 'any', profile: { areaId: 'area-1', areaRole: 'router' } as never })).toEqual({ scope: 'scoped' })
    expect(read).not.toHaveBeenCalled()
  })

  it('an ordinary task is shared and a router\'s task is scoped, read here: nobody is asked', async () => {
    const plain = await sessionOfTask()
    expect(await copyScopeOf(plain.source)).toEqual({ scope: 'shared', read: 'here' })
    const router = await sessionOfTask({ router: true, sid: randomUUID() })
    expect(await copyScopeOf(router.source)).toEqual({ scope: 'scoped' })
    expect(wire).toBe('')
  })

  it('a task the leader itself cannot read is unreadable, and it asks nobody', async () => {
    const said = await copyScopeOf({ claudeSessionId: SID, taskId: 'no-such-task' })
    expect(said).toMatchObject({ scope: 'unreadable' })
    expect(wire).toBe('')
  })
})

describe('on a host whose copy does not hold the session\'s task', () => {
  it('the leader is asked, with one session id out and one word back', async () => {
    const { taskId, source } = await sessionOfTask()
    onHostWithout(taskId)
    expect(await copyScopeOf(source)).toEqual({ scope: 'shared', read: 'asked' })
    expect(wire).toContain(`{"sessionId":"${SID}"}`)
    expect(wire).toContain('{"scope":"shared"}')
    expect(wire).not.toContain('Kept title')
    expect(wire).not.toContain('marina')
    expect(wire).not.toContain(taskId)
  })

  it('a router\'s task is scoped by the leader\'s word', async () => {
    const { taskId, source } = await sessionOfTask({ router: true })
    onHostWithout(taskId)
    expect(await copyScopeOf(source)).toEqual({ scope: 'scoped' })
    expect(wire).toContain('{"scope":"scoped"}')
  })

  it('the word that came with the start is taken, and nobody is asked', async () => {
    const { taskId, source } = await sessionOfTask()
    onHostWithout(taskId)
    expect(await copyScopeOf(source, { leaderSaid: 'shared' })).toEqual({ scope: 'shared', read: 'handed' })
    expect(wire).toBe('')
  })

  it('a leader that does not say withholds the copy, with why', async () => {
    const { taskId, source } = await sessionOfTask()
    const why = async (): Promise<string> => {
      vi.restoreAllMocks()
      onHostWithout(taskId)
      const said = await copyScopeOf(source)
      expect(said.scope).toBe('unreadable')
      return (said as { why: string }).why
    }
    setHostLeaderClient(null)
    expect(await why()).toContain('no link to the leader')
    linkAs(HOST, false)
    expect(await why()).toContain('the leader did not say')
    // An older leader has no such route.
    linkAs(HOST); uninstall()
    expect(await why()).toMatch(/the leader answered \d+/)
    // It read the task no better than this host did.
    setHostLeaderClient({ call: async () => ({ status: 200, json: { scope: 'unreadable' } }) })
    expect(await why()).toContain('the leader could not read it either')
    // It never answers: the wait ends by its own clock, once the ask is out.
    let asked!: () => void
    const out = new Promise<void>((r) => { asked = r })
    vi.useFakeTimers()
    setHostLeaderClient({ call: () => { asked(); return new Promise(() => {}) } })
    vi.restoreAllMocks()
    onHostWithout(taskId)
    const slow = copyScopeOf(source)
    await out
    await vi.advanceTimersByTimeAsync(COPY_SCOPE_WAIT_MS)
    expect(await slow).toMatchObject({ scope: 'unreadable', why: expect.stringContaining('no answer in time') })
  })

  it('is told to the host that runs the session, or a copy of it, and to no other', async () => {
    const { taskId, source } = await sessionOfTask({ host: 'otherbox' })
    onHostWithout(taskId)
    expect(await copyScopeOf(source)).toMatchObject({ scope: 'unreadable', why: expect.stringContaining('403') })
    // A session of this host that is a copy of it: the conversation is here already.
    const COPY = randomUUID()
    await sessionOfTask({ sid: COPY, forkedFromSessionId: SID })
    vi.restoreAllMocks()
    onHostWithout(taskId)
    expect(await copyScopeOf(source, { copy: COPY })).toEqual({ scope: 'shared', read: 'asked' })
    // A session of this host that is no copy of it opens nothing.
    const OTHER = randomUUID()
    await sessionOfTask({ sid: OTHER })
    vi.restoreAllMocks()
    onHostWithout(taskId)
    expect(await copyScopeOf(source, { copy: OTHER })).toMatchObject({ scope: 'unreadable', why: expect.stringContaining('403') })
    // The host it runs on is told.
    linkAs('otherbox')
    vi.restoreAllMocks()
    onHostWithout(taskId)
    expect(await copyScopeOf(source)).toEqual({ scope: 'shared', read: 'asked' })
  })
})

describe('the leader\'s door', () => {
  it('needs a session id, knows the session, and says what it read and nothing else', async () => {
    expect(await answerHostCopyScope(HOST, {})).toMatchObject({ status: 400 })
    expect(await answerHostCopyScope(HOST, { sessionId: 'no-such-session' })).toMatchObject({ status: 404 })
    await sessionOfTask()
    expect(await answerHostCopyScope(HOST, { sessionId: SID })).toEqual({ status: 200, json: { scope: 'shared' } })
    // A task it cannot read itself: said as that, so the host withholds the copy.
    const LOST = randomUUID()
    await createSessionRecord(LOST, 'no-such-task', 'marina', undefined, { host: HOST })
    expect(await answerHostCopyScope(HOST, { sessionId: LOST })).toEqual({ status: 200, json: { scope: 'unreadable' } })
  })
})
