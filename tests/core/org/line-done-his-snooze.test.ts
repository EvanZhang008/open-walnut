/**
 * A card he put aside is closed by no done line of the agent (src/core/sessions/status-thread-line.ts linePatch): his Snooze ends
 * at its time, by something new to read or choose, or by him (2026-12-28: `state="done" needs="nothing"` closed it, and it never
 * came back). The agent is told until when it is aside. Its back at that time: tests/e2e/thread-snooze-wake.test.ts.
 * Invented garden data in a temp home, on both stores.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-done-snooze'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
import { writeUntil } from '../../../src/core/org/reply-card-until.js'
import { backToHim } from '../../../src/core/org/thread-back-to-him.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { snoozedNow } from '../../../src/core/org/thread-view.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const DONE = 'state="done" needs="nothing" latest="Shed: swept"'

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  const card = async (id: string) => (await readThreads(N)).threads.find((t) => t.id === id) as unknown as Raw
  const replies = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[])
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); _resetThreadsBackendForTesting(onDb)
  })
  /** His question, its answer acknowledged, and the card put aside for three hours by `by` (none: not at all). */
  async function aside(by?: 'human' | typeof BY): Promise<string> {
    const id = (await fileThreadMessage(N, { text: 'How is the shed? close it please', via: 'chat', at: ago(30) } as never)).thread.id
    await patchThread(N, id, { state: 'answered', reply: 'It is dry.' } as never, BY, undefined, { author: true })
    const m = (await card(id)).messages[0]
    await patchThread(N, id, { ack_replies: m.replies.map((r: Raw) => ({ req: m.req, name: r.name })) } as never, 'human')
    if (by) await patchThread(N, id, { snooze: '3h' } as never, by)
    return id
  }
  const line = async (id: string, attrs: string, words = '') => {
    const reply = `${words ? `<walnut-card open="${id}"/>\n${words}\n` : ''}<walnut-card thread="${id}" ${attrs}/>`, now = new Date().toISOString()
    const res = await applyReplyCards({ task: { id: N, title: 'Garden', threads_on: true } as never, sessionId: `sid-${id}`, reply, replies: [reply], endedAt: now, turn: { after: ago(6), upTo: now } as never })
    return [...res.refused, ...res.notes].map((r) => (typeof r === 'string' ? r : (r as Raw).reason ?? '')).join('\n')
  }

  it.each([['with no words', ''], ['with words for nobody to read', 'It is swept, as you picked.']])('done %s: open still, aside until his time, and the agent is told', async (_how, words) => {
    const id = await aside('human'), until = (await card(id)).snoozed.until
    const told = await line(id, DONE, words), t = await card(id)
    expect([!!t.closed, t.snoozed?.until, t.snoozed?.by, snoozedNow(t as never)]).toEqual([false, until, 'human', true])
    expect(snoozedNow(t as never, Date.parse(until) + 1)).toBe(false)
    if (words) expect(replies(t).filter((r) => r.text === words).map((r) => r.acted?.how)).toEqual(['done'])
    expect(told).toContain(`He put this card aside himself until ${until}`)
    // At his time the answer he had read is what comes back, not the words written for nobody.
    const back = await backToHim(N, t as never, t.snoozed.at) as unknown as Raw
    expect(replies(back).filter((r) => !r.acted).map((r) => r.text)).toEqual(['It is dry.'])
  })

  // A note is told once by its key (reply-card-told.ts).
  it('he snoozes it again: a note of its own tells the agent the new time', async () => {
    const id = await aside('human')
    const key = async () => (await writeUntil(N, [{ thread: id, state: 'done' }] as never, new Set([id]), { threads: [] } as never, undefined)).map((r) => r.key)
    const first = await key(), again = await key()
    await patchThread(N, id, { snooze: '2d' } as never, 'human')
    expect([first.length, again, (await key()).length, (await key())[0] === first[0]]).toEqual([1, first, 1, false])
  })

  it('with only words for nobody on it, his Unsnooze still brings the newest of them back', async () => {
    const id = (await fileThreadMessage(N, { text: 'Sweep the shed', via: 'chat', at: ago(30) } as never)).thread.id
    await patchThread(N, id, { snooze: '3h' } as never, 'human'); await line(id, DONE, 'It is swept, as you asked.')
    expect(replies(await card(id)).map((r) => r.acted?.how)).toEqual(['done'])
    await patchThread(N, id, { snooze: '' } as never, 'human')
    const back = await backToHim(N, await card(id) as never) as unknown as Raw
    expect(replies(back).filter((r) => !r.acted).map((r) => r.text)).toEqual(['It is swept, as you asked.'])
  })

  it('a card the agent opened itself, put aside by him: the same', async () => {
    const id = (await openNodeThread(N, { title: 'Hedge', text: 'The hedge is cut.', reply: 'The hedge is cut.', from: 'node', state: 'answered' } as never, BY)).id
    await patchThread(N, id, { snooze: '3h' } as never, 'human')
    await line(id, DONE)
    expect([!!(await card(id)).closed, snoozedNow(await card(id) as never)]).toEqual([false, true])
  })

  it('an answer with something new ends his Snooze, as ever', async () => {
    const id = await aside('human')
    await line(id, 'state="done" latest="Gate"', 'The gate is stuck again.')
    expect([!!(await card(id)).closed, (await card(id)).snoozed]).toEqual([false, undefined])
  })

  it.each([['his words asking for it', 'human', 'state="done" words="close it please" latest="Closed"'], ['on a card the agent put aside', BY, DONE], ['on a card nobody put aside', undefined, DONE]] as const)('closes as ever: %s', async (_how, by, attrs) => {
    const id = await aside(by), told = await line(id, attrs)
    expect((await card(id)).closed).toBeTruthy()
    expect(told).not.toContain('aside himself')
  })
})
