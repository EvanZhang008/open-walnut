/**
 * Where a thread stands after he picked an option (2026-12-24): what he has not read or decided is Needs you; else the
 * agent's latest word since his pick says it, and with none it is WIP, for what he picked is still to be done. His
 * Acknowledge changes the message he pressed alone. Through the store, then the page's own functions. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-after-his-pick'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import * as store from '../../../src/core/org/threads-store.js'
import { saidOfLines } from '../../../src/core/org/reply-said.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { choiceOptions } from '../../helpers/choice-card.js'
import { requestPage, requestSwitches } from '../../helpers/request-page'

const AGENT = 'task:garden' as const
const NEWS = 'The soil is warm enough by the wall.'
const WORDS = 'Both spots are dug and have sun till noon.'
const RESULT = 'The beans stand by the wall, twelve in a row.'
let NODE = 'node-pick'
let n = 0
let id = ''

beforeAll(() => requestSwitches(true))
afterAll(async () => {
  requestSwitches(false); setReplySaid(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
/** A question of his the agent answered with a decision, `news` told before it, and his pick on the card. */
async function picked(news?: string): Promise<void> {
  NODE = `node-pick-${++n}`
  _resetThreadsBackendForTesting(false)
  // As the user's config has them: the store reads some of the switches there, at each write.
  await updateConfig({ experimental: Object.fromEntries(['threads_requests', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_reply_said', 'threads_request_response', 'threads_conversation_status'].map((x) => [x, true])) } as never)
  const q = await store.fileThreadMessage(NODE, { text: 'Where do the beans go?', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })
  id = q.thread.id
  if (news) { await says('state="wip" needs="you"', { state: 'working', reply: news }); expect(requestPage(await read()).head).toBe('Needs you') }
  await says('state="wip" ask="By the wall or in the field?" options="The wall; The field"', { state: 'needs', reply: WORDS, user_kind: 'user_own', user_kind_why: 'It is his own garden and he said he picks the spot.', ask: 'By the wall or in the field?', options: choiceOptions('The wall', 'The field') })
  const t = await read()
  expect(requestPage(t)).toMatchObject({ group: 'Needs you', head: 'Needs you' })
  await store.fileThreadMessage(NODE, { text: 'The wall', via: 'follow-up', threadId: id, at: new Date().toISOString(), answers: { ask_id: t.askId! } } as never)
  expect(requestsOf(await read()).flatMap((r) => r.replies).filter((r) => r.kind === 'ask').map((r) => r.acted?.how)).toEqual(['choice'])
}
const read = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const page = async () => requestPage(await read())
/** What the agent writes at a turn's end: its card line's word, and the thread as the line patches it. */
const says = (line: string, patch: object) => {
  requestSwitches(true); setReplySaid(true)
  return store.patchThread(NODE, id, patch as never, AGENT, undefined, { said: saidOfLines(readCardTags(`<walnut-card thread="${id}" ${line}/>`, { said: true }).cards) })
}
const press = async (words: string) => { const { key } = (await page()).boxOf(words); expect(key, words).not.toBeNull(); await store.patchThread(NODE, id, { ack_answers: [key!] }, 'human') }

describe('after he picked an option', () => {
  beforeEach(() => picked())

  it('nothing said since: WIP; the words the decision came with, one message with it, are settled by his pick', async () => {
    const t = await read()
    expect(requestsOf(t).flatMap((r) => r.replies).map((r) => [r.kind, r.text.includes(WORDS), r.acted?.how])).toEqual([['ask', true, 'choice']])
    expect(Object.values(status5Of(t as never, Date.now()).messages)).not.toContain('read')
    const p = await page()
    expect(p).toMatchObject({ group: 'WIP', head: 'WIP', listed: false })
    expect(p.boxOf(WORDS).key).toBeNull()
  })

  it('only "on it" since: WIP; put off by the agent: Snoozed', async () => {
    await says('state="wip"', { state: 'working', reply: 'Digging the row by the wall.' })
    expect(await page()).toMatchObject({ group: 'WIP', head: 'WIP', listed: false })
    await says('state="snoozed"', { state: 'pending', reply: 'The seeds come on Friday.' })
    expect(await page()).toMatchObject({ group: 'Snoozed', head: 'Snoozed', listed: false })
  })

  it('a done he still has to read since: Needs you, and Done once he acknowledged it', async () => {
    await says('state="done"', { state: 'answered', reply: RESULT })
    expect(await page()).toMatchObject({ group: 'Needs you', head: 'Needs you', listed: true })
    // The last thing on it for him: the thread closes with it.
    await press(RESULT)
    expect(await page()).toMatchObject({ head: 'Done', listed: false })
  })

  it('done since, with nothing for him to read: Done', async () => {
    await says('state="done" needs="nothing"', { state: 'answered', done: true, reply: RESULT })
    expect(await page()).toMatchObject({ group: 'Done', head: 'Done', listed: false })
  })
})

it('news from before his pick is still his; his Acknowledge on it leaves the thread at work', async () => {
  await picked(NEWS)
  expect(await page()).toMatchObject({ group: 'Needs you', head: 'Needs you', listed: true })
  await press(NEWS)
  expect(await page()).toMatchObject({ group: 'WIP', head: 'WIP', listed: false })
})
