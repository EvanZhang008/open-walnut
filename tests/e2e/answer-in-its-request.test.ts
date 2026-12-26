/**
 * A question of his in one Request waits until it is answered there (thread-status5.ts coveredIn): the node answers what he
 * asked after it in another Request, by the thread's summary, on a real server, and the page draws what that server serves
 * (2026-12-26: "No reply yet" went from the first, and nobody had answered it). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-in-its-request'))

import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { conversationStatusNow } from '../../src/core/org/conversation-status-switch.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'

let base = '', leadId = ''
interface Held { id: string; text: string; sameAs?: string; req: number; answer?: { text: string }; replies?: Array<{ text: string; for?: number[] }> }
interface Shown { state: string; status5: { unanswered?: string[] }; messages: Held[] }
const url = (id: string) => `${base}/api/v1/tasks/${leadId}/threads/${id}`
const read = async (id: string) => ((await (await fetch(url(id))).json()) as { thread: Shown }).thread

beforeAll(async () => {
  leadId = (await ensureProjectLead('Allotment')).id
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const said = (min: number, text: string) => ({ name: 'A1', at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, acted: { how: 'ack', at: ago(10) } })
  const asked = (n: string, req: number, min: number, text: string, more: object) => ({ id: `tm-0000ac${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req, round: 'A', ...more })
  const thread = { id: 'th-0000000ac901', title: 'The old alarm', titled: true, state: 'answered', createdAt: ago(90), updatedAt: ago(4), messages: [
    asked('11', 1, 80, 'Can the old alarm go off?', { asks: 'Can the old alarm go off?', replies: [said(70, 'Not yet, wait one more night.')] }),
    asked('12', 2, 60, 'Did the roses freeze?', { asks: 'Did the roses freeze?', replies: [said(4, 'No, they are fine.')] }),
    // Marked as every message of his is since each needs an answer of its own Request (request-groups.ts answerStands); an older one is not held to it.
    asked('13', 3, 30, 'and who hears the bell', { sameAs: 'tm-0000ac11', ownAnswer: true }),
  ] }
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [thread] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_requests: true, threads_reply_said: true, threads_conversation_status: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true, threads_request_response: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect([threadsRequestsNow(), conversationStatusNow(), requestResponseNow()]).toEqual([true, true, true]) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { await stopServer() })

it('a summary written after what he asked in the second Request leaves the open question of the first waiting', async () => {
  const id = 'th-0000000ac901'
  expect((await read(id)).status5.unanswered).toEqual(['tm-0000ac13'])
  await store.fileThreadMessage(leadId, { text: 'and the tulips', via: 'follow-up', at: new Date().toISOString(), threadId: id, re: 'tm-0000ac12' } as never)
  await new Promise((r) => setTimeout(r, 5))
  await store.patchThread(leadId, id, { reply: 'The tulips are fine too.', state: 'answered' } as never, `task:${leadId}`)
  const t = await read(id)
  // The summary names neither of the two that wait, so it answers neither (unnamed-answer.ts; unanswered-live.test.ts has the answer that names one).
  const tulips = t.messages.find((m) => m.text === 'and the tulips')!.id
  expect(t.status5.unanswered, JSON.stringify(t, null, 1)).toEqual(['tm-0000ac13', tulips])
  // And the card draws it as waiting: it had one box with the question answered after it, and was cut out as waiting for nothing.
  // Loaded only now: the page's modules put their own reading of the switches in place of the server's.
  const { requestPageBoxes, requestSwitches } = await import('../helpers/request-page.js')
  requestSwitches(true)
  const { boxes } = requestPageBoxes(t as never)
  const box = [...boxes.open, ...boxes.earlier].find((b) => b.messages.some((m) => m.id === 'tm-0000ac13'))!
  expect([box.messages.map((m) => m.id), box.text, box.waits]).toEqual([['tm-0000ac13'], undefined, undefined])
})
