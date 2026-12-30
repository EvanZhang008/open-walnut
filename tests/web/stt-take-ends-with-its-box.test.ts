/**
 * A dictation take ends with the box it records for (web/src/hooks/useSpeechToText.ts).
 *
 * 2026-11-30, the Mac app: a take begun in a composer on the Org page went on after the user
 * moved to Home. The composer was gone, so no button could stop it: the mic stayed open, the take
 * held off every reload, and its audio grew in the page for 13 hours (48,065 s) until WebKit
 * recycled the process at 9.5 GB of JS memory. The hook now stops a live take when its owner
 * unmounts, and keeps the clip in the recordings history with the newest preview.
 *
 * Runs the REAL hook without a DOM (the root vitest is `environment: 'node'`): React is mocked
 * with stand-ins that record effects, so a test can mount and unmount the hook; the mic, the
 * recorder and the STT API are mocked at their edges.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Effect = () => void | (() => void)
const effects: Effect[] = []

// The frontend's React lives in web/node_modules (see use-project-actions.test.ts).
vi.mock('../../web/node_modules/react', () => ({
  useState: <T,>(initial: T | (() => T)) => [typeof initial === 'function' ? (initial as () => T)() : initial, () => {}] as const,
  useRef: <T,>(initial: T) => ({ current: initial }),
  useCallback: <T,>(fn: T) => fn,
  useMemo: <T,>(make: () => T) => make(),
  useLayoutEffect: (fn: () => void) => { fn() },
  useEffect: (fn: Effect) => { effects.push(fn) },
}))

const saveRecording = vi.fn(async () => ({ recordingId: 'rec-1', debugAudioPath: null }))
const transcribeAudio = vi.fn(async () => ({ text: 'the words', durationMs: 1 }))
vi.mock('@/api/stt', () => ({
  transcribeAudio,
  draftTranscribe: vi.fn(),
  saveRecording,
  retranscribeRecording: vi.fn(),
  warmupStt: vi.fn(),
  isRetryableDraftFailure: () => true,
  sttFailureMessage: (e: unknown) => String(e),
  SttTranscribeError: class extends Error {},
}))
vi.mock('@/api/media-hold', () => ({ acquireMediaHold: () => ({ release: vi.fn() }) }))
const aheadDrop = vi.fn()
vi.mock('@/api/stt-take-ahead', () => ({
  TakeAhead: class { finish() { return 'take-1' } drop() { aheadDrop() } },
  formatOfMime: () => 'webm',
}))
vi.mock('@/utils/blob-base64', () => ({ blobToBase64: async () => 'AAAA' }))
vi.mock('@/utils/voice-status', () => ({ setVoiceStatus: vi.fn() }))
vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

class FakeRecorder {
  static isTypeSupported() { return true }
  static made: FakeRecorder[] = []
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm;codecs=opus'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((e: Event) => void) | null = null
  stop = vi.fn(() => {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    // As a browser does: the last chunk, then the stop event, after the call returns.
    queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['opus']) }); this.onstop?.() })
  })
  constructor() { FakeRecorder.made.push(this) }
  start() { this.state = 'recording' }
}

const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}), label: 'mic', muted: false }

beforeEach(() => {
  effects.length = 0
  FakeRecorder.made = []
  vi.clearAllMocks()
  vi.stubGlobal('window', {})
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) },
  })
})
afterEach(() => { vi.unstubAllGlobals() })

/** Mount the hook: run every effect's setup, as React does. Returns the hook and its unmount. */
async function mount() {
  const { useSpeechToText } = await import('../../web/src/hooks/useSpeechToText')
  const onTranscribe = vi.fn()
  const stt = useSpeechToText({ onTranscribe })
  const cleanups = effects.map((fn) => fn()).filter((c): c is () => void => typeof c === 'function')
  return { stt, onTranscribe, unmount: () => { for (const c of cleanups) c() } }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('a take ends with the box it records for', () => {
  it('stops the recorder and closes the mic when its box unmounts mid-take', async () => {
    const { stt, unmount } = await mount()
    const { liveTakeCount } = await import('../../web/src/utils/dictation-live')
    await stt.toggleRecording()
    const recorder = FakeRecorder.made[0]!
    expect(recorder.state).toBe('recording')
    expect(liveTakeCount()).toBe(1)

    unmount()
    await settle()
    await settle()

    expect(recorder.stop).toHaveBeenCalledTimes(1)
    expect(track.stop).toHaveBeenCalled()
    // The page no longer holds a take, so a reload or a page recycle can run again.
    expect(liveTakeCount()).toBe(0)
  })

  it('keeps the clip in the recordings history, and delivers nothing to the gone box', async () => {
    const { stt, onTranscribe, unmount } = await mount()
    await stt.toggleRecording()
    unmount()
    await settle()
    await settle()

    expect(saveRecording).toHaveBeenCalledTimes(1)
    expect(aheadDrop).toHaveBeenCalled()
    expect(transcribeAudio).not.toHaveBeenCalled()
    expect(onTranscribe).not.toHaveBeenCalled()
  })

  // A voice conversation on the page listens again when this says the dictation's microphone is gone
  // (utils/dictation-live.ts): by then the recorder has stopped and the stream's tracks have ended, so
  // nothing the dictation recorded can be in the conversation's next take. Told before the stop (an
  // unmount did, by one task), the conversation would open its take over the dictation's last sound.
  it.each(['the mic key pressed again', 'its box unmounting'])('the page is told a dictation has the microphone from the press until its tracks have ended: %s', async (end) => {
    const { stt, unmount } = await mount()
    const { dictationMicOpen, onDictationChange } = await import('../../web/src/utils/dictation-live')
    const gone: Array<{ recorder: string; tracksStopped: boolean }> = []
    const stop = onDictationChange(() => {
      if (!dictationMicOpen()) gone.push({ recorder: FakeRecorder.made[0]?.state ?? 'none', tracksStopped: track.stop.mock.calls.length > 0 })
    })
    const pressed = stt.toggleRecording()
    expect(dictationMicOpen(), 'from the press, the microphone still opening').toBe(true)
    await pressed
    expect(FakeRecorder.made[0]!.state).toBe('recording')
    expect(dictationMicOpen()).toBe(true)

    if (end === 'its box unmounting') unmount()
    else await stt.toggleRecording()
    await settle()
    await settle()

    expect(dictationMicOpen()).toBe(false)
    expect(gone).toEqual([{ recorder: 'inactive', tracksStopped: true }])
    stop()
  })

  it('leaves a box with no take alone when it unmounts', async () => {
    const { unmount } = await mount()
    unmount()
    await settle()
    expect(FakeRecorder.made).toHaveLength(0)
    expect(saveRecording).not.toHaveBeenCalled()
  })
})

// A message sent before its words are ready takes the clip with it (web/src/voice/kept-voice.ts).
describe('a clip handed to its message', () => {
  it('while it records: the clip leaves with its take id, the mic closes, and nothing is heard or shown here', async () => {
    const { stt, onTranscribe, unmount } = await mount()
    await stt.toggleRecording()
    const clip = await stt.handOff()
    // The box may be gone the moment the message went.
    unmount()
    await settle()
    expect(clip).toMatchObject({ format: 'webm', take: 'take-1', landed: null })
    expect(clip!.blob.size).toBeGreaterThan(0)
    expect(track.stop).toHaveBeenCalled()
    expect(transcribeAudio).not.toHaveBeenCalled()
    expect(saveRecording).not.toHaveBeenCalled()
    // Its parts on the server are the message's to hear.
    expect(aheadDrop).not.toHaveBeenCalled()
    expect(onTranscribe).not.toHaveBeenCalled()
  })

  it('while its words are being heard: the pass goes along, and its words do not land here too', async () => {
    let heard: (r: { text: string; durationMs: number }) => void = () => {}
    transcribeAudio.mockImplementationOnce(() => new Promise((r) => { heard = r }))
    const { stt, onTranscribe } = await mount()
    await stt.toggleRecording()
    await stt.toggleRecording()
    await settle()
    await settle()
    expect(transcribeAudio).toHaveBeenCalledTimes(1)
    const clip = await stt.handOff()
    heard({ text: 'the words', durationMs: 1 })
    await expect(clip!.hearing).resolves.toMatchObject({ text: 'the words' })
    await settle()
    expect(onTranscribe).not.toHaveBeenCalled()
    expect(transcribeAudio).toHaveBeenCalledTimes(1)
  })

  it('nothing recorded: nothing to hand over', async () => {
    const { stt } = await mount()
    await expect(stt.handOff()).resolves.toBeNull()
  })
})
