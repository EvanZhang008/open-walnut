/**
 * What was said in a take whose box went away is not lost (web/src/voice/left-takes.ts): its words go in the draft that box wrote,
 * in the box that shows it by then or in the kept draft, over the preview they had there. Invented garden data.
 */
import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ hear: null as unknown as () => Promise<{ text: string; durationMs: number; recordingId?: string }>, asked: 0, saved: [] as string[], refuse: false, told: [] as string[] }))
vi.mock('@/api/stt', () => ({
  transcribeAudio: async () => { net.asked++; return net.hear() },
  retranscribeRecording: async () => { net.asked++; return net.hear() },
  saveRecording: async (_a: string, _f: string, text: string) => { if (net.refuse) throw new TypeError('Failed to fetch'); net.saved.push(text); return { recordingId: 'rec-0000000000001', debugAudioPath: '' } },
}))
vi.mock('@/components/layout/useAppUpdateActions', () => ({ notifyAppUpdate: (n: { title: string }) => { net.told.push(n.title) } }))
vi.mock('@/utils/blob-base64', () => ({ blobToBase64: async () => 'b3B1cw==' }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { clipStore, endVoicePageForTest } = await import('../../web/src/voice/kept-voice')
const KEY = 'draft:thread-box:th-0a0000000001', STORE = 'walnut.left-takes.v1', ALL = 'mend the gate before the frost comes'
const clip = { blob: new Blob(['opus']), format: 'webm', secs: 3 }
const disk = new Map<string, { blob: Blob; updatedAt: number }>()
const settle = () => vi.advanceTimersByTimeAsync(0)
/** A page of its own each time. */
const page = async () => { vi.resetModules(); return import('../../web/src/voice/left-takes') }

beforeEach(() => {
  const m = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } })
  vi.useFakeTimers({ now: Date.parse('2026-12-30T02:00:00.000Z') })
  disk.clear(); endVoicePageForTest()
  Object.assign(net, { asked: 0, saved: [], refuse: false, told: [], hear: async () => ({ text: ALL, durationMs: 9 }) })
  for (const store of [clipStore]) {
    vi.spyOn(store, 'put').mockImplementation(async (k, v) => { disk.set(k, v as { blob: Blob; updatedAt: number }); return true as never })
    vi.spyOn(store, 'get').mockImplementation(async (k) => (disk.get(k) ?? null) as never)
    vi.spyOn(store, 'delete').mockImplementation(async (k) => { disk.delete(k) })
    vi.spyOn(store, 'housekeep').mockResolvedValue(undefined as never)
  }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('puts the words over their preview, else at the end, and keeps a caret on what it was on', async () => {
  const { withLeftWords } = await import('../../web/src/utils/dictation-landing')
  const over = withLeftWords('Yes. mend the gate And two more.', ALL, { words: 'mend the gate', start: 5 })
  expect(over.text).toBe(`Yes. ${ALL} And two more.`)
  expect(over.text.slice(over.caret('Yes. mend the gate And'.length))).toBe(' two more.')
  expect(over.caret(2)).toBe(2)
  const end = withLeftWords('Yes.', ALL, { words: 'words he changed', start: 5 })
  expect([end.text, end.caret(4)]).toEqual([`Yes. ${ALL}`, 4])
  // The same words written by hand elsewhere stay, and so does a word that only begins as the preview does.
  const shed = (text: string, words: string, start = 0) => withLeftWords(text, 'the barn is open', { words, start }).text
  expect(shed('the mend the gate, then the fence', 'the')).toBe('the barn is open mend the gate, then the fence')
  expect(shed('then the gate', 'the', 5)).toBe('then the barn is open gate')
  expect(shed('good luck', 'go')).toBe('good luck the barn is open')
  // Chinese has no spaces between its words.
  expect(withLeftWords('\u4fee\u95e8\u7136\u540e', '\u4fee\u95e8\u5427', { words: '\u4fee\u95e8', start: 0 }).text).toBe('\u4fee\u95e8\u5427\u7136\u540e')
})

it('with no such box on the page the kept draft has them', async () => {
  const { keepLeftTake } = await page()
  localStorage.setItem(KEY, 'Yes. mend the gate')
  await keepLeftTake(KEY, clip, { words: 'mend the gate', start: 5 })
  await vi.advanceTimersByTimeAsync(10)
  expect(localStorage.getItem(KEY)).toBe(`Yes. ${ALL}`)
  expect(localStorage.getItem(STORE)).toBeNull()
})

it('a box that shows the draft takes them itself, once it can', async () => {
  const { keepLeftTake, onLeftWords } = await page()
  let composing = true
  const took: unknown[] = []
  const off = onLeftWords(KEY, (words, shown) => { if (composing) return false; took.push([words, shown]); return true })
  await keepLeftTake(KEY, clip, { words: 'mend', start: 0 })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(took).toEqual([])
  composing = false
  await vi.advanceTimersByTimeAsync(1_000)
  expect(took).toEqual([[ALL, { words: 'mend', start: 0 }]])
  expect(localStorage.getItem(KEY)).toBeNull()
  off()
})

it('asks again while Walnut is away, and a page that ended leaves it to the next', async () => {
  net.hear = async () => { throw new TypeError('Failed to fetch') }
  const first = await page()
  await first.keepLeftTake(KEY, clip, null)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(net.asked).toBeGreaterThan(1)
  expect(JSON.parse(localStorage.getItem(STORE)!)).toHaveLength(1)
  net.hear = async () => ({ text: ALL, durationMs: 9 })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(localStorage.getItem(KEY)).toBe(ALL)
  expect([localStorage.getItem(STORE), net.told]).toEqual([null, []])
})

it('the next page goes on with what the one before left', async () => {
  vi.stubGlobal('navigator', { locks: { request: async (_n: string, run: () => Promise<void>) => run() } })
  disk.set('c-1', { blob: clip.blob, updatedAt: 1 })
  localStorage.setItem(STORE, JSON.stringify([{ key: KEY, shown: null, since: 1, voice: { clip: 'c-1', format: 'webm', secs: 3, before: '', after: '' } }]))
  const { resumeLeftTakes } = await page()
  const fresh = await import('../../web/src/voice/kept-voice')
  vi.spyOn(fresh.clipStore, 'get').mockImplementation(async (k) => (disk.get(k) ?? null) as never)
  vi.spyOn(fresh.clipStore, 'delete').mockResolvedValue(undefined)
  resumeLeftTakes(); resumeLeftTakes()
  await vi.advanceTimersByTimeAsync(10)
  expect([localStorage.getItem(KEY), net.asked, localStorage.getItem(STORE)]).toEqual([ALL, 1, null])
})

it('one that cannot be made words keeps its recording, and it is said', async () => {
  net.hear = async () => { throw new Error('this clip cannot be read') }
  net.refuse = true
  const { keepLeftTake } = await page()
  localStorage.setItem(KEY, 'mend')
  await keepLeftTake(KEY, clip, { words: 'mend', start: 0 })
  await settle(); await vi.advanceTimersByTimeAsync(1_000)
  // The recordings did not take it yet: nothing is said of them, and it is still kept here.
  expect([net.told, JSON.parse(localStorage.getItem(STORE)!).length]).toEqual([[], 1])
  net.refuse = false
  await vi.advanceTimersByTimeAsync(10_000)
  expect(localStorage.getItem(KEY)).toBe('mend')
  expect([net.saved, net.told, localStorage.getItem(STORE)]).toEqual([['mend'], ['Some of what you said could not be made words'], null])
})

it('a draft let go of since gets none', async () => {
  const { keepLeftTake } = await page()
  const { discardDraft } = await import('../../web/src/utils/drafts')
  localStorage.setItem(KEY, 'mend')
  const startedAt = Date.now()
  await vi.advanceTimersByTimeAsync(2_000)
  discardDraft(KEY)
  await keepLeftTake(KEY, { ...clip, startedAt }, { words: 'mend', start: 0 })
  await vi.advanceTimersByTimeAsync(1_000)
  expect([localStorage.getItem(KEY), net.asked, localStorage.getItem(STORE)]).toEqual([null, 1, null])
  // What he says for it after that is its own.
  await vi.advanceTimersByTimeAsync(5_000)
  await keepLeftTake(KEY, { ...clip, startedAt: Date.now() }, null)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(localStorage.getItem(KEY)).toBe(ALL)
})

it('where the person changed the preview their text stands, and the recording is kept', async () => {
  const { keepLeftTake } = await page()
  localStorage.setItem(KEY, 'mend the fence')
  await keepLeftTake(null, clip, null)
  await vi.advanceTimersByTimeAsync(1_000)
  expect([localStorage.getItem(KEY), net.asked, localStorage.getItem(STORE)]).toEqual(['mend the fence', 1, null])
})
