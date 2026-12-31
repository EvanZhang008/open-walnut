/**
 * Which card and Request the bar over lighter cards names (web/src/components/org/light-where.ts): the one at the bar, once its own
 * name has left the top. The browser walk is tests/e2e/browser/thread-light-where.spec.ts.
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { waitsByRequest, whereIn } = await import('../../web/src/components/org/light-where')
const { newsIn } = await import('../../web/src/components/org/thread-light-news')
type Box = [top: number, bottom: number]
/** One card in a list whose bar ends at 100 in a view of 1000 px; every box is where the case puts it, and `hit` is what stands at the bar. */
function page(at: { card: Box; head: Box; request: Box; title: Box; bar?: string; hit?: string }) {
  const { document } = parseHTML(`<!doctype html><html><body><div id="list"><div id="bar" data-thread-list-bar ${at.bar ?? ''}></div>
    <div class="org-thread thread-light" id="card" data-thread-id="th-1"><div class="thread-light-name" id="head"><span data-testid="org-thread-title">Raised beds</span></div>
      <div class="org-thread-box is-request" id="request"><div class="org-request-title" id="title"><h4><span class="org-request-name">Request 2</span> <span data-testid="org-request-asks">Order the soil</span></h4></div><p id="words" data-needs-him="">It is ordered.</p><p data-needs-him="" id="second">It came.</p></div>
      <div class="org-thread-box" data-kind="decision" id="asks"></div></div></div><div id="over"></div></body></html>`)
  const boxes: Record<string, Box> = { list: [-400, 3000], bar: [60, 100], card: at.card, request: at.request }
  const put = (el: Element | null, box: Box) => { if (el) (el as HTMLElement).getBoundingClientRect = () => ({ top: box[0], bottom: box[1], left: 0, right: 800, width: 800, height: box[1] - box[0] }) as DOMRect }
  for (const [id, box] of Object.entries(boxes)) put(document.getElementById(id), box)
  put(document.querySelector('[data-testid="org-thread-title"]'), at.head)
  put(document.querySelector('[data-testid="org-request-asks"]'), at.title)
  Object.assign(document, { elementFromPoint: (_x: number, y: number) => (at.hit ? document.getElementById(at.hit) : y > at.card[0] && y < at.card[1] ? document.getElementById(y > at.request[0] && y < at.request[1] ? 'words' : 'card') : document.getElementById('list')) })
  Object.assign(document.getElementById('list')!, { clientTop: 0 })
  vi.stubGlobal('document', document)
  return document.getElementById('list') as unknown as HTMLElement
}
const says = (root: HTMLElement) => { const w = whereIn(root); return w && [w.name, w.request] }
beforeEach(() => { vi.stubGlobal('window', { innerHeight: 1000 }); vi.stubGlobal('innerHeight', 1000); vi.stubGlobal('getComputedStyle', () => ({ paddingTop: '0', overflowY: 'visible', overflow: 'visible', scrollPaddingTop: '0' })); vi.stubGlobal('Node', { DOCUMENT_POSITION_FOLLOWING: 4 }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('whereIn', () => {
  const deep = { card: [-300, 900], head: [-290, -270], request: [-200, 700], title: [-190, -170] } satisfies Parameters<typeof page>[0]
  it('names the thread and the Request once both names have left', () => expect(says(page(deep))).toEqual(['Raised beds', 'Request 2 Order the soil']))
  it('names the thread alone while the Request says its own', () => expect(says(page({ ...deep, request: [102, 700], title: [104, 124] }))).toEqual(['Raised beds', null]))
  it('says nothing while the head is in sight', () => expect(says(page({ ...deep, head: [90, 110] }))).toBeNull())
  it('nor for the end of a card he has left', () => expect(says(page({ ...deep, card: [-900, 250] }))).toBeNull())
  it('leaves it as it was with a menu over the list', () => expect(whereIn(page({ ...deep, hit: 'over' }))).toBeUndefined())
  it('counts from under its own line in a narrow row', () => expect(says(page({ ...deep, head: [108, 128], bar: 'data-bar-line="28"' }))).toEqual(['Raised beds', 'Request 2 Order the soil']))
  it('lists what waits, Request by Request', () => {
    page(deep)
    const card = document.getElementById('card')!
    // Their order down the card is the browser walk's to see: linkedom compares places by depth alone.
    expect(waitsByRequest(card).map((w) => [w.request?.id ?? null, w.count, w.first.id]).sort()).toEqual([[null, { decide: 1, read: 0 }, 'asks'], ['request', { decide: 0, read: 2 }, 'words']])
  })
})

describe('newsIn', () => {
  const head = (words: string, dot = '') => `<span class="light-news"><span class="light-news-face"><button data-testid="thread-light-news">${dot}${words}</button></span></span>`
  const card = (own: string, inner = '') => parseHTML(`<!doctype html><html><body><div class="org-thread" id="card">${own}<div class="org-thread" id="inner">${inner}</div></div></body></html>`).document.getElementById('card') as unknown as Element
  it('says what the key of the card says, with its dot, and a press is a press on that key', () => {
    const el = card(head('1 new', '<i class="task-unread-dot"></i>')), pressed = vi.fn(), news = newsIn(el)
    Object.assign(el.querySelector('button')!, { click: pressed })
    expect(news).toMatchObject({ words: '1 new', dot: true })
    news!.show()
    expect(pressed).toHaveBeenCalledTimes(1)
  })
  it('says nothing of a thread drawn inside it', () => expect(newsIn(card('', head('2 new')))).toBeNull())
  it('says nothing with nothing new', () => expect(newsIn(card(''))).toBeNull())
})
