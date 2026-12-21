/**
 * His "Ok, thanks." closes only the card it is about (review 2026-12-20 C12: this case of the deleted
 * tests/e2e/thread-agent-files.test.ts, on the model where only the agent files his chat). The walk:
 *
 *   his compost question, opened as its thread by the session (thread_create from chat) and answered on
 *   its card; a remark on another subject right after, which the session opens as a thread of its own
 *   (the tomato label); then his "Ok, thanks.", and the node closes the compost card on his words
 *   (words=): his words end on the compost card alone, held as chat nowhere and on no other card, and
 *   the tomato card stays open with its own message alone.
 *
 * What's real: server, routes, stores, the send path, the turn end. Mocked: constants, the daemon file
 * reader, the CLI, and the side question's answer. Garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ok-thanks-closes-one', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cliTakesAndAnswers, flow, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000c012'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  await stopFlow()
})

describe('his "Ok, thanks." closes only its card', () => {
  it('on the compost card the node closed on it, and on no other card', async () => {
    await say('How often should I turn the compost heap?')
    const q = await cliTakesAndAnswers()
    const compost = await opensHisChat('Compost turning', { tldr: 'Turn it every week or two.' })
    await questionAfter(await turnEnds(q, `<walnut-card open="${compost}"/>\nEvery week or two.\n<walnut-card thread="${compost}" state="answered" latest="Turn it every week or two."/>`))
    await vi.waitFor(async () => expect((await thread(compost)).state).toBe('answered'), { timeout: 20_000, interval: 100 })

    const TOMATO = 'also fix the tomato label'
    await say(TOMATO)
    const r = await cliTakesAndAnswers()
    const tomato = await opensHisChat('Tomato label', { tldr: 'Relabel the tomato pots.' })
    expect(tomato).not.toBe(compost)
    await questionAfter(await turnEnds(r, `<walnut-card open="${tomato}"/>\nNoted, I will relabel the tomato pots.\n<walnut-card thread="${tomato}" state="working" latest="Relabel the tomato pots."/>`))
    await vi.waitFor(async () => expect((await thread(tomato)).messages.map((m) => m.text)).toEqual([TOMATO]), { timeout: 20_000, interval: 100 })

    const OK = 'Ok, thanks.'
    await say(OK)
    const ok = await cliTakesAndAnswers()
    expect((await thread(tomato)).messages.map((m) => m.text), 'his "Ok, thanks." was put on the tomato card').toEqual([TOMATO])
    await questionAfter(await turnEnds(ok, `Glad it helps.\n\n<walnut-card thread="${compost}" state="done" latest="Compost: turn it every week or two." words="${OK}"/>`))
    await vi.waitFor(async () => expect((await thread(compost)).closed).toBeDefined(), { timeout: 20_000, interval: 100 })

    const after = await thread(tomato)
    expect(after.closed, 'the tomato card closed with the compost card').toBeUndefined()
    expect(after.mergedInto).toBeUndefined()
    expect(after.messages.map((m) => m.text)).toEqual([TOMATO])
    // Where "Ok, thanks." ends: on the compost card the node closed on it, once, and held as chat nowhere.
    await vi.waitFor(async () => {
      const all = await threads()
      const holders = all.filter((t) => !t.mergedInto && t.messages.some((m) => m.text === OK))
      expect(holders.map((t) => t.id), 'the cards holding "Ok, thanks." after the close').toEqual([compost])
      expect((await thread(compost)).messages.filter((m) => m.text === OK)).toHaveLength(1)
    }, { timeout: 20_000, interval: 100 })
    // Only that card closed: every other card of his is still open.
    expect((await threads()).filter((t) => t.closed && !t.mergedInto && t.id !== compost).map((t) => t.id)).toEqual([])
  }, 120_000)
})
