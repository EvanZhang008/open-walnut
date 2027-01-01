/**
 * What he pressed or wrote on a thread card is kept in the browser until the server took it
 * (web/src/api/kept-writes.ts; 2026-12-28: Walnut was down for ten minutes and his Acknowledge came
 * back as "Not saved: Walnut could not reach the server. Try again."). A down server, a page that
 * ended meanwhile, a write cut halfway, two writes in a row, a refusal. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Call = { method: string; path: string; body?: Record<string, unknown>; opId?: string }
const net = vi.hoisted(() => ({ calls: [] as Call[], answer: null as unknown as (c: Call) => unknown, connected: [] as Array<(s: string) => void>, says: true as boolean | null }))
const call = (method: string) => async (path: string, body?: unknown, opts?: { opId?: string }) => {
  const c: Call = { method, path, ...(body && method !== 'DELETE' ? { body: JSON.parse(JSON.stringify(body)) } : {}), opId: (method === 'DELETE' ? body as { opId?: string } : opts)?.opId }
  net.calls.push(c)
  return net.answer(c)
}
vi.mock('@/api/client', () => ({ apiGet: call('GET'), apiPost: call('POST'), apiPatch: call('PATCH'), apiPut: call('PUT'), apiDelete: call('DELETE') }))
vi.mock('@/api/ws', () => ({ wsClient: { onConnectionChange: (fn: (s: string) => void) => { net.connected.push(fn); return () => {} }, onEvent: () => () => {} } }))
vi.mock('@/utils/server-sends', () => ({ SERVER_UPDATING: 'Not sent: Walnut is updating. Try again in a minute.', serverSays: async () => net.says }))
vi.mock('@/api/image-upload', () => ({ buildImageRefsPayload: async (p: unknown[]) => { const r = net.answer({ method: 'UPLOAD', path: '' }); await r; return { imageRefs: p.map((_, i) => ({ filename: `g${i}.png` })) } } }))
vi.mock('@/utils/unsaved-work', () => ({ holdUnsavedWork: () => () => {} }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { ApiError } = await import('../../web/src/api/api-error')
const { KEPT_PREFIX, KeptTooLate, endKeptPageForTest, forgetRefusals, keepRefusal, keepWrite, keptWaiting, keptWrites, onKeptChange, resumeKeptWrites, setKeptSender } = await import('../../web/src/api/kept-writes')

const down = () => { throw new TypeError('Failed to fetch') }
const back = () => { for (const fn of net.connected) fn('connected') }
const ack = (thread = 'th-1', extra: object = {}) => ({ method: 'PATCH' as const, path: `/api/v1/tasks/t-1/threads/${thread}`, body: { close: 'acked' }, judged: true as const, thread, node: 't-1', ...extra })
const refusal = (status: number, code: string) => new ApiError(status, code, { error: { code } })
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  const m = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } })
  vi.useFakeTimers({ now: Date.parse('2026-12-28T22:45:00.000Z') })
  net.calls = []; net.connected = []; net.says = true; net.answer = () => ({ ok: true })
  endKeptPageForTest()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a write kept till the server took it', () => {
  it('a server that is there: sent once, as it is, and nothing stays in the browser', async () => {
    const on: string[] = []
    net.answer = () => { on.push(localStorage.key(0) ?? ''); return { ok: true } }
    await expect(keepWrite(ack())).resolves.toEqual({ ok: true })
    expect(on[0], 'on the disk before it left').toMatch(KEPT_PREFIX)
    expect(net.calls).toHaveLength(1)
    expect(net.calls[0]!.body).toEqual({ close: 'acked' })
    expect(keptWrites()).toEqual([])
  })

  it('words that waited as their page ended, taken back on the next page: in his field again, and told as no refusal; where no field takes them, kept for him to send or let go', async () => {
    const { claimHold, dropUnheard, holdPress, takeBackHeld, unheardWrites } = await import('../../web/src/api/kept-writes'), { onLateRefusal, startKeptPresses } = await import('../../web/src/components/org/kept-press')
    const { cardDraftKey } = await import('../../web/src/components/org/thread-box-draft'), { shownDraft } = await import('../../web/src/utils/drafts')
    holdPress('th-9', 10_000)
    void keepWrite({ ...ack('th-9'), method: 'POST', how: 'reply', body: { text: 'not before noon', thread: 'th-9' } }).catch(() => undefined)
    holdPress('th-8', 10_000)
    void keepWrite({ ...ack('th-8'), method: 'POST', how: 'reply', body: { text: 'like this one', imageRefs: ['img-1'], thread: 'th-8' } }).catch(() => undefined)
    holdPress('th-7', 10_000)
    void keepWrite({ ...ack('th-7'), method: 'POST', how: 'reply', body: { text: 'Zinc', threadPick: 'Zinc', thread: 'th-7' } }).catch(() => undefined)
    await settle()
    endKeptPageForTest()
    const told = vi.fn(), off = onLateRefusal(told)
    startKeptPresses()
    await settle()
    expect(takeBackHeld(claimHold('th-9')!)).toBe(true)
    expect(takeBackHeld(claimHold('th-8')!)).toBe(true)
    expect(takeBackHeld(claimHold('th-7')!)).toBe(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(unheardWrites('th-7'), 'a pick alone: its question asks him again').toEqual([])
    const kept = unheardWrites('th-8')
    expect(kept.map((w) => w.body?.text)).toEqual(['like this one'])
    dropUnheard(kept[0]!.id)
    expect([net.calls.length, shownDraft(cardDraftKey('th-9')), keptWrites(), told.mock.calls.length]).toEqual([0, 'not before noon', [], 0])
    off()
  })

  it('ten minutes down: it stays open, says it is kept once, and goes when Walnut is back, under one op id, saying how long ago he pressed', async () => {
    net.answer = down
    const waiting = vi.fn()
    let got: unknown
    const heard = vi.fn()
    const stop = onKeptChange(heard)
    void keepWrite(ack(), { onWaiting: waiting }).then((r) => { got = r })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(got).toBeUndefined()
    expect(waiting).toHaveBeenCalledTimes(1)
    expect(keptWrites()).toHaveLength(1)
    // The page's offline line says it is saved here (layout/ConnectionLine.tsx).
    expect(keptWaiting()).toBe(true)
    expect(heard).toHaveBeenCalled()
    net.answer = () => ({ ok: 1 })
    back()
    await settle()
    expect(got).toEqual({ ok: 1 })
    expect(new Set(net.calls.map((c) => c.opId)).size).toBe(1)
    expect(net.calls.at(-1)!.body).toEqual({ close: 'acked', pressed_ago: 10 * 60_000 })
    expect(keptWrites()).toEqual([])
    expect(keptWaiting()).toBe(false)
    stop()
  })

  it('a restart that is over in a second says nothing', async () => {
    let n = 0
    net.answer = () => { if (++n === 1) down(); return { ok: true } }
    const waiting = vi.fn()
    const w = keepWrite(ack(), { onWaiting: waiting })
    await vi.advanceTimersByTimeAsync(5_000)
    await w
    expect(waiting).not.toHaveBeenCalled()
  })

  it('a page that ended leaves it: the next one sends it, once, and says what became of it', async () => {
    net.answer = down
    void keepWrite(ack())
    await settle()
    const id = net.calls[0]!.opId
    endKeptPageForTest()
    vi.clearAllTimers()
    net.calls = []
    net.answer = () => ({ ok: true })
    const ended = vi.fn()
    resumeKeptWrites(ended)
    resumeKeptWrites(ended)
    await settle()
    expect(net.calls).toHaveLength(1)
    expect(net.calls[0]).toMatchObject({ opId: id, body: { close: 'acked', pressed_ago: 0 } })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(ended.mock.calls[0]![1]).toEqual({ ok: true, answer: { ok: true } })
    expect(keptWrites()).toEqual([])
  })

  it('the server refuses it: it ends at once with that refusal, never sent again', async () => {
    net.answer = () => { throw refusal(409, 'thread_changed') }
    await expect(keepWrite(ack())).rejects.toMatchObject({ status: 409 })
    expect(net.calls).toHaveLength(1)
    expect(keptWrites()).toEqual([])
  })

  it('a refusal of an earlier page\'s press stays for its card till he acts there', async () => {
    net.answer = down
    void keepWrite(ack())
    await settle()
    const [w] = keptWrites()
    endKeptPageForTest()
    vi.clearAllTimers()
    net.answer = () => { throw refusal(409, 'thread_changed') }
    resumeKeptWrites((x, end) => { if (!end.ok) keepRefusal(x, 'Not saved: this changed.') })
    await settle()
    expect(keptWrites()).toMatchObject([{ id: w!.id, refused: { why: 'Not saved: this changed.' } }])
    net.calls = []
    resumeKeptWrites(vi.fn())
    await settle()
    expect(net.calls, 'a refused one is never sent again').toEqual([])
    forgetRefusals('th-1')
    expect(keptWrites()).toEqual([])
  })

  it('a server that answers and fails is asked five times, then it is said', async () => {
    net.answer = () => { throw new ApiError(500, 'boom') }
    const w = keepWrite(ack())
    const end = expect(w).rejects.toMatchObject({ status: 500 })
    await vi.advanceTimersByTimeAsync(60_000)
    await end
    expect(net.calls).toHaveLength(5)
  })

  it.each([[{ how: 'acked' }, true], [undefined, false]])('a restart that cut it halfway: sent as a new one; refused then, the thread says whether the earlier one did it (%o)', async (closed, did) => {
    let n = 0
    net.answer = (c) => {
      if (c.method === 'GET') return { thread: { closed } }
      n += 1
      if (n === 1) down()
      if (n === 2) throw refusal(409, 'op_cut_by_restart')
      throw refusal(409, 'thread_changed')
    }
    const w = keepWrite(ack())
    const end = did ? expect(w).resolves.toEqual({ thread: { closed } }) : expect(w).rejects.toMatchObject({ status: 409 })
    await vi.advanceTimersByTimeAsync(5_000)
    await end
    expect(net.calls[2]!.opId).not.toBe(net.calls[1]!.opId)
  })

  it('words that would be there twice are not run again after such a cut', async () => {
    net.answer = () => { throw refusal(409, 'op_cut_by_restart') }
    await expect(keepWrite({ method: 'POST', path: '/x', once: true })).rejects.toMatchObject({ status: 409 })
    expect(net.calls).toHaveLength(1)
  })

  it('two presses on one thread go in the order he made them; another thread\'s does not wait', async () => {
    net.answer = down
    void keepWrite(ack('th-1', { body: { snooze: '4h' } }))
    await vi.advanceTimersByTimeAsync(10)
    void keepWrite(ack('th-1', { body: { close: 'acked' } }))
    void keepWrite(ack('th-2'))
    await settle()
    expect(net.calls.map((c) => c.path.slice(-4)), 'behind the first of its thread').toEqual(['th-1', 'th-2'])
    net.calls = []
    net.answer = () => ({ ok: true })
    back()
    await vi.advanceTimersByTimeAsync(10)
    expect(net.calls.filter((c) => c.path.endsWith('th-1')).map((c) => Object.keys(c.body!)[0])).toEqual(['snooze', 'close'])
    expect(keptWrites()).toEqual([])
  })

  it('the newer of two waits for the older even when that one only just left: a late older one never undoes it', async () => {
    let first: (v: unknown) => void = () => {}
    net.answer = (c) => (c.body?.snooze ? new Promise((_r, no) => { first = () => no(new TypeError('Failed to fetch')) }) : { ok: true })
    void keepWrite(ack('th-1', { body: { snooze: '4h' } }))
    void keepWrite(ack('th-1', { body: { snooze: '' , watch: true } }))
    await settle()
    expect(net.calls).toHaveLength(1)
    net.answer = () => ({ ok: true })
    first(null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(net.calls.map((c) => c.body!.watch ?? false)).toEqual([false, false, true])
  })

  it('kept for more than three days, it is not sent any more, and he is told', async () => {
    net.answer = down
    void keepWrite(ack())
    await settle()
    endKeptPageForTest()
    vi.clearAllTimers()
    vi.setSystemTime(Date.parse('2027-01-02T00:00:00.000Z'))
    net.calls = []
    const ended = vi.fn()
    resumeKeptWrites(ended)
    await settle()
    expect(net.calls).toEqual([])
    expect(ended.mock.calls[0]![1]).toMatchObject({ ok: false, err: expect.any(KeptTooLate) })
  })

  it('a Snooze whose time passed while it waited is not sent', async () => {
    net.answer = down
    const w = keepWrite(ack('th-1', { over: '2026-12-28T22:50:00.000Z' }))
    const end = expect(w).rejects.toBeInstanceOf(KeptTooLate)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await end
  })
})

describe('words on a thread, as the session\'s message', () => {
  const words = (extra: object = {}) => ({ method: 'words' as const, path: 'sess-1', body: { sessionId: 'sess-1', message: 'Plant the basil', userUuid: 'u-1' }, thread: 'th-1', ...extra })
  it('no socket: kept, then the same line with when he said it', async () => {
    const sent: Array<Record<string, unknown>> = []
    let up = false
    setKeptSender(async (b) => { sent.push(b); if (!up) throw new Error('WebSocket not connected'); return { messageId: 'm' } })
    const w = keepWrite(words())
    await settle()
    up = true
    back()
    await expect(w).resolves.toEqual({ messageId: 'm' })
    expect(sent).toEqual([{ sessionId: 'sess-1', message: 'Plant the basil', userUuid: 'u-1' }, { sessionId: 'sess-1', message: 'Plant the basil', userUuid: 'u-1', pressed_ago: 0 }])
  })

  // Review 2026-12-28: the port listens before the server takes messages, and a server on a host needs the Mac.
  it.each([['a server that still starts', new Error('Unknown method: session:send')], ['a server that needs the Mac, which is away', Object.assign(new Error('Your Mac is away.'), { code: 'needs_leader' })]])('%s: kept, and sent once it takes them', async (_name, err) => {
    let ready = false
    setKeptSender(async () => { if (!ready) throw err; return { messageId: 'm' } })
    const w = keepWrite(words())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(keptWrites()).toHaveLength(1)
    ready = true
    back()
    await expect(w).resolves.toEqual({ messageId: 'm' })
  })

  it('a refusal in the server\'s own words ends it', async () => {
    setKeptSender(async () => { throw new Error('Not sent: this asks you something else now.') })
    await expect(keepWrite(words())).rejects.toThrow(/^Not sent/)
    expect(keptWrites()).toEqual([])
  })

  it('from a box: only to a server that says it takes a box; one that cannot be asked is waited for', async () => {
    const sent = vi.fn(async () => ({ messageId: 'm' }))
    setKeptSender(sent)
    net.says = null
    const w = keepWrite(words({ needs: 'thread-box-v1' }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(sent).not.toHaveBeenCalled()
    net.says = true
    back()
    await expect(w).resolves.toEqual({ messageId: 'm' })
    net.says = false
    await expect(keepWrite(words({ needs: 'thread-box-v1' }))).rejects.toThrow(/^Not sent: Walnut is updating/)
  })

  it('with a picture not uploaded yet: the picture waits too, then the words name it', async () => {
    const sent: Array<Record<string, unknown>> = []
    setKeptSender(async (b) => { sent.push(b); return { messageId: 'm' } })
    net.answer = down
    const w = keepWrite(words({ pictures: [{ data: 'AAAA', mediaType: 'image/png' }] }))
    await settle()
    expect(sent).toEqual([])
    net.answer = () => ({})
    back()
    await w
    expect(sent[0]).toMatchObject({ imageRefs: [{ filename: 'g0.png' }], message: 'Plant the basil' })
    expect(sent[0]).not.toHaveProperty('pictures')
  })
})
