/**
 * Which app a person's message came from (src/core/sessions/sent-from.ts): how a request says it,
 * the `sent-from` hint every person's send carries, and the row field task_history reads back.
 */
import { describe, expect, it } from 'vitest'
import {
  SEND_CLIENTS, SEND_INPUTS, allSentFromBlocks, requestSentFrom, sendClientOf, sentFromArg, sentFromBlock,
  sentFromOfArg, sentFromOfHints, sentFromOfText, withSendClient, type SentFrom,
} from '../../../src/core/sessions/sent-from.js'
import { composeHinted, parseHinted, splitHinted } from '../../../src/core/hints/hint-format.js'
import { upstreamPersonBlocks } from '../../../src/core/sessions/upstream-blocks.js'
import { sendInputOf } from '../../../src/core/sessions/sent-from.js'
import { voiceReplyBlock } from '../../../src/core/sessions/voice-reply.js'

// The user agents each app's requests carry (iOS names an app request `<app>/<build> CFNetwork/ Darwin/`).
const IPHONE_UA = 'Walnut/412 CFNetwork/3826.500.111.2.2 Darwin/24.4.0'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15'
const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

describe('which app a request comes from', () => {
  it('the web app names itself: a browser and the Mac app', () => {
    expect(sendClientOf({ 'x-walnut-client': 'web', 'user-agent': CHROME_UA })).toBe('web')
    expect(sendClientOf({ 'x-walnut-client': 'mac', 'user-agent': SAFARI_UA })).toBe('mac')
    // A socket says it in its URL: a browser cannot set a header on one.
    expect(sendClientOf({ 'user-agent': SAFARI_UA }, '/ws?lean=x&client=mac')).toBe('mac')
    expect(sendClientOf({ 'user-agent': CHROME_UA }, '/ws?client=web')).toBe('web')
  })

  it('the iPhone app by the user agent iOS gives its requests, or by its own word', () => {
    expect(sendClientOf({ 'user-agent': IPHONE_UA })).toBe('iphone')
    expect(sendClientOf({ 'x-walnut-client': 'iphone' })).toBe('iphone')
    // The Mac app's native calls carry the same agent string, to their own Mac's loopback only.
    expect(sendClientOf({ 'user-agent': IPHONE_UA }, undefined, { loopback: true })).toBe('mac')
    // What the app said wins, wherever it came from (the companion's forward names the phone).
    expect(sendClientOf({ 'user-agent': IPHONE_UA, 'x-walnut-client': 'iphone' }, undefined, { loopback: true })).toBe('iphone')
  })

  it('a request no app named says nothing: a browser alone, a script, an unknown name', () => {
    expect(sendClientOf({ 'user-agent': SAFARI_UA })).toBeUndefined()
    expect(sendClientOf({ 'user-agent': 'curl/8.5.0' })).toBeUndefined()
    expect(sendClientOf({ 'x-walnut-client': 'android', 'user-agent': CHROME_UA })).toBeUndefined()
    expect(sendClientOf(undefined, '/ws?client=')).toBeUndefined()
  })

  it('the scope holds only while its request is open', () => {
    let open = true
    withSendClient('mac', () => {
      expect(requestSentFrom('typed')).toEqual({ client: 'mac', input: 'typed' })
      open = false
      expect(requestSentFrom('typed')).toBeNull()
    }, () => open)
    expect(requestSentFrom()).toBeNull()
  })
})

describe('the sent-from block', () => {
  const every: SentFrom[] = SEND_CLIENTS.flatMap((client) => [{ client }, ...SEND_INPUTS.map((input) => ({ client, input }))])

  it('names each app and each way of entering words, and reads back to the same', () => {
    for (const from of every) {
      const block = sentFromBlock(from)
      expect(block).toMatch(/^<system-reminder>\nWalnut \(sent-from [a-z.]+\): the user sent this from /)
      expect(sentFromOfText(`hello\n\n${block}`)).toEqual(from)
      expect(sentFromOfArg(sentFromArg(from))).toEqual(from)
      expect(sentFromOfHints(parseHinted(`hello\n\n${block}`).hints)).toEqual(from)
    }
    expect(sentFromBlock({ client: 'iphone', input: 'voice' })).toContain('the iPhone app, in voice mode')
    expect(sentFromBlock({ client: 'mac', input: 'dictated' })).toContain('the Mac app, dictated by voice')
    expect(sentFromBlock({ client: 'web', input: 'typed' })).toContain('the web console in a browser, typed')
    expect(allSentFromBlocks()).toHaveLength(every.length)
  })

  it('is short: it rides every message a person sends', () => {
    for (const from of every) expect(Buffer.byteLength(sentFromBlock(from))).toBeLessThan(200)
  })

  it('a person who types the block\'s words is read as words, never as the hint', () => {
    const typed = composeHinted(`look: ${sentFromBlock({ client: 'iphone', input: 'voice' })}`, { before: [], after: [] })
    expect(sentFromOfText(typed)).toBeUndefined()
    expect(parseHinted(typed).hints).toEqual([])
  })

  it('an unknown argument reads as nothing', () => {
    for (const arg of ['android', 'web.shouted', 'iphone.voice.x', '', undefined]) expect(sentFromOfArg(arg)).toBeUndefined()
  })
})

describe('a relayed line that already carries the block', () => {
  it('its receiver keeps it and voice mode\'s as Walnut\'s, never as the person\'s words', () => {
    const line = composeHinted('what failed?', { before: [], after: [sentFromBlock({ client: 'iphone', input: 'voice' }), voiceReplyBlock()] })
    const split = splitHinted(line, upstreamPersonBlocks())
    expect(split?.text).toBe('what failed?')
    expect(split?.kinds).toEqual(['sent-from', 'voice-reply'])
  })
})

describe('how a phone send\'s words were entered', () => {
  it('voice mode, then what the app said, else nothing is claimed', async () => {
    expect(await sendInputOf({ voice: true, input: 'typed', text: 'x' })).toBe('voice')
    expect(await sendInputOf({ voice: false, input: 'dictated', text: 'x' })).toBe('dictated')
    expect(await sendInputOf({ voice: false, input: 'typed', text: 'x' })).toBe('typed')
    expect(await sendInputOf({ voice: false, input: 'shouted', text: 'nothing like any take' })).toBeUndefined()
  })
})

describe('task_history names the app on the person\'s row', () => {
  const line = (text: string, n: number) => JSON.stringify({
    type: 'user', uuid: `u-${n}`, timestamp: `2026-12-20T05:13:0${n}Z`, message: { role: 'user', content: [{ type: 'text', text }] },
  })

  it('the transcript row reads it from the hint; the compact form keeps it; a peer note has none', async () => {
    const { transcriptRowsFromJsonl } = await import('../../../src/core/sessions/transcript-from-jsonl.js')
    const { shapeHistory } = await import('../../../src/ops/task-history-shape.js')
    const jsonl = [
      line(composeHinted('when does the oven timer ring?', { before: [], after: [sentFromBlock({ client: 'iphone', input: 'voice' }), voiceReplyBlock()] }), 1),
      line(composeHinted('typed on the Mac', { before: [], after: [sentFromBlock({ client: 'mac', input: 'typed' })] }), 2),
      line('<walnut-message kind="peer-note" from="Docs lead [aaaaaaaa]">\nDone.\n</walnut-message>', 3),
    ].join('\n')
    const rows = transcriptRowsFromJsonl(jsonl).filter((r) => r.role === 'user')
    expect(rows.map((r) => [r.text, r.sentBy, r.sentFrom])).toEqual([
      ['when does the oven timer ring?', 'person', { client: 'iphone', input: 'voice' }],
      ['typed on the Mac', 'person', { client: 'mac', input: 'typed' }],
      [expect.any(String), 'agent', undefined],
    ])
    const compact = shapeHistory(rows as unknown as Record<string, unknown>[], { compact: true }).messages
    expect(compact.map((r) => r.sentFrom)).toEqual([{ client: 'iphone', input: 'voice' }, { client: 'mac', input: 'typed' }, undefined])
  })

  it('a line holding a person\'s words and a notice: only the person\'s half names the app', async () => {
    const { hisRowsOwn } = await import('../../../src/core/sessions/his-rows-own.js')
    const rows = hisRowsOwn([{ role: 'user', sentBy: 'person', sentFrom: { client: 'iphone' }, personText: 'ship it', text: '<walnut-message kind="peer-note" from="Docs lead [aaaaaaaa]">\nThe review is done.\n</walnut-message>\n\nship it' }])
    expect(rows.map((r) => [r.sentBy, r.sentFrom])).toEqual([['agent', undefined], ['person', { client: 'iphone' }]])
  })
})

describe('a phone send that does not say how its words were entered', () => {
  it('is dictated when it is a take this server transcribed lately, as heard or edited a little', async () => {
    const { noteDictation, recentlyDictated, _resetLearningForTest } = await import('../../../src/core/stt/learn-from-sends.js')
    _resetLearningForTest()
    const now = Date.now()
    noteDictation('please show which garden beds need water after the rain on the phone', now)
    expect(recentlyDictated('please show which garden beds need water after the rain on the phone', now)).toBe(true)
    expect(recentlyDictated('please show which garden beds need water after the rain on the iPhone app', now)).toBe(true)
    expect(recentlyDictated('ship the release notes', now)).toBe(false)
    expect(recentlyDictated('', now)).toBe(false)
    // Past the window a take is no longer held.
    expect(recentlyDictated('please show which garden beds need water after the rain on the phone', now + 16 * 60_000)).toBe(false)
    _resetLearningForTest()
  })
})
