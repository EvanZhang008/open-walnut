/**
 * Guard: every way a person's words reach a session says which app they came from (the `sent-from`
 * hint, src/core/sessions/sent-from.ts).
 *
 * 2026-12-20: an agent handed the user's voice-mode questions to the web's voice work; only a server
 * log showed later that he had used the iPhone app, so the web shipped first. This file fails when:
 *   - a person's source (send-sent-by.ts PERSON_SEND_SOURCES, PERSON_ONLY_SOURCES, PERSON_START_SOURCES)
 *     reaches a session without the block, whether its path ran the hint pipeline or not (the queue's
 *     net, session-message-queue.ts, and a start's hints, hint-send.ts prepareStartHints);
 *   - a new file calls the hint pipeline (prepareHintedSend) without being listed below with how its
 *     sends learn the app: the current request's scope, a value it passes, or one stored with the words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-sent-from-every-send') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { PERSON_ONLY_SOURCES, PERSON_SEND_SOURCES, PERSON_START_SOURCES } from '../../../src/core/sessions/send-sent-by.js'
import { sentFromOfText, withSendClient } from '../../../src/core/sessions/sent-from.js'
import { prepareHintedSend, prepareStartHints, requestedHintBlocks, sentFromRequested } from '../../../src/core/hints/hint-send.js'
import { composeHinted, escapeHintTags } from '../../../src/core/hints/hint-format.js'
import { voiceReplyBlock } from '../../../src/core/sessions/voice-reply.js'
import type { Config } from '../../../src/core/types.js'

const SID = 'cccccccc-1111-4222-8333-444444444444'
// Plain markdown output, so no other hint is due.
const config = { session: { output_mode: 'markdown' } } as Pick<Config, 'session'>

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  await createSessionRecord(SID, 't-sent-from', 'Acme', '/tmp')
})

afterEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const lastRow = async () => (await getQueue(SID)).at(-1)!

describe('every person\'s source that reaches the queue carries the block', () => {
  const sources = [...PERSON_SEND_SOURCES, ...PERSON_ONLY_SOURCES]

  it.each(sources)('%s, with nothing composed by its path', async (source) => {
    await withSendClient('iphone', () => sendMessageToSession(SID, `hello from ${source}`, { source }))
    expect(sentFromOfText((await lastRow()).message)).toEqual({ client: 'iphone' })
  })

  it.each(sources)('%s, composed by its path without the block (hinted)', async (source) => {
    await withSendClient('mac', () => sendMessageToSession(SID, 'hi', { source, hinted: true, enqueueMessage: 'hi' }))
    expect(sentFromOfText((await lastRow()).message)).toEqual({ client: 'mac' })
  })

  it('a block its path composed is kept, never a second one', async () => {
    const prepared = await withSendClient('web', () => prepareHintedSend(SID, null, 'hi', { config, sentBy: 'person', threads: false, requested: { 'voice-reply': {} } }))
    await withSendClient('web', () => sendMessageToSession(SID, 'hi', { source: 'ui', hinted: true, enqueueMessage: prepared.enqueueText }))
    const text = (await lastRow()).message
    expect(text.match(/Walnut \(sent-from/g)).toHaveLength(1)
    expect(sentFromOfText(text)).toEqual({ client: 'web', input: 'voice' })
  })

  it('an agent\'s message carries none, and no app named adds none', async () => {
    await withSendClient('iphone', () => sendMessageToSession(SID, 'a peer note', { source: 'peer' }))
    expect(sentFromOfText((await lastRow()).message)).toBeUndefined()
    await sendMessageToSession(SID, 'a script', { source: 'ui' })
    expect(sentFromOfText((await lastRow()).message)).toBeUndefined()
  })

  it('a slash command stays byte-exact', async () => {
    await withSendClient('web', () => sendMessageToSession(SID, '/compact', { source: 'ui' }))
    expect((await lastRow()).message).toBe('/compact')
  })
})

describe('the hint pipeline', () => {
  const send = (opts: Parameters<typeof prepareHintedSend>[3], client?: 'iphone' | 'web' | 'mac') =>
    withSendClient(client, () => prepareHintedSend(SID, null, 'what broke?', { config, threads: false, ...opts }))

  it('a person\'s send names the request\'s app and how it was entered', async () => {
    expect(sentFromOfText((await send({ sentBy: 'person', sentFrom: undefined }, 'mac')).enqueueText)).toEqual({ client: 'mac' })
    expect(sentFromOfText((await send({ sentBy: 'person', sentFrom: { client: 'web', input: 'dictated' } }, 'web')).enqueueText)).toEqual({ client: 'web', input: 'dictated' })
    // Voice mode is voice, whatever the composer said.
    expect(sentFromOfText((await send({ sentBy: 'person', sentFrom: { client: 'iphone', input: 'typed' }, requested: { 'voice-reply': {} } })).enqueueText)).toEqual({ client: 'iphone', input: 'voice' })
  })

  it('the hint sits before voice mode\'s block, which stays last', async () => {
    const out = await send({ sentBy: 'person', requested: { 'voice-reply': {} } }, 'iphone')
    expect(out.hints.map((h) => h.kind)).toEqual(['sent-from', 'voice-reply'])
    expect(out.displayText).toBe('what broke?')
  })

  it('a client cannot name its own app through `hints`, and an agent\'s send carries none', async () => {
    const asked = await send({ sentBy: 'person', requested: { 'sent-from': { arg: 'iphone.voice' } } }, 'web')
    expect(sentFromOfText(asked.enqueueText)).toEqual({ client: 'web' })
    const agent = await send({ sentBy: 'agent', requested: { 'sent-from': { arg: 'iphone.voice' } } }, 'web')
    expect(sentFromOfText(agent.enqueueText)).toBeUndefined()
  })

  it('turned off in Settings, nothing rides', async () => {
    const off = { session: { output_mode: 'markdown', hints: { 'sent-from': { enabled: false } } } } as unknown as Pick<Config, 'session'>
    const out = await withSendClient('mac', () => prepareHintedSend(SID, null, 'hi', { config: off, sentBy: 'person', threads: false }))
    expect(sentFromOfText(out.enqueueText)).toBeUndefined()
  })
})

describe('a person\'s first message of a new session', () => {
  it.each([...PERSON_START_SOURCES, ...PERSON_SEND_SOURCES])('%s carries the block', async (source) => {
    const out = await withSendClient('iphone', () => prepareStartHints({ message: 'start on the build', attributed: true, attributionSource: source }, { config }))
    expect(sentFromOfText(out.data.message)).toEqual({ client: 'iphone' })
  })

  it('a start whose message ends with voice mode\'s block keeps that block last', async () => {
    const message = composeHinted('talk me through the build', { before: [], after: [voiceReplyBlock()] })
    const out = await withSendClient('iphone', () => prepareStartHints({ message, attributed: true, attributionSource: 'mobile-launch' }, { config }))
    expect(out.data.message.endsWith(voiceReplyBlock())).toBe(true)
    expect(sentFromOfText(out.data.message)).toEqual({ client: 'iphone', input: 'voice' })
  })

  it('a quick start\'s escaped words are not escaped again, and its voice block stays last and whole', async () => {
    const words = escapeHintTags('my note says <system-reminder> literally')
    const asked = sentFromRequested(undefined, { client: 'iphone' }, ['voice-reply'])!
    const out = await requestedHintBlocks(words, asked, { config, escaped: true, last: [voiceReplyBlock()] })
    expect(out.startsWith(`${words}\n\n`)).toBe(true)
    expect(out).not.toContain('&amp;')
    expect(out.endsWith(voiceReplyBlock())).toBe(true)
    expect(sentFromOfText(out)).toEqual({ client: 'iphone', input: 'voice' })
  })

  it('an agent\'s start does not, nor a person\'s start no app named', async () => {
    const agent = await withSendClient('iphone', () => prepareStartHints({ message: 'go', attributed: true, attributionSource: 'subagent' }, { config }))
    expect(sentFromOfText(agent.data.message)).toBeUndefined()
    const none = await prepareStartHints({ message: 'go', attributed: true, attributionSource: 'quick-start' }, { config })
    expect(sentFromOfText(none.data.message)).toBeUndefined()
  })
})

/**
 * Each file that runs the hint pipeline, and how a person's send there learns its app. A new caller
 * fails until it is listed: say where its words come from, and pass `sentFrom` when its send runs
 * after the person's request ended (a timer, a sweep, a relay), as thread-reply.ts stores it.
 */
const CALLERS: Record<string, string> = {
  'src/core/hints/hint-send.ts': 'the pipeline itself (the queue\'s path, the preview of the next send)',
  'src/web/routes/session-chat.ts': 'explicit: the socket\'s app, and dictated or typed from the send\'s dictation ids',
  'src/web/routes/session-send-v1.ts': 'explicit: the request\'s app, voice, and the app\'s own `input`',
  'src/web/routes/quick-input-v1.ts': 'the request\'s scope',
  'src/providers/daemon-connection.ts': 'explicit: the relay frame\'s sentFrom, which the companion\'s send route set from its request (cloud-session-send.ts)',
  'src/core/sessions/side-thread-manager.ts': 'the request\'s scope (the side question is asked and sent in it)',
  'src/core/org/thread-reply.ts': 'stored: the app is kept on the reply\'s delivery when it is filed, sent after a gather window',
  'src/core/org/thread-follow.ts': 'the request\'s scope (a Follow up is sent while its request runs)',
}

describe('every caller of the hint pipeline is listed with how it learns the app', () => {
  it('no unlisted caller', () => {
    const out = execFileSync('git', ['grep', '-l', '-E', 'prepareHintedSend\\(', '--', 'src'], { encoding: 'utf8' })
    const files = out.split('\n').filter(Boolean).filter((f) => fs.readFileSync(f, 'utf8').match(/[^.\w]prepareHintedSend\(|\.prepareHintedSend\(|\{ prepareHintedSend[ ,}]/))
    const unlisted = files.filter((f) => !(f in CALLERS))
    expect(unlisted, `new callers of prepareHintedSend: list each in CALLERS with how a person's send there learns its app`).toEqual([])
    const gone = Object.keys(CALLERS).filter((f) => !files.includes(f))
    expect(gone, 'listed callers that no longer call it: take them off').toEqual([])
  })
})
