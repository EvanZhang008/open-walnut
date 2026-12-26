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
const { withoutPlaced } = await import('../../web/src/components/org/sent-in-place')

type Api = ReturnType<typeof useSending>
let api: Api
/** The send begun last, as the field keeps it to say how it settled. */
let sent: ReturnType<Api['begin']> = null
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
function Probe({ t, staying, held }: { t: { updatedAt?: string; messages: Array<{ id: string; text: string }> }; staying: boolean; held?: boolean }) {
  api = useSending(t, staying, held)
  return null
}
let T0 = { id: 'th-0c1d2e3f0000', updatedAt: '2026-12-20T10:00:00.000Z', messages: [{ id: 'tm-0c1d2e3f5a01', text: 'Is the heap warm?' }] }
const WORDS = 'Shall I add a barrow of leaves too?'
let stored = { ...T0, updatedAt: '2026-12-20T10:01:00.000Z', messages: [...T0.messages, { id: 'tm-0c1d2e3f5a02', text: WORDS }] }
let no = 0
const draw = async (t: typeof T0, staying = false, held?: boolean) => { await act(async () => { root!.render(createElement(Probe, { t, staying, ...(held === undefined ? {} : { held }) })) }) }
const seen = () => ({ text: api.text, mark: api.mark })

beforeEach(() => {
  // Each case has a thread of its own: what he sent is kept by thread.
  const id = `th-0c1d2e3f${String(++no).padStart(4, '0')}`
  T0 = { ...T0, id }; stored = { ...stored, id }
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
    await act(async () => { sent = api.begin(WORDS) })
    expect(seen()).toEqual({ text: WORDS, mark: 'Sending' })
    await act(async () => { api.taken(sent) })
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
    await act(async () => { sent = api.begin(WORDS) })
    await draw(stored)
    await act(async () => { api.taken(sent) })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('the card\'s stay ends: the line ends with it', async () => {
    await draw(T0, false)
    await act(async () => { sent = api.begin(WORDS) })
    await draw(T0, true)
    await act(async () => { api.taken(sent) })
    expect(seen().mark).toBe('Sent')
    await draw(T0, false)
    expect(seen()).toEqual({ text: null, mark: null })
  })
  // 2026-12-24: on a card with one more answer unread only the answered box greys, the card is drawn live, and the line went
  // at the first news with his words a new box: every card below went 117 px down.
  it('their one place on a card he greyed a part of: it stands while their box is left out, and ends as that box says more, or with the stay', async () => {
    const send = async () => {
      await draw(T0, false, false)
      await act(async () => { sent = api.begin(WORDS, { from: 'line' }) })
      const place = sent!
      expect(api.places).toEqual([place])
      await draw(T0, false, true)
      await act(async () => { api.taken(sent) })
      // Filed: the thread holds them, the card as drawn does not, their place says them.
      const drawn = withoutPlaced(stored as never, api.places, new Set()) as typeof T0
      expect(drawn.messages.map((m) => m.id)).toEqual([T0.messages[0]!.id])
      await draw(drawn, false, true)
      expect(seen()).toEqual({ text: WORDS, mark: 'Sent' })
      expect(api.places).toEqual([place])
      return { place, drawn }
    }
    const { place } = await send()
    // Their box has an answer now: it is drawn, and says them.
    expect(withoutPlaced(stored as never, [place], new Set([place]))).toBe(stored)
    await draw({ ...stored, updatedAt: '2026-12-20T10:02:00.000Z' }, false, true)
    expect([seen().text, api.places]).toEqual([null, []])
    // His Clear all: the greyed part is let go, and the words are a box of the card.
    for (const t of [T0, stored]) t.id += 'b'
    const { drawn } = await send()
    await draw(drawn, false, false)
    expect([seen().text, api.places]).toEqual([null, []])
  })
  it('a send that did not go leaves no place', async () => {
    await draw(T0, false, false)
    await act(async () => { sent = api.begin(WORDS, { from: 'line' }) })
    await act(async () => { api.failed(sent) })
    expect(api.places).toEqual([])
  })
  // 2026-12-24: two questions in a row on a card that held its place, and only the second was left on it.
  it('two sends in a row on a card that holds its place: both stand, each till the card draws it; a failed one goes alone', async () => {
    const SECOND = 'And who turns the heap?'
    await draw(T0, true)
    for (const words of [WORDS, SECOND]) { await act(async () => { sent = api.begin(words) }); await act(async () => { api.taken(sent) }) }
    const both = () => [...api.earlier, ...(api.text ? [{ text: api.text, mark: api.mark }] : [])]
    expect(both()).toEqual([{ text: WORDS, mark: 'Sent' }, { text: SECOND, mark: 'Sent' }])
    await act(async () => { sent = api.begin('And when?') })
    expect(both().map((s) => s.mark)).toEqual(['Sent', 'Sent', 'Sending'])
    await act(async () => { api.failed(sent) })
    expect(both().map((s) => s.text)).toEqual([WORDS, SECOND])
    await draw(stored, true)
    expect(both()).toEqual([{ text: SECOND, mark: 'Sent' }])
    await draw(stored, false)
    expect(both()).toEqual([])
  })
  // The field is his while a send is on its way, so he can send the next before the first is answered: each settles alone.
  for (const [first, then] of [['A', 'B'], ['B', 'A']] as const) for (const failed of ['', 'A', 'B'] as const) {
    it(`two sends on their way at once, ${first} answered before ${then}${failed ? `, ${failed} not taken` : ''}: each line says what became of its own words`, async () => {
      await draw(T0, true)
      const on: Record<string, ReturnType<Api['begin']>> = {}
      for (const words of ['A', 'B']) await act(async () => { on[words] = api.begin(words) })
      const lines = () => Object.fromEntries([...api.earlier, ...(api.text ? [{ text: api.text, mark: api.mark }] : [])].map((s) => [s.text, s.mark]))
      const settle = (words: string) => act(async () => { (words === failed ? api.failed : api.taken)(on[words]!) })
      expect(lines()).toEqual({ A: 'Sending', B: 'Sending' })
      await settle(first)
      expect(lines()).toEqual({ ...(first === failed ? {} : { [first]: 'Sent' }), [then]: 'Sending' })
      await settle(then)
      expect(lines()).toEqual(Object.fromEntries(['A', 'B'].filter((w) => w !== failed).map((w) => [w, 'Sent'])))
    })
  }
  // 2026-12-24: his follow-up on a card he had greyed with Acknowledge was nowhere on it till his Clear all.
  // The greyed card is drawn as at his press, so its update brings no words of his: the line is their one place.
  it('on a card that holds its place the line stays through an update that brings none of his words', async () => {
    await draw(T0, true)
    await act(async () => { sent = api.begin(WORDS) })
    await act(async () => { api.taken(sent) })
    await draw({ ...T0, updatedAt: '2026-12-20T10:01:00.000Z', messages: [...T0.messages] }, true)
    expect(seen(), 'his words are still on the card').toEqual({ text: WORDS, mark: 'Sent' })
    await draw({ ...T0, updatedAt: '2026-12-20T10:02:00.000Z', messages: [...T0.messages, { id: 'tm-0c1d2e3f5a03', text: 'The heap is at 55 degrees.' }] }, true)
    expect(seen(), 'still, through words that are not his').toEqual({ text: WORDS, mark: 'Sent' })
  })
  it('on a card that holds its place the line ends once the card as drawn holds his words: said once, never twice', async () => {
    await draw(T0, true)
    await act(async () => { sent = api.begin(WORDS) })
    await act(async () => { api.taken(sent) })
    await draw(stored, true)
    expect(seen()).toEqual({ text: null, mark: null })
  })
  // The class: every way the line can end names where his words are then. A new way to end it joins this list.
  it('every end of the line is one of the known ones: a failure, the stay\'s end, or his words drawn by the card', () => {
    const src = fs.readFileSync('web/src/components/org/thread-sending.tsx', 'utf8')
    const ends = src.match(/set\(\[\]\)|set\(\(all\) => all\.(?:filter|flatMap)\(/g) ?? []
    expect(ends.length, 'a new end of the line: say where his words are drawn after it, then count it here').toBe(4)
    expect(src).toMatch(/news !== s\.news && \(\(!staying && s\.from !== 'line'\) \|\| holds\(t, s\)\);\s+if \(sends\.some\(over\)\) set\(\(all\) => all\.filter\(\(s\) => !over\(s\)\)\)/)
    expect(src).toMatch(/if \(\(was\.current\.held && !held\) \|\| \(was\.current\.staying && !staying\)\) set\(\(all\) => all\.filter\(\(s\) => held && s\.from === 'line'\)\)/)
    expect(src).toMatch(/set\(\(all\) => all\.filter\(\(x\) => x !== s \|\| !holds\(now\.current\.t, x\)\)\)/)
    expect(src).toMatch(/failed: \(s: SentInPlace \| null\) => \{ if \(s\) settle\(s, 'failed'\); set\(\(all\) => all\.filter\(\(x\) => x !== s\)\); \}/)
  })
  it('a failure takes it away at once', async () => {
    await draw(T0)
    await act(async () => { sent = api.begin(WORDS) })
    await act(async () => { api.failed(sent) })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('with the one-card switch off: no line at all', async () => {
    delete flags.threads_one_card
    await draw(T0)
    await act(async () => { sent = api.begin(WORDS) })
    expect(seen()).toEqual({ text: null, mark: null })
  })
  it('the card field starts it for every send but one the card draws as a message (foot-sent.ts) and a decision\'s answer in a list that keeps no greyed card, and ends it on every way the send ends', () => {
    const src = fs.readFileSync('web/src/components/org/thread-card-field.tsx', 'utf8')
    expect(src).toMatch(/const d = to\.to === 'decision' \? slot\.decision\(\) : null;[\s\S]*?const sent = !asMessage && \(!d \|\| holds\) \? reply\.begin\(text, \{ from: !d && holds \? 'line' : 'answer', /)
    expect(src).toMatch(/if \(ok\) reply\.taken\(sent\); else reply\.failed\(sent\);/)
    expect(src).toMatch(/catch \(e\) \{ foot\.failed\(asMessage\); reply\.failed\(sent\); throw e; \}/)
    // In the note's one slot, never a row of its own above the field.
    // His reply first while the field is empty (it still counts his words as his until the send settles), then where new words go.
    expect(src).toMatch(/note=\{\(goneLine \? \{ text: goneLine \} : null\) \?\? noteOf\(\[\.\.\.foot\.far, \.\.\.reply\.lines\]\) \?\? \(line \? \{ text: line \} : room\)\}/)
    // Nothing to say: the slot's room, hidden, never no slot (the first word moves nothing below).
    expect(src).toMatch(/const room = \{ text: [^\n]*hidden: true \};/)
    expect(fs.readFileSync('web/src/components/org/thread-card-answer.tsx', 'utf8')).not.toMatch(/SendingLine|useSending/)
  })
})
