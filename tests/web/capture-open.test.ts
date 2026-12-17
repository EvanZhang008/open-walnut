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
 * plugins are read too: each asks from one listed file, held to the same order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPTURE_OPEN_MODULE, captureCalls, captureCallsIn, captureOpeners, pluginCaptureCalls } from './capture-open-scan'

/**
 * A plugin of the store runs in the page and cannot import the page's opener, so the one file of a
 * plugin that asks the browser for a device is listed here, and its order is tested below. A new
 * one: wait for the frame the same way (see the Drawing plugin's openBrowserMic), list it, and
 * give it the same test.
 */
const PLUGIN_OPENERS = ['plugin-store/walnut-drawing/src/narration/recorder.ts']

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
/** What ran, in order: the device being asked for, and the frames and tasks around it. */
let order: string[] = []
let visibility: 'visible' | 'hidden' = 'visible'
type Answer = { stream?: object; error?: unknown; throws?: unknown }
let answer: Answer = {}
/** A frame's callbacks are running, and this one was asked for from a frame's callbacks (the gesture's way through WebKit). */
let inFrame = false
let inFrameAskedFromFrame = false

beforeEach(() => {
  // A fresh copy of the page's code for every test: its one task queue starts empty.
  vi.resetModules()
  frames = []
  tasks = []
  order = []
  visibility = 'visible'
  answer = { stream: { id: 'stream' } }
  inFrame = false
  inFrameAskedFromFrame = false
  vi.useFakeTimers()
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
        order.push(`asked ${JSON.stringify(constraints)}${inFrame && inFrameAskedFromFrame ? ' in the next frame\'s callbacks' : inFrame ? ' in the first frame\'s callbacks' : ''}`)
        if (answer.throws) throw answer.throws
        return answer.error ? Promise.reject(answer.error) : Promise.resolve(answer.stream)
      },
    },
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const load = async () => (await import('../../web/src/utils/capture-open')).openCapture
const AUDIO = { audio: true }
const ASKED = 'asked {"audio":true}'

describe('a device is asked for after the press has drawn', () => {
  it('asks in the frame after the press\'s frame is drawn: not in the press\'s task, not in that frame, not in the task after it', async () => {
    const openCapture = await load()
    const opened = openCapture(AUDIO)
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
    expect(order.slice(3)).toEqual([`${ASKED} in the next frame's callbacks`])
    await expect(opened).resolves.toEqual({ id: 'stream' })
  })

  it('a frame that starts before the task after the first has run does not ask: the one after does', async () => {
    // Chromium does this (2026-12-17, a test host: a stub microphone that held the page 250 ms was asked
    // for in the second frame, and 4 of 5 presses read their first frame only after the hold).
    const openCapture = await load()
    void openCapture(AUDIO)
    drawFrame()
    drawFrame()
    drawFrame()
    expect(order, 'the press\'s frame is not read as drawn yet').toEqual([])
    runTasks()
    expect(order, 'and the task itself does not ask: it carries no gesture').toEqual([])
    drawFrame()
    expect(order).toEqual([`${ASKED} in the next frame's callbacks`])
  })

  it('asks after 250 ms when the shown page draws no frame', async () => {
    const openCapture = await load()
    const opened = openCapture(AUDIO)
    vi.advanceTimersByTime(249)
    expect(order).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order).toEqual([ASKED])
    // Frames that come late ask no second time.
    drawFrame()
    drawFrame()
    vi.advanceTimersByTime(300)
    expect(order).toHaveLength(1)
    await expect(opened).resolves.toEqual({ id: 'stream' })
  })

  it('asks after 250 ms when one frame was drawn and the next does not come', async () => {
    const openCapture = await load()
    void openCapture(AUDIO)
    drawn()
    vi.advanceTimersByTime(249)
    expect(order).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order).toEqual([ASKED])
  })

  it('does not ask under a frame that is still on its way out: the timer waits until it is drawn', async () => {
    const openCapture = await load()
    void openCapture(AUDIO)
    // The frame has started (a slow redraw) and is not read as drawn when the 250 ms are over.
    drawFrame()
    vi.advanceTimersByTime(400)
    expect(order).toEqual([])
    runTasks()
    vi.advanceTimersByTime(16)
    expect(order).toEqual([ASKED])
  })

  it('asks a second after the press even when its frame is never read as drawn: the mic does not stay shut for good', async () => {
    const openCapture = await load()
    const opened = openCapture(AUDIO)
    drawFrame()
    vi.advanceTimersByTime(900)
    expect(order).toEqual([])
    vi.advanceTimersByTime(200)
    expect(order).toEqual([ASKED])
    await expect(opened).resolves.toEqual({ id: 'stream' })
  })

  it('asks at once on a hidden page, which draws no frame', async () => {
    visibility = 'hidden'
    const openCapture = await load()
    const opened = openCapture(AUDIO)
    expect(order).toEqual([ASKED])
    await expect(opened).resolves.toEqual({ id: 'stream' })
  })

  it('never opens a device nobody wants any more: the answer is null', async () => {
    const openCapture = await load()
    let wanted = true
    const opened = openCapture(AUDIO, () => wanted)
    // The press is taken back before its frame is drawn.
    wanted = false
    drawn()
    drawFrame()
    vi.advanceTimersByTime(300)
    await expect(opened).resolves.toBeNull()
    expect(order, 'the device was never asked for').toEqual([])
  })

  it('asks `wanted` only at the moment it would open the device', async () => {
    const openCapture = await load()
    const wanted = vi.fn(() => true)
    void openCapture(AUDIO, wanted)
    expect(wanted).not.toHaveBeenCalled()
    drawn()
    expect(wanted).not.toHaveBeenCalled()
    drawFrame()
    expect(wanted).toHaveBeenCalledTimes(1)
    expect(order).toHaveLength(1)
  })

  it('passes on a refusal, and a call that throws, as a rejection', async () => {
    const openCapture = await load()
    answer = { error: new DOMException('denied', 'NotAllowedError') }
    const refused = openCapture(AUDIO)
    drawn(); drawFrame()
    await expect(refused).rejects.toMatchObject({ name: 'NotAllowedError' })

    answer = { throws: new TypeError('no constraints') }
    const threw = openCapture(AUDIO)
    drawn(); drawFrame()
    await expect(threw).rejects.toBeInstanceOf(TypeError)
  })
})

describe('every capture the page opens goes through openCapture', () => {
  const calls = captureCalls()

  it('the scan finds calls, not mentions', () => {
    const found = captureCallsIn('x.ts', [
      'const can = !!navigator.mediaDevices?.getUserMedia',
      '// getUserMedia({ audio: true }) in a comment',
      'const s = await navigator.mediaDevices.getUserMedia({ audio: true })',
      'void navigator.mediaDevices["getDisplayMedia"]({ video: true })',
      'openCapture(cameraVideoConstraints(facing), () => !cancelled)',
    ].join('\n'))
    expect(found.map((c) => `${c.fn} ${c.firstArg} :${c.line}`)).toEqual([
      'getUserMedia { audio: true } :3',
      'getDisplayMedia { video: true } :4',
      'openCapture cameraVideoConstraints(facing) :5',
    ])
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
    const direct = calls.filter((c) => c.fn !== 'openCapture' && c.file !== CAPTURE_OPEN_MODULE).map((c) => `${c.file}:${c.line} ${c.fn}(`)
    expect(direct, 'open it with openCapture (web/src/utils/capture-open.ts): a device asked for in a press\'s own task holds that press\'s first frame in the Mac app').toEqual([])
  })

  it('capture-open.ts asks once, for what it was given', () => {
    const own = calls.filter((c) => c.file === CAPTURE_OPEN_MODULE)
    expect(own.map((c) => `${c.fn} ${c.firstArg}`)).toEqual(['getUserMedia constraints'])
  })
})

describe('a plugin of the store opens a device after the press has drawn, too', () => {
  const calls = pluginCaptureCalls()

  it('only the listed file of a plugin asks the browser for a device', () => {
    const files = [...new Set(calls.filter((c) => c.fn !== 'openCapture').map((c) => c.file))].sort()
    expect(files, 'a plugin\'s press draws first as well: ask in the frame after the one that draws its look, then list the file here with a test of that order').toEqual(PLUGIN_OPENERS)
  })

  it('the Drawing plugin asks for its microphone in the frame after the one that draws "Starting…"', async () => {
    const { openBrowserMic } = await import('../../plugin-store/walnut-drawing/src/narration/recorder')
    // The answer is a stream with no Web Audio behind it: the opener then fails, after it asked.
    answer = { stream: { getTracks: () => [] } }
    const opened = openBrowserMic(() => {})
    opened.catch(() => {})
    order.push('press handled')
    await Promise.resolve()
    drawFrame()
    // A second frame before the first is read as drawn asks nothing either.
    drawFrame()
    order.push('frame 1 drawn')
    runTasks()
    vi.advanceTimersByTime(0)
    await Promise.resolve()
    expect(order, 'not in the press\'s task, not in the frame that draws its look, not in the task after it').toEqual(['press handled', 'frame 1 drawn'])
    drawFrame()
    expect(order).toHaveLength(3)
    expect(order[2]).toMatch(/^asked \{"audio":\{.*"echoCancellation":false.*\}\} in the next frame's callbacks$/)
    await expect(opened).rejects.toThrow('no Web Audio')
  })

  it('the Drawing plugin asks after 250 ms when no frame comes, at once on a hidden page, and a second after the press at the latest', async () => {
    const { openBrowserMic } = await import('../../plugin-store/walnut-drawing/src/narration/recorder')
    answer = { stream: { getTracks: () => [] } }
    openBrowserMic(() => {}).catch(() => {})
    vi.advanceTimersByTime(249)
    expect(order).toEqual([])
    vi.advanceTimersByTime(1)
    expect(order).toHaveLength(1)
    drawn(); drawFrame()
    expect(order, 'frames that come late ask no second time').toHaveLength(1)

    visibility = 'hidden'
    openBrowserMic(() => {}).catch(() => {})
    expect(order).toHaveLength(2)

    // A frame that started and is never read as drawn: asked a second after the press.
    visibility = 'visible'
    openBrowserMic(() => {}).catch(() => {})
    drawFrame()
    vi.advanceTimersByTime(900)
    expect(order).toHaveLength(2)
    vi.advanceTimersByTime(200)
    expect(order).toHaveLength(3)
  })
})
