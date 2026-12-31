/**
 * Guard: a task kept local (any sync_hold, one not judged yet too) keeps its threads from the agents of other tasks. What a lead's
 * agent is told of the tasks below it (src/core/org/threads-held.ts othersOf, createdAnswerFor; src/core/org/thread-popup.ts openBelow,
 * keptFrom) leaves out every thread of such a task, of a task under one, and of one whose parent was made local later: no title, line,
 * id or task title, at the start of a session, in the note of what changed, in the answer of an open and of a create, also for a thread
 * that waits on his decision, which his own page still lists. The same for thread_list and thread_get an agent calls
 * (src/web/routes/org-threads-v1.ts): the row is left out, and its id answers that it is kept private. A plain task below is named
 * as before. Every thread op is in DOORS, so a new one without the rule (src/web/routes/thread-kept-gate.ts) turns this red: what
 * would change a kept thread is refused, quoting nothing; a plain message, the one write the lead may make, answers with the id
 * alone. Invented garden data.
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
import { opNames } from '../../../src/ops/index.js'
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
    // Through the id of another task, as a note Walnut gave it names the card: the calling session's own task has it (2026-12-31).
    const through = await request(app).get(`/api/v1/tasks/${lead}/threads/${handed.id}`).set('x-walnut-caller-sid', SID)
    expect([through.status, through.body.thread?.title]).toEqual([200, 'Handed over'])
    const LEAD_SID = '5e55104a-0000-4000-8000-0000000b1e55'
    const lead1 = await request(app).get(`/api/v1/tasks/${lead}/threads/${handed.id}`).set('x-walnut-caller-sid', LEAD_SID)
    expect([lead1.status, JSON.stringify(lead1.body).includes('Handed over')]).toEqual([403, false])
  })

  it('a thread_update by the lead\'s agent on a private thread is refused whole, quoting nothing', async () => {
    const LEAD_SID = '5e55104a-0000-4000-8000-0000000b1e55'
    const q = (await poppedThreadsFor(lead)).find((t) => t.title === 'Which pond cover')!
    const app = express(); app.use(express.json()); app.use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
    const wrote = await request(app).patch(`/api/v1/tasks/${lead}/threads/${q.id}`).set('x-walnut-caller-sid', LEAD_SID).send({ latest: 'Looked at by the lead' })
    expect([wrote.status, wrote.body.error?.code ?? wrote.body.code, leaks(JSON.stringify(wrote.body))]).toEqual([403, 'kept_private', []])
    expect((await poppedThreadsFor(lead)).find((t) => t.id === q.id)?.latest).not.toBe('Looked at by the lead')
  })

  /** Each thread op, and how its door is held to a thread kept from the caller: refused, the id alone, or why it names no such thread. */
  const DOORS: Record<string, 'refused' | 'id alone' | string> = {
    thread_get: 'refused, also through the id of a task it was handed to; the private task\'s own id reads it',
    thread_update: 'refused whole, any field, whatever task id it names (a thread_update is never a plain message)',
    thread_file: 'a plain message only, answered with the id alone (core/org/thread-kept-write.ts)',
    thread_split: 'refused, whatever task id it names',
    thread_move: 'refused, whatever task id it names',
    thread_list: 'a list leaves the kept rows out (the test above)',
    thread_create: 'its answer names nothing of them (createdAnswerFor, the test above)',
    thread_compact: 'refused (tests/e2e/private-thread-writes.test.ts)',
    thread_parent: 'refused on a node kept from the caller (tests/e2e/private-thread-writes.test.ts)',
    thread_benchmark: 'names no thread by id',
  }

  it('every thread op is in DOORS', () => {
    expect(Object.keys(DOORS).sort()).toEqual(opNames().filter((n) => n.startsWith('thread_')).sort())
  })

  describe('the doors, as the lead\'s agent, on a thread kept from it', () => {
    const LEAD_SID = '5e55104a-0000-4000-8000-0000000b1e55'
    const QUESTION = 'Slate or wood for the pond lid?'
    let app: express.Express, q: Any, own: Any
    const asLead = (r: request.Test) => r.set('x-walnut-caller-sid', LEAD_SID)
    const told = (got: request.Response) => [got.status, got.body?.error?.code ?? got.body?.code, leaks(JSON.stringify(got.body)).concat(JSON.stringify(got.body).includes(QUESTION) ? [QUESTION] : [])]
    beforeAll(async () => {
      app = express(); app.use(express.json())
      for (const m of ['org-threads-v1.js', 'thread-items-v1.js', 'thread-holder-v1.js'] as const) {
        const mod: Any = await import(`../../../src/web/routes/${m}`)
        app.use('/api/v1', mod.orgThreadsV1Router ?? mod.threadItemsV1Router ?? mod.threadHolderV1Router)
      }
      q = (await poppedThreadsFor(lead)).find((t) => t.title === 'Which pond cover')!
      own = await open(lead, 'Gate hinges')
    })

    it.each([
      ['tasks', () => ({ tasks: [lead] })],
      ['add_tasks', () => ({ add_tasks: [lead] })],
      ['merge_into its own', () => ({ merge_into: own.id, left_open: 'none' })],
    ])('thread_update with %s is refused, quoting nothing', async (_what, patch) => {
      const got = await asLead(request(app).patch(`/api/v1/tasks/${lead}/threads/${q.id}`).send(patch()))
      expect(told(got)).toEqual([403, 'kept_private', []])
    })

    it('a merge of its own thread into the kept one is refused', async () => {
      const got = await asLead(request(app).patch(`/api/v1/tasks/${lead}/threads/${own.id}`).send({ merge_into: q.id, left_open: 'none' }))
      expect(told(got)).toEqual([403, 'kept_private', []])
    })

    it('thread_split, a split within, thread_move and an Undo are refused', async () => {
      // Refused before the message is looked for: any message id of the form will do.
      const message = 'tm-0000000ab001'
      for (const [path, send] of [['split', { message }], ['split', { message, within: 'apart' }], ['move', { to: lead }], ['undo', { kind: 'merge', at: new Date().toISOString(), owner: asks }]] as const) {
        const got = await asLead(request(app).post(`/api/v1/tasks/${lead}/threads/${q.id}/${path}`).send(send))
        expect([path, ...told(got)]).toEqual([path, 403, 'kept_private', []])
      }
      expect((await poppedThreadsFor(lead)).find((t) => t.id === q.id)?.title).toBe('Which pond cover')
    })

    it('user_words naming no decision there: refused by the decisions\' ids alone', async () => {
      const got = await asLead(request(app).patch(`/api/v1/tasks/${lead}/threads/${q.id}`).send({ user_words: 'Slate', decision: 'ask-000000000000' }))
      expect(told(got).slice(2)).toEqual([[]])
      expect(got.status).toBeGreaterThanOrEqual(400)
    })

    it('thread_file answers with the id alone; its artifacts are refused', async () => {
      const filed = await asLead(request(app).post(`/api/v1/tasks/${lead}/threads`).send({ thread: q.id, text: 'The lead looked at the lid.' }))
      expect([filed.body.thread, leaks(JSON.stringify(filed.body))]).toEqual([{ id: q.id }, []])
      expect(filed.body.kept_private).toContain('kept private by its task')
      // Fields set by id are no plain message.
      const items = await asLead(request(app).post('/api/v1/org/thread-items').send({ node: lead, thread: q.id, artifacts: [{ kind: 'link', ref: 'https://example.com/lid' }] }))
      expect(told(items)).toEqual([403, 'kept_private', []])
    })

    it('as the lead, naming the private task\'s own id: it reads the thread, but may not take or widen it', async () => {
      const read = await asLead(request(app).get(`/api/v1/tasks/${asks}/threads/${q.id}`))
      expect([read.status, read.body.thread?.title]).toEqual([200, 'Which pond cover'])
      for (const [how, go] of [
        ['move', () => request(app).post(`/api/v1/tasks/${asks}/threads/${q.id}/move`).send({ to: lead })],
        ['split', () => request(app).post(`/api/v1/tasks/${asks}/threads/${q.id}/split`).send({ message: 'tm-0000000ab001' })],
        ['add_tasks', () => request(app).patch(`/api/v1/tasks/${asks}/threads/${q.id}`).send({ add_tasks: [lead] })],
        ['merge into its own', () => request(app).patch(`/api/v1/tasks/${asks}/threads/${q.id}`).send({ merge_into: own.id, left_open: 'none' })],
      ] as const) expect([how, ...told(await asLead(go()))]).toEqual([how, 403, 'kept_private', []])
      expect((await poppedThreadsFor(lead)).find((t) => t.id === q.id)?.title).toBe('Which pond cover')
    })

    it('as the lead, naming a task it was handed to: neither read nor taken, for that hand-off was to that task only', async () => {
      const helper = await task('Lid helper', asks)
      const handed = await open(asks, 'Lid handed on')
      await patchThread(asks, handed.id, { tasks: [helper] } as never, `task:${asks}` as never)
      const read = await asLead(request(app).get(`/api/v1/tasks/${helper}/threads/${handed.id}`))
      expect([read.status, JSON.stringify(read.body).includes('Lid handed on')]).toEqual([403, false])
      const take = await asLead(request(app).patch(`/api/v1/tasks/${helper}/threads/${handed.id}`).send({ add_tasks: [lead] }))
      expect([take.status, JSON.stringify(take.body).includes('Lid handed on')]).toEqual([403, false])
    })

    it('the holder of its id names no title to the agent; his page has it', async () => {
      const agent = await asLead(request(app).get(`/api/v1/threads/${q.id}/holder`))
      expect([agent.status, agent.body.title, leaks(JSON.stringify(agent.body))]).toEqual([200, undefined, []])
      const page = await request(app).get(`/api/v1/threads/${q.id}/holder`)
      expect(page.body.title).toBe('Which pond cover')
    })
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
