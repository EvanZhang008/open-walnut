/**
 * A dictation elsewhere on this machine holds the page's dictation signal while a voice
 * conversation is open (web/src/voice/machine-dictation.ts).
 *
 * 2026-12-28: a sentence dictated with voice mode on was also sent by voice mode. The page's own
 * mic keys tell the page themselves; the Mac app's dictation key, the quick bar panel and a mic key
 * in another window are known to the server only (their media hold), which tells every window.
 * Contract under test:
 *   - a microphone open for dictation that is not this page's holds the signal, and its end lets it go;
 *   - the page's own holds never do (they hold the signal themselves, for as long as their stream is open);
 *   - a window that is not on the server's machine follows nothing;
 *   - where it stands is asked at the start and after a reconnect, and an event that came after
 *     the question was asked wins over the answer;
 *   - the end of the watch lets the signal go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const socket = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    handlers,
    emit(name: string, data?: unknown) { for (const fn of [...(handlers.get(name) ?? [])]) fn(data) },
  }
})

vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent(name: string, fn: (data: unknown) => void) { (socket.handlers.get(name) ?? socket.handlers.set(name, new Set()).get(name)!).add(fn) },
    offEvent(name: string, fn: (data: unknown) => void) { socket.handlers.get(name)?.delete(fn) },
  },
}))
vi.mock('@/api/media-hold', () => ({ isOwnMediaHold: (id: string) => id.startsWith('web-own') }))
vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { watchMachineDictation } from '../../../web/src/voice/machine-dictation'
import { dictationMicOpen } from '../../../web/src/utils/dictation-live'

const MAC = { id: 'mac-dictation-0123456789abcdef', source: 'mac-dictation' }
const OTHER_WINDOW = { id: 'web-0123456789abcdef', source: 'mic' }
const OWN = { id: 'web-own-0123456789', source: 'mic' }

/** The server's answers to "where does it stand", given one by one; each question waits for its answer. */
let answers: Array<(body: unknown) => void> = []
let asked = 0
let stop: (() => void) | null = null

const answer = async (body: unknown) => {
  answers.shift()!(body)
  await new Promise((r) => setTimeout(r, 0))
}

beforeEach(() => {
  answers = []
  asked = 0
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    expect(url).toBe('/api/stt/media-hold')
    asked++
    return new Promise((resolve) => answers.push((body) => resolve({ ok: true, json: async () => body })))
  }))
})
afterEach(() => {
  stop?.()
  stop = null
  socket.handlers.clear()
  vi.unstubAllGlobals()
})

describe('a dictation elsewhere on this machine', () => {
  it('already running when the conversation opens: the signal is held, and its end lets it go', async () => {
    stop = watchMachineDictation()
    expect(dictationMicOpen()).toBe(false)
    await answer({ thisMachine: true, dictating: [MAC] })
    expect(dictationMicOpen()).toBe(true)
    socket.emit('stt:dictation-mics', { mics: [] })
    expect(dictationMicOpen()).toBe(false)
  })

  it('starting later: the event holds the signal for as long as any is open', async () => {
    stop = watchMachineDictation()
    await answer({ thisMachine: true, dictating: [] })
    socket.emit('stt:dictation-mics', { mics: [MAC] })
    expect(dictationMicOpen()).toBe(true)
    socket.emit('stt:dictation-mics', { mics: [MAC, OTHER_WINDOW] })
    socket.emit('stt:dictation-mics', { mics: [OTHER_WINDOW] })
    expect(dictationMicOpen()).toBe(true)
    socket.emit('stt:dictation-mics', { mics: [] })
    expect(dictationMicOpen()).toBe(false)
  })

  it("the page's own holds do not hold it: they tell the page themselves", async () => {
    stop = watchMachineDictation()
    await answer({ thisMachine: true, dictating: [OWN] })
    expect(dictationMicOpen()).toBe(false)
    socket.emit('stt:dictation-mics', { mics: [OWN] })
    expect(dictationMicOpen()).toBe(false)
    socket.emit('stt:dictation-mics', { mics: [OWN, MAC] })
    expect(dictationMicOpen()).toBe(true)
  })

  it('a window that is not on the server machine follows nothing', async () => {
    stop = watchMachineDictation()
    socket.emit('stt:dictation-mics', { mics: [MAC] })
    await answer({ thisMachine: false })
    expect(dictationMicOpen()).toBe(false)
    socket.emit('stt:dictation-mics', { mics: [MAC, OTHER_WINDOW] })
    expect(dictationMicOpen()).toBe(false)
  })

  it('an event that came after the question was asked wins over the answer', async () => {
    stop = watchMachineDictation()
    // The dictation ended while the answer, which still lists it, was on its way.
    socket.emit('stt:dictation-mics', { mics: [] })
    await answer({ thisMachine: true, dictating: [MAC] })
    expect(dictationMicOpen()).toBe(false)
    // And the other way: it began meanwhile.
    stop()
    stop = watchMachineDictation()
    socket.emit('stt:dictation-mics', { mics: [MAC] })
    await answer({ thisMachine: true, dictating: [] })
    expect(dictationMicOpen()).toBe(true)
  })

  it('after a reconnect it asks again: a release missed while away lets the signal go', async () => {
    stop = watchMachineDictation()
    await answer({ thisMachine: true, dictating: [MAC] })
    expect(dictationMicOpen()).toBe(true)
    socket.emit('_ws:reconnected')
    expect(asked).toBe(2)
    await answer({ thisMachine: true, dictating: [] })
    expect(dictationMicOpen()).toBe(false)
  })

  it('the end of the watch lets the signal go, and a late answer holds nothing', async () => {
    stop = watchMachineDictation()
    await answer({ thisMachine: true, dictating: [MAC] })
    socket.emit('_ws:reconnected')
    stop()
    stop = null
    expect(dictationMicOpen()).toBe(false)
    await answer({ thisMachine: true, dictating: [MAC] })
    expect(dictationMicOpen()).toBe(false)
    socket.emit('stt:dictation-mics', { mics: [MAC] })
    expect(dictationMicOpen()).toBe(false)
  })

  it('a server that does not answer leaves the page as it is', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    stop = watchMachineDictation()
    await new Promise((r) => setTimeout(r, 0))
    socket.emit('stt:dictation-mics', { mics: [MAC] })
    expect(dictationMicOpen()).toBe(false)
  })
})
