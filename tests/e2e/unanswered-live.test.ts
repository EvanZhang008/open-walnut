/**
 * He asks in two Requests of one thread, from the Reply of each, and the agent answers only the second: the first question
 * still says "No reply yet" (Status5.unanswered), on the path of a running session: his words go through the send route, are
 * filed by the capture there, a turn of the session runs and ends on them, and the answer is a PATCH from that session
 * (2026-12-26: the same messages put straight into the store kept it; the live ones lost it). Invented garden data.
 *
 * What's real: server, bus, task store, threads store, queue, session runner. Mocked: constants, the daemon, the CLI.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-unanswered-live'))

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { untilSessionSettled } from '../helpers/session-settled.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
interface Reply { id?: string; at: string; text: string }
interface Shown { state: string; status5: { unanswered?: string[] }; messages: Array<{ id: string; text: string; at: string; req?: number; sameAs?: string; replies?: Reply[] }> }
let daemon: MockDaemon, base = '', leadId = '', sid = ''

async function api<T>(method: string, p: string, body?: unknown, caller?: string): Promise<T> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(caller ? { 'x-walnut-caller-sid': caller } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.ok, `${method} ${p}: ${res.status} ${text}`).toBe(true)
  return JSON.parse(text) as T
}
const read = async (id: string) => (await api<{ thread: Shown }>('GET', `/api/v1/tasks/${leadId}/threads/${id}`)).thread
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** Two Requests, each with its answer: the first read, the second still his to read. */
async function twoBeds(key: string): Promise<{ id: string; far: string; near: string; farSaid: Reply; nearSaid: Reply }> {
  const id = `th-${key}`, far = `tm-${key.slice(0, 11)}1`, near = `tm-${key.slice(0, 11)}2`
  const said = (n: string, min: number, text: string) => ({ id: `rp-${key.slice(0, 11)}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true })
  const farSaid = said('1', 70, 'The far bed gets sun till three.'), nearSaid = said('2', 50, 'The near bed drains well.')
  const asked = (mid: string, req: number, min: number, asks: string, r: Reply, more: object) => ({ id: mid, at: ago(min), text: asks.toLowerCase(), asks, via: 'chat', readsNothing: true, req, round: 'A', answer: { text: r.text, at: r.at }, replies: [r], ...more })
  const thread = { id, title: 'Two beds', titled: true, state: 'answered', createdAt: ago(200), updatedAt: ago(50), messages: [
    asked(far, 1, 75, 'Does the far bed get sun?', { ...farSaid, acted: { how: 'ack', at: ago(65) } } as Reply, { readAt: ago(65) }),
    asked(near, 2, 60, 'Does the near bed drain?', nearSaid, {}),
  ] }
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [thread] }))
  return { id, far, near, farSaid, nearSaid }
}

/** He presses Reply under `on` and sends. */
async function replies(thread: string, re: string, on: Reply, text: string): Promise<string> {
  await api('POST', `/api/v1/sessions/${sid}/messages`, { text, threadId: thread, threadRe: re, threadReAt: on.at, threadReply: on.id })
  let id = ''
  await vi.waitFor(async () => { id = (await read(thread)).messages.find((m) => m.text === text)?.id ?? ''; expect(id).not.toBe('') }, { timeout: 10_000, interval: 50 })
  return id
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await api('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS } })
  await vi.waitFor(() => expect(requestResponseNow()).toBe(true), { timeout: 5000 })
  leadId = (await ensureProjectLead('Allotment')).id
  sid = (await sessionRunner.startSession({ taskId: leadId, cwd: WALNUT_HOME, message: 'Ready', project: 'Allotment', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
}, 150_000)
afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
}, 60_000)

/** He asks in the first Request, then in the second, each a turn of its own. */
async function asksInBoth(key: string): Promise<{ id: string; wide: string; deep: string }> {
  const { id, far, near, farSaid, nearSaid } = await twoBeds(key)
  const wide = await replies(id, far, farSaid, 'how wide is the far bed')
  await untilSessionSettled(sid)
  const deep = await replies(id, near, nearSaid, 'and the near bed, how deep is it')
  await untilSessionSettled(sid)
  expect((await read(id)).status5.unanswered).toEqual([wide, deep])
  return { id, wide, deep }
}
const says = (id: string, reply: string) => api<{ to_fix?: string }>('PATCH', `/api/v1/tasks/${leadId}/threads/${id}`, { reply, state: 'answered' }, sid)
const under = (t: Shown, id: string) => t.messages.find((m) => m.id === id)?.replies?.map((r) => r.text)

it('the question of the first Request waits on, when the turn on what he asked in the second answers that one', async () => {
  const { id, far, near, farSaid, nearSaid } = await twoBeds('0000be000001')
  const wide = await replies(id, far, farSaid, 'how wide is the far bed')
  await untilSessionSettled(sid)
  // The mock CLI says what his words carry: the answer, and the thread's line under it.
  const reply = `The near bed is two feet deep.\n\n<walnut-card thread="${id}" state="done"/>`
  const deep = await replies(id, near, nearSaid, `stream-partial-say:${Buffer.from(reply).toString('base64url')}`)
  await untilSessionSettled(sid)
  await vi.waitFor(async () => expect((await read(id)).status5.unanswered).toEqual([wide]), { timeout: 10_000, interval: 100 })
  const t = await read(id)
  expect(under(t, deep)).toEqual(['The near bed is two feet deep.'])
  expect(under(t, wide) ?? []).toEqual([])
  // The agent hears on its next message that the first one waits on, and how to say its words answer that one too.
  const no = (x: string) => t.messages.find((m) => m.id === x)!.req!
  await vi.waitFor(() => expect(ridingKeys(sid).map((k) => ridingLine(sid, k) ?? '').join('\n')).toContain(`these words went to #${no(deep)}; #${no(wide)} (${wide}) waits for an answer`), { timeout: 10_000, interval: 100 })
  // The one that waits alone is answered by a thread_update, which names none.
  expect((await says(id, 'The far bed is three feet wide.')).to_fix).toBeUndefined()
  const now = await read(id)
  expect([now.status5.unanswered, under(now, wide)]).toEqual([undefined, ['The far bed is three feet wide.']])
}, 90_000)

it('a thread_update that names none answers neither of the two that wait, and its answer says which wait and how to name one', async () => {
  const { id, wide, deep } = await asksInBoth('0000be000021')
  const { to_fix: told } = await says(id, 'Both beds were measured this morning, with the long tape.')
  const t = await read(id), no = (x: string) => t.messages.find((m) => m.id === x)!.req!
  expect(t.status5.unanswered).toEqual([wide, deep])
  expect(told).toBe(`${id}: #${no(wide)} (${wide}), #${no(deep)} (${deep}) wait for an answer; these words name none, so they answer none. If they answer any, say them over a line with request="<its id>", one for each.`)
}, 90_000)

// 2026-12-31: a thread_update after his pick left the question waiting, and the card line of the pick's own turn, which most replies end with, took it.
it.each([
  ['0000be000081', 'the line', (id: string) => `<walnut-card thread="${id}" state="done"/>`],
  ['0000be000091', 'the next decision', (id: string) => `<walnut-card thread="${id}" state="needs" ask="Fine moss or coarse?" options="Fine; Coarse" kind="user_own" why="The owner of the garden picks the material."/>`],
])('he picks a choice beside a question with no answer (%s): %s of the turn on that pick answers no question, and the session is told which waits', async (key, _what, tag) => {
  const { id, near, nearSaid } = await twoBeds(key), WORDS = 'Moss goes on the path.'
  const deep = await replies(id, near, nearSaid, 'how deep is it')
  await untilSessionSettled(sid)
  await says(id, 'It is two feet deep.')
  expect(under(await read(id), deep)).toEqual(['It is two feet deep.'])
  // The mock CLI says the words of the file the choice names (a choice's label is short).
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moss-')), moss = `stream-partial-sayfile:${path.join(dir, 'w')}`
  await fs.writeFile(path.join(dir, 'w'), `${WORDS}\n\n${tag(id)}`)
  await api('PATCH', `/api/v1/tasks/${leadId}/threads/${id}`, { state: 'needs', ask: 'Which goes on the path?', options: [moss, 'Bark'], user_kind: 'user_own', user_kind_why: 'The owner of the garden picks the material.' }, sid)
  await api('PATCH', `/api/v1/tasks/${leadId}/threads/${id}`, { answer_off: deep }, sid)
  expect((await read(id)).status5.unanswered).toEqual([deep])
  const askId = (await read(id) as Shown & { askId?: string }).askId
  await api('POST', `/api/v1/sessions/${sid}/messages`, { text: moss, threadId: id, threadAsk: askId })
  const said = async () => (await read(id)).messages.flatMap((m) => (m.replies ?? []) as Array<Reply & { noAnswer?: true }>).filter((r) => r.text.startsWith(WORDS))
  await vi.waitFor(async () => expect(await said()).toHaveLength(1), { timeout: 20_000, interval: 100 })
  await untilSessionSettled(sid)
  const t = await read(id), no = t.messages.find((m) => m.id === deep)!.req!
  expect(t.messages.find((m) => m.text === moss)).toMatchObject({ text: moss, picked: true })
  expect([t.status5.unanswered, (await said()).map((r) => !!r.noAnswer)]).toEqual([[deep], [true]])
  await vi.waitFor(() => expect(ridingKeys(sid).map((k) => ridingLine(sid, k) ?? '').join('\n')).toMatch(new RegExp(`#${no} \\(${deep}\\) waits for an answer; these words name none|he still waits for an answer to "how deep is it" \\(${deep}\\)`)), { timeout: 10_000, interval: 100 })
  await fs.rm(dir, { recursive: true, force: true })
}, 90_000)

it('two lines of his in one Request are answered by the one answer', async () => {
  const { id, near, nearSaid } = await twoBeds('0000be000011')
  await replies(id, near, nearSaid, 'how deep is it')
  await untilSessionSettled(sid)
  await replies(id, near, nearSaid, 'and is it stony')
  await untilSessionSettled(sid)
  await says(id, 'It is two feet deep, with no stones.')
  expect((await read(id)).status5.unanswered).toBeUndefined()
}, 90_000)

it('a line that names their Request answers two lines of his with one reply, under the newest', async () => {
  const { id, near, nearSaid } = await twoBeds('0000be000071')
  const deep = await replies(id, near, nearSaid, 'how deep is it')
  await untilSessionSettled(sid)
  const no = (await read(id)).messages.find((m) => m.id === deep)!.req!, words = 'It is two feet deep, and stony.'
  const stony = await replies(id, near, nearSaid, `stream-partial-say:${Buffer.from(`${words}\n\n<walnut-card thread="${id}" state="done" continues="#${no}"/>`).toString('base64url')}`)
  await untilSessionSettled(sid)
  await vi.waitFor(async () => expect((await read(id)).status5.unanswered).toBeUndefined(), { timeout: 10_000, interval: 100 })
  const t = await read(id)
  expect([deep, stony].map((x) => under(t, x) ?? [])).toEqual([[], [words]])
}, 90_000)

it('a decision a turn asks is the reply to what he asked in it, and the one question left takes the next', async () => {
  const { id, far, near, farSaid, nearSaid } = await twoBeds('0000be000031')
  const wide = await replies(id, far, farSaid, 'how wide is the far bed')
  await untilSessionSettled(sid)
  const line = (ask: string, options: string) => `The board can go two ways here.\n\n<walnut-card thread="${id}" state="needs" ask="${ask}" options="${options}" kind="user_own" why="The owner of the garden picks the material."/>`
  const deep = await replies(id, near, nearSaid, `stream-partial-say:${Buffer.from(line('Boards or stones for the near bed?', 'Boards; Stones')).toString('base64url')}`)
  await untilSessionSettled(sid)
  const asks = (t: Shown, on: string) => (t.messages.find((m) => m.id === on)?.replies as Array<Reply & { kind: string; noAnswer?: true; acted?: unknown }> | undefined ?? []).filter((r) => r.kind === 'ask' && !r.acted && !r.noAnswer).length
  await vi.waitFor(async () => { const t = await read(id); expect([t.state, t.status5.unanswered, asks(t, deep), asks(t, wide)]).toEqual(['needs', [wide], 1, 0]) }, { timeout: 10_000, interval: 100 })
  const now = await read(id), no = (x: string) => now.messages.find((m) => m.id === x)!.req!
  await vi.waitFor(() => expect(ridingKeys(sid).map((k) => ridingLine(sid, k) ?? '').join('\n')).toContain(`these words went to #${no(deep)}; #${no(wide)} (${wide}) waits for an answer`), { timeout: 10_000, interval: 100 })
  await api('PATCH', `/api/v1/tasks/${leadId}/threads/${id}`, { reply: 'The far bed can be three or four feet wide.', state: 'needs', ask: 'Three feet or four?', options: ['Three', 'Four'], user_kind: 'user_own', user_kind_why: 'The owner of the garden picks the material.' }, sid)
  const t = await read(id)
  expect([t.status5.unanswered, asks(t, wide)]).toEqual([undefined, 1])
}, 90_000)

it('a number that is a place on the card, or a Request of another card, is told to the session with its next message, with the card that holds it', async () => {
  const { id, near, nearSaid } = await twoBeds('0000be000041'), hedge = 'th-0000be000049', file = path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`)
  // The beds hold Requests #81 and #82 at the places 71 and 72; the hedge holds #71 and #72, which no other card here does.
  const kept = JSON.parse(await fs.readFile(file, 'utf8')) as { threads: Array<{ messages: Array<Record<string, unknown>> }> }, beds = kept.threads[0]!
  beds.messages = beds.messages.map((m, i) => ({ ...m, req: i + 81, n: i + 71 }))
  const his = (n: number) => ({ id: `tm-0000be0000${n}`, at: ago(100 - n), text: `hedge question ${n}`, via: 'chat', readsNothing: true, req: n, n, round: 'A' })
  kept.threads.push({ id: hedge, title: 'The hedge', titled: true, state: 'working', createdAt: ago(200), updatedAt: ago(90), messages: [his(71), his(72)] } as never)
  await fs.writeFile(file, JSON.stringify(kept))
  expect((await read(id)).messages.map((m) => m.req)).toEqual([81, 82])

  /** His words make the session say `words` above a line with `attrs`, and that turn ends. */
  const turn = async (words: string, attrs: string) => {
    const mid = await replies(id, near, nearSaid, `stream-partial-say:${Buffer.from(`${words}\n\n<walnut-card thread="${id}" state="done" ${attrs}/>`).toString('base64url')}`)
    await untilSessionSettled(sid)
    await vi.waitFor(async () => expect((await read(id)).messages.flatMap((m) => m.replies ?? []).map((r) => r.text)).toContain(words), { timeout: 10_000, interval: 100 })
    return mid
  }
  /** What the session's CLI is handed from here on, once it holds `words`. */
  const handed = async (from: number, words: string) => {
    await replies(id, near, nearSaid, `and then, after ${from}`)
    const got = () => daemon.getCommandHistory().slice(from).filter((c) => ['start', 'send'].includes(c.cmd) && c.payload.sid === sid).map((c) => String(c.payload.message ?? '')).join('\n')
    await vi.waitFor(() => expect(got()).toContain(words), { timeout: 20_000, interval: 100 })
    await untilSessionSettled(sid)
    return got()
  }
  let from = daemon.getCommandHistory().length
  await turn('The near bed drains in an hour.', 'continues="#72"')
  expect(under(await read(id), near)).toContain('The near bed drains in an hour.')
  expect(await handed(from, 'request="#72" was read as #82')).toContain(`#72 itself is on ${hedge}`)

  from = daemon.getCommandHistory().length
  await turn('The far bed gets sun till four.', 'replaces="#71"')
  const t = await read(id) as unknown as { messages: Array<{ replies?: Array<{ replaces?: string }> }> }
  expect(t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.replaces)).toEqual([])
  expect(await handed(from, 'replaces="#71" was not applied')).toContain(`#71 is on ${hedge}`)
}, 120_000)

it('a correction of a Request whose one answer stands under another stays under the Request it names, and the session is told what it can name', async () => {
  const { id, wide, deep } = await asksInBoth('0000be000061'), near = 'tm-0000be000062', nearSaid = (await read(id)).messages.find((m) => m.id === near)!.replies![0]!
  const no = async (x: string) => (await read(id)).messages.find((m) => m.id === x)!.req!
  const BOTH = 'Both beds are three feet wide and deep.', RIGHT = 'The far bed is four feet wide.', [w, d] = [await no(wide), await no(deep)]
  const turn = async (words: string, attrs: string) => {
    const mid = await replies(id, near, nearSaid, `stream-partial-say:${Buffer.from(`${words}\n\n<walnut-card thread="${id}" state="done" ${attrs}/>`).toString('base64url')}`)
    await untilSessionSettled(sid)
    await vi.waitFor(async () => expect((await read(id)).messages.flatMap((m) => m.replies ?? []).map((r) => r.text)).toContain(words), { timeout: 10_000, interval: 100 })
    return mid
  }
  // Under the near bed's Request he has two lines by now: the answer stands once, under the newest.
  const both = await turn(BOTH, `continues="#${w} #${d}"`), kept = (t: Shown) => t.messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text === BOTH).map(() => m.id))
  expect(kept(await read(id))).toEqual([both])

  const from = daemon.getCommandHistory().length, newest = await turn(RIGHT, `replaces="#${w}"`), t = await read(id)
  expect([under(t, wide), under(t, deep) ?? [], under(t, both), under(t, newest) ?? []]).toEqual([[RIGHT], [], [BOTH], []])
  expect(t.messages.flatMap((m) => (m.replies ?? []) as Array<Reply & { replaces?: string }>).filter((r) => r.replaces)).toEqual([])
  await replies(id, near, nearSaid, 'and thank you')
  const got = () => daemon.getCommandHistory().slice(from).filter((c) => ['start', 'send'].includes(c.cmd) && c.payload.sid === sid).map((c) => String(c.payload.message ?? '')).join('\n')
  // The name it is given is that of a reply under the other Request with those words.
  const names = t.messages.filter((m) => m.req === d).flatMap((m) => (m.replies ?? []) as Array<Reply & { name: string }>).filter((r) => r.text === BOTH).map((r) => r.name)
  const given = (name: string) => `replaces="#${w}" was not applied (nothing of yours to replace under #${w}: the answer to it is ${name} under #${d}, which it answers too; to correct it for both, say replaces="#${d} ${name}")`
  expect(names).toHaveLength(1)
  await vi.waitFor(() => expect(got()).toContain(given(names[0]!)), { timeout: 20_000, interval: 100 })
  expect(got()).toContain(`so its reply was filed under #${w}.`)
}, 120_000)
