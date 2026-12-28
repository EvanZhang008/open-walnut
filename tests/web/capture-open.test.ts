/**
 * A press that opens a microphone or a camera draws first: the device is asked for once the frame
 * the press's look is drawn in has been drawn (a frame, then a task: the page's shared "drawn"),
 * in the first frame callback after that, never in the press's own task
 * (web/src/utils/capture-open.ts).
 *
 * 2026-12-17, the Mac app: the first frame after a press on the mic came only once getUserMedia
 * had answered, past its 100 ms budget, because WKWebView stops drawing the page while it opens
 * the device; Chrome opens the same microphone about as slowly and draws at once. The mic's
 * starting ring was set before the call, and still waited behind it.
 *
 * The class: a press whose first frame waits behind a device that may be slow to open. Its members
 * are found in the source (capture-open-scan.ts): a NEW call of getUserMedia or getDisplayMedia
 * outside the one module fails here, and so does one in a press's own task inside it. The store's
 * plugins are read too: each asks from one listed file, and every case of the order below runs
 * against the page's opener and against each plugin's (OPENERS), so the copies cannot drift apart.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CAPTURE_OPEN_MODULE, WRAPPERS, captureCalls, captureCallsIn, captureOpeners, computedImports, computedImportsIn, isPluginTest, pluginCaptureCalls,
  pluginTestImports, pluginTestImportsIn, pressSites, productFrames, rawCaptureMentions, scannedFiles, siteAskedFrom, wrapperUses, wrapperUsesIn,
} from './capture-open-scan'

const holds = { live: 0 }
vi.mock('@/api/media-hold', () => ({
  acquireMediaHold: () => {
    let released = false
    holds.live++
    return { release() { if (!released) { released = true; holds.live-- } } }
  },
}))

/**
 * A plugin of the store runs in the page and cannot import the page's opener, so the one call of a
 * plugin that asks the browser for a device is listed here, as written, and its order is tested
 * below. A new one: wait for the frame the same way (see the Drawing plugin's openBrowserMic), list
 * it, and add its opener to OPENERS.
 */
const PLUGIN_OPENERS: Record<string, string[]> = {
  'plugin-store/walnut-drawing/src/narration/recorder.ts': ['getUserMedia call { audio: { channelCount: { ideal: 1 }, echoCancellation: false } }'],
}

/** Frames run only when the test draws one; tasks only when it runs them; timers only when it moves the clock. */
let frames: Array<() => void> = []
const drawFrame = () => { const due = frames; frames = []; for (const f of due) f() }
/** The tasks posted through a MessageChannel (how the page reads a frame as drawn: client-budgets.ts). */
let tasks: Array<() => void> = []
const runTasks = () => { const due = tasks; tasks = []; for (const t of due) t() }
class FakeChannel {
  port1: { onmessage: (() => void) | null; close: () => void } = { onmessage: null, close: () => {} }
  port2 = { postMessage: () => { tasks.push(() => this.port1.onmessage?.()) } }
}
/** A frame, and the task after it: the frame is drawn, and read as drawn. */
const drawn = () => { drawFrame(); runTasks() }
/** Where each ask came from, in order, beside the test's own marks. */
let order: string[] = []
/** What each ask asked for. */
let askedFor: unknown[] = []
let visibility: 'visible' | 'hidden' = 'visible'
class FakeTrack {
  readyState: 'live' | 'ended' = 'live'
  /** What the browser says it does to this track's sound, and which device it is. */
  settings: Record<string, unknown> = {}
  stop() { this.readyState = 'ended' }
  addEventListener() {}
  getSettings() { return this.settings }
}
class FakeStream {
  readonly track = new FakeTrack()
  getTracks() { return [this.track] }
  getAudioTracks() { return [this.track] }
}
type Answer = { stream?: FakeStream; error?: unknown; throws?: unknown }
let answer: Answer = {}
/** A frame's callbacks are running, and this one was asked for from a frame's callbacks (the gesture's way through WebKit). */
let inFrame = false
let inFrameAskedFromFrame = false
/** A timer's callback is running (WebKit hands the gesture on to a timer too). */
let inTimer = false
const IN_NEXT_FRAME = 'asked in the next frame\'s callbacks'
const IN_TIMER = 'asked in a timer'
/** In the caller's own task: only a hidden page, which draws no frame. */
const AT_ONCE = 'asked at once'

beforeEach(() => {
  // A fresh copy of the page's code for every test: its one task queue starts empty.
  vi.resetModules()
  frames = []
  tasks = []
  order = []
  askedFor = []
  holds.live = 0
  visibility = 'visible'
  answer = { stream: new FakeStream() }
  inFrame = false
  inFrameAskedFromFrame = false
  inTimer = false
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  const setFakeTimeout = globalThis.setTimeout
  vi.stubGlobal('setTimeout', (cb: () => void, ms?: number) => setFakeTimeout(() => {
    const was = inTimer
    inTimer = true
    try { cb() } finally { inTimer = was }
  }, ms))
  // A frame callback remembers where it was asked for, as WebKit keeps the gesture of the task that asked for it.
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    const askedFromFrame = inFrame
    frames.push(() => {
      const [wasIn, wasFrom] = [inFrame, inFrameAskedFromFrame]
      inFrame = true
      inFrameAskedFromFrame = askedFromFrame
      try { cb() } finally { inFrame = wasIn; inFrameAskedFromFrame = wasFrom }
    })
    return frames.length
  })
  vi.stubGlobal('MessageChannel', FakeChannel)
  vi.stubGlobal('document', { get visibilityState() { return visibility } })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: (constraints: unknown) => {
        askedFor.push(constraints)
        order.push(inFrame && inFrameAskedFromFrame ? IN_NEXT_FRAME : inFrame ? 'asked in the first frame\'s callbacks' : inTimer ? IN_TIMER : AT_ONCE)
        if (answer.throws) throw answer.throws
        return answer.error ? Promise.reject(answer.error) : Promise.resolve(answer.stream)
      },
    },
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const AUDIO = { audio: true }
const loadPage = () => import('../../web/src/utils/capture-open')
const loadDrawing = () => import('../../plugin-store/walnut-drawing/src/narration/recorder')

/**
 * Every opener of the class, behind one face: `open(wanted)` asks for the device the way a press
 * does, and `limit` is how long after the press it asks at the latest. The cases below run against
 * each, so a copy that waits another way fails here.
 */
interface Opener {
  name: string
  load: () => Promise<{ open: (wanted?: () => boolean) => Promise<unknown>; limit: number }>
}
const OPENERS: Opener[] = [
  {
    name: 'the page\'s opener (openCapture)',
    load: async () => {
      const { openCapture, GIVE_UP_MS } = await loadPage()
      return { open: (wanted = () => true) => openCapture(AUDIO, wanted), limit: GIVE_UP_MS }
    },
  },
  {
    name: 'the Drawing plugin\'s opener (openBrowserMic)',
    load: async () => {
      const { openBrowserMic, MIC_GIVE_UP_MS } = await loadDrawing()
      // Its answer here is a stream with no Web Audio behind it: the opener fails after it asked, which these cases do not look at.
      return { open: (wanted = () => true) => { const opened = openBrowserMic(() => {}, wanted); opened.catch(() => {}); return opened }, limit: MIC_GIVE_UP_MS }
    },
  },
]

describe.each(OPENERS)('$name asks for the device after the press has drawn', (opener) => {
  it('asks in the frame after the press\'s frame is drawn: not in the press\'s task, not in that frame, not in the task after it', async () => {
    const { open } = await opener.load()
    void open()
    order.push('press handled')
    await Promise.resolve()
    expect(order, 'nothing is asked for in the press\'s task').toEqual(['press handled'])

    drawFrame()
    order.push('frame 1 drawn')
    runTasks()
    vi.advanceTimersByTime(0)
    await Promise.resolve()
    order.push('the task after frame 1 ran')
    expect(order, 'nor while the press\'s frame is drawn and read as drawn').toEqual(['press handled', 'frame 1 drawn', 'the task after frame 1 ran'])

    // Inside the next frame's own callback, not in the task: WebKit hands a press's gesture on to a
    // frame callback (and a timer), not to a message task.
    drawFrame()
    expect(order.slice(3)).toEqual([IN_NEXT_FRAME])
    expect(vi.getTimerCount(), 'and the timer of the limit is gone').toBe(0)
    drawn(); drawFrame()
    vi.advanceTimersByTime(5_000)
    expect(order.slice(3), 'later frames and the clock ask no second time').toEqual([IN_NEXT_FRAME])
  })

  it('a frame that starts before the task after the first has run does not ask: the one after does', async () => {
    // Chromium does this (2026-12-17, a test host: a stub microphone that held the page 250 ms was asked
    // for in the second frame, and 4 of 5 presses read their first frame only after the hold).
    const { open } = await opener.load()
    void open()
    drawFrame()
    drawFrame()
    drawFrame()
    expect(order, 'the press\'s frame is not read as drawn yet').toEqual([])
    runTasks()
    expect(order, 'and the task itself does not ask: it carries no gesture').toEqual([])
    drawFrame()
    expect(order).toEqual([IN_NEXT_FRAME])
  })

  it('a first frame that comes late is still drawn first: nothing is asked for while the page has drawn no frame', async () => {
    // A press that starts a heavy redraw: the frame comes 700 ms later. The device is not asked for
    // under it (in the Mac app the stall would then start before the look was ever drawn).
    const { open, limit } = await opener.load()
    expect(limit).toBeGreaterThan(700)
    void open()
    for (const ms of [250, 250, 200]) {
      vi.advanceTimersByTime(ms)
      expect(order, 'no frame yet: not asked').toEqual([])
    }
    drawn()
    expect(order, 'drawn, and not asked for from the task').toEqual([])
    drawFrame()
    expect(order).toEqual([IN_NEXT_FRAME])
  })

  it('slow frames: once the first is drawn and the next does not come, asked at the limit by the clock', async () => {
    const { open, limit } = await opener.load()
    void open()
    vi.advanceTimersByTime(500)
    drawn()
    vi.advanceTimersByTime(limit - 500 - 1)
    expect(order, `nothing asked ${limit - 1} ms after the press`).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order, `asked ${limit} ms after the press, inside a timer`).toEqual([IN_TIMER])
    drawFrame(); drawn()
    vi.advanceTimersByTime(5_000)
    expect(order, 'frames that come after ask no second time').toHaveLength(1)
  })

  it('the limit counts from the press event\'s own time, not from the call', async () => {
    const { open, limit } = await opener.load()
    vi.advanceTimersByTime(1_000)
    // The press waited 300 ms for the page before its handler ran.
    vi.stubGlobal('event', { timeStamp: performance.now() - 300 })
    void open()
    vi.stubGlobal('event', undefined)
    vi.advanceTimersByTime(limit - 300 - 1)
    expect(order).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order).toEqual([IN_TIMER])
  })

  it('a press that waited past the limit for the page is asked for in the next timer, never in its own task', async () => {
    const { open, limit } = await opener.load()
    vi.advanceTimersByTime(5_000)
    vi.stubGlobal('event', { timeStamp: performance.now() - limit - 400 })
    void open()
    vi.stubGlobal('event', undefined)
    expect(order).toEqual([])
    vi.advanceTimersByTime(0)
    expect(order).toEqual([IN_TIMER])
  })

  it('a frame that is never read as drawn, or a shown page that draws none: asked at the limit, the mic does not stay shut for good', async () => {
    const { open, limit } = await opener.load()
    void open()
    drawFrame()
    drawFrame()
    vi.advanceTimersByTime(limit - 1)
    expect(order).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order).toEqual([IN_TIMER])

    void open()
    vi.advanceTimersByTime(limit - 1)
    expect(order).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(order).toEqual([IN_TIMER, IN_TIMER])
  })

  it('the limit is inside the second WebKit keeps a press\'s gesture for, with room for a timer that fires late', async () => {
    const { limit } = await opener.load()
    expect(limit).toBeLessThanOrEqual(900)
  })

  it('asks at once on a hidden page, which draws no frame', async () => {
    visibility = 'hidden'
    const { open } = await opener.load()
    void open()
    expect(order).toEqual([AT_ONCE])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never opens a device nobody wants any more: the answer is null, by the frame and at the limit', async () => {
    const { open, limit } = await opener.load()
    let wanted = true
    const byFrame = open(() => wanted)
    // The press is taken back before its frame is drawn.
    wanted = false
    drawn()
    drawFrame()
    vi.advanceTimersByTime(5_000)
    await expect(byFrame).resolves.toBeNull()

    wanted = true
    const atLimit = open(() => wanted)
    wanted = false
    vi.advanceTimersByTime(limit)
    await expect(atLimit).resolves.toBeNull()
    expect(order, 'the device was never asked for').toEqual([])
  })

  it('asks `wanted` only at the moment it would open the device', async () => {
    const { open } = await opener.load()
    const wanted = vi.fn(() => true)
    void open(wanted)
    expect(wanted).not.toHaveBeenCalled()
    drawn()
    expect(wanted).not.toHaveBeenCalled()
    drawFrame()
    expect(wanted).toHaveBeenCalledTimes(1)
    expect(order).toHaveLength(1)
  })

  it('passes on a refusal, and a call that throws, as a rejection', async () => {
    const { open } = await opener.load()
    answer = { error: new DOMException('denied', 'NotAllowedError') }
    const refused = open()
    drawn(); drawFrame()
    await expect(refused).rejects.toMatchObject({ name: 'NotAllowedError' })

    answer = { throws: new TypeError('no constraints') }
    const threw = open()
    drawn(); drawFrame()
    await expect(threw).rejects.toBeInstanceOf(TypeError)
  })
})

describe('the page\'s opener', () => {
  it('the browser specs judge the limit by the same number', async () => {
    const { GIVE_UP_MS } = await loadPage()
    const helper = fs.readFileSync(path.resolve(__dirname, '../e2e/browser/mic-press-first-frame-helpers.ts'), 'utf8')
    expect(helper).toMatch(new RegExp(`export const OPENER_LIMIT_MS = ${GIVE_UP_MS}\\n`))
  })

  it('answers with the stream the browser gave', async () => {
    const { openCapture } = await loadPage()
    const opened = openCapture(AUDIO, () => true)
    drawn(); drawFrame()
    await expect(opened).resolves.toBe(answer.stream)
    expect(askedFor).toEqual([AUDIO])
  })

  it('exports the opener and its limit, and nothing else that could open a device another way', async () => {
    expect(Object.keys(await loadPage()).sort()).toEqual(['GIVE_UP_MS', 'openCapture'])
  })
})

describe('the voice conversation\'s microphone (VoiceMic.open)', () => {
  const ctx = (over: Record<string, unknown> = {}) => ({
    createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }),
    createAnalyser: () => ({ fftSize: 0, connect: () => {}, disconnect: () => {} }),
    ...over,
  }) as unknown as AudioContext
  const load = async () => (await import('../../web/src/voice/voice-mic')).VoiceMic

  it('opens after the frame, holds the music off meanwhile, and gives both back when it closes', async () => {
    const VoiceMic = await load()
    const opening = VoiceMic.open(ctx(), () => true)
    expect(holds.live, 'the music is off before the first words').toBe(1)
    expect(order).toEqual([])
    drawn(); drawFrame()
    const mic = await opening
    expect(order).toEqual([IN_NEXT_FRAME])
    expect(answer.stream!.track.readyState).toBe('live')
    mic!.close()
    expect(answer.stream!.track.readyState).toBe('ended')
    expect(holds.live).toBe(0)
  })

  it('a pause before the listening look is drawn opens no microphone, and the music comes back', async () => {
    const VoiceMic = await load()
    let listening = true
    const opening = VoiceMic.open(ctx(), () => listening)
    listening = false
    drawn(); drawFrame()
    await expect(opening).resolves.toBeNull()
    expect(order, 'the microphone was never asked for').toEqual([])
    expect(holds.live).toBe(0)
  })

  it('a step that fails after the microphone opened turns it off again', async () => {
    const VoiceMic = await load()
    const opening = VoiceMic.open(ctx({ createMediaStreamSource: () => { throw new Error('the context is closed') } }), () => true)
    drawn(); drawFrame()
    await expect(opening).rejects.toThrow('the context is closed')
    expect(answer.stream!.track.readyState, 'no microphone is left on with no owner').toBe('ended')
    expect(holds.live).toBe(0)
  })
})

// The recording a talk-over begins is of the microphone a moment ago (web/src/voice/late-mic.ts).
describe('the conversation\'s microphone, and itself a moment ago', () => {
  it('a talk-over records the copy; the mic closed in the middle of a word lets that word through first', async () => {
    const { VoiceMic } = await import('../../web/src/voice/voice-mic')
    const { LATE_MS } = await import('../../web/src/voice/late-mic')
    const copy = {} as MediaStream
    const log: string[] = []
    const source = { connect: (to: unknown) => to, disconnect: (to?: unknown) => { if (!to) log.push('mic cut off') } }
    const node = () => ({ delayTime: { value: 0 }, connect: (to: unknown) => to, disconnect: () => {} })
    const ctx = { state: 'running', addEventListener: () => {}, createMediaStreamSource: () => source, createAnalyser: () => ({ fftSize: 0 }), createDelay: node, createMediaStreamDestination: () => ({ ...node(), stream: copy }) }
    vi.stubGlobal('MediaRecorder', class {
      state = 'inactive'
      mimeType = ''
      onstop: (() => void) | null = null
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      constructor(readonly of: MediaStream) {}
      start() { this.state = 'recording' }
      stop() { this.state = 'inactive'; log.push(this.of === copy ? 'copy ended' : 'mic ended'); this.ondataavailable?.({ data: new Blob([this.of === copy ? 'copy' : 'mic']) }); this.onstop?.() }
    })
    const opening = VoiceMic.open(ctx as unknown as AudioContext, () => true)
    drawn(); drawFrame()
    const mic = (await opening)!
    const rising = { push: () => 'speech-start', rising: true } as unknown as Parameters<typeof mic.hearTalkOver>[0]
    mic.hearTalkOver(rising, 0.3, 0, 0.1); mic.hearTalkOver(rising, 0.3, 50, 0.1)
    mic.startTake()
    const take = mic.finishTake(0)
    mic.close()
    expect(log).toEqual(['mic ended'])
    await vi.advanceTimersByTimeAsync(LATE_MS)
    expect(await (await take)!.blob.text()).toBe('copy')
    await mic.takesEnded
    expect(log).toEqual(['mic ended', 'copy ended', 'mic cut off'])
    vi.unstubAllGlobals()
  })
})

describe('the same microphone a second time, unprocessed (VoiceMic.openUnprocessed: the stop word\'s stream)', () => {
  const ctx = { createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }), createAnalyser: () => ({ fftSize: 0, connect: () => {}, disconnect: () => {} }) } as unknown as AudioContext
  /** The conversation's microphone, open; the next stream the browser gives is another one. */
  const openMic = async (settings: Record<string, unknown> = { echoCancellation: true, deviceId: 'mic-1' }) => {
    const { VoiceMic } = await import('../../web/src/voice/voice-mic')
    const first = answer.stream!
    first.track.settings = settings
    const opening = VoiceMic.open(ctx, () => true)
    drawn(); drawFrame()
    const mic = (await opening)!
    const second = new FakeStream()
    answer = { stream: second }
    return { mic, first, second }
  }

  it('beside a mic the browser cancels: the same device, with no processing, after its own frame; it ends with the mic', async () => {
    const { mic, first, second } = await openMic()
    const opening = mic.openUnprocessed(() => true)
    expect(askedFor).toHaveLength(1)
    drawn(); drawFrame()
    expect(await opening).toBe(second)
    expect(askedFor[1]).toEqual({ audio: { deviceId: { exact: 'mic-1' }, channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    // Asked for once: a second ask while it is open answers the one that is.
    expect(await mic.openUnprocessed(() => true)).toBe(second)
    expect(askedFor).toHaveLength(2)
    let closed = 0
    mic.closesWith({ close: () => { closed++ } })
    mic.close()
    expect([first.track.readyState, second.track.readyState, closed]).toEqual(['ended', 'ended', 1])
    expect(holds.live).toBe(0)
  })

  it('a mic the browser does not cancel (WebKit, the dictation constraints) opens no second stream', async () => {
    const { mic } = await openMic({ echoCancellation: false, deviceId: 'mic-1' })
    const opening = mic.openUnprocessed(() => true)
    drawn(); drawFrame()
    expect(await opening).toBeNull()
    expect(askedFor, 'the device was asked for once, for the conversation').toHaveLength(1)
    mic.close()
  })

  it('a mic closed before the second stream\'s frame: never asked for', async () => {
    const { mic } = await openMic()
    const opening = mic.openUnprocessed(() => true)
    mic.close()
    drawn(); drawFrame()
    expect(await opening).toBeNull()
    expect(askedFor).toHaveLength(1)
  })

  it('a mic closed while the browser opens the second stream: it is turned off again, none stays live', async () => {
    const { mic, second } = await openMic()
    const opening = mic.openUnprocessed(() => true)
    drawn(); drawFrame()
    expect(askedFor).toHaveLength(2)
    mic.close()
    expect(await opening).toBeNull()
    expect(second.track.readyState).toBe('ended')
    expect(holds.live).toBe(0)
  })

  it.each(['echoCancellation', 'noiseSuppression', 'autoGainControl'])('a second stream the browser still processes (%s) is turned off again: nothing can be subtracted from it', async (kind) => {
    const { mic, first, second } = await openMic()
    second.track.settings = { [kind]: true }
    const opening = mic.openUnprocessed(() => true)
    drawn(); drawFrame()
    expect(await opening).toBeNull()
    expect([first.track.readyState, second.track.readyState]).toEqual(['live', 'ended'])
    mic.close()
  })

  it('a refusal of the second stream leaves the conversation\'s microphone as it was', async () => {
    const { mic, first } = await openMic()
    answer = { error: new Error('NotAllowedError') }
    const opening = mic.openUnprocessed(() => true)
    drawn(); drawFrame()
    await expect(opening).rejects.toThrow('NotAllowedError')
    expect(first.track.readyState).toBe('live')
    expect(holds.live).toBe(1)
    mic.close()
    expect(holds.live).toBe(0)
  })

  it('the second stream goes off alone, with what listens beside it, and the mic stays; what comes to a closed mic is closed at once', async () => {
    const { mic, first, second } = await openMic()
    const opening = mic.openUnprocessed(() => true)
    drawn(); drawFrame()
    await opening
    let closed = 0
    mic.closesWith({ close: () => { closed++ } })
    mic.closeUnprocessed()
    expect([first.track.readyState, second.track.readyState, closed]).toEqual(['live', 'ended', 1])
    expect(holds.live).toBe(1)
    mic.close()
    expect(closed).toBe(1)
    mic.closesWith({ close: () => { closed++ } })
    expect(closed).toBe(2)
  })
})

describe('every capture the page opens goes through openCapture', () => {
  const calls = captureCalls()
  const said = (found: ReturnType<typeof captureCallsIn>) => found.map((c) => `${c.fn} ${c.how} ${c.firstArg} :${c.line}`)

  it('the scan finds calls, not mentions', () => {
    const found = captureCallsIn('x.ts', [
      'import { openCapture } from \'@/utils/capture-open\'',
      'const can = !!navigator.mediaDevices?.getUserMedia',
      '// getUserMedia({ audio: true }) in a comment',
      'const s = await navigator.mediaDevices.getUserMedia({ audio: true })',
      'void navigator.mediaDevices["getDisplayMedia"]({ video: true })',
      'openCapture(cameraVideoConstraints(facing), () => !cancelled)',
      'if (typeof navigator.mediaDevices.getUserMedia === \'function\' && \'getUserMedia\' in navigator.mediaDevices) ok()',
      'const there = md && md.getUserMedia ? 1 : 0',
      'const opened = await md.getUserMedia?.({ video: true })',
    ].join('\n'))
    expect(said(found)).toEqual([
      'getUserMedia call { audio: true } :4',
      'getDisplayMedia call { video: true } :5',
      'openCapture call cameraVideoConstraints(facing) :6',
      'getUserMedia call { video: true } :9',
    ])
  })

  it('reads every kind of source a page can ship, not only TypeScript', () => {
    for (const file of ['x.js', 'x.jsx', 'x.mjs', 'x.cjs', 'x.tsx', 'x.mts', 'x.cts']) {
      expect(said(captureCallsIn(file, 'navigator.mediaDevices.getUserMedia({ audio: true })')), file).toEqual(['getUserMedia call { audio: true } :1'])
    }
  })

  it('knows the opener by its module, under whatever name it is imported', () => {
    expect(said(captureCallsIn('x.ts', [
      'import { openCapture as openMic } from \'@/utils/capture-open\'',
      'const stream = await openMic({ audio: true })',
    ].join('\n')))).toEqual(['openCapture call { audio: true } :2'])
    expect(said(captureCallsIn('x.ts', [
      'import * as capture from \'../utils/capture-open.js\'',
      'const a = await capture.openCapture({ audio: true })',
      'const b = await capture[\'openCapture\']({ video: true })',
    ].join('\n')))).toEqual(['openCapture call { audio: true } :2', 'openCapture call { video: true } :3'])
    // Another function that happens to have the name is not the opener.
    expect(captureCallsIn('x.ts', 'import { openCapture } from \'./somewhere-else\'\nopenCapture({ audio: true })')).toEqual([])
    // An import of types alone opens nothing.
    expect(captureCallsIn('x.ts', 'import type { openCapture } from \'@/utils/capture-open\'')).toEqual([])
  })

  it.each([
    ['the opener kept in a variable', 'import { openCapture } from \'@/utils/capture-open\'\nconst open = openCapture\nopen({ audio: true })', 'openCapture'],
    ['the opener passed on', 'import { openCapture as o } from \'@/utils/capture-open\'\nstart(o)', 'openCapture'],
    ['the opener exported again from the importing file', 'import { openCapture } from \'@/utils/capture-open\'\nexport { openCapture as openMic }', 'openCapture'],
    ['a re-export under another name', 'export { openCapture as openMic } from \'@/utils/capture-open\'', 'openCapture'],
    ['a re-export of the whole module', 'export * from \'./capture-open\'', 'openCapture'],
    ['a dynamic import', 'const m = await import(\'@/utils/capture-open\')\nconst f = m.openCapture\nf({ audio: true })', 'openCapture'],
    ['a require', 'const { openCapture } = require(\'../utils/capture-open\')', 'openCapture'],
    ['the module handed on as a whole', 'import * as capture from \'@/utils/capture-open\'\nuse(capture)', 'openCapture'],
    ['a namespace member kept in a variable', 'import * as capture from \'@/utils/capture-open\'\nconst f = capture.openCapture', 'openCapture'],
    ['getUserMedia through .call', 'navigator.mediaDevices.getUserMedia.call(navigator.mediaDevices, { audio: true })', 'getUserMedia'],
    ['getUserMedia through .apply', 'md.getUserMedia.apply(md, [{ audio: true }])', 'getUserMedia'],
    ['getUserMedia bound', 'const open = md.getUserMedia.bind(md)', 'getUserMedia'],
    ['getUserMedia through Reflect', 'Reflect.apply(md.getUserMedia, md, [{ audio: true }])', 'getUserMedia'],
    ['getUserMedia destructured', 'const { getUserMedia } = navigator.mediaDevices', 'getUserMedia'],
    ['getUserMedia kept in a variable', 'const open = md.getUserMedia || legacy', 'getUserMedia'],
    ['getDisplayMedia kept in a variable', 'const share = navigator.mediaDevices[\'getDisplayMedia\']', 'getDisplayMedia'],
    ['the call written in a string, for a frame', 'frame.srcdoc = \'<script>navigator.mediaDevices.getUserMedia({ audio: true })</script>\'', 'getUserMedia'],
    ['the call written in a template, for a Blob script', 'const worker = new Blob([`const s = await navigator.mediaDevices.getUserMedia(${constraints})`])', 'getUserMedia'],
    ['the call written in a template with no holes, for eval', 'eval(`navigator.mediaDevices.getDisplayMedia ( { video: true } )`)', 'getDisplayMedia'],
    ['the call written in a string, for new Function', 'const open = new Function("return navigator.mediaDevices?.getUserMedia?.({ video: true })")', 'getUserMedia'],
    ['the call written as markup text', 'const page = <script>navigator.mediaDevices.getUserMedia()</script>', 'getUserMedia'],
    ['the call written in a string with the name in brackets', 'frame.srcdoc = "<script>navigator.mediaDevices[\'getUserMedia\']({ audio: true })</script>"', 'getUserMedia'],
    ['the call written in a string through .call', 'const open = new Function("return navigator.mediaDevices.getUserMedia.call(navigator.mediaDevices, { audio: true })")', 'getUserMedia'],
    ['the call written in a string through .apply, the name in brackets', 'const code = `md["getDisplayMedia"].apply(md, [{ video: true }])`', 'getDisplayMedia'],
    ['the call bound in a string', 'const code = \'const open = md.getUserMedia.bind(md)\'', 'getUserMedia'],
  ])('reports %s as a use it cannot read', (_what, source, fn) => {
    const found = captureCallsIn('x.tsx', source)
    expect(found.filter((c) => c.how === 'indirect').map((c) => c.fn), said(found).join('; ')).toContain(fn)
  })

  it('words about the call in a string are not the call, as long as they leave out the parentheses', () => {
    expect(captureCallsIn('x.ts', 'throw new Error(\'getUserMedia is not there: this page is not served over https\')')).toEqual([])
    // Written like the call itself, words cannot be told from code: reported, and the note says what to do.
    expect(captureCallsIn('x.ts', 'log.warn(\'getUserMedia() is not available over http\')').map((c) => c.note)).toEqual([expect.stringContaining('leave out the parentheses')])
  })

  it('reads the page\'s sources and the build\'s own files, and each plugin\'s folder but its build output and its tests', () => {
    const { page, plugins } = scannedFiles()
    expect(page).toEqual(expect.arrayContaining([CAPTURE_OPEN_MODULE, 'web/src/hooks/useSpeechToText.ts', 'web/boot-preload.ts', 'web/vite.config.ts']))
    expect(plugins).toEqual(expect.arrayContaining(['plugin-store/walnut-drawing/src/narration/recorder.ts', 'plugin-store/walnut-drawing/src/web.tsx']))
    expect(plugins.some((f) => f.startsWith('examples/plugins/')), 'the example plugins are read too').toBe(true)
    expect(plugins.filter((f) => /^(plugin-store|examples\/plugins)\/[^/]+\/dist\//.test(f) || f.includes('node_modules'))).toEqual([])
  })

  it('finds the known openers (the scan itself works)', () => {
    expect(captureOpeners(calls)).toEqual(expect.arrayContaining([
      'web/src/hooks/useSpeechToText.ts',
      'web/src/voice/voice-mic.ts',
      'web/src/components/chat/camera/useClipRecorder.ts',
      'web/src/components/chat/camera/useCameraStream.ts',
    ]))
  })

  it('only capture-open.ts asks the browser for a device', () => {
    const direct = calls.filter((c) => c.fn !== 'openCapture' && c.file !== CAPTURE_OPEN_MODULE).map((c) => `${c.file}:${c.line} ${c.fn}`)
    expect(direct, 'open it with openCapture (web/src/utils/capture-open.ts): a device asked for in a press\'s own task holds that press\'s first frame in the Mac app').toEqual([])
  })

  it('every opener is a plain call: nothing kept, passed on, re-exported or imported at run time', () => {
    const hidden = [...calls, ...pluginCaptureCalls()].filter((c) => c.how === 'indirect').map((c) => `${c.file}:${c.line} ${c.fn}: ${c.note}`)
    expect(hidden, 'code that opens a device: write it as openCapture(constraints, wanted) where the device is opened, so the ratchets can read what it opens, who ends it and whether the music is held off. A string that only talks about the call (an error message, help text): leave out the parentheses').toEqual([])
  })

  it('every opener says whether its press still stands: a press taken back opens no device', () => {
    expect(captureCallsIn('x.ts', 'import { openCapture } from \'@/utils/capture-open\'\nopenCapture({ audio: true })').map((c) => c.argCount)).toEqual([1])
    const bare = calls.filter((c) => c.fn === 'openCapture' && c.how === 'call' && c.argCount < 2).map((c) => `${c.file}:${c.line}`)
    expect(bare, 'pass `wanted` as the second argument: it is asked just before the device is').toEqual([])
  })

  it('every use of a wrapper is listed: a new one is a new place that opens a device', () => {
    // The scan itself: a call, a function handed on, and what uses nothing.
    expect(wrapperUsesIn('x.ts', [
      'import { VoiceMic } from \'../voice/voice-mic\'',
      'let mic: VoiceMic | null = null',
      'mic = await VoiceMic.open(ctx, wanted)',
      'const open = VoiceMic.open',
      'start(VoiceMic)',
      '// VoiceMic.open(ctx) in a comment',
    ].join('\n')).map((u) => `${u.wrapper} ${u.how} :${u.line}`)).toEqual(['VoiceMic.open call :3', 'VoiceMic.open passed on :4', 'VoiceMic.open passed on :5'])
    expect(wrapperUsesIn('x.tsx', 'import { openBrowserMic } from \'./narration/recorder\'\nconst deps = { openMic: openBrowserMic }\nvoid openBrowserMic(feed, wanted)')
      .map((u) => `${u.wrapper} ${u.how} :${u.line}`)).toEqual(['openBrowserMic passed on :2', 'openBrowserMic call :3'])

    // Under another name, behind a namespace import, exported again, re-exported, imported at run time, the parent of a class.
    const uses = (file: string, lines: string[]) => wrapperUsesIn(file, lines.join('\n')).map((u) => `${u.wrapper} ${u.how} :${u.line}`)
    expect(uses('web/src/hooks/x.ts', ['import { VoiceMic as Mic } from \'../voice/voice-mic\'', 'await Mic.open(ctx, wanted)'])).toEqual(['VoiceMic.open call :2'])
    expect(uses('web/src/hooks/x.ts', ['import * as voice from \'@/voice/voice-mic\'', 'await voice.VoiceMic.open(ctx, wanted)', 'start(voice)'])).toEqual(['VoiceMic.open call :2', 'VoiceMic.open passed on :3'])
    expect(uses('web/src/voice/index.ts', ['export * from \'./voice-mic\''])).toEqual(['VoiceMic.open passed on :1'])
    expect(uses('web/src/voice/index.ts', ['export { VoiceMic as Mic } from \'./voice-mic\''])).toEqual(['VoiceMic.open passed on :1'])
    expect(uses('web/src/voice/x.ts', ['import { VoiceMic } from \'./voice-mic\'', 'export { VoiceMic }'])).toEqual(['VoiceMic.open passed on :2'])
    expect(uses('web/src/voice/x.ts', ['const m = await import(\'./voice-mic\')'])).toEqual(['VoiceMic.open passed on :1'])
    expect(uses('web/src/voice/x.ts', ['import { VoiceMic } from \'./voice-mic\'', 'export class LoudMic extends VoiceMic {}'])).toEqual(['VoiceMic.open passed on :2'])
    expect(uses('plugin-store/walnut-drawing/src/x.tsx', ['import { openBrowserMic as open } from \'./narration/recorder\'', 'void open(feed, wanted)'])).toEqual(['openBrowserMic call :2'])
    // A type alone uses nothing, and a file of the same name elsewhere is not the wrapper's home.
    expect(uses('web/src/voice/x.ts', ['import type { VoiceMic } from \'./voice-mic\'', 'let mic: VoiceMic | null = null', 'class Box<T extends VoiceMic> {}'])).toEqual([])
    expect(uses('web/src/other/index.ts', ['export * from \'./voice-mic\''])).toEqual([])

    expect(wrapperUses().map((u) => `${u.wrapper} ${u.how} ${u.file}`).sort(), 'a new use of a wrapper opens a device for a press of its own: give it a case in tests/web/capture-press-taken-back.test.ts (pressed, taken back before its frame, never asked for), then list it here').toEqual([
      // The reopen inside a tap, and the first open behind the warm-up.
      'VoiceMic.open call web/src/hooks/useVoiceConversation.ts',
      'VoiceMic.open call web/src/hooks/useVoiceConversation.ts',
      // Handed to the walkthrough recorder, which calls it from its Record press.
      'openBrowserMic passed on plugin-store/walnut-drawing/src/web.tsx',
    ])
  })

  it('names every place a press reaches a device from by the function it is written in, and tells which one asked', () => {
    // Plain calls of the opener: one place each, a second one in the same function told apart.
    const page = captureCallsIn('web/src/a.ts', [
      'import { openCapture } from \'@/utils/capture-open\'',
      'const start = useCallback(async () => {',
      '  await openCapture(c, wanted)',
      '  await openCapture(',
      '    d, wanted)',
      '}, [])',
      'function other() { return openCapture(c, wanted) }',
    ].join('\n'))
    const plain = pressSites(page, [], [])
    expect(plain.map((s) => s.label)).toEqual(['web/src/a.ts start', 'web/src/a.ts start #2', 'web/src/a.ts other'])
    expect(siteAskedFrom([{ file: 'web/src/a.ts', line: 3 }], plain)).toBe('web/src/a.ts start')
    expect(siteAskedFrom([{ file: 'web/src/a.ts', line: 5 }, { file: 'web/src/b.ts', line: 1 }], plain)).toBe('web/src/a.ts start #2')
    expect(siteAskedFrom([{ file: 'web/src/a.ts', line: 9 }], plain)).toBe('asked from web/src/a.ts:9, which is no call the scan found')
    expect(siteAskedFrom([], plain)).toBe('asked from no source of the page or a plugin')

    // A call in a wrapper's home: one place for each call of the wrapper, one more when it is also handed on.
    const home = captureCallsIn('web/src/voice/voice-mic.ts', [
      'import { openCapture } from \'@/utils/capture-open\'',
      'export class VoiceMic { static async open(ctx, wanted) { return openCapture(c, wanted) } }',
    ].join('\n'))
    const called = wrapperUsesIn('web/src/hooks/h.ts', 'import { VoiceMic } from \'../voice/voice-mic\'\nconst reopen = () => VoiceMic.open(ctx, wanted)')
    const kept = wrapperUsesIn('web/src/hooks/k.ts', 'import { VoiceMic } from \'../voice/voice-mic\'\nconst keep = VoiceMic.open')
    const through = pressSites(home, [], called)
    expect(through.map((s) => s.label)).toEqual(['web/src/voice/voice-mic.ts open < web/src/hooks/h.ts reopen'])
    expect(siteAskedFrom([{ file: 'web/src/voice/voice-mic.ts', line: 2 }, { file: 'web/src/hooks/h.ts', line: 2 }], through)).toBe('web/src/voice/voice-mic.ts open < web/src/hooks/h.ts reopen')
    expect(siteAskedFrom([{ file: 'web/src/voice/voice-mic.ts', line: 2 }, { file: 'web/src/x.ts', line: 5 }], through)).toBe('web/src/voice/voice-mic.ts open < a caller the scan does not list (web/src/x.ts:5)')
    const both = pressSites(home, [], [...called, ...kept])
    expect(both.map((s) => s.label)).toEqual(['web/src/voice/voice-mic.ts open < web/src/hooks/h.ts reopen', 'web/src/voice/voice-mic.ts open < handed on'])
    expect(siteAskedFrom([{ file: 'web/src/voice/voice-mic.ts', line: 2 }, { file: 'web/src/x.ts', line: 5 }], both)).toBe('web/src/voice/voice-mic.ts open < handed on')

    // Another call in the wrapper's home, outside the wrapper: a place of its own, however the wrapper is used.
    const beside = captureCallsIn('web/src/voice/voice-mic.ts', [
      'import { openCapture } from \'@/utils/capture-open\'',
      'export class VoiceMic {',
      '  static async open(ctx, wanted) { return openCapture(c, wanted) }',
      '  async openUnprocessed(wanted) { return openCapture(d, wanted) }',
      '}',
    ].join('\n'))
    const two = pressSites(beside, [], called)
    expect(two.map((s) => s.label)).toEqual(['web/src/voice/voice-mic.ts open < web/src/hooks/h.ts reopen', 'web/src/voice/voice-mic.ts openUnprocessed'])
    expect(siteAskedFrom([{ file: 'web/src/voice/voice-mic.ts', line: 4 }, { file: 'web/src/hooks/h.ts', line: 2 }], two)).toBe('web/src/voice/voice-mic.ts openUnprocessed')

    // A stack's product frames, nearest first: the runner's and the tests' own are left out.
    const root = path.resolve(__dirname, '../..')
    expect(productFrames([
      'Error: here',
      `    at openCapture (${root}/tests/web/x.test.ts:9:26)`,
      `    at open (${root}/web/src/voice/voice-mic.ts:86:22)`,
      `    at ${root}/web/src/hooks/useVoiceConversation.ts:129:55`,
      `    at ${root}/node_modules/@vitest/runner/dist/chunk-hooks.js:752:26`,
      `    at ask (${root}/plugin-store/walnut-drawing/src/narration/recorder.ts:365:9)`,
    ].join('\n'))).toEqual([
      { file: 'web/src/voice/voice-mic.ts', line: 86 },
      { file: 'web/src/hooks/useVoiceConversation.ts', line: 129 },
      { file: 'plugin-store/walnut-drawing/src/narration/recorder.ts', line: 365 },
    ])
  })

  it('a wrapper\'s home opens its devices in the calls listed, written as listed', () => {
    const homes = WRAPPERS.map((w) => w.home).filter((home) => home.startsWith('web/'))
    const found: Record<string, string[]> = {}
    for (const c of calls.filter((c) => homes.includes(c.file))) (found[c.file] ??= []).push(`${c.fn} ${c.how} ${c.firstArg}`)
    expect(found, 'a wrapper opens one device for each press of its callers. A second call in its file is a second place that opens a device: open it where it is pressed, or list it here and give it its cases in tests/web/capture-press-taken-back.test.ts').toEqual({
      // The second is the same microphone unprocessed, beside the first (the stop word): no wrapper's call, a place of its own.
      'web/src/voice/voice-mic.ts': ['openCapture call { audio: conversationAudioConstraints() }', 'openCapture call { audio: unprocessedAudioConstraints(deviceId) }'],
    })
  })

  it('every dynamic import of a computed path is listed: what it loads cannot be read here', () => {
    expect(computedImportsIn('x.ts', 'const a = await import(\'./a\')\nconst b = await import(`./${name}.ts`)\nconst c = await import(/* @vite-ignore */ url)')).toEqual([2, 3])
    expect(computedImports(), 'import a module that opens a device by its written path, so the scan reads it. A path that is only known at run time: say here what it loads and why that is read elsewhere').toEqual([
      // A plugin's own module, loaded by its address (one import). A store plugin's source is read by
      // pluginCaptureCalls; a plugin from elsewhere is not in this repository.
      'web/src/plugins/generation.ts',
    ])
  })

  it('the page\'s files that are not modules name no capture call', () => {
    expect(rawCaptureMentions(), 'web/index.html and web/public are served as they are and read by no ratchet: open a device from a module under web/src, through openCapture').toEqual([])
  })

  it('capture-open.ts asks once, for what it was given', () => {
    const own = calls.filter((c) => c.file === CAPTURE_OPEN_MODULE)
    expect(own.map((c) => `${c.fn} ${c.how} ${c.firstArg}`)).toEqual(['getUserMedia call constraints'])
  })
})

describe('a plugin of the store opens a device after the press has drawn, too', () => {
  const calls = pluginCaptureCalls()

  it('a plugin asks the browser for a device only in its listed call, written as listed', () => {
    const found: Record<string, string[]> = {}
    for (const c of calls.filter((c) => c.fn !== 'openCapture')) (found[c.file] ??= []).push(`${c.fn} ${c.how} ${c.firstArg}`)
    expect(found, 'a plugin\'s press draws first as well: ask in the frame after the one that draws its look (one call, inside its afterDrawn), then list the call here and add its opener to OPENERS').toEqual(PLUGIN_OPENERS)
  })

  it('a plugin\'s own tests are left out by their path, and nothing a plugin ships imports one', () => {
    expect(['tests/recorder.ts', 'src/tests/stubs.ts', 'src/narration/recorder.test.ts', 'src/x.test.tsx'].map(isPluginTest)).toEqual([true, true, true, true])
    expect(['src/narration/recorder.ts', 'src/latest.ts', 'src/contests/a.ts', 'src/test.ts'].map(isPluginTest)).toEqual([false, false, false, false])
    expect(pluginTestImportsIn('src/web.tsx', 'import { stub } from \'./recorder.test\'\nimport { a } from \'./recorder\'\nconst m = await import(\'../tests/mic\')')).toEqual(['./recorder.test', '../tests/mic'])
    expect(pluginTestImports(), 'a plugin\'s test file is not read by the scan, so what it ships may not import one: move what it needs into a source file').toEqual([])
  })

  it('every listed plugin file has its opener among the ones the order is tested against', () => {
    expect(OPENERS.length - 1, 'one opener of OPENERS for each file of PLUGIN_OPENERS').toBe(Object.keys(PLUGIN_OPENERS).length)
  })

  it('the Drawing plugin\'s limit is the page\'s', async () => {
    const { MIC_GIVE_UP_MS } = await loadDrawing()
    const { GIVE_UP_MS } = await loadPage()
    expect(MIC_GIVE_UP_MS).toBe(GIVE_UP_MS)
  })

  it('the Drawing plugin asks for a microphone with no echo cancellation', async () => {
    const { openBrowserMic } = await loadDrawing()
    openBrowserMic(() => {}, () => true).catch(() => {})
    drawn(); drawFrame()
    expect(askedFor).toEqual([{ audio: { channelCount: { ideal: 1 }, echoCancellation: false } }])
  })

  it.each([
    ['this browser has no Web Audio', () => {}, 'no Web Audio'],
    ['the audio context cannot be made', () => { vi.stubGlobal('AudioContext', class { constructor() { throw new Error('too many contexts') } }) }, 'too many contexts'],
    ['the stream cannot be read', () => {
      vi.stubGlobal('AudioContext', class { state = 'running'; close = () => Promise.resolve(); createMediaStreamSource() { throw new Error('not a live stream') } })
    }, 'not a live stream'],
  ])('the Drawing plugin turns the microphone off again when a step after the open fails: %s', async (_what, arrange, message) => {
    arrange()
    const { openBrowserMic } = await loadDrawing()
    const opened = openBrowserMic(() => {}, () => true)
    opened.catch(() => {})
    drawn(); drawFrame()
    await expect(opened).rejects.toThrow(message)
    expect(answer.stream!.track.readyState, 'no microphone is left on with no owner').toBe('ended')
  })
})
