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
 *   the camera panel closed, the video's sound cancelled, the voice conversation paused again,
 *   the Drawing walkthrough stopped, each before the frame that draws its starting look;
 * and each is then wanted again, and asked for after its frame, once.
 * Dictation's own presses, in any order, are tests/web/mic-press-fuzz.test.ts.
 *
 * The class: SITES names every file the scan finds opening a device (capture-open-scan.ts). A new
 * opener fails the first test until its own case is here.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { captureOpeners, pluginCaptureCalls } from './capture-open-scan'

// The page reads a frame as drawn in a posted task (client-budgets.ts): run by the test, apart from its timers.
let tasks: Array<() => void> = []
class FakeChannel {
  port1: { onmessage: (() => void) | null; close: () => void } = { onmessage: null, close: () => {} }
  port2 = { postMessage: () => { tasks.push(() => this.port1.onmessage?.()) } }
}
vi.stubGlobal('MessageChannel', FakeChannel)

const holds = { live: 0 }
vi.mock('@/api/media-hold', () => ({
  acquireMediaHold: () => {
    let released = false
    holds.live++
    return { release() { if (!released) { released = true; holds.live-- } } }
  },
}))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/stt', () => ({ transcribeAudio: async () => ({ text: '' }), warmupStt: () => {} }))
vi.mock('@/api/voice', () => ({
  warmUpVoice: async () => ({ engine: 'device', byLanguage: {} }),
  voiceStatus: async () => ({ engine: 'device', byLanguage: {} }),
}))
vi.mock('@/voice/voice-speaker', () => ({
  VoiceSpeaker: class { idle = true; waitingCue() {} stop() {} outputLevel() { return 0 } },
}))
vi.mock('@/voice/live-words', () => ({ LiveWords: class { clear() {} tick() {} } }))
vi.mock('@/voice/voice-answer', () => ({
  VoiceAnswer: class { reset() {} last() { return null } onDelta() {} onToolUse() {} onResult() {} onSentBack() {} runStopped() {} },
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))

const { useCameraStream } = await import('../../web/src/components/chat/camera/useCameraStream')
const { useClipRecorder } = await import('../../web/src/components/chat/camera/useClipRecorder')
const { useVoiceConversation } = await import('../../web/src/hooks/useVoiceConversation')
const { NarrationRecorder, openBrowserMic } = await import('../../plugin-store/walnut-drawing/src/narration/recorder')
/** Longer than the opener waits for anything (its limit is under a second: capture-open.ts GIVE_UP_MS). */
const LONG_PAST_ANY_LIMIT_MS = 3_000

/** Every place that opens a device, and where its taken-back press is tested. */
const SITES: Record<string, string> = {
  'web/src/hooks/useSpeechToText.ts': 'tests/web/mic-press-fuzz.test.ts',
  'web/src/components/chat/camera/useCameraStream.ts': 'the camera panel, below',
  'web/src/components/chat/camera/useClipRecorder.ts': 'the video\'s sound, below',
  'web/src/voice/voice-mic.ts': 'the voice conversation, below',
  'plugin-store/walnut-drawing/src/narration/recorder.ts': 'the Drawing walkthrough, below',
}

// ── the stand-ins ──

class FakeTrack {
  readyState: 'live' | 'ended' = 'live'
  stop() { this.readyState = 'ended' }
  addEventListener() {}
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
/** Every call of getUserMedia: what it asked for, and the stream it gave. */
let asked: Array<{ constraints: unknown; stream: FakeStream }> = []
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
  holds.live = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.stubGlobal('MessageChannel', FakeChannel)
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: (constraints: unknown) => {
        const stream = new FakeStream()
        asked.push({ constraints, stream })
        return Promise.resolve(stream)
      },
    },
  })
})

afterEach(async () => {
  if (root) { const r = root; root = null; await act(async () => { r.unmount() }) }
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

describe('a press taken back before its look is drawn opens no device', () => {
  it('every place that opens a device has its case here', () => {
    const plugins = [...new Set(pluginCaptureCalls().filter((c) => c.fn !== 'openCapture').map((c) => c.file))]
    expect(Object.keys(SITES).sort(), 'a new opener: drive it here (pressed, taken back before its frame, never asked for), then name it in SITES').toEqual([...captureOpeners(), ...plugins].sort())
  })

  it('the camera panel: closed before its frame, the camera is never asked for; opened again, it is asked for once', async () => {
    const use = (active: boolean) => useCameraStream(active, { busy: false, onIdle: () => {}, onHidden: () => {} })
    const { api, render } = await mountHook(use, true)
    expect(api.current.state, 'the panel shows the camera starting').toBe('starting')
    expect(asked, 'not asked for in the press\'s own task').toHaveLength(0)
    await render(false)
    await everythingDrawn()
    expect(asked, 'the camera was never asked for').toHaveLength(0)

    await render(true)
    await drawFrame()
    await runTasks()
    expect(asked, 'not before its frame is drawn and read as drawn').toHaveLength(0)
    await drawFrame()
    expect(asked.map((a) => !!(a.constraints as MediaStreamConstraints).video), 'the camera, once').toEqual([true])
    expect(api.current.state).toBe('live')
    await render(false)
    expect(live(), 'closed: the camera goes off').toBe(0)
  })

  it('the video\'s sound: cancelled before its frame, the microphone is never asked for; started again, it is asked for once', async () => {
    const { api } = await mountHook(() => useClipRecorder(() => {}), null)
    const video = {} as HTMLVideoElement
    const camera = new FakeStream() as unknown as MediaStream
    let started: boolean | null = null
    await act(async () => { void api.current.start(video, camera, { sound: true, base: 'clip' }).then((ok) => { started = ok }) })
    expect(api.current.starting, 'Record shows it is starting').toBe(true)
    expect(asked).toHaveLength(0)
    await act(async () => { api.current.cancel() })
    await everythingDrawn()
    expect(asked, 'the microphone was never asked for').toHaveLength(0)
    expect(started).toBe(false)
    expect(api.current.starting).toBe(false)

    // Wanted this time: asked for after its frame. (The panel goes away while the browser answers, so nothing records.)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: (constraints: unknown) => { const stream = new FakeStream(); asked.push({ constraints, stream }); return new Promise(() => {}) } } })
    await act(async () => { void api.current.start(video, camera, { sound: true, base: 'clip' }) })
    await drawFrame()
    await runTasks()
    expect(asked).toHaveLength(0)
    await drawFrame()
    expect(asked.map((a) => !!(a.constraints as MediaStreamConstraints).audio), 'the microphone, once').toEqual([true])
  })

  it('the voice conversation: paused again before the listening look is drawn, the microphone is never asked for; a tap that stands is asked for once', async () => {
    const { api } = await mountHook(() => useVoiceConversation('session-1', async () => true), null)
    // Talk: the opening look is drawn while the voice warms up (a network call), so the first open asks at once.
    await act(async () => { api.current.start() })
    await flush()
    expect(asked, 'the first open waits for no frame: its look was drawn during the warm-up').toHaveLength(1)
    expect(api.current.state?.phase).toBe('listening')
    expect(live()).toBe(1)

    // A tap with nothing said pauses: the microphone goes off.
    await act(async () => { api.current.tap() })
    await flush()
    expect(api.current.state?.phase).toBe('paused')
    expect(live()).toBe(0)

    // Tap to talk, and tap again before the listening look is drawn.
    await act(async () => { api.current.tap() })
    expect(api.current.state?.phase).toBe('listening')
    expect(asked, 'not asked for in the tap\'s own task').toHaveLength(1)
    await act(async () => { api.current.tap() })
    expect(api.current.state?.phase).toBe('paused')
    await everythingDrawn()
    expect(asked, 'the microphone was not asked for again').toHaveLength(1)
    expect(holds.live, 'and the music is back').toBe(0)

    // A tap that stands: asked for after its frame, and the take starts.
    await act(async () => { api.current.tap() })
    await drawFrame()
    await runTasks()
    expect(asked).toHaveLength(1)
    await drawFrame()
    expect(asked).toHaveLength(2)
    expect(live()).toBe(1)
    await act(async () => { api.current.stop() })
    expect(live(), 'Keyboard: the microphone goes off').toBe(0)
    expect(holds.live).toBe(0)
  })

  it('the voice conversation: Keyboard while a tap\'s microphone waits for its frame, and nothing is asked for', async () => {
    const { api } = await mountHook(() => useVoiceConversation('session-1', async () => true), null)
    await act(async () => { api.current.start() })
    await flush()
    await act(async () => { api.current.tap() })
    await flush()
    await act(async () => { api.current.tap() })
    expect(api.current.state?.phase).toBe('listening')
    await act(async () => { api.current.stop() })
    await everythingDrawn()
    expect(asked, 'only the first open asked').toHaveLength(1)
    expect(live()).toBe(0)
    expect(holds.live).toBe(0)
  })

  it('the Drawing walkthrough: stopped while it shows "Starting…", the microphone is never asked for; recorded again, it is asked for once', async () => {
    const recorder = new NarrationRecorder({
      transcribe: async () => ({ text: '' }),
      save: async () => {},
      openMic: openBrowserMic,
      now: () => performance.now(),
      warn: () => {},
    })
    void recorder.start('a.drawing')
    expect(recorder.current.phase).toBe('starting')
    expect(asked).toHaveLength(0)
    const stopped = recorder.stop()
    await everythingDrawn()
    await stopped
    expect(asked, 'the microphone was never asked for').toHaveLength(0)
    expect(recorder.current.phase).toBe('idle')

    void recorder.start('a.drawing')
    await drawFrame()
    await runTasks()
    expect(asked).toHaveLength(0)
    await drawFrame()
    expect(asked).toHaveLength(1)
    expect(recorder.current.phase).toBe('recording')
    await recorder.stop()
    expect(live(), 'stopped: the microphone goes off').toBe(0)
    recorder.dispose()
  })
})
