/**
 * The stop word's listener (web/src/voice/stop-word-listener.ts): the wiring between the audio
 * graph, the worker and the speech engine. The rules themselves are in stop-word.test.ts.
 *
 * The class this guards: nothing of a listener stays behind (a worker, a processor on the audio
 * thread, a connection to what the page plays) however it ends: closed, half built, or ended by
 * itself because the engine does not read its clips. And the person is told while the engine
 * refuses the clips, and no longer once it reads one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const engine = {
  calls: 0,
  /** What went to the engine beyond the clip, its format, the deadline and a language, per call: nothing. */
  extra: [] as unknown[][],
  /** The language each call named (undefined: the one set for dictation). */
  languages: [] as unknown[],
  /** The engine's words, or its words with the language it says it read them in. */
  answer: (async () => '') as (signal: AbortSignal, language?: unknown) => Promise<string | { text: string; language?: string }>,
}
/** The server's own answer that it will not read the clip (the page's class, as the listener tells a refusal by it). */
class SttDraftError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
vi.mock('@/api/stt', () => ({
  SttDraftError,
  ownEngineTranscribe: (_audio: string, _format: string, signal: AbortSignal, language: unknown, ...extra: unknown[]) => {
    engine.calls++; engine.extra.push(extra); engine.languages.push(language)
    return engine.answer(signal, language).then((words) => (typeof words === 'string' ? { text: words } : words))
  },
}))
vi.mock('@/utils/blob-base64', () => ({ blobToBase64: async () => 'AAAA' }))
/** The info lines the listener wrote: [what, its numbers]; and its warnings. */
const logged: Array<[string, Record<string, unknown>]> = []
const warned: Array<[string, Record<string, unknown>]> = []
vi.mock('@/utils/log', () => ({ log: { info: (_area: string, what: string, more: Record<string, unknown>) => { logged.push([what, more]) }, warn: (_area: string, what: string, more: Record<string, unknown>) => { warned.push([what, more]) }, error: () => {}, debug: () => {} } }))

const { StopWordListener } = await import('../../../web/src/voice/stop-word-listener')

class FakeWorker {
  static made: FakeWorker[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  terminated = false
  posted: unknown[] = []
  constructor(readonly url: unknown, readonly options: unknown) { FakeWorker.made.push(this) }
  postMessage(message: unknown) { this.posted.push(message) }
  terminate() { this.terminated = true }
}
class FakeTapNode {
  static made: FakeTapNode[] = []
  static fails = false
  readonly port = { posted: [] as unknown[], postMessage(message: unknown) { this.posted.push(message) } }
  constructor(readonly ctx: unknown, readonly name: string, readonly options: unknown) {
    if (FakeTapNode.fails) throw new Error('no such processor')
    FakeTapNode.made.push(this)
  }
}
class FakeChannel { port1 = { side: 1 }; port2 = { side: 2 } }

/** An audio context whose worklet module loads, or fails as `loads` says for each try in order. */
function context(loads: Array<'ok' | 'fails'> = ['ok'], over: Record<string, unknown> = {}) {
  const added: string[] = []
  const source = { connected: [] as unknown[][], disconnected: 0, connect(...to: unknown[]) { this.connected.push(to) }, disconnect() { this.disconnected++ } }
  const ctx = {
    sampleRate: 48_000,
    audioWorklet: { addModule: (url: string) => { added.push(url); return loads[added.length - 1] === 'fails' ? Promise.reject(new Error('the module did not load')) : Promise.resolve() } },
    createMediaStreamSource: () => source,
    ...over,
  }
  return { ctx: ctx as unknown as AudioContext, added, source }
}
/** The node everything the page plays goes through. */
const playedNode = () => {
  const node = { connected: [] as unknown[][], disconnected: [] as unknown[][], connect(...to: unknown[]) { node.connected.push(to) }, disconnect(...from: unknown[]) { node.disconnected.push(from) } }
  return node
}
const listening = () => {
  const seen = { stops: 0, offs: 0, unread: 0, answer: 1, hold: null as { id: number; speech: boolean } | null, reads: [] as boolean[], text: { said: '', coming: '' } }
  return { seen, hooks: { armed: () => true, answer: () => seen.answer, hold: () => seen.hold, answerText: () => seen.text, onStop: () => { seen.stops++ }, onOff: () => { seen.offs++ }, onReads: (reads: boolean) => { seen.reads.push(reads) }, onUnread: () => { seen.unread++ }, sessionId: () => 'session-1' } }
}
const stream = {} as MediaStream
const clip = (behindMs = 0) => ({ data: { clip: new Float32Array(8000), lagMs: 40, behindMs } })
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

beforeEach(() => {
  FakeWorker.made = []
  FakeTapNode.made = []
  FakeTapNode.fails = false
  engine.calls = 0
  engine.extra = []
  engine.languages = []
  logged.length = 0
  warned.length = 0
  engine.answer = async () => ''
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('AudioWorkletNode', FakeTapNode)
  vi.stubGlobal('MessageChannel', FakeChannel)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('the stop word\'s listener', () => {
  it('taps the unprocessed mic and what the page plays, plays nothing itself, and hands the worker the rate and its end of the line', async () => {
    const { ctx, added, source } = context()
    const played = playedNode()
    const listener = await StopWordListener.open(ctx, stream, played as unknown as AudioNode, listening().hooks)
    expect(listener).not.toBeNull()
    expect(added).toHaveLength(1)
    const [tap] = FakeTapNode.made
    const [worker] = FakeWorker.made
    expect([tap!.name, tap!.options]).toEqual(['stop-word-tap', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' }])
    expect(source.connected).toEqual([[tap, 0, 0]])
    expect(played.connected).toEqual([[tap, 0, 1]])
    expect(tap!.port.posted).toEqual([{ port: { side: 1 } }])
    expect(worker!.posted).toEqual([{ rate: 48_000, port: { side: 2 } }])
    expect(worker!.options).toEqual({ type: 'module' })
    listener!.close()
  })

  it('passes on where an answer begins to the audio thread, on the context\'s clock, and says nothing once closed', async () => {
    const { ctx } = context()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    const [tap] = FakeTapNode.made
    listener!.answerBegins(12.5)
    expect(tap!.port.posted.at(-1)).toEqual({ answerAt: 12.5 })
    listener!.close()
    const told = tap!.port.posted.length
    listener!.answerBegins(20)
    expect(tap!.port.posted).toHaveLength(told)
  })

  it('a clip the engine reads as a stop phrase stops the answer; any other clip does not', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => 'The session.'
    worker!.onmessage!(clip())
    await settle()
    await settle()
    // Words that are no stop phrase: the clip was read both ways it is cut down (SOUND_VIEWS).
    expect([engine.calls, seen.stops]).toEqual([2, 0])
    engine.answer = async () => 'Stop.'
    worker!.onmessage!(clip())
    await settle()
    expect([engine.calls, seen.stops, seen.offs]).toEqual([3, 1, 0])
    listener!.close()
  })

  it('a stop phrase the answer itself was saying when the clip came is the speaker\'s, heard by the mic: nothing is stopped', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => 'Wait.'
    seen.text = { said: 'Run the build and then', coming: ' wait. After that, check the log for errors before you go on.' }
    worker!.onmessage!(clip())
    await settle()
    expect(seen.stops).toBe(0)
    // The same word a few sentences later is the person's.
    seen.text = { said: 'Run the build and then wait. After that, check the log for errors before you go', coming: ' on.' }
    worker!.onmessage!(clip())
    await settle()
    expect(seen.stops).toBe(1)
    listener!.close()
  })

  it('a clip goes to the engine with no words to expect, whether the audio kept up with the clock or fell behind', async () => {
    // Given "stop, wait" as its context the engine wrote "Stop." for sounds with no word in them
    // (an idle machine, audio kept up: 9 of 99 takes with nobody saying it; 1 without, the answer's own "Stop.").
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => 'Stop.'
    worker!.onmessage!(clip(0))
    await settle()
    worker!.onmessage!(clip(300))
    await settle()
    expect(engine.extra).toEqual([[], []])
    expect(engine.languages).toEqual([undefined, undefined])
    expect(seen.stops).toBe(2)
    listener!.close()
  })

  it('a clip the engine read in another language is asked once more as English, and a stop phrase in that read stops the answer; the closing line counts both', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    // A lone "Stop." the engine took for German; told it is English, it reads the word.
    engine.answer = async (_signal, language) => (language === 'en' ? { text: 'Stop.', language: 'English' } : { text: 'Stadt', language: 'German' })
    worker!.onmessage!(clip())
    await settle()
    expect([engine.calls, seen.stops, seen.unread]).toEqual([2, 1, 0])
    expect(engine.languages).toEqual([undefined, 'en'])
    expect(engine.extra).toEqual([[], []])
    // Read in English, as other words: the same words again would be no use, so it is not asked (the two reads are the clip's two cuts).
    engine.answer = async () => ({ text: 'The session.', language: 'English' })
    worker!.onmessage!(clip())
    await settle()
    await settle()
    expect([engine.calls, seen.stops]).toEqual([4, 1])
    expect(engine.languages).toEqual([undefined, 'en', undefined, undefined])
    listener!.close()
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 2, asked: 4, stops: 1, reread: 1, rereadStops: 1 })])
    expect(logged.find(([what]) => what === 'a stop word was heard over the answer')).toBeDefined()
  })

  it('while the answer is held and the person talks only the first clip of the hold goes to the engine; the answer sounding again, or held again, is heard afresh, and the closing line counts the clips left out', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    const cut = async () => { worker!.onmessage!(clip()); await settle(); await settle() }
    // The person talks over the answer: the first short sound of it is read (both ways it is cut down), the others are not sent.
    engine.answer = async () => ({ text: 'Actually', language: 'English' })
    seen.hold = { id: 4, speech: false }
    await cut()
    expect(engine.calls).toBe(2)
    seen.hold = { id: 4, speech: true }
    for (let n = 0; n < 5; n++) await cut()
    expect(engine.calls).toBe(2)
    // The answer goes on: a clip under it is read.
    seen.hold = null
    await cut()
    expect(engine.calls).toBe(4)
    // Held again: the first clip is read, and "Stop." in it stops the answer.
    seen.hold = { id: 5, speech: true }
    engine.answer = async () => ({ text: 'Stop.', language: 'English' })
    await cut()
    await cut()
    expect([engine.calls, seen.stops]).toEqual([5, 1])
    listener!.close()
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 9, read: 3, asked: 5, stops: 1, heldSkipped: 6 })])
  })

  it('a fall the worker tells with no clip reads nothing and stops nothing; the clip after it is read as any other', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => 'Stop.'
    worker!.onmessage!({ data: { fell: true, lagMs: 40, behindMs: 64 } })
    await settle()
    expect([engine.calls, seen.stops]).toEqual([0, 0])
    // The fall is in the voice log as a number, with whether an answer was being read.
    expect(logged).toEqual([['the audio fell behind the clock', { sessionId: 'session-1', behindMs: 64, armed: true }]])
    worker!.onmessage!(clip(64))
    await settle()
    expect([engine.calls, seen.stops]).toEqual([1, 1])
    expect(logged[1]).toEqual(['a stop word was heard over the answer', expect.objectContaining({ lagMs: 40, behindMs: 64 })])
    listener!.close()
    expect(logged[2]).toEqual(['stop word listening ended', expect.objectContaining({ clips: 1, stops: 1, audioFell: 1, audioFellMostMs: 64 })])
  })

  it('falls with no clip at all are still in the closing line: a conversation in which nothing was cut says whether the audio kept up', async () => {
    const { ctx } = context()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    const [worker] = FakeWorker.made
    worker!.onmessage!({ data: { fell: true, lagMs: null, behindMs: 25 } })
    worker!.onmessage!({ data: { fell: true, lagMs: null, behindMs: 300 } })
    listener!.close()
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 0, audioFell: 2, audioFellMostMs: 300 })])
  })

  it('the worker\'s numbers with no clip are no fall: the closing line says the delays it used and how much of the answer was left, with no clip at all', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    worker!.onmessage!({ data: { lagMs: null, behindMs: 0, answerLeft: null } })
    worker!.onmessage!({ data: { lagMs: 62, behindMs: 0, answerLeft: 0.4 } })
    worker!.onmessage!({ data: { lagMs: 71, behindMs: 0, answerLeft: 0.0816 } })
    worker!.onmessage!({ data: { lagMs: 66, behindMs: 0, answerLeft: 0.0763 } })
    await settle()
    expect([engine.calls, seen.stops, logged.length]).toEqual([0, 0, 0])
    listener!.close()
    expect(logged).toEqual([['stop word listening ended', expect.objectContaining({ clips: 0, audioFell: 0, lagLeastMs: 62, lagMostMs: 71, answerLeft: 0.076 })]])
  })

  it('a conversation with no clip and no fall writes no closing line', async () => {
    const { ctx } = context()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    listener!.close()
    expect(logged).toEqual([])
  })

  it('closed: the worker ends, the processor is told to end, only its own connection to what the page plays is taken off, and a clip still on its way stops nothing', async () => {
    const { ctx, source } = context()
    const played = playedNode()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, played as unknown as AudioNode, hooks)
    const [tap] = FakeTapNode.made
    const [worker] = FakeWorker.made
    let say!: (text: string) => void
    engine.answer = () => new Promise<string>((resolve) => { say = resolve })
    const arrives = worker!.onmessage!
    arrives(clip())
    // The clip is with the engine when the listener closes.
    await settle()
    expect(engine.calls).toBe(1)
    listener!.close()
    listener!.close()
    expect(worker!.terminated).toBe(true)
    expect(source.disconnected).toBe(1)
    // The voice goes on playing through that node: nothing but the tap is taken off it.
    expect(played.disconnected).toEqual([[tap]])
    expect(tap!.port.posted.at(-1)).toEqual({ stop: true })
    expect(tap!.port.posted.filter((m) => (m as { stop?: boolean }).stop)).toHaveLength(1)
    say('Stop.')
    await settle()
    expect(seen.stops).toBe(0)
    expect(seen.offs, 'closed by its owner: it did not end itself').toBe(0)
  })

  it('a worklet module that did not load is tried again by the next conversation; one that loaded is added once', async () => {
    const { ctx, added } = context(['fails', 'ok'])
    await expect(StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)).rejects.toThrow('the module did not load')
    expect(FakeWorker.made, 'no worker was started for it').toHaveLength(0)
    const second = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    const third = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    expect(added).toHaveLength(2)
    second!.close()
    third!.close()
  })

  it('half built (the node cannot be made): the worker it started is ended and nothing stays connected', async () => {
    const { ctx, source } = context()
    const played = playedNode()
    FakeTapNode.fails = true
    await expect(StopWordListener.open(ctx, stream, played as unknown as AudioNode, listening().hooks)).rejects.toThrow('no such processor')
    expect(FakeWorker.made.map((w) => w.terminated)).toEqual([true])
    expect(source.connected).toEqual([])
    expect(played.connected).toEqual([])
  })

  /** The server's own answer where no engine of the person's own reads the clip, as the page's client throws it. */
  const refusal = () => new SttDraftError(503, 'the clip was not read: 503: Live words need a voice engine on your own machine')
  const numbers = { data: { lagMs: 40, behindMs: 0, answerLeft: 0.1 } }

  it('an engine that refuses three clips in a row (none of the user\'s own): each is told as not read, the word is off and the person is told once, with why in the log, and the listener goes on trying the engine without end', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => { throw refusal() }
    const arrives = worker!.onmessage!
    for (let i = 0; i < 2; i++) { arrives(clip()); await settle() }
    expect([worker!.terminated, seen.reads, seen.unread, warned.length]).toEqual([false, [], 2, 0])
    arrives(clip())
    await settle()
    // Off, not ended: the worker goes on, for the clip (or the time) the engine is tried with again.
    expect([worker!.terminated, seen.reads, seen.offs, seen.stops, seen.unread]).toEqual([false, [false], 0, 0, 3])
    expect(warned).toEqual([['the stop word is off: the speech engine refused three clips in a row, and it is tried again after a pause', expect.objectContaining({ sessionId: 'session-1', refusedStatus: 503, refusedError: 'the clip was not read: 503: Live words need a voice engine on your own machine', failed: 3, wentOff: 1 })]])
    arrives(clip())
    await settle()
    expect(engine.calls, 'the pause is not over: the clip is not read').toBe(3)
    // Each new answer's first clip is a try, and however many are refused the listener does not end itself.
    for (let i = 0; i < 8; i++) { seen.answer++; arrives(clip()); await settle() }
    expect([engine.calls, worker!.terminated, seen.reads, seen.offs, warned.length]).toEqual([11, false, [false], 0, 1])
    listener!.close()
    // The closing line says it: off once, never back, eight tries, and why the engine refused.
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 12, failed: 11, wentOff: 1, cameBack: 0, retries: 8, off: true, refusedStatus: 503, refusedError: 'the clip was not read: 503: Live words need a voice engine on your own machine' })])
  })

  it('off, and no clip comes: the worker\'s numbers are the clock. The engine is tried with the clip it refused, its answer puts the word back on and stops nothing, and the next "stop" stops the answer', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => { throw refusal() }
    for (let i = 0; i < 3; i++) { worker!.onmessage!(clip()); await settle() }
    expect(seen.reads).toEqual([false])
    // The engine is back, and would read "Stop." in the old clip.
    engine.answer = async () => 'Stop.'
    worker!.onmessage!(numbers)
    await settle()
    expect(engine.calls, 'the pause is not over: time alone asks nothing').toBe(3)
    // Another answer: a try is due. A fall of the audio is no clock; the numbers are.
    seen.answer++
    worker!.onmessage!({ data: { fell: true, lagMs: 40, behindMs: 64 } })
    await settle()
    expect(engine.calls).toBe(3)
    worker!.onmessage!(numbers)
    await settle()
    expect([engine.calls, seen.reads, seen.stops, seen.offs, worker!.terminated]).toEqual([4, [false, true], 0, 0, false])
    // Each refused clip was told as not read; the clip sent again was no sound of the person's, and is not.
    const unread = 'a sound under the answer was not read'
    expect(logged.map(([what]) => what)).toEqual([unread, unread, unread, 'the audio fell behind the clock', 'the stop word is back on: the speech engine read a clip'])
    // On again: the numbers ask nothing more, and a "stop" said now stops the answer.
    worker!.onmessage!(numbers)
    await settle()
    expect(engine.calls).toBe(4)
    worker!.onmessage!(clip())
    await settle()
    expect([engine.calls, seen.stops]).toEqual([5, 1])
    listener!.close()
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 4, failed: 3, wentOff: 1, cameBack: 1, retries: 1, off: false, refusedStatus: 503 })])
  })

  it('an engine that never refused three in a row leaves no refusal in the closing line', async () => {
    const { ctx } = context()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, listening().hooks)
    FakeWorker.made[0]!.onmessage!(clip())
    await settle()
    listener!.close()
    expect(logged.at(-1)).toEqual(['stop word listening ended', expect.objectContaining({ clips: 1, wentOff: 0, off: false, refusedStatus: null, refusedError: null })])
  })

  it('an engine that does not answer in ten seconds is let go and asked again, and the person is told each time: running out of time never ends the listener', async () => {
    vi.useFakeTimers()
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    const aborted: boolean[] = []
    engine.answer = (signal) => new Promise<string>((_, reject) => { signal.addEventListener('abort', () => { aborted.push(true); reject(signal.reason) }) })
    for (let i = 0; i < 5; i++) {
      worker!.onmessage!(clip())
      await vi.advanceTimersByTimeAsync(9_999)
      expect(aborted).toHaveLength(i)
      await vi.advanceTimersByTimeAsync(1)
      expect(aborted).toHaveLength(i + 1)
    }
    expect([engine.calls, worker!.terminated, seen.offs, seen.unread]).toEqual([5, false, 0, 5])
    engine.answer = async () => 'Stop.'
    worker!.onmessage!(clip())
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.stops).toBe(1)
    listener!.close()
  })

  it('an engine that is not reached (the network dropped for a moment) is asked again: only the server\'s own answer is a refusal', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    const listener = await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    engine.answer = async () => { throw new TypeError('Failed to fetch') }
    for (let i = 0; i < 5; i++) { worker!.onmessage!(clip()); await settle() }
    expect([engine.calls, worker!.terminated, seen.offs, seen.unread]).toEqual([5, false, 0, 5])
    listener!.close()
  })

  it('a worker that fails ends the listener and says so', async () => {
    const { ctx } = context()
    const { seen, hooks } = listening()
    await StopWordListener.open(ctx, stream, playedNode() as unknown as AudioNode, hooks)
    const [worker] = FakeWorker.made
    worker!.onerror!({ message: 'the worker script did not load' })
    expect([worker!.terminated, seen.offs]).toEqual([true, 1])
  })

  it.each([
    ['no audio worklet', () => context(['ok'], { audioWorklet: undefined }).ctx, () => {}],
    ['an audio context slower than 16 kHz', () => context(['ok'], { sampleRate: 8_000 }).ctx, () => {}],
    ['no worker', () => context().ctx, () => { vi.stubGlobal('Worker', undefined) }],
    ['no worklet node', () => context().ctx, () => { vi.stubGlobal('AudioWorkletNode', undefined) }],
  ])('where the browser cannot do it (%s) there is no listener, and nothing was started', async (_what, make, before) => {
    before()
    expect(await StopWordListener.open(make(), stream, playedNode() as unknown as AudioNode, listening().hooks)).toBeNull()
    expect(FakeWorker.made).toHaveLength(0)
    expect(FakeTapNode.made).toHaveLength(0)
  })
})
