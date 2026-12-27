/**
 * What the person said is never lost when it could not be transcribed (web/src/voice/unheard-takes.ts,
 * the machine's `hear-again`): the recording is kept, one press hears it again, and one the server
 * never got is put with the others once it answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnheardTakes } from '../../../web/src/voice/unheard-takes'
import { canHearAgain, openVoice, reduceVoice, type VoiceState } from '../../../web/src/voice/conversation-machine'

const clip = (name: string) => ({ blob: new Blob([name]), format: 'webm' })
const heard = (text: string) => ({ text, durationMs: 1 }) as never
const failed = (recordingId?: string) => Object.assign(new Error('engine down'), { recordingId })

type Kept = { audio: string; format: string; updatedAt: number }
/** The browser's storage, which outlives a page. */
function browser() {
  const kept = new Map<string, Kept>()
  const locks = new Set<string>()
  return {
    kept,
    /** The page is gone: the browser frees what it held. */
    pageGone: () => locks.clear(),
    claim: async (k: string) => (locks.has(k) ? null : (locks.add(k), () => { locks.delete(k) })),
    store: {
      get: async (k: string) => kept.get(k) ?? null, put: async (k: string, v: Kept) => { kept.set(k, v) }, delete: async (k: string) => { kept.delete(k) },
      keysWithPrefix: async (p: string) => [...kept.keys()].filter((k) => k.startsWith(p)), housekeep: async () => {},
    },
  }
}

function takes(at = browser()) {
  let n = 0
  const deps = { hear: vi.fn(async (_b: Blob, _f: string) => heard('from the clip')), hearStored: vi.fn(async (_id: string) => heard('from the server')), save: vi.fn(async (_a: string, _f: string) => ({ recordingId: `saved-${++n}` })), store: at.store, claim: at.claim }
  return { deps, kept: at.kept, unheard: new UnheardTakes(deps) }
}

/** What the browser reads a recording with; node has none. */
class FakeFileReader {
  result: string | null = null
  onloadend?: () => void
  readAsDataURL(blob: Blob) { void blob.arrayBuffer().then((b) => { this.result = `data:;base64,${Buffer.from(b).toString('base64')}`; this.onloadend?.() }) }
}
beforeEach(() => { vi.stubGlobal('FileReader', FakeFileReader); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('a take that was not heard', () => {
  it('one the server kept is heard there, with no upload', async () => {
    const { deps, unheard, kept } = takes()
    const take = unheard.add(clip('a'))
    deps.hear.mockRejectedValueOnce(failed('rec-1'))
    await expect(unheard.hear(take)).rejects.toThrow('engine down')
    expect((await unheard.hear(take)).text).toBe('from the server')
    expect(deps.hearStored).toHaveBeenCalledWith('rec-1')
    expect(deps.hear).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(kept.size).toBe(0))
  })

  it('hears the take it is asked for, not a newer one that failed since', async () => {
    const { deps, unheard } = takes()
    const mine = unheard.add(clip('mine'))
    unheard.add(clip('another conversation'))
    await unheard.hear(mine)
    expect(await deps.hear.mock.calls[0]![0].text()).toBe('mine')
  })

  it('failing again keeps it, and an id the server gave meanwhile is used', async () => {
    const { deps, unheard } = takes()
    const take = unheard.add(clip('a'))
    deps.hear.mockRejectedValueOnce(failed('rec-2'))
    await expect(unheard.hear(take)).rejects.toThrow('engine down')
    expect((await unheard.hear(take)).text).toBe('from the server')
    expect(deps.hearStored).toHaveBeenCalledWith('rec-2')
    await unheard.save()
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('one the server never got is tried until it takes it, once, and can still be heard after that', async () => {
    const { deps, unheard, kept } = takes()
    const take = unheard.add(clip('a'))
    await vi.waitFor(() => expect(kept.size).toBe(1))
    deps.save.mockRejectedValueOnce(new Error('still away'))
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(deps.save).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() => expect(take.recordingId).toBe('saved-1'))
    await vi.waitFor(() => expect(kept.size).toBe(0))
    // Two at once are one pass, and there is nothing left to save.
    await Promise.all([unheard.save(), unheard.save()])
    expect(deps.save).toHaveBeenCalledTimes(2)
    await unheard.hear(take)
    expect(deps.hearStored).toHaveBeenCalledWith('saved-1')
  })

  it('is not saved while it is being heard: that would keep it twice', async () => {
    const { deps, unheard } = takes()
    const take = unheard.add(clip('a'))
    let answer!: (r: never) => void
    deps.hear.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const hearing = unheard.hear(take)
    await Promise.resolve()
    await unheard.save()
    answer(heard('words'))
    await hearing
    await unheard.save()
    expect(deps.save).not.toHaveBeenCalled()
  })

  it('is in the browser before the server answered: a reload while it is asked loses nothing', async () => {
    const at = browser()
    const { deps, unheard } = takes(at)
    deps.hear.mockReturnValueOnce(new Promise(() => {}))
    void unheard.hear(unheard.add(clip('said during a restart')))
    await vi.waitFor(() => expect(at.kept.size).toBe(1))
    at.pageGone()
    const after = takes(at)
    await after.unheard.takeUp()
    expect(Buffer.from(after.deps.save.mock.calls[0]![0], 'base64').toString()).toBe('said during a restart')
  })

  it('says whether the browser took it, and one take that is refused holds up no other', async () => {
    const at = browser()
    const before = takes(at)
    const [one, two] = [before.unheard.add(clip('one')), before.unheard.add(clip('two'))]
    await vi.waitFor(() => expect([one.inBrowser, two.inBrowser]).toEqual([true, true]))
    at.pageGone()
    const after = takes(at)
    after.deps.save.mockRejectedValueOnce(new Error('save recording failed: 413'))
    await after.unheard.takeUp()
    expect(after.deps.save).toHaveBeenCalledTimes(2)
    expect(at.kept.size).toBe(1)
    const full = takes({ ...browser(), store: { ...browser().store, put: async () => {} } })
    const lost = full.unheard.add(clip('no room'))
    await vi.waitFor(() => expect(lost.inBrowser).toBe(false))
  })

  it('takes heard as usual never put off the save of one that is lost, and one being heard ahead is not saved', async () => {
    const { deps, unheard } = takes()
    for (let i = 0; i < 6; i++) { await unheard.hear(unheard.add(clip('fine'))); await vi.advanceTimersByTimeAsync(15_000) }
    const lost = unheard.add(clip('lost'))
    let ahead!: (v: null) => void
    const holding = unheard.keepBack(lost, new Promise<null>((resolve) => { ahead = resolve }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(deps.save).not.toHaveBeenCalled()
    ahead(null)
    await holding
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(deps.save).toHaveBeenCalledTimes(1))
  })

  it('a reload loses nothing: the next page hands it over', async () => {
    const at = browser()
    const before = takes(at)
    before.unheard.add(clip('said while Walnut was away'))
    await vi.waitFor(() => expect(at.kept.size).toBe(1))
    const after = takes(at)
    // While that page is still open it hands the take over itself: not twice.
    await after.unheard.takeUp()
    expect(after.deps.save).not.toHaveBeenCalled()
    at.pageGone()
    after.deps.save.mockRejectedValueOnce(new Error('still away'))
    await after.unheard.takeUp()
    expect(at.kept.size).toBe(1)
    await after.unheard.takeUp()
    expect(Buffer.from(after.deps.save.mock.calls[1]![0], 'base64').toString()).toBe('said while Walnut was away')
    expect(at.kept.size).toBe(0)
    // The page that took it up can say so: the take the server has now, once.
    const left = after.unheard.leftByEarlierPage()
    expect(left.map((t) => t.recordingId)).toEqual(['saved-1'])
    expect(after.unheard.leftByEarlierPage()).toEqual([])
    await after.unheard.hear(left[0]!)
    expect(after.deps.hearStored).toHaveBeenCalledWith('saved-1')
    expect(after.deps.hear).not.toHaveBeenCalled()
  })
})

describe('a take whose words went out before its recording was kept', () => {
  it('is saved by the next page and not told as unsent', async () => {
    const at = browser()
    const before = takes(at)
    const sentOne = before.unheard.add(clip('sent as a message'))
    before.unheard.sent(sentOne)
    before.unheard.add(clip('never sent'))
    await vi.waitFor(() => expect([...at.kept.values()].map((k) => !!(k as { sent?: boolean }).sent).sort()).toEqual([false, true]))
    at.pageGone()
    const after = takes(at)
    await after.unheard.takeUp()
    expect(after.deps.save).toHaveBeenCalledTimes(2)
    expect(at.kept.size).toBe(0)
    expect(after.unheard.leftByEarlierPage()).toHaveLength(1)
  })
})

describe('a take still being said', () => {
  it('is in the browser as far as it got, is handed over by the next page when this one goes away, and never by this one', async () => {
    const at = browser()
    const first = takes(at)
    first.unheard.keepSoFar(clip('so far: one'))
    first.unheard.keepSoFar(clip('so far: one two'))
    await vi.waitFor(() => expect([...at.kept.values()].map((k) => Buffer.from(k.audio, 'base64').toString())).toEqual(['so far: one two']))
    // This page lives: nothing of a take that is still going on is handed over.
    await first.unheard.save()
    await first.unheard.takeUp()
    expect(first.deps.save).not.toHaveBeenCalled()
    at.pageGone()
    const next = takes(at)
    await next.unheard.takeUp()
    expect(next.deps.save).toHaveBeenCalledTimes(1)
    expect(Buffer.from(next.deps.save.mock.calls[0]![0], 'base64').toString()).toBe('so far: one two')
    expect(at.kept.size).toBe(0)
  })

  it('is let go once the take is over, also when its last part was still on its way to the storage', async () => {
    const { unheard, kept } = takes()
    unheard.keepSoFar(clip('so far'))
    unheard.endSoFar()
    // The next take's parts are kept under a key of their own.
    unheard.keepSoFar(clip('the next take'))
    await vi.waitFor(() => expect([...kept.values()].map((k) => Buffer.from(k.audio, 'base64').toString())).toEqual(['the next take']))
    unheard.endSoFar()
    await vi.waitFor(() => expect(kept.size).toBe(0))
  })
})

describe('a take that ended while it was kept so far', () => {
  it('keeps what was said so far until the whole take is in the browser: a reload between the two loses nothing', async () => {
    const at = browser()
    const put = at.store.put
    let letWholeIn = () => {}
    const gate = new Promise<void>((done) => { letWholeIn = done })
    const said = (k: Kept) => Buffer.from(k.audio, 'base64').toString()
    at.store.put = async (k: string, v: Kept) => { if (said(v) === 'the whole take') await gate; await put(k, v) }
    const { unheard, kept } = takes(at)
    unheard.keepSoFar(clip('so far'))
    await vi.waitFor(() => expect([...kept.values()].map(said)).toEqual(['so far']))
    unheard.add(clip('the whole take'))
    unheard.endSoFar()
    // The whole take is still on its way to the storage: what was kept so far is the only copy there.
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))
    expect([...kept.values()].map(said)).toEqual(['so far'])
    letWholeIn()
    await vi.waitFor(() => expect([...kept.values()].map(said)).toEqual(['the whole take']))
  })
})

describe('a take heard aside', () => {
  it('that held no words is let go: nothing of it stays in the browser, and nothing goes to the server', async () => {
    const { deps, unheard, kept } = takes()
    const take = unheard.add(clip('a cough'))
    await vi.waitFor(() => expect(kept.size).toBe(1))
    unheard.letGo(take)
    await vi.waitFor(() => expect(kept.size).toBe(0))
    await unheard.save()
    expect(deps.save).not.toHaveBeenCalled()
  })
})

describe('the machine', () => {
  const at = (state: VoiceState, ...events: Parameters<typeof reduceVoice>[1][]) => events.reduce((s, e) => reduceVoice(s, e).state, state)
  const failedTake = () => {
    const s = at(openVoice().state, { type: 'speech-start' }, { type: 'end-of-speech' })
    return at(s, { type: 'transcribe-failed', take: s.take, error: 'not transcribed', kept: true })
  }

  it('offers it again only for the take that failed, and the words that come are sent', () => {
    const s = failedTake()
    expect(canHearAgain(s)).toBe(true)
    const again = reduceVoice(s, { type: 'hear-again' })
    expect(again.effects).toEqual([{ type: 'hear-again', take: s.take }])
    expect(again.state).toMatchObject({ phase: 'transcribing', error: null })
    const sent = reduceVoice(again.state, { type: 'transcribed', take: s.take, text: 'the words' })
    expect(sent.effects).toEqual([{ type: 'send', text: 'the words' }])
    // The send failing is another matter: there is nothing to hear again.
    expect(canHearAgain(at(sent.state, { type: 'send-failed', error: 'offline' }))).toBe(false)
    // Failing again offers it again.
    expect(canHearAgain(at(again.state, { type: 'transcribe-failed', take: s.take, error: 'still down', kept: true }))).toBe(true)
  })

  it('talking on instead starts a new take, and the old one is not offered over it', () => {
    const s = at(failedTake(), { type: 'tap' })
    expect(s.phase).toBe('listening')
    expect(canHearAgain(s)).toBe(false)
    expect(reduceVoice(s, { type: 'hear-again' }).effects).toEqual([])
  })
})
