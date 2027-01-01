/**
 * A write that only says where a card stands reads no message of it. An older store holds two wordings of one question under one message
 * of his, neither with a mark: the newest waits, and the older one he has not read. The write takes back at most the one that waits
 * (thread-requests-write.ts keepDecisions): a mark on the other would say he read words he never saw. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-older-wording-unread'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask } from '../../../src/core/task-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const ID = 'th-00000000be01', ASK = 'When do we sow the beans?', ASK_ID = 'ask-0be088', PICKS = ['In May', 'In June']
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const reply = (n: number, min: number, more: Raw): Raw => ({ name: `A${n}`, id: `rp-0000000000${n}0`, at: at(min), filedAt: at(min), placed: true, kind: 'answer', from: 'answer', ...more })
const wording = (n: number, min: number, text: string, more: Raw = {}): Raw => reply(n, min, { kind: 'ask', from: 'ask', text, ask: ASK, askId: ASK_ID, options: PICKS, ...more })
/** A card in needs with two wordings of its question, beside an answer and progress he has not read. */
const card = (from: string): Raw => ({
  id: ID, title: 'Beans by the wall', titled: true, state: 'needs', createdAt: at(400), updatedAt: at(30), latest: 'The beds are counted', ask: ASK, askId: ASK_ID, needsAt: at(30), replyAt: at(30),
  reply: 'The soil is warm, so any week will do.', options: PICKS.map((label, i) => ({ id: `o${i + 1}`, label })), userKind: { kind: 'user_own', why: 'It is his garden' },
  messages: [{ id: 'tm-00000000be11', at: at(300), text: 'what about the beans', asks: 'What about the beans?', via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [
    reply(1, 290, { text: 'The beds are counted.' }), reply(2, 200, { kind: 'update', text: 'The rows are being dug.' }),
    wording(3, 60, 'The well stays dry until spring, and the pump needs a ring.', { from }), wording(4, 30, 'The soil is warm, so any week will do.', { replaces: 'A3' })] }],
})

let N = ''
afterAll(async () => { setAnswerBeforeAsk(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const put = async (t: Raw) => {
    closeThreadsDb()
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] }))
    expect(await useThreadsDb()).toBe(onDb)
  }
  /** How he acted on each message of the card, by its name, as stored. */
  const acts = async (): Promise<Raw> => Object.fromEntries((JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads[0].messages as Raw[]).flatMap((m) => m.replies ?? []).map((r: Raw) => [r.name, r.acted?.how]))
  const write = (patch: Raw) => patchThread(N, ID, patch as never, `task:${N}` as never)
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs(); setAnswerBeforeAsk(true)
    N = (await addTask({ title: 'Beans', project: 'Garden' } as never) as Raw).task.id
  })

  describe.each(['ask', 'answer'])('the older wording came as %s words', (from) => {
    it.each<[string, Raw]>([
      ['working', { state: 'working' }], ['working with a sentence', { state: 'working', reply: 'The rows are counted first.' }], ['pending', { state: 'pending' }],
      ['answered', { state: 'answered' }], ['answered with a result', { state: 'answered', reply: 'The rows are counted: nine.' }], ['a snooze', { snooze: '4h' }],
    ])('%s: no message of the card is read by it, and the question waits on', async (_n, patch) => {
      await put(card(from))
      await write(patch)
      expect(await acts()).toMatchObject({ A1: undefined, A2: undefined, A3: undefined, A4: undefined })
      const t = (await readThreads(N)).threads[0]!
      expect(Object.values(status5Of(t as never, Date.now()).messages).filter((s) => s === 'decide')).toHaveLength(1)
    })

    it('called outdated: the question alone is over', async () => {
      await put(card(from))
      await write({ state: 'working', outdated: 'The beans are sown.' })
      expect(await acts()).toEqual({ A1: undefined, A2: undefined, A3: undefined, A4: 'legacy' })
    })

    it('closed by its agent: the older wording is not read by it', async () => {
      const t = card(from), seen = { acted: { how: 'ack', at: at(20) } }
      Object.assign(t.messages[0].replies[0], seen); Object.assign(t.messages[0].replies[1], seen)
      await put(t)
      await write({ close: 'dropped', close_why: 'The beans are sown.' })
      expect((await acts()).A3).toBeUndefined()
    })
  })
})
