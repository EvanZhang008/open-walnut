/**
 * Every open thread's label is whole (experiment threads_explicit_open, src/core/org/thread-label-check.ts):
 * a description of what he asked and why, and a TL;DR that fits his card. Said by the server, never held
 * (the user, 2026-12-21):
 *   (a) thread_create through the route and through the op, from a node's own finding and from his
 *       chat: a thread with no description, or one that only repeats its title, is opened all the
 *       same and its answer's `to_fix` says what is missing and the call that writes it; one with a
 *       description keeps it and says nothing;
 *   (b) the open-thread list marks a thread with none and asks for it; once thread_update writes one
 *       it says nothing more;
 *   (b2) a TL;DR thread_update gave that was cut to fit his card: written cut, `to_fix` says so, the
 *       list marks it until a line that fits is written;
 *   (c) a card line on a thread with no description is written, and its receipt (the line that rides
 *       his next message) says the description is missing;
 *   (d) off: as before, nothing said and no description stored from a node's own open.
 *
 * What's real: server, routes, ops, stores, the turn end. Mocked: constants, the daemon file reader and
 * the CLI. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-label', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { explicitOpenNow } from '../../src/core/org/thread-agent-files.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { NO_DESCRIPTION, threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { describeCall, shortTldrCall } from '../../src/core/org/thread-label-check.js'
import { getTask } from '../../src/core/task-manager.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { cliTakesAndAnswers, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000000d0a1'
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)
const line = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`

async function asSession(method: string, path: string, body: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${flow.base}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}
const create = (body: Record<string, unknown>) => asSession('POST', `/tasks/${flow.taskId}/threads/open`, body)
async function op(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await executeOp(name, { task: flow.taskId, ...args }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: Record<string, any> }).result
}
const held = async () => threadsHeldText((await threadsHeldFor(await getTask(flow.taskId)))!) ?? ''
/** A node's own open, each with words of its own (an open about what another names would join it: thread-one-object-join.ts). */
const nodeOpen = (title: string) => ({ from: 'node', title, text: `${title}: a note for the runner beans.`, state: 'answered', reply: `${title}: settled this week.` })

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Stake the beans', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_agent_files: true, threads_chat_first: true, threads_explicit_open: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(explicitOpenNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Staking the beans.'
}, 180_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('every open thread has a description, asked for and never refused', () => {
  let bare = ''
  let poles = ''

  it('(a) the route and the op open a thread with none and say so; one with a description keeps it', async () => {
    const r = await create({ ...nodeOpen('Bean poles') })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    bare = r.json.thread.id
    expect(r.json.to_fix).toBe(`${bare}: no description yet: ${describeCall(bare)}.`)
    expect((await thread(bare))!.description).toBeUndefined()

    const given = await create({ ...nodeOpen('Pole height'), description: 'He asked how tall the poles must be for climbing beans.' })
    expect(given.status, JSON.stringify(given.json)).toBe(201)
    expect(given.json.to_fix).toBeUndefined()
    expect((await thread(given.json.thread.id))!.description).toBe('He asked how tall the poles must be for climbing beans.')

    // The op is the route: the same answer (its receipt keeps to_fix: ops/org-answer-shapes.ts NOTE_KEYS).
    const viaOp = await op('thread_create', { ...nodeOpen('Pole ties'), from: 'mail' })
    expect(viaOp.to_fix).toBe(`${viaOp.thread.id}: no description yet: ${describeCall(viaOp.thread.id)}.`)
    const repeats = await op('thread_create', { ...nodeOpen('Pole spacing'), description: 'Pole spacing' })
    expect(repeats.to_fix).toContain('its description only repeats the title')
    expect((await thread(repeats.thread.id))!.description).toBe('Pole spacing')
    poles = viaOp.thread.id

    // His chat's door: opened with no description, told the same.
    const chat = await create({ from: 'chat', title: 'Bean seeds', tldr: 'Soak them overnight first.' })
    expect(chat.status, JSON.stringify(chat.json)).toBe(201)
    expect(chat.json.to_fix).toBe(`${chat.json.thread.id}: no description yet: ${describeCall(chat.json.thread.id)}.`)
    const chatOp = await op('thread_create', { from: 'chat', title: 'Bean depth', tldr: 'Sow them two fingers deep.', description: 'He asked how deep to sow the bean seeds.' })
    expect(chatOp.to_fix).toBeUndefined()
    // A receipt that carries to_fix is never told nothing is needed: its next names the call (ops/outcome.ts withOutcome).
    const chatBare = await op('thread_create', { from: 'chat', title: 'Bean water', tldr: 'Water them at the roots, mornings.' })
    expect(chatBare.to_fix).toBe(`${chatBare.thread.id}: no description yet: ${describeCall(chatBare.thread.id)}.`)
    expect(String(chatBare.next).startsWith(chatBare.to_fix)).toBe(true)
    expect(String(chatBare.next)).not.toContain('No further action is required.')
  }, 60_000)

  it('(a2) an open joined onto the open thread about its object keeps the description it gave, or says to_fix', async () => {
    await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_agent_files: true, threads_chat_first: true, threads_explicit_open: true, threads_reply_is_card: true, threads_one_matter_open: true })
    await vi.waitFor(() => { expect(explicitOpenNow()).toBe(true) }, { timeout: 5000 })
    const lease = await create({ ...nodeOpen('Shed lease SHED-1201') })
    expect(lease.status, JSON.stringify(lease.json)).toBe(201)
    const id = lease.json.thread.id
    const given = 'He asked to renew the shed lease because the rent rises in March.'
    const joined = await create({ from: 'mail', title: 'SHED-1201 renewal', text: 'The landlord wrote about SHED-1201.', state: 'answered', reply: 'Renewal terms arrived.', description: given })
    expect(joined.status, JSON.stringify(joined.json)).toBe(200)
    expect(joined.json.joined?.into).toBe(id)
    expect((await thread(id))!.description).toBe(given)
    expect(joined.json.to_fix).toBeUndefined()
    // Neither gives one: the joined answer says what is missing.
    const gate = await create({ ...nodeOpen('Gate hinge SHED-1300') })
    const oil = await create({ from: 'node', title: 'SHED-1300 oil', text: 'Oil for SHED-1300.', state: 'answered', reply: 'Oiled it.' })
    expect(oil.json.joined?.into).toBe(gate.json.thread.id)
    expect(oil.json.to_fix).toBe(`${gate.json.thread.id}: no description yet: ${describeCall(gate.json.thread.id)}.`)
  }, 60_000)

  it('(b) the open-thread list marks one with none, and stops once thread_update writes it', async () => {
    const before = await held()
    const row = (text: string, id: string) => text.split('\n').find((l) => l.startsWith(`- ${id} `)) ?? ''
    expect(row(before, bare)).toContain(NO_DESCRIPTION)
    expect(before).toMatch(/\d+ of yours have no description/)
    const u = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${bare}`, { description: 'He asked what to stake the runner beans with before the rain.' })
    expect(u.status, JSON.stringify(u.json)).toBe(200)
    expect(row(await held(), bare)).not.toContain(NO_DESCRIPTION)
  }, 30_000)

  it('(b2) a TL;DR cut to fit his card is written, told, and marked until one that fits is written', async () => {
    const long = 'Hazel poles cut from the hedge, staked along both rows, twine tied at every joint'
    const u = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${bare}`, { latest: long })
    expect(u.status, JSON.stringify(u.json)).toBe(200)
    const stored = (await thread(bare))!.latest!
    expect(stored.endsWith('\u2026')).toBe(true)
    expect(u.json.to_fix).toBe(`${bare}: its tldr was cut to fit his card: ${shortTldrCall(bare)}.`)
    const row = (text: string) => text.split('\n').find((l) => l.startsWith(`- ${bare} `)) ?? ''
    expect(row(await held())).toContain('[fix: tldr]')
    const fits = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${bare}`, { latest: 'Hazel poles staked, twine on.' })
    expect(fits.status, JSON.stringify(fits.json)).toBe(200)
    expect(fits.json.to_fix).toBeUndefined()
    expect(row(await held())).not.toContain('[fix: ')
  }, 30_000)

  it('(c) a card line on a thread with none is written, and its receipt says the description is missing', async () => {
    expect((await thread(poles))!.description).toBeUndefined()
    await say('are the pole ties on?')
    const rows = await cliTakesAndAnswers()
    await questionAfter(await turnEnds(rows, `<walnut-card open="${poles}"/>\nThe ties are on, twine at each joint.\n${line(poles, 'Pole ties on: twine at each joint.')}`))
    await vi.waitFor(async () => expect((await thread(poles))?.latest).toBe('Pole ties on: twine at each joint.'), { timeout: 20_000, interval: 100 })
    await vi.waitFor(() => expect(ridingLine(SID, `card-line:${poles}:described`) ?? '').toContain(`${poles}: your line was written; the thread has no description yet`), { timeout: 20_000, interval: 100 })
  }, 90_000)

  it('(d) off: nothing said, and a node\'s own open stores no description', async () => {
    await setTag(true, { threads_explicit_open: false })
    await vi.waitFor(() => { expect(explicitOpenNow()).toBe(false) }, { timeout: 5000 })
    const r = await create({ ...nodeOpen('Pole wood'), description: 'He asked which wood lasts.' })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    expect(r.json.to_fix).toBeUndefined()
    expect((await thread(r.json.thread.id))!.description).toBeUndefined()
    const none = await create({ ...nodeOpen('Pole stain') })
    expect(none.json.to_fix).toBeUndefined()
  }, 30_000)
})
