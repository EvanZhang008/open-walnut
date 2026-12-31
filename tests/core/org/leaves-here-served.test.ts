/**
 * The kind an agent names with a decision (user_kind) is stored with it and lives as its choices do, and a client is served one
 * word of it, `leavesHere`, on the card and on the message that asks (core/org/leaves-here-served.ts): true while a decision that
 * leaves this machine waits, absent otherwise. Through the real store, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leaves-here'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { asStored, servedAsking } from '../../../src/core/org/kept-served.js'
import { withLeavesHere } from '../../../src/core/org/leaves-here-served.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { carriedDecision } from '../../../src/core/org/thread-merge-way.js'
import { decisionBack } from '../../../src/core/org/thread-take-back.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { USER_KINDS, leavesHere } from '../../../src/core/org/user-kind.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'gardenleaves', ID = 'th-00000000000c', TWO = 'th-00000000000d', SID = '5e55104a-0000-4000-8000-0000000b0a04', BY = `task:${N}` as const
const Q = 'Send the seed order to the shop?', LID = 'Pine or oak for the lid?'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('the kinds that leave this machine, and nothing else', () => {
  expect(USER_KINDS.filter(leavesHere)).toEqual(['outward', 'spending', 'credentials', 'permissions', 'cloud_delete', 'irreversible'])
  expect([undefined, null, '', 'a kind of a later version'].map(leavesHere)).toEqual([true, true, true, true])
})

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    const card = (id: string, title: string, n: number) => ({ id, title, titled: true, state: 'answered', by: BY, tno: n, createdAt: ago(90), updatedAt: ago(80), messages: [
      { id: `tm-00000000000${n}`, at: ago(60 - n), text: `How is the ${title}?`, via: 'chat', req: n, round: 'A' }] })
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [card(ID, 'raised bed', 1), card(TWO, 'compost bin', 2)] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  })
  const stored = async (id = ID): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === id) as Raw
  const served = async (id = ID): Promise<Raw> => servedAsking(withLeavesHere(await stored(id))) as Raw
  const node = (patch: Raw, id = ID) => patchThread(N, id, patch as never, BY, { sid: SID, host: '__local__' }, { author: true } as never)
  const ask = (kind: string, q = Q, id = ID, options = ['Send it', 'Hold it']) => node({ state: 'needs', ask: q, reply: `${q} It is ready.`, options, user_kind: kind, user_kind_why: 'It is his garden.' }, id)
  const says = (text: string) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID } as never)
  /** What each question that waits says, by its line. */
  const marks = (t: Raw) => Object.fromEntries([t.opener, ...t.messages].flatMap((h: Raw) => h?.replies ?? []).filter((r: Raw) => r.kind === 'ask' && !r.acted).map((r: Raw) => [r.ask, r.leavesHere]))

  it('asked: served on the card and on its message, and never stored', async () => {
    await ask('outward')
    const t = await served()
    expect([t.leavesHere, marks(t)]).toEqual([true, { [Q]: true }])
    expect(await stored()).toMatchObject({ userKind: 'outward' })
    expect(JSON.stringify(await stored())).not.toContain('leavesHere')
  })

  it('a kind that stays here: absent, and the thread is the same object; one stored before its kind was is not known to stay', async () => {
    await ask('user_own')
    const own = await stored(), { userKind: _k, ...old } = own
    expect(withLeavesHere(own)).toBe(own)
    expect((withLeavesHere(old) as Raw).leavesHere).toBe(true)
  })

  it('another question put with no kind never keeps the kind of the one before it', async () => {
    await ask('user_own', LID, ID, ['Pine', 'Oak'])
    await patchThread(N, ID, { ask: Q } as never, BY, { sid: SID, host: '__local__' }, { author: true } as never)
    expect([(await stored()).userKind, (await served()).leavesHere]).toEqual([undefined, true])
  })

  it('asked anew as another kind: card and message follow, both ways; another question asked beside it is of its own kind, and the first waits on with its mark', async () => {
    await ask('user_own'); await ask('spending')
    expect([(await served()).leavesHere, marks(await served())]).toEqual([true, { [Q]: true }])
    await ask('user_info', LID, ID, ['Pine', 'Oak'])
    expect([(await served()).leavesHere, marks(await served())]).toEqual([undefined, { [Q]: true, [LID]: undefined }])
  })

  it('answered, or closed: gone; asked again after it, the kind is the new one', async () => {
    await ask('outward'); await says('Send it')
    expect([(await stored()).userKind, (await served()).leavesHere, marks(await served())]).toEqual([undefined, undefined, {}])
    await node({ state: 'answered', reply: 'The order went out.' })
    await ask('user_own', LID, ID, ['Pine', 'Oak'])
    expect((await served()).leavesHere).toBeUndefined()
    await ask('outward', Q, TWO); await patchThread(N, TWO, { close: 'dropped' } as never, 'human')
    expect([(await stored(TWO)).userKind, (await served(TWO)).leavesHere]).toEqual([undefined, undefined])
  })

  it('answered: its message still says it, for another pick on it goes out as the first did; one that stays here says nothing', async () => {
    const asked = async () => ((await served()).messages as Raw[]).concat((await served()).opener ?? []).flatMap((m) => m.replies ?? []).filter((r: Raw) => r.kind === 'ask').map((r: Raw) => [r.ask, r.leavesHere, !!r.acted])
    await ask('outward'); await says('Send it')
    expect(await asked()).toEqual([[Q, true, true]])
    await ask('user_own', LID, ID, ['Pine', 'Oak']); await says('Oak')
    expect(await asked()).toContainEqual([LID, undefined, true])
  })

  it('his words taken back put the decision before him with its kind', async () => {
    await ask('outward'); await says('Send it')
    const t = await stored(), m = t.messages.at(-1)
    const back = decisionBack({ ...t, messages: [...t.messages.slice(0, -1), { ...m, delivery: { state: 'dropped', at: ago(0), withdrawn: true } }] } as never)
    expect(back).toMatchObject({ state: 'needs', userKind: 'outward' })
  })

  it('kept open while the agent goes on: the served card has it, and the stored card is read back without it', async () => {
    await ask('irreversible'); await node({ state: 'answered', reply: 'The soil came today.' })
    const t = await served()
    expect(t).toMatchObject({ state: 'needs', ask: Q, leavesHere: true })
    const back = asStored(t)
    expect([back.state, back.leavesHere, marks(back)]).toEqual(['answered', undefined, { [Q]: true }])
  })

  it('a thread the agent opens with a decision', async () => {
    const thread = await openNodeThread(N, { title: 'Shed door', text: 'Buy the oak door?', from: 'node', options: ['Buy', 'Wait'], user_kind: 'spending', user_kind_why: 'It costs money.' } as never, BY, { sid: SID } as never) as Raw
    expect((await served(thread.id)).leavesHere).toBe(true)
  })

  it('merged: each of two decisions keeps its own, and taking it back gives each card its own again', async () => {
    await ask('user_own', LID, ID, ['Pine', 'Oak']); await ask('outward', Q, TWO)
    await mergeThread(N, TWO, ID, 'human', { sameDecision: true } as never)
    const t = await served()
    expect([t.ask, t.leavesHere, marks(t)]).toEqual([LID, undefined, { [LID]: undefined, [Q]: true }])
    await splitBack(N, ID, TWO, 'human')
    expect([(await served(TWO)).leavesHere, (await served()).leavesHere]).toEqual([true, undefined])
  })

  it('a thread that asks nothing merged into it: the decision stays with its kind, and a merge that carries it over takes the kind along', async () => {
    await ask('permissions', Q, TWO)
    expect(carriedDecision(await stored() as never, await stored(TWO) as never, { certain: false, stated: false })).toMatchObject({ state: 'needs', ask: Q, userKind: 'permissions' })
    await mergeThread(N, ID, TWO, 'human')
    expect(await served(TWO)).toMatchObject({ state: 'needs', ask: Q, leavesHere: true })
  })
})
