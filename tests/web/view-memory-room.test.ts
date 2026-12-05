/**
 * A keyed view's room (web/src/utils/view-memory.ts) and the thread cards' folds that fill it
 * (web/src/components/actions/AskFold.tsx, org/thread-fold.tsx). A keyed view keeps only so many
 * ids, and the server keeps a pref of at most 8 KB, so:
 *  - a choice is cleared by removing its pair, never by storing an empty one: an empty pair takes
 *    the place of one of his real choices (each Show on a card that starts folded used to store one
 *    under the fold's key, so about 64 Shows pushed his own folds out);
 *  - the thread cards keep THREAD_FOLDS_MAX of each choice, the oldest dropped first, never another;
 *  - a keyed view never grows past VIEW_IDS_CHARS of text, so the server always syncs it.
 * Mounted for real (linkedom + the web app's own React) on the real view memory over a stub storage.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: () => false,
  useExperimentalFlags: () => ({}),
  experimentalOn: () => false,
}))

const { useAskFold, OPENED } = await import('../../web/src/components/actions/AskFold')
const { THREAD_FOLDS_MAX } = await import('../../web/src/components/org/thread-fold')
const { VIEW_IDS_CHARS, VIEW_IDS_MAX, storedText, viewKey } = await import('../../web/src/utils/view-memory')

const store = new Map<string, string>()
/** Every text written to storage, in order. */
const writes: Array<[string, string]> = []
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
type Fold = ReturnType<typeof useAskFold>
let last: Fold
const Probe = ({ id, sig, starts }: { id: string; sig: string; starts?: boolean }) => { last = useAskFold('org-thread', id, sig, undefined, starts); return null }
const at = async (id: string, sig: string, starts?: boolean): Promise<Fold> => { await act(async () => { root!.render(h(Probe, { id, sig, starts })) }); return last }
const run = async (f: () => void) => { await act(async () => { f() }) }

const FOLD = viewKey('ask-fold', 'org-thread')
const OPEN = viewKey('ask-fold', `org-thread${OPENED}`)
const pairs = (key: string): Array<[string, unknown]> => JSON.parse(store.get(key) ?? '[]')
const ids = (key: string) => pairs(key).map(([id]) => id)
/** A thread id the shape Walnut makes (th- and 12 hex digits). */
const th = (n: number) => `th-${n.toString(16).padStart(12, '0')}`

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  store.clear()
  writes.length = 0
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); writes.push([k, v]) },
    removeItem: (k: string) => { store.delete(k) },
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('thread card folds keep his choices', () => {
  it('70 Shows in a row keep his 3 earlier folds', async () => {
    const his = [th(1), th(2), th(3)]
    for (const id of his) await run((await at(id, 'needs||', false)).fold)
    for (let i = 0; i < 70; i++) await run((await at(th(100 + i), 'waiting||', true)).show)
    expect(ids(FOLD)).toEqual(his)
    for (const id of his) expect((await at(id, 'needs||', false)).folded, id).toBe(true)
    expect(ids(OPEN)).toHaveLength(70)
    for (let i = 0; i < 70; i++) expect((await at(th(100 + i), 'waiting||', true)).folded).toBe(false)
  })

  it('no empty pair is ever stored, whatever he does', async () => {
    // Fold, Show, fold again, a new signature (both choices dropped), Show with the rule off.
    for (let i = 0; i < 5; i++) {
      const id = th(i)
      await run((await at(id, 'needs||', false)).fold)
      await run((await at(id, 'needs||', false)).show)
      await run((await at(id, 'waiting||', true)).show)
      await run((await at(id, 'waiting||', true)).fold)
      await run((await at(id, 'waiting||', true)).show)
      await at(id, 'needs|ask-1|', false)
      await run((await at(id, 'needs|ask-1|')).fold)
      await run((await at(id, 'needs|ask-1|')).show)
      await run((await at(id, 'needs|ask-2|')).fold)
      await at(id, 'working||')
    }
    const askFold = writes.filter(([k]) => k === FOLD || k === OPEN)
    expect(askFold.length).toBeGreaterThan(20)
    for (const [k, text] of askFold) for (const [id, v] of JSON.parse(text) as Array<[string, unknown]>) expect(v, `${k} ${id}`).not.toBe('')
  })

  it('the empty pairs an older build stored are cleared by the next write, and his folds stay', async () => {
    const old: Array<[string, string]> = [[th(1), 'needs||'], [th(2), 'read||']]
    for (let i = 0; i < VIEW_IDS_MAX - 2; i++) old.push([th(500 + i), ''])
    store.set(FOLD, JSON.stringify(old))
    await run((await at(th(1), 'needs||', false)).show)
    expect(pairs(FOLD)).toEqual([[th(2), 'read||']])
  })

  it('past THREAD_FOLDS_MAX the oldest choice is dropped, in the order he made them', async () => {
    expect(THREAD_FOLDS_MAX).toBeGreaterThan(VIEW_IDS_MAX)
    const n = THREAD_FOLDS_MAX + 5
    for (let i = 0; i < n; i++) await run((await at(th(i), 'waiting||', true)).show)
    const want = Array.from({ length: THREAD_FOLDS_MAX }, (_, i) => th(i + 5))
    expect(ids(OPEN)).toEqual(want)
    // The five oldest Shows are forgotten (folded by their rule again); the sixth is kept.
    for (let i = 0; i < 5; i++) expect((await at(th(i), 'waiting||', true)).byDefault).toBe(true)
    expect((await at(th(5), 'waiting||', true)).folded).toBe(false)
    // The usual pair fits all of them in what the server syncs.
    expect(store.get(OPEN)!.length).toBeLessThanOrEqual(VIEW_IDS_CHARS)
  })
})

describe('a keyed view stays within what the server syncs', () => {
  it('drops the oldest ids once the text would pass VIEW_IDS_CHARS, never the newest', () => {
    let text: string | null = null
    const long = (n: number) => `id-${n}-${'x'.repeat(90)}`
    for (let i = 0; i < 200; i++) text = storedText(text, long(i), `value-${i}`, { max: 500 })
    expect(text!.length).toBeLessThanOrEqual(VIEW_IDS_CHARS)
    const kept = (JSON.parse(text!) as Array<[string, string]>).map(([id]) => id)
    expect(kept.length).toBeGreaterThan(50)
    expect(kept.length).toBeLessThan(200)
    // A run of the newest, last written last.
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, i) => long(200 - kept.length + i)))
    // The next older one would not fit: the text is as full as the bound lets it be.
    const older = 200 - kept.length - 1
    expect(text!.length + JSON.stringify([long(older), `value-${older}`]).length + 1).toBeGreaterThan(VIEW_IDS_CHARS)
  })

  it('removes a pair when the value is undefined, and keeps VIEW_IDS_MAX by default', () => {
    let text: string | null = null
    for (let i = 0; i < VIEW_IDS_MAX + 3; i++) text = storedText(text, `n${i}`, true)
    expect((JSON.parse(text!) as unknown[]).length).toBe(VIEW_IDS_MAX)
    text = storedText(text, 'n10', undefined)
    expect((JSON.parse(text) as Array<[string]>).some(([id]) => id === 'n10')).toBe(false)
    expect((JSON.parse(text) as unknown[]).length).toBe(VIEW_IDS_MAX - 1)
  })
})
