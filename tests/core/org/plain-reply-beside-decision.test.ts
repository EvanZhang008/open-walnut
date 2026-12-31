/**
 * A reply with no state on a card whose decision waits is one more message for him to read; the decision keeps its
 * explanation, its question and its choices (src/core/org/thread-covered.ts takeSummary; 2026-12-28: the reply became the
 * decision's words, and what he should decide by was stored as read). New words for it come with needs, or decision="same".
 * Through the store's own doors, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-plain-reply'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, rewriteThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, SID = '5e55104a-0000-4000-8000-0000000b0a01'
const WORDS = 'Oak or pine for the two posts?\n\nOak lasts longer, and pine is half the price. The posts carry the gate too.', MORE = 'The shop closes at six today.'
const ASKS = { state: 'needs', ask: 'Oak or pine?', reply: WORDS, options: ['Oak', 'Pine'], user_kind: 'user_own', user_kind_why: 'It is his fence.' }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('a decision waits, on %s', (_store, onDb) => {
  let id = ''
  const card = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === id) as Raw
  const node = async (patch: Raw, by = BY as string) => { await patchThread(N, id, patch as never, by as never, { sid: SID, host: '__local__' }, { author: true }); return card() }
  const said = (t: Raw) => [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]).map((r) => [r.kind === 'ask' ? 'ask' : 'words', r.text, r.acted?.how ?? 'unread'])
  const waits = (t: Raw) => waitingOnCard(t as never).map((w) => [w.ask, w.labels.join()])
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); _resetThreadsBackendForTesting(onDb)
    id = (await fileThreadMessage(N, { text: 'How is the fence?', via: 'follow-up', at: new Date().toISOString() } as never)).thread.id
    await node(ASKS)
  })

  it.each([['its own task', BY], ['another task', 'task:pond-b']])('a plain reply of %s is one more message to read, and the decision keeps its words', async (_who, by) => {
    const before = await card(), after = await node({ reply: MORE }, by)
    expect(said(after)).toEqual([['ask', WORDS, 'unread'], ['words', MORE, 'unread']])
    expect([after.state, after.reply, after.ask, after.options, after.needsAt]).toEqual([before.state, before.reply, before.ask, before.options, before.needsAt])
    expect([waits(after), status5Of(after as never, Date.now()).thread]).toEqual([[['Oak or pine?', 'Oak,Pine']], 'decide'])
    // Done says no more of the decision than before.
    const done = await node({ state: 'answered', reply: 'The gate is painted.' })
    expect([waits(done), said(done)[0]]).toEqual([[['Oak or pine?', 'Oak,Pine']], ['ask', WORDS, 'unread']])
  })

  /** Older cards: the decision's message asks the bare question, and what he decides by stands over it on the card, or in a message counted as handled. */
  const older = async (handled: boolean, more?: Raw) => {
    const file = structuredClone(await readThreads(N)) as Raw, t = file.threads.find((x: Raw) => x.id === id), m = t.messages.find((x: Raw) => x.replies?.some((r: Raw) => r.kind === 'ask')), ask = m.replies.find((r: Raw) => r.kind === 'ask')
    ask.text = ask.ask
    if (handled) m.replies.unshift({ id: 'rp-00000000beda', name: 'A9', kind: 'update', from: 'summary', text: WORDS, at: ask.at, filedAt: ask.filedAt, by: BY, acted: { at: ask.at, how: 'done' } })
    if (more) m.replies.unshift({ id: 'rp-00000000beda', name: 'A9', kind: 'update', from: 'summary', text: WORDS, at: ask.at, filedAt: ask.filedAt, by: BY, ...more })
    closeThreadsDb(); _resetThreadsBackendForTesting(false); await rewriteThreads(N, () => ({ file, ids: new Set([id]) })); _resetThreadsBackendForTesting(onDb)
  }
  it.each([['wip', 'working', false], ['snoozed', 'pending', false], ['done', 'answered', false], ['wip, the words in a handled message', 'working', true]])('a write that says %s leaves an older card\'s question the words over it', async (_how, state, handled) => {
    await older(handled)
    const after = await node({ state, reply: MORE })
    expect(said(after).filter(([kind]) => kind === 'ask')).toEqual([['ask', WORDS, 'unread']])
    expect([waits(after), status5Of(after as never, Date.now()).thread]).toEqual([[['Oak or pine?', 'Oak,Pine']], 'decide'])
    // Said once: a second write changes it no more.
    expect(said(await node({ state, reply: 'The gate is painted.' })).filter(([kind]) => kind === 'ask')).toEqual([['ask', WORDS, 'unread']])
  })

  const twin = (t: Raw) => said(t).filter(([kind, text]) => kind === 'words' && text === WORDS).map(([, , how]) => how)
  it.each([['wip', 'working'], ['snoozed', 'pending'], ['done', 'answered']])('a write that says %s: an unread message with the question\'s very words is held by the question, which has them', async (_how, state) => {
    await older(false, {})
    const after = await node({ state, reply: MORE })
    expect([said(after).filter(([kind]) => kind === 'ask'), twin(after)]).toEqual([[['ask', WORDS, 'unread']], ['done']])
    expect([waits(after), status5Of(after as never, Date.now()).thread]).toEqual([[['Oak or pine?', 'Oak,Pine']], 'decide'])
    // It goes on so while the question waits.
    const later = await node({ state, reply: 'The gate is painted.' })
    expect([said(later).filter(([kind]) => kind === 'ask'), twin(later)]).toEqual([[['ask', WORDS, 'unread']], ['done']])
  })

  it.each([['on the card', false], ['in an unread message', true]])('a card an older version took out of needs, its question left bare and the words %s: the agent\'s next write gives the question its words', async (_where, message) => {
    await older(false, message ? {} : undefined)
    const file = structuredClone(await readThreads(N)) as Raw, t = file.threads.find((x: Raw) => x.id === id), ask = t.messages.flatMap((m: Raw) => m.replies ?? []).find((r: Raw) => r.kind === 'ask')
    Object.assign(ask, { undecided: true, keptOpen: ask.at }); Object.assign(t, { state: 'working', replyAt: ask.at, ...(message ? { reply: 'Working on it.', replyAt: new Date().toISOString() } : {}) }); delete t.options
    closeThreadsDb(); _resetThreadsBackendForTesting(false); await rewriteThreads(N, () => ({ file, ids: new Set([id]) })); _resetThreadsBackendForTesting(onDb)
    expect(waits(await card())).toEqual([['Oak or pine?', 'Oak,Pine']])
    const after = await node({ state: 'working', reply: MORE })
    expect([said(after).filter(([kind]) => kind === 'ask'), twin(after)]).toEqual([[['ask', WORDS, 'unread']], message ? ['done'] : []])
    expect(waits(after)).toEqual([['Oak or pine?', 'Oak,Pine']])
  })

  it.each<[string, string, () => Promise<unknown>]>([
    ['he chose: he decided on those words', 'done', () => fileThreadMessage(N, { text: 'Oak', via: 'follow-up', threadId: id, at: new Date().toISOString() } as never)],
    ['he answered in words of his own, in its field', 'reply', async () => {
      const m = (await card()).messages.find((x: Raw) => x.replies?.some((r: Raw) => r.kind === 'ask')), ask = m.replies.find((r: Raw) => r.kind === 'ask')
      await fileThreadMessage(N, { text: 'The one that lasts, please', via: 'follow-up', threadId: id, re: m.id, reReplies: [ask.name], at: new Date().toISOString() } as never)
    }],
    ['the agent says it is void: he never read them', 'unread', () => node({ outdated: 'The fence was sold.' })],
    ['asked again in other words, then void', 'unread', async () => { await node({ state: 'needs', ask: 'Oak or pine?', reply: `${WORDS} Oak rose to 40.`, options: ['Oak', 'Pine'], user_kind: 'user_own', user_kind_why: 'It is his fence.' }); expect(twin(await card()), 'its words changed: they are his to read again').toEqual(['unread']); await node({ outdated: 'The fence was sold.' }) }],
    ['the agent asks another question in its place', 'unread', async () => node({ supersedes: [(await card()).messages.flatMap((x: Raw) => x.replies ?? []).find((r: Raw) => r.kind === 'ask').askId], state: 'needs', ask: 'Paint it green?', reply: 'Paint it green? The old paint is off.', options: ['Green', 'White'], user_kind: 'user_own', user_kind_why: 'It is his fence.' })],
  ])('the question ends, %s', async (_how, how, end) => {
    await older(false, {}); await node({ state: 'working', reply: MORE })
    expect(twin(await card())).toEqual(['done'])
    await end()
    const over = await card()
    expect(waits(over).map(([ask]) => ask)).not.toContain('Oak or pine?')
    expect(twin(over)).toEqual([how])
    // Once: the next write changes it no more.
    expect(twin(await node({ state: 'working', reply: 'The gate is painted.' }))).toEqual([how])
  })

  it.each<[string, Raw]>([['more than the question', { text: `${WORDS} The old posts are behind the shed.` }], ['put aside by him', { snoozed: { until: new Date(Date.now() + 3_600_000).toISOString(), at: new Date().toISOString(), by: 'human' } }]])('a message that is %s stays as he has it, and the question has its words all the same', async (_how, more) => {
    await older(false, more)
    const was = said(await card()).filter(([kind]) => kind === 'words'), after = said(await node({ state: 'answered', reply: MORE }))
    expect(after.filter(([kind]) => kind === 'ask')).toEqual([['ask', WORDS, 'unread']])
    expect(after.filter(([kind]) => kind === 'words')).toEqual([...was, ['words', MORE, 'unread']])
  })

  it('a note under the words of an older card\'s question is kept as a message of its own', async () => {
    const NOTE = 'The old posts are behind the shed.', file = structuredClone(await readThreads(N)) as Raw, t = file.threads.find((x: Raw) => x.id === id)
    t.messages.flatMap((x: Raw) => x.replies ?? []).find((r: Raw) => r.kind === 'ask').text = 'Oak or pine?'
    Object.assign(t, { replyEarlier: NOTE, replyKey: replyKeyOf(t.reply) })
    closeThreadsDb(); _resetThreadsBackendForTesting(false); await rewriteThreads(N, () => ({ file, ids: new Set([id]) })); _resetThreadsBackendForTesting(onDb)
    const after = said(await node({ state: 'working', reply: MORE }))
    expect(after.filter(([kind]) => kind === 'ask')).toEqual([['ask', WORDS, 'unread']])
    expect(after.filter(([, text]) => text.includes(NOTE)).map(([kind, text]) => [kind, text])).toEqual([['words', NOTE]])
  })

  it('with since_you_wrote and no state it is one more message too', async () => {
    const before = await card(), after = await node({ reply: MORE, since_you_wrote: 'Asked the shop.' })
    expect([after.state, after.reply, after.ask, after.options]).toEqual([before.state, before.reply, before.ask, before.options])
    expect([waits(after), said(after).filter(([, text]) => text === MORE)]).toEqual([waits(before), [['words', MORE, 'unread']]])
  })

  it('his Snooze of the card ends, for it is news', async () => {
    await patchThread(N, id, { snooze: '3h' } as never, 'human')
    expect((await card()).snoozed).toBeTruthy()
    expect((await node({ reply: MORE })).snoozed).toBeUndefined()
  })

  it('the same words again file nothing', async () => {
    expect(said(await node({ reply: WORDS }))).toEqual([['ask', WORDS, 'unread']])
    await node({ reply: MORE })
    expect(said(await node({ reply: MORE }))).toHaveLength(2)
  })

  it.each([['needs', { state: 'needs' }], ['decision="same"', { decision: 'same' }]])('with %s it is the decision in new words', async (_how, more) => {
    const after = await node({ ...more, reply: `${WORDS} Oak is in stock.` })
    expect(said(after).filter(([, , how]) => how === 'unread')).toEqual([['ask', `${WORDS} Oak is in stock.`, 'unread']])
    expect(waits(after)).toEqual([['Oak or pine?', 'Oak,Pine']])
  })

  it('on a card that asks him nothing a plain reply is written as ever', async () => {
    await fileThreadMessage(N, { text: 'Oak', via: 'follow-up', threadId: id, at: new Date().toISOString() } as never)
    expect((await node({ reply: 'Oak it is.' })).reply).toBe('Oak it is.')
  })
})
