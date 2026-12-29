/**
 * A press taken back before its look is drawn opens no device, at every place that opens one.
 *
 * The page's opener asks `wanted` just before it asks the browser (web/src/utils/capture-open.ts),
 * and each place that opens a microphone or a camera says there whether its press still stands.
 * Before 2026-12-17 a device was asked for inside the press's own task, so a press taken back at
 * once still opened it: the browser's question came up, the system's microphone mark lit, and in
 * the Mac app the page stood still while the device opened, for a recording nobody wanted.
 *
 * Each place runs here through its own code (the real hook drawn by the real React, the real
 * recorder of the Drawing plugin) with frames, tasks and the clock run by the test:
 *   dictation pressed again, the camera panel closed, the video's sound cancelled, the voice
 *   conversation left by Keyboard or paused again, the Drawing walkthrough stopped, each before the
 *   frame that draws its starting look;
 * and the same press is then made again, and asked for after its frame, once.
 * Dictation's presses in any order are tests/web/mic-press-fuzz.test.ts.
 *
 * The class: CASES holds one case for every place a press reaches a device from, and the places
 * are read from the source (capture-open-scan.ts pressSites: each call of the opener by the
 * function it is written in, and for a wrapper around it each place that calls the wrapper). A
 * case is a function that runs: `proves` makes its press, takes it back, makes it again, and
 * writes down what the device's stand-in saw, the place that asked among it. The stand-in knows
 * the place from the stack where the opener was called (the opener is used as it is, behind a thin
 * cover that notes its caller). So a case that drives nothing fails, and so does a case that
 * stands for one place and presses another: a new opener, a second call in a file, and a new
 * caller of a wrapper each fail until a case here really drives them.
 * Not seen: who calls a wrapper that was handed on (the Drawing recorder gets openBrowserMic as
 * `openMic`). That is one place however many hand it on; those are listed in capture-open.test.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { pressSites, productFrames, siteAskedFrom } from './capture-open-scan'
import { dictationMicOpen, holdDictationMic } from '../../web/src/utils/dictation-live'

// The page reads a frame as drawn in a posted task (client-budgets.ts): run by the test, apart from its timers.
let tasks: Array<() => void> = []
class FakeChannel {
  port1: { onmessage: (() => void) | null; close: () => void } = { onmessage: null, close: () => {} }
  port2 = { postMessage: () => { tasks.push(() => this.port1.onmessage?.()) } }
}
vi.stubGlobal('MessageChannel', FakeChannel)

/**
 * The page's opener as it is, with one thing added: where it was called from is noted, and handed
 * to the device's stand-in when the opener asks (`wanted` is the last thing it reads before it
 * does). A tree without the opener imports none, and the stand-in reads its own stack.
 */
let asking: ReturnType<typeof productFrames> | null = null
vi.mock('@/utils/capture-open', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../web/src/utils/capture-open')>()
  return {
    ...real,
    openCapture: (constraints: MediaStreamConstraints, wanted: () => boolean) => {
      const from = productFrames(new Error().stack)
      return real.openCapture(constraints, () => {
        const still = wanted()
        asking = still ? from : null
        return still
      })
    },
  }
})

const holds = { live: 0 }
vi.mock('@/api/media-hold', () => ({
  acquireMediaHold: () => {
    let released = false
    holds.live++
    return { release() { if (!released) { released = true; holds.live-- } } }
  },
}))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/stt', () => ({
  transcribeAudio: async () => ({ text: '' }),
  draftTranscribe: async () => ({ text: '' }),
  saveRecording: async () => ({ recordingId: 'rec-1', debugAudioPath: null }),
  retranscribeRecording: async () => ({ text: '' }),
  warmupStt: () => {},
  isRetryableDraftFailure: () => true,
  sttFailureMessage: (e: unknown) => String(e),
  SttTranscribeError: class extends Error {},
}))
vi.mock('@/api/stt-take-ahead', () => ({
  TakeAhead: class { finish() { return 'take-1' } drop() {} },
  formatOfMime: () => 'webm',
}))
vi.mock('@/utils/blob-base64', () => ({ blobToBase64: async () => 'AAAA' }))
vi.mock('@/utils/voice-status', () => ({ setVoiceStatus: () => {} }))
vi.mock('@/api/voice', () => ({
  warmUpVoice: async () => ({ engine: 'device', byLanguage: {} }),
  voiceStatus: async () => ({ engine: 'device', byLanguage: {} }),
}))
vi.mock('@/voice/voice-speaker', () => ({
  VoiceSpeaker: class { idle = true; waitingCue() {} stop() {} outputLevel() { return 0 } },
}))
vi.mock('@/voice/live-words', () => ({ LiveWords: class { clear() {} tick() {} } }))
vi.mock('@/voice/voice-answer', () => ({
  VoiceAnswer: class { reset() {} last() { return null } onDelta() {} onToolUse() {} onResult() {} onSentBack() {} runStopped() {} unsaidBeside() { return null } },
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))

const { useSpeechToText } = await import('../../web/src/hooks/useSpeechToText')
const { useCameraStream } = await import('../../web/src/components/chat/camera/useCameraStream')
const { useClipRecorder } = await import('../../web/src/components/chat/camera/useClipRecorder')
const { useVoiceConversation } = await import('../../web/src/hooks/useVoiceConversation')
const { VoiceMic } = await import('../../web/src/voice/voice-mic')
const { NarrationRecorder, openBrowserMic } = await import('../../plugin-store/walnut-drawing/src/narration/recorder')
/** Longer than the opener waits for anything (its limit is under a second: capture-open.ts GIVE_UP_MS). */
const LONG_PAST_ANY_LIMIT_MS = 3_000

// ── the stand-ins ──

class FakeTrack {
  readyState: 'live' | 'ended' = 'live'
  /** What the browser says it does to this track's sound (nothing, unless a case says so). */
  settings: Record<string, unknown> = {}
  stop() { this.readyState = 'ended' }
  addEventListener() {}
  getSettings() { return this.settings }
}
class FakeStream {
  readonly track = new FakeTrack()
  getTracks() { return [this.track] }
  getAudioTracks() { return [this.track] }
  getVideoTracks() { return [this.track] }
}
class FakeRecorder {
  static isTypeSupported() { return true }
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: unknown = null
  onstop: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive'; this.onstop?.() }
  addEventListener() {}
}
class FakeAudioContext {
  state = 'running'
  sampleRate = 48_000
  destination = {}
  createMediaStreamSource() { return { connect() {}, disconnect() {} } }
  createAnalyser() { return { fftSize: 0, connect() {}, disconnect() {}, getFloatTimeDomainData() {}, getByteTimeDomainData() {} } }
  createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} } }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} } }
  resume() { return Promise.resolve() }
  close() { return Promise.resolve() }
}

let frames: Array<() => void> = []
/** What the case that is running proved: written by `proves` from what the stand-in saw, never by a case. */
let proof: string[] = []
/** Every call of getUserMedia: what it asked for, the stream it gave, and the product frames it was asked from, nearest first. */
let asked: Array<{ constraints: unknown; stream: FakeStream; from: ReturnType<typeof productFrames> }> = []
/** The places the scan finds, read once. */
const SITES = pressSites()
/**
 * Notes one call of getUserMedia. Asked from: the opener's caller (noted by the cover above), or,
 * for a plugin, which asks the browser itself, this call's own stack.
 */
const noteAsk = (constraints: unknown): FakeStream => {
  const stream = new FakeStream()
  asked.push({ constraints, stream, from: asking ?? productFrames(new Error().stack) })
  asking = null
  return stream
}
const live = () => asked.filter((a) => a.stream.track.readyState === 'live').length

beforeAll(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  frames = []
  tasks = []
  asked = []
  asking = null
  proof = []
  holds.live = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.stubGlobal('MessageChannel', FakeChannel)
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: (constraints: unknown) => Promise.resolve(noteAsk(constraints)),
    },
  })
})

afterEach(async () => {
  if (root) { const r = root; root = null; await act(async () => { r.unmount() }) }
  // A place that is gone no longer says a dictation has the microphone, also when the browser never
  // answered it: a voice conversation on the page would stand aside for ever (dictation-live.ts).
  expect(dictationMicOpen(), 'a place that was closed still says its dictation has the microphone').toBe(false)
  // The page's one task queue hands out a callback for each message: none is dropped between tests.
  for (const task of tasks.splice(0)) task()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Lets promise chains run to their end inside React's act, so every state they set is committed. */
const flush = async () => { await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }) }
const drawFrame = async () => { await act(async () => { const due = frames; frames = []; for (const f of due) f() }); await flush() }
const runTasks = async () => { await act(async () => { const due = tasks; tasks = []; for (const t of due) t() }); await flush() }
const runTimers = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms) }); await flush() }
/** The press's frame is drawn and read as drawn, the frame after it has begun, and the opener's limit is long past. */
const everythingDrawn = async () => {
  await drawFrame()
  await runTasks()
  await drawFrame()
  await runTimers(LONG_PAST_ANY_LIMIT_MS)
}

/** The hook `use` returns, drawn by React; `props` are given to it on every render. */
async function mountHook<P, R>(use: (props: P) => R, props: P): Promise<{ api: { current: R }; render: (next: P) => Promise<void> }> {
  const api = { current: null as R }
  function Host(p: { props: P }) {
    api.current = use(p.props)
    return createElement('div')
  }
  root = createRoot(document.getElementById('root')!)
  const render = async (next: P) => { await act(async () => { root!.render(createElement(Host, { props: next })) }); await flush() }
  await render(props)
  return { api, render }
}

/** A device that is asked for and never answers: the case ends before anything is recorded. */
const neverAnswers = () => {
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: (constraints: unknown) => { noteAsk(constraints); return new Promise(() => {}) } },
  })
}

/** What every case must leave behind, and after it the place that asked. */
const PROVEN = [
  'taken back: asked for 0 in the press\'s own task, 0 in all',
  'pressed again: asked for 0 before its frame was read as drawn, 1 once it was',
]

/**
 * Makes `press`, takes it back before any frame, and lets everything be drawn and every limit pass;
 * then makes the same `press` again and draws its frame. Writes down how often the device was asked
 * for at each point, and which place asked. `takenBack` is what else a case holds once its press
 * was taken back.
 */
async function proves(c: { press: () => Promise<void>; takeBack: () => Promise<void>; takenBack?: () => void }): Promise<void> {
  let from = asked.length
  await c.press()
  const inTask = asked.length - from
  await c.takeBack()
  await everythingDrawn()
  proof.push(`taken back: asked for ${inTask} in the press's own task, ${asked.length - from} in all`)
  c.takenBack?.()

  from = asked.length
  await c.press()
  await drawFrame()
  await runTasks()
  const early = asked.length - from
  await drawFrame()
  proof.push(`pressed again: asked for ${early} before its frame was read as drawn, ${asked.length - from} once it was`)
  proof.push(`asked from: ${asked.length > from ? siteAskedFrom(asked[asked.length - 1].from, SITES) : 'nowhere'}`)
}

// ── the cases: one for every press that reaches a device ──

async function dictation(): Promise<void> {
  neverAnswers()
  const { api } = await mountHook(() => useSpeechToText({ onTranscribe: () => {} }), null)
  const press = async () => { await act(async () => { void api.current.toggleRecording() }) }
  await proves({
    press: async () => { await press(); expect(api.current.micOpening, 'the mic shows it is starting').toBe(true) },
    takeBack: async () => { await press(); expect(api.current.micOpening, 'pressed again: the start is taken back').toBe(false) },
    takenBack: () => { expect(holds.live, 'and the music is back').toBe(0) },
  })
  expect(asked.map((a) => !!(a.constraints as MediaStreamConstraints).audio), 'the microphone, once').toEqual([true])
  await press()
  expect(api.current.micOpening).toBe(false)
  expect(holds.live).toBe(0)
}

async function cameraPanel(): Promise<void> {
  const use = (active: boolean) => useCameraStream(active, { busy: false, onIdle: () => {}, onHidden: () => {} })
  const { api, render } = await mountHook(use, false)
  await proves({
    press: async () => { await render(true); expect(api.current.state, 'the panel shows the camera starting').toBe('starting') },
    takeBack: () => render(false),
  })
  expect(asked.map((a) => !!(a.constraints as MediaStreamConstraints).video), 'the camera, once').toEqual([true])
  expect(api.current.state).toBe('live')
  await render(false)
  expect(live(), 'closed: the camera goes off').toBe(0)
}

async function clipSound(): Promise<void> {
  // The panel goes away while the browser answers, so nothing records.
  neverAnswers()
  const { api } = await mountHook(() => useClipRecorder(() => {}), null)
  const video = {} as HTMLVideoElement
  const camera = new FakeStream() as unknown as MediaStream
  let started: boolean | null = null
  await proves({
    press: async () => {
      started = null
      await act(async () => { void api.current.start(video, camera, { sound: true, base: 'clip' }).then((ok) => { started = ok }) })
      expect(api.current.starting, 'Record shows it is starting').toBe(true)
    },
    takeBack: async () => { await act(async () => { api.current.cancel() }) },
    takenBack: () => {
      expect(started, 'the cancelled start answers that nothing records').toBe(false)
      expect(api.current.starting).toBe(false)
    },
  })
  expect(asked.map((a) => !!(a.constraints as MediaStreamConstraints).audio), 'the microphone, once').toEqual([true])
}

/** Talk: the voice warms up (answered at once here, as by a server on this machine), then the first microphone opens. */
const talk = async (api: { current: ReturnType<typeof useVoiceConversation> }) => {
  await act(async () => { api.current.start() })
  await flush()
}

async function voiceTalk(): Promise<void> {
  const { api } = await mountHook(() => useVoiceConversation('session-1', async () => true), null)
  await proves({
    press: async () => { await talk(api); expect(api.current.open, 'Talk shows the conversation opening').toBe(true) },
    takeBack: async () => { await act(async () => { api.current.stop() }) },
    takenBack: () => { expect(holds.live, 'Keyboard: the music is back').toBe(0) },
  })
  expect(api.current.state?.phase).toBe('listening')
  expect(live()).toBe(1)
  await act(async () => { api.current.stop() })
  expect(live(), 'Keyboard: the microphone goes off').toBe(0)
  expect(holds.live).toBe(0)
}

/** A conversation that is open and paused: the first microphone opened after its frame, and a tap with nothing said closed it. */
async function pausedConversation() {
  const mounted = await mountHook(() => useVoiceConversation('session-1', async () => true), null)
  await talk(mounted.api)
  await drawFrame()
  await runTasks()
  await drawFrame()
  expect(mounted.api.current.state?.phase).toBe('listening')
  await act(async () => { mounted.api.current.tap() })
  await flush()
  expect(mounted.api.current.state?.phase).toBe('paused')
  expect(live(), 'paused: the microphone is off').toBe(0)
  return mounted.api
}

async function voiceTap(): Promise<void> {
  const api = await pausedConversation()
  await proves({
    press: async () => { await act(async () => { api.current.tap() }); expect(api.current.state?.phase).toBe('listening') },
    takeBack: async () => { await act(async () => { api.current.tap() }); expect(api.current.state?.phase).toBe('paused') },
    takenBack: () => { expect(holds.live, 'paused again: the music is back').toBe(0) },
  })
  expect(live(), 'the take has its microphone').toBe(1)
  await act(async () => { api.current.stop() })
  expect(live(), 'Keyboard: the microphone goes off').toBe(0)
  expect(holds.live).toBe(0)
}

/**
 * The stop word's stream: the conversation's microphone a second time, unprocessed, beside one the
 * browser cancels. No press of its own: the conversation asks for it once its microphone is open,
 * and takes it back by moving on (paused, closed) before the frame.
 */
async function stopWordStream(): Promise<void> {
  const opening = VoiceMic.open(new AudioContext(), () => true)
  await everythingDrawn()
  const mic = (await opening)!
  asked[0].stream.track.settings = { echoCancellation: true, deviceId: 'mic-1' }
  let wanted = true
  let second: Promise<unknown> = Promise.resolve(null)
  await proves({
    press: async () => { wanted = true; second = mic.openUnprocessed(() => wanted) },
    takeBack: async () => { wanted = false },
    takenBack: () => { expect(live(), 'only the conversation\'s microphone is on').toBe(1) },
  })
  await second
  expect(live(), 'the microphone and its unprocessed stream').toBe(2)
  mic.close()
  expect(live(), 'both go off with the microphone').toBe(0)
  expect(holds.live).toBe(0)
}

async function drawingWalkthrough(): Promise<void> {
  const recorder = new NarrationRecorder({
    transcribe: async () => ({ text: '' }),
    save: async () => {},
    openMic: openBrowserMic,
    now: () => performance.now(),
    warn: () => {},
  })
  let stopped: Promise<unknown> = Promise.resolve()
  await proves({
    press: async () => { void recorder.start('a.drawing'); expect(recorder.current.phase, 'Record shows "Starting…"').toBe('starting') },
    takeBack: async () => { stopped = recorder.stop() },
    takenBack: () => { expect(recorder.current.phase).toBe('idle') },
  })
  await stopped
  expect(recorder.current.phase).toBe('recording')
  await recorder.stop()
  expect(live(), 'stopped: the microphone goes off').toBe(0)
  recorder.dispose()
}

/** `site` is the place the case drives, as the scan names it: the call that asks, and for a wrapper the place that calls the wrapper. */
const CASES: Array<{ site: string; press: string; run: () => Promise<void> }> = [
  { site: 'web/src/hooks/useSpeechToText.ts toggleRecording', press: 'dictation: the mic pressed, and pressed again', run: dictation },
  { site: 'web/src/components/chat/camera/useCameraStream.ts useCameraStream', press: 'the camera panel: opened, and closed', run: cameraPanel },
  { site: 'web/src/components/chat/camera/useClipRecorder.ts start', press: 'the video\'s sound: Record, and cancelled', run: clipSound },
  { site: 'web/src/voice/voice-mic.ts open < web/src/hooks/useVoiceConversation.ts start', press: 'the voice conversation: Talk, and Keyboard', run: voiceTalk },
  { site: 'web/src/voice/voice-mic.ts open < web/src/hooks/useVoiceConversation.ts reopenMic', press: 'the voice conversation: a tap to talk, and a tap again', run: voiceTap },
  { site: 'web/src/voice/voice-mic.ts openUnprocessed', press: 'the stop word\'s stream: asked for beside an open microphone, and the conversation moved on', run: stopWordStream },
  { site: 'plugin-store/walnut-drawing/src/narration/recorder.ts openBrowserMic < handed on', press: 'the Drawing walkthrough: Record, and stopped', run: drawingWalkthrough },
]

describe('a press taken back before its look is drawn opens no device', () => {
  it('every place a press reaches a device from has its case here', () => {
    expect(CASES.map((c) => c.site).sort(), 'a new opener, a second call, or a new caller of a wrapper: write its case (a function that calls `proves`) and add it to CASES under the place\'s name').toEqual(SITES.map((s) => s.label).sort())
  })

  it.each(CASES)('$press before its look is drawn: never asked for; made again: asked for once, after its frame, from $site', async ({ site, run }) => {
    await run()
    expect(proof, 'the case made its press, took it back and made it again through `proves`, and the device was asked for from the place the case stands for').toEqual([...PROVEN, `asked from: ${site}`])
  })

  it('a case that drives nothing proves nothing', async () => {
    // What a case added to CASES without a press of its own would leave behind.
    await proves({ press: async () => {}, takeBack: async () => {} })
    expect(proof).toEqual([PROVEN[0], 'pressed again: asked for 0 before its frame was read as drawn, 0 once it was', 'asked from: nowhere'])
  })

  // Paused, the conversation's microphone is closed. A tap while a dictation records opens no take (what is
  // said is the box's), and used to open no microphone either: when the dictation ended into a wait or an
  // answer, nothing opened one, and the bar invited a talk-over nothing could hear (2026-12-28).
  it('the voice conversation: paused, then a tap while a dictation records opens its microphone all the same', async () => {
    const api = await pausedConversation()
    let release = () => {}
    await act(async () => { release = holdDictationMic() })
    expect(api.current.state).toMatchObject({ phase: 'paused', dictating: true })
    await act(async () => { api.current.tap() })
    await everythingDrawn()
    expect(api.current.state).toMatchObject({ phase: 'listening', dictating: true })
    expect(live(), 'the microphone is open, for when the dictation ends').toBe(1)
    await act(async () => { release() })
    expect(api.current.state).toMatchObject({ phase: 'listening', dictating: false })
    expect(live()).toBe(1)
    await act(async () => { api.current.stop() })
    expect(live()).toBe(0)
  })

  it('the voice conversation: Keyboard while a tap\'s microphone waits for its frame, and nothing is asked for', async () => {
    const api = await pausedConversation()
    const before = asked.length
    await act(async () => { api.current.tap() })
    expect(api.current.state?.phase).toBe('listening')
    await act(async () => { api.current.stop() })
    await everythingDrawn()
    expect(asked.length - before, 'the tap that Keyboard overtook asked for nothing').toBe(0)
    expect(live()).toBe(0)
    expect(holds.live).toBe(0)
  })

  it('the voice conversation: a warm-up answered before any frame does not open the microphone ahead of the opening look', async () => {
    const { api } = await mountHook(() => useVoiceConversation('session-1', async () => true), null)
    await talk(api)
    expect(asked, 'the warm-up has answered and no frame was drawn: not asked for yet').toHaveLength(0)
    await drawFrame()
    await runTasks()
    expect(asked, 'not in the task that reads the frame as drawn').toHaveLength(0)
    await drawFrame()
    expect(asked, 'asked for in the next frame').toHaveLength(1)
    expect(api.current.state?.phase).toBe('listening')
  })
})
