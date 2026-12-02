/**
 * An answered card he reads says what each thing it names is (src/core/org/card-full.ts, experiment
 * threads_card_full; 2026-12-01: a card's summary said "2 still wait for approval" and he asked
 * "what 2?"). On a real server, nothing called by hand: he types through the phone's send route,
 * the CLI takes the line, the turn ends with the runner's event and its card line.
 *
 *   1. a card line whose summary only counts ("2 are left") is written and his view shows it; read
 *      after the turn's end, what it leaves unsaid rides to the session, and his next message carries it;
 *   2. rewritten in full with thread_update: read whole, nothing is told, and the op does not ask to cut it;
 *   3. thread_update with thin words again: its own answer says what is unsaid (the second telling;
 *      after it the card goes quiet);
 *   4. a whole summary of about 800 characters gets no "long, cut it" hint while the switch is on (the
 *      telling asks for up to 2,000), and today's hint, byte for byte, with it off.
 * The fast model is stubbed through the thread check's read seam.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-full-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { cardFullOn, cardFullSettled, fullNote } from '../../src/core/org/card-full.js'
import { longTextHint } from '../../src/core/org/ask-clarity.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000cf011'
const THIN = '11 changes merged today; 2 are left.'
const FULL = '11 changes merged today. 2 are left, both waiting for Priya Nair (the garden app team\'s lead): 1. `garden-412` makes the build package the plugin; 2. `garden-415` limits two function roles to their own function.'
const MISSING = 'which 2 are left and what each is'
/** What the model read, card by card. */
const read: string[] = []

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden app reviews', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_card_full: true })
  setAuditReadOverride('whole', async (input) => {
    const card = /<<[0-9a-f]+>> card\n([\s\S]*)\n<<[0-9a-f]+>> end/.exec(input)?.[1] ?? ''
    read.push(card)
    // A read with no verdict (as a timeout gives): the op's own length hint is all that could answer.
    if (/orchard/.test(card)) return 'no verdict'
    return /2 are left/.test(card) && !/garden-412/.test(card) ? `Cannot place: the 2\nMISSING: ${MISSING}` : 'Cannot place: nothing\nWHOLE'
  })
}, 40_000)

afterAll(async () => { setAuditReadOverride('whole', null); await stopFlow() })

const op = async (name: string, args: Record<string, unknown>) => {
  const r = await executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.stringify(r)
}

describe('an answered card that only counts is written, and its session is told what it leaves unsaid', () => {
  let id = ''

  it('a card line: written as given, shown to him, and what it leaves unsaid rides his next message', async () => {
    await say('Are all the reviews out? What is left?')
    const rows = await cliTakes()
    id = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, [
      'Most are merged.',
      '',
      `<walnut-card thread="${id}" state="answered" title="Reviews left" summary="${THIN}"/>`,
    ].join('\n')))
    await cardFullSettled()
    // Written as given: a stale card is worse than a thin one.
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)!
    expect(t.state).toBe('answered')
    expect(t.reply).toBe(THIN)
    // His view shows it.
    const view = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json() as { threads: Array<{ id: string; reply?: string; shown?: boolean }> }
    expect(view.threads.find((x) => x.id === id)).toMatchObject({ reply: THIN, shown: true })
    // Read once, on what his card shows.
    expect(read.filter((c) => c.includes(THIN))).toHaveLength(1)
    expect(read[read.length - 1]).toBe(`Title: Reviews left\nSummary:\n${THIN}`)
    // Told: it rides to the session, and his next message carries it.
    expect(ridingKeys(SID)).toContain(`card-line:${id}:thin`)
    await say('Thanks, which ones?')
    const next = await cliTakes()
    expect(next[0].message).toContain(fullNote(id, MISSING))
    expect(ridingKeys(SID)).not.toContain(`card-line:${id}:thin`)
    await turnEnds(next, 'Looking.')
  }, 90_000)

  it('rewritten in full: read whole, nothing is told, and the op does not ask to cut it short', async () => {
    const before = read.length
    const answer = await op('thread_update', { id, reply: FULL, state: 'answered' })
    expect(read.length).toBe(before + 1)
    expect(read[read.length - 1]).toContain('garden-412')
    expect(answer).not.toContain('leaves unsaid')
    expect(answer).not.toContain('long for the user to read')
    expect((await readThreads(flow.taskId)).threads.find((x) => x.id === id)?.reply).toBe(FULL)
    expect(ridingKeys(SID).filter((k) => k.includes(':thin'))).toEqual([])
  }, 60_000)

  it('thread_update with thin words: its own answer says what the card leaves unsaid', async () => {
    const answer = await op('thread_update', { id, reply: `${THIN} Both pass their checks.`, state: 'answered' })
    expect(answer).toContain(fullNote(id, MISSING).replace(/"/g, '\\"'))
  }, 60_000)

  it('a long whole summary: no length hint while the switch is on, today\'s hint with it off', async () => {
    // 2026-12-02: a card rewritten as the telling asked (805 characters) was then told to cut it.
    const LONG = Array.from({ length: 8 }, (_, i) => `${i + 1}. The orchard row ${i + 1} got its winter pruning and a layer of mulch; the two young pear trees there were staked again after the storm.`).join('\n')
    expect(LONG.length).toBeGreaterThan(780)
    expect(LONG.length).toBeLessThan(2_000)
    const hint = longTextHint(LONG)!
    expect(hint).toMatch(/long for the user to read/)
    const on = await op('thread_update', { id, reply: LONG, state: 'answered' })
    expect(on).not.toContain('long for the user to read')
    await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_card_full: false })
    await vi.waitFor(async () => { expect(await cardFullOn()).toBe(false) }, { timeout: 5000 })
    const off = await op('thread_update', { id, reply: `${LONG}\n9. The gate was oiled.`, state: 'answered' })
    expect(off).toContain(JSON.stringify(longTextHint(`${LONG}\n9. The gate was oiled.`)).slice(1, -1))
    await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_card_full: true })
  }, 60_000)
})
