/**
 * A session opens a thread for his chat with one call (src/core/org/thread-explicit-open.ts, once the
 * experiment threads_explicit_open, everyone's with Threads since 2026-12-19), and files what he says
 * next on it by its reply's lines.
 *
 *   (a) his question: the note beside it offers no thread id, only its number; the session calls
 *       thread_create {title, tldr, description} on a node with no open thread: the answer names the
 *       new thread at once, which holds his message, its title, its one line (latest) and its
 *       description, and no chat-only mark.
 *   (b) the turn ends on the new thread's lines: the card stays one, his message on it.
 *   (c) his follow-up: the reply writes that thread's lines only, so the follow-up joins it.
 *   (d) thread_update writes tldr and description; a create missing its title or tldr is refused by name.
 *   (d2) on a node with open threads the first create opens nothing and lists every open one; again
 *       with separate_reason it opens.
 *   (e) a create with no message of his waiting opens a thread of its own, its first post the description.
 *   (g) a create naming `into` puts his message of this turn on that open thread; a closed one is refused.
 *
 * What's real: server, routes, stores, the send path, the turn end. Mocked: constants, the daemon file
 * reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-explicit-open', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow } from '../../src/core/org/threads-model.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cliTakesAndAnswers, flow, hintOf, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000e0a1'
const PROJECT = 'Garden'
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)
const chatOnlyIds = async () => (await readThreads(flow.taskId)).threads.filter((t) => t.chatOnly && !t.closed).map((t) => t.id)
const line = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`

/** A thread op as the session calls it (its caller header). */
async function asSession(method: string, path: string, body: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${flow.base}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}
const create = (body: Record<string, unknown>) => asSession('POST', `/tasks/${flow.taskId}/threads/open`, body)

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Turn the compost', project: PROJECT })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 180_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('a thread for his chat is opened by one call', () => {
  let compost = ''

  it('(a) no id beside his message; thread_create answers the thread, with his message on it', async () => {
    await say('How often should I turn the compost heap?')
    const rows = await cliTakesAndAnswers()
    const hint = hintOf(rows[0]!)
    expect(hint).toContain('is chat until a thread takes it.')
    expect(hint, 'no thread id offered').not.toMatch(/th-[0-9a-f]{6,}/)
    const [provisional] = await chatOnlyIds()
    expect(provisional, 'Walnut still holds his message on its own while the turn runs').toBeTruthy()
    // thread_list as the session reads it: his held chat is no thread it may list and take over.
    const listed = await asSession('GET', `/tasks/${flow.taskId}/threads?open=1`, undefined)
    expect(listed.status).toBe(200)
    expect((listed.json.threads as Array<{ id: string }>).map((t) => t.id)).not.toContain(provisional)

    const r = await create({ from: 'chat', title: 'Compost', tldr: 'Turn it every week or two.', description: 'How often to turn the compost heap, and how big it should be.' })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    compost = r.json.thread.id
    expect(r.json.words).toContain(`Opened thread ${compost} "Compost"`)
    const t = (await thread(compost))!
    expect(t.title).toBe('Compost')
    expect(t.latest).toBe('Turn it every week or two.')
    expect(t.description).toBe('How often to turn the compost heap, and how big it should be.')
    expect(t.chatOnly).toBeUndefined()
    expect(t.forNow).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual(['How often should I turn the compost heap?'])
    expect(r.json.took).toHaveLength(1)
    // The thread as every read returns it carries its description (the card draws it).
    expect(r.json.thread.description).toBe('How often to turn the compost heap, and how big it should be.')

    // (b) the turn ends on the thread's lines: one card, his message on it.
    await questionAfter(await turnEnds(rows, `<walnut-card open="${compost}"/>\nEvery week or two.\n${line(compost, 'Turn it every week or two.')}`))
    await vi.waitFor(async () => expect((await thread(compost))?.state).toBe('answered'), { timeout: 20_000, interval: 100 })
    expect(await chatOnlyIds()).toEqual([])
  }, 90_000)

  it('(c) his follow-up joins the thread the reply writes', async () => {
    await say('the heap is one metre wide')
    const rows = await cliTakesAndAnswers()
    const [follow] = await chatOnlyIds()
    expect(follow).toBeTruthy()
    await questionAfter(await turnEnds(rows, `<walnut-card open="${compost}"/>\nOne metre is a good size.\n${line(compost, 'One metre is a good size.')}`))
    await vi.waitFor(async () => expect(threadIdNow(await readThreads(flow.taskId), follow!)).toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.messages.map((m) => m.text)).toContain('the heap is one metre wide')
  }, 90_000)

  it('(d) thread_update writes tldr and description; a create without its tldr is refused by name', async () => {
    const u = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${compost}`, { latest: 'Weekly; one metre wide is fine.', description: 'Turning and sizing the compost heap.' })
    expect(u.status, JSON.stringify(u.json)).toBe(200)
    const t = (await thread(compost))!
    expect(t.latest).toBe('Weekly; one metre wide is fine.')
    expect(t.description).toBe('Turning and sizing the compost heap.')
    const bad = await create({ from: 'chat', title: 'Mulch' })
    expect(bad.status).toBe(400)
    // Its description is never required (thread-label-check.ts): only the tldr is named.
    expect(bad.json.error?.message ?? JSON.stringify(bad.json)).toContain('needs tldr:')
  }, 30_000)

  it('(d2) a message he sent while the turn runs, still in the queue, is not taken', async () => {
    await say('what about eggshells?')
    const rows = await cliTakesAndAnswers()
    await say('and coffee grounds?')
    const waiting = (await chatOnlyIds())
    expect(waiting).toHaveLength(2)
    // A thread the session opens for something else: its receipt offers neither held message as one to join.
    const other = await create({ from: 'node', title: 'Leaf mould', text: 'Leaf mould notes.', reply: 'Leaf mould: pile wet leaves in a bag, ready in a year.', state: 'answered' })
    expect(other.status, JSON.stringify(other.json)).toBe(201)
    const offered = JSON.stringify(other.json.open_threads ?? [])
    for (const id of waiting) expect(offered, 'his held chat is no thread to join').not.toContain(id)
    expect(offered).toContain(compost)
    await asSession('PATCH', `/tasks/${flow.taskId}/threads/${other.json.thread.id}`, { state: 'done' })
    const kitchen = { from: 'chat', title: 'Kitchen scraps', tldr: 'Eggshells are fine, crushed.', description: 'Which kitchen scraps can go on the heap.' }
    // The node holds open threads: the first call opens nothing and lists every one, his held chat none of them.
    const first = await create(kitchen)
    expect(first.status, JSON.stringify(first.json)).toBe(200)
    expect(first.json.listed).toBe(true)
    expect(first.json.thread).toBeUndefined()
    expect(first.json.open_threads).toContain(`${compost} answered "Compost": Weekly; one metre wide is fine.`)
    for (const id of waiting) expect(JSON.stringify(first.json.open_threads)).not.toContain(id)
    expect(first.json.words).toContain('"separate_reason"')
    expect(await chatOnlyIds(), 'nothing taken by the list').toEqual(waiting)
    // A reason too short to say anything is no reason: the list again.
    expect((await create({ ...kitchen, separate_reason: 'new' })).json.listed).toBe(true)
    const r = await create({ ...kitchen, separate_reason: 'Kitchen scraps are not about turning the heap.' })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    // Its reason is kept: the node's word that it is apart from the threads it was shown.
    expect((await thread(r.json.thread.id))!.apart).toMatchObject({ reason: 'Kitchen scraps are not about turning the heap.', from: expect.arrayContaining([compost]) })
    expect((await thread(r.json.thread.id))!.messages.map((m) => m.text)).toEqual(['what about eggshells?'])
    const left = (await readThreads(flow.taskId)).threads.find((t) => t.chatOnly && t.messages.some((m) => m.text === 'and coffee grounds?'))
    expect(left, 'the queued one stays his own until the turn that reads it').toBeTruthy()
    await questionAfter(await turnEnds(rows, `<walnut-card open="${r.json.thread.id}"/>\nCrushed eggshells are fine.\n${line(r.json.thread.id, 'Eggshells are fine, crushed.')}`))
  }, 90_000)

  it('(e) with no message of his waiting, a create opens a thread of its own', async () => {
    const r = await create({ from: 'chat', title: 'Mulch', tldr: 'Worth trying after the compost.', description: 'Whether to mulch the beds with the finished compost.', separate_reason: 'Mulching the beds is its own matter.' })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    const t = (await thread(r.json.thread.id))!
    expect(t.messages).toEqual([])
    expect(t.opener?.text).toBe('Whether to mulch the beds with the finished compost.')
    expect(t.state).toBe('working')
    expect(r.json.took).toEqual([])
  }, 30_000)

  it('(e2) a closed thread takes its own TL;DR; a close by a call with none names one', async () => {
    // He closes the compost thread himself (Acknowledge: no session header).
    const acked = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${compost}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(acked.status).toBe(200)
    const before = (await thread(compost))!
    const label = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${compost}`, { latest: 'Compost: turn weekly, one metre wide.' })
    expect(label.status, JSON.stringify(label.json)).toBe(200)
    const after = (await thread(compost))!
    expect(after.latest).toBe('Compost: turn weekly, one metre wide.')
    expect(after.closed).toEqual(before.closed)
    expect(after.updatedAt).toBe(before.updatedAt)
  }, 30_000)

  it('(e3) a card line\'s merge= merges nothing: its thread and his message stay, and the session is told', async () => {
    await say('should I rake the leaves onto the beds?')
    const rows = await cliTakesAndAnswers()
    const leaves = await create({ from: 'chat', title: 'Leaves', tldr: 'Rake them onto the beds as mulch.', description: 'Whether to rake fallen leaves onto the beds.', separate_reason: 'Raking leaves is a question of its own.' })
    expect(leaves.status, JSON.stringify(leaves.json)).toBe(201)
    const id = leaves.json.thread.id as string
    const mulch = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Mulch' && !t.closed)!.id
    await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\nYes, rake them on as mulch.\n<walnut-card thread="${id}" merge="${mulch}" latest="Rake them onto the beds as mulch."/>`))
    // The turn's answer is filed on Leaves, under his question (review 6dc082bae6 r1: the refusal alone filed it nowhere).
    const asked = async () => (await thread(id))?.messages.find((m) => m.text === 'should I rake the leaves onto the beds?')
    await vi.waitFor(async () => expect((await asked())?.answer?.text).toBe('Yes, rake them on as mulch.'), { timeout: 20_000, interval: 100 })
    const t = (await thread(id))!
    expect(t.closed, 'not merged by a line').toBeUndefined()
    expect(t.mergedInto).toBeUndefined()
    expect((await thread(mulch))!.messages.some((m) => m.mergedFrom === id)).toBe(false)
  }, 90_000)

  it('(e4) his own ask to combine them still merges by the line (words=)', async () => {
    const ask = 'put the leaves question together with mulch'
    await say(ask)
    const rows = await cliTakesAndAnswers()
    const leaves = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Leaves' && !t.closed)!.id
    const mulch = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Mulch' && !t.closed)!.id
    await questionAfter(await turnEnds(rows, `Done.\n<walnut-card thread="${leaves}" merge="${mulch}" words="${ask}"/>`))
    await vi.waitFor(async () => expect((await thread(leaves))?.mergedInto?.id).toBe(mulch), { timeout: 20_000, interval: 100 })
  }, 90_000)

  it('(e5) a merged thread\'s own TL;DR is written on it, never on the thread it went into', async () => {
    const leaves = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Leaves' && t.mergedInto)!
    const mulch = (await thread(leaves.mergedInto!.id))!
    const r = await asSession('PATCH', `/tasks/${flow.taskId}/threads/${leaves.id}`, { latest: 'Leaves: raked onto the beds, joined Mulch.' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect((await thread(leaves.id))!.latest).toBe('Leaves: raked onto the beds, joined Mulch.')
    expect((await thread(mulch.id))!.latest).toBe(mulch.latest)
  }, 30_000)

  it('(g) a create naming into puts his message on that open thread; a closed one is refused', async () => {
    await say('how wet should the mulch be?')
    const rows = await cliTakesAndAnswers()
    const [held] = await chatOnlyIds()
    expect(held).toBeTruthy()
    const mulch = (await readThreads(flow.taskId)).threads.find((t) => t.title === 'Mulch' && !t.closed)!.id
    const first = await create({ from: 'chat', title: 'Wet mulch', tldr: 'Damp, not soaked.', description: 'How wet the mulch should be.' })
    expect(first.json.listed).toBe(true)
    expect(JSON.stringify(first.json.open_threads)).toContain(mulch)
    // The compost thread he closed in (e2) is no thread to put it on.
    const closed = await create({ from: 'chat', into: compost })
    expect(closed.status, JSON.stringify(closed.json)).toBe(409)
    expect(await chatOnlyIds()).toEqual([held])
    const r = await create({ from: 'chat', into: mulch })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.thread.id).toBe(mulch)
    expect(r.json.took).toHaveLength(1)
    expect(r.json.words).toContain(`on thread ${mulch} "Mulch"`)
    const file = await readThreads(flow.taskId)
    expect(threadIdNow(file, held!)).toBe(mulch)
    expect((await thread(mulch))!.messages.map((m) => m.text)).toContain('how wet should the mulch be?')
    expect(file.threads.filter((t) => t.title === 'Wet mulch'), 'nothing opened').toEqual([])
    await questionAfter(await turnEnds(rows, `<walnut-card open="${mulch}"/>\nDamp, not soaked.\n${line(mulch, 'Damp, not soaked.')}`))
  }, 90_000)

  // 2026-12-21 (a lead's chat): three of his messages in one turn, and each create took only the oldest
  // still held, so the thread meant for the third came third. A create takes the ones it names, or all.
  it('(h) three of his in one turn: messages names the one it takes; a number not held is refused; the next takes the rest', async () => {
    // His messages carry numbers (#n) with threads_requests on.
    await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true })
    const words = ['the fern by the window is yellow', 'and the basil wilts in the afternoon', 'which pots drain best for herbs?']
    for (const w of words) await say(w)
    const rows = await cliTakesAndAnswers()
    const held = (await readThreads(flow.taskId)).threads.filter((t) => t.chatOnly && !t.closed)
    expect(held.map((t) => t.messages[0]!.text)).toEqual(words)
    const nos = held.map((t) => t.messages[0]!.req!)
    expect(nos.every((n) => Number.isInteger(n))).toBe(true)
    const reason = 'Pots and drainage, none of the open ones.'
    // A number of his not held this turn: refused, nothing taken.
    const missing = await create({ from: 'chat', title: 'Pots', tldr: 'Terracotta drains best.', description: 'Which pots drain best.', separate_reason: reason, messages: ['#999'] })
    expect(missing.status, JSON.stringify(missing.json)).toBe(409)
    expect(JSON.stringify(missing.json)).toContain('#999 is no message of his held this turn')
    expect(await chatOnlyIds()).toHaveLength(3)
    // Not a number: refused by its form.
    expect((await create({ from: 'chat', title: 'Pots', tldr: 'x', description: 'y', separate_reason: reason, messages: ['22'] })).status).toBe(400)
    const pots = await create({ from: 'chat', title: 'Pots', tldr: 'Terracotta drains best.', description: 'Which pots drain best.', separate_reason: reason, messages: [`#${nos[2]}`] })
    expect(pots.status, JSON.stringify(pots.json)).toBe(201)
    expect((await thread(pots.json.thread.id))!.messages.map((m) => m.text)).toEqual([words[2]])
    expect(pots.json.words).toContain(`with his #${nos[2]}.`)
    expect(pots.json.words).toContain(`Still held as chat: #${nos[0]}, #${nos[1]}`)
    // Named again, it is on a thread now: refused.
    const again = await create({ from: 'chat', title: 'Pots again', tldr: 'x y z.', description: 'Again.', separate_reason: reason, messages: [`#${nos[2]}`] })
    expect(again.status).toBe(409)
    expect(JSON.stringify(again.json)).toContain(`is on thread ${pots.json.thread.id}`)
    // Named none: every one still held, on one thread.
    const plants = await create({ from: 'chat', title: 'Sickly plants', tldr: 'Fern and basil: too much sun.', description: 'The yellow fern and the wilting basil.', separate_reason: 'Plant health, not pots or compost.' })
    expect(plants.status, JSON.stringify(plants.json)).toBe(201)
    expect((await thread(plants.json.thread.id))!.messages.map((m) => m.text)).toEqual([words[0], words[1]])
    expect(plants.json.words).toContain(`with his #${nos[0]}, #${nos[1]}.`)
    expect(await chatOnlyIds()).toEqual([])
    await questionAfter(await turnEnds(rows, `<walnut-card open="${plants.json.thread.id}"/>\nToo much sun.\n${line(plants.json.thread.id, 'Fern and basil: too much sun.')}\n<walnut-card open="${pots.json.thread.id}"/>\nTerracotta.\n${line(pots.json.thread.id, 'Terracotta drains best.')}`))
  }, 90_000)
})
