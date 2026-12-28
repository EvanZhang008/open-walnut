/**
 * A dictation elsewhere on this machine holds the page's dictation signal while a voice
 * conversation is open (web/src/voice/machine-dictation.ts).
 *
 * 2026-12-28: a sentence dictated with voice mode on was also sent by voice mode. The page's own
 * mic keys tell the page themselves; the Mac app's dictation key, the quick bar panel and a mic key
 * in another window are known to the server only (their media hold). The server says when its list
 * changed, and a page of its machine reads it. Contract under test:
 *   - a microphone open for dictation that is not this page's holds the signal, and its end lets it go;
 *   - the page's own holds never do (they hold the signal themselves, for as long as their stream is open);
 *   - a window that is not on the server's machine follows nothing, and stops asking;
 *   - only the newest question's answer counts: an older one that arrives late changes nothing;
 *   - a question that fails is asked again, said once in the log, and a held signal stays held meanwhile;
 *   - a server that restarted mid-dictation knows no microphone yet: its empty list lets a held
 *     signal go only once it has listened for one renewal period, and one that did not restart
 *     is believed at once;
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
const logged = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn() }))

vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent(name: string, fn: (data: unknown) => void) { (socket.handlers.get(name) ?? socket.handlers.set(name, new Set()).get(name)!).add(fn) },
    offEvent(name: string, fn: (data: unknown) => void) { socket.handlers.get(name)?.delete(fn) },
  },
}))
vi.mock('@/api/media-hold', () => ({ isOwnMediaHold: (id: string) => id.startsWith('web-own') }))
vi.mock('@/utils/log', () => ({ log: { info: logged.info, warn: logged.warn, error: vi.fn(), debug: vi.fn() } }))

import { RETRY_MS, SETTLED_MS, watchMachineDictation } from '../../../web/src/voice/machine-dictation'
import { dictationMicOpen } from '../../../web/src/utils/dictation-live'

const MAC = { id: 'mac-dictation-0123456789abcdef', source: 'mac-dictation' }
const OTHER_WINDOW = { id: 'web-0123456789abcdef', source: 'mic' }
const OWN = { id: 'web-own-0123456789', source: 'mic' }
/** A server that has listened long enough to know every open microphone. */
const LONG = 10 * 60_000
const here = (dictating: unknown[], micsKnownMs = LONG) => ({ thisMachine: true, dictating, micsKnownMs })

/** The questions the page asked, in order, each waiting for its answer. */
let questions: Array<{ answer: (body: unknown) => void; fail: (status?: number) => void }> = []
let stop: (() => void) | null = null

const settle = () => vi.advanceTimersByTimeAsync(0)
/** Answer the oldest question still open. */
const answer = async (body: unknown) => { questions.shift()!.answer(body); await settle() }
const fail = async (status?: number) => { questions.shift()!.fail(status); await settle() }
/** The server says its list changed. */
const changed = async (open: number) => { socket.emit('stt:dictation-mics', { open }); await settle() }

beforeEach(() => {
  vi.useFakeTimers()
  questions = []
  logged.warn.mockClear()
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    expect(url).toBe('/api/stt/media-hold')
    return new Promise((resolve, reject) => questions.push({
      answer: (body) => resolve({ ok: true, json: async () => body }),
      fail: (status) => (status ? resolve({ ok: false, status, json: async () => ({}) }) : reject(new Error('offline'))),
    }))
  }))
})
afterEach(() => {
  stop?.()
  stop = null
  socket.handlers.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a dictation elsewhere on this machine', () => {
  it('already running when the conversation opens: the signal is held, and its end lets it go', async () => {
    stop = watchMachineDictation()
    expect(dictationMicOpen()).toBe(false)
    await answer(here([MAC]))
    expect(dictationMicOpen()).toBe(true)
    await changed(0)
    await answer(here([]))
    expect(dictationMicOpen()).toBe(false)
  })

  it('starting later: each change is read, and the signal is held for as long as any is open', async () => {
    stop = watchMachineDictation()
    await answer(here([]))
    await changed(1)
    await answer(here([MAC]))
    expect(dictationMicOpen()).toBe(true)
    await changed(2)
    await answer(here([MAC, OTHER_WINDOW]))
    await changed(1)
    await answer(here([OTHER_WINDOW]))
    expect(dictationMicOpen()).toBe(true)
    await changed(0)
    await answer(here([]))
    expect(dictationMicOpen()).toBe(false)
  })

  it("the page's own holds do not hold it: they tell the page themselves", async () => {
    stop = watchMachineDictation()
    await answer(here([OWN]))
    expect(dictationMicOpen()).toBe(false)
    await changed(2)
    await answer(here([OWN, MAC]))
    expect(dictationMicOpen()).toBe(true)
  })

  it('a window that is not on the server machine follows nothing, and asks no more on a change', async () => {
    stop = watchMachineDictation()
    await answer({ thisMachine: false })
    await changed(1)
    expect(questions).toHaveLength(0)
    expect(dictationMicOpen()).toBe(false)
    // A reconnect may be to another server: it asks again.
    socket.emit('_ws:reconnected')
    expect(questions).toHaveLength(1)
  })

  it('only the newest answer counts: an older one that arrives late does not hold the signal again', async () => {
    stop = watchMachineDictation()
    await answer(here([]))
    await changed(1)
    await changed(0)
    expect(questions).toHaveLength(2)
    const [older, newer] = questions.splice(0)
    newer.answer(here([]))
    await settle()
    older.answer(here([MAC]))
    await settle()
    expect(dictationMicOpen()).toBe(false)
    // And the other way round: the older answer said nothing was open, the newer one holds.
    await changed(1)
    await changed(1)
    const [first, second] = questions.splice(0)
    second.answer(here([MAC]))
    await settle()
    first.answer(here([]))
    await settle()
    expect(dictationMicOpen()).toBe(true)
  })

  it('the first question fails: it is asked again, said once in the log, and followed from then on', async () => {
    stop = watchMachineDictation()
    await fail()
    expect(logged.warn).toHaveBeenCalledTimes(1)
    expect(questions).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(RETRY_MS[0])
    expect(questions).toHaveLength(1)
    await fail(503)
    await vi.advanceTimersByTimeAsync(RETRY_MS[1])
    expect(questions).toHaveLength(1)
    expect(logged.warn).toHaveBeenCalledTimes(1)
    await answer(here([MAC]))
    expect(dictationMicOpen()).toBe(true)
    // A later run of failures is said again, and what was held stays held meanwhile.
    await changed(0)
    await fail()
    expect(logged.warn).toHaveBeenCalledTimes(2)
    expect(dictationMicOpen()).toBe(true)
    await vi.advanceTimersByTimeAsync(RETRY_MS[0])
    await answer(here([]))
    expect(dictationMicOpen()).toBe(false)
  })

  it('the server restarted mid-dictation: its empty list is not believed until it has listened for a renewal period', async () => {
    stop = watchMachineDictation()
    await answer(here([MAC]))
    // A deploy: the socket comes back to a server that knows no microphone yet.
    socket.emit('_ws:reconnected')
    await answer(here([], 300))
    expect(dictationMicOpen()).toBe(true)
    // Nobody renewed (the dictation ended while the server was away): it looks again once the server has listened long enough.
    await vi.advanceTimersByTimeAsync(SETTLED_MS - 300 - 1)
    expect(questions).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(questions).toHaveLength(1)
    await answer(here([], SETTLED_MS))
    expect(dictationMicOpen()).toBe(false)
  })

  it('the server restarted mid-dictation and the dictation goes on: its next renewal is read, and the signal never dropped', async () => {
    const drops: boolean[] = []
    stop = watchMachineDictation()
    await answer(here([MAC]))
    socket.emit('_ws:reconnected')
    await answer(here([], 300))
    drops.push(dictationMicOpen())
    await vi.advanceTimersByTimeAsync(9_000)
    await changed(1)
    await answer(here([MAC], 9_400))
    drops.push(dictationMicOpen())
    // The look the page had planned for the end of the period is not needed any more.
    await vi.advanceTimersByTimeAsync(SETTLED_MS)
    expect(questions).toHaveLength(0)
    await changed(0)
    await answer(here([], 40_000))
    expect(drops).toEqual([true, true])
    expect(dictationMicOpen()).toBe(false)
  })

  it('a reconnect to a server that did not restart: its empty list is believed at once', async () => {
    stop = watchMachineDictation()
    await answer(here([MAC]))
    socket.emit('_ws:reconnected')
    await answer(here([]))
    expect(dictationMicOpen()).toBe(false)
  })

  it('the end of the watch lets the signal go, and nothing asked or answered later holds it', async () => {
    stop = watchMachineDictation()
    await answer(here([MAC]))
    socket.emit('_ws:reconnected')
    await fail()
    stop()
    stop = null
    expect(dictationMicOpen()).toBe(false)
    await vi.advanceTimersByTimeAsync(RETRY_MS[RETRY_MS.length - 1] * 3)
    expect(questions).toHaveLength(0)
    socket.emit('stt:dictation-mics', { open: 1 })
    expect(questions).toHaveLength(0)
    expect(dictationMicOpen()).toBe(false)
  })
})
