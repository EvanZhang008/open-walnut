/**
 * Class guard (experiment threads_ask_is_needs; 2026-12-06 review, M1 and M2): the ask read changes nothing the gap
 * telling reads or writes. Each scenario runs twice, the switch off and on, with the same stubbed gap reads; with it
 * on an ask telling is made beside the gap's. After both, everything the gap telling keeps of the card must read the
 * same: its tellings (count, the wordings and gaps told: the budget of TELL_MAX), its read mark (lastRead: the face
 * read and whether it read whole), and the line riding the session's next message under the gap's ride key. The ask
 * rides under its own key, and both reach the writer.
 *
 * The scenarios are the ways an ask telling and a gap telling meet on one card: told together in the call's answer; the
 * ask slower than the gap's answer (it rides alone, then a later write of the card has a new gap); both late, the ask
 * after the gap (the review's probe A); the gap arriving while an ask rides; a card line read after the turn.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-ask-state'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { ANSWER_READ_MS, askNote, cardFullSettled, clearCardFull, fullNote, gapStateOf, opCardRead, readAnswered } from '../../../src/core/org/card-full.js'
import { clearWholeVerdicts } from '../../../src/core/org/card-whole.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { emptyThreads, openThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { ridingLine } from '../../../src/core/sessions/status-riding.js'

const AT = '2026-12-06T10:00:00.000Z'
const TASK = 'nursery-task'
const ASKS = 'The seed drill is set up, but its first sign-in sent a code to your phone. Send me that code and I finish the setup.'
const WHAT = 'the sign-in code sent to his phone'
const GAP1 = 'what GR-1 changes'
const GAP2 = 'which greenhouse GH-9 is'
const card = (reply: string): OrgThread =>
  openThread(emptyThreads('vp'), { title: 'Seed drill', text: 'Set up the seed drill.', from: 'task', state: 'answered', reply }, `task:${TASK}`, AT).thread
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const by = `task:${TASK}`

let askOn = true
/** The gap read's answer and its delay; the ask read's delay. */
let gapRead = { answer: 'Cannot place: nothing\nWHOLE', ms: 0 }
let askMs = 0
function stubs(): void {
  setAuditReadOverride('whole', async () => { await sleep(gapRead.ms); return gapRead.answer })
  setAuditReadOverride('confirm', async () => 'NEEDED: NAME_OR_CODE')
  setAuditReadOverride('ask', async () => { await sleep(askMs); return `ASKS: INPUT: ${WHAT}` })
}
const missing = (gap: string, ms = 0) => ({ answer: `Cannot place: it\nMISSING: ${gap}`, ms })

/** What the gap telling keeps of `t` for `sid` once everything settled, and the ask's own ride. */
async function after(sid: string, t: OrgThread) {
  await cardFullSettled()
  // The thread's id is new on each run: one word for it.
  const plain = (x: string | undefined) => x?.split(t.id).join('<thread>') ?? null
  return { gap: { ...gapStateOf(TASK, t.id), riding: plain(ridingLine(sid, `card-line:${t.id}:thin`)) }, ask: plain(ridingLine(sid, `card-line:${t.id}:asks`)) }
}

beforeEach(async () => {
  setExperimentConfigReader(async () => ({ experimental: { threads_card_full: true, threads_card_whole: true, threads_ask_is_needs: askOn } }))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(async () => {
  await cardFullSettled()
  setAuditReadOverride('whole', null); setAuditReadOverride('confirm', null); setAuditReadOverride('ask', null)
  clearWholeVerdicts(); clearCardFull(); resetToldRefusals()
})
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** Each scenario: what it does to one card for session `sid`, the switch on or off; returns the card and the call answers. */
const SCENARIOS: Array<{ name: string; ms: number; run: (sid: string) => Promise<{ t: OrgThread; answers: unknown[] }> }> = [
  {
    name: 'a gap and an ask told together in the call\'s answer',
    ms: 10_000,
    run: async (sid) => {
      gapRead = missing(GAP1); askMs = 0
      const t = card(`GR-1 fix. ${ASKS}`)
      return { t, answers: [await opCardRead({ taskId: TASK, by, sessionId: sid, before: undefined, after: t, door: 'thread_update' })] }
    },
  },
  {
    name: 'the ask slower than the answer rides alone, then a later write has a new gap (review probe B)',
    ms: 10_000,
    run: async (sid) => {
      gapRead = missing(GAP1); askMs = 300
      const t1 = card(`GR-1 fix. ${ASKS}`)
      const a1 = await opCardRead({ taskId: TASK, by, sessionId: sid, before: undefined, after: t1, door: 'thread_update' })
      // Every read and telling the call started is in the settled set by the time it answers.
      await cardFullSettled()
      gapRead = missing(GAP2)
      const t2 = { ...t1, reply: `GR-1 moves the drip line to 6 am. The GH-9 heater is in. ${ASKS}` }
      const a2 = await opCardRead({ taskId: TASK, by, sessionId: sid, before: t1, after: t2, door: 'thread_update' })
      return { t: t2, answers: [a1, a2] }
    },
  },
  {
    name: 'both past the answer\'s deadline, the ask after the gap (review probe A)',
    ms: 20_000,
    run: async (sid) => {
      gapRead = missing(GAP1, ANSWER_READ_MS + 200); askMs = ANSWER_READ_MS + 1_000
      const t = card(`GR-1 fix. ${ASKS}`)
      const a = await opCardRead({ taskId: TASK, by, sessionId: sid, before: undefined, after: t, door: 'thread_update' })
      return { t, answers: [a] }
    },
  },
  {
    name: 'a gap arriving while an ask rides',
    ms: 20_000,
    run: async (sid) => {
      gapRead = { answer: 'Cannot place: nothing\nWHOLE', ms: 0 }; askMs = 300
      const t1 = card(ASKS)
      const a1 = await opCardRead({ taskId: TASK, by, sessionId: sid, before: undefined, after: t1, door: 'thread_update' })
      // Every read and telling the call started is in the settled set by the time it answers.
      await cardFullSettled()
      gapRead = missing(GAP2, ANSWER_READ_MS + 200)
      const t2 = { ...t1, reply: `The GH-9 heater is in. ${ASKS}` }
      const a2 = await opCardRead({ taskId: TASK, by, sessionId: sid, before: t1, after: t2, door: 'thread_update' })
      return { t: t2, answers: [a1, a2] }
    },
  },
  {
    name: 'a card line read after the turn, the ask with the gap',
    ms: 10_000,
    run: async (sid) => {
      gapRead = missing(GAP1); askMs = 0
      const t = card(`GR-1 fix. ${ASKS}`)
      const r = await readAnswered({ taskId: TASK, sessionId: sid, before: undefined, after: t, door: 'card_line' })
      return { t, answers: [r] }
    },
  },
]

describe('the ask read changes nothing the gap telling reads or writes', () => {
  for (const s of SCENARIOS) {
    it(s.name, async () => {
      const seen: Record<string, Awaited<ReturnType<typeof after>> & { answers: unknown[] }> = {}
      for (const on of [false, true]) {
        askOn = on
        clearWholeVerdicts(); clearCardFull(); resetToldRefusals()
        stubs()
        const sid = `nursery-${s.name.length}-${on ? 'on' : 'off'}`
        const { t, answers } = await s.run(sid)
        seen[on ? 'on' : 'off'] = { ...(await after(sid, t)), answers }
      }
      // The gap telling's own state: the same, the switch on or off.
      expect(seen.on!.gap).toEqual(seen.off!.gap)
      expect(seen.off!.ask).toBeNull()
      // The ask reached the writer too, under its own key or in a call's answer, never in place of the gap's.
      const askNoteText = askNote('', WHAT, false, 'INPUT').slice(4, 70)
      const inAnswer = JSON.stringify(seen.on!.answers).includes(askNoteText)
      expect(inAnswer || (seen.on!.ask ?? '').includes(askNoteText), 'the ask reached the session').toBe(true)
      expect(seen.on!.gap.riding ?? '').not.toContain(askNoteText)
    }, s.ms)
  }

  it('the review\'s probe A: both tellings ride, each under its own key, and the gap is counted once', async () => {
    askOn = true
    stubs()
    gapRead = missing(GAP1, ANSWER_READ_MS + 200); askMs = ANSWER_READ_MS + 1_000
    const t = card(`GR-1 fix. ${ASKS}`)
    const SID = 'nursery-probe-a'
    expect(await opCardRead({ taskId: TASK, by, sessionId: SID, before: undefined, after: t, door: 'thread_update' })).toEqual({})
    const s = await after(SID, t)
    expect(s.gap.riding).toContain(fullNote('<thread>', GAP1).slice(0, 60))
    expect(s.ask).toContain(askNote('<thread>', WHAT, false, 'INPUT').slice(0, 60))
    expect(s.gap.told).toMatchObject({ count: 1, gaps: [GAP1] })
  }, 20_000)
})
