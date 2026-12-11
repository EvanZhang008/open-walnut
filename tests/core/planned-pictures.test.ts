/**
 * The plans of a host session's pictures and the telling of the browsers (src/core/planned-pictures.ts).
 *
 * A row a browser reads keeps its words; the browser's request for a picture is answered from
 * the plan the read made, and a request that failed is repeated only when the server says so
 * (`pictures:may-load`). What is pinned here, with the mirror's fetch as a double:
 *  - a plan is found by the machine asked, the path, and for a bare name the session;
 *  - a fork that shows the row finds it by its own id on its own machine, and is told too;
 *  - one ask of the host per picture however many readers join it;
 *  - a file that came tells every asker once; a host that did not answer is to be asked again
 *    PICTURE_TRIES times in all, then left alone until its link is back;
 *  - a burst of pictures is a handful of events, not one each;
 *  - the oldest plan leaves when there are too many.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-planned-pictures'))

/** The mirror's fetch, as the test decides it: a deferred answer per slot. */
const fetches = new Map<string, { resolve: (came: boolean) => void; promise: Promise<boolean> }>()
const missing = new Set<string>()
const here = new Set<string>()
vi.mock('../../src/core/remote-image-mirror.js', () => ({
  hasPendingMirror: (slot: string) => fetches.has(slot),
  startMirrorDownload: (_host: string, slot: string) => {
    const running = fetches.get(slot)
    if (running) return running.promise
    let resolve!: (came: boolean) => void
    const promise = new Promise<boolean>((r) => { resolve = r }).finally(() => { fetches.delete(slot) })
    fetches.set(slot, { resolve, promise })
    return promise
  },
  awaitPendingMirror: async () => null,
  downloadToMirror: async () => null,
  revalidateMirror: async () => null,
  fetchRecentlyMissing: (_host: string, hostPath: string) => missing.has(hostPath),
}))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const existsSync = (p: string) => here.has(String(p)) || real.existsSync(p)
  return { ...real, default: { ...real, existsSync }, existsSync }
})

import { bus, EventNames } from '../../src/core/event-bus.js'
import {
  PICTURE_TRIES, PICTURES_MAY_LOAD_DELAY_MS, PICTURES_MAY_LOAD_GAP_MS, PICTURE_RETRY_MS,
  askHostForPicture, hostAnswersAgain, pictureMayBeAsked, planPicture, plannedPictureFor, plannedPictureInSlot,
  _picturesMayLoadPendingForTesting, _resetPlannedPicturesForTesting, _setPictureRetryForTesting,
} from '../../src/core/planned-pictures.js'

const HOST = 'remotehost'
const SID = 'a0000000-0000-4000-8000-000000000001'
const FORK = 'f0000000-0000-4000-8000-000000000002'
const slotOf = (name: string) => `/slots/${name}`
const whole = (hostPath: string, sessionId = SID) =>
  planPicture({ host: HOST, sessionId, slot: slotOf(`${sessionId}-${hostPath.split('/').pop()}`), candidates: [hostPath], askedAs: hostPath, bare: false })

let emitted: ReturnType<typeof vi.spyOn>
const events = () => emitted.mock.calls.filter((c) => c[0] === EventNames.PICTURES_MAY_LOAD).map((c) => c[1] as { sessionId: string; host: string })
/** Let the answer of a fetch reach those waiting on it. */
const answer = async (slot: string, came: boolean) => {
  fetches.get(slot)!.resolve(came)
  // (The answer passes through a few promise links before its waiters run.)
  for (let i = 0; i < 8; i++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  fetches.clear(); missing.clear(); here.clear()
  _resetPlannedPicturesForTesting()
  _setPictureRetryForTesting()
  emitted = vi.spyOn(bus, 'emit').mockImplementation(() => undefined as never)
})
afterEach(() => {
  emitted.mockRestore()
  vi.useRealTimers()
})

describe('a plan is found by what the browser asks for', () => {
  it('a whole path: by the machine and the path, whoever asks; a bare name: only by its session', () => {
    const abs = whole('/home/dev/shots/a.png')
    expect(plannedPictureFor(HOST, '/home/dev/shots/a.png')).toBe(abs)
    expect(plannedPictureFor(HOST, '/home/dev/shots/a.png', 'any-session')).toBe(abs)
    expect(plannedPictureFor('otherhost', '/home/dev/shots/a.png')).toBeNull()
    expect(plannedPictureInSlot(abs.slot)).toBe(abs)

    const mine = planPicture({ host: HOST, sessionId: SID, slot: slotOf('mine'), candidates: ['/home/dev/out/chart.png', '/home/dev/work/chart.png'], askedAs: '/home/dev/work/chart.png', bare: true })
    const theirs = planPicture({ host: HOST, sessionId: 'other', slot: slotOf('theirs'), candidates: ['/home/dev/work/chart.png'], askedAs: '/home/dev/work/chart.png', bare: true })
    expect(plannedPictureFor(HOST, '/home/dev/work/chart.png', SID)).toBe(mine)
    expect(plannedPictureFor(HOST, '/home/dev/work/chart.png', 'other')).toBe(theirs)
    // No session named: a guess is nobody's. The path as written is asked of the host instead.
    expect(plannedPictureFor(HOST, '/home/dev/work/chart.png')).toBeNull()
  })

  it('seen again it is the same plan: its guesses are added to, its count of asks kept', () => {
    const first = planPicture({ host: HOST, sessionId: SID, slot: slotOf('p'), candidates: ['/w/chart.png'], askedAs: '/w/chart.png', bare: true })
    first.retry.tries = 2
    const again = planPicture({ host: HOST, sessionId: SID, slot: slotOf('p'), candidates: ['/out/chart.png', '/w/chart.png'], askedAs: '/w/chart.png', bare: true })
    expect(again).toBe(first)
    expect(again.candidates).toEqual(['/w/chart.png', '/out/chart.png'])
    expect(again.retry.tries).toBe(2)
    expect(again.askers).toEqual([{ sessionId: SID, host: HOST }])
  })

  it('a fork that shows the row finds it by its own id, on its own machine (this one, or another host)', () => {
    for (const shownOn of ['', 'forkhost']) {
      _resetPlannedPicturesForTesting()
      const abs = planPicture({ host: HOST, sessionId: SID, slot: slotOf('abs'), candidates: ['/s/a.png'], askedAs: '/s/a.png', bare: false, shownBy: { sessionId: FORK, host: shownOn } })
      const bare = planPicture({ host: HOST, sessionId: SID, slot: slotOf('bare'), candidates: ['/w/c.png'], askedAs: '/w/c.png', bare: true, shownBy: { sessionId: FORK, host: shownOn } })
      expect(plannedPictureFor(shownOn, '/s/a.png', FORK)).toBe(abs)
      expect(plannedPictureFor(shownOn, '/w/c.png', FORK)).toBe(bare)
      // The fetch still goes to the host the row was written on.
      expect([abs.host, bare.host]).toEqual([HOST, HOST])
      expect(bare.askers).toEqual([{ sessionId: SID, host: HOST }, { sessionId: FORK, host: shownOn }])
    }
  })

  it('too many plans: the one unseen longest leaves, with the names that led to it', () => {
    const first = whole('/s/first.png')
    for (let i = 0; i < 5_000; i++) whole(`/s/n${i}.png`)
    expect(plannedPictureInSlot(first.slot)).toBeNull()
    expect(plannedPictureFor(HOST, '/s/first.png')).toBeNull()
    expect(plannedPictureFor(HOST, '/s/n4999.png')).not.toBeNull()
  })
})

describe('asking the host, and telling the browsers', () => {
  it('readers that join a fetch on its way count no ask: three reads of one open are one', async () => {
    const picture = whole('/s/a.png')
    void askHostForPicture(picture)
    void askHostForPicture(picture)
    void askHostForPicture(picture)
    expect(picture.retry.tries).toBe(1)
    await answer(picture.slot, false)
  })

  it('a file that came: every session that draws it is told once, on the machine its browser asks, and the count starts over', async () => {
    const picture = planPicture({ host: HOST, sessionId: SID, slot: slotOf('a'), candidates: ['/s/a.png'], askedAs: '/s/a.png', bare: false, shownBy: { sessionId: FORK, host: '' } })
    void askHostForPicture(picture)
    here.add(picture.slot)
    await answer(picture.slot, true)
    expect(picture.retry).toEqual({ tries: 0, at: 0 })
    expect(_picturesMayLoadPendingForTesting().sort()).toEqual([SID, FORK].sort())
    expect(events()).toEqual([])
    await vi.advanceTimersByTimeAsync(PICTURES_MAY_LOAD_DELAY_MS)
    expect(events().sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([{ sessionId: SID, host: HOST }, { sessionId: FORK, host: '' }])
  })

  it('a hundred pictures arriving one by one are a handful of events, not a hundred', async () => {
    for (let i = 0; i < 100; i++) {
      const picture = whole(`/s/n${i}.png`)
      void askHostForPicture(picture)
      here.add(picture.slot)
      await answer(picture.slot, true)
      await vi.advanceTimersByTimeAsync(100)
    }
    await vi.advanceTimersByTimeAsync(PICTURES_MAY_LOAD_GAP_MS)
    const sent = events().length
    expect(sent).toBeGreaterThan(0)
    // Ten seconds of arrivals, at most one event per gap after the first.
    expect(sent).toBeLessThanOrEqual(Math.ceil((100 * 100) / PICTURES_MAY_LOAD_GAP_MS) + 2)
  })

  it('the host said "no such file": nobody is told, now or later', async () => {
    const picture = whole('/s/gone.png')
    void askHostForPicture(picture)
    missing.add('/s/gone.png')
    await answer(picture.slot, false)
    await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS * 2)
    expect(events()).toEqual([])
  })

  it('a host that did not answer: the browsers are told when the next ask is due, PICTURE_TRIES asks in all, then nothing', async () => {
    const picture = whole('/s/a.png')
    for (let ask = 1; ask <= PICTURE_TRIES; ask++) {
      // (The first ask is the read's; each later one is a browser's request after it was told.)
      void askHostForPicture(picture)
      expect(picture.retry.tries).toBe(ask)
      // Inside the wait a read asks nothing.
      expect(pictureMayBeAsked(picture)).toBe(true) // (the fetch is on its way: a read only joins it)
      await answer(picture.slot, false)
      expect(pictureMayBeAsked(picture)).toBe(false)
      emitted.mockClear()
      await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS + PICTURES_MAY_LOAD_DELAY_MS)
      expect(events(), `after ask ${ask}`).toEqual(ask < PICTURE_TRIES ? [{ sessionId: SID, host: HOST }] : [])
    }
    // Asked as often as it is asked: left alone, however long.
    emitted.mockClear()
    await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS * 10)
    expect(events()).toEqual([])
    expect(pictureMayBeAsked(picture)).toBe(false)
  })

  it('the host\'s link is back: its asked and unanswered pictures start over and their sessions are told; a flapping link tells once', async () => {
    const waiting = whole('/s/a.png')
    const never = whole('/s/never-asked.png', 'quiet-session')
    const came = whole('/s/came.png', 'done-session')
    const gone = whole('/s/gone.png', 'gone-session')
    for (const picture of [waiting, came, gone]) void askHostForPicture(picture)
    here.add(came.slot)
    missing.add('/s/gone.png')
    await answer(waiting.slot, false)
    await answer(came.slot, true)
    await answer(gone.slot, false)
    await vi.advanceTimersByTimeAsync(PICTURES_MAY_LOAD_GAP_MS * 2)
    emitted.mockClear()

    hostAnswersAgain('otherhost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([])
    hostAnswersAgain(HOST)
    expect(_picturesMayLoadPendingForTesting()).toEqual([SID])
    expect(waiting.retry).toEqual({ tries: 0, at: 0 })
    expect(never.retry.tries).toBe(0)
    await vi.advanceTimersByTimeAsync(PICTURES_MAY_LOAD_DELAY_MS)
    expect(events()).toEqual([{ sessionId: SID, host: HOST }])

    // The link drops and comes back within the wait: the asks are not given back a second time.
    waiting.retry.tries = 2
    hostAnswersAgain(HOST)
    expect(waiting.retry.tries).toBe(2)
    await vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS)
    hostAnswersAgain(HOST)
    expect(waiting.retry.tries).toBe(0)
  })
})
