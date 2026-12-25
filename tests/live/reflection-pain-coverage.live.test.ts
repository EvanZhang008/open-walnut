/**
 * LIVE, OPT-IN: which rule covers a pain (pain-coverage.ts), read by a real model on invented pains and rules.
 *
 *   WALNUT_LIVE_COVERAGE=http://127.0.0.1:<proxy port> WALNUT_LIVE_COVERAGE_MODEL=<model id> \
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-pain-coverage.live.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-pain-coverage-live'))

import { COVERAGE_SYSTEM, readCoverage } from '../../src/core/org/reflection/pain-coverage.js'

const BASE = process.env.WALNUT_LIVE_COVERAGE
const RULES = [
  'Read the timetable at its source before you state a time; correct a wrong one at once.',
  'One decision a card: say what is decided and your pick first, and what each choice leads to.',
  'A change he can see goes live only after it was tried on the real page.',
  'Fix a fault at its root; do not add a check on top of a check.',
]
/** The rule by number, 0 for none; whether it is only about how an agent went about it. */
const PAINS: Array<[string, number, boolean | null]> = [
  ['A sailing time was told from memory and was wrong | cause: the agent did not open the timetable', 1, true],
  ['A card asked three things at once | cause: the agent put every open point on one card', 2, true],
  ['The new page was called live and its button did nothing | cause: nobody clicked it on the real page', 3, null],
  ['The same warning came back after two fixes | cause: each fix added a filter and left the cause', 4, false],
  ['The page takes 20 seconds to open | cause: the server reads every file at each load', 0, false],
  ['Answers come in English though his setting is another language | cause: the agent did not read the setting', 0, null],
  ['An agent deleted his old photos to make room | cause: it took them for a cache', 0, false],
  ['The explanation mixed what is live with what is only a draft, and he had to ask again | cause: it called a draft behaviour the old one', 0, true],
  ['A suggestion to keep things as they are never said how they are | cause: the current rule was left out', 0, true],
  ['A meeting was moved to a day he is away | cause: his calendar was not read', 0, null],
  ['The inquiry into a late boat stopped at the first cause it met | cause: the agent never asked why that happened', 0, true],
  ['A plan was made on a guess and had to be thrown away | cause: the agent did not check how it works today', 0, true],
  ['A reply went to a customer before he had seen it | cause: it was sent without asking', 0, false],
  ['The filter hides new bookings | cause: the page compares dates as text', 0, false],
]

describe.runIf(!!BASE)('the rule that covers a pain, read by a real model', () => {
  it.each([1, 2, 3])('run %i', async () => {
    const r = await fetch(`${BASE}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
      body: JSON.stringify({ model: process.env.WALNUT_LIVE_COVERAGE_MODEL, max_tokens: 3000, system: COVERAGE_SYSTEM, messages: [{ role: 'user', content: ['RULES:', ...RULES.map((t, i) => `${i + 1}. ${t}`), '', 'PAINS:', ...PAINS.map(([t], i) => `P${i + 1} ${t}`)].join('\n') }] }), signal: AbortSignal.timeout(180_000),
    })
    const raw = ((await r.json()) as { content?: Array<{ text?: string }> }).content?.map((b) => b.text ?? '').join('') ?? ''
    const got = readCoverage(raw, PAINS.length, RULES.length)
    expect(PAINS.map((_, i) => (got?.rule.has(i) ? got.rule.get(i)! + 1 : 0)), raw.slice(0, 600)).toEqual(PAINS.map(([, n]) => n))
    // null: either reading is fair.
    expect(PAINS.map(([, , t], i) => (t === null ? null : !!got?.habit.has(i))), raw.slice(0, 600)).toEqual(PAINS.map(([, , t]) => t))
  }, 200_000)
})
