/**
 * One microphone, one listener for words at a time.
 *
 * 2026-12-28: with voice mode on, a sentence dictated into the composer went to the session as a
 * message of its own, a pause after it was said. The page has one microphone, and the conversation
 * (web/src/voice/voice-mic.ts) heard what the dictation recorded as a take of its own. Now whatever
 * opens the microphone for words tells the page while it has it (utils/dictation-live.ts
 * holdDictationMic), and the conversation stands aside meanwhile (the machine's `dictating`).
 *
 * The class this guards: something else in the page that opens the microphone and does not say so,
 * so what is said to it is sent by voice mode as well. The members are every call that opens a
 * microphone, read from the source by tests/web/capture-open-scan.ts: the page's own (web/src) and
 * the plugins this repository holds, which run in the same page. Each is named below by the file
 * and the function it is written in, with how it tells the page or why it does not: a new opener,
 * also a second one in a file that already tells, fails here until it is named.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { callsOf } from '../../helpers/source-calls'
import { captureCalls, pluginCaptureCalls } from '../capture-open-scan'
import { dictationMicOpen, holdDictationMic, onDictationChange } from '../../../web/src/utils/dictation-live'

const ROOT = path.resolve(__dirname, '../../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Every call in the page and its plugins that opens a microphone, as `file function`. */
const micOpeners = (): string[] => [...captureCalls(), ...pluginCaptureCalls()]
  .filter((c) => c.fn !== 'getDisplayMedia' && /\baudio\b/.test(c.firstArg))
  .map((c) => `${c.file} ${c.inside}`)
  .sort()

/** It holds the page's signal while it has the microphone: its file calls holdDictationMic (dictation-live.ts). */
const TELLS = 'tells the page'

/** Each opener: TELLS, or why what it hears is not held as words for a box. */
const OPENERS: Record<string, string> = {
  'web/src/hooks/useSpeechToText.ts toggleRecording': TELLS,
  'web/src/components/chat/camera/useClipRecorder.ts start': TELLS,
  'web/src/voice/voice-mic.ts open': 'the voice conversation\'s own microphone: it is the one that stands aside',
  'web/src/voice/voice-mic.ts openUnprocessed': 'the voice conversation\'s second stream of the same microphone, for its stop word',
  // Not covered yet. A plugin cannot import the page's module; what opens a microphone on this machine
  // is told to every page by the server instead (the change that follows this one), and this joins it there.
  'plugin-store/walnut-drawing/src/narration/recorder.ts openBrowserMic': 'NOT COVERED: a Drawing walkthrough narrated with voice mode on is heard by voice mode too',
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

  it('every opener is named here, and every name is an opener', () => {
    expect(openers, 'a new call opens a microphone: what is said to it would be sent by an open voice conversation too. Hold holdDictationMic() while it has the microphone (web/src/utils/dictation-live.ts) and name it in OPENERS').toEqual(Object.keys(OPENERS).sort())
  })

  it('a file whose openers tell the page calls the signal once for each', () => {
    const telling = Object.entries(OPENERS).filter(([, how]) => how === TELLS).map(([site]) => site.split(' ')[0]!)
    for (const file of new Set(telling)) {
      const wanted = telling.filter((f) => f === file).length
      expect(callsOf(read(file), 'holdDictationMic', file).length, `${file} opens ${wanted} microphone(s) for words`).toBeGreaterThanOrEqual(wanted)
    }
  })

  it('the voice conversation listens to the signal, when it changes and as it opens', () => {
    const file = 'web/src/hooks/useVoiceConversation.ts'
    expect(callsOf(read(file), 'onDictationChange', file)).toHaveLength(1)
    expect(callsOf(read(file), 'dictationMicOpen', file).length).toBeGreaterThanOrEqual(2)
  })

  // A recording begun by a talk-over holds the microphone's last moment before it (voice/late-mic.ts): right
  // after a dictation that moment is what was said to the box. Told wherever the machine stops standing aside.
  it('and lets go of what the microphone heard until the dictation ended', () => {
    const file = 'web/src/hooks/useVoiceConversation.ts'
    expect(read(file)).toContain('if (current.dictating && !step.state.dictating) micRef.current?.forgetHeard();')
  })
})
