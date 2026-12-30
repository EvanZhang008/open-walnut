/**
 * A thread he wrote in leaves Needs you, comes back only from his words, and one matter is asked in
 * one place, on a real server (src/core/org/thread-return.ts, thread-supersede.ts; 2026-11-21: a
 * thread was still in Needs you after it had been replied to).
 *
 * The shape of the case, with invented garden data: a decision letter (approve turning a sprinkler
 * back on with the shared garden key) waited on its thread; he wrote back a question; the task answered and put
 * the thread back in needs with ANOTHER decision (open it from the garden panel), under the
 * letter's old buttons, the letter left open in his inbox.
 *
 * What's real: server, inbox, letter threads, threads store, ops, the status sync. Mocked: constants,
 * the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-one-matter'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { askedNowOn } from '../../src/core/org/thread-ended.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import { otherOpenAsks } from '../../src/core/org/thread-supersede.js'
import { getLetter } from '../../src/core/human-inbox/store.js'
import { lettersAsThreadsNow } from '../../src/core/human-inbox/letter-threads.js'
import { letterThreadId } from '../../src/core/org/letter-thread-model.js'
import { executeOp } from '../../src/ops/index.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { choiceOptions } from '../helpers/choice-card.js'

let server: Server
let daemon: MockDaemon
let port = 0
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let taskId = ''
let vpId = ''
let sid = ''
const KIND = { user_kind: 'permissions', user_kind_why: 'It uses the shared garden key, which needs his approval' }
/** The new decision's summary: its question, then why. */
const PANEL_REPLY = 'Turn the sprinkler back on from the garden panel? I recommend it: it moves no water and the timer then re-enables the sprinkler.'

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: sid })
const thread = async (id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)!
async function statusOf() {
  await settleUserStatusSync()
  await syncUserStatuses(new Set([taskId]))
  return (await getTask(taskId)).user_status
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
  const vp = await ensureProjectLead('Triage')
  vpId = vp.id
  taskId = (await addTask({ title: 'Ticket triage', project: 'Triage', parent_task_id: vp.id })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Triage', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  expect((await api('PUT', '/api/config', { experimental: { letters_as_threads: true, task_threads: true, threads_requests: true } })).status).toBe(200)
  await vi.waitFor(() => expect(lettersAsThreadsNow()).toBe(true), { timeout: 5000 })
}, 150_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

let letter = ''
let held = ''

describe('the switch case, replayed', () => {
  it('the decision letter waits on its thread', async () => {
    const out = await op('human_inbox_send', {
      subject: 'The sprinkler has been off 5 days: turn it on with the shared garden key?', type: 'action_required',
      markdown: 'Approve running start_sprinkler with the shared garden key? I recommend it: the beds stay dry while it is off.',
      actions: [{ id: 'run', label: 'Approve, run this one', recommended: true }, { id: 'skip', label: 'Do not run it' }], ...KIND,
    })
    expect(out.ok).toBe(true)
    letter = (out as { result: { letterId: string } }).result.letterId
    held = letterThreadId(letter)
    await vi.waitFor(async () => expect((await thread(held))?.state).toBe('needs'), { timeout: 10_000, interval: 200 })
  })

  it('his question takes the card off Needs you at once', async () => {
    const r = await api('POST', `/tasks/${taskId}/threads`, { text: 'Wait: is it off because of a bug, or is there no way back? Check first.', thread: held })
    expect(r.status).toBeLessThan(300)
    expect((await thread(held)).state).toBe('working')
    expect((await statusOf())?.threads?.needs ?? 0).toBe(0)
  })

  it('back in needs with a new decision on the old card is refused', async () => {
    const asNew = await op('thread_update', { id: held, state: 'needs', reply: 'Open the valve from the garden panel? I recommend it.', since_you_wrote: 'It is a bug: the timer waited 2 minutes, gave up and never retried.', decision: 'new', ...KIND, options: [{ label: 'Go ahead' }, { label: 'Hold it' }] })
    expect((asNew as { message: string }).message).toMatch(/a new decision is its own card.*supersedes.*lt-/)
    expect((await thread(held)).state).toBe('working')
  })

  it('answered here, the new decision opens on its own card, and the old thread and letter leave his Needs you', async () => {
    expect((await op('thread_update', { id: held, state: 'answered', reply: 'It is a bug, not a missing way back: the timer waited 2 minutes for the health check, gave up and never retried.' })).ok).toBe(true)
    const draft = {
      title: 'Turn the sprinkler back on from the garden panel?', from: 'task', ...KIND,
      text: 'Open the valve fully from the garden panel (it is already open, so no water moves) so the timer turns the sprinkler back on? I recommend it.',
      reply: PANEL_REPLY,
      options: choiceOptions('Open it from the panel (recommended)', 'Leave the sprinkler off'),
    }
    // It opens, and the answer names the other ask with the call that takes it off (never a refusal, 2026-12-23).
    const made = await op('thread_create', { ...draft, request: { title: 'Say where this stands' } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const { thread: { id: fresh }, other_asks: note } = (made as { result: { thread: { id: string }; other_asks?: string } }).result
    expect(note).toContain(held)
    expect(note).toContain(`thread_update {"id":"${fresh}","supersedes":["${held}"]}`)
    expect((await op('thread_update', { id: fresh, supersedes: [held] })).ok).toBe(true)
    // Its answer to his question stays his to read; its letter, with the old buttons, is settled.
    expect((await thread(held))).toMatchObject({ state: 'answered' })
    expect((await thread(held)).reply).toMatch(/It is a bug, not a missing way back/)
    expect((await getLetter(letter))?.settled?.reason).toMatch(/Asked now in "Turn the sprinkler back on/)
    const s = await statusOf()
    expect(s?.threads?.needs).toBe(1)
    expect(s?.threads?.id).toBe(fresh)
  })

  it('the same decision again starts from his words', async () => {
    const fresh = (await readThreads(taskId)).threads.find((t) => t.state === 'needs')!
    expect((await api('POST', `/tasks/${taskId}/threads`, { text: 'Did you not answer me already?', thread: fresh.id })).status).toBeLessThan(300)
    const back = await op('thread_update', { id: fresh.id, state: 'needs', reply: PANEL_REPLY, since_you_wrote: 'Yes: it is a bug, answered in the other thread; nothing else changed.', decision: 'same', ...KIND, options: [{ label: 'Go ahead' }, { label: 'Hold it' }] })
    expect(back.ok).toBe(true)
    const t = await thread(fresh.id)
    expect(t.state).toBe('needs')
    expect(t.reply).toMatch(/^Turn the sprinkler back on[\s\S]*\*\*Since your message at \d\d:\d\d UTC:\*\* Yes: it is a bug/)
    expect(t.reply).not.toContain('Did you not answer me already')
  })
})

describe('his request in needs, then a card of the node\'s own for the same task (the threads inspection, item 9)', () => {
  let fence = ''
  let his = ''
  let second = ''
  const OTHER = { separate_reason: 'The sprinkler valve is another decision, about another task.' }

  it('his card is one of the asks the node\'s own second card is told of', async () => {
    fence = (await addTask({ title: 'Orchard fence posts', project: 'Triage', parent_task_id: taskId })).task.id
    // Ten minutes before his last message above, so it opens its own thread (a message within 3 minutes joins his last one's).
    const at = new Date(Date.now() - 10 * 60_000).toISOString()
    const r = await api<{ thread: { id: string }; created: boolean }>('POST', `/tasks/${taskId}/threads`, { text: 'Which fence posts should we order for the orchard?', at })
    expect(r.json.created).toBe(true)
    his = r.json.thread.id
    const put = await op('thread_update', {
      id: his, state: 'needs', add_tasks: [fence], ...KIND, ...OTHER,
      reply: 'Order oak or larch posts for the orchard fence? I recommend larch: it lasts as long and costs a third less.',
      options: choiceOptions('Larch (recommended)', 'Oak'),
    })
    expect(put.ok, JSON.stringify(put)).toBe(true)
    const draft = {
      title: 'Orchard fence: larch or oak posts?', from: 'task', tasks: [fence], ...KIND,
      text: 'Order larch posts for the orchard fence (a third cheaper, lasts as long as oak)? I recommend it.',
      reply: 'Order larch posts for the orchard fence? I recommend it: a third cheaper than oak and it lasts as long.',
      options: choiceOptions('Larch (recommended)', 'Oak'),
    }
    // Before 2026-11-24 his card was no ask of the node's own, so only the sprinkler card was named. The same question with
    // the same choices is written too (2026-12-26: one turned away can cost him the question), and the answer names his card.
    const unnamed = await op('thread_create', { request: { title: 'Say where this stands' }, ...draft, reply: 'Order oak or larch posts for the orchard fence? I recommend larch: it lasts as long and costs a third less.' })
    expect(unnamed.ok, JSON.stringify(unnamed)).toBe(true)
    second = (unnamed as { result: { thread: { id: string } } }).result.thread.id
    expect(JSON.stringify(unnamed)).toMatch(new RegExp(`still asks him these too: [^.]*${his}`))
  })

  it('named, his old card closes, marked with the card that asks now, and one card asks it', async () => {
    const made = await op('thread_create', { request: { title: 'Say where this stands' },
      title: 'Orchard fence: larch or oak posts?', from: 'task', tasks: [fence], ...KIND, ...OTHER, supersedes: [his, second],
      text: 'Order larch posts for the orchard fence (a third cheaper, lasts as long as oak)? I recommend it.',
      reply: 'Order larch posts for the orchard fence? I recommend it: a third cheaper than oak and it lasts as long.',
      options: choiceOptions('Larch (recommended)', 'Oak'),
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const fresh = (made as { result: { thread: { id: string } } }).result.thread.id
    const old = await thread(his)
    expect(old.closed).toMatchObject({ how: 'dropped', told: true })
    expect(askedNowOn(old)).toBe(fresh)
    expect(old.reply ?? '').not.toMatch(/Asked now in/)
    expect(old.options).toBeUndefined()
    expect(askedNowOn(await thread(second))).toBe(fresh)
    const open = (await readThreads(taskId)).threads.filter((t) => !t.closed && t.state === 'needs' && t.tasks?.includes(fence))
    expect(open.map((t) => t.id)).toEqual([fresh])
  })
})

describe('a task\'s card replaces its lead\'s card for the same decision (2026-11-25: two nodes, two cards)', () => {
  const APART = { separate_reason: 'The hedge is another decision than the sprinkler and the fence.' }
  const HEDGE = {
    title: 'Hedge: trim it now or after the frost?', ...KIND,
    reply: 'Trim the hedge now or after the frost? I recommend after: new cuts suffer in the cold.',
    options: choiceOptions('After the frost (recommended)', 'Now'),
  }
  const onLead = async (id: string) => (await readThreads(vpId)).threads.find((t) => t.id === id)!
  let leads = ''
  let others = ''
  let mine = ''

  it('the lead asks him about the hedge on a card naming the task, and about the gate on one that does not', async () => {
    const by = `task:${vpId}` as const
    leads = (await openNodeThread(vpId, { ...HEDGE, title: 'Hedge trimming: waiting for your review', text: 'The hedge plan is ready for him.', from: 'task', tasks: [taskId] }, by)).id
    others = (await openNodeThread(vpId, {
      title: 'Garden gate: paint it green?', text: 'The gate needs a colour.', from: 'task', ...KIND, separate_reason: 'The gate is another decision than the hedge.',
      reply: 'Paint the garden gate green or leave it bare? I recommend green: it hides the rust.',
      options: choiceOptions('Green (recommended)', 'Bare'),
    }, by)).id
    expect((await onLead(leads)).state).toBe('needs')
    expect((await onLead(others)).state).toBe('needs')
  })

  it('an id that names nothing takes nothing off and the answer says so; the card opens and every other card waits on', async () => {
    const out = await op('thread_create', { request: { title: 'Say where this stands' }, title: 'Hedge: which shears?', ...KIND, from: 'task', text: 'The long shears or the short ones? I recommend the long ones.', ...APART, supersedes: ['th-0123456789ab'] })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(JSON.stringify(out)).toContain('supersedes took nothing off for th-0123456789ab')
    const id = (out as { result: { thread: { id: string } } }).result.thread.id
    expect((await thread(id)).state).toBe('needs')
    expect((await onLead(leads)).state).toBe('needs')
    await (await import('../../src/core/org/threads-store.js')).patchThread(taskId, id, { close: 'dropped' }, 'human')
  })

  it('named, the lead\'s card closes on the lead\'s Threads, marked with the card that asks now, and one card asks the decision', async () => {
    const made = await op('thread_create', { request: { title: 'Say where this stands' }, ...HEDGE, from: 'task', text: 'Trim the hedge now or after the frost? I recommend after.', ...APART, supersedes: [leads] })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    mine = (made as { result: { thread: { id: string } } }).result.thread.id
    const old = await onLead(leads)
    expect(old.closed).toMatchObject({ how: 'dropped', told: true })
    expect(old.options).toBeUndefined()
    expect(askedNowOn(old)).toBe(mine)
    expect(old.reply ?? '').not.toMatch(/Asked now in/)
    // The lead's other card is untouched, and across both nodes one card asks about the hedge.
    expect((await onLead(others)).state).toBe('needs')
    const asking = [...(await readThreads(vpId)).threads, ...(await readThreads(taskId)).threads].filter((t) => !t.closed && t.state === 'needs' && /hedge/i.test(t.title))
    expect(asking.map((t) => t.id)).toEqual([mine])
  })

  it('named again on a later write (a retry, a reworded summary), it is left alone and the write goes through', async () => {
    const again = await op('thread_update', { id: mine, reply: 'Trim the hedge after the frost? I recommend it: new cuts suffer in the cold, and the birds have left by then.', supersedes: [leads] })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect((await onLead(leads)).closed).toMatchObject({ how: 'dropped' })
  })

  it('a later write of a card already waiting on him still takes a named card off', async () => {
    const by = `task:${vpId}` as const
    const second = (await openNodeThread(vpId, { ...HEDGE, title: 'Hedge: your pick, again', text: 'Asked again by the lead.', from: 'task', tasks: [taskId], separate_reason: 'Opened by the test to stand beside the task card.' }, by)).id
    expect((await onLead(second)).state).toBe('needs')
    // No state in the patch: the task's card is in needs already.
    const out = await op('thread_update', { id: mine, supersedes: [second] })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect((await onLead(second)).closed).toMatchObject({ how: 'dropped', told: true })
  })

  it('a card he has just written on asks nothing any more: named, it is left as it is, with his word on it', async () => {
    const by = `task:${vpId}` as const
    const third = (await openNodeThread(vpId, { ...HEDGE, title: 'Hedge: one more question for you', text: 'Asked a third time by the lead.', from: 'task', tasks: [taskId], separate_reason: 'Opened by the test to stand beside the task card.' }, by)).id
    expect((await api('POST', `/tasks/${vpId}/threads`, { text: 'Hold on: does trimming now hurt the nesting birds?', thread: third })).status).toBeLessThan(300)
    // His message took it off Needs you (working): the lead owes him an answer there, and nothing closes it.
    const out = await op('thread_update', { id: mine, supersedes: [third] })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(JSON.stringify(out), 'the agent is told why it still stands').toContain('he wrote there and waits for your answer')
    const kept = await onLead(third)
    expect(kept.state).toBe('working')
    expect(kept.closed).toBeUndefined()
    expect(kept.reply).not.toMatch(/Asked now in/)
    expect(kept.messages.at(-1)?.text).toMatch(/nesting birds/)
  })

  it('supersedes on a write that asks him nothing takes nothing off, and the answer says so', async () => {
    const result = await op('thread_create', { request: { title: 'Say where this stands' }, title: 'Hedge: trimmed on Tuesday', from: 'task', state: 'answered', text: 'The hedge was trimmed on Tuesday.', reply: 'The hedge was trimmed on Tuesday after the frost; the cuttings went to the compost heap behind the shed.', ...APART, supersedes: [others] })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    expect(JSON.stringify(result)).toContain(`supersedes took nothing off for ${others}`)
    expect((await onLead(others)).state).toBe('needs')
  })

  it('the lead pointing its card at the task with ask_owner hears that the task asks on a thread, and what to do', async () => {
    const by = `task:${vpId}` as const
    await statusOf()
    const { patchThread } = await import('../../src/core/org/threads-store.js')
    await expect(patchThread(vpId, others, { ask_owner: taskId }, by)).rejects.toThrow(/asks the user on a thread of its own.*state snoozed/)
  })
})
