/**
 * A button he presses reaches the session as a press, with every button that stood there
 * (src/core/pressed-button.ts), on a real server: what the session's queue holds for it, whichever of the
 * four kinds of button it was. His typed words on the same thing carry none of it.
 *
 * The case, with invented garden data (2026-12-24): a card offered "turn the pump up, I do it" and "turn the
 * pump up, you click it yourself"; he pressed the first, the session read "I" as him and waited six days.
 *
 * Only the CLI is faked: its turns never run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pressed-button-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'

const I_DO = 'Turn the pump up, I do it'
const YOU_DO = 'Turn the pump up, you click it yourself'
const LEAVE = 'Leave it'
const OPTIONS = [{ id: 'agent', label: I_DO, detail: 'Through the pump tool, two minutes' }, { id: 'human', label: YOU_DO, detail: 'On the pump page' }, { id: 'leave', label: LEAVE, detail: 'The beds stay dry until spring' }]
const LISTED = `Its buttons: "${I_DO}" (Through the pump tool, two minutes); "${YOU_DO}" (On the pump page); "${LEAVE}" (The beds stay dry until spring).`
const line = (on: string) => `The user pressed this button on the ${on} you wrote; they did not type it. ${LISTED}`
const PRESSED = 'pressed this button'
const TYPED = 'Why is it so low? Tell me before you touch it.'
const OWN = { user_kind: 'user_own', user_kind_why: 'It is his own water' }

let base = ''
let leadId = ''
let n = 0

async function api(method: string, p: string, body: unknown, sid?: string): Promise<Record<string, any>> {
  const r = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  const json = await r.json().catch(() => ({})) as Record<string, any>
  expect(r.status, `${method} ${p}: ${JSON.stringify(json)}`).toBeLessThan(300)
  return json
}

/** A task with a session of its own; `threads`: it keeps Threads. */
async function taskWithSession(title: string, threads: boolean): Promise<{ id: string; sid: string }> {
  const sid = `pressed-button-${++n}`
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: threads } as never, { source: 'test' })
  return { id, sid }
}

/** What the session reads of the message that holds `words`. */
async function readBy(sid: string, words: string): Promise<string> {
  let row: string | undefined
  await vi.waitFor(async () => {
    row = (await getQueue(sid)).map((m) => m.message).filter((m) => m.includes(words)).at(-1)
    expect(row).toBeTruthy()
  }, { timeout: 10_000, interval: 100 })
  return row!
}
const times = (text: string, part: string) => text.split(part).length - 1

async function derive(id: string): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set([id]))
  await settleUserStatusSync()
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true } as never, { source: 'test' })
}, 120_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a thread card\'s option', () => {
  async function card(title: string): Promise<{ id: string; sid: string; threadId: string }> {
    const t = await taskWithSession(title, true)
    const opened = await api('POST', `/tasks/${t.id}/threads/open`, { title: 'Turn the pump up?', text: 'The beds are dry. Turn the pump up?', from: 'node', options: OPTIONS, ...OWN }, t.sid)
    const threadId = opened.thread.id as string
    await vi.waitFor(async () => expect((await readThreads(t.id)).threads.find((x) => x.id === threadId)?.state).toBe('needs'), { timeout: 5000 })
    return { ...t, threadId }
  }

  it('his press names the card\'s buttons beside it, once', async () => {
    const { sid, threadId } = await card('Pump, pressed')
    await api('POST', `/sessions/${sid}/messages`, { text: I_DO, threadId })
    const read = await readBy(sid, I_DO)
    expect(read).toContain(line('decision card'))
    expect(times(read, PRESSED)).toBe(1)
    // Beside his words, in Walnut's own block, never inside them.
    expect(read.startsWith(`${I_DO}\n\n<system-reminder>`)).toBe(true)
  })

  it('a press with words of his under it does too', async () => {
    const { sid, threadId } = await card('Pump, pressed with words')
    await api('POST', `/sessions/${sid}/messages`, { text: `${I_DO}\n\nBefore noon please`, threadId })
    expect(await readBy(sid, 'Before noon please')).toContain(line('decision card'))
  })

  it('his typed words, and a message about another thing, carry nothing of it', async () => {
    const { sid, threadId } = await card('Pump, typed')
    await api('POST', `/sessions/${sid}/messages`, { text: TYPED, threadId })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
    await api('POST', `/sessions/${sid}/messages`, { text: 'Buy more seed trays' })
    expect(await readBy(sid, 'Buy more seed trays')).not.toContain(PRESSED)
  })

  it('pressed on the card as the lead above shows it, filed before it is sent, it names them too', async () => {
    const { id, sid, threadId } = await card('Pump, pressed from above')
    await api('POST', `/tasks/${leadId}/threads`, { thread: threadId, owner: id, text: I_DO, key: 'press-from-above-1' })
    expect(await readBy(sid, I_DO)).toContain(line('decision card'))
  })
})

describe('a letter\'s action', () => {
  async function letter(title: string): Promise<{ sid: string; letterId: string }> {
    const { sid } = await taskWithSession(title, false)
    const sent = await api('POST', '/human-inbox', {
      subject: `Turn the pump up? (${title})`, type: 'action_required', markdown: 'The beds are dry. I recommend turning the pump up.',
      actions: OPTIONS.map(({ id, label, detail }) => ({ id, label, description: detail })), ...OWN,
    }, sid)
    return { sid, letterId: sent.id as string }
  }

  it('his press names the letter\'s buttons after the answer, once', async () => {
    const { sid, letterId } = await letter('Pump letter, pressed')
    await api('POST', `/human-inbox/${letterId}/answer`, { actionId: 'agent' })
    const read = await readBy(sid, `choice: ${I_DO}`)
    expect(read).toContain(`(end of letter answer)\n\n${line('letter')}\n`)
    expect(times(read, PRESSED)).toBe(1)
  })

  it('his typed answer names none', async () => {
    const { sid, letterId } = await letter('Pump letter, typed')
    await api('POST', `/human-inbox/${letterId}/human-reply`, { text: TYPED })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
  })
})

describe('a Board choice', () => {
  const PLAIN = `Its buttons: "Turn the pump up"; "${LEAVE}".`
  async function board(title: string): Promise<{ id: string; sid: string }> {
    const t = await taskWithSession(title, false)
    await setBoardHtml(t.id, `<html><body><walnut-choice id="pump" title="Turn the pump up?" options="up:Turn the pump up,leave:${LEAVE}" recommended="up"></walnut-choice></body></html>`, { by: `task:${t.id}` })
    return t
  }

  it('his pick names the choice\'s options', async () => {
    const { id, sid } = await board('Pump board, picked')
    await api('PUT', `/tasks/${id}/board/choices/pump`, { option: 'leave' })
    const read = await readBy(sid, `chose option 2 "${LEAVE}"`)
    expect(read).toContain(`The user pressed this button on the Board choice you wrote; they did not type it. ${PLAIN}`)
  })

  it('his own words picking no option name none', async () => {
    const { id, sid } = await board('Pump board, typed')
    await api('PUT', `/tasks/${id}/board/choices/pump`, { text: TYPED })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
  })
})

describe('an option of the task\'s own question', () => {
  // Each task asks about its own bed: one team never asks him one question twice.
  async function asking(title: string, ASK: string): Promise<{ id: string; sid: string }> {
    const t = await taskWithSession(title, false)
    await api('PUT', `/tasks/${t.id}/report`, { state: 'needs', ask: ASK, ask_more: 'The beds are dry. I recommend turning it up.', ask_kind: 'single', ask_options: OPTIONS, ...OWN }, t.sid)
    await derive(t.id)
    expect((await getTask(t.id)).user_status?.askForm?.options).toHaveLength(3)
    return t
  }

  it('his press names the question\'s options, though the task keeps no Threads', async () => {
    const ASK = 'Turn the pump up today?'
    const { sid } = await asking('Pump question, pressed', ASK)
    const text = `Answer to "${ASK}": ${I_DO}`
    await api('POST', `/sessions/${sid}/messages`, { text })
    const read = await readBy(sid, I_DO)
    expect(read).toContain(line('question'))
    expect(times(read, PRESSED)).toBe(1)
    expect(read.startsWith(text)).toBe(true)
  })

  it('with a thread opened for the question (ask_threads), a press there and a card answer name them, the first as the label alone', async () => {
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true } }) })
    expect(put.status).toBe(200)
    await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 5000 })
    for (const [i, ask] of ['Raise the flow in the greenhouse?', 'Refill the rain barrel from the well?'].entries()) {
      const { id, sid } = await asking(`Pump question on a thread ${i}`, ask)
      let threadId = ''
      await vi.waitFor(async () => { threadId = (await readThreads(id)).threads.find((t) => t.askThread && t.reportAsk)?.id ?? ''; expect(threadId).toBeTruthy() }, { timeout: 5000 })
      await api('POST', `/sessions/${sid}/messages`, i === 0 ? { text: I_DO, threadId } : { text: `Answer to "${ask}": ${I_DO}` })
      const read = await readBy(sid, I_DO)
      // The thread keeps the labels of the question; the question itself has the lines under them.
      expect(read).toContain(i === 0 ? `the question you wrote; they did not type it. Its buttons: "${I_DO}"; "${YOU_DO}"; "${LEAVE}".` : line('question'))
      expect(times(read, PRESSED)).toBe(1)
    }
  })

  it('his typed answer names none', async () => {
    const ASK = 'Move the hose to the rose bed before the frost?'
    const { sid } = await asking('Pump question, typed', ASK)
    await api('POST', `/sessions/${sid}/messages`, { text: `Answer to "${ASK}": ${TYPED}` })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
  })
})
