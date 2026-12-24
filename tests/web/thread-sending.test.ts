/**
 * His reply's line on the card's field (web/src/components/org/thread-sending.tsx), review r1 of QA
 * round 2 (2026-12-20), finding 2: the line is never left standing. It shows from his Send ("Sending"),
 * says "Sent" once the send is taken, and ends at the card's first update after that, at once when the
 * thread already holds his words, when the card's stay ends, and at a failure. Under the one-card
 * switch only. A send that answers a decision starts none (the card field asks for it only without a
 * decision: read from its source). Real React on a DOM; invented garden words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
}))
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { useSending } = await import('../../web/src/components/org/thread-sending')

type Api = ReturnType<typeof useSending>
let api: Api
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
function Probe({ t, staying }: { t: { updatedAt?: string; messages: Array<{ id: string; text: string }> }; staying: boolean }) {
  api = useSending(t, staying)
  return null
}
const T0 = { updatedAt: '2026-12-20T10:00:00.000Z', messages: [{ id: 'tm-0c1d2e3f5a01', text: 'Is the heap warm?' }] }
const WORDS = 'Shall I add a barrow of leaves too?'
const stored = { ...T0, updatedAt: '2026-12-20T10:01:00.000Z', messages: [...T0.messages, { id: 'tm-0c1d2e3f5a02', text: WORDS }] }
const draw = async (t: typeof T0, staying = false) => { await act(async () => { root!.render(createElement(Probe, { t, staying })) }) }
const seen = () => ({ text: api.text, mark: api.mark })

beforeEach(() => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  flags.threads_one_card = true
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  for (const k of Object.keys(flags)) delete flags[k]
})

describe('the line of his reply on its way ends; it is never left standing', () => {
  it('Sending, then Sent, then gone at the card\'s first update after the send was taken', async () => {
    await draw(T0)
    await act(async () => { api.begin(WORDS) })
    expect(seen()).toEqual({ text: WORDS, mark: 'Sending' })
    await act(async () => { api.taken() })
    expect(seen()).toEqual({ text: WORDS, mark: 'Sent' })
    // Drawn again with the same thread: still there.
    await draw({ ...T0, messages: [...T0.messages] })
    expect(seen().mark).toBe('Sent')
    // The server's words changed (not his words: rewritten): the line ends all the same.
    await draw({ ...T0, updatedAt: '2026-12-20T10:01:00.000Z', messages: [...T0.messages, { id: 'tm-0c1d2e3f5a02', text: 'Add a barrow of leaves.' }] })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('the stored copy came before the send was taken: no line once it is taken', async () => {
    await draw(T0)
    await act(async () => { api.begin(WORDS) })
    await draw(stored)
    await act(async () => { api.taken() })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('the card\'s stay ends: the line ends with it', async () => {
    await draw(T0, false)
    await act(async () => { api.begin(WORDS) })
    await draw(T0, true)
    await act(async () => { api.taken() })
    expect(seen().mark).toBe('Sent')
    await draw(T0, false)
    expect(seen()).toEqual({ text: null, mark: null })
  })
  // 2026-12-24: two questions in a row on a card that held its place, and only the second was left on it.
  it('two sends in a row on a card that holds its place: both stand, each till the card draws it; a failed one goes alone', async () => {
    const SECOND = 'And who turns the heap?'
    await draw(T0, true)
    for (const words of [WORDS, SECOND]) { await act(async () => { api.begin(words) }); await act(async () => { api.taken() }) }
    const both = () => [...api.earlier, ...(api.text ? [{ text: api.text, mark: api.mark }] : [])]
    expect(both()).toEqual([{ text: WORDS, mark: 'Sent' }, { text: SECOND, mark: 'Sent' }])
    await act(async () => { api.begin('And when?') })
    expect(both().map((s) => s.mark)).toEqual(['Sent', 'Sent', 'Sending'])
    await act(async () => { api.failed() })
    expect(both().map((s) => s.text)).toEqual([WORDS, SECOND])
    await draw(stored, true)
    expect(both()).toEqual([{ text: SECOND, mark: 'Sent' }])
    await draw(stored, false)
    expect(both()).toEqual([])
  })
  // 2026-12-24: his follow-up on a card he had greyed with Acknowledge was nowhere on it till his Clear all.
  // The greyed card is drawn as at his press, so its update brings no words of his: the line is their one place.
  it('on a card that holds its place the line stays through an update that brings none of his words', async () => {
    await draw(T0, true)
    await act(async () => { api.begin(WORDS) })
    await act(async () => { api.taken() })
    await draw({ ...T0, updatedAt: '2026-12-20T10:01:00.000Z', messages: [...T0.messages] }, true)
    expect(seen(), 'his words are still on the card').toEqual({ text: WORDS, mark: 'Sent' })
    await draw({ ...T0, updatedAt: '2026-12-20T10:02:00.000Z', messages: [...T0.messages, { id: 'tm-0c1d2e3f5a03', text: 'The heap is at 55 degrees.' }] }, true)
    expect(seen(), 'still, through words that are not his').toEqual({ text: WORDS, mark: 'Sent' })
  })
  it('on a card that holds its place the line ends once the card as drawn holds his words: said once, never twice', async () => {
    await draw(T0, true)
    await act(async () => { api.begin(WORDS) })
    await act(async () => { api.taken() })
    await draw(stored, true)
    expect(seen()).toEqual({ text: null, mark: null })
  })
  // The class: every way the line can end names where his words are then. A new way to end it joins this list.
  it('every end of the line is one of the known ones: a failure, the stay\'s end, or his words drawn by the card', () => {
    const src = fs.readFileSync('web/src/components/org/thread-sending.tsx', 'utf8')
    const ends = src.match(/set\(\[\]\)|set\(\(all\) => all\.(?:filter|flatMap)\(/g) ?? []
    expect(ends.length, 'a new end of the line: say where his words are drawn after it, then count it here').toBe(4)
    expect(src).toMatch(/news !== s\.taken && \(!staying \|\| holdsWords\(t, s\)\);\s+if \(sends\.some\(over\)\) set\(\(all\) => all\.filter\(\(s\) => !over\(s\)\)\)/)
    expect(src).toMatch(/if \(was\.current && !staying\) set\(\[\]\)/)
    expect(src).toMatch(/holdsWords\(now\.current\.t, x\) \? \[\] :/)
    expect(src).toMatch(/failed: \(\) => \{ const s = newest\.current; set\(\(all\) => all\.filter\(\(x\) => x !== s\)\); \}/)
  })
  it('a failure takes it away at once', async () => {
    await draw(T0)
    await act(async () => { api.begin(WORDS) })
    await act(async () => { api.failed() })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('with the one-card switch off: no line at all', async () => {
    delete flags.threads_one_card
    await draw(T0)
    await act(async () => { api.begin(WORDS) })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('the card field starts it for every send but a decision\'s answer in a list that keeps no greyed card, and ends it on every way the send ends', () => {
    const src = fs.readFileSync('web/src/components/org/thread-card-field.tsx', 'utf8')
    expect(src).toMatch(/const d = to\.to === 'decision' \? slot\.decision\(\) : null;[\s\S]*?if \(!d \|\| holds\) reply\.begin\(text\);/)
    expect(src).toMatch(/if \(ok\) reply\.taken\(\); else reply\.failed\(\);/)
    expect(src).toMatch(/catch \(e\) \{ reply\.failed\(\); throw e; \}/)
    // In the note's one slot, never a row of its own above the field.
    // His reply first while the field is empty (it still counts his words as his until the send settles), then where new words go.
    expect(src).toMatch(/note=\{reply\.text && reply\.mark && !showing \? \{ text: reply\.text, mark: reply\.mark, earlier: reply\.earlier \} : line \? \{ text: line \} : room\}/)
    // Nothing to say: the slot's room, hidden, never no slot (the first word moves nothing below).
    expect(src).toMatch(/const room = \{ text: [^\n]*hidden: true \};/)
    expect(fs.readFileSync('web/src/components/org/thread-card-answer.tsx', 'utf8')).not.toMatch(/SendingLine|useSending/)
  })
})
