/**
 * A card that asks him says so (experiment threads_ask_is_needs, src/core/org/card-full.ts readAnswered; 2026-12-06):
 * a card written as a result whose own words ask him for something its work waits on is found by the ask read
 * (src/core/org/card-ask.ts), made beside the gap read, and its writer is told the two ways out before its turn ends. On a real server, nothing called by hand: he types through
 * the phone's send route, the CLI takes the line, the turn ends with the runner's event and its card line.
 *
 *   1. a card line written answered, asking him for a code the work waits on (words the word rule does not catch):
 *      written as given, and what it asks rides the session's next message with the two ways out;
 *   2. thread_update with such words: its own answer carries the telling;
 *   3. the switch off: a new card line of the same kind gets the same gap read, no ask read is made, nothing is told.
 * The fast model is stubbed through the thread check's read seams (`whole`, `confirm`, `ask`). In each, the gap read
 * is the one it is with the switch off (no ask question in it).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-ask-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { askIsNeedsOn, askNote, cardFullSettled } from '../../src/core/org/card-full.js'
import { FULL_ANSWERED_RULES } from '../../src/core/org/card-full-rules.js'
import { ASK_RULES } from '../../src/core/org/card-ask.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { cardOf, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ca5e1'
const ASKS = 'The card reader is set up, but its first sign-in sent a code to your phone. Send me that code and I finish the setup.'
const HEATER = 'The greenhouse heater is in; it holds 12 degrees until you send me the night setting you want, 12 or 15.'
const CODE = 'the sign-in code sent to his phone'
const SETTING = 'the night setting of the heater, 12 or 15 degrees'
/** What the gap read and the ask read read, in order. */
const firstReads: string[] = []
const askReads: string[] = []
/** A read takes the model a moment, so it answers after the turn end's own writes are done, as a real one does. */
const MODEL_MS = 500
const modelTime = () => new Promise((r) => setTimeout(r, MODEL_MS))
const ON = { threads_kept_by_walnut: true, threads_card_full: true, threads_ask_is_needs: true }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery card reader', project: 'Bakery' })
  await setTag(true, ON)
  setAuditReadOverride('whole', async (input) => { firstReads.push(input); await modelTime(); return 'Cannot place: nothing\nWHOLE' })
  setAuditReadOverride('ask', async (input) => {
    expect(input.startsWith(ASK_RULES)).toBe(true)
    askReads.push(input)
    await modelTime()
    const card = /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
    return /heater/.test(card) ? `ASKS: DECISION: ${SETTING}` : /phone/.test(card) ? `ASKS: INPUT: ${CODE}` : 'NO_ASK'
  })
  setAuditReadOverride('confirm', async () => 'NEEDED: OTHER')
}, 40_000)

afterAll(async () => { setAuditReadOverride('whole', null); setAuditReadOverride('confirm', null); setAuditReadOverride('ask', null); await stopFlow() })

const op = async (name: string, args: Record<string, unknown>) => {
  const r = await executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.stringify(r)
}

describe('a card written as a result that asks him: its writer is told', () => {
  let id = ''

  it('a card line: written as given, and what it asks rides his next message with the two ways out', async () => {
    await say('Is the card reader ready?')
    const rows = await cliTakes()
    id = await cardOf(rows[0])
    await questionAfter(await turnEnds(rows, [
      ASKS,
      '',
      `<walnut-card thread="${id}" state="answered" title="Card reader"/>`,
    ].join('\n')))
    await cardFullSettled()
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)!
    expect(t).toMatchObject({ state: 'answered', reply: ASKS })
    // One gap read with the answered rules alone, one ask read of the card.
    expect(firstReads.at(-1)).toContain(FULL_ANSWERED_RULES)
    expect(firstReads.at(-1)).not.toContain(ASK_RULES)
    expect(askReads).toHaveLength(1)
    expect(askReads[0]).toContain(ASKS)
    expect(ridingKeys(SID)).toContain(`card-line:${id}:asks`)
    await say('What do you need from me?')
    const next = await cliTakes()
    expect(next[0].message).toContain(askNote(id, CODE, t.replyIs === 'reply', 'INPUT'))
    await turnEnds(next, 'Looking.')
  }, 90_000)

  it('thread_update with such words: its own answer carries the telling', async () => {
    const answer = await op('thread_update', { id, reply: HEATER, state: 'answered' })
    expect(answer).toContain(askNote(id, SETTING).replace(/"/g, '\\"'))
    expect(askReads).toHaveLength(2)
  }, 60_000)

  it('the switch off: a new card line of the same kind gets the same gap read, no ask read, nothing told', async () => {
    await setTag(true, { ...ON, threads_ask_is_needs: false })
    await vi.waitFor(async () => { expect(await askIsNeedsOn()).toBe(false) }, { timeout: 5000 })
    const reads = firstReads.length
    await say('And the greenhouse heater?')
    const rows = await cliTakes()
    const other = await cardOf(rows[0])
    expect(other).not.toBe(id)
    await questionAfter(await turnEnds(rows, [HEATER, '', `<walnut-card thread="${other}" state="answered" title="Greenhouse heater"/>`].join('\n')))
    await cardFullSettled()
    expect((await readThreads(flow.taskId)).threads.find((x) => x.id === other)).toMatchObject({ state: 'answered', reply: HEATER })
    expect(firstReads.length).toBe(reads + 1)
    expect(firstReads.at(-1)).toContain(FULL_ANSWERED_RULES)
    expect(askReads).toHaveLength(2)
    expect(ridingKeys(SID)).not.toContain(`card-line:${other}:asks`)
  }, 90_000)
})
