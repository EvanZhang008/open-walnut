/**
 * Walnut never merges his message's thread into another subject on its own read, and the node's word
 * that it is another matter wins (2026-12-15: a node's reply placed his question's thread on its own
 * with title= and apart=, and Walnut had already put that thread INTO an unrelated open thread, "by
 * Walnut", with the notice "put his message's thread ... into ... instead of under it"; the later line
 * then landed on that thread). The doors that did it were Walnut's own reads of a thread placed as
 * another question of an open thread's matter (thread-followup-joins.ts, the judge's BRANCH and the
 * file read): neither is the node's word, and unsure is no merge.
 *
 *   1. the turn ends with no line placing his question, the judge reads it as another question of
 *      the tulip thread: it is no merge; the node's next line with title= and apart= keeps it its
 *      own card, and the tulip thread keeps its title;
 *   2. Walnut's file read puts it under the tulip thread after the turn left it its own: no merge
 *      either, and the node's later apart takes Walnut's placement off;
 *   3. the reported shape in one turn: the line with title= and apart= in the reply that answers him
 *      keeps it its own card (the rule as written);
 *   4. a short line of his with no subject right after he wrote on one thread goes with that thread,
 *      never an older open one; the same words typed in an older card's Follow up go to that card,
 *      marked `follow-up` (the only way a message is filed with that mark);
 *   5. the turn answers his question with no line placing it and the judge reads it as the tulip thread
 *      (SAME): no merge (2026-12-16: a wrong SAME merged his new question into another open thread);
 *      it stays its own card, his next message carries the two lines to the session, and the
 *      session's merge line joins it.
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
import { FOLLOW_UP_JOINED_LOG } from '../../src/core/org/thread-followup-joins.js'
import { log } from '../../src/logging/index.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, setTag, say, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f1a5'
const TULIP = 'Tulip bulb planting'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string, threadId?: string) { await say(text, threadId); const rows = await cliTakes(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 100 })
const joinedRows = () => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === FOLLOW_UP_JOINED_LOG).map(([, d]) => d as Record<string, unknown>)
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`

/** The model's stand-ins. `armed`: the file read puts every new thread under the tulip thread, the judge reads the tulip thread as BRANCH. */
const model = { file: false, judge: 'unsure' as 'unsure' | 'branch' | 'same', fileReads: 0 }
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
let tulip = ''
let fern = ''
let tomato = ''

beforeAll(async () => {
  process.env.WALNUT_LAYERS_AUTO_SETTLE_MS = '20'
  process.env.WALNUT_FOR_NOW_JUDGE_MS = '1500'
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: true, threads_layers_auto: true, threads_followup_joins: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('file', async (input) => {
    model.fileReads += 1
    return `{"under":${model.file ? noOf(input, TULIP) ?? 'null' : 'null'},"why":"stub"}`
  })
  setAuditReadOverride('group', async () => '{"groups":[]}')
  setAuditReadOverride('join', async (input) => input.split(/^(?=\d+\. A: )/m).filter((p) => /^\d+\. A: /.test(p))
    .map((p) => `${/^(\d+)/.exec(p)![1]} ${model.judge === 'branch' && p.includes(TULIP) ? 'BRANCH: another question of the tulip work' : model.judge === 'same' && p.includes(TULIP) ? 'SAME: the tulip planting again' : model.judge !== 'unsure' ? 'DIFFERENT: another plant' : 'UNSURE: not sure'}`).join('\n'))
  // Three open threads of his, each answered and titled by its turn.
  for (const [text, title, set] of [
    ['How deep do I plant tulip bulbs?', TULIP, (id: string) => { tulip = id }],
    ['When should I repot the fern?', 'Fern repotting', (id: string) => { fern = id }],
    ['Which compost suits tomatoes?', 'Tomato compost', (id: string) => { tomato = id }],
  ] as const) {
    const { rows, id } = await asks(text)
    set(id)
    await turnEnds(rows, `An answer about it.\n\n${line(id, ` title="${title}"`)}`)
    await settled(id)
  }
  expect((await threads()).filter((t) => !t.closed && !t.mergedInto).map((t) => t.title).sort()).toEqual(['Fern repotting', 'Tomato compost', TULIP])
}, 120_000)
beforeEach(() => { model.file = false; model.judge = 'unsure' })
afterAll(async () => {
  for (const r of ['file', 'group', 'join'] as const) setAuditReadOverride(r, null)
  delete process.env.WALNUT_LAYERS_AUTO_SETTLE_MS
  delete process.env.WALNUT_FOR_NOW_JUDGE_MS
  await stopFlow()
})

describe('Walnut does not merge his question into another subject, and the node\'s apart wins', () => {
  it('1. the judge reads another question of the tulip thread: no merge; the node\'s next line with title and apart keeps it its own card', async () => {
    model.judge = 'branch'
    model.file = true
    const before = joinedRows().length
    const { rows, id } = await asks('What is this rose pruning saw for, and why do we need it?')
    // The turn answers in words and places nothing: the judge reads it.
    await turnEnds(rows, 'Let me look at the saw first.')
    await settled(id)
    // Walnut acted on its reads: the BRANCH verdict, then the file read of the thread the verdict left alone.
    await vi.waitFor(async () => { const x = await thread(id); expect(x.branchOf ?? x.mergedInto).toBeDefined() }, { timeout: 20_000, interval: 100 })
    expect((await thread(id)).mergedInto?.id, 'Walnut merged his question into the tulip thread').toBeUndefined()
    expect((await thread(id)).branchOf).toMatchObject({ id: tulip, via: 'walnut' })
    // The node's next turn places it: another matter, its own title.
    await noticeTurnEnds('A teammate wrote: the saw is in the shed.', `It is a pruning saw for the roses.\n\n${line(id, ' title="Rose saw purpose" apart="a question about the rose pruning saw, not the tulip bulbs"')}`)
    await vi.waitFor(async () => { const x = await thread(id); expect(x.title).toBe('Rose saw purpose'); expect(x.apart).toBeDefined() }, { timeout: 20_000, interval: 100 })
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect(t.title).toBe('Rose saw purpose')
    expect((await thread(tulip)).title).toBe(TULIP)
    expect(joinedRows().slice(before)).toEqual([])
    model.judge = 'unsure'
    model.file = false
  }, 90_000)

  it('2. Walnut\'s file read puts it under the tulip thread after the turn left it its own: no merge, and the node\'s apart takes the placement off', async () => {
    model.file = true
    const before = joinedRows().length
    const reads = model.fileReads
    const { rows, id } = await asks('Why is the hose reel leaking, and do we need a new one?')
    await turnEnds(rows, `Probably the washer.\n\n${line(id, ' title="Hose reel leak"')}`)
    await settled(id)
    // Walnut's file read wrote what it read (a merge on main, a placement now): the apart below must meet it.
    await vi.waitFor(async () => { expect(model.fileReads).toBeGreaterThan(reads); const x = await thread(id); expect(x.branchOf ?? x.mergedInto).toBeDefined() }, { timeout: 20_000, interval: 100 })
    expect((await thread(id)).mergedInto?.id, 'Walnut merged his question into the tulip thread').toBeUndefined()
    expect((await thread(id)).branchOf).toMatchObject({ id: tulip, via: 'walnut' })
    await noticeTurnEnds('A teammate wrote: the washer is ordered.', `The washer is on its way.\n\n${line(id, ' apart="the hose reel washer, nothing to do with tulip bulbs"')}`)
    await vi.waitFor(async () => expect((await thread(id)).apart?.reason).toContain('hose reel washer'), { timeout: 20_000, interval: 100 })
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect((await thread(tulip)).title).toBe(TULIP)
    expect(joinedRows().slice(before)).toEqual([])
    model.file = false
  }, 90_000)

  it('3. the reported shape in one turn: title= and apart= on the reply that answers him keep it its own card', async () => {
    model.judge = 'branch'
    model.file = true
    const { rows, id } = await asks('What is this seed tray heater for, and why do we need it?')
    await turnEnds(rows, `It keeps seedlings warm.\n\n${line(id, ' title="Seed tray heater" apart="a question about the seed tray heater, not the tulip bulbs"')}`)
    await settled(id)
    await new Promise((r) => setTimeout(r, 1500))
    const t = await thread(id)
    expect(t.apart?.reason).toContain('seed tray heater')
    expect(t.mergedInto).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect((await thread(tulip)).title).toBe(TULIP)
    model.judge = 'unsure'
    model.file = false
  }, 90_000)

  it('4. a short line with no subject right after he wrote on the tomato thread goes there, never the older fern thread; typed in the fern card it goes to the fern card as a follow-up', async () => {
    // The send path's three-minute rule (SAME_CONVERSATION_MS), which the flow turns off.
    process.env.WALNUT_THREAD_JOIN_SECS = '180'
    const on = await asks('Thanks, I will mix in some sand as well.', tomato)
    expect(on.id).toBe(tomato)
    await turnEnds(on.rows, `Good.\n\n${line(tomato)}`)
    const { rows, id } = await asks('Let us stop here.')
    process.env.WALNUT_THREAD_JOIN_SECS = '0'
    expect(id, (await thread(id))?.title).toBe(tomato)
    expect((await thread(tomato)).messages.at(-1)).toMatchObject({ text: 'Let us stop here.', via: 'chat' })
    await turnEnds(rows, `Fine.\n\n${line(tomato)}`)
    const boxed = await asks('Let us stop here.', fern)
    expect(boxed.id).toBe(fern)
    expect((await thread(fern)).messages.at(-1)).toMatchObject({ text: 'Let us stop here.', via: 'follow-up' })
    await turnEnds(boxed.rows, `Fine.\n\n${line(fern)}`)
  }, 90_000)

  it('5. the judge reads it as the tulip thread (SAME): no merge, its own card; the session is told on his next message, and its merge line joins it', async () => {
    model.judge = 'same'
    const before = joinedRows().length
    const { rows, id } = await asks('How far apart should the tulip bulbs sit in the bed?')
    // The turn answers it and titles it, but places nothing (no merge, no apart): the judge reads it.
    await turnEnds(rows, `About three bulb widths apart.\n\n${line(id, ' title="Tulip spacing"')}`)
    await settled(id)
    await vi.waitFor(() => expect(ridingLine(SID, `thread-for-now:${id}`)).toContain(`merge="${tulip}"`), { timeout: 20_000, interval: 100 })
    const own = await thread(id)
    expect(own.mergedInto?.id, 'Walnut merged his question into the tulip thread').toBeUndefined()
    expect(own.branchOf).toBeUndefined()
    expect(own.messages.map((m) => m.text)).toEqual(['How far apart should the tulip bulbs sit in the bed?'])
    expect((await thread(tulip)).messages.map((m) => m.text)).not.toContain('How far apart should the tulip bulbs sit in the bed?')
    // His next message, on the tulip card by name, carries what Walnut read and the two lines to the session.
    const next = await asks('And do they want full sun?', tulip)
    expect(next.id).toBe(tulip)
    const told = next.rows.map((r) => r.message).join('\n')
    expect(told).toContain(`its check reads it as the subject of the open thread ${tulip} ${JSON.stringify(TULIP)}`)
    expect(told).toContain(`<walnut-card thread="${id}" merge="${tulip}"/>`)
    expect(told).toContain(`<walnut-card thread="${id}" state="answered" apart="<why>"/>`)
    expect(ridingLine(SID, `thread-for-now:${id}`)).toBeUndefined()
    // The session takes it: its merge line joins it, the node's own word.
    await turnEnds(next.rows, `Full sun, and the spacing goes with the planting.\n\n${line(tulip)}\n<walnut-card thread="${id}" merge="${tulip}"/>`)
    await vi.waitFor(async () => expect((await thread(id)).mergedInto?.id).toBe(tulip), { timeout: 20_000, interval: 100 })
    expect((await thread(tulip)).messages.map((m) => m.text)).toContain('How far apart should the tulip bulbs sit in the bed?')
    expect((await thread(tulip)).title).toBe(TULIP)
    expect(joinedRows().slice(before)).toEqual([])
    model.judge = 'unsure'
  }, 90_000)
})
