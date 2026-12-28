/**
 * A question with its choices, written on a thread, is on his card with its buttons: no word on whether the thread
 * asked before, and none on another decision, drops it, his own words with no answer yet included: they stay "No reply
 * yet" and the receipt says so (2026-12-27, src/core/org/thread-return.ts passedOver).
 *
 * The case, with invented garden data: a choice was picked on a change's card, then a question about its meaning was
 * written there. The session answered and asked the decision again on that card, with its choices and kind. It was
 * refused for the word decision="same", so the card asked for a decision with no buttons; the session was told to put
 * it before him, was refused again for the decision another card holds on another change, and then told to only answer
 * him. It wrote its answer a second time to satisfy the last of these.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ask-again'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { unansweredOf, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import type { ThreadPatch } from '../../../src/core/org/threads-model.js'

const NODE = 'garden-7'
const BY = `task:${NODE}` as const
const KIND = { user_kind: 'outward', user_kind_why: 'Once published the neighbours see the change' }
const OPTIONS = [{ label: 'Looks right, publish', recommended: true }, { label: 'Not yet' }]
const AGAIN: ThreadPatch = { state: 'needs', ask: 'Publish the watering change?', reply: '**Publish the watering change?** I recommend it: it runs in the simulator only.', options: OPTIONS, ...KIND }

const open = (title: string, reply: string) => openNodeThread(NODE, { title, text: reply, reply, from: 'node', ...KIND, options: OPTIONS } as never, BY)
const says = (threadId: string, text: string) => fileThreadMessage(NODE, { text, via: 'follow-up', threadId, at: new Date().toISOString() })
const card = async (id: string) => (await readThreads(NODE)).threads.find((t) => t.id === id)!
/** The next write is stamped later than the last: resolves once the clock shows a new millisecond. */
const later = async () => { const at = Date.now(); while (Date.now() === at) await new Promise(setImmediate) }

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); setAnswerBeforeAsk(true); setThreadsPopUp(true) })
afterEach(() => { setAnswerBeforeAsk(false); setThreadsPopUp(false) })
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a decision asked again on its own card', () => {
  it('with his pick and no question since, it is before him with its choices, though the write names no decision', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    const first = (await card(t.id)).askId
    expect(first).toBeTruthy()
    await later(); await says(t.id, OPTIONS[0]!.label)
    expect((await card(t.id)).state).not.toBe('needs')
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true })
    const now = await card(t.id)
    expect(now.state).toBe('needs')
    expect(now.options?.map((o) => o.label)).toEqual(OPTIONS.map((o) => o.label))
    // Asked again it is a decision with an id of its own: what followed the old one is not told it is the same.
    expect(now.askId).toBeTruthy()
    expect(now.askId).not.toBe(first)
  })

  it('his question answered in the same message: before him with its choices, whatever another card of the task holds', async () => {
    const other = await open('Publish the pruning change?', 'Publish the pruning change? I recommend it: it only renames two beds.')
    await later(); await says(other.id, 'What does the pruning change do to the old beds?')
    expect((await card(other.id)).state).not.toBe('needs')
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, OPTIONS[0]!.label)
    await later(); await says(t.id, 'Wait, what does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true })
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: [{ label: OPTIONS[0]!.label }, { label: OPTIONS[1]!.label }] })
  })

  it('his question with no answer yet: the decision goes up, his words still wait for an answer, and the receipt says so', async () => {
    await fs.mkdir(WALNUT_HOME, { recursive: true }); await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); const his = await says(t.id, 'What does watering through the pipe mean?')
    const waits = async () => unansweredOf((await card(t.id)) as unknown as Status5Thread)
    const again = async (door: object, ask = AGAIN) => { const toFix: string[] = []; await later(); await patchThread(NODE, t.id, ask, BY, undefined, { author: true, placesOut: toFix, ...door }); return toFix.join(' ') }
    expect(await again({})).toContain(`${t.id}: your question is up, and he still waits for an answer to "What does watering through the pipe mean?" (${his.message.id})`)
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: OPTIONS.map((o) => ({ label: o.label })) })
    expect(await waits()).toEqual([his.message.id])
    await later(); await patchThread(NODE, t.id, { state: 'answered', reply: 'It is the pipe of the simulator.' }, BY)
    expect(await waits()).toEqual([])
    expect(await again({})).not.toContain('waits for an answer')
  })

  it('another question while one waits takes its place: one set of buttons, an id of its own', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    const first = (await card(t.id)).askId
    expect(first).toBeTruthy()
    await later(); await patchThread(NODE, t.id, { ...AGAIN, ask: 'Which bed gets the new hose first?', reply: '**Which bed gets the new hose first?** I recommend the roses: they dry out first. Once you pick, I fit the hose there today.', options: [{ label: 'Roses', recommended: true }, { label: 'Herbs' }] }, BY)
    const now = await card(t.id)
    expect(now.options?.map((o) => o.label)).toEqual(['Roses', 'Herbs'])
    // His press on the first, still on a stale view, is never read as an answer to the second.
    expect(now.askId).not.toBe(first)
  })

  it('new choices with no question of their own never stand under the old question', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await patchThread(NODE, t.id, AGAIN, BY)
    await later(); await patchThread(NODE, t.id, { state: 'needs', reply: '**Which bed gets the new hose first?** I recommend the roses: they dry out first. Once you pick, I fit the hose there today.', options: [{ label: 'Roses', recommended: true }, { label: 'Herbs' }], ...KIND }, BY)
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: [{ label: 'Roses' }, { label: 'Herbs' }] })
    expect((await card(t.id)).ask ?? '').not.toContain('watering')
  })

  it.each([undefined, 'same', 'new'] as const)('decision %s: buttons on this card', async (decision) => {
    const again = { ...AGAIN, ...(decision ? { decision } : {}), since_you_wrote: 'Looking into what the pipe means now' }
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, 'What does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, again, BY, undefined, { author: true })
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: [{ label: OPTIONS[0]!.label }, { label: OPTIONS[1]!.label }] })
    expect((await readThreads(NODE)).threads).toHaveLength(1)
  })

  it('a "Not yet" button he pressed is his answer, never words that put it off', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, OPTIONS[1]!.label)
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true })
    expect((await card(t.id)).state).toBe('needs')
  })

  it('a question given only in its words has an id of its own once its choices are others', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    const first = (await card(t.id)).askId
    expect(first).toBeTruthy()
    await later(); await patchThread(NODE, t.id, { state: 'needs', reply: '**Which bed gets the new hose first?** I recommend the roses: they dry out first. Once you pick, I fit the hose there today.', options: [{ label: 'Roses', recommended: true }, { label: 'Herbs' }], ...KIND }, BY)
    expect((await card(t.id)).askId).not.toBe(first)
  })

  it('his typed question on the card has no answer: the same decision on another card goes up, and his words still wait on the first', async () => {
    const ASK = 'Publish the watering change?', REPLY = 'Publish the watering change? I recommend it: it runs in the simulator only.'
    const t = await open(ASK, REPLY)
    await later(); const his = await says(t.id, 'What does watering through the pipe mean? Is it the real pipe?')
    await later(); expect((await open(ASK, REPLY)).state).toBe('needs')
    expect(unansweredOf((await card(t.id)) as unknown as Status5Thread)).toEqual([his.message.id])
  })

  it('a second card asking the same decision goes up beside the first', async () => {
    await open('Publish the pruning change?', 'Publish the pruning change? I recommend it: it only renames two beds.')
    const fresh = await openNodeThread(NODE, { title: 'Pruning, in short', text: 'It renames two beds.', reply: 'It renames two beds.', from: 'node', state: 'answered' } as never, BY)
    await patchThread(NODE, fresh.id, { ...AGAIN, ask: 'Publish the pruning change?' }, BY)
    expect((await card(fresh.id)).state).toBe('needs')
  })
})
