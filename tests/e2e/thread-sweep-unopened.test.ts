/**
 * "Acknowledge all before <day>" from a page of lighter cards (threads_light_card), on a real server: the page says which unread
 * answers he had whole in front of him (`whole`), and a card with a longer one that is not among them is neither counted nor read
 * (src/core/org/long-answer.ts). A page that says nothing counts and reads as before. Invented garden data.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sweep-unopened'))

import { WALNUT_HOME } from '../../src/constants.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { SWEEP_ID } from '../../src/core/org/thread-sweep.js'
import { forgetSweepBatches } from '../../src/core/org/thread-sweep-batch-store.js'
import { startServer, stopServer } from '../../src/web/server.js'

const SHORT = 'th-0000000b6e01', LONG = 'th-0000000b6e02'
const at = ((t0) => (min: number) => new Date(t0 + min * 60_000).toISOString())(Date.now() - 120 * 60_000)
const WORDS = ['Take the cedar boards.', 'I looked at three kinds:', '- Cedar lasts twenty years and needs no paint.\n- Pine wants paint every spring.\n- Oak splits at the screws.', 'The saw is booked for Friday.'].join('\n\n')
let base = '', node = ''
const call = async <T,>(method: string, url: string, data?: unknown): Promise<{ status: number; body: T }> => {
  const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) })
  return { status: res.status, body: (await res.json()) as T }
}
const older = async (whole?: object) => (await call<{ node: number; all: number }>('POST', '/api/v1/org/threads-sweep/older', { node, ...(whole ? { whole } : {}) })).body
const ack = async (whole?: object) => (await call<{ batch: string; cards: number; threads: string[] }>('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node, ...(whole ? { whole } : {}) })).body
const readOf = async (id: string) => !!(await store.readThreads(node)).threads.find((t) => t.id === id)!.messages[0]!.readAt

beforeAll(async () => {
  node = (await ensureProjectLead('Bench')).id
  const thread = (id: string, n: number, text: string) => ({ id, title: `Bench ${n}`, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(12), by: 'task:lead', messages: [{ id: `tm-0000b6e0${n}`, at: at(2), text: `Which wood for bench ${n}?`, via: 'chat', readsNothing: true, answer: { text, at: at(4), part: true } }] })
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [thread(SHORT, 1, 'Cedar.'), thread(LONG, 2, WORDS)] }))
  base = `http://127.0.0.1:${((await startServer({ port: 0, dev: true })).address() as AddressInfo).port}`
  await call('PUT', '/api/config', { experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_conversation_status: true, threads_request_response: true, [SWEEP_ID]: true } })
}, 60_000)
afterAll(async () => { await forgetSweepBatches(); await stopServer() })

it('leaves the card of a long answer he has not opened, and reads it once the page had it whole', async () => {
  expect(await older(), 'a page that says nothing').toMatchObject({ node: 2, all: 2 })
  expect(await older({})).toMatchObject({ node: 1, all: 1 })
  const made = await ack({})
  expect(made).toMatchObject({ cards: 1, threads: [SHORT] })
  expect([await readOf(SHORT), await readOf(LONG)]).toEqual([true, false])

  // Its answer by the id the thread keeps it by, as the page names it.
  const row = (await store.readThreads(node)).threads.find((t) => t.id === LONG)!.messages[0] as unknown as { id: string; replies?: Array<{ id?: string }> }
  const whole = { [LONG]: [row.replies?.[0]?.id ?? row.id] }
  expect(await older(whole)).toMatchObject({ node: 1, all: 1 })
  expect(await ack(whole)).toMatchObject({ cards: 1, threads: [LONG] })
  expect(await readOf(LONG)).toBe(true)
})

it('refuses a list it cannot read, in words', async () => {
  for (const whole of [[], 'all', { [LONG]: 'rp-1' }, { [LONG]: [1] }]) {
    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node, whole })
    expect(res.status, JSON.stringify(whole)).toBe(400)
    expect(JSON.stringify(res.body)).toMatch(/whole must be an object/)
  }
})
