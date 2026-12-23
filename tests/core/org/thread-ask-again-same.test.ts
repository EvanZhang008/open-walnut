/**
 * A question with its choices, written on a thread, is on his card with its buttons: no word on whether the thread
 * asked before, and none on another decision, drops it. Only his own question with no answer yet comes first
 * (2026-12-23, src/core/org/thread-return.ts returnLack, thread-supersede.ts refuseOtherOpenAsks, thread-held-ask.ts
 * askWaitsOn).
 *
 * The case, with invented garden data: he picked "Looks right, publish" on a change's card, then wrote "wait, what
 * does this mean?". The session answered and asked the decision again on that card, with its choices and kind. It was
 * refused for the word decision="same", so he read "please decide" with no buttons; the session was told to put it
 * before him, was refused again for the decision another card holds on another change, and then told to only answer
 * him. It wrote its answer a second time to satisfy the last of these.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ask-again'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { otherAsksRefusal } from '../../../src/core/org/thread-supersede.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { heldAskWords } from '../../../src/core/org/thread-held-ask.js'
import type { ThreadPatch } from '../../../src/core/org/threads-model.js'

const NODE = 'garden-7'
const BY = `task:${NODE}` as const
const KIND = { user_kind: 'outward', user_kind_why: 'Once published the neighbours see the change' }
const OPTIONS = [{ label: 'Looks right, publish', recommended: true }, { label: 'Not yet' }]
const AGAIN: ThreadPatch = { state: 'needs', ask: 'Publish the watering change?', reply: '**Publish the watering change?** I recommend it: it runs in the simulator only.', options: OPTIONS, ...KIND }

const open = (title: string, reply: string) => openNodeThread(NODE, { title, text: reply, reply, from: 'node', ...KIND, options: OPTIONS, separate_reason: 'Each is about a change of its own' } as never, BY)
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
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true, withAnswer: true })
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
    expect((await card(other.id)).askAfterAnswer).toBeDefined()
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, OPTIONS[0]!.label)
    await later(); await says(t.id, 'Wait, what does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true, withAnswer: true })
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: [{ label: OPTIONS[0]!.label }, { label: OPTIONS[1]!.label }] })
  })

  it('his question with no answer yet comes first: the decision is kept aside, never refused', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, OPTIONS[0]!.label)
    await later(); await says(t.id, 'Wait, what does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, AGAIN, BY)
    const now = await card(t.id)
    expect(now.state).not.toBe('needs')
    expect(now.askAfterAnswer?.patch.options).toBeDefined()
    expect(heldAskWords(t.id, 'tm-bbbbbbbbbbbb')).toContain('answer him in your chat reply')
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

  it.each([undefined, 'same', 'new'] as const)('decision %s: buttons with his answer, kept aside before it or while he puts it off', async (decision) => {
    const again = { ...AGAIN, ...(decision ? { decision } : {}), since_you_wrote: 'Looking into what the pipe means now' }
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, 'What does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, again, BY)
    expect((await card(t.id)).state).not.toBe('needs')
    await later(); await says(t.id, 'Let me think about it')
    await later(); await patchThread(NODE, t.id, again, BY, undefined, { author: true, withAnswer: true })
    expect((await card(t.id)).state).not.toBe('needs')
    await later(); await says(t.id, 'And does it use more water than before?')
    await later(); await patchThread(NODE, t.id, again, BY, undefined, { author: true, withAnswer: true })
    expect(await card(t.id)).toMatchObject({ state: 'needs', options: [{ label: OPTIONS[0]!.label }, { label: OPTIONS[1]!.label }] })
  })

  it('new choices kept aside behind his question come back without the old one', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await patchThread(NODE, t.id, AGAIN, BY)
    await later(); await says(t.id, 'What does watering through the pipe mean? Is it the real pipe?')
    await later(); await patchThread(NODE, t.id, { state: 'needs', reply: '**Which bed gets the new hose first?** I recommend the roses: they dry out first. Once you pick, I fit the hose there today.', options: [{ label: 'Roses', recommended: true }, { label: 'Herbs' }], since_you_wrote: 'Looking into what the pipe means now', ...KIND }, BY)
    const held = (await card(t.id)).askAfterAnswer
    expect(held?.patch.options).toMatchObject([{ label: 'Roses' }, { label: 'Herbs' }])
    expect(held?.patch.ask ?? '').not.toContain('watering')
  })

  it('a "Not yet" button he pressed is his answer, never words that put it off', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    await later(); await says(t.id, OPTIONS[1]!.label)
    await later(); await patchThread(NODE, t.id, AGAIN, BY, undefined, { author: true, withAnswer: true })
    expect((await card(t.id)).state).toBe('needs')
  })

  it('a question given only in its words has an id of its own once its choices are others', async () => {
    const t = await open('Publish the watering change?', 'Publish the watering change? I recommend it: it runs in the simulator only.')
    const first = (await card(t.id)).askId
    expect(first).toBeTruthy()
    await later(); await patchThread(NODE, t.id, { state: 'needs', reply: '**Which bed gets the new hose first?** I recommend the roses: they dry out first. Once you pick, I fit the hose there today.', options: [{ label: 'Roses', recommended: true }, { label: 'Herbs' }], ...KIND }, BY)
    expect((await card(t.id)).askId).not.toBe(first)
  })

  it('two code reviews are two decisions, whatever words they share; the same question on the same one is one', () => {
    const options = OPTIONS.map((o) => o.label)
    const pruning = { id: 'th-aaaaaaaaaaaa', kind: 'thread' as const, title: 'Code review waits for you', asks: { ask: 'Is the code review for the pruning schedule ready to publish?', options, about: 'https://example.com/reviews/101' } }
    expect(otherAsksRefusal([pruning], {}, { ask: 'Is the code review for the greenhouse night alarm ready to publish?', options })).toBeNull()
    expect(otherAsksRefusal([pruning], {}, { ask: pruning.asks.ask, options, about: 'https://example.com/reviews/102' })).toBeNull()
    expect(otherAsksRefusal([pruning], {}, { ask: pruning.asks.ask, options, about: 'https://example.com/reviews/101' })).toContain(pruning.id)
    // Two ids that link one plan are two reviews.
    const plan = 'https://example.com/plan'
    expect(otherAsksRefusal([{ ...pruning, asks: { ...pruning.asks, about: `CR-101 ${plan}` } }], {}, { ask: pruning.asks.ask, options, about: `CR-202 ${plan}` })).toBeNull()
  })

  it('a second card asking the same decision is still refused; one asking another is not', async () => {
    const other = await open('Publish the pruning change?', 'Publish the pruning change? I recommend it: it only renames two beds.')
    await later(); await says(other.id, 'What does the pruning change do to the old beds?')
    const fresh = await openNodeThread(NODE, { title: 'Pruning, in short', text: 'It renames two beds.', reply: 'It renames two beds.', from: 'node', state: 'answered' } as never, BY)
    await expect(patchThread(NODE, fresh.id, { ...AGAIN, ask: 'Publish the pruning change?' }, BY)).rejects.toMatchObject({ code: 'other_open_asks' })
    await patchThread(NODE, fresh.id, AGAIN, BY)
    expect((await card(fresh.id)).state).toBe('needs')
  })
})
