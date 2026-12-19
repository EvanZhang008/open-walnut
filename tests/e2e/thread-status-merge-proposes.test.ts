/**
 * With no word from the chat, Walnut never merges the thread his new message opened (2026-12-16, a
 * walk with a real session on the deployed build: three new questions of his, each filed "for now",
 * the session's reply placing none of them and ignoring the Stop check's ask, were each merged into
 * one open thread, closed as "dropped" by the node's own writer, one of them 14 seconds after Walnut's
 * own check had recorded the pair apart; his "ok, thanks" on that thread then closed his unanswered
 * question with it). The writer was the status side question's FOR_USER_THREAD_MERGE
 * (src/core/sessions/status-thread-title.ts settleHeldTitles): a side answer, no line of the chat's.
 *
 * The reported shape: his new question opens its own card (threads_one_matter off, so it is no chat
 * held for the turn), no line for it, the Stop check's ask ignored, the turn ends, and the status
 * answer says it is the compost thread's subject: it stays its own card, the session is told on its
 * next message (the proposal), and his "ok, thanks" closing the compost thread leaves it open.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the status
 * question the turn-complete hook arms. Mocked: constants, the daemon file reader, the CLI, and the
 * side question's answer. Garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-status-merge-proposes', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { MERGE_UNTITLED_LINE } from '../../src/core/sessions/status-thread-title.js'
import { cliTakesAndAnswers, filedUnder, flow, hintOf, listed, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f5e1'
const COMPOST = 'Compost turning'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string, threadId?: string) { await say(text, threadId); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 100 })

/** The ref the status question lists a thread under, by the start of its title. */
function refOf(prompt: string, title: string): string {
  const i = listed(prompt).findIndex((t) => t.startsWith(title.slice(0, 30)))
  if (i < 0) throw new Error(`"${title}" not listed in:\n${prompt}`)
  return `t${i + 1}`
}
/** The side question's answer: `text`'s thread is the compost thread's subject, as the walk's answer read it. */
const mergesInto = (text: string) => (prompt: string) => `${WORKING}\nFOR_USER_THREAD_MERGE: ${refOf(prompt, text)} | ${refOf(prompt, COMPOST)}`

let compost = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  // Each message of his opens its own thread; the status question offers the merge of an untitled one.
  await setTag(true, { threads_kept_by_walnut: true })
  flow.statusAnswer = WORKING
  const { rows, id } = await asks('How often should I turn the compost heap?')
  compost = id
  await questionAfter(await turnEnds(rows, `Every week or two.\n\n<walnut-card thread="${compost}" state="answered" title="${COMPOST}"/>`))
  await settled(compost)
  expect((await thread(compost)).title).toBe(COMPOST)
  // The session gives the compost card its TL;DR, so its later close on his words is not refused for lack of one (thread-latest-write.ts closeNeedsTldr).
  const tldr = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${compost}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ latest: 'Turn it every week or two.' }) })
  expect(tldr.status, await tldr.clone().text()).toBe(200)
}, 60_000)
afterAll(stopFlow)

/** His new question, the reply with no line for it, the Stop check's ask ignored twice, the turn ends; the status question answers `answer`. */
async function silentTurn(text: string, words: string, answer: (prompt: string) => string): Promise<{ id: string; prompt: string }> {
  const { rows, id } = await asks(text)
  expect(id).not.toBe(compost)
  expect(hintOf(rows[0])).toContain(`filed as new thread ${id}`)
  // The Stop check asks for its missing line, and the session ignores every ask.
  const asked: string[] = []
  for (let r = await stopHook(words); r.decision === 'block'; r = await stopHook(words)) {
    asked.push(r.reason ?? '')
    expect(asked.length, asked.join('\n')).toBeLessThan(4)
  }
  expect(asked.join('\n')).toContain(id)
  flow.statusAnswer = answer
  const q = await questionAfter(await turnEnds(rows, words))
  flow.statusAnswer = WORKING
  await settled(id)
  return { id, prompt: q.prompt }
}

describe('with no word from the chat, his new question is never merged', () => {
  it('the status answer reads it as the compost thread: its own card, proposed to the session, and his "ok, thanks" on compost leaves it open', async () => {
    const Q = 'Should the balcony tomatoes get stakes this spring?'
    const { id, prompt } = await silentTurn(Q, 'Yes, the tall kinds need a stake by the time they reach a foot.', mergesInto(Q))
    // The side question was offered the merge, and answered it.
    expect(prompt).toContain(MERGE_UNTITLED_LINE)
    const t = await thread(id)
    expect(t.mergedInto?.id, 'the status answer merged his question into the compost thread').toBeUndefined()
    expect(t.closed).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual([Q])
    expect((await thread(compost)).messages.map((m) => m.text)).not.toContain(Q)
    // What Walnut read is the session's to answer: one proposal, riding its next message.
    expect(ridingLine(SID, `thread-for-now:${id}`)).toContain(`thread_update {"id":"${id}","merge_into":"${compost}"}`)
    expect(ridingLine(SID, `thread-for-now:${id}`)).toContain('the status answer read it as that subject')
    // It stays a card of its own with the title it shows, so no later turn end asks its title or offers the merge again.
    expect(t.titled).toBe(true)

    // His "ok, thanks" on the compost card, and the node closes that card on his words: only that card.
    const ok = await asks('Ok, thanks.', compost)
    expect(ok.id).toBe(compost)
    expect(ok.rows.map((r) => r.message).join('\n')).toContain(`thread_update {"id":"${id}","merge_into":"${compost}"}`)
    const next = await questionAfter(await turnEnds(ok.rows, `Glad it helps.\n\n<walnut-card thread="${compost}" state="done" words="Ok, thanks."/>`))
    await vi.waitFor(async () => expect((await thread(compost)).closed).toBeDefined(), { timeout: 20_000, interval: 100 })
    // The next status question lists it as a titled card of its own: no title asked, no merge offered beside it.
    const row = listed(next.prompt).find((l) => l.startsWith(t.title.slice(0, 30)))
    expect(row, next.prompt).toBeDefined()
    expect(row).not.toMatch(/untitled|just before it/)
    const after = await thread(id)
    expect(after.closed, 'his tomato question closed with the compost card').toBeUndefined()
    expect(after.mergedInto).toBeUndefined()
    expect(after.messages.map((m) => m.text)).toEqual([Q])
  }, 120_000)
})
