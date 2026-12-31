/**
 * A decision line after his words on its thread, through a real turn end with only the CLI faked
 * (experiment threads_reply_tag; src/core/org/reply-card-decision.ts, reply-card-stop.ts).
 *
 * A message on a waiting decision can ask for a different question instead, and the session's line then
 * puts the thread in needs again with the new question. That line must not be lost: the store can refuse
 * it with "Pass since_you_wrote ...", so a line that carries since_you_wrote has to be read too. A line
 * dropped with only a log row spends the one send-back of the turn, and the decision then reaches the
 * user only through the status answer.
 *
 * Here: the line goes up with no word on his message (the card says only what it says now) or with
 * since (what was done about it stands there); a decision line the store refuses is told to the session
 * at once, in one note, so he need not write again; a line with decision="new" leaves
 * his message answered on its thread and opens the new decision as its own card; and a decision
 * line that cannot be read at the turn's end is named by the next status question.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { refusedNotWritten } from '../helpers/refused-not-written.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-return', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import { patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { ASKED_MARK, linesThatAsked } from '../../src/core/sessions/status-thread-asked.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { SHORT_SETTLE_MS, cardOf, cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'
import { withAfterPick } from '../helpers/choice-card.js'

/** What the cards here say under their question: the choices weighed, then what follows the pick. */
const PRICED = withAfterPick('Both were priced this week: the first costs less, the second lasts twice as long.')

const SID = '5e55104a-0000-4000-8000-00000000d0d0'
const KIND = 'kind="spending" why="the dearer choice costs twice the budget he set"'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planning the basil.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Balcony basil helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
}, 40_000)

afterAll(stopFlow)

const threads = async (): Promise<OrgThread[]> => (await readThreads(flow.taskId)).threads
/** His Threads as his clients read them: the cards that wait on him now. */
async function waitingOnHim(): Promise<OrgThread[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.filter((t) => !t.closed && t.state === 'needs')
}

describe('a decision line after his words on its thread', () => {
  let basil = ''
  const POT = 'One big pot or three small ones for the basil?'
  const POT_LINE = (more = '') => `<walnut-card thread="${basil}" state="needs" ask="${POT}" summary="${PRICED}" options="One big pot (recommended); Three small pots" ${KIND}${more}/>`

  it('the first decision goes up on its thread', async () => {
    await setTag(true, { threads_one_card: true })
    await say('Terracotta trough or self-watering planter for the basil? Put it to me as a decision.')
    const rows = await cliTakes()
    basil = await cardOf(rows[0])
    flow.statusAnswer = WORKING
    const line = `<walnut-card thread="${basil}" state="needs" title="Basil planter" ask="Terracotta trough or self-watering planter for the basil?" summary="${PRICED}" options="Self-watering planter (recommended); Terracotta trough" ${KIND}/>`
    expect((await stopHook(`x\n\n${line}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, `The self-watering one needs less care.\n\n${line}`))
    expect(of(await threads(), basil)).toMatchObject({ state: 'needs', ask: 'Terracotta trough or self-watering planter for the basil?' })
  }, 60_000)

  it('he writes on it; its line with no word on his message goes up, and his words are not quoted back', async () => {
    await say('Actually forget the planter. Ask me instead whether I want one big pot or three small ones.', basil)
    const rows = await cliTakes()
    expect(filedUnder(rows[0])).toBe(basil)
    // His message took it off his Needs you.
    expect(of(await threads(), basil)?.state).not.toBe('needs')
    expect((await stopHook(`One big pot dries out more slowly.\n\n${POT_LINE()}`)).decision).toBeUndefined()
    const q = await questionAfter(await turnEnds(rows, POT_LINE()))
    const t = of(await threads(), basil)!
    expect(t).toMatchObject({ state: 'needs', ask: POT })
    expect(t.options?.map((o) => o.label)).toEqual(['One big pot', 'Three small pots'])
    expect(t.reply).toBe(PRICED)
    expect(linesThatAsked(flow.taskId).has(basil)).toBe(false)
    expect((await waitingOnHim()).map((x) => x.id)).toEqual([basil])
    expect(q.prompt).toContain(`"${POT}"`)
  }, 60_000)

  it('the op\'s own name in a line reads the same: since_you_wrote is since', async () => {
    await say('Hmm, and if the pot stands in full shade, does that change it?', basil)
    const rows = await cliTakes()
    const line = POT_LINE(` since_you_wrote="Full shade is fine with the big pot." decision="same"`)
    expect((await stopHook(`x\n\n${line}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, line))
    expect(of(await threads(), basil)?.reply).toContain('Full shade is fine with the big pot.')
    expect((await waitingOnHim()).map((x) => x.id)).toEqual([basil])
  }, 60_000)

  // The same decision asked again with no summary in its line keeps the
  // decision's own summary; what was done since replaces the note of the return before.
  it('the decision asked again with no summary in its line keeps the summary it has', async () => {
    await say('And does the big pot fit on the sill?', basil)
    const rows = await cliTakes()
    const line = `<walnut-card thread="${basil}" state="needs" ask="${POT}" options="One big pot (recommended); Three small pots" ${KIND} since="Measured the sill: the big pot fits." decision="same"/>`
    expect((await stopHook(`x\n\n${line}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, line))
    const t = of(await threads(), basil)!
    expect(t).toMatchObject({ state: 'needs', ask: POT })
    expect(t.reply).toMatch(new RegExp(`^${PRICED.replaceAll('.', '\\.')}\\n\\n\\*\\*Since your message at \\d\\d:\\d\\d UTC:\\*\\* Measured the sill: the big pot fits\\.$`))
    expect((await waitingOnHim()).map((x) => x.id)).toEqual([basil])
  }, 60_000)

  it('decision="new" the store refuses leaves his message unanswered on its thread: no answered card with no decision behind it', async () => {
    await say('Or should I think about where it stands first?', basil)
    const rows = await cliTakes()
    // No kind on the line: thread_create's own door refuses the new thread.
    const line = `<walnut-card thread="${basil}" state="needs" title="Basil spot" ask="Windowsill or balcony rail for the basil?" summary="${PRICED}" options="Balcony rail (recommended); Windowsill" since="Noted that the spot may matter more." decision="new"/>`
    expect((await stopHook(`x\n\n${line}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds(rows, `x\n\n${line}`))
    const after = await threads()
    expect(of(after, basil)?.state).not.toBe('answered')
    expect(of(after, basil)?.reply ?? '').not.toContain('Noted that the spot may matter more.')
    expect(after.filter((t) => t.id !== basil && !t.closed)).toHaveLength(0)
    // One note starts the session's next turn: he writes nothing.
    const note = await cliTakes()
    expect(note).toHaveLength(1)
    expect(note[0].message).toContain('outcome="card-line-late"')
    expect(note[0].message).toContain('user_kind is kind="..."')
    // The old decision asked again in the note's own turn: the thread waits on him as before.
    await questionAfter(await turnEnds(note, POT_LINE(` since="Noted that the spot may matter more." decision="same"`)))
    expect((await waitingOnHim()).map((x) => x.id)).toEqual([basil])
  }, 60_000)

  it('decision="new": his message is answered on its thread, and the new decision is its own card that supersedes it', async () => {
    await say('Forget pots. Ask me whether to grow it on the windowsill or the balcony rail.', basil)
    const rows = await cliTakes()
    const SPOT = 'Windowsill or balcony rail for the basil?'
    const line = `<walnut-card thread="${basil}" state="needs" title="Basil spot" ask="${SPOT}" summary="${PRICED}" options="Balcony rail (recommended); Windowsill" ${KIND} since="Set the pot question aside, as he asked." decision="new"/>`
    expect((await stopHook(`The rail gets more sun.\n\n${line}`)).decision).toBeUndefined()
    const q = await questionAfter(await turnEnds(rows, `The rail gets more sun.\n\n${line}`))
    const after = await threads()
    expect(of(after, basil)).toMatchObject({ state: 'answered', reply: 'Set the pot question aside, as he asked.' })
    const opened = after.filter((t) => t.id !== basil && !t.closed)
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ title: 'Basil spot', state: 'needs', ask: SPOT, opener: { from: 'node', by: `task:${flow.taskId}` } })
    expect(opened[0].options?.map((o) => [o.label, !!o.recommended])).toEqual([['Balcony rail', true], ['Windowsill', false]])
    expect(opened[0].askId).toMatch(/^ask-/)

    // One card for him, and the status question says it is up.
    expect((await waitingOnHim()).map((x) => x.id)).toEqual([opened[0].id])
    expect(q.prompt).toContain(`"${SPOT}"`)
    // The same line read again opens nothing more.
    const again = await applyReplyCards({ task: (await getTask(flow.taskId))!, sessionId: SID, reply: line })
    expect(again.opened).toEqual([])
    expect(refusedNotWritten(again.refused)).toEqual([])
    expect((await threads()).filter((t) => !t.closed && t.id !== basil)).toHaveLength(1)
  }, 60_000)

  it('decision="new" on a card still waiting on him, nothing of his since: it asks beside the first one, which waits on until the agent names it', async () => {
    const [spot] = await waitingOnHim()
    const SOIL = 'Potting mix or garden soil for the basil?'
    const line = `<walnut-card thread="${spot.id}" state="needs" title="Basil soil" ask="${SOIL}" summary="${PRICED}" options="Potting mix (recommended); Garden soil" ${KIND} decision="new"/>`
    expect((await stopHook(`x\n\n${line}`)).decision).toBeUndefined()
    await questionAfter(await turnEnds([], `Potting mix drains better.\n\n${line}`))
    const cards = await waitingOnHim()
    expect(cards.map((t) => t.title)).toEqual(['Basil soil'])
    expect(cards[0]).toMatchObject({ ask: SOIL })
    // On the same card, each with its own choices: no answer of his ended the first (undecided.ts).
    const waits = async () => { const t = of(await threads(), spot.id)! as never as { opener?: { replies?: Array<{ kind: string; ask?: string; acted?: unknown }> }; messages: Array<{ replies?: Array<{ kind: string; ask?: string; acted?: unknown }> }> }; return [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.ask).sort() }
    expect(await waits()).toEqual([SOIL, spot.ask].sort())
    await patchThread(flow.taskId, spot.id, { supersedes: [spot.askId!] } as never, `task:${flow.taskId}`)
    expect(await waits()).toEqual([SOIL])
  }, 60_000)

  it('a decision line that cannot be read at the turn\'s end is named by the next status question, with why', async () => {
    const [spot] = await waitingOnHim()
    await say('What about the kitchen window instead?', spot.id)
    const rows = await cliTakes()
    // No stop check ran (a hook from before it sent the last lines): the line is read at the turn's end only.
    const line = `<walnut-card thread="${spot.id}" state="needs" summary="The basil can stand in two places." options="North sill; South sill" kind="user_own" why="He picks the sill."/>`
    const q = await questionAfter(await turnEnds(rows, `The kitchen window is shaded after noon.\n\n${line}`))
    // Its row says the line was not written and why, in its own words (reply-card-told.ts).
    expect(q.prompt).toContain('your card line was not written: a card line of your reply was not read:')
    expect(q.prompt).not.toContain(ASKED_MARK)
  }, 60_000)
})
