/**
 * An installed app that predates "his own first post is read from the start" (thread-view.ts hisOpener:
 * the phone, an older page) still draws an Acknowledge on a first post he wrote, and sends it as
 * `ack_answers: [{ id: "opener", at }]` on the frozen route PATCH /api/v1/tasks/:id/threads/:tid. The
 * server used to record that press on a card at work or waiting. With the rule it found the post read
 * already and refused the press, 409 `already_read`: a key that answers an error on an app he cannot
 * update at once. On a real server:
 *
 *   1. the press on his own first post is taken (200) on a card at work and on one that waits, with or
 *      without the box's own flag (`ack_skip_stale`, which the phone does not send), and writes nothing
 *      (no state, no close, no read mark, the card's time as it was);
 *   2. a press that names a time the post never had is still refused as before (it is not that post);
 *   3. the same press on a first post the NODE wrote reads it, as before.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-own-opener-ack'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'

let base = ''
let leadId = ''
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WORK = 'th-0000000b7e01'
const WAIT = 'th-0000000b7e02'
const NODE = 'th-0000000b7e03'

/** A card whose first post `by` wrote, nothing else on it. */
const card = (id: string, title: string, state: string, by: string): OrgThread => ({
  id, title, titled: true, state, createdAt: at(0), updatedAt: at(0), by, messages: [],
  opener: { text: `${title}: please look at it this week.`, at: at(0), from: 'node', by },
}) as OrgThread

async function switches(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on, threads_card_boxes: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(on) }, { timeout: 5000 })
}

const read = async (id: string): Promise<OrgThread> => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`)).json()) as { thread: OrgThread }).thread
const press = (id: string, body: object) => fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** What a press may not move. */
const kept = (t: OrgThread) => ({ state: t.state, closed: t.closed ?? null, updatedAt: t.updatedAt, entriesRead: t.entriesRead ?? null, known: t.known ?? null, ackedAt: t.ackedAt ?? null })

beforeAll(async () => {
  leadId = (await ensureProjectLead('Orchard')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [
    card(WORK, 'The plum tree', 'working', 'human'), card(WAIT, 'The pear tree', 'pending', 'human'), card(NODE, 'The apple tree', 'working', `task:${leadId}`),
  ] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await switches(true)
}, 60_000)

afterAll(async () => { await switches(false).catch(() => {}); await stopServer() })

describe('an older app\'s Acknowledge on a first post he wrote himself', () => {
  it.each([[WORK, 'at work'], [WAIT, 'waiting']])('is taken as done on a card %s (%s), and writes nothing', async (id) => {
    const before = await read(id)
    for (const flag of [{}, { ack_skip_stale: true }]) {
      const res = await press(id, { ack_answers: [{ id: 'opener', at: before.opener!.at }], ...flag })
      expect(res.status, await res.clone().text()).toBe(200)
      expect(kept(await read(id))).toEqual(kept(before))
    }
  })

  it('a press that names a time his post never had is refused, as before', async () => {
    const res = await press(WORK, { ack_answers: [{ id: 'opener', at: at(30) }] })
    expect(res.status).toBe(409)
  })

  it('the same press on a first post the node wrote reads it, as before', async () => {
    const before = await read(NODE)
    const res = await press(NODE, { ack_answers: [{ id: 'opener', at: before.opener!.at }] })
    expect(res.status).toBe(200)
    expect((await read(NODE)).entriesRead?.opener).toBe(before.opener!.at)
  })
})
