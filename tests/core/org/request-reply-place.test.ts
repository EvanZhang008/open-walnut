/**
 * A thread_update that names a Request by `in` and brings a reply (web/routes/org-threads-v1.ts, core/org/request-call.ts replyPlace): the reply
 * stands there and answers that message alone, as words above request="#57" do. His message in another Request goes on waiting, and the call's
 * answer says so. With no `in` the reply goes to the one question that waits. A summary (`covers`) says again what stands: a time alone names no
 * Request, so it answers none. Through the route, on both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import express from 'express'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-reply-place'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { requestsOn } from '../../../src/core/org/request-place.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Any = any
let n = 0, node = '', id = '', sid = '', last = '', app: express.Express
/** The real time, later than all written so far. */
const tick = (): string => { const spin = (): number => { const t = Date.now(); while (Date.now() === t); return Date.now() }, at = spin(); spin(); return new Date(at).toISOString() }
const NEW = (title: string): string => `request="new" title="${title}" about="Why it is wanted"`

afterAll(async () => {
  setRequestResponse(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const kept = async (): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const his = async (): Promise<Any[]> => (await kept()).messages as never
async function he(text: string, more: object = {}): Promise<void> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), sid, ...(id ? { threadId: id } : {}), ...more } as never)
  id ||= m.thread.id
}
async function turn(words: string, attrs: string): Promise<void> {
  const reply = `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs} latest="Garden: looked at"/>`, endedAt = tick()
  await applyReplyCards({ task: { id: node, title: 'Garden', threads_on: true } as never, sessionId: sid, reply, replies: [reply], endedAt, turn: { after: last, upTo: endedAt } as never })
  last = tick()
}
/** The agent's thread_update; answers all its answer says beside the card. */
async function update(patch: object): Promise<string> {
  tick()
  const got = await request(app).patch(`/api/v1/tasks/${node}/threads/${id}`).set('x-walnut-caller-sid', sid).send(patch)
  expect([got.status, got.body?.error]).toEqual([200, undefined])
  tick()
  const { thread: _t, ...rest } = got.body
  return JSON.stringify(rest)
}
/** The words under each of his messages, an answer to none marked so. */
const said = async (): Promise<string[][]> => (await his()).map((m) => (m.replies ?? []).filter((r: Any) => r.text.trim()).map((r: Any) => `${r.noAnswer ? '(none) ' : ''}${r.text}`))
/** His messages that wait once the card is handed back, by their place. */
const waits = async (): Promise<number[]> => { const t = await kept(), open = status5Of({ ...t, state: 'pending' } as never, Date.now()).unanswered ?? []; return t.messages.flatMap((m, i) => (open.includes(m.id) ? [i + 1] : [])) }
/** When the newest words he has not read were said. */
const newest = async (): Promise<string> => (await his()).flatMap((m) => (m.replies ?? []).filter((r: Any) => !r.acted).map((r: Any) => r.at)).sort().at(-1)
const titles = async (): Promise<Array<[string | undefined, number[]]>> => { const t = await kept(); return requestsOn(t).map((r) => [r.title, t.messages.flatMap((m, i) => (r.ids.includes(m.id) ? [i + 1] : []))]) }

describe.each([['files', false], ['the database', true]] as const)('a reply of thread_update, on %s', (_store, db) => {
  /** The pump and the roof, answered, and the hedge, left waiting: three Requests. */
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards()
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setRequestResponse(true)
    app ??= express().use(express.json()).use('/api/v1', (await import('../../../src/web/routes/org-threads-v1.js')).orgThreadsV1Router)
    id = ''; last = tick(); sid = `5e55104a-0000-4000-8000-${String(++n).padStart(12, '0')}`
    node = (await addTask({ title: 'Garden', project: 'Garden' })).task.id
    await updateTaskRaw(node, { threads_on: true } as never, { source: 'test' }); await createSessionRecord(sid, node, 'Garden', WALNUT_HOME)
    await he('Why does the pump stop?'); await turn('Old timer.', `state="done" ${NEW('Mend the pump')}`)
    await he('Is the roof dry?'); await turn('It is dry.', `state="done" ${NEW('Check the roof')}`)
    await he('What of the hedge?'); await turn('', `state="wip" ${NEW('Cut the hedge')}`)
    expect([await titles(), await waits()]).toEqual([[['Mend the pump', [1]], ['Check the roof', [2]], ['Cut the hedge', [3]]], [3]])
  })
  const NEWS = 'The pump has a new timer, and it ran the whole night.'

  it.each([
    ['its number', 'answered', async () => '#1'], ['its number', 'done', async () => '#1'], ['its number', 'working', async () => '#1'], ['its number', undefined, async () => '#1'],
    ['its id', 'answered', async () => (await his())[0].id], ['its id', undefined, async () => (await his())[0].id],
  ] as const)('that names a Request by %s, state %s, stands there and leaves the one that waits', async (_how, state, at) => {
    const told = await update({ reply: NEWS, ...(state ? { state } : {}), request: { in: await at(), title: 'Mend the pump for good' } })
    expect(await said()).toEqual([['Old timer.', NEWS], ['It is dry.'], []])
    expect([await titles(), await waits()]).toEqual([[['Mend the pump for good', [1]], ['Check the roof', [2]], ['Cut the hedge', [3]]], [3]])
    if (state === 'answered') expect(told).toContain(`#3 (${(await his())[2].id}) waits for an answer`)
  })

  it('that names the Request of the one that waits answers it', async () => {
    await update({ reply: 'The hedge is cut.', state: 'answered', request: { in: '#3', title: 'Cut the hedge low' } })
    expect([await said(), await waits()]).toEqual([[['Old timer.'], ['It is dry.'], ['The hedge is cut.']], []])
  })

  it('that names one message leaves another of the same Request waiting', async () => {
    await he('And the gutter?', { via: 'follow-up', re: (await his())[1].id })
    await turn('The hedge is cut.', `state="done" request="#3"`)
    expect(await waits()).toEqual([4])
    await update({ reply: 'The roof stayed dry in the storm.', state: 'answered', request: { in: '#2', title: 'Check the roof' } })
    expect([(await said())[1], await waits()]).toEqual([['It is dry.', 'The roof stayed dry in the storm.'], [4]])
  })

  it.each([['by its request', () => ({ request: { in: '#3', title: 'Cut the hedge' } })], ['by covers', async () => ({ covers: `#3 ${await newest()}` })]] as const)('that names one of three that wait %s leaves the others waiting, a question each', async (_how, named) => {
    // Two more, read by a turn that said nothing to them.
    for (const text of ['And the gutter?', 'And the gate?']) {
      const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), sid } as never)
      await store.mergeThread(node, m.thread.id, id, `task:${node}`, { record: false })
    }
    await turn('', 'state="wip"')
    expect(await waits()).toEqual([3, 4, 5])
    await update({ reply: 'The hedge is cut.', state: 'answered', ...await named() })
    expect(await waits()).toEqual([4, 5])
    await turn('All tidy again.', 'state="done"')
    expect(await waits()).toEqual([4, 5])
  })

  it('that names none answers none of two, one read by a turn with no word on the card and one asked since', async () => {
    const more = async (text: string) => {
      const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), sid } as never)
      await store.mergeThread(node, m.thread.id, id, `task:${node}`, { record: false })
    }
    await turn('It is cut.', 'state="done" request="#3"')
    await more('How high is the wall?')
    await applyReplyCards({ task: { id: node, title: 'Garden', threads_on: true } as never, sessionId: sid, reply: 'The path is swept.', replies: ['The path is swept.'], endedAt: tick(), turn: { after: last, upTo: tick() } as never }); last = tick()
    await more('Which hose fits the pump?')
    expect(await waits()).toEqual([4, 5])
    expect(await update({ reply: 'All tidy again.', state: 'answered' })).toContain('these words name none')
    expect(await waits()).toEqual([4, 5])
  })

  it('that names none goes to the one question that waits', async () => {
    await update({ reply: 'It is cut.', state: 'answered' })
    expect([await said(), await waits()]).toEqual([[['Old timer.'], ['It is dry.'], ['It is cut.']], []])
  })

  it('beside titles for two Requests answers none', async () => {
    const told = await update({ reply: 'Both titles say it now.', state: 'answered', request: [{ in: '#1', title: 'Pump' }, { in: '#2', title: 'Roof' }] })
    expect((await said()).flat().filter((x) => x.includes('Both'))).toEqual(['(none) Both titles say it now.'])
    expect(await waits()).toEqual([3])
    expect(told).toContain('waits for an answer')
  })

  it('beside a decision that waits stands in the Request it names', async () => {
    await update({ state: 'needs', ask: 'Oak or ash for the gate?', options: ['Oak', 'Ash'], reply: 'Both last.', user_kind: 'user_own', user_kind_why: 'The wood sets the price', request: { in: '#2', title: 'Check the roof' } })
    expect(await waits()).toEqual([3])
    await update({ reply: NEWS, request: { in: '#1', title: 'Mend the pump' } })
    expect([(await said())[0], await waits(), (await kept()).state]).toEqual([['Old timer.', NEWS], [3], 'needs'])
  })

  describe('with covers', () => {
    const SUM = 'The pump has a new timer and the roof is dry.'

    it.each([['alone', undefined], ['and a state', 'answered']])('a time %s answers no message, and holds what it held', async (_how, state) => {
      const told = await update({ reply: SUM, covers: await newest(), ...(state ? { state } : {}) })
      expect(await waits()).toEqual([3])
      expect((await said()).flat().filter((x) => x.includes(SUM))).toEqual([`(none) ${SUM}`])
      expect((await his()).flatMap((m) => m.replies ?? []).filter((r: Any) => !r.acted && r.text.trim()).map((r: Any) => r.text)).toEqual([SUM])
      expect(told).toContain('#3')
    })

    it('that names the message that waits answers it, and one that names another does not', async () => {
      await update({ reply: 'The roof is dry all over.', covers: `#2 ${await newest()}` })
      expect([(await said())[1], await waits()]).toEqual([['It is dry.', 'The roof is dry all over.'], [3]])
      await update({ reply: 'The hedge is cut.', covers: `#3 ${await newest()}` })
      expect([(await said())[2], await waits()]).toEqual([['The hedge is cut.'], []])
    })

    it('a time beside a Request named by `in` stands there and answers that one alone', async () => {
      await update({ reply: SUM, covers: await newest(), request: { in: '#1', title: 'Mend the pump' } })
      expect([(await said())[0], await waits()]).toEqual([['Old timer.', SUM], [3]])
    })
  })
})
