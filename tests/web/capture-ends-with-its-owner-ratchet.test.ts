/**
 * Every capture the web app opens (getUserMedia: a microphone or a camera) ends when the part of
 * the page that owns it goes away.
 *
 * 2026-11-30, the Mac app: the dictation hook (useSpeechToText.ts) was the one capture with no
 * teardown on unmount. A take begun in a composer on the Org page went on after the user moved to
 * Home, with no button left to stop it, for 13 hours: the mic open, every reload held off, and its
 * audio growing in the page until WebKit recycled the process at 9.5 GB of JS memory.
 *
 * The class: a file under web/src that opens a capture (openCapture(, web/src/utils/capture-open.ts,
 * the one caller of getUserMedia; found by capture-open-scan.ts). The members are found in the source, so
 * a NEW capture fails here until it is listed with the teardown that ends it (in its own file, or in
 * the hook that owns it). tests/web/stt-take-ends-with-its-box.test.ts runs the dictation's.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { captureOpeners } from './capture-open-scan'

const ROOT = path.resolve(__dirname, '../..')

/** Each capture, the file holding the unmount teardown that ends it, and that teardown. */
const OWNERS: Record<string, { owner: string; teardown: RegExp }> = {
  'web/src/hooks/useSpeechToText.ts': {
    owner: 'web/src/hooks/useSpeechToText.ts',
    teardown: /useEffect\(\(\) => \(\) => \{\s*const recorder = mediaRecorderRef\.current;[\s\S]{0,300}?recorder\.stop\(\);\s*\}, \[\]\);/,
  },
  'web/src/voice/voice-mic.ts': {
    owner: 'web/src/hooks/useVoiceConversation.ts',
    teardown: /return \(\) => close\(false\);\s*\}, \[sessionId, close\]\);/,
  },
  'web/src/components/chat/camera/useClipRecorder.ts': {
    owner: 'web/src/components/chat/camera/useClipRecorder.ts',
    teardown: /return \(\) => \{ alive\.current = false; cancel\(\); \};/,
  },
  'web/src/components/chat/camera/useCameraStream.ts': {
    owner: 'web/src/components/chat/camera/useCameraStream.ts',
    teardown: /return \(\) => \{\s*cancelled = true;\s*stopStream\(streamRef\.current\);/,
  },
}

describe('every capture ends with its owner', () => {
  const found = captureOpeners()

  it('lists every file that opens a capture', () => {
    expect(found, 'a new openCapture( caller: list it in OWNERS with the unmount teardown that ends it').toEqual(Object.keys(OWNERS).sort())
  })

  it.each(Object.entries(OWNERS))('%s ends when its owner goes away', (_capture, { owner, teardown }) => {
    expect(fs.readFileSync(path.join(ROOT, owner), 'utf8')).toMatch(teardown)
  })
})
