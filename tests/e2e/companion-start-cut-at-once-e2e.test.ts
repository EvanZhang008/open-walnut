/**
 * A start answered while the link to its machine goes, on real processes: its words are owed until that machine has them.
 *
 * The Mac's server runs in this process, the cloud companion is a child with the session runtime in it, the sessions are
 * mock CLIs there. The link is cut from the same moment the start is answered to half a second later: before the start
 * went out, while it is under way, and once its process runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-start-cut-at-once'))
vi.hoisted(() => { process.env.WALNUT_AUTO_RECOVER_DELAY_MS = '1000'; process.env.WALNUT_AUTO_RECOVER_STAGGER_MS = '200' })
import { addTask, getTask } from '../../src/core/task-manager.js'
import { listSessions } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { CLOUD_BOX_HOST_ALIAS } from '../../src/core/hosts/cloud-box-host.js'
import { macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

const SESSIONS = 'snapshot-clean-turn:'
const rowOf = async (sid: string) => (await listSessions()).find((s) => s.claudeSessionId === sid)
/** The Mac is back and leads that machine, with its link whole. */
const settled = async () => { w.macReturns(); await w.waitFor(async () => !(await w.leads()), 120_000, 'the Mac to lead'); await sleep(8_000) }
const newSession = (words: string) => w.phone('POST', '/api/v1/sessions', { cwd: path.join(w.replica.box.projects, 'alpha'), host: CLOUD_BOX_HOST_ALIAS, project: 'Garden', message: `${SESSIONS}${words}`, sessionIdOptional: true })

const onMac = async (p: string, body: unknown) => {
  const r = await fetch(`http://127.0.0.1:${w.macPort}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) as any }
}

/** While the Mac is cut off: where the words are, and what the task says. Never nowhere, never "its turn ended". */
async function owedWhileAway(taskId: string, sid: string, words: string): Promise<void> {
  const queue = await getQueue(sid), row = await rowOf(sid)
  const inBook = queue.some((m) => m.message?.includes(words)), there = fs.existsSync(w.replica.streamFile(sid))
  expect(inBook || there, `the words are kept: ${JSON.stringify({ queue, status: row?.process_status, why: row?.status_reason })}`).toBe(true)
  if (!there) expect((await getTask(taskId)).phase, 'a turn that never ran has not ended').toBe('IN_PROGRESS')
}
/** The Mac is back: the words are in the one session of the task, once, and nothing waits to go out again. */
async function ranOnce(taskId: string, sid: string, words: string): Promise<void> {
  await settled()
  await w.waitFor(() => w.ranWith(words).length > 0, 90_000, `the words of ${words} to be answered`)
  await w.waitFor(async () => (await getQueue(sid)).length === 0 && (await getTask(taskId)).session_id === sid, 90_000, `the book to be empty and the task to name its session: ${JSON.stringify([await getQueue(sid), (await getTask(taskId)).session_id, await rowOf(sid)])}`)
  // Time for a second one to show, were there one.
  await sleep(10_000)
  expect(w.ranWith(words)).toEqual([[sid, 1]])
  expect((await listSessions()).filter((s) => s.taskId === taskId)).toHaveLength(1)
  await w.waitFor(async () => (await getTask(taskId)).phase === 'NEED_ACTION', 120_000, 'the turn that ran to hand the task back')
  await w.phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
}

describe('a start answered as the link to its machine goes', () => {
  it('the companion has its own copies, and the Mac read its journal', () => w.ready(), 400_000)

  for (const [i, ms] of [0, 20, 60, 250].entries()) {
    it(`New Session, the link cut ${ms} ms after its answer: owed while it is away, in its session once after`, async () => {
      await settled()
      const r = await newSession(`bed-${i}`)
      expect(r.status, JSON.stringify(r)).toBe(201)
      if (ms) await sleep(ms)
      w.macLeaves()
      await sleep(3_000)
      await owedWhileAway(r.body.taskId, r.body.sessionId, `bed-${i}`)
      await ranOnce(r.body.taskId, r.body.sessionId, `bed-${i}`)
    }, 400_000)
  }

  it('the start went out and never reached its machine: that machine is asked, and given it once more', async () => {
    await settled()
    w.links.macStartLost = true
    const r = await newSession('bed-lost')
    expect(r.status, JSON.stringify(r)).toBe(201)
    await w.waitFor(() => !w.links.macStartLost, 30_000, 'the start to be lost on its way')
    await sleep(3_000)
    expect(fs.existsSync(w.replica.streamFile(r.body.sessionId)), 'that machine never had it').toBe(false)
    expect((await rowOf(r.body.sessionId))?.status_reason).toBe('spawn_outcome_unknown')
    await owedWhileAway(r.body.taskId, r.body.sessionId, 'bed-lost')
    await ranOnce(r.body.taskId, r.body.sessionId, 'bed-lost')
  }, 400_000)

  it('the link is back and a second message is sent before that machine was asked: it waits, and both are in the session, the first words first', async () => {
    await settled()
    w.links.macStartLost = true
    const r = await newSession('bed-first'), sid = r.body.sessionId
    expect(r.status, JSON.stringify(r)).toBe(201)
    await w.waitFor(() => !w.links.macStartLost, 30_000, 'the start to be lost on its way')
    w.macReturns()
    // The link is back and that machine has no such session: nothing else holds a message back from here on.
    await w.waitFor(async () => (await rowOf(sid))?.status_reason === 'daemon_reported_exit', 60_000, 'the record to say so')
    expect((await rowOf(sid))?.restartLoss, 'nobody asked that machine yet').toMatchObject({ state: 'queued', before: { startSent: true } })
    const sent = await onMac(`/api/v1/sessions/${sid}/messages`, { text: `${SESSIONS}row-second` })
    expect(sent.status, JSON.stringify(sent)).toBe(202)
    // Seen as waiting, never refused and never ahead of the first words.
    await sleep(1_500)
    if (!w.ranWith('bed-first').length) expect((await getQueue(sid)).map((m) => m.status)).toEqual(['parked', 'pending'])
    await w.waitFor(() => w.ranWith('row-second').length > 0, 90_000, 'the second message to be answered')
    await w.waitFor(async () => (await getQueue(sid)).length === 0, 30_000, 'the book to be empty')
    await sleep(5_000)
    expect([w.ranWith('bed-first'), w.ranWith('row-second')]).toEqual([[[sid, 1]], [[sid, 1]]])
    expect(w.stream(sid).indexOf('"result":"bed-first"')).toBeLessThan(w.stream(sid).indexOf('"result":"row-second"'))
  }, 400_000)

  it('the same, with the companion leading that machine meanwhile', async () => {
    await settled()
    const r = await newSession('bed-led')
    w.macLeaves()
    expect(r.status, JSON.stringify(r)).toBe(201)
    await w.waitFor(() => w.leads(), 90_000, 'the companion to lead its machine')
    await owedWhileAway(r.body.taskId, r.body.sessionId, 'bed-led')
    await ranOnce(r.body.taskId, r.body.sessionId, 'bed-led')
  }, 400_000)

  it('Start with words on a task of before, its start lost on the way: the words are in its session once', async () => {
    await settled()
    const { task } = await addTask({ title: 'Row to be watered', project: 'Garden' })
    w.links.macStartLost = true
    const press = w.phone('POST', `/api/v1/tasks/${task.id}/start`, { message: `${SESSIONS}watered` }).catch(() => null)
    await w.waitFor(() => !w.links.macStartLost, 30_000, 'the start to be lost on its way')
    await press
    await sleep(3_000)
    const sid = (await listSessions()).find((s) => s.taskId === task.id)!.claudeSessionId
    await owedWhileAway(task.id, sid, 'watered')
    await ranOnce(task.id, sid, 'watered')
  }, 400_000)
})
