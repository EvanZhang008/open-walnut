/**
 * A card line that asks him (needs="you") with no options= puts a question with no buttons on his card. The agent is told once, with the
 * one call that adds the choices, and that telling asks a step of it: it rides after the status close, never under "nothing here asks you
 * to act". A line that names the question already waiting (decision="same") keeps its stored choices and is told nothing of them.
 * A temp home on both stores; garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-no-options'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { refusal, resetToldRefusals, tellRefusals } from '../../../src/core/org/reply-card-told.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { holdCards } from '../../../src/core/org/reply-card-held.js'
import { askHeldDecisions } from '../../../src/core/org/reply-held-decision.js'
import { readTurnBlocks } from '../../../src/lib/card-turn-blocks.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { LINE_PARTS } from '../../../src/lib/card-line-words.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

type Raw = Record<string, any>
let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000b0e00'
const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const at = (min: number) => vi.setSystemTime(NOW - min * 60_000)
const KIND = 'kind="user_own" why="It is his garden."'
const ASK = 'Which wall gets the trellis?'
const read = async (id: string): Promise<Raw> => (await store.readThreads(NODE)).threads.find((t) => t.id === id) as never
/** What the turn end told of its lines, refused or not. */
const told = (r: { refused?: Array<{ reason: string }>; notes?: Array<{ reason: string }> }) => [...(r.refused ?? []), ...(r.notes ?? [])].map((x) => x.reason).join('\n')

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    closeThreadsDb(); resetHeldCards(); resetToldRefusals(); clearRiding(SID)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
    NODE = `node-no-options-${++n}`
    at(90); id = (await store.fileThreadMessage(NODE, { text: 'Where does the trellis go?', via: 'chat', at: ago(90) })).thread.id
  })
  const turn = (min: number, line: string, writer = NODE) => {
    at(min)
    const reply = `The south wall gets the sun.\n\n${line}`
    return applyReplyCards({ task: { id: writer, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(min), prevEndedAt: ago(min + 15), turn: { after: ago(min + 15), upTo: ago(min) } as never })
  }
  const riding = () => pendingRiding(SID)?.text ?? ''

  it('needs="you" with no options=: told once, with the call that adds them, and that call gives his question its buttons', async () => {
    const first = await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`)
    expect((await read(id)).state).toBe('needs')
    expect(told(first)).toContain(`${id}: your line asked him with no options=, so his decision has no buttons. Add them: ${LINE_PARTS.options.call(id)}.`)
    expect(pendingRiding(SID)?.text).toContain('no options=')
    // The same line again in the next turn: told before, so its next message carries it not again.
    pendingRiding(SID)?.markTold()
    await turn(20, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`)
    expect(pendingRiding(SID)?.text ?? '').not.toContain('no options=')
    // The call it names, as the agent would make it: one question, now with its buttons.
    at(10)
    await store.patchThread(NODE, id, { options: [{ label: 'South wall', recommended: true }, { label: 'East wall' }] } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    const t = await read(id)
    expect([t.state, t.ask, (t.options ?? []).map((o: Raw) => o.label)]).toEqual(['needs', ASK, ['South wall', 'East wall']])
  })

  it('a telling that asks a step rides after the status close, never under "nothing here asks you to act"', async () => {
    await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`)
    const text = pendingRiding(SID)!.text
    expect(text).not.toContain('nothing here asks you to act')
    expect(text.indexOf('no options=')).toBeGreaterThan(text.indexOf('nothing above asks you to act.'))
  })

  it('a decision line with its options, or one naming the question that waits with its choices stored: nothing about options', async () => {
    const asked = await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" options="South wall; East wall" ${KIND} latest="Trellis: which wall"/>`)
    expect(told(asked)).not.toContain('no options=')
    const same = await turn(20, `<walnut-card thread="${id}" needs="you" decision="same" ask="${ASK}" ${KIND} latest="Trellis: still which wall"/>`)
    expect(told(same)).not.toContain('no options=')
    expect(((await read(id)).options ?? []).map((o: Raw) => o.label)).toEqual(['South wall', 'East wall'])
  })

  it('a second, different question with no options on the same card is told too; the same one again is not', async () => {
    await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`)
    pendingRiding(SID)?.markTold()
    await turn(20, `<walnut-card thread="${id}" needs="you" ask="Which paint is it?" ${KIND} latest="Trellis: the paint"/>`)
    expect(riding()).toContain('no options=')
  })

  it('a decision stored before the turn ends, with no options: told at the turn end that finds it up', async () => {
    at(30)
    const reply = `The south wall gets the sun.\n\n<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`
    const cards = readTurnBlocks([reply], cardReadNow()).reads.flatMap((r) => r.cards)
    holdCards(SID, cards, Date.now())
    await askHeldDecisions({ sid: SID, reply, waits: { taskId: NODE, cards, prevEndedAt: ago(45) } as never })
    expect((await read(id)).ask).toBe(ASK)
    await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`)
    expect(riding()).toContain(`${id}: your line asked him with no options=`)
  })

  it('a card another task holds, asked by a line with no options: told', async () => {
    const writer = `${NODE}-helper`
    await turn(30, `<walnut-card thread="${id}" needs="you" ask="${ASK}" ${KIND} latest="Trellis: which wall"/>`, writer)
    expect((await read(id)).ask).toBe(ASK)
    expect(riding()).toContain(`${id}: your line asked him with no options=`)
  })

  it('his words that ended no decision, and words kept on no card: told after the close; a harmless part stays above it', async () => {
    const card = { thread: id, state: 'needs', ask: ASK } as never
    await tellRefusals({ taskId: NODE, sessionId: SID, turnEnd: ago(30), refusals: [
      refusal.part(id, [{ thread: id, error: `${id}: "colour" is no attribute of a card line`, part: 'stray' }]),
      refusal.words(card, 'no message of his says that: quote one message of his, exactly'),
      refusal.said({ thread: id, what: 'answers', code: 'nothing', text: `${id}: these words are not kept on the card: his message there came after them. Say them again if they answer it.` } as never),
    ] })
    const text = riding(), close = text.indexOf('nothing above asks you to act.')
    expect(close).toBeGreaterThan(text.indexOf('"colour" is no attribute'))
    expect(text.indexOf('ended no decision')).toBeGreaterThan(close)
    expect(text.indexOf('these words are not kept on the card')).toBeGreaterThan(close)
  })
})
