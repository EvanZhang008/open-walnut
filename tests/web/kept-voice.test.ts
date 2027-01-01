/**
 * A message sent before its voice was words (web/src/api/kept-writes.ts `voice`, web/src/voice/kept-voice.ts):
 * the sender goes on at once, the words land on the thread they were said on, and nothing said is lost
 * when the engine fails, Walnut is away or the page ends. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  posts: [] as Array<{ path: string; body: Record<string, unknown> }>,
  heard: [] as string[],
  hear: null as unknown as () => Promise<{ text: string; durationMs: number; recordingId?: string }>,
  stored: null as unknown as (id: string) => Promise<{ text: string; durationMs: number; recordingId?: string }>,
  connected: [] as Array<(s: string) => void>,
  refuse: null as null | (() => Promise<never>),
  takes: async () => true,
}))
const post = async (path: string, body?: unknown) => { if (net.refuse) return net.refuse(); net.posts.push({ path, body: JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown> }); return { ok: true } }
vi.mock('@/api/client', () => ({ apiGet: post, apiPost: post, apiPatch: post, apiPut: post, apiDelete: post }))
vi.mock('@/api/ws', () => ({ wsClient: { onConnectionChange: (fn: (s: string) => void) => { net.connected.push(fn); return () => {} }, onEvent: () => () => {} } }))
vi.mock('@/api/stt', () => ({
  transcribeAudio: async () => { net.heard.push('clip'); return net.hear() },
  retranscribeRecording: async (id: string) => { net.heard.push(id); return net.stored(id) },
}))
vi.mock('@/utils/server-sends', () => ({ SERVER_UPDATING: 'updating', serverSays: () => net.takes() }))
vi.mock('@/api/image-upload', () => ({ buildImageRefsPayload: async () => ({}) }))
vi.mock('@/utils/unsaved-work', () => ({ holdUnsavedWork: () => () => {} }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { ApiError } = await import('../../web/src/api/api-error')
const kept = await import('../../web/src/api/kept-writes')
const { NO_WORDS, VoiceUnheard, clipOf, clipStore, endVoicePageForTest, keepVoice } = await import('../../web/src/voice/kept-voice')

const { markedText, textBack } = await import('../../web/src/voice/said-now')

const disk = new Map<string, { blob: Blob; updatedAt: number }>()
const said = async (thread: string, before = '', after = '', hearing?: Promise<{ text: string; durationMs: number }>) => ({
  method: 'POST' as const, path: `/api/v1/tasks/t-1/threads/${thread}/reply`, body: { thread }, thread, node: 't-1', judged: true as const,
  voice: await keepVoice({ blob: new Blob(['opus']), format: 'webm', secs: 3, ...(hearing ? { hearing } : {}) }, before, after),
})
const down = () => Promise.reject(new TypeError('Failed to fetch'))
const settle = () => vi.advanceTimersByTimeAsync(0)
const ends = (p: Promise<unknown>) => p.then(() => 'sent', (e: unknown) => e)

beforeEach(() => {
  const m = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } })
  vi.useFakeTimers({ now: Date.parse('2026-12-30T02:00:00.000Z') })
  disk.clear()
  clipStore.setAdapter({
    get: async (k) => disk.get(k) ?? null, put: async (k, r) => { disk.set(k, r) }, delete: async (k) => { disk.delete(k) },
    keysWithPrefix: async (p) => [...disk.keys()].filter((k) => k.startsWith(p)), agesOldestFirst: async () => [],
  })
  net.posts = []; net.heard = []; net.connected = []; net.refuse = null; net.takes = async () => true
  net.hear = async () => ({ text: 'water the roses', durationMs: 1 })
  net.stored = async () => ({ text: 'water the roses', durationMs: 1 })
  kept.endKeptPageForTest(); endVoicePageForTest()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a voice sent before its words', () => {
  it('goes to the thread it was said on, between the typed words, and leaves nothing behind', async () => {
    const onWords = vi.fn()
    await kept.keepWrite(await said('th-roses', 'Please', 'on Sunday'), { onWords })
    expect(net.posts).toEqual([{ path: '/api/v1/tasks/t-1/threads/th-roses/reply', body: { thread: 'th-roses', text: 'Please water the roses on Sunday' } }])
    expect(onWords).toHaveBeenCalledWith('Please water the roses on Sunday')
    expect(kept.keptWrites()).toEqual([])
    expect(disk.size).toBe(0)
  })

  it('two at once: the slow one still lands on its own thread', async () => {
    let first: (r: { text: string; durationMs: number }) => void = () => {}
    const slow = kept.keepWrite(await said('th-gate', '', '', new Promise((r) => { first = r })))
    await kept.keepWrite(await said('th-roses'))
    expect(net.posts.map((p) => p.body.thread)).toEqual(['th-roses'])
    first({ text: 'fix the gate', durationMs: 1 })
    await slow
    expect(net.posts[1]!.body).toEqual({ thread: 'th-gate', text: 'fix the gate' })
    // The pass under way as Send was pressed is the one waited for.
    expect(net.heard).toEqual(['clip'])
  })

  it('Walnut away: tried again by itself, and sent once', async () => {
    net.hear = down
    const run = kept.keepWrite(await said('th-roses'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(net.posts).toEqual([])
    expect(kept.keptWaiting()).toBe(true)
    net.hear = async () => ({ text: 'water the roses', durationMs: 1 })
    await vi.advanceTimersByTimeAsync(6_000)
    await run
    expect(net.posts).toHaveLength(1)
  })

  it('the engine fails: the recording stays, is not tried by itself, and Try again sends it where it was said', async () => {
    net.hear = () => Promise.reject(Object.assign(new Error('The engine stopped'), { recordingId: 'rec-7' }))
    const made = await said('th-roses', 'Please')
    expect(await ends(kept.keepWrite(made))).toBeInstanceOf(VoiceUnheard)
    const [left] = kept.unheardWrites('th-roses')
    expect(left!.unheard!.why).toBe('The engine stopped')
    expect(await clipOf(left!.voice!)).toBeInstanceOf(Blob)
    expect(kept.keptWaiting()).toBe(false)
    kept.resumeKeptWrites(() => {})
    await settle()
    expect(net.heard).toEqual(['clip'])
    await kept.retryUnheard(left!.id)
    // The server has it: no second upload.
    expect(net.heard).toEqual(['clip', 'rec-7'])
    expect(net.posts[0]!.body).toMatchObject({ thread: 'th-roses', text: 'Please water the roses' })
    expect(kept.keptWrites()).toEqual([])
    expect(disk.size).toBe(0)
  })

  it('the server no longer has the recording: the clip here is heard', async () => {
    net.hear = () => Promise.reject(Object.assign(new Error('busy'), { recordingId: 'rec-7' }))
    await ends(kept.keepWrite(await said('th-roses')))
    net.stored = () => Promise.reject(new ApiError(404, 'not found', {}))
    net.hear = async () => ({ text: 'water the roses', durationMs: 1 })
    await kept.retryUnheard(kept.unheardWrites()[0]!.id)
    expect(net.heard).toEqual(['clip', 'rec-7', 'clip'])
    expect(net.posts).toHaveLength(1)
  })

  it('no words heard is a failure he can see, never an empty message', async () => {
    net.hear = async () => ({ text: '  ', durationMs: 1 })
    await ends(kept.keepWrite(await said('th-roses', 'Please')))
    expect(kept.unheardWrites()[0]!.unheard!.why).toBe(NO_WORDS)
    expect(net.posts).toEqual([])
  })

  it('a page that ended meanwhile: the next one hears it from the browser and sends it', async () => {
    void kept.keepWrite(await said('th-roses', '', '', new Promise(() => {}))).catch(() => {})
    await settle()
    kept.endKeptPageForTest(); endVoicePageForTest()
    const ended = vi.fn()
    kept.resumeKeptWrites(ended)
    await settle()
    expect(net.posts[0]!.body).toMatchObject({ thread: 'th-roses', text: 'water the roses' })
    expect(ended.mock.calls[0]![1]).toMatchObject({ ok: true })
  })

  it('three days away: kept as not heard, never thrown away', async () => {
    net.hear = down
    const end = ends(kept.keepWrite(await said('th-roses')))
    await vi.advanceTimersByTimeAsync(kept.KEPT_MAX_MS + 10_000)
    expect(await end).toBeInstanceOf(VoiceUnheard)
    expect(kept.unheardWrites()).toHaveLength(1)
  })

  it('typed instead: the recording goes only as he says so', async () => {
    net.hear = () => Promise.reject(new Error('no engine'))
    await ends(kept.keepWrite(await said('th-roses')))
    kept.dropUnheard(kept.unheardWrites()[0]!.id)
    await settle()
    expect(kept.keptWrites()).toEqual([])
    expect(disk.size).toBe(0)
  })
})

describe('a box that sends at once with its voice (voice/said-now.ts)', () => {
  const clip = (hearing?: Promise<{ text: string; durationMs: number }>) => ({ blob: new Blob(['opus']), format: 'webm', secs: 12, ...(hearing ? { hearing } : {}) })
  const write = (body: Record<string, unknown>) => kept.keepWrite({ method: 'PATCH', path: '/api/v1/tasks/t-1/threads/th-roses', body, thread: 'th-roses', node: 't-1' })

  it('the mark in the message, wherever the write holds it, is the words by the time the server reads it', async () => {
    const text = await markedText(clip(), { before: 'Please', after: 'on Sunday' })
    expect(text).toMatch(/^Please \[Voice 0:12\].+ on Sunday$/)
    await write({ text, ack_answers: [{ id: 'A1', words: text }], quoted: `He said: ${text}`, n: 1 })
    expect(net.posts[0]!.body).toEqual({ text: 'Please water the roses on Sunday', ack_answers: [{ id: 'A1', words: 'Please water the roses on Sunday' }], quoted: 'He said: Please water the roses on Sunday', n: 1 })
    expect(textBack(text)).toBe('Please water the roses on Sunday')
  })
  it('not heard: the box gets nothing back, the message is kept with its recording and goes on Try again', async () => {
    net.hear = async () => ({ text: '', durationMs: 1 })
    const text = await markedText(clip(), { before: '', after: '' })
    expect(await ends(write({ text }))).toBeInstanceOf(VoiceUnheard)
    expect(textBack(text)).toBeNull()
    expect(net.posts).toEqual([])
    const [left] = kept.unheardWrites('th-roses')
    net.hear = async () => ({ text: 'cut the hedge', durationMs: 1 })
    await kept.retryUnheard(left!.id)
    expect(net.posts.map((p) => p.body)).toEqual([{ text: 'cut the hedge' }])
  })
  it('one that waits before it goes is heard meanwhile: taken back, its words are what the box gets', async () => {
    const text = await markedText(clip(), { before: '', after: '' })
    kept.holdPress('th-roses', 10_000)
    const end = ends(write({ text })), hold = kept.claimHold('th-roses')!
    await settle()
    expect(net.posts, 'it waits').toEqual([])
    expect(kept.takeBackHeld(hold)).toBe(true)
    expect(await end).toBeInstanceOf(kept.TakenBack)
    expect(textBack(text)).toBe('water the roses')
    expect([kept.unheardWrites('th-roses'), net.posts]).toEqual([[], []])
  })
  it('taken back before it was heard: its words come when they are, and where there are none the recording stays, and waits again on Try again', async () => {
    let hear!: (x: { text: string; durationMs: number }) => void
    net.hear = () => new Promise((r) => { hear = r })
    const text = await markedText(clip(), { before: '', after: '' })
    kept.holdPress('th-roses', 10_000)
    const end = ends(write({ text }))
    await settle()
    kept.takeBackHeld(kept.claimHold('th-roses')!)
    hear({ text: '', durationMs: 1 })
    expect(await end).toBeInstanceOf(kept.TakenBack)
    expect(textBack(text)).toBeNull()
    const [left] = kept.unheardWrites('th-roses')
    net.hear = async () => ({ text: 'cut the hedge', durationMs: 1 })
    const again = kept.retryUnheard(left!.id)
    await vi.advanceTimersByTimeAsync(9_000)
    expect([net.posts.length, kept.heldOver()], 'with an Undo of its own').toEqual([0, ['th-roses']])
    await vi.advanceTimersByTimeAsync(2_000)
    await again
    expect(net.posts.map((p) => p.body)).toEqual([{ text: 'cut the hedge' }])
  })
  it('tried again and taken back then: no box holds those words, so they stand where they stood, to send or to discard', async () => {
    net.hear = async () => ({ text: '', durationMs: 1 })
    kept.holdPress('th-roses', 10_000)
    const end = ends(write({ text: await markedText(clip(), { before: '', after: '' }) }))
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await end).toBeInstanceOf(VoiceUnheard)
    const [left] = kept.unheardWrites('th-roses')
    net.hear = async () => ({ text: 'cut the hedge', durationMs: 1 })
    const again = ends(kept.retryUnheard(left!.id)!)
    await settle()
    expect(kept.takeBackHeld(kept.claimHold('th-roses')!)).toBe(true)
    expect(await again).toBeInstanceOf(kept.TakenBack)
    expect([kept.unheardWrites('th-roses').map((w) => w.body), net.posts]).toEqual([[{ text: 'cut the hedge' }], []])
  })
  it('typed words are no mark', () => { expect(textBack('[Voice 0:12] is what it said')).toBe('[Voice 0:12] is what it said') })
})

describe('what was said is never lost to a refusal', () => {
  const refused = () => Promise.reject(new ApiError(409, 'closed', { code: 'thread_closed' } as never))
  it('refused before it was heard: kept with its recording', async () => {
    net.takes = async () => false
    const text = await markedText({ blob: new Blob(['opus']), format: 'webm', secs: 2 }, { before: '', after: '' })
    await ends(kept.keepWrite({ method: 'PATCH', path: '/x', body: { text }, thread: 'th-roses', needs: 'cap' }))
    expect(textBack(text)).toBeNull()
    expect(kept.unheardWrites('th-roses')[0]!.voice).toBeTruthy()
  })
  it('heard on Try again and then refused: the words stay, and go on the next try', async () => {
    net.hear = async () => ({ text: '', durationMs: 1 })
    await ends(kept.keepWrite(await said('th-roses')))
    net.hear = async () => ({ text: 'cut the hedge', durationMs: 1 })
    net.refuse = refused
    await ends(kept.retryUnheard(kept.unheardWrites('th-roses')[0]!.id)!)
    const [left] = kept.unheardWrites('th-roses')
    expect([left!.voice, left!.body!.text]).toEqual([undefined, 'cut the hedge'])
    net.refuse = null
    net.posts = []
    await kept.retryUnheard(left!.id)
    expect(net.posts.map((p) => p.body.text)).toEqual(['cut the hedge'])
    expect(kept.unheardWrites()).toEqual([])
  })
  it('a view that went on hears that it did not go', async () => {
    const at = Date.now()
    net.refuse = refused
    await ends(kept.keepWrite({ method: 'PATCH', path: '/x', body: { reply: 'yes' }, thread: 'th-beds' }))
    expect([kept.notSentSince('th-beds', at), kept.notSentSince('th-mint', at)]).toEqual([true, false])
  })
})

describe('a press that waits before it goes out (holdPress)', () => {
  const write = (thread: string, how = 'choice') => kept.keepWrite({ method: 'PATCH', path: `/api/v1/tasks/t-1/threads/${thread}`, body: { pick: 'a' }, thread, how, node: 't-1' })
  it('taken back in time, nothing is sent; left alone, it goes when its time is over', async () => {
    kept.holdPress('th-fair', 10_000)
    const first = ends(write('th-fair')), hold = kept.claimHold('th-fair')!
    await vi.advanceTimersByTimeAsync(4_000)
    expect(net.posts).toEqual([])
    expect(kept.heldUntil(hold)).toBe(Date.now() + 6_000)
    expect(kept.takeBackHeld(hold)).toBe(true)
    expect(await first).toBeInstanceOf(kept.TakenBack)
    expect([kept.heldUntil(hold), kept.wasTakenBack('th-fair')]).toEqual([null, true])
    kept.holdPress('th-fair', 10_000)
    const second = ends(write('th-fair')), again = kept.claimHold('th-fair')!
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await second).toBe('sent')
    expect(net.posts.map((p) => p.body)).toEqual([{ pick: 'a' }])
    expect([kept.takeBackHeld(again), kept.wasTakenBack('th-fair')]).toEqual([false, false])
  })
  it('its write may start late: it waits all the same, and one taken back before it started sends nothing', async () => {
    kept.holdPress('th-fair', 10_000)
    const hold = kept.claimHold('th-fair')!
    await vi.advanceTimersByTimeAsync(2_000)
    const late = ends(write('th-fair'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(net.posts).toEqual([])
    kept.takeBackHeld(hold)
    expect(await late).toBeInstanceOf(kept.TakenBack)
    kept.holdPress('th-fair', 10_000)
    kept.takeBackHeld(kept.claimHold('th-fair')!)
    expect(await ends(write('th-fair'))).toBeInstanceOf(kept.TakenBack)
    expect(net.posts).toEqual([])
  })
  it('only that press: another thread goes at once, an Acknowledge there is not held, and what he does next has no hold to undo', async () => {
    kept.holdPress('th-fair', 10_000)
    const first = ends(write('th-fair'))
    expect(kept.claimHold('th-fair')).toBeTruthy()
    expect(kept.claimHold('th-fair')).toBeUndefined()
    expect(await ends(write('th-roses'))).toBe('sent')
    const read = ends(write('th-fair', 'ack'))
    expect(net.posts.map((p) => p.path)).toEqual(['/api/v1/tasks/t-1/threads/th-roses'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect([await first, await read]).toEqual(['sent', 'sent'])
  })
  it('words he sends beside it go, also when he takes that press back', async () => {
    kept.holdPress('th-fair', 10_000)
    const first = ends(write('th-fair')), words = ends(write('th-fair', 'reply')), hold = kept.claimHold('th-fair')!
    await vi.advanceTimersByTimeAsync(2_000)
    kept.takeBackHeld(hold)
    expect(await first).toBeInstanceOf(kept.TakenBack)
    expect(await words).toBe('sent')
    expect(net.posts).toHaveLength(1)
  })
})
