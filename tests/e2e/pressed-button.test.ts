/**
 * A button the user presses reaches the session as a press, with every button that stood there
 * (src/core/pressed-button.ts), on a real server: what the session's queue holds for it, whichever of the
 * four kinds of button it was. Typed words on the same thing are never called a press: they carry none of
 * it, or, where they open with a label or were read as one, a line that says just that.
 *
 * Why: a button's label alone can be ambiguous. In "water the beds, I do it" next to "water the beds, you do
 * it", "I" is the session, but read as typed words it means the user, and the session waits for nothing.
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
import { syncBoardChoiceThreads } from '../../src/core/boards/choice-threads.js'
import { choiceThreadId } from '../../src/core/org/choice-thread-model.js'
import { letterThreadId } from '../../src/core/org/letter-thread-model.js'
import { recordTold } from '../helpers/session-told.js'

const PUMP_BY_AGENT = 'Turn the pump up, I do it'
const PUMP_BY_USER = 'Turn the pump up, you click it yourself'
const LEAVE = 'Leave it'
const OPTIONS = [{ id: 'agent', label: PUMP_BY_AGENT, detail: 'Through the pump tool, two minutes' }, { id: 'human', label: PUMP_BY_USER, detail: 'On the pump page' }, { id: 'leave', label: LEAVE, detail: 'The beds stay dry until spring' }]
const LISTED = `Its buttons: "${PUMP_BY_AGENT}" (Through the pump tool, two minutes); "${PUMP_BY_USER}" (On the pump page); "${LEAVE}" (The beds stay dry until spring).`
const where = (on: string) => (on === 'decision card' ? 'decision card on this thread' : `${on} you wrote`)
const line = (on: string) => `The user pressed this button on the ${where(on)}; they did not type it. ${LISTED}`
const opens = (on: string) => `The user's message opens with the button "${PUMP_BY_AGENT}" of the ${where(on)}; the words after it are their own. ${LISTED}`
const PRESSED = 'pressed this button'
/** Where the send does not say whether he pressed it or typed its label. */
const chose = (on: string) => `The user chose this option on the ${where(on)}. ${LISTED}`
const TYPED = 'Why is it so low? Tell me before you touch it.'
const OWN = { user_kind: 'user_own', user_kind_why: 'It is his own water' }

let base = ''
let told: ReturnType<typeof recordTold>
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
    row = (await told.told(sid, (m) => m.includes(words))).at(-1)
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
  told = recordTold()
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true } as never, { source: 'test' })
}, 120_000)

afterAll(async () => {
  told.stop()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a thread card\'s option', () => {
  async function card(title: string): Promise<{ id: string; sid: string; threadId: string; threadAsk: string }> {
    const t = await taskWithSession(title, true)
    const opened = await api('POST', `/tasks/${t.id}/threads/open`, { title: 'Turn the pump up?', text: 'The beds are dry. Turn the pump up?', from: 'node', options: OPTIONS, ...OWN }, t.sid)
    const threadId = opened.thread.id as string
    await vi.waitFor(async () => expect((await readThreads(t.id)).threads.find((x) => x.id === threadId)?.state).toBe('needs'), { timeout: 5000 })
    return { ...t, threadId, threadAsk: (await readThreads(t.id)).threads.find((x) => x.id === threadId)!.askId! }
  }

  it('his press names the card\'s buttons beside it, once', async () => {
    const { sid, threadId, threadAsk } = await card('Pump, pressed')
    await api('POST', `/sessions/${sid}/messages`, { text: PUMP_BY_AGENT, threadId, threadAsk, threadPick: PUMP_BY_AGENT })
    const read = await readBy(sid, PUMP_BY_AGENT)
    expect(read).toContain(line('decision card'))
    expect(times(read, PRESSED)).toBe(1)
    // Beside his words, in Walnut's own block, never inside them.
    expect(read.startsWith(`${PUMP_BY_AGENT}\n\n<system-reminder>`)).toBe(true)
  })

  it('the same words typed in the card\'s field are told as typed', async () => {
    const { sid, threadId, threadAsk } = await card('Pump, its label typed')
    await api('POST', `/sessions/${sid}/messages`, { text: PUMP_BY_AGENT, threadId, threadAsk })
    const read = await readBy(sid, PUMP_BY_AGENT)
    expect(read).toContain(`The user typed "${PUMP_BY_AGENT}"; Walnut read it as the button "${PUMP_BY_AGENT}". ${LISTED}`)
    expect(read).not.toContain('did not type')
  })

  it('a press with words of his under it names them too, and leaves the words to him', async () => {
    const { sid, threadId, threadAsk } = await card('Pump, pressed with words')
    await api('POST', `/sessions/${sid}/messages`, { text: `${PUMP_BY_AGENT}\n\nBefore noon please`, threadId, threadAsk, threadPick: PUMP_BY_AGENT })
    const read = await readBy(sid, 'Before noon please')
    expect(read).toContain(opens('decision card'))
    expect(read).not.toContain(PRESSED)
  })

  it('the same words typed, with no press named, are his own: a reply, and no button', async () => {
    const { sid, threadId, threadAsk } = await card('Pump, typed with words')
    await api('POST', `/sessions/${sid}/messages`, { text: `${PUMP_BY_AGENT}\n\nis too loud`, threadId, threadAsk })
    const read = await readBy(sid, 'is too loud')
    expect(read).not.toContain(opens('decision card'))
    expect(read).not.toContain(PRESSED)
  })

  it('his typed words, and a message about another thing, carry nothing of it', async () => {
    const { sid, threadId } = await card('Pump, typed')
    await api('POST', `/sessions/${sid}/messages`, { text: TYPED, threadId })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
    await api('POST', `/sessions/${sid}/messages`, { text: 'Buy more seed trays' })
    expect(await readBy(sid, 'Buy more seed trays')).not.toContain(PRESSED)
  })

  it('pressed on the card as the lead above shows it, filed before it is sent, it names them too', async () => {
    const { id, sid, threadId, threadAsk } = await card('Pump, pressed from above')
    await api('POST', `/tasks/${leadId}/threads`, { thread: threadId, owner: id, text: PUMP_BY_AGENT, key: 'press-from-above-1', ask_id: threadAsk, threadPick: PUMP_BY_AGENT })
    expect(await readBy(sid, PUMP_BY_AGENT)).toContain(line('decision card'))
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
    const read = await readBy(sid, `choice: ${PUMP_BY_AGENT}`)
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
    const text = `Answer to "${ASK}": ${PUMP_BY_AGENT}`
    await api('POST', `/sessions/${sid}/messages`, { text })
    const read = await readBy(sid, PUMP_BY_AGENT)
    expect(read).toContain(chose('question'))
    expect(times(read, 'this option')).toBe(1)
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
      await api('POST', `/sessions/${sid}/messages`, i === 0 ? { text: PUMP_BY_AGENT, threadId } : { text: `Answer to "${ask}": ${PUMP_BY_AGENT}` })
      const read = await readBy(sid, PUMP_BY_AGENT)
      // The thread keeps the labels of the question; the question itself has the lines under them.
      expect(read).toContain(i === 0 ? `The user chose this option on the question you wrote. Its buttons: "${PUMP_BY_AGENT}"; "${PUMP_BY_USER}"; "${LEAVE}".` : chose('question'))
      expect(times(read, 'this option')).toBe(1)
    }
  })

  it('his typed answer names none', async () => {
    const ASK = 'Move the hose to the rose bed before the frost?'
    const { sid } = await asking('Pump question, typed', ASK)
    await api('POST', `/sessions/${sid}/messages`, { text: `Answer to "${ASK}": ${TYPED}` })
    expect(await readBy(sid, TYPED)).not.toContain(PRESSED)
  })

  // A send that names no press is typed words, and only a whole label is a pick: a label with more words after it, whatever joins them, is a sentence.
  it.each([
    ['a comma', 'South bed', 'No, the soil is wet'],
    ['a full stop', 'North bed', 'No. The soil is wet'],
  ] as const)('a sentence that opens with a label and goes on after %s names no button', async (_what, title, his) => {
    const ask = `Water the ${title.toLowerCase()} on Sunday?`
    const t = await taskWithSession(title, false)
    await api('PUT', `/tasks/${t.id}/report`, { state: 'needs', ask, ask_more: 'It is dry. I recommend it.', ask_kind: 'yes_no', ...OWN }, t.sid)
    await derive(t.id)
    const text = `Answer to "${ask}": ${his}`
    await api('POST', `/sessions/${t.sid}/messages`, { text })
    const read = await readBy(t.sid, his)
    expect(read.startsWith(text)).toBe(true)
    expect(read).not.toContain(PRESSED)
    expect(read).not.toContain('did not type')
    expect(read).not.toContain('opens with the button')
    expect(read).not.toContain('the button "No"')
  })
})

describe('a decision his words answer from its thread', () => {
  const setExperiments = async (experimental: Record<string, boolean>) => {
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
    expect(put.status).toBe(200)
  }
  const WORDS = 'They answered in words, with no button'

  describe('a letter that holds the question', () => {
    async function held(title: string, ask: string): Promise<{ sid: string; threadId: string }> {
      await setExperiments({ letters_as_threads: true, threads_one_card: true })
      const t = await taskWithSession(title, true)
      let threadId = ''
      await vi.waitFor(async () => expect(await (await import('../../src/core/org/one-card.js')).oneCardOn()).toBe(true), { timeout: 5000 })
      const sent = await api('POST', '/human-inbox', {
        subject: ask, type: 'action_required', markdown: 'The beds are dry. I recommend it.',
        actions: OPTIONS.map(({ id, label, detail }) => ({ id, label, description: detail })), ...OWN,
      }, t.sid)
      threadId = letterThreadId(sent.id as string)
      await vi.waitFor(async () => expect((await readThreads(t.id)).threads.find((x) => x.id === threadId)?.state).toBe('needs'), { timeout: 5000 })
      return { sid: t.sid, threadId }
    }

    it.each([
      ['the status ask\'s button', 'Turn the greenhouse pump up to level one this week?', (ask: string) => ({ text: `Answer to "${ask}": ${PUMP_BY_AGENT}` })],
      ['the label sent in the letter\'s own thread', 'Turn the orchard sprinkler up to level two this month?', (_a: string, threadId: string) => ({ text: PUMP_BY_AGENT, threadId })],
      ['the status ask\'s button, sent with the thread that holds it', 'Turn the fountain by the gate up to level three tonight?', (ask: string, threadId: string) => ({ text: `Answer to "${ask}": ${PUMP_BY_AGENT}`, threadId })],
    ])('%s is delivered as the letter\'s button', async (name, ask, body) => {
      const { sid, threadId } = await held(`Held, ${name}`, ask)
      await api('POST', `/sessions/${sid}/messages`, body(ask, threadId))
      const read = await readBy(sid, PUMP_BY_AGENT)
      // Still his message in the fence: his thread files it from there (org/thread-row-words.ts letterWords).
      expect(read).toMatch(/\nnote: /)
      expect(read).toContain(`${PUMP_BY_AGENT}\n---letter-answer-`)
      expect(read).toContain(line('letter'))
      expect(times(read, PRESSED)).toBe(1)
      expect(read).not.toContain('user typed in their inbox')
      expect(read).not.toContain(WORDS)
    })

    it('the button with words of his after it: his whole message, and which part is the button', async () => {
      const ask = 'Turn the well pump up to level four on Friday?'
      const { sid } = await held('Held, with words', ask)
      await api('POST', `/sessions/${sid}/messages`, { text: `Answer to "${ask}": ${PUMP_BY_AGENT}. Before noon please` })
      const read = await readBy(sid, 'Before noon please')
      expect(read).toContain(`note: ${PUMP_BY_AGENT}. Before noon please`)
      expect(read).not.toContain('user typed in their inbox')
      expect(read).toContain(opens('letter'))
      expect(read).not.toContain(PRESSED)
      expect(read).not.toContain(WORDS)
    })

    it('words with no label stay words, read as before', async () => {
      const { sid, threadId } = await held('Held, typed', 'Turn the pond pump up to level five in May?')
      await api('POST', `/sessions/${sid}/messages`, { text: TYPED, threadId })
      const read = await readBy(sid, TYPED)
      expect(read).toContain(WORDS)
      expect(read).not.toContain('Its buttons:')
    })
  })

  describe('a Board choice', () => {
    // "Turn the pump up, I do it" with a full-width comma: his short words are the run after it.
    const CJK = '\u628a\u6cf5\u5f00\u5927\uff0c\u6211\u6765\u505a'
    const CJK_WORDS = '\u6211\u6765\u505a'
    async function held(title: string, label: string): Promise<{ sid: string; threadId: string }> {
      await setExperiments({ letters_as_threads: true, threads_one_card: true, brief_off: true })
      await vi.waitFor(async () => expect(await (await import('../../src/core/org/brief-off.js')).briefOffOn()).toBe(true), { timeout: 5000 })
      const t = await taskWithSession(title, true)
      await setBoardHtml(t.id, `<html><body><walnut-choice id="pump" title="Turn the pump up?" options="agent:${label},leave:${LEAVE}" recommended="leave"></walnut-choice></body></html>`, { by: `task:${t.id}` })
      await syncBoardChoiceThreads(t.id)
      return { sid: t.sid, threadId: choiceThreadId(t.id, 'pump') }
    }

    it.each([
      ['a piece of the label', CJK, CJK_WORDS, 1, CJK],
      ['the option\'s own value', 'Turn the pump up', 'agent', 1, 'Turn the pump up'],
      ['a bare yes to the recommended one', 'Turn the pump up', 'ok', 2, LEAVE],
    ])('typed words read as an option are told as typed: %s', async (name, label, words, num, option) => {
      const { sid, threadId } = await held(`Board words, ${name}`, label)
      await api('POST', `/sessions/${sid}/messages`, { text: words, threadId })
      const read = await readBy(sid, 'On your Board')
      expect(read).toContain(`On your Board the user typed words that Walnut read as option ${num} "${option}"`)
      expect(read).toContain(`\n\n> ${words}\n\n`)
      expect(read).toContain(`The user typed "${words}"; Walnut read it as the button "${option}". Its buttons: "${label}"; "${LEAVE}".`)
      expect(read).not.toContain(PRESSED)
      expect(read).not.toContain('did not type')
      expect(read).not.toContain('the user chose')
    })

    it('exactly a label is its press', async () => {
      const { sid, threadId } = await held('Board words, the label', CJK)
      await api('POST', `/sessions/${sid}/messages`, { text: CJK, threadId })
      const read = await readBy(sid, 'On your Board')
      expect(read).toContain(`the user chose option 1 "${CJK}"`)
      expect(read).toContain('The user pressed this button on the Board choice you wrote; they did not type it.')
    })
  })
})
