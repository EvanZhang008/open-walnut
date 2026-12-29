/**
 * What one key in a composer costs the page (web/src/components/chat/ChatInput.tsx, key-fit.ts, ComposerRefLayer.tsx,
 * steady-props.ts): the box draws once, and the page is laid out once, by a read that comes after everything the
 * key wrote. 2026-12-28, 254 keys of fast typing, 191 of them over their 50 ms: a key anywhere but at the end of
 * the text (a word put in the middle, a letter taken back, a word chosen in an input method) set the box's height to
 * auto, read it and wrote it back, two layouts of the page; a box with a reference in it was read twice, once by
 * each of its two layers; a box at its most height was read though more text cannot change it; and an owner that
 * keeps the text drew the box a second time.
 *
 * Counted, never timed, on a page where every size read is seen (helpers/key-page.ts). The second half holds what he
 * sees: the height after any edit is the one a full fit gives. Real React; invented garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, act, useState } from '../../web/node_modules/react/index.js'
import { keyPage, linesOf, LINE, MAX, PAD, type Cost } from './helpers/key-page'
import { taskRefTag } from '../../web/src/utils/entity-ref-tags'

const drew = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../web/src/utils/render-count', async (own) => ({ ...(await own<object>()), countRender: (what: string) => { if (what === 'ChatInput') drew.n++ } }))
/** What the box handed its mic: a test speaks through it. */
const mic = vi.hoisted(() => ({ onTranscribe: (_words: string) => {} }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: (p: typeof mic) => { mic.onTranscribe = p.onTranscribe; return null } }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))

const page = keyPage()
// React asks the document what events it knows as it loads.
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { ChatInput } = await import('../../web/src/components/chat/ChatInput')
const { ReplyComposer } = await import('../../web/src/components/chat/ReplyComposer')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let drafts = 0
const told: string[] = []
/** Draws the owner again, as a write of something it shows does. */
let ownerAgain = () => {}
/** The composers he types in: a chat's own, the reply field of a thread's card, and one whose owner keeps the text. */
const BOXES: Record<string, (key: string) => unknown> = {
  'a chat\'s composer': (draftKey) => h(ChatInput, { onSend: () => {}, fileTarget: { sessionId: 's-1' }, draftKey } as never),
  'a card\'s reply field': (draftKey) => h(ReplyComposer, { placeholder: 'Reply', draftKey, onSend: async () => true, sessionId: null } as never),
}
function Owner({ of }: { of: () => unknown }) { const [, again] = useState(0); ownerAgain = () => again((n: number) => n + 1); return of() as never }
function Keeps({ draftKey }: { draftKey: string }) { const [, set] = useState(''); return h(ChatInput, { onSend: () => {}, draftKey, onValueChange: (t: string) => { told.push(t); set(t) } } as never) }

async function mount(of: (key: string) => unknown, text: string): Promise<HTMLTextAreaElement> {
  const key = `draft:garden:${drafts++}`
  localStorage.setItem(key, text)
  const host = page.doc.createElement('div'); page.doc.body.appendChild(host)
  root = createRoot(host) as never
  await act(async () => { root!.render(h(Owner, { of: () => of(key) })) })
  await act(async () => { page.frames() })
  return host.querySelector('textarea') as unknown as HTMLTextAreaElement
}
async function gone() { if (root) await act(async () => { root!.unmount() }); root = null; page.doc.body.innerHTML = '' }
afterEach(gone)

/** One key: the browser puts `next` in the box and says so. What it cost until the frame, and that frame's own layout. */
async function key(box: HTMLTextAreaElement, next: string): Promise<Cost & { draws: number; pageLaidOut: number; read: number }> {
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  page.start(); drew.n = 0
  await act(async () => { page.type(box, next); box.dispatchEvent(new Event('input', { bubbles: true })) })
  const cost = page.cost(), draws = drew.n
  await act(async () => { page.frames() })
  return { ...cost, draws, pageLaidOut: cost.layouts + cost.frame, read: Object.values(cost.reads).reduce((a, b) => a + b, 0) }
}
const put = (text: string, at: number, what: string) => text.slice(0, at) + what + text.slice(at)

const WRAPPED = 'water the east beds and then the west ones, twice a day while it is hot'
const LONG = Array.from({ length: 40 }, (_, i) => `row ${i} of the plan, with words enough in it to take two lines`).join('\n')
const TEXTS = { 'a few words': 'water the', 'three lines': `${WRAPPED}\nand mulch`, 'forty rows, scrolling': LONG }
/** The keys, and whether one may have taken a line away: only then is the box measured in full (a second layout). */
const KEYS: Record<string, { next: (t: string) => string; full: (text: string) => boolean }> = {
  'a letter at the end': { next: (t) => `${t}a`, full: () => false },
  'a letter in a word in the middle': { next: (t) => put(t, 3, 'b'), full: () => false },
  'a letter taken back': { next: (t) => t.slice(0, -1), full: (name) => name === 'three lines' },
  'letters made a Han word by an input method': { next: (t) => `${t.slice(0, -2)}\u6c34`, full: (name) => name === 'three lines' },
}
const PILL = ` ${taskRefTag('t-1', 'Garden planner')} and`

describe('a key draws its box once and lays the page out once', () => {
  for (const [box, of] of Object.entries(BOXES)) {
    for (const [name, text] of Object.entries(TEXTS)) {
      it(`${box}, ${name}`, async () => {
        const got: Record<string, unknown> = {}, want: Record<string, unknown> = {}
        for (const [what, k] of Object.entries(KEYS)) {
          const el = await mount(of, text)
          await key(el, `${el.value} z`)
          const cost = await key(el, k.next(el.value))
          got[what] = { draws: cost.draws, pageLaidOut: cost.pageLaidOut, fewReads: cost.read <= 4 }
          want[what] = { draws: 1, pageLaidOut: k.full(name) ? 2 : 1, fewReads: true }
          await gone()
        }
        expect(got).toEqual(want)
      })
    }

    it(`${box}, a reference drawn as a pill in it: both layers of the box are read in the one layout`, async () => {
      for (const text of ['see', LONG]) {
        const el = await mount(of, text)
        await key(el, `${el.value}${PILL}`)
        expect(page.doc.querySelector('.chat-input-ref-layer')).not.toBeNull()
        for (const next of [`${el.value}a`, put(el.value, 2, 'b')]) expect(await key(el, next)).toMatchObject({ draws: 1, pageLaidOut: 1 })
        await gone()
      }
    })
  }

  it('at its most height a longer text is not measured at all', async () => {
    const el = await mount(BOXES['a chat\'s composer']!, LONG)
    await key(el, `${el.value} z`)
    expect((await key(el, `${el.value}a`)).reads).toEqual({})
  })

  it('an owner that keeps the text draws with the box, once, and is told each text once', async () => {
    const el = await mount((draftKey) => h(Keeps, { draftKey }), 'water')
    told.length = 0
    expect(await key(el, 'waters')).toMatchObject({ draws: 1, pageLaidOut: 1 })
    expect(await key(el, 'waters now')).toMatchObject({ draws: 1 })
    expect(told).toEqual(['waters', 'waters now'])
  })

  it('a write that draws the owner again (a task of the list changed) draws no box and reads nothing', async () => {
    for (const of of Object.values(BOXES)) {
      const el = await mount(of, TEXTS['three lines'])
      await key(el, `${el.value} z`)
      page.start(); drew.n = 0
      await act(async () => { ownerAgain() })
      expect({ draws: drew.n, reads: page.cost().reads }).toEqual({ draws: 0, reads: {} })
      await gone()
    }
  })
})

describe('what he sees is as it was', () => {
  const fits = (text: string) => { const own = linesOf(text, page.cols) * LINE + PAD; return { height: `${Math.min(own, MAX)}px`, overflowY: own > MAX ? 'auto' : 'hidden' } }

  it('after any edit, typed fast, the box stands at the height of a full fit, before the frame', async () => {
    let seed = 7
    const upTo = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
    const PIECES = ['a', 'b', 'wheelbarrow', ' ', ' ', '\n', '\u6c34', '\u571f\u8c46', 'x y', '-', '7', '\u00e9']
    for (let run = 0; run < 12; run++) {
      page.cols = [12, 23, 40][run % 3]!
      const el = await mount(BOXES[run % 2 ? 'a chat\'s composer' : 'a card\'s reply field']!, ['', WRAPPED, 'a\nb\nc'][run % 3]!)
      for (let k = 0; k < 60; k++) {
        const was = el.value, at = upTo(was.length + 1), what = upTo(10)
        const next = what < 3 ? `${was}${PIECES[upTo(PIECES.length)]}` : what < 6 ? put(was, at, PIECES[upTo(PIECES.length)]!) : what < 9 ? was.slice(0, at) + was.slice(Math.min(was.length, at + 1 + upTo(4))) : was.slice(0, at)
        const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
        await act(async () => { page.type(el, next); el.dispatchEvent(new Event('input', { bubbles: true })) })
        expect({ height: el.style.height, overflowY: el.style.overflowY }, `run ${run}, key ${k}: ${JSON.stringify(was)} to ${JSON.stringify(next)}`).toEqual(fits(next))
      }
      await gone()
    }
    page.cols = 40
  })

  it('the layer of pills stands as high as the box the key made taller, in the same frame', async () => {
    const el = await mount(BOXES['a chat\'s composer']!, 'see')
    await key(el, `${el.value}${PILL}`)
    const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
    await act(async () => { page.type(el, `${el.value}\nnext`); el.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(el.style.height).toBe(`${2 * LINE + PAD}px`)
    expect((page.doc.querySelector('.chat-input-ref-layer') as unknown as HTMLElement).style.height).toBe(el.style.height)
  })

  it('a send goes to the owner\'s latest handler, though the box did not draw for it', async () => {
    const sent: string[] = []
    let who = 'first'
    const el = await mount((draftKey) => { const by = who; return h(ChatInput, { onSend: (t: string) => { sent.push(`${by}: ${t}`) }, draftKey } as never) }, 'water')
    who = 'second'
    drew.n = 0
    await act(async () => { ownerAgain() })
    expect(drew.n).toBe(0)
    const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
    await act(async () => { el.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Enter', keyCode: 13 })) })
    expect(sent).toEqual(['second: water'])
  })
})

describe('what an owner is told of the text', () => {
  /** What the owner heard, in order: each text it was told, and each send as its handler began. */
  let heard: string[] = []
  const listening = (taken: () => void | Promise<boolean> = () => {}, more: object = {}) => (draftKey: string) =>
    h(ChatInput, { onSend: (t: string) => { heard.push(`send: ${t}`); return taken() }, onValueChange: (t: string) => { heard.push(`told: ${t}`) }, draftKey, ...more } as never)
  const mounted = async (of: (key: string) => unknown, text = '') => { const el = await mount(of, text); heard = []; return el }
  const say = async (el: HTMLTextAreaElement, type: string, more: object = {}) => {
    const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
    // A landing that waited for an input method comes in a task of its own.
    await act(async () => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), more)); await new Promise((r) => setTimeout(r, 5)) })
  }
  const enter = (el: HTMLTextAreaElement) => say(el, 'keydown', { key: 'Enter', keyCode: 13 })

  it('a send: the box is empty, told once, after the handler began; the same first letter is told again', async () => {
    const el = await mounted(listening())
    await key(el, 'w')
    await enter(el)
    await key(el, 'w')
    expect(heard).toEqual(['told: w', 'send: w', 'told: ', 'told: w'])
  })

  it('an owner that keeps the text draws with the box at a send too: no second draw to be told', async () => {
    const el = await mount((draftKey) => h(Keeps, { draftKey }), 'water')
    const alone = await mount(BOXES['a chat\'s composer']!, 'water')
    drew.n = 0
    await enter(alone)
    const own = drew.n
    drew.n = 0; told.length = 0
    await enter(el)
    expect(told).toEqual([''])
    expect(drew.n).toBe(own)
  })

  it('a refused send: told empty, then the words that came back', async () => {
    let answer = (_ok: boolean) => {}
    const el = await mounted(listening(() => new Promise<boolean>((done) => { answer = done })), 'water the beds')
    await enter(el)
    expect(heard).toEqual(['send: water the beds', 'told: '])
    await act(async () => { answer(false) })
    expect(el.value).toBe('water the beds')
    expect(heard).toEqual(['send: water the beds', 'told: ', 'told: water the beds'])
  })

  it('dictated words: told as they land, once', async () => {
    const el = await mounted(listening(), 'water')
    await act(async () => { mic.onTranscribe('the beds') })
    expect(el.value).toBe('water the beds')
    expect(heard).toEqual(['told: water the beds'])
  })

  it('dictated words that land and go in one moment, their send having waited for an input method: told empty at the end', async () => {
    const el = await mounted(listening(undefined, { allowEmptySend: true }))
    // Send can be pressed over an empty box (a picture is in it, or its owner allows it).
    // A page with no composition events of its own: React reads them from the input method's keys.
    await say(el, 'keydown', { key: 'Process', keyCode: 229 })
    await act(async () => { mic.onTranscribe('water the beds') })
    await say(page.doc.querySelector('.chat-send-btn-icon') as unknown as HTMLTextAreaElement, 'click')
    expect(heard).toEqual([])
    await say(el, 'keyup', { key: ' ', keyCode: 32 })
    expect(el.value).toBe('')
    expect(heard).toEqual(['told: water the beds', 'send: water the beds', 'told: '])
  })
})
