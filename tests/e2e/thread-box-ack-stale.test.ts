/**
 * A box's own Acknowledge is about that box only, on a real server (experiment threads_reply_is_card
 * with the boxed card's entries). The shape a production log showed (2026-12-07): a card in To review
 * drew two boxes, the node's own update (its description of one time) and his question with its
 * answer. The node rewrote the description while his page still drew the older one; his press on the
 * update's box named the time it drew, and the server refused it three times as changed (409), so none
 * of his presses counted and nothing told him why.
 *
 *   1. his press on the box of the older description is taken (200): what he saw is gone, so nothing
 *      is read, and the newer description stays unread, its own box; his question's box is untouched;
 *      the card stays open, in To review;
 *   2. the same for the box of an answer filed anew since he saw it: taken, the new answer unread;
 *   3. the whole card's "Acknowledge all" (several entries named) whose every entry changed is still
 *      refused as changed (409): the guard holds where it protects him, a press that would read
 *      words he never saw.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-box-ack-stale'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { cardView } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'

let base = ''
let leadId = ''
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const BEDS = 'th-0000000a5e01'
const NETS = 'th-0000000a5e02'
const ASK = 'tm-0000a5e011'

/** One card in To review: the node's own update (no answer says it) and his question with its answer, both unread. */
const card = (id: string, title: string): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(10), by: 'task:lead',
  reply: 'The raised beds are mulched with straw and the paths are weeded.', replyAt: at(10),
  messages: [{ id: id === BEDS ? ASK : 'tm-0000a5e021', at: at(4), text: 'Shall we net the berries this week?', via: 'chat', answer: { text: 'Yes: the nets are in the shed, two rolls.', at: at(6), part: true } }],
}) as OrgThread

async function switches(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on, threads_card_boxes: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(on) }, { timeout: 5000 })
}

const read = async (id: string): Promise<OrgThread> => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`)).json()) as { thread: OrgThread }).thread
const entries = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => `${e.ackId ?? e.kind}@${e.at}`)
const press = (id: string, body: object) => fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

beforeAll(async () => {
  leadId = (await ensureProjectLead('Allotment')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [card(BEDS, 'The raised beds'), card(NETS, 'The berry nets')] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await switches(true)
}, 60_000)

afterAll(async () => { await switches(false).catch(() => {}); await stopServer() })

describe('a box\'s Acknowledge is about that box only', () => {
  it('his press on the box of a description the node rewrote since is taken: nothing read, the newer one stays unread as its own box', async () => {
    const before = await read(BEDS)
    const drawn = before.replyAt!
    expect(entries(before)).toEqual([`${ASK}@${at(6)}`, `description@${drawn}`])
    // The node rewrites its description; his page still draws the one of `drawn`.
    await store.patchThread(leadId, BEDS, { reply: 'The raised beds are mulched; the left one also has new compost.' }, `task:${leadId}`)
    const rewritten = await read(BEDS)
    expect(rewritten.replyAt).not.toBe(drawn)
    // What his page sends today for that box.
    const res = await press(BEDS, { ack_answers: [{ id: 'description', at: drawn }] })
    expect(res.status).toBe(200)
    const after = await read(BEDS)
    expect(after.closed).toBeUndefined()
    expect(after.state).toBe('answered')
    // The newer description is unread, its own box; his question's box untouched.
    expect(entries(after)).toEqual([`${ASK}@${at(6)}`, `description@${rewritten.replyAt}`])
    expect(after.messages[0]!.readAt).toBeUndefined()
  })

  it('his press on the box of an answer filed anew since he saw it is taken: the new answer stays unread', async () => {
    const before = await read(NETS)
    // His page drew the answer of minute 5; the one of minute 6 was filed in its place since.
    expect(before.messages[0]!.answer!.at).toBe(at(6))
    const res = await press(NETS, { ack_answers: [{ id: 'tm-0000a5e021', at: at(5) }] })
    expect(res.status).toBe(200)
    const after = await read(NETS)
    expect(after.messages[0]!.readAt).toBeUndefined()
    expect(after.closed).toBeUndefined()
    expect(entries(after)).toContain(`tm-0000a5e021@${at(6)}`)
  })

  it('the whole card\'s Acknowledge all whose every entry changed is still refused as changed', async () => {
    const now = await read(BEDS)
    const res = await press(BEDS, { ack_answers: [{ id: 'description', at: at(10) }, { id: ASK, at: at(5) }] })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { code?: string; error?: { code?: string } }).error?.code ?? 'thread_changed').toBe('thread_changed')
    const after = await read(BEDS)
    expect(entries(after)).toEqual(entries(now))
  })
})
