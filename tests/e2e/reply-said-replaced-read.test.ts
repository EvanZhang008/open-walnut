/**
 * The phone's read of one thread (GET /api/v1/tasks/:id/threads/:thread, org-threads-v1.ts) for a
 * thread whose requests layer holds a `replaces` (review r1 of the double-drawn replies fix, B1). A
 * slot rewrite files `replaces` with threads_reply_said off too, and the card's counts are computed
 * on the server: so with the switch off the read must say exactly what it says for the same thread
 * with no `replaces` at all, and with it on a slot rewritten A, B, A or one answer filed for two
 * messages with only the later rewritten still reads its current answer as unread. With it on, a
 * real correction (replaces="#1") reads the answer it replaced as history, so a thread whose only
 * unread answer is that one is no longer counted: the server's reader of the switch is wired
 * (reply-said-switch.ts).
 * Each shape is stored on one node, its twin with every `replaces` taken out on another, so no
 * answer is shared between them. Invented garden data (tests/helpers/said-replaced-shapes.ts).
 * What's real: server, routes, config, task and threads stores. Mocked: constants.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-said-replaced-read'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { corrected, get, revert, twoForOne, withoutReplaces } from '../helpers/said-replaced-shapes.js'

/** The correction, with his read mark on the corrected answer: the only answer left unread is the one it replaced. */
function correctedRead() {
  const f = corrected()
  return { ...f, threads: f.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === 'tm-e00032' ? { ...m, readAt: m.answer!.at } : m)) })) }
}
/** The correction of holding words: the store keeps them, so the server still owes his question (heldOpen). */
function correctedHeld() {
  const f = corrected()
  return { ...f, threads: f.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === 'tm-e00031' ? { ...m, answer: { ...m.answer!, interim: true } } : m)) })) }
}
const SHAPES = { corrected, correctedRead, correctedHeld, revert, twoForOne }
type Name = keyof typeof SHAPES
const ID: Record<Name, string> = { corrected: 'th-eeeeee000061', correctedRead: 'th-eeeeee000064', correctedHeld: 'th-eeeeee000065', revert: 'th-eeeeee000062', twoForOne: 'th-eeeeee000063' }

let base = ''
let node = ''
let twin = ''

async function put(lead: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads }))
}

async function config(experimental: Record<string, boolean>): Promise<void> {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(res.status).toBe(200)
}

/** The read of `name` on a node, with the node's id named alike and every `replaces` left out (the stored records carry it as stored). */
async function read(lead: string, name: Name): Promise<string> {
  const res = await fetch(`${base}/api/v1/tasks/${lead}/threads/${ID[name]}`)
  expect(res.status).toBe(200)
  return JSON.stringify(await res.json(), (k, v) => (k === 'replaces' ? undefined : v)).split(lead).join('<node>')
}

/** The reply as the card in force (with the switches it needs) and numbered requests: where threads_reply_said can act. */
const CARD_ON = { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true }

beforeAll(async () => {
  node = (await ensureProjectLead('Orchard')).id
  twin = (await ensureProjectLead('Meadow')).id
  const of = (name: Name) => ({ ...get(SHAPES[name]()), id: ID[name] })
  await put(node, (Object.keys(SHAPES) as Name[]).map(of))
  await put(twin, (Object.keys(SHAPES) as Name[]).map((n) => withoutReplaces(of(n))))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await config({ ...CARD_ON, threads_reply_said: false })
  await vi.waitFor(() => { expect(replyIsCardNow() && !replySaidNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the phone\'s read of a thread with a `replaces`', () => {
  it('threads_reply_said off: byte-identical to the same thread with no `replaces`, for every shape', async () => {
    for (const name of Object.keys(SHAPES) as Name[]) {
      const own = await read(node, name)
      expect(own).toContain('"answerFiled"')
      expect(own, name).toBe(await read(twin, name))
    }
  })

  it('threads_reply_said on: the revert and the two-for-one still read as with no `replaces`; a real correction reads its old answer as history', async () => {
    await config({ ...CARD_ON, threads_reply_said: true })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(true) }, { timeout: 5000 })
    expect(await read(node, 'revert')).toBe(await read(twin, 'revert'))
    expect(await read(node, 'twoForOne')).toBe(await read(twin, 'twoForOne'))
    // The answer the correction replaced is history: nothing is left for him to read, so the thread is no longer counted.
    const counted = async (lead: string) => (JSON.parse(await read(lead, 'correctedRead')) as { thread: { counted: boolean } }).thread.counted
    expect(await counted(twin)).toBe(true)
    expect(await counted(node)).toBe(false)
  })

  it('threads_reply_said on: the message whose answer was corrected carries hold_replaced, so the phone draws it as history, once (2026-12-10)', async () => {
    // The phone draws its boxes itself and reads no `replaces`: the route's mark is how it draws the old answer behind Earlier.
    const marks = async (lead: string, name: Name) => (JSON.parse(await read(lead, name)) as { thread: { messages: Array<{ id: string; hold_replaced?: true }> } })
      .thread.messages.map((m) => `${m.id}${m.hold_replaced ? ' replaced' : ''}`)
    for (const name of ['corrected', 'correctedRead'] as const) {
      expect(await marks(node, name), name).toEqual(['tm-e00031 replaced', 'tm-e00032'])
      expect(await marks(twin, name), name).toEqual(['tm-e00031', 'tm-e00032'])
    }
    // Corrected holding words are no answer: no mark, so the phone keeps the question owed as the server does.
    expect(await marks(node, 'correctedHeld')).toEqual(['tm-e00031', 'tm-e00032'])
    // The list read carries it too.
    const res = await fetch(`${base}/api/v1/tasks/${node}/threads`)
    const list = (await res.json()) as { threads: Array<{ id: string; messages: Array<{ id: string; hold_replaced?: true }> }> }
    expect(list.threads.find((t) => t.id === ID.corrected)!.messages.map((m) => !!m.hold_replaced)).toEqual([true, false])
    // Switched off again: no mark (the first test reads every shape byte-identical to its twin).
    await config({ ...CARD_ON, threads_reply_said: false })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(false) }, { timeout: 5000 })
    expect(await marks(node, 'corrected')).toEqual(['tm-e00031', 'tm-e00032'])
  })
})
