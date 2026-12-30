/**
 * Guard: a task kept local (any sync_hold, one not judged yet too) keeps its threads from the agents of other tasks. What a lead's
 * agent is told of the tasks below it (src/core/org/threads-held.ts othersOf, createdAnswerFor; src/core/org/thread-popup.ts openBelow,
 * keptFrom) leaves out every thread of such a task, of a task under one, and of one whose parent was made local later: no title, line,
 * id or task title, at the start of a session, in the note of what changed, in the answer of an open and of a create, also for a thread
 * that waits on his decision, which his own page still lists. The same for thread_list and thread_get an agent calls
 * (src/web/routes/org-threads-v1.ts): the row is left out, and its id answers that it is kept private. A plain task below is named
 * as before. Invented garden data.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-held-private'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { openNodeThread } from '../../../src/core/org/threads-store.js'
import { poppedThreadsFor } from '../../../src/core/org/thread-popup.js'
import { patchThread } from '../../../src/core/org/threads-store.js'
import { createdAnswerFor, heldKeyOf, othersToJoin, resetThreadsHeldCacheForTests, threadsHeldChangeText, threadsHeldFor, threadsHeldText } from '../../../src/core/org/threads-held.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import express from 'express'
import request from 'supertest'

type Any = any
const HOLD = { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' }
/** A hold the check has not judged yet counts the same. */
const UNJUDGED = { target: 'local', state: 'checking', by: 'walnut', at: '2026-12-20T00:00:00.000Z' }

describe('the tasks below a lead, one of them kept local', () => {
  let lead = '', plain = '', secret = '', deep = '', unjudged = '', asks = '', under = '', later = '', laterKid = ''
  const task = async (title: string, parent?: string, hold?: object) => {
    const id = (await addTask({ title, project: 'Garden', ...(parent ? { parent_task_id: parent } : {}) })).task.id
    await updateTaskRaw(id, { threads_on: true, ...(hold ? { sync_hold: hold } : {}) } as never, { source: 'test' })
    return id
  }
  const open = (on: string, title: string) => openNodeThread(on, { title, text: `${title}: measured.`, from: 'node', state: 'working' } as never, `task:${on}`)
  const SECRET = ['Rose bed', 'Under the roses', 'Buried key', 'Quiet corner', 'Hidden hedge', 'Not judged yet', 'Pond lid', 'Which pond cover', 'Moss path', 'Moss depth', 'Old well', 'Well rope', 'Bucket chain']

  beforeAll(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    lead = await task('Mend the fence')
    await updateTaskRaw(lead, { org_role: 'lead' } as never, { source: 'test' })
    plain = await task('Cut the rails', lead)
    secret = await task('Rose bed', lead, HOLD)
    deep = await task('Quiet corner', plain, HOLD)
    unjudged = await task('Hidden hedge', lead, UNJUDGED)
    asks = await task('Pond lid', lead, HOLD)
    under = await task('Moss path', secret)
    later = await task('Old well', lead); laterKid = await task('Well rope', later)
    await open(plain, 'Rail wood'); await open(secret, 'Under the roses'); await open(deep, 'Buried key'); await open(unjudged, 'Not judged yet')
    await open(under, 'Moss depth'); await open(laterKid, 'Bucket chain')
    // A thread of a private task that waits on his decision: his own page lists it above.
    const q = await open(asks, 'Which pond cover')
    await patchThread(asks, q.id, { state: 'needs', ask: 'Slate or wood for the pond lid?', options: [{ label: 'Slate' }, { label: 'Wood' }], reply: 'Both fit.', user_kind: 'user_own', user_kind_why: 'his pond' } as never, `task:${asks}` as never)
    // Made local after its subtask was made: the subtask has no hold of its own.
    await updateTaskRaw(later, { sync_hold: HOLD } as never, { source: 'test' })
  }, 60_000)

  const leaks = (text: string) => [...SECRET, secret, deep, unjudged, asks, under, later, laterKid].filter((w) => text.includes(w))

  it('names the plain task\'s thread, and nothing of the kept ones, in the whole list, the change note and the answer of an open', async () => {
    resetThreadsHeldCacheForTests()
    const first = (await threadsHeldFor(await getTask(lead) as Any))!, text = threadsHeldText(first)!
    expect(text).toContain('"Rail wood"')
    expect(leaks(text)).toEqual([])
    // New threads on both: the note of what changed names the plain one alone.
    await open(plain, 'Rail paint'); await open(secret, 'Thorns'); await open(deep, 'Second key')
    resetThreadsHeldCacheForTests()
    const next = (await threadsHeldFor(await getTask(lead) as Any))!, note = threadsHeldChangeText(next, heldKeyOf(first), new Date(Date.now() - 60_000).toISOString()) ?? threadsHeldText(next)!
    expect(note).toContain('"Rail paint"')
    expect(leaks(note).concat(['Thorns', 'Second key'].filter((w) => note.includes(w)))).toEqual([])
    resetThreadsHeldCacheForTests()
    const joins = JSON.stringify(await othersToJoin(lead))
    expect(joins).toContain('Rail paint')
    expect(leaks(joins).concat(['Thorns', 'Second key'].filter((w) => joins.includes(w)))).toEqual([])
  })

  it('his own page still lists the private decision; the answer of a create that names those tasks says nothing of them', async () => {
    expect((await poppedThreadsFor(lead)).map((t) => t.title)).toContain('Which pond cover')
    const made = await open(lead, 'Fence posts')
    const answer = JSON.stringify(await createdAnswerFor(lead, made, [asks, secret, laterKid, plain]))
    expect(answer).toContain('Rail wood')
    expect(leaks(answer)).toEqual([])
  })

  it('thread_list and thread_get of an agent leave it out; his page lists it', async () => {
    const SID = '5e55104a-0000-4000-8000-0000000b1e55'
    await createSessionRecord(SID, lead, 'Garden', WALNUT_HOME)
    const app = express(); app.use(express.json()); app.use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
    const q = (await poppedThreadsFor(lead)).find((t) => t.title === 'Which pond cover')!
    const page = await request(app).get(`/api/v1/tasks/${lead}/threads`).expect(200)
    expect(JSON.stringify(page.body)).toContain('Which pond cover')
    const agent = await request(app).get(`/api/v1/tasks/${lead}/threads`).set('x-walnut-caller-sid', SID).expect(200)
    expect(leaks(JSON.stringify(agent.body))).toEqual([])
    const one = await request(app).get(`/api/v1/tasks/${lead}/threads/${q.id}`).set('x-walnut-caller-sid', SID)
    expect([one.status, leaks(JSON.stringify(one.body))]).toEqual([403, []])
    expect(JSON.stringify(one.body)).toContain('kept private by its task')
  })

  it('a task a private task handed its thread to reads it whole; the lead still does not', async () => {
    const SID = '5e55104a-0000-4000-8000-0000000b1e56'
    const helper = await task('Shed helper', secret)
    await createSessionRecord(SID, helper, 'Garden', WALNUT_HOME)
    const handed = await open(secret, 'Handed over')
    await patchThread(secret, handed.id, { tasks: [helper] } as never, `task:${secret}` as never)
    const app = express(); app.use(express.json()); app.use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
    const got = await request(app).get(`/api/v1/tasks/${helper}/threads/${handed.id}`).set('x-walnut-caller-sid', SID)
    expect([got.status, got.body.thread?.title]).toEqual([200, 'Handed over'])
    const LEAD_SID = '5e55104a-0000-4000-8000-0000000b1e55'
    const lead1 = await request(app).get(`/api/v1/tasks/${lead}/threads/${handed.id}`).set('x-walnut-caller-sid', LEAD_SID)
    expect([lead1.status, JSON.stringify(lead1.body).includes('Handed over')]).toEqual([403, false])
  })

  it('a write by the lead\'s agent on a private thread answers with its id alone', async () => {
    const LEAD_SID = '5e55104a-0000-4000-8000-0000000b1e55'
    const q = (await poppedThreadsFor(lead)).find((t) => t.title === 'Which pond cover')!
    const app = express(); app.use(express.json()); app.use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
    const wrote = await request(app).patch(`/api/v1/tasks/${lead}/threads/${q.id}`).set('x-walnut-caller-sid', LEAD_SID).send({ latest: 'Looked at by the lead' })
    expect([wrote.status, wrote.body.thread, leaks(JSON.stringify(wrote.body))]).toEqual([200, { id: q.id }, []])
    expect(wrote.body.kept_private).toContain('kept private by its task')
  })

  it('a task made local later drops out at the next read of the list', async () => {
    resetThreadsHeldCacheForTests()
    expect(threadsHeldText((await threadsHeldFor(await getTask(lead) as Any))!)).toContain('"Rail wood"')
    await updateTaskRaw(plain, { sync_hold: HOLD } as never, { source: 'test' })
    resetThreadsHeldCacheForTests()
    // The lead holds no open thread of its own, and none below is named now: no list at all.
    const held = await threadsHeldFor(await getTask(lead) as Any), text = held ? threadsHeldText(held) ?? '' : ''
    expect(text).not.toContain('Rail wood')
    expect(JSON.stringify(await othersToJoin(lead))).not.toContain('Rail wood')
  })
})
