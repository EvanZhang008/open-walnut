/**
 * His chat-only follow-up joins the one card the turn's lines wrote, wherever its line stands in the
 * reply (threads_chat_first with threads_reply_is_card: src/core/org/thread-chat-first.ts, placed from
 * thread-for-now.ts settleForNow). 2026-12-17 QA with a real session: the reply wrote its one line on
 * the open card with more words after it, the store wrote it ("reply card lines applied"), and the
 * placement read the reply by the old tail rule, saw no line, and left his follow-up as chat ("On no
 * thread, kept as chat: #2"). The mock walk (thread-agent-files-chat.test.ts) always ended its reply on
 * its line, so it never showed.
 *
 *   (a) his compost question; the reply opens it mid-reply: one card "Compost".
 *   (b) his follow-up; the Stop check reads the reply's shape (text, the line, text), then the turn
 *       ends on words after its one Compost line: the follow-up joins Compost, never kept as chat.
 *   (c) his follow-up again; only the Stop check read the line (the end's own words hold none: the
 *       held line the end writes): it joins Compost too.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end. Mocked: constants,
 * the daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-first-anywhere', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { threadIdNow } from '../../src/core/org/threads-model.js'
import { chatFirstNow } from '../../src/core/org/thread-agent-files.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cliTakesAndAnswers, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000cf31'
const PROJECT = 'Garden'
/** The thread his message's provisional id names now: the card it joined (its id is in that card's `was`), else itself. */
const joinedTo = async (id: string) => threadIdNow(await readThreads(flow.taskId), id)
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const line = (id: string, latest: string) => `<walnut-card thread="${id}" state="answered" latest="${latest}"/>`

beforeAll(async () => {
  await startFlow({
    sid: SID, title: 'Garden lead', project: PROJECT,
    task: async (base) => {
      const api = async (method: string, path: string, body: unknown) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<{ task: { id: string } }>
      await api('POST', '/api/tasks', { title: 'Turn the compost', project: PROJECT, source: 'local' })
      return (await api('POST', '/api/v1/org/contact', { to: PROJECT })).task.id
    },
  })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_agent_files: true, threads_chat_first: true, threads_each_question: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(chatFirstNow()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 180_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('his follow-up joins the card the turn wrote, wherever its line stands', () => {
  let compost = ''

  it('(a) the reply opens his question mid-reply: one card', async () => {
    const q = await asks('How often should I turn the compost heap?')
    compost = q.id
    await stopHook(`<walnut-card open="${compost}"/>\nx\n${line(compost, 'Turn it every week or two.')}\n\nx`)
    await questionAfter(await turnEnds(q.rows, `<walnut-card open="${compost}"/>\nEvery week or two.\n<walnut-card thread="${compost}" title="Compost" state="answered" latest="Turn it every week or two."/>\n\nTurning adds air.`))
    await vi.waitFor(async () => expect((await thread(compost))?.chatOnly).toBeUndefined(), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.title).toBe('Compost')
  }, 60_000)

  it('(b) a follow-up whose reply has words after its one line: it joins the card, never kept as chat', async () => {
    const q = await asks('the heap is one metre wide')
    expect(q.id).not.toBe(compost)
    await stopHook(`x\n\n${line(compost, 'One metre is a good size.')}\n\nx`)
    await questionAfter(await turnEnds(q.rows, `A one metre heap is a good size.\n\n${line(compost, 'One metre is a good size.')}\n\nYou can still reach the middle with a fork.`))
    await vi.waitFor(async () => expect((await joinedTo(q.id)), 'joined, never removed as chat').toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.messages.map((m) => m.text)).toContain('the heap is one metre wide')
    const next = await asks('it is mostly leaves')
    expect(next.rows[0]!.message).not.toContain('kept as chat')
    expect(next.rows[0]!.message).toContain(`Put on ${compost}: "the heap is one metre wide"`)
    // (c) only the Stop check read its line: the end's own words hold none, the held line is written.
    await stopHook(`x\n\n${line(compost, 'Mostly leaves: add greens.')}\n\nx`)
    await questionAfter(await turnEnds(next.rows, 'Add some greens and keep it damp.'))
    await vi.waitFor(async () => expect((await joinedTo(next.id)), 'joined by the held line, never removed as chat').toBe(compost), { timeout: 20_000, interval: 100 })
    expect((await thread(compost))!.latest).toContain('Mostly leaves')
  }, 90_000)
})
