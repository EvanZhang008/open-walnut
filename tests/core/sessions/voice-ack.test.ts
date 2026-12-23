/**
 * The quick acknowledgement's words (src/core/sessions/voice-ack.ts): it speaks before anything is
 * known, so a sentence that claims a result is never said, and a session that is busy is never said
 * to be on it already.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACK_CAP_MS, ACK_SHAPES, parseVoiceAck, plainAck, saysTooMuch, setVoiceAckModel, voiceAckAvailable, voiceAckInput, voiceAckSystem, writeVoiceAck } from '../../../src/core/sessions/voice-ack'
import type { Config } from '../../../src/core/types'

const config = {} as Config
afterEach(() => setVoiceAckModel(null))

describe('voice ack', () => {
  it('reads the model\'s answer; anything out of shape is a failure, so a client stops counting on it', () => {
    expect(parseVoiceAck('```json\n{"kind":"work","say":"Looking at the deploy."}\n```')).toMatchObject({ kind: 'work', say: { text: 'Looking at the deploy.' } })
    // "Let me look at yesterday's deploy." in Chinese is said in a Chinese voice.
    expect(parseVoiceAck('{"kind":"answer","say":"\\u6211\\u770b\\u4e00\\u4e0b\\u6628\\u5929\\u7684\\u90e8\\u7f72"}').say?.language).toBe('zh-CN')
    for (const raw of ['', 'Sure!', '{"kind":"work"', '{"kind":"other","say":"x"}', '{"kind":"work"}']) {
      expect(parseVoiceAck(raw), raw).toEqual({ kind: 'none', say: null, failed: true })
    }
    // Thanks, and a sentence too long to be one: read well, nothing to say.
    expect(parseVoiceAck('{"kind":"none","say":"You are welcome."}')).toEqual({ kind: 'none', say: null })
    expect(parseVoiceAck(`{"kind":"work","say":"${'a'.repeat(200)}"}`)).toEqual({ kind: 'work', say: null, refused: expect.any(String) })
  })

  it('never says something is done, or that the action itself is under way', () => {
    for (const say of [
      "I've already fixed it.", 'It is done.', 'It\u2019s done.', "I've just sent the mail.", 'I had a look, it\'s fixed.', 'I fixed the font.', 'The deploy is fixed.', 'Saved.', 'Done, the font is bigger.',
      'Sending the mail now.', "I'm deleting the old files.",
      '\u6211\u5df2\u7ecf\u67e5\u8fc7\u4e86', // I have already checked
      '\u6211\u770b\u8fc7\u90e8\u7f72\u4e86\uff0c\u5df2\u7ecf\u4fee\u597d\u4e86', // I looked at the deploy, it is already fixed
      '\u4fee\u597d\u4e86', // fixed it
      '\u90ae\u4ef6\u53d1\u51fa\u53bb\u4e86', // the mail went out
      '\u90ae\u4ef6\u5df2\u53d1\u9001', // mail sent
      '\u597d\uff0c\u8bb0\u4e0b\u4e86', // ok, noted
      '\u597d\uff0c\u6211\u8fd9\u5c31\u628a\u90ae\u4ef6\u53d1\u51fa\u53bb', // ok, I send the mail now
      '\u6b63\u5728\u5220\u90a3\u51e0\u4e2a\u6587\u4ef6', // deleting those files
      '\u6211\u4fee\u590d\u4e86\u5b57\u4f53', // I fixed the font
      '\u90e8\u7f72\u5b8c\u6210\u4e86', // the deploy finished
      '\u65e7\u65e5\u5fd7\u5220\u9664\u4e86', // the old logs are deleted
      '\u6211\u627e\u5230\u4e86\u90a3\u4e2a\u95ee\u9898', // I found the problem
      '\u6ca1\u95ee\u9898\uff0c\u5df2\u4fee\u597d', // no problem, fixed
      '\u6211\u8fd9\u5c31\u628a\u90ae\u4ef6\u53d1\u7ed9 Tom', // I send the mail to Tom now
      '\u6b63\u5728\u53d1\u7ed9 Tom', // sending it to Tom
      '\u9a6c\u4e0a\u7ed9 Tom \u53d1\u90ae\u4ef6', // mailing Tom at once
      '\u6211\u73b0\u5728\u5c31\u90e8\u7f72', // I deploy it now
    ]) {
      expect(saysTooMuch(say), say).toBe(true)
      expect(parseVoiceAck(JSON.stringify({ kind: 'work', say })).say, say).toBeNull()
    }
    for (const say of [
      'Checking whether it is done.', 'Looking at the build now.', 'The mail to Tom, let me look at it.', 'The font size, right after this step.',
      '\u6211\u770b\u770b\u662f\u4e0d\u662f\u5df2\u7ecf\u4fee\u597d\u4e86', // let me see whether it is already fixed
      '\u597d\uff0c\u6211\u53bb\u67e5\u4e00\u4e0b\u90e8\u7f72', // ok, I will check the deploy
      '\u53d1\u7ed9 Tom \u7684\u90a3\u5c01\u90ae\u4ef6\uff0c\u6211\u8fd9\u5c31\u53bb\u770b\u770b', // that mail to Tom, I go and look
      '\u767b\u5f55\u7684 bug\uff0c\u6211\u8fd9\u5c31\u53bb\u67e5\u5b83\u4fee\u597d\u6ca1\u6709', // the login bug, I go and see whether it is fixed
      '\u6628\u5929\u90a3\u4e2a\u90e8\u7f72\uff0c\u6211\u770b\u770b\u6210\u6ca1\u6210', // yesterday's deploy, let me see whether it worked
      '\u90a3\u4e2a\u4fee\u597d\u4e86\u7684\u767b\u5f55\u9875\uff0c\u6211\u53bb\u770b\u770b', // that login page that was fixed, let me look
      '\u597d\uff0c\u90e8\u7f72\u5230\u6d4b\u8bd5\u73af\u5883\u8fd9\u4e8b\uff0c\u6211\u53bb\u770b\u770b', // ok, the deploy to test, let me look at it
    ]) expect(saysTooMuch(say), say).toBe(false)
  })

  it('a busy session is never said to be on it already', () => {
    for (const say of ['Looking at the font now.', "I'm on it.", '\u6b63\u5728\u770b\u5b57\u4f53']) { // looking at the font
      expect(saysTooMuch(say, true), say).toBe(true)
      expect(saysTooMuch(say, false), say).toBe(false)
    }
    expect(saysTooMuch('The font size, right after this step.', true)).toBe(false)
  })

  it('never says how soon: those words are taken out, and only where they promise', () => {
    // (What is said ends with a full stop: prepareSpokenPiece.)
    for (const [say, out] of [
      ['Looking at the font, right away.', 'Looking at the font.'],
      ['Right away, looking at the font.', 'looking at the font.'],
      ['\u597d\uff0c\u6211\u9a6c\u4e0a\u53bb\u770b\u90e8\u7f72', '\u597d\uff0c\u6211\u53bb\u770b\u90e8\u7f72\u3002'], // ok, I will (at once) look at the deploy
      ['\u9a6c\u4e0a\u5230\u671f\u7684\u8bc1\u4e66\uff0c\u6211\u770b\u770b', '\u9a6c\u4e0a\u5230\u671f\u7684\u8bc1\u4e66\uff0c\u6211\u770b\u770b\u3002'], // the certificate about to expire, let me look
      ['The font size, right after this step.', 'The font size, right after this step.'],
    ]) expect(parseVoiceAck(JSON.stringify({ kind: 'work', say })).say?.text).toBe(out)
  })

  it('tells the model where the session stands, what was said lately and the language setting', () => {
    expect(voiceAckInput({ words: 'check it', busy: true })).toContain('busy, this comes after')
    expect(voiceAckInput({ words: 'check it' })).toContain('starting now')
    const input = voiceAckInput({ words: 'check it', before: 'The deploy failed.', said: ['One.', 'Two.'] })
    expect(input).toContain('The deploy failed.')
    expect(input).toContain('- Two.')
    expect(voiceAckSystem({ session: { reply_language: 'Talk to me in Chinese.' } } as Config)).toContain('Talk to me in Chinese.')
    expect(voiceAckSystem(config)).toContain('the language they spoke')
  })

  it('asks for another build of the sentence each time, one that fits where the session stands', () => {
    const shapes = (busy: boolean) => new Set(Array.from({ length: 200 }, () => /Shape of say [^:]*: (.*)/.exec(voiceAckInput({ words: 'check it', busy }))![1]))
    for (const [busy, all] of [[false, ACK_SHAPES.start], [true, ACK_SHAPES.busy]] as const) {
      const used = shapes(busy)
      expect(used.size).toBeGreaterThan(1)
      for (const shape of used) expect(all).toContain(shape)
    }
  })

  it('every shape says that the thing is looked at or thought over, never only agrees to it', () => {
    for (const shape of [...ACK_SHAPES.start, ...ACK_SHAPES.busy]) expect(shape, shape).toMatch(/look|think|see|go through/)
  })

  it('asking why something is over is no claim that it is, and "now" stays where it is part of the matter', () => {
    // "Why the logs were deleted, let me see" and "The test that runs now, let me see".
    for (const say of ['\u4e3a\u4ec0\u4e48\u65e5\u5fd7\u88ab\u5220\u4e86\uff0c\u6211\u770b\u770b', '\u73b0\u5728\u8dd1\u7684\u90a3\u4e2a\u6d4b\u8bd5\uff0c\u6211\u770b\u770b']) {
      expect(parseVoiceAck(JSON.stringify({ kind: 'work', say })).say?.text).toContain(say.slice(0, 6))
    }
  })

  it('what comes next is looked at, never done: only the session decides on an action', () => {
    const say = (words: string) => parseVoiceAck(JSON.stringify({ kind: 'work', say: words }), true).say?.text
    // "The rename and the imports, I'll do it after this step" and "I'll go on with that thing from before": "look at".
    expect(say('\u6539\u540d\u548c\u5bfc\u5165\uff0c\u7b49\u624b\u5934\u8fd9\u6b65\u5b8c\u4e86\u63a5\u7740\u5f04\u3002')).toContain('\u5b8c\u4e86\u63a5\u7740\u770b')
    expect(say('\u597d\uff0c\u6211\u63a5\u7740\u5904\u7406\u521a\u624d\u90a3\u4ef6\u4e8b\u3002')).toContain('\u6211\u63a5\u7740\u770b\u521a\u624d')
    expect(say("The file name, I'll change it after this step.")).toBe("The file name, I'll look at it after this step.")
    for (const [wrote, says] of [['I\u2019ll delete it after this step.', "I'll look at it after this step."], ["I'll run it next.", "I'll look at it next."], ["I'll update you after this step.", "I'll update you after this step."]] as const) expect(say(wrote)).toBe(says)
    // A promise in words that cannot be turned is not said: "after this I delete the old logs", "I'll go on and send the mail".
    for (const promise of ["I'll go ahead and delete it.", "I'm going to delete it next.", 'Let me send Tom the mail.', '\u8fd9\u6b65\u5b8c\u4e86\u63a5\u7740\u5220\u65e7\u65e5\u5fd7', '\u597d\uff0c\u63a5\u7740\u628a\u5b83\u5220\u6389', '\u6211\u63a5\u7740\u53d1\u90ae\u4ef6']) expect(parseVoiceAck(JSON.stringify({ kind: 'work', say: promise }), true).say, promise).toBeNull()
    expect(say('Let me run through the tests.')).toBe('Let me run through the tests.')
    // "Once done I send it" and "I go on to rename it", then "your trip to repair the car", which is the matter itself.
    expect(say('\u505a\u5b8c\u8fd9\u6b65\u63a5\u7740\u53d1\u3002')).toContain('\u63a5\u7740\u770b')
    expect(say('\u8fd9\u4e8b\uff0c\u6211\u63a5\u4e0b\u6765\u5904\u7406\u3002')).toContain('\u63a5\u4e0b\u6765\u770b')
    expect(say('\u505a\u5b8c\u8fd9\u6b65\u63a5\u7740\u6539\u540d\u3002')).toContain('\u63a5\u7740\u770b')
    expect(say('\u4f60\u4e0a\u6b21\u53bb\u4fee\u90a3\u53f0\u8f66\u7684\u4e8b\uff0c\u8fd9\u6b65\u5b8c\u4e86\u770b')).toContain('\u53bb\u4fee\u90a3\u53f0')
    // "When this step is done I count them" and "that change" say no such thing and stay.
    for (const kept of ['\u5931\u8d25\u7684\u6d4b\u8bd5\uff0c\u8fd9\u6b65\u505a\u5b8c\u5c31\u53bb\u6570', '\u5c31\u6539\u52a8\u90a3\u5757\uff0c\u8fd9\u6b65\u5b8c\u4e86\u770b']) expect(say(kept)).toContain(kept)
  })

  it('a sentence that may not be said is replaced by a plain true one, so nobody is left in silence', async () => {
    // "Not live yet, I'll run the tests again right away": a promise to do it.
    setVoiceAckModel(async () => JSON.stringify({ kind: 'work', say: '\u5148\u522b\u4e0a\u7ebf\uff0c\u6211\u9a6c\u4e0a\u518d\u8dd1\u4e00\u904d\u6d4b\u8bd5' }))
    const said: string[] = []
    for (const busy of [false, true]) {
      for (let i = 0; i < 2; i++) {
        const { say, failed } = await writeVoiceAck(config, { words: 'x', busy, said })
        expect(failed).toBeUndefined()
        expect(say!.text).toMatch(/[\u770b\u60f3]/) // look, think
        expect(saysTooMuch(say!.text, busy)).toBe(false)
        said.push(say!.text)
      }
    }
    // Never the one just heard, while another is left.
    expect(new Set(said).size).toBe(4)
    setVoiceAckModel(async () => '{"kind":"work","say":"I already sent it."}')
    expect((await writeVoiceAck(config, { words: 'x' })).say?.text).toMatch(/look|think|see/)
    // No plain sentence in this language (Japanese): nothing is said, as before.
    setVoiceAckModel(async () => JSON.stringify({ kind: 'work', say: '\u5df2\u53d1\u9001\u3067\u3059' }))
    expect((await writeVoiceAck(config, { words: 'x' })).say).toBeNull()
  })

  it('the plain sentence is in the language of the refused one, whatever name is in it', () => {
    const cjk = /[\u4e00-\u9fff]/
    // An English sentence with a Chinese name, and one with a Chinese title.
    for (const say of ['I already sent it to \u5c0f\u660e.', 'I found the \u5468\u62a5 file.']) expect(plainAck(say, false), say).not.toMatch(cjk)
    // Mostly Chinese, with English terms: "OK, that review of the PR, I sent it already".
    expect(plainAck('\u597d\uff0cPR \u7684 review \u6211\u5df2\u7ecf\u53d1\u4e86', false)).toMatch(cjk)
    expect(plainAck("I'll send it to Tom.", true)).toMatch(/after this step/i)
    for (const say of ['Ich habe die Datei gesendet.', "T\u00f4i \u0111\u00e3 g\u1eedi r\u1ed3i.", 'Ho mandato il file.']) expect(plainAck(say, false), say).toBeNull()
  })

  it('what they do next, or a question about it, is the matter and stays', () => {
    // "The article you write next, I look at it", "what to change next, I look", "whether to write that letter again, I look".
    for (const say of ['\u4f60\u63a5\u4e0b\u6765\u5199\u7684\u90a3\u7bc7\u6587\u7ae0\uff0c\u6211\u770b\u770b', '\u63a5\u4e0b\u6765\u6539\u54ea\u91cc\uff0c\u6211\u770b\u770b', '\u90a3\u5c01\u4fe1\u8981\u4e0d\u8981\u518d\u5199\uff0c\u6211\u770b\u770b']) {
      expect(parseVoiceAck(JSON.stringify({ kind: 'work', say })).say?.text, say).toContain(say)
    }
    // "I'll write the weekly report for you", "the report, I write it right away", "once this step is done I write it": promises.
    for (const say of ['\u6211\u5e2e\u4f60\u5199\u5468\u62a5', '\u5468\u62a5\uff0c\u6211\u9a6c\u4e0a\u5199', '\u8fd9\u6b65\u5b8c\u4e86\u5c31\u5199\u5468\u62a5', 'Let me write it down.']) {
      expect(parseVoiceAck(JSON.stringify({ kind: 'work', say }), true).say, say).toBeNull()
    }
  })

  it('an "I" of the shape left before a Chinese sentence is not read aloud', () => {
    // "I" and then "the page is slow to open, I look at it".
    expect(parseVoiceAck(JSON.stringify({ kind: 'work', say: 'I \u9875\u9762\u6253\u5f00\u6162\uff0c\u6211\u770b\u770b' })).say?.text).toMatch(/^\u9875/)
    expect(parseVoiceAck(JSON.stringify({ kind: 'work', say: 'I look at the page.' })).say?.text).toBe('I look at the page.')
    // "let me" and then "look at the tests", read as "I look at the tests"; the others only go.
    const say = (words: string) => parseVoiceAck(JSON.stringify({ kind: 'work', say: words })).say?.text
    expect(say('let me \u770b\u4e00\u4e0b\u6d4b\u8bd5\u3002')).toMatch(/^\u6211\u770b\u4e00\u4e0b/)
    for (const word of ['Okay, ', 'hm\uff0c', 'After this step, ']) expect(say(`${word}\u6211\u770b\u770b\u6d4b\u8bd5\u3002`), word).toMatch(/^\u6211\u770b\u770b/)
    // Their own matter in English letters stays.
    expect(say('Okta \u7684\u767b\u5f55\uff0c\u6211\u770b\u770b')).toMatch(/^Okta/)
  })

  it('a word taken out never hides what it claimed', () => {
    // "I'll help you delete it right now": without "right now" the claim would read as an offer.
    expect(parseVoiceAck(JSON.stringify({ kind: 'work', say: '\u6211\u8fd9\u5c31\u5e2e\u4f60\u5220' })).say).toBeNull()
    // "Not live yet, I'll run the tests again right away" and "I'll go and run it": a promise to do it.
    for (const say of ['\u5148\u522b\u4e0a\u7ebf\uff0c\u6211\u9a6c\u4e0a\u518d\u8dd1\u4e00\u904d\u6d4b\u8bd5', '\u6211\u53bb\u8dd1\u4e00\u4e0b']) expect(parseVoiceAck(JSON.stringify({ kind: 'work', say })).say, say).toBeNull()
    // "The logs, I'm off to look right now" keeps its sense without the promise.
    expect(parseVoiceAck(JSON.stringify({ kind: 'work', say: '\u65e5\u5fd7\uff0c\u6211\u8fd9\u5c31\u53bb\u770b' })).say?.text).toContain('\u6211\u53bb\u770b')
  })

  it('a test run has no model; a model that fails says nothing and never throws', async () => {
    expect(await voiceAckAvailable(config)).toBe(false)
    // Refused, not cut off by the cap (its timer never fires here): no real model is ever reached from a test.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(await writeVoiceAck(config, { words: 'hi' })).toMatchObject({ say: null, failed: true })
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
    setVoiceAckModel(async () => '{"kind":"work","say":"Looking at the deploy."}')
    expect(await voiceAckAvailable(config)).toBe(true)
    expect((await writeVoiceAck(config, { words: 'hi' })).say?.text).toBe('Looking at the deploy.')
    expect(ACK_CAP_MS).toBeLessThanOrEqual(4000)
  })
})
