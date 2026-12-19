/**
 * Walnut never merges his message's thread into another subject on its own read, and the node's word
 * that it is another matter wins (2026-12-15: a node's reply placed his question's thread on its own
 * with title= and apart=, and Walnut had already put that thread INTO an unrelated open thread, "by
 * Walnut", with the notice "put his message's thread ... into ... instead of under it"; the later line
 * then landed on that thread). The doors that did it were Walnut's own reads of a thread placed as
 * another question of an open thread's matter (thread-followup-joins.ts, the judge's BRANCH and the
 * file read): neither is the node's word, and unsure is no merge.
 *
 * Since 2026-12-19 only the agent files his messages: Walnut's own reads never place a thread holding
 * his words (thread-agent-files.ts holdsHisWords), and no judge reads his message at the turn end.
 *
 *   1. the reported shape in one turn: the line with title= and apart= in the reply that answers him
 *      keeps it its own card (the rule as written), and Walnut's file read puts it under nothing;
 *   2. the same words typed in a card's Follow up go to that card, marked `follow-up` (the only way a
 *      message is filed with that mark).
 *
 * What's real: server, routes, stores, the send path, the turn end, the card lines, Walnut's reads.
 * Mocked: constants, the daemon file reader, the CLI, the model's answers (their seams). Garden data.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-join-vs-apart-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f1a5'
const TULIP = 'Tulip bulb planting'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
/** His message, read by the CLI: in a card's Follow up the note names its thread; in the chat it is chat, found in the store. */
async function asks(text: string, threadId?: string) { await say(text, threadId); const rows = await cliTakesAndAnswers(); return { rows, id: await filedUnderNow(rows[0]!) } }
/** Until the turn end wrote the reply's answered line (the thread's mark went when the session opened it). */
const settled = (id: string) => vi.waitFor(async () => { const t = await thread(id); expect(t.forNow).toBeUndefined(); expect(t.state).toBe('answered') }, { timeout: 20_000, interval: 100 })
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`

/** The model's stand-ins. `file`: the file read puts every new thread under the tulip thread. */
const model = { file: false, fileReads: 0 }
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
let tulip = ''
let fern = ''
let tomato = ''

beforeAll(async () => {
  process.env.WALNUT_LAYERS_AUTO_SETTLE_MS = '20'
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_layers: true, threads_layers_auto: true, threads_followup_joins: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('file', async (input) => {
    model.fileReads += 1
    return `{"under":${model.file ? noOf(input, TULIP) ?? 'null' : 'null'},"why":"stub"}`
  })
  setAuditReadOverride('group', async () => '{"groups":[]}')
  // Three open threads of his, each answered and titled by its turn.
  for (const [text, title, set] of [
    ['How deep do I plant tulip bulbs?', TULIP, (id: string) => { tulip = id }],
    ['When should I repot the fern?', 'Fern repotting', (id: string) => { fern = id }],
    ['Which compost suits tomatoes?', 'Tomato compost', (id: string) => { tomato = id }],
  ] as const) {
    const { rows, id: held } = await asks(text)
    // The session opens a thread for his chat (thread_create from chat takes the thread Walnut held it on).
    const id = await opensHisChat(title)
    expect(id).toBe(held)
    set(id)
    await turnEnds(rows, `An answer about it.\n\n${line(id, ` title="${title}"`)}`)
    await settled(id)
  }
  expect((await threads()).filter((t) => !t.closed && !t.mergedInto).map((t) => t.title).sort()).toEqual(['Fern repotting', 'Tomato compost', TULIP])
}, 120_000)
beforeEach(() => { model.file = false })
afterAll(async () => {
  for (const r of ['file', 'group'] as const) setAuditReadOverride(r, null)
  delete process.env.WALNUT_LAYERS_AUTO_SETTLE_MS
  await stopFlow()
})

describe('Walnut does not place his question on its own read, and the node\'s apart wins', () => {
  it('1. the reported shape in one turn: title= and apart= on the reply that answers him keep it its own card', async () => {
    model.file = true
    const { rows, id: held } = await asks('What is this seed tray heater for, and why do we need it?')
    const id = await opensHisChat('Seed tray heater', { separate_reason: 'a question about the seed tray heater, not the tulip bulbs' })
    expect(id).toBe(held)
    await turnEnds(rows, `It keeps seedlings warm.\n\n${line(id, ' title="Seed tray heater" apart="a question about the seed tray heater, not the tulip bulbs"')}`)
    await settled(id)
    await new Promise((r) => setTimeout(r, 1500))
    const t = await thread(id)
    expect(t.apart?.reason).toContain('seed tray heater')
    expect(t.mergedInto).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect((await thread(tulip)).title).toBe(TULIP)
    model.file = false
  }, 90_000)

  it('2. typed in a card\'s Follow up, his line goes to that card as a follow-up', async () => {
    const on = await asks('Thanks, I will mix in some sand as well.', tomato)
    expect(on.id).toBe(tomato)
    expect((await thread(tomato)).messages.at(-1)).toMatchObject({ text: 'Thanks, I will mix in some sand as well.', via: 'follow-up' })
    await turnEnds(on.rows, `Good.\n\n${line(tomato)}`)
    const boxed = await asks('Let us stop here.', fern)
    expect(boxed.id).toBe(fern)
    expect((await thread(fern)).messages.at(-1)).toMatchObject({ text: 'Let us stop here.', via: 'follow-up' })
    await turnEnds(boxed.rows, `Fine.\n\n${line(fern)}`)
  }, 90_000)
})
