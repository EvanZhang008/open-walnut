/**
 * One microphone, one listener for words at a time.
 *
 * 2026-12-28: with voice mode on, a sentence dictated into the composer went to the session as a
 * message of its own, a pause after it was said. The page has one microphone, and the conversation
 * (web/src/voice/voice-mic.ts) heard what the dictation recorded as a take of its own. Now whatever
 * opens the microphone for words tells the page while it has it (utils/dictation-live.ts
 * holdDictationMic), and the conversation stands aside meanwhile (the machine's `dictating`).
 *
 * The class this guards: something else in web/src that opens the microphone and does not say so,
 * so what is said to it is sent by voice mode as well. A new opener fails here until it holds the
 * signal, or is named below with why what it hears is not words for a box.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { callsOf } from '../../helpers/source-calls'
import { dictationMicOpen, holdDictationMic, onDictationChange } from '../../../web/src/utils/dictation-live'

const SRC = path.resolve(__dirname, '../../../web/src')

/** The files that open a microphone: an `openCapture` call that asks for audio (utils/capture-open.ts, the one caller of getUserMedia). */
function micOpeners(): Record<string, string> {
  const found: Record<string, string> = {}
  for (const f of fs.readdirSync(SRC, { recursive: true, encoding: 'utf8' }).sort()) {
    if (!/\.tsx?$/.test(f)) continue
    const source = fs.readFileSync(path.join(SRC, f), 'utf8')
    if (!source.includes('openCapture')) continue
    if (callsOf(source, 'openCapture', f).some((call) => /\baudio\b/.test(call))) found[f.split(path.sep).join('/')] = source
  }
  return found
}

/** The openers whose sound is not words for a box, each with why. */
const NOT_WORDS: Record<string, string> = {
  'voice/voice-mic.ts': 'the voice conversation\'s own microphone: it is the one that stands aside',
}

describe('the page knows while a dictation has the microphone', () => {
  it('held from the first to the last of them, each change told once, a release twice counted once', () => {
    const told: boolean[] = []
    const stop = onDictationChange(() => told.push(dictationMicOpen()))
    expect(dictationMicOpen()).toBe(false)
    const first = holdDictationMic()
    const second = holdDictationMic()
    expect(dictationMicOpen()).toBe(true)
    first()
    first()
    expect(dictationMicOpen()).toBe(true)
    second()
    expect(dictationMicOpen()).toBe(false)
    expect(told).toEqual([true, true, true, false])
    stop()
    holdDictationMic()()
    expect(told).toHaveLength(4)
  })
})

describe('whatever opens the microphone for words tells the page', () => {
  const openers = micOpeners()

  it('the scan finds the openers of today', () => {
    expect(Object.keys(openers)).toEqual(expect.arrayContaining(['hooks/useSpeechToText.ts', 'components/chat/camera/useClipRecorder.ts', 'voice/voice-mic.ts']))
  })

  it('every opener holds the signal while it has the microphone, or is listed with why it need not', () => {
    const silent = Object.entries(openers)
      .filter(([file, source]) => !(file in NOT_WORDS) && callsOf(source, 'holdDictationMic', file).length === 0)
      .map(([file]) => file)
    expect(silent, 'what is said to this recorder would be sent by an open voice conversation too: hold holdDictationMic() while it has the microphone (web/src/utils/dictation-live.ts)').toEqual([])
    // The list only names openers that exist.
    expect(Object.keys(NOT_WORDS).filter((file) => !(file in openers))).toEqual([])
  })

  it('the voice conversation listens to the signal, when it changes and as it opens', () => {
    const hook = fs.readFileSync(path.join(SRC, 'hooks/useVoiceConversation.ts'), 'utf8')
    expect(callsOf(hook, 'onDictationChange', 'useVoiceConversation.ts')).toHaveLength(1)
    expect(callsOf(hook, 'dictationMicOpen', 'useVoiceConversation.ts').length).toBeGreaterThanOrEqual(2)
  })
})
