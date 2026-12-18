/**
 * Presses on the mic in any order, against the real dictation hook (web/src/hooks/useSpeechToText.ts)
 * drawn by the real React: press, press again at once, press while the microphone is slow to
 * open, a page that goes away mid-start (the hook unmounts) and comes back, a send that waits for
 * the words, a hidden page, a microphone that is refused or fails.
 * Each run is a seeded sequence of those steps; a failure names its seed and its steps, and
 * `MIC_FUZZ_SEED=<n> bun run test:focus tests/web/mic-press-fuzz.test.ts` replays that one alone.
 *
 * What must hold after every step:
 *   - the microphone is asked for only after a whole frame was drawn since the press that
 *     started it, and the task after that frame has run (or the opener's limit after the press
 *     passed, or the page was hidden): the press's starting look is on the page first, and read as
 *     drawn (web/src/utils/capture-open.ts; 2026-12-17, the Mac app drew no frame while it opened
 *     the microphone, so a dictation start missed its first frame);
 *   - it is asked for inside a frame's callback or a timer, never in the task that reads the
 *     frame as drawn (WebKit hands the press's gesture on to the first two only);
 *   - it is asked for at most once for each start, and never for a start that was taken back
 *     (the starting look is off) or whose box is gone;
 *   - the press that starts shows the starting look in its own commit;
 *   - at most one microphone stream is open, and one is open exactly while a take records;
 *   - the music is held off exactly while the mic is opening or recording;
 * and once everything has settled: every stream the microphone gave is ended, no recorder, no
 * hold and no take is left, and every send that waited for the words was answered.
 *
 * The microphone, the recorder and the STT API are stand-ins at their edges; frames, tasks and the
 * clock run only when a step runs them.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { UseSpeechToTextReturn } from '../../web/src/hooks/useSpeechToText'

// The page reads a frame as drawn in a task (a MessageChannel message, client-budgets.ts). Those
// tasks are this file's own, apart from its timers, so a microphone asked for inside one is told
// from one asked for inside a timer: set before the page's code is loaded, and again for every test.
class FakeChannel {
  port1: { onmessage: (() => void) | null; close: () => void } = { onmessage: null, close: () => {} }
  port2 = { postMessage: () => { world.tasks.push(() => this.port1.onmessage?.()) } }
}
vi.stubGlobal('MessageChannel', FakeChannel)

const holds = { live: 0 }
/**
 * Starts of a new opening: the hook warms the engine up only when a press begins one (not when a
 * press takes a start back, or wants it again), and before it asks for the microphone. `onStart`
 * notes the press at that moment, so a microphone asked for in the same task is judged against it.
 */
const starts: { count: number; onStart: (() => void) | null } = { count: 0, onStart: null }
vi.mock('@/api/stt', () => ({
  transcribeAudio: async () => ({ text: 'the words', durationMs: 1 }),
  draftTranscribe: async () => ({ text: '' }),
  saveRecording: async () => ({ recordingId: 'rec-1', debugAudioPath: null }),
  retranscribeRecording: async () => ({ text: 'the words', durationMs: 1 }),
  warmupStt: () => { starts.count++; starts.onStart?.() },
  isRetryableDraftFailure: () => true,
  sttFailureMessage: (e: unknown) => String(e),
  SttTranscribeError: class extends Error {},
}))
vi.mock('@/api/media-hold', () => ({
  acquireMediaHold: () => {
    let released = false
    holds.live++
    return { release() { if (!released) { released = true; holds.live-- } } }
  },
}))
vi.mock('@/api/stt-take-ahead', () => ({
  TakeAhead: class { finish() { return 'take-1' } drop() {} },
  formatOfMime: () => 'webm',
}))
vi.mock('@/utils/blob-base64', () => ({ blobToBase64: async () => 'AAAA' }))
vi.mock('@/utils/voice-status', () => ({ setVoiceStatus: () => {} }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useSpeechToText } = await import('../../web/src/hooks/useSpeechToText')
/**
 * The opener's limit: how long after the press it asks at the latest (GIVE_UP_MS in
 * web/src/utils/capture-open.ts; the first test below holds this number to it). Written here, not
 * imported at the top: on a tree without the opener this file still runs, and fails on the order.
 */
const GIVE_UP_MS = 800
const { liveTakeCount } = await import('../../web/src/utils/dictation-live')

// ── the stand-ins ──

class FakeTrack {
  readyState: 'live' | 'ended' = 'live'
  label = 'mic'
  muted = false
  stop() { this.readyState = 'ended' }
  addEventListener() {}
  getSettings() { return {} }
}
class FakeStream {
  readonly track = new FakeTrack()
  getTracks() { return [this.track] }
  getAudioTracks() { return [this.track] }
}
class FakeRecorder {
  static isTypeSupported() { return true }
  static made: FakeRecorder[] = []
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm;codecs=opus'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((e: Event) => void) | null = null
  constructor() { FakeRecorder.made.push(this) }
  start() { this.state = 'recording' }
  requestData() {}
  addEventListener() {}
  stop() {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    // As a browser does: the last chunk, then the stop event, after the call returns.
    queueMicrotask(() => { this.ondataavailable?.({ data: new Blob([new Uint8Array(4096)]) }); this.onstop?.() })
  }
}

type Outcome = 'grant' | 'deny' | 'fail'
interface MicCall { outcome: Outcome; settle: (() => void) | null; stream: FakeStream | null; okToAsk: boolean; why: string }
/** The press that started an opening: when, how many frames were drawn by then, whether a later frame's task has run, and how often the microphone was asked for since. */
interface StartPress { at: number; framesDrawn: number; hidden: boolean; readAsDrawn: boolean; asks: number }

/** One run's world: the clock, the frames, the microphone's calls, and the hook's host. */
interface World {
  frames: Array<() => void>
  /** Tasks posted through a MessageChannel, run by a tick before its timers. */
  tasks: Array<() => void>
  /** What is running now: a frame's callbacks, a posted task, a timer. */
  running: 'frame' | 'task' | 'timer' | null
  /** Frames drawn whole (their callbacks have run). */
  framesDrawn: number
  hidden: boolean
  calls: MicCall[]
  streams: FakeStream[]
  /** How the next microphone call answers, set by a step. */
  next: { outcome: Outcome; now: boolean }
  /** The press that started the opening in progress: when, and how many frames were drawn by then. */
  startPress: StartPress | null
  api: { current: UseSpeechToTextReturn | null }
  transcribed: string[]
  waits: Array<{ settled: boolean }>
  trace: string[]
}

let world: World

function Host({ api, transcribed }: { api: World['api']; transcribed: string[] }) {
  const stt = useSpeechToText({ onTranscribe: (t) => { transcribed.push(t) } })
  api.current = stt
  const look = [stt.micOpening && 'opening', stt.isRecording && 'recording', stt.isTranscribing && 'transcribing'].filter(Boolean).join(' ')
  return createElement('button', { className: look })
}

beforeAll(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  holds.live = 0
  starts.count = 0
  starts.onStart = () => { world.startPress = { at: performance.now(), framesDrawn: world.framesDrawn, hidden: world.hidden, readAsDrawn: false, asks: 0 } }
  FakeRecorder.made = []
  world = freshWorld()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.stubGlobal('MessageChannel', FakeChannel)
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { world.frames.push(cb); return world.frames.length })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (world.hidden ? 'hidden' : 'visible') })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () => {
        const press = world.startPress
        const framesSince = press ? world.framesDrawn - press.framesDrawn : -1
        const msSince = press ? performance.now() - press.at : -1
        if (press) press.asks++
        // A press on a hidden page asks in its own task, before its look is committed: nothing to draw first.
        const atOnce = !!press?.hidden
        // The press's look is drawn, and read as drawn, before the microphone is asked for.
        const drawnFirst = !!press && ((framesSince >= 1 && press.readAsDrawn) || msSince >= GIVE_UP_MS)
        // Where WebKit hands the press's gesture on: a frame's callback or a timer, not a posted task.
        const withGesture = world.running === 'frame' || world.running === 'timer'
        // Still wanted: the box is there and shows the starting look (a start taken back shows none).
        const wanted = root !== null && !!world.api.current?.micOpening
        const okToAsk = !!press && press.asks === 1 && (atOnce || (drawnFirst && withGesture && wanted))
        const call: MicCall = {
          outcome: world.next.outcome, settle: null, stream: null, okToAsk,
          why: `frames drawn since the press ${framesSince}, read as drawn ${press?.readAsDrawn ?? false}, ms since it ${Math.round(msSince)}, asked inside ${world.running ?? 'the press\'s task'}, asks for this start ${press?.asks ?? 0}, starting look ${wanted ? 'on' : 'off'}`,
        }
        world.calls.push(call)
        return new Promise<FakeStream>((resolve, reject) => {
          const settle = () => {
            call.settle = null
            if (call.outcome === 'grant') { call.stream = new FakeStream(); world.streams.push(call.stream); resolve(call.stream) }
            else if (call.outcome === 'deny') reject(new DOMException('denied', 'NotAllowedError'))
            else reject(new Error('Could not start audio source'))
          }
          if (world.next.now) settle()
          else call.settle = settle
        })
      },
    },
  })
})

afterEach(async () => {
  if (root) { const r = root; root = null; await act(async () => { r.unmount() }) }
  // The page's one task queue hands out a callback for each message: none is dropped between tests.
  for (const task of world.tasks.splice(0)) task()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// ── the steps ──

const freshWorld = (): World => ({
  frames: [], tasks: [], running: null, framesDrawn: 0, hidden: false, calls: [], streams: [], next: { outcome: 'grant', now: true },
  startPress: null, api: { current: null }, transcribed: [], waits: [], trace: [],
})
/** Runs `fn` as a frame's callbacks, a posted task or a timer, so a microphone asked for inside it is known by where. */
const inside = async (what: World['running'], fn: () => void) => {
  await act(async () => {
    world.running = what
    try { fn() } finally { world.running = null }
  })
}
const drawFrame = () => inside('frame', () => {
  const due = world.frames
  world.frames = []
  for (const f of due) f()
  world.framesDrawn++
})
const runTasks = () => inside('task', () => {
  const due = world.tasks
  world.tasks = []
  for (const t of due) t()
})
const runTimers = (ms: number) => inside('timer', () => { vi.advanceTimersByTime(ms) })

/** Lets promise chains run to their end inside React's act, so every state they set is committed. */
const flush = async () => { await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }) }
const mount = async () => {
  root = createRoot(document.getElementById('root')!)
  await act(async () => { root!.render(createElement(Host, { api: world.api, transcribed: world.transcribed })) })
}
const unmount = async () => {
  const r = root
  root = null
  await act(async () => { r?.unmount() })
}
const stt = () => world.api.current!
const liveStreams = () => world.streams.filter((s) => s.track.readyState === 'live').length
const liveRecorders = () => FakeRecorder.made.filter((r) => r.state === 'recording').length

type Step =
  | { kind: 'press' } | { kind: 'frame' } | { kind: 'tick'; ms: number } | { kind: 'answer' }
  | { kind: 'mic'; outcome: Outcome; now: boolean } | { kind: 'leave-and-return' } | { kind: 'discard' }
  | { kind: 'send-waits' } | { kind: 'hide' } | { kind: 'show' }

const say = (s: Step) => s.kind === 'tick' ? `tick ${s.ms}` : s.kind === 'mic' ? `mic ${s.outcome} ${s.now ? 'at once' : 'when answered'}` : s.kind

async function run(step: Step): Promise<void> {
  world.trace.push(say(step))
  switch (step.kind) {
    case 'press': {
      // The button is disabled while a take is being transcribed.
      if (stt().isTranscribing) { world.trace[world.trace.length - 1] += ' (disabled)'; return }
      const before = starts.count
      await act(async () => { void stt().toggleRecording() })
      if (starts.count > before) {
        // The press that starts shows the starting look in its own commit (a hidden page opens at
        // once, so it may already record, or already say why it cannot).
        expect(stt().micOpening || stt().isRecording || !!stt().error, 'the press shows the starting look at once').toBe(true)
      }
      break
    }
    case 'frame':
      await drawFrame()
      break
    case 'tick': {
      // A task after a frame drawn since the press reads that frame as drawn (the test's own mark,
      // made before the page's tasks of this tick run: a measure's task is queued ahead of the page's).
      const press = world.startPress
      if (press && world.framesDrawn > press.framesDrawn) press.readAsDrawn = true
      await runTasks()
      await runTimers(step.ms)
      break
    }
    case 'answer': {
      const pending = world.calls.find((c) => c.settle)
      if (pending) await act(async () => { pending.settle!() })
      break
    }
    case 'mic': world.next = { outcome: step.outcome, now: step.now }; break
    case 'leave-and-return': await unmount(); await flush(); await mount(); break
    case 'discard': await act(async () => { stt().discardRecording() }); break
    case 'send-waits': {
      const wait = { settled: false }
      world.waits.push(wait)
      await act(async () => { void stt().finishRecording().then(() => { wait.settled = true }) })
      break
    }
    case 'hide': world.hidden = true; break
    case 'show': world.hidden = false; break
  }
  await flush()
}

function check(where: string): void {
  const asked = world.calls.filter((c) => !c.okToAsk)
  expect(asked.map((c) => c.why), `${where}: the microphone was asked for before the press's frame was drawn`).toEqual([])
  expect(liveStreams(), `${where}: open microphone streams`).toBe(liveRecorders())
  expect(liveRecorders(), `${where}: recorders recording`).toBe(stt().isRecording ? 1 : 0)
  expect(holds.live, `${where}: the music is held off while the mic opens or records`).toBe(stt().micOpening || stt().isRecording ? 1 : 0)
}

/** Everything still on its way arrives, and a take still recording is stopped. */
async function settle(): Promise<void> {
  world.trace.push('settle')
  world.hidden = false
  for (let i = 0; i < 12; i++) {
    for (const c of world.calls) if (c.settle) await act(async () => { c.settle!() })
    await run({ kind: 'frame' })
    await run({ kind: 'tick', ms: 300 })
    world.trace.length -= 2
  }
  if (stt().micOpening && !stt().isRecording) await run({ kind: 'press' })
  if (stt().isRecording) await run({ kind: 'press' })
  for (let i = 0; i < 4; i++) { await runTasks(); await runTimers(300); await flush() }
}

// ── the sequences ──

function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TICKS = [0, 1, 5, 16, 60, 250, 300, 800]
function nextStep(rand: () => number): Step {
  const r = rand()
  if (r < 0.30) return { kind: 'press' }
  if (r < 0.48) return { kind: 'frame' }
  if (r < 0.64) return { kind: 'tick', ms: TICKS[Math.floor(rand() * TICKS.length)]! }
  if (r < 0.74) return { kind: 'answer' }
  if (r < 0.84) {
    const o = rand()
    return { kind: 'mic', outcome: o < 0.6 ? 'grant' : o < 0.8 ? 'deny' : 'fail', now: rand() < 0.5 }
  }
  if (r < 0.89) return { kind: 'leave-and-return' }
  if (r < 0.92) return { kind: 'discard' }
  if (r < 0.96) return { kind: 'send-waits' }
  return rand() < 0.5 ? { kind: 'hide' } : { kind: 'show' }
}

async function sequence(seed: number, steps: number): Promise<void> {
  const rand = prng(seed)
  await mount()
  try {
    for (let i = 0; i < steps; i++) {
      await run(nextStep(rand))
      check(`seed ${seed}, step ${i + 1}`)
    }
    await settle()
    check(`seed ${seed}, settled`)
    expect(stt().micOpening, `seed ${seed}: nothing is opening once settled`).toBe(false)
    expect(stt().isRecording, `seed ${seed}: nothing records once settled`).toBe(false)
    expect(world.streams.map((st) => st.track.readyState), `seed ${seed}: every stream the microphone gave is ended`).toEqual(world.streams.map(() => 'ended'))
    expect(holds.live, `seed ${seed}: the music is given back`).toBe(0)
    expect(liveTakeCount(), `seed ${seed}: the page holds no take`).toBe(0)
    expect(world.waits.filter((w) => !w.settled).length, `seed ${seed}: every send that waited was answered`).toBe(0)
    await unmount()
    await flush()
    // What was still posted or timed runs out: nothing is asked for once the box is gone.
    const asked = world.calls.length
    await runTasks()
    await drawFrame()
    await runTasks()
    await runTimers(GIVE_UP_MS + 300)
    await flush()
    expect(world.calls.length, `seed ${seed}: the microphone is not asked for once the box is gone`).toBe(asked)
    expect(liveStreams(), `seed ${seed}: no stream after the box is gone`).toBe(0)
    expect(holds.live, `seed ${seed}: no hold after the box is gone`).toBe(0)
  } catch (err) {
    (err as Error).message += `\n  replay: MIC_FUZZ_SEED=${seed}\n  steps: ${world.trace.join(' | ')}`
    throw err
  }
}

const ONE = process.env.MIC_FUZZ_SEED ? Number(process.env.MIC_FUZZ_SEED) : null
const SEEDS = ONE !== null ? [ONE] : Array.from({ length: 300 }, (_, i) => 20261217 + i)
const STEPS = 60

describe('presses on the mic in any order', () => {
  // The named cases, as fixed sequences, so each is run whatever the seeds draw.
  const named: Array<[string, Step[]]> = [
    ['two presses in one go (on, then off, before any frame)', [{ kind: 'press' }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }]],
    ['three presses in one go (on, off, on)', [{ kind: 'press' }, { kind: 'press' }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'tick', ms: 0 }]],
    ['a press, then the page goes away before its frame', [{ kind: 'press' }, { kind: 'leave-and-return' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }]],
    ['a slow microphone, stopped before it opens', [{ kind: 'mic', outcome: 'grant', now: false }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'tick', ms: 60 }, { kind: 'press' }, { kind: 'answer' }]],
    ['a slow microphone, stopped and wanted again before it opens', [{ kind: 'mic', outcome: 'grant', now: false }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'press' }, { kind: 'press' }, { kind: 'answer' }]],
    ['a refused microphone, then a second try', [{ kind: 'mic', outcome: 'deny', now: true }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'mic', outcome: 'grant', now: true }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }]],
    ['a microphone that fails to start', [{ kind: 'mic', outcome: 'fail', now: false }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'answer' }]],
    ['a send that waits for a take', [{ kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }, { kind: 'send-waits' }]],
    ['a press on a hidden page', [{ kind: 'hide' }, { kind: 'press' }, { kind: 'show' }, { kind: 'frame' }]],
    ['a shown page whose first frame comes late', [{ kind: 'press' }, { kind: 'tick', ms: 250 }, { kind: 'tick', ms: 300 }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }]],
    ['a shown page that draws no frame', [{ kind: 'press' }, { kind: 'tick', ms: 300 }, { kind: 'tick', ms: 300 }, { kind: 'tick', ms: 300 }]],
    ['a start taken back and wanted again before its frame', [{ kind: 'press' }, { kind: 'press' }, { kind: 'press' }, { kind: 'frame' }, { kind: 'tick', ms: 0 }, { kind: 'frame' }]],
  ]

  it('judges the limit by the opener\'s own number', async () => {
    expect(GIVE_UP_MS).toBe((await import('../../web/src/utils/capture-open')).GIVE_UP_MS)
  })

  it.each(named)('%s', async (_name, steps) => {
    await mount()
    for (const [i, step] of steps.entries()) {
      await run(step)
      check(`step ${i + 1} (${say(step)})`)
    }
    await settle()
    check('settled')
    expect(liveStreams()).toBe(0)
    expect(holds.live).toBe(0)
    expect(liveTakeCount()).toBe(0)
    expect(world.waits.every((w) => w.settled)).toBe(true)
  })

  it('a press taken back before its frame never opens the microphone', async () => {
    await mount()
    await run({ kind: 'press' })
    await run({ kind: 'press' })
    await run({ kind: 'frame' })
    await run({ kind: 'tick', ms: 0 })
    await run({ kind: 'frame' })
    await run({ kind: 'tick', ms: GIVE_UP_MS + 300 })
    expect(world.calls, 'the microphone was never asked for').toHaveLength(0)
    expect(stt().micOpening).toBe(false)
  })

  it('a page that goes away before the press\'s frame never opens the microphone', async () => {
    await mount()
    await run({ kind: 'press' })
    await unmount()
    await flush()
    await drawFrame()
    await runTasks()
    await drawFrame()
    await runTimers(GIVE_UP_MS + 300)
    await flush()
    expect(world.calls, 'the microphone was never asked for').toHaveLength(0)
    expect(holds.live).toBe(0)
    await mount()
  })

  it('a first frame that comes late is drawn before the microphone is asked for, and a page that draws none is asked at the limit', async () => {
    await mount()
    await run({ kind: 'press' })
    await run({ kind: 'tick', ms: 300 })
    await run({ kind: 'tick', ms: 300 })
    expect(world.calls, `not asked ${600} ms after the press with no frame drawn`).toHaveLength(0)
    await run({ kind: 'frame' })
    await run({ kind: 'tick', ms: 0 })
    expect(world.calls).toHaveLength(0)
    await run({ kind: 'frame' })
    expect(world.calls).toHaveLength(1)
    check('late first frame')
    await run({ kind: 'press' })
    await flush()

    await run({ kind: 'press' })
    await run({ kind: 'tick', ms: GIVE_UP_MS - 1 })
    expect(world.calls).toHaveLength(1)
    await run({ kind: 'tick', ms: 1 })
    expect(world.calls).toHaveLength(2)
    check('no frame at all')
  })

  it(`holds over ${SEEDS.length} seeded sequences of ${STEPS} steps`, async () => {
    for (const seed of SEEDS) {
      await sequence(seed, STEPS)
      // A fresh world for the next seed.
      holds.live = 0
      FakeRecorder.made = []
      world = freshWorld()
    }
  }, 120_000)
})
