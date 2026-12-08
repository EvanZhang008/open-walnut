/**
 * A leader that is not a worker's own leader gives that worker direction: the worker's leader hears
 * it at once, in one line (src/core/org/direction-notice.ts). On a real server, by both ways a
 * task's note enters a session:
 *   - the server's queue (a send the server delivers)
 *   - a host's own delivery, read off its journal by the drain (offline-handover.ts): the way
 *     the 2026-12-08 note went (rq-cdc6e022e63c, the Operations VP to a Walnut VP's worker)
 * and what is no news: the leader's own note, its own team's, a worker that leads nothing, a reply;
 * and the switch off (experimental leader_hears_outside_direction): the team note alone, as before.
 * What reaches the lead is read off the queue's own event as each row is stored, so a CLI that takes
 * the row at once hides nothing. Only the Claude CLI is mocked (no session is started here).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-direction-notice'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { deleteMessage, getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { pendingTeamAsks } from '../../src/core/org/team-asks.js'
import { pendingHeldNotices } from '../../src/core/sessions/held-notices.js'
import { buildPeerWrapper } from '../../src/core/peers/peer-wrapper.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'

const LEAD_SID = '11111111-2222-4333-8444-555555555555'
const OPS_SID = '22222222-3333-4444-8555-666666666666'
const WORKER_SID = '33333333-4444-4555-8666-777777777777'
const PEER_SID = '44444444-5555-4666-8777-888888888888'

async function until<T>(what: string, read: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + 15_000
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** Every row queued for the lead, as stored, in order. */
const toLead: Array<{ id: string; text: string }> = []
const noticesToLead = () => toLead.filter((r) => r.text.includes('outcome="direction-elsewhere"'))

let leadId = ''
let opsId = ''
let workerId = ''
let peerId = ''

const envelope = (from: { title: string; sid: string; taskId: string }, words: string, title: string, requestId?: string) =>
  buildPeerWrapper(words, { title: from.title, shortId: from.sid.slice(0, 8), sessionId: from.sid, taskId: from.taskId, host: 'local', ...(requestId ? { requestId } : {}) }, { title })

async function switchOn(on: boolean): Promise<void> {
  await updateConfig({ experimental: { leader_hears_outside_direction: on } } as never)
}

async function clearQueues(): Promise<void> {
  for (const sid of [LEAD_SID, WORKER_SID]) for (const m of await getQueue(sid)) await deleteMessage(sid, m.id)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await startServer({ port: 0, dev: true })
  _resetOfflineHandoverForTesting()
  _setHandoverBackoffForTesting([])
  bus.subscribe('direction-notice-test', (e) => {
    const d = e.data as { sessionId?: string; messageId?: string; message?: string; queuedText?: string; rowText?: string }
    if (d.sessionId === LEAD_SID) toLead.push({ id: String(d.messageId), text: d.queuedText ?? d.rowText ?? d.message ?? '' })
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
  leadId = (await ensureProjectLead('Garden')).id
  opsId = (await ensureProjectLead('Shop')).id
  workerId = (await addTask({ title: 'Fix the gate', project: 'Garden', parent_task_id: leadId })).task.id
  peerId = (await addTask({ title: 'Paint the shed', project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await createSessionRecord(OPS_SID, opsId, 'Shop', WALNUT_HOME)
  await createSessionRecord(WORKER_SID, workerId, 'Garden', WALNUT_HOME)
  await createSessionRecord(PEER_SID, peerId, 'Garden', WALNUT_HOME)
  await switchOn(true)
})

afterAll(async () => {
  bus.unsubscribe('direction-notice-test')
  _setHandoverBackoffForTesting(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a leader outside the worker\'s line gives it direction', () => {
  it('through the server\'s queue: the worker\'s leader hears who, what and the request at once, and its team note does not say it again', async () => {
    toLead.length = 0
    const ops = await getTask(opsId)
    const words = 'Paint the gate blue, not green.\nOne coat is enough.'
    const env = envelope({ title: ops.title, sid: OPS_SID, taskId: opsId }, words, 'Main changed the colour: blue', 'rq-0123456789ab')
    await sendMessageToSession(WORKER_SID, words, { source: 'peer', enqueueMessage: env })
    const [row] = await until('the lead is told', () => (noticesToLead().length ? noticesToLead() : null))
    const text = row!.text
    // Walnut's own notice, never a script's note or a peer's.
    expect(text).toMatch(/<walnut-message kind="notification" from="Walnut" [^>]*about-task="[^"]+" outcome="direction-elsewhere"/)
    expect(text).toContain(`"${ops.title}" (${opsId}) gave your worker "Fix the gate" (${workerId}) direction directly, not through you`)
    expect(text).toContain('request rq-0123456789ab: "Main changed the colour: blue"')
    expect(text).toContain(`task_history ${workerId}`)
    // Delivered now, never held for the lead's next message (a same-host message would not carry it).
    expect(await pendingHeldNotices(LEAD_SID)).toBeNull()
    // Told once, in its own line: the VP's paced team note leaves it out.
    expect((await pendingTeamAsks(leadId)).filter((a) => a.taskId === workerId)).toEqual([])
    await new Promise((r) => setTimeout(r, 300))
    expect(noticesToLead()).toHaveLength(1)
    await clearQueues()
  })

  it('by a host\'s own delivery: the drain reads it off the journal and tells the leader, at the delivery\'s time', async () => {
    toLead.length = 0
    const ops = await getTask(opsId)
    const words = 'Main allows the second coat now.'
    const env = envelope({ title: ops.title, sid: OPS_SID, taskId: opsId }, words, 'Main changed the rule', 'rq-cdc6e022e63c')
    const open = /^<walnut-message\b[^>]*>/.exec(env)![0]
    const records = [{
      seq: 1, at: Date.parse('2026-12-08T04:01:16.121Z'), online: true, kind: 'delivery', fromSessionId: OPS_SID, toSessionId: WORKER_SID, toTaskId: workerId,
      messageId: 'qm-host-e1d9a55a85cf498e', requestId: 'rq-cdc6e022e63c', peerOpen: open, peerWords: words,
    }]
    let drained = false
    await runOfflineHandover({
      hostKey: 'studio', journalV2: true, alive: () => true,
      send: async (cmd: string) => {
        if (cmd === 'offline.drain') {
          const out = drained ? [] : records
          drained = true
          return { ok: true, records: out, now: Date.now() }
        }
        return { ok: true }
      },
    })
    const [row] = await until('the lead is told of the host\'s delivery', () => (noticesToLead().length ? noticesToLead() : null))
    expect(row!.text).toContain(`"${ops.title}" (${opsId}) gave your worker "Fix the gate" (${workerId}) direction directly`)
    expect(row!.text).toContain('at 04:01 UTC, request rq-cdc6e022e63c: "Main changed the rule"')
    await clearQueues()
  })

  it('no news: the leader\'s own note, its own team\'s, a worker that leads nothing, and a reply', async () => {
    toLead.length = 0
    const lead = await getTask(leadId)
    await sendMessageToSession(WORKER_SID, 'Go on.', { source: 'peer', enqueueMessage: envelope({ title: lead.title, sid: LEAD_SID, taskId: leadId }, 'Go on.', 'Next step') })
    await sendMessageToSession(WORKER_SID, 'Lend me the drill.', { source: 'peer', enqueueMessage: envelope({ title: 'Paint the shed', sid: PEER_SID, taskId: peerId }, 'Lend me the drill.', 'The drill') })
    // A worker of another team that leads nothing: its ask is the team note's (paced), not a direction.
    const lone = (await addTask({ title: 'Count the stock', project: 'Shop', parent_task_id: opsId })).task.id
    await sendMessageToSession(WORKER_SID, 'How many hinges?', { source: 'peer', enqueueMessage: envelope({ title: 'Count the stock', sid: PEER_SID, taskId: lone }, 'How many hinges?', 'Hinges') })
    const ops = await getTask(opsId)
    const reply = `<walnut-message kind="reply" from="${ops.title} [22222222]" from-task="${opsId}" request="rq-aaaaaaaaaaaa">\nDone.\n</walnut-message>`
    await sendMessageToSession(WORKER_SID, 'Done.', { source: 'peer', enqueueMessage: reply })
    await until('the outside worker\'s ask is recorded for the team note', async () => (await pendingTeamAsks(leadId)).some((a) => a.gist === 'Hinges'))
    await new Promise((r) => setTimeout(r, 300))
    expect(noticesToLead()).toEqual([])
    await clearQueues()
  })

  it('the switch off: no notice, and the VP\'s team note lists the ask as before', async () => {
    await switchOn(false)
    try {
      toLead.length = 0
      const ops = await getTask(opsId)
      const env = envelope({ title: ops.title, sid: OPS_SID, taskId: opsId }, 'Paint it green.', 'Green gate')
      await sendMessageToSession(WORKER_SID, 'Paint it green.', { source: 'peer', enqueueMessage: env })
      await until('the ask is recorded for the team note', async () => (await pendingTeamAsks(leadId)).some((a) => a.gist === 'Green gate'))
      expect(noticesToLead()).toEqual([])
    } finally {
      await switchOn(true)
      await clearQueues()
    }
  })
})
