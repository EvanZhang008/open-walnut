/**
 * Only the chat agent files his messages; Walnut only proposes (experiment threads_agent_files,
 * src/core/org/thread-agent-files.ts). 2026-12-16 the user saw the agent file a message of his on the
 * right thread and a Walnut step of its own put it on another. The QA walk, short:
 *
 *   his compost question, answered on its card; then, seconds later (well inside the old three-minute
 *   join), a remark on another subject that asks nothing ("also fix the tomato label"), and the node's
 *   reply writes no card line for it: the remark is a card of its own, never joined to compost by its
 *   timing, and the session is told at most one proposal line (the turn end's judge reads it as the
 *   compost subject); his later "ok, thanks" closes only the card it is about.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the judge's
 * proposal. Mocked: constants, the daemon file reader, the CLI, and the models (the thread check's
 * `join` seam, the side question's answer). Garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-agent-files', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { agentFilesNow } from '../../src/core/org/thread-agent-files.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { cliTakesAndAnswers, filedUnder, flow, hintOf, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000af11'
const COMPOST = 'Compost turning'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string, threadId?: string) { await say(text, threadId); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 100 })

beforeAll(async () => {
  process.env.WALNUT_FOR_NOW_JUDGE_MS = '1500'
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_each_question: true, threads_agent_files: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(agentFilesNow()).toBe(true) }, { timeout: 5000 })
  // The turn end's judge reads every new thread as the subject of its first candidate: a SAME, which only proposes.
  setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A: /gm)].map(([, n]) => `${n} SAME: both about the garden`).join('\n'))
  flow.statusAnswer = WORKING
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  delete process.env.WALNUT_FOR_NOW_JUDGE_MS
  await stopFlow()
})

describe('only the agent files his messages', () => {
  it('a remark right after his question is its own card, proposed at most once; his "ok, thanks" closes only its card', async () => {
    const q = await asks('How often should I turn the compost heap?')
    const compost = q.id
    await questionAfter(await turnEnds(q.rows, `Every week or two.\n\n<walnut-card thread="${compost}" state="answered" title="${COMPOST}"/>`))
    await settled(compost)

    // Seconds later, a remark that asks nothing, on another subject: with the switch off it joined compost by its timing.
    const TOMATO = 'also fix the tomato label'
    const r = await asks(TOMATO)
    const tomato = r.id
    expect(tomato, 'the remark joined the compost thread for its timing').not.toBe(compost)
    expect(hintOf(r.rows[0])).toContain(`filed as new thread ${tomato} for now`)
    // The node's reply writes no card line for it, and ignores the Stop check's asks.
    const words = 'Noted, I will relabel the tomato pots.'
    for (let i = 0, s = await stopHook(words); s.decision === 'block'; s = await stopHook(words)) expect(++i).toBeLessThan(4)
    await questionAfter(await turnEnds(r.rows, words))
    await settled(tomato)
    const t = await thread(tomato)
    expect(t.mergedInto).toBeUndefined()
    expect(t.closed).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual([TOMATO])
    expect((await thread(compost)).messages.map((m) => m.text)).not.toContain(TOMATO)
    // What Walnut read is a proposal the session answers: one line, riding its next message.
    const proposal = ridingLine(SID, `thread-for-now:${tomato}`)
    expect(proposal).toContain(`<walnut-card thread="${tomato}" merge="${compost}"/>`)
    expect(proposal!.split('\n').filter((l) => l.includes(`thread="${tomato}" merge=`))).toHaveLength(1)

    // His "ok, thanks", and the node closes the compost card on his words: only that card.
    const ok = await asks('Ok, thanks.')
    const tomatoBefore = await thread(tomato)
    expect(tomatoBefore.messages.map((m) => m.text), 'his "ok, thanks" was put on the tomato card').toEqual([TOMATO])
    await questionAfter(await turnEnds(ok.rows, `Glad it helps.\n\n<walnut-card thread="${compost}" state="done" words="Ok, thanks."/>`))
    await vi.waitFor(async () => expect((await thread(compost)).closed).toBeDefined(), { timeout: 20_000, interval: 100 })
    const after = await thread(tomato)
    expect(after.closed, 'the tomato card closed with the compost card').toBeUndefined()
    expect(after.mergedInto).toBeUndefined()
    expect(after.messages.map((m) => m.text)).toEqual([TOMATO])
    // Where "Ok, thanks." ends (review 2026-12-16, F5): on the compost card the node closed on it, and on no
    // open card; the card it was first filed on, when one of its own, went with it (carried or closed).
    const all = await threads()
    const holders = all.filter((t) => !t.mergedInto && t.messages.some((m) => m.text === 'Ok, thanks.'))
    expect(holders.map((t) => t.id), 'the cards holding "Ok, thanks." after the close').toEqual([compost])
    expect((await thread(compost)).closed).toBeDefined()
    if (ok.id !== compost) {
      const own = await thread(ok.id)
      expect(!!own.closed || own.mergedInto?.id === compost, 'the card "Ok, thanks." was filed on stayed open').toBe(true)
    }
    // Only that card closed: every other card of his is still open.
    expect(all.filter((t) => t.closed && !t.mergedInto && t.id !== compost && t.id !== ok.id).map((t) => t.id)).toEqual([])
  }, 120_000)
})
