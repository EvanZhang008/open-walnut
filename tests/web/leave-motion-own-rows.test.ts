/**
 * What his own acknowledge draws, or takes away, while the copy of what he acknowledged holds its
 * room (web/src/components/org/leave-own-rows.ts, experiment threads_close_motion), on linkedom
 * (tests/web/leave-motion-dom.ts), for every row of tests/web/thread-ack-rows.ts:
 *
 *  - a row drawn in the card of an answer he read alone ('card'), above or below it, waits unseen
 *    and shows in the commit in which the answer's copy leaves the flow; a row taken away there stays
 *    as it stood (inert, out of every query) and goes then;
 *  - a row drawn after the copy of his card in no card ('row'), in the commit of his click or a later
 *    one, waits the same way, and one taken away there stays as it stood (a row drawn anew in place of
 *    another moves nothing); a card drawn there ('cards') shows at once (news);
 *  - a cancel (his write refused), a cut-short (its bound), a hidden page and a stop show every row at
 *    once and keep nothing: nothing is left hidden or kept in the whole list; a hand-over leaves them
 *    as they stand in the root that goes whole (its copy keeps its height);
 *  - an agent's close, a row inside another card, a row above the copy and one past where the close
 *    is seen change as before (the copy then still leaves the flow early).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_AT_MS, FLIP_AHEAD_MS, coverMs } from '../../web/src/components/org/close-motion'
import { dom, flush, frames, installPage, list, page, runTimers } from './leave-motion-dom'
import { ACK_ROWS, type AckRowKind } from './thread-ack-rows'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = dom
const COVER = coverMs()
const FLIP_AT = FADE_AT_MS - FLIP_AHEAD_MS

let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
})
let skew = 0
// Frames held: each test draws them itself (frames()), so the motion's frame counter never runs on its own.
beforeEach(() => {
  page.heldFrames = []
  skew = 0
  const real = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => real() + skew)
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

/** Every row of one kind, by its file and name. */
const membersOf = (kind: AckRowKind) => Object.entries(ACK_ROWS).flatMap(([file, rows]) => Object.entries(rows).filter(([, r]) => r.kind === kind).map(([name]) => ({ file: file.split('/').at(-1)!, name })))

/** An element standing for a row of the table: its test id, its tag and class, or a component's own box. */
function rowOf(name: string): HTMLElement {
  const [tag, cls] = /^[a-z]+(\.|$)/.test(name) ? name.split('.') : ['div', undefined]
  const el = document.createElement(tag!) as unknown as HTMLElement
  if (cls) el.className = cls
  else if (name.startsWith('org-')) el.setAttribute('data-testid', name)
  else el.setAttribute('data-member', name)
  return el
}

/** A card with two answers he can acknowledge alone, each with its own Acknowledge, in a list of three cards. */
function cardWithAnswers(prefix: string) {
  const ul = list(3, prefix)
  const card = ul.children[0] as HTMLElement
  card.textContent = ''
  const ol = document.createElement('ol')
  for (let k = 0; k < 2; k++) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread-entry')
    li.setAttribute('data-entry', `e${k}`)
    li.setAttribute('data-ack-id', `m${k}`)
    const ack = document.createElement('button')
    ack.setAttribute('data-testid', 'org-thread-entry-ack')
    li.appendChild(ack)
    ol.appendChild(li)
  }
  card.appendChild(ol)
  return { ul, card, ol }
}

/** A list of cards in its root, the way the lists draw them (a group's list in the list's root). */
function listInRoot(prefix: string, n = 4) {
  const ul = list(n, prefix)
  const root = document.createElement('div')
  document.getElementById('app')!.appendChild(root)
  root.appendChild(ul)
  return { root: root as unknown as HTMLElement, ul }
}

const leaving = (root: Element) => root.querySelector('[data-leaving][data-testid^="thread"]') as HTMLElement | null
const hidden = (el: HTMLElement) => el.style.display === 'none'

/** The flip's clock runs out (no flip while a row of his waits), then the cover: the copy leaves the flow. */
async function toCover(copy: HTMLElement): Promise<void> {
  await runTimers((ms) => ms === FLIP_AT)
  expect(copy.style.position, 'no early flip while a row of his waits').not.toBe('absolute')
  await runTimers((ms) => ms === COVER)
}

/** Nothing is left hidden or kept anywhere in the list, and no copy. */
function nothingLeft(): void {
  const app = document.getElementById('app')!
  expect(app.querySelectorAll('[data-leaving]').length, 'no copy and no row kept as it stood').toBe(0)
  expect(Array.from(app.querySelectorAll<HTMLElement>('*')).filter(hidden).map((el) => el.outerHTML), 'nothing hidden').toEqual([])
}

async function endAll(): Promise<void> {
  for (let i = 0; i < 6; i++) { for (const a of page.played) if (!a.paused && !a.cancelled) a.done(); await frames() }
}

describe('a row drawn in the card of an answer he read alone waits until the answer leaves the flow', () => {
  for (const { file, name } of membersOf('card')) {
    it(`${file} ${name}: above and below the answer, unseen until the copy leaves the flow, then shown in that commit`, async () => {
      const { ul, card, ol } = cardWithAnswers(`c-${name}-`)
      const run = motion.attachLeaveMotion(ul)
      parts.noteOwnEntryAcks(`c-${name}-0`, ['m0'], true)
      const above = rowOf(name)
      const below = rowOf(name)
      // One commit: the answer goes, the card draws its Earlier line below and "You asked" above.
      ol.children[0]!.remove()
      card.insertBefore(above, ol)
      card.appendChild(below)
      await flush()
      const copy = leaving(ol)!
      expect(copy, 'the answer\'s copy').toBeTruthy()
      expect([hidden(above), hidden(below)]).toEqual([true, true])
      await toCover(copy)
      expect(copy.style.position, 'the copy left the flow').toBe('absolute')
      expect([hidden(above), hidden(below)], 'shown in the commit the copy left the flow').toEqual([false, false])
      await endAll()
      nothingLeft()
      run.stop()
    })
  }

  it('a row taken away in that card stays as it stood, inert and out of every query, and goes as the copy leaves the flow', async () => {
    const { ul, ol } = cardWithAnswers('taken-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('taken-0', ['m0'], true)
    // The other answer's own Acknowledge gives way to the card's as one answer is left.
    const other = ol.children[1] as HTMLElement
    const key = other.querySelector('[data-testid="org-thread-entry-ack"]') as HTMLElement
    ol.children[0]!.remove()
    key.remove()
    await flush()
    const copy = leaving(ol)!
    expect(key.isConnected, 'kept where it stood').toBe(true)
    expect(key.parentElement).toBe(other)
    expect([key.inert, key.getAttribute('aria-hidden'), key.getAttribute('data-testid')]).toEqual([true, 'true', null])
    await toCover(copy)
    expect(copy.style.position).toBe('absolute')
    expect(key.isConnected, 'gone in the commit the copy left the flow').toBe(false)
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('its card leaving meanwhile (his Acknowledge all, a fold by its word): the card\'s copy draws those rows as they were on screen', async () => {
    const { ul, card, ol } = cardWithAnswers('gone-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('gone-0', ['m0'], true)
    const key = ol.children[1]!.querySelector('[data-testid="org-thread-entry-ack"]') as HTMLElement
    const line = rowOf('org-thread-history')
    ol.children[0]!.remove()
    key.remove()
    card.appendChild(line)
    await flush()
    expect([hidden(line), key.isConnected]).toEqual([true, true])
    // Then the card goes: his close of the whole card.
    parts.noteOwnLeave('gone-0', true)
    card.remove()
    await flush()
    const copy = ul.querySelector('[data-testid="thread-leaving"]') as HTMLElement
    expect(copy, 'the card\'s copy').toBeTruthy()
    expect(copy.contains(line) && copy.contains(key), 'both inside it').toBe(true)
    expect([hidden(line), key.isConnected], 'as they were on screen: the line unseen, the key still there').toEqual([true, true])
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('a row drawn in another card, or a row in its card for an answer that is no leave of his, shows at once', async () => {
    const { ul, card, ol } = cardWithAnswers('other-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('other-0', ['m0'], true)
    ol.children[0]!.remove()
    const inOther = rowOf('org-thread-history')
    ul.children[1]!.appendChild(inOther)
    await flush()
    expect(leaving(ol)).toBeTruthy()
    expect(hidden(inOther), 'another card\'s own news').toBe(false)
    await endAll()
    run.stop()
    const quiet = cardWithAnswers('quiet-')
    const run2 = motion.attachLeaveMotion(quiet.ul)
    quiet.ol.children[0]!.remove()
    const line = rowOf('org-thread-history')
    quiet.card.appendChild(line)
    await flush()
    expect(leaving(quiet.ol), 'no leave of his: no close').toBeNull()
    expect(hidden(line)).toBe(false)
    expect(card.isConnected).toBe(true)
    run2.stop()
  })
})

describe('a row drawn after the copy of his card waits until the copy leaves the flow', () => {
  for (const { file, name } of membersOf('row')) {
    for (const late of [false, true]) {
      it(`${file} ${name}, drawn ${late ? 'a commit later (the server\'s answer)' : 'in the commit of his click'}: unseen until the copy leaves the flow`, async () => {
        const { root, ul } = listInRoot(`r-${name}-${late}-`)
        const run = motion.attachLeaveMotion(root)
        parts.noteOwnLeave(`r-${name}-${late}-1`, true)
        const row = rowOf(name)
        ul.children[1]!.remove()
        if (!late) root.appendChild(row)
        await flush()
        if (late) { skew += 800; root.appendChild(row); await flush() }
        const copy = leaving(ul)!
        expect(copy, 'his card\'s copy').toBeTruthy()
        expect(hidden(row)).toBe(true)
        await toCover(copy)
        expect(copy.style.position).toBe('absolute')
        expect(hidden(row), 'shown in the commit the copy left the flow').toBe(false)
        await endAll()
        nothingLeft()
        run.stop()
      })
    }
  }

  for (const { file, name } of membersOf('cards')) {
    it(`${file} ${name}: a card drawn after his copy shows at once (news, or the thread's other look)`, async () => {
      const { root, ul } = listInRoot(`k-${name}-`)
      const run = motion.attachLeaveMotion(root)
      parts.noteOwnLeave(`k-${name}-1`, true)
      const box = rowOf(name)
      const news = document.createElement('li')
      news.setAttribute('data-testid', 'org-thread')
      news.setAttribute('data-thread-id', `k-${name}-news`)
      box.appendChild(news)
      ul.children[1]!.remove()
      root.appendChild(box)
      await flush()
      expect(leaving(ul)).toBeTruthy()
      expect(hidden(box)).toBe(false)
      await endAll()
      nothingLeft()
      run.stop()
    })
  }

  it('a row taken away after his copy stays as it stood; one drawn anew in its place waits: nothing moves until the copy leaves the flow', async () => {
    const { root, ul } = listInRoot('swap-row-')
    // Rows of the page's own size here (an item: 50 px, leave-motion-dom.ts), so where they stood reads as in view.
    const item = (testid: string) => { const li = document.createElement('li') as unknown as HTMLElement; li.setAttribute('data-testid', testid); return li }
    const head = item('org-thread-group')
    const other = item('org-thread-group-head')
    root.appendChild(head)
    root.appendChild(other)
    const run = motion.attachLeaveMotion(root)
    parts.noteOwnLeave('swap-row-1', true)
    ul.children[1]!.remove()
    await flush()
    const copy = leaving(ul)!
    // The server's answer: React draws the group anew (another node in the same place) and drops the other row.
    skew += 800
    const anew = item('org-thread-group')
    root.insertBefore(anew, head)
    head.remove()
    other.remove()
    await flush()
    expect([head.isConnected, other.isConnected, hidden(anew)], 'the old rows as they stood, the new one unseen').toEqual([true, true, true])
    expect([head.inert, head.getAttribute('aria-hidden')]).toEqual([true, 'true'])
    await toCover(copy)
    expect(copy.style.position).toBe('absolute')
    expect([head.isConnected, other.isConnected, hidden(anew)], 'swapped in the commit the copy left the flow').toEqual([false, false, false])
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('a row taken away above his copy, or by an agent\'s close, goes at once as before', async () => {
    const { root, ul } = listInRoot('up-')
    const above = rowOf('org-thread-group-head')
    root.insertBefore(above, ul)
    const run = motion.attachLeaveMotion(root)
    parts.noteOwnLeave('up-2', true)
    ul.children[2]!.remove()
    above.remove()
    await flush()
    expect(leaving(ul)).toBeTruthy()
    expect(above.isConnected, 'above the copy: not his to hold').toBe(false)
    await endAll()
    run.stop()
    const agent = listInRoot('agent-row-')
    const below = rowOf('org-thread-group')
    agent.root.appendChild(below)
    const run2 = motion.attachLeaveMotion(agent.root)
    agent.ul.children[1]!.remove()
    below.remove()
    await flush()
    expect(leaving(agent.ul), 'an agent\'s close plays').toBeTruthy()
    expect(below.isConnected, 'no action of his took it away').toBe(false)
    await endAll()
    run2.stop()
  })

  it('a row drawn past where the close is seen shows at once, and the copy still leaves the flow early', async () => {
    const ul = list(40, 'far-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('far-1', true)
    const row = document.createElement('li')
    row.setAttribute('data-testid', 'org-thread-group-head')
    ul.children[1]!.remove()
    ul.appendChild(row)
    await flush()
    const copy = leaving(ul)!
    expect(copy).toBeTruthy()
    expect(hidden(row), 'two screens down: it moves nothing he sees').toBe(false)
    await runTimers((ms) => ms === FLIP_AT)
    expect(copy.style.position, 'out of the flow at the end of the still hold').toBe('absolute')
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('an agent\'s close, and a row above his copy, change as before', async () => {
    const { root, ul } = listInRoot('agent-')
    const run = motion.attachLeaveMotion(root)
    const row = rowOf('org-thread-group')
    ul.children[1]!.remove()
    root.appendChild(row)
    await flush()
    expect(leaving(ul), 'an agent\'s close plays').toBeTruthy()
    expect(hidden(row), 'no action of his drew it').toBe(false)
    await endAll()
    run.stop()
    const mine = listInRoot('above-')
    const run2 = motion.attachLeaveMotion(mine.root)
    parts.noteOwnLeave('above-2', true)
    const head = rowOf('org-thread-group')
    mine.ul.children[2]!.remove()
    mine.root.insertBefore(head, mine.ul)
    await flush()
    expect(leaving(mine.ul)).toBeTruthy()
    expect(hidden(head), 'above the copy: the scroll keeper\'s, as before').toBe(false)
    await endAll()
    run2.stop()
  })
})

describe('every other ending shows what waited at once and keeps nothing', () => {
  /** His answer read alone, a row drawn below it and one taken away in its card, and a row after the list. */
  async function waiting(prefix: string) {
    const { ul, card, ol } = cardWithAnswers(prefix)
    const root = document.createElement('div') as unknown as HTMLElement
    document.getElementById('app')!.appendChild(root)
    root.appendChild(ul)
    const run = motion.attachLeaveMotion(root)
    parts.noteOwnEntryAcks(`${prefix}0`, ['m0'], true)
    const entry = ol.children[0]! as HTMLElement
    const back = entry.cloneNode(true) as HTMLElement
    const key = ol.children[1]!.querySelector('[data-testid="org-thread-entry-ack"]') as HTMLElement
    const line = rowOf('org-thread-history')
    const head = rowOf('org-thread-group')
    entry.remove()
    key.remove()
    card.appendChild(line)
    root.appendChild(head)
    await flush()
    expect(leaving(ol)).toBeTruthy()
    expect([hidden(line), hidden(head), key.isConnected]).toEqual([true, true, true])
    return { root, ul, card, ol, run, back, key, line, head }
  }
  const shown = (w: Awaited<ReturnType<typeof waiting>>) => expect([hidden(w.line), hidden(w.head), w.key.isConnected]).toEqual([false, false, false])

  it('his write refused (the answer drawn again): at once', async () => {
    const w = await waiting('refused-')
    w.ol.insertBefore(w.back, w.ol.firstChild)
    await flush()
    expect(leaving(w.ol)).toBeNull()
    shown(w)
    nothingLeft()
    w.run.stop()
  })

  it('cut short at its bound: at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await waiting('bound-')
    for (const a of page.played) { a.hang = true; a.paused = true }
    vi.advanceTimersByTime(60_000)
    await flush()
    shown(w)
    nothingLeft()
    w.run.stop()
  })

  it('the page hidden: at once', async () => {
    const w = await waiting('hide-')
    page.hidden = true
    document.dispatchEvent(new window.Event('visibilitychange'))
    await flush()
    shown(w)
    nothingLeft()
    w.run.stop()
  })

  it('the run stopped (the view closed): at once', async () => {
    const w = await waiting('stop-')
    w.run.stop()
    shown(w)
    nothingLeft()
  })

  it('handed over (its root goes whole with its card): they go with the root as they stand, so its copy keeps its height', async () => {
    const h = await waiting('hand-')
    h.run.handoff()
    expect([hidden(h.line), hidden(h.head), h.key.isConnected]).toEqual([true, true, true])
    h.root.remove()
    expect(document.getElementById('app')!.querySelectorAll('[data-leaving]').length, 'nothing of it left in the page').toBe(0)
  })
})
