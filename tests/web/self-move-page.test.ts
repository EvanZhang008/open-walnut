/**
 * What keeps a hidden page from moving itself, and what counts as having come back where it was
 * (web/src/utils/self-move-page.ts). The rule around it (when, how often, what a failed check does) is
 * tests/web/self-move.test.ts; the real page, moved for real, is hidden-page-moves-itself.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { holdCapture, holdDictationMic, holdLiveTake } from '../../web/src/utils/dictation-live'
import { foundGone, foundThere } from '../../web/src/utils/found-gone'
import { holdPage } from '../../web/src/utils/page-hold'
import { backToRow, cursorBack, rowBox } from '../../web/src/utils/self-move-back'
import { SAME_PX, holdsAt, losesAt, lookAt, movedFrom, selfMovePage, type PageLook } from '../../web/src/utils/self-move-page'
import { listOnPage } from '../../web/src/components/org/thread-place-store'

/** A page of `html`: what has data-gone takes no room, data-top scrolls that far down, data-left that far sideways, data-y stands there. */
function pageOf(html: string): Document {
  const { window, document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`)
  const proto = window.HTMLElement.prototype
  const num = (el: Element, name: string) => Number(el.getAttribute(name) ?? 0)
  Object.defineProperties(proto, {
    getClientRects: { configurable: true, value(this: Element) { return this.closest('[data-gone]') ? [] : [{}] } },
    getBoundingClientRect: { configurable: true, value(this: Element) { const top = num(this, 'data-y'), h = Number(this.getAttribute('data-h') ?? 100); return { top, bottom: top + h, height: h, left: 0, right: 100, width: 100 } } },
    scrollTop: { configurable: true, get(this: Element) { return num(this, 'data-top') } },
    scrollLeft: { configurable: true, get(this: Element) { return num(this, 'data-left') } },
    scrollHeight: { configurable: true, get(this: Element) { return Number(this.getAttribute('data-full') ?? 5000) } },
    clientHeight: { configurable: true, get() { return 500 } },
    clientWidth: { configurable: true, get(this: Element) { return Number(this.getAttribute('data-wide') ?? 100) } },
    offsetWidth: { configurable: true, get(this: Element) { return Number(this.getAttribute('data-wide') ?? 0) } },
    paused: { configurable: true, get(this: Element) { return !this.hasAttribute('data-playing') } },
    muted: { configurable: true, get(this: Element) { return this.hasAttribute('data-muted') } },
    currentTime: { configurable: true, get(this: Element) { return num(this, 'data-at') } },
  })
  vi.stubGlobal('getComputedStyle', (el: Element) => ({ overflowY: el.hasAttribute('data-box') ? 'auto' : 'visible', display: 'block', position: 'static', float: 'none', paddingTop: '0px', paddingBottom: '0px' }))
  vi.stubGlobal('HTMLElement', window.HTMLElement)
  return document as unknown as Document
}
beforeEach(() => { vi.stubGlobal('CSS', { escape: (x: string) => x }); vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} }) })
afterEach(() => { vi.unstubAllGlobals() })

const QUIET = `
  <div class="sidebar"></div>
  <div id="home-task-navigation"><div class="home-navigation-scroll" data-top="300"></div></div>
  <div class="session-panel" data-session-id="s1">
    <div class="session-history" data-box data-top="900"><div data-message-id="m1" data-y="-20"><pre data-top="50"></pre></div></div>
    <div class="chat-input-container"><textarea></textarea></div>
    <div data-box data-top="700"><div data-testid="org-threads" data-threads-node="n1"><ul><li data-thread-id="t1"></li></ul></div></div>
  </div>
  <div role="dialog" data-gone></div>`

describe('what keeps a hidden page from moving itself', () => {
  it('nothing does on a quiet page: chats and lists read away from their ends come back by themselves', () => {
    expect(holdsAt(pageOf(QUIET))).toBeNull()
  })

  it.each([
    ['words in a composer, a kept draft included', '<div class="chat-input-container"><textarea>half a thought</textarea></div>', 'words not sent or not saved'],
    ['words in a card\'s reply box', '<li data-thread-id="t1"><textarea data-draft-key="draft:thread-follow:t1">yes, but</textarea></li>', 'words not sent or not saved'],
    ['an attached picture', '<div class="chat-input-container"><div class="chat-image-previews" data-kept="true"><div class="chat-image-preview"></div></div></div>', 'words not sent or not saved'],
    ['a file with changes not saved', '<span class="fv-dirty-dot"></span>', 'words not sent or not saved'],
    ['a note being saved', '<span class="notes-save-status saving"></span>', 'words not sent or not saved'],
    ['a note that could not be saved', '<span class="notes-save-status error"></span>', 'words not sent or not saved'],
    ['a picture with no words in a card\'s reply, a comment, an answer or the quick bar', '<li data-thread-id="t1"><textarea data-draft-key="draft:thread-reply:t1"></textarea><div class="chat-image-previews picture-strip"><div class="chat-image-preview"><button class="chat-image-remove"></button></div></div></li>', 'words not sent or not saved'],
    ['a login half filled in, the empty password field next', '<form><input value="Garden shop"><input type="text" value="fern" data-no-draft="secret"><input type="password" value="" data-no-draft="secret"></form>', 'words not sent or not saved'],
    ['a person\'s name typed to add them, the empty address next', '<div class="topic-person"><input data-no-draft="picker" value="Alice Example"><input data-no-draft="picker" type="email" value=""></div>', 'words not sent or not saved'],
    ['a page of a plugin', '<iframe class="plugin-app-iframe" src="/x"></iframe>', 'a page inside this one'],
    ['a session\'s Web view, kept behind another view', '<div data-gone><iframe class="session-web-iframe" src="/x"></iframe></div>', 'a page inside this one'],
    ['an HTML file', '<iframe class="fv-html-preview" src="/x"></iframe>', 'a page inside this one'],
    ['a sound or a video playing', '<audio data-playing></audio>', 'something is playing'],
    ['a muted video playing on screen', '<video data-playing data-muted></video>', 'something is playing'],
    ['a video stopped half way, on screen', '<video data-at="12"></video>', 'something is playing'],
    ['a search with words, the cursor elsewhere', '<input type="search" value="beans">', 'words not sent or not saved'],
    ['a search box of another kind, kept behind a page', '<div data-gone><input data-no-draft="search" value="beans"></div>', 'words not sent or not saved'],
    ['a block edited in place, the cursor elsewhere', '<div contenteditable="plaintext-only" data-no-draft="autosave">call the shop</div>', 'words not sent or not saved'],
    ['a dialog', '<div role="dialog"></div>', 'a dialog or a menu is open'],
    ['a menu', '<div role="menu"></div>', 'a dialog or a menu is open'],
    ['a full screen with no place kept for it', '<div class="open-walnut-fullscreen"></div>', 'a full screen that does not come back'],
    ['the rail scrolled', '<div class="sidebar" data-top="40"></div>', 'a scrolled place that does not come back'],
    ['a list inside Home\'s, which no row is kept of', '<div id="home-task-navigation"><div class="home-navigation-scroll is-stacked"><div class="todo-search-results" data-top="90"></div></div></div>'.replace('id="home-task-navigation"', ''), 'a scrolled place that does not come back'],
    ['a column with a new session nobody wrote in', '<div class="main-page-session-column"><div class="session-panel draft-session-panel"></div></div>', 'a new session nobody started yet'],
    ['a board\'s lanes scrolled sideways', '<div class="board-lanes" data-left="320"></div>', 'a scrolled place that does not come back'],
    ['a strip written from the right, scrolled sideways', '<div class="org-page-side" data-left="-320"></div>', 'a scrolled place that does not come back'],
    ['a chat slid sideways', '<div class="session-history" data-left="60"></div>', 'a scrolled place that does not come back'],
    ['a file read half way', '<div class="file-content" data-top="400"></div>', 'a scrolled place that does not come back'],
  ])('%s', (_name, html, why) => {
    expect(holdsAt(pageOf(QUIET + html))).toBe(why)
  })

  // A query left in a box would keep a page with a lost file broken until someone clears it: the load that
  // fetches the file does not wait for it (stale-assets.ts reads this through selfMovePage.loses).
  it.each([
    ['a search', '<input type="search" value="beans">'], ['a search box of another kind', '<input data-no-draft="search" value="beans">'],
  ])('the words of %s keep the page from moving itself, and no lost file from being fetched', (_name, html) => {
    const doc = pageOf(QUIET + html)
    expect(holdsAt(doc)).toBe('words not sent or not saved')
    expect(losesAt(doc, { searches: false })).toBeNull()
  })

  it('words in any other box keep a lost file from being fetched too', () => {
    for (const html of ['<input type="text" value="a name">', '<textarea>a reply</textarea>', '<div contenteditable="true">a block</div>']) {
      expect(losesAt(pageOf(QUIET + html), { searches: false })).toBe('words not sent or not saved')
    }
  })

  it('an empty search, a saved field, a box that cannot be typed in, a note\'s own editor and a picture already sent hold nothing', () => {
    expect(holdsAt(pageOf(`${QUIET}<input type="search" value=""><div contenteditable="true"> </div><div class="ProseMirror" contenteditable="true">a saved note</div><div contenteditable="false">words</div>
      <input data-walnut-saved="" value="Garden"><input readonly value="copied"><input disabled value="off"><input type="checkbox" value="on">
      <div class="chat-image-previews picture-strip"><div class="chat-image-preview"></div></div>`))).toBeNull()
  })

  it('code slid sideways in a message or a card is no place of his', () => {
    expect(holdsAt(pageOf(`${QUIET}<div data-message-id="m9"><pre data-left="200"></pre></div><li data-thread-id="t9"><div data-left="200"></div></li>`))).toBeNull()
  })

  // The page-wide lookups of holdsAt reach a model's markup too (tests/web/markdown/model-names.test.ts lists each with this reason).
  it('in a model\'s own markup a text box is nobody\'s draft, and what plays, is framed or is scrolled there holds the page as the app\'s own does', () => {
    expect(holdsAt(pageOf(`${QUIET}<div class="markdown-body"><input type="text" value="beans"><textarea>beans</textarea></div><div class="wn-model-html"><input value="beans"></div>`))).toBeNull()
    expect(holdsAt(pageOf(`${QUIET}<div class="markdown-body"><video data-playing></video></div>`))).toBe('something is playing')
    expect(holdsAt(pageOf(`${QUIET}<div class="wn-model-html"><iframe src="/x"></iframe></div>`))).toBe('a page inside this one')
    expect(holdsAt(pageOf(`${QUIET}<div class="markdown-body"><pre data-top="400"></pre></div>`))).toBe('a scrolled place that does not come back')
    // In a message it is part of a chat, whose place comes back.
    expect(holdsAt(pageOf(`${QUIET}<div data-message-id="m9"><div class="markdown-body"><pre data-top="400"></pre></div></div>`))).toBeNull()
  })

  it('a video nobody started, and one muted or stopped behind another view, hold nothing', () => {
    expect(holdsAt(pageOf(`${QUIET}<video></video><div data-gone><video data-playing data-muted></video><video data-at="12"></video></div>`))).toBeNull()
  })

  it.each<[string, (doc: Document) => object, object]>([
    ['the browser\'s small window', (doc) => doc, { pictureInPictureElement: {} }],
    ['a small window of the page\'s own', (doc) => doc.defaultView!, { documentPictureInPicture: { window: {} } }],
    ['WebKit\'s small window', (doc) => doc.querySelector('video')!, { webkitPresentationMode: 'picture-in-picture' }],
  ])('a video in %s holds the page, behind another view and muted as well', (_name, on, what) => {
    const doc = pageOf(`${QUIET}<div data-gone><video data-muted></video></div>`)
    expect(holdsAt(doc)).toBeNull()
    const held = on(doc) as Record<string, unknown>
    Object.assign(held, what)
    try { expect(holdsAt(doc)).toBe('something is playing') } finally { for (const k of Object.keys(what)) delete held[k] }
  })

  it.each([
    ['a card\'s empty reply box', '<textarea id="x"></textarea>'], ['the chat slot\'s empty box, no session\'s', '<div class="session-panel"><div class="chat-input-container"><textarea id="x" data-draft-key="draft:new"></textarea></div></div>'], ['an empty search', '<input id="x" type="search">'],
    ['an edited block', '<div id="x" contenteditable="true"></div>'], ['a saved note', '<div id="x" class="ProseMirror" contenteditable="true">saved</div>'],
  ])('the cursor in %s keeps it from moving, and no lost file from being fetched', (_name, html) => {
    const doc = pageOf(QUIET + html)
    Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => doc.getElementById('x') })
    expect(holdsAt(doc)).toBe('the cursor is in a box')
    expect(losesAt(doc)).toBeNull()
  })

  describe('the cursor in a session\'s empty message box', () => {
    const on = (focus: string, more = '') => {
      const doc = pageOf(`${['s1', 's2'].map((id) => `<div class="session-panel" data-session-id="${id}"><div class="chat-input-container"><textarea id="${id}" data-draft-key="draft:chat:${id}"></textarea></div></div>`).join('')}${more}`)
      let active: Element | null = doc.getElementById(focus) ?? doc.body
      Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => active })
      for (const el of doc.querySelectorAll<HTMLElement>('textarea, input')) el.focus = () => { active = el }
      return doc
    }
    const box = (doc: Document, id: string) => doc.getElementById(id) as HTMLTextAreaElement

    it('does not hold the page: it is where he left it after the load', () => {
      const doc = on('s2')
      expect(holdsAt(doc)).toBeNull()
      const was = lookAt(doc, '/')
      expect(was.cursor).toBe('draft:chat:s2')
      vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify({ look: was }) })
      const after = on('none')
      expect(movedFrom(was, after, '/'), 'before it is put back').toEqual({ part: 'cursor', lost: true })
      cursorBack(box(after, 's1'))
      expect(after.activeElement, 'another box is not his').toBe(after.body)
      cursorBack(box(after, 's2'))
      expect(after.activeElement).toBe(box(after, 's2'))
      expect(movedFrom(was, after, '/')).toBeNull()
    })

    it('is taken from no box he is in by then, and there is none to take with no move', () => {
      vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify({ look: { cursor: 'draft:chat:s2' } }) })
      const busy = on('mine', '<input id="mine">')
      cursorBack(box(busy, 's2'))
      expect(busy.activeElement).toBe(busy.getElementById('mine'))
      vi.stubGlobal('sessionStorage', { getItem: () => null })
      const plain = on('none')
      cursorBack(box(plain, 's2'))
      expect(plain.activeElement).toBe(plain.body)
    })
  })

  it('the focus on a key, a list or the page itself holds nothing', () => {
    const doc = pageOf(`${QUIET}<button id="x"></button><input id="y" type="checkbox">`)
    for (const id of ['x', 'y', 'none']) {
      Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => doc.getElementById(id) ?? doc.body })
      expect(holdsAt(doc), id).toBeNull()
    }
  })

  it('words the page only shows are nobody\'s draft, and the phone\'s closed drawer is no dialog', () => {
    expect(holdsAt(pageOf(`${QUIET}<textarea data-walnut-saved="">the title as it is saved</textarea><aside role="dialog" aria-modal="false"></aside>`))).toBeNull()
  })

  it.each([['voice mode open or the camera on', holdCapture], ['a dictation', holdDictationMic], ['a take still being heard', holdLiveTake]])('%s, until it ends', (_name, hold) => {
    const release = hold()
    expect(holdsAt(pageOf(QUIET))).toMatch(/voice or a recording|words not sent/)
    release()
    expect(holdsAt(pageOf(QUIET))).toBeNull()
  })

  it.each<[string, () => boolean]>([['a plugin that records or plays', () => true], ['a plugin that cannot say', () => { throw new Error('gone') }]])('%s, until it lets go', (_name, read) => {
    const release = holdPage(read)
    expect(holdsAt(pageOf(QUIET))).toBe('a plugin records or plays')
    release()
    const idle = holdPage(() => false)
    expect(holdsAt(pageOf(QUIET))).toBeNull()
    idle()
  })

  it('voice mode says it is open for as long as it is, and the camera for as long as its panel is up', () => {
    const read = (f: string) => readFileSync(join(__dirname, '../../web/src', f), 'utf8')
    expect(read('hooks/useVoiceConversation.ts')).toMatch(/const voiceOpen = state !== null \|\| opening;\s+useEffect\(\(\) => \(voiceOpen \? holdCapture\(\) : undefined\), \[voiceOpen\]\)/)
    expect(read('components/chat/camera/CameraDock.tsx')).toContain('useEffect(holdCapture, [])')
  })
})

describe('what counts as having come back', () => {
  interface Card { id: string; y: number; h?: number; /** A Request in it, by its top. */ entry?: number }
  interface Shape { top?: number; full?: number; cards?: Card[]; view?: string; soon?: boolean; chat?: { top?: number; full?: number; rows: Card[] } | null; tools?: string; panel?: string; more?: string }
  const row = (kind: 'card' | 'row') => (c: Card) => (kind === 'card'
    ? `<li class="org-thread" data-thread-id="${c.id}" data-y="${c.y}" data-h="${c.h ?? 100}">${c.entry === undefined ? '' : `<div data-testid="org-thread-entry" data-entry="e-${c.id}" data-y="${c.entry}" data-h="300"></div>`}</li>`
    : `<p data-message-id="${c.id}" data-y="${c.y}" data-h="${c.h ?? 100}"></p>`)
  const THREADS = '<button data-header-id="threads" aria-pressed="true"></button>'
  /** Home with one session: its chat and its Threads list, both read away from their ends. t1 is cut by the list's top edge; t2 is the card being read. */
  const home = (x: Shape = {}): Document => pageOf(`<div class="session-panel" data-session-id="${x.panel ?? 's1'}">${x.tools ?? THREADS}
    ${x.chat === null ? '' : `<div class="session-history" data-box data-h="500" data-top="${x.chat?.top ?? 900}" data-full="${x.chat?.full ?? 5000}">${(x.chat?.rows ?? [{ id: 'm4', y: -30 }, { id: 'm5', y: 120 }]).map(row('row')).join('')}</div>`}
    <div data-box data-h="500" data-top="${x.top ?? 3000}" data-full="${x.full ?? 5000}"><div data-testid="org-threads" data-threads-node="n1"><button data-testid="${x.view ?? 'org-threads-view-list'}" aria-pressed="true"></button>
      <ul>${(x.cards ?? [{ id: 't1', y: -60 }, { id: 't2', y: 48, h: 300 }]).map(row('card')).join('')}${x.soon ? '<li class="is-soon"></li>' : ''}</ul></div></div></div>${x.more ?? ''}`)
  const judged = (was: PageLook, now: Shape) => movedFrom(was, home(now), '/')
  const before = (x: Shape = {}): PageLook => lookAt(home(x), '/')

  it('reads the card and the chat row he reads, not the card cut by the top edge', () => {
    const look = before()
    expect(look.lists['n1@s1']).toEqual({ view: 'org-threads-view-list', row: { id: 't2', offset: 48, from: 't1' } })
    expect(look.chats['s1#0']!.rows.map((r) => [r.id, r.top])).toEqual([['m4', -30], ['m5', 120]])
    expect(look.panels).toEqual({ s1: 'threads' })
  })

  it('everything where it stood, to a few pixels', () => {
    expect(judged(before(), {})).toBeNull()
    expect(judged(before(), { cards: [{ id: 't2', y: 48 + SAME_PX }] })).toBeNull()
    expect(judged(before(), { chat: { rows: [{ id: 'm4', y: -30 + SAME_PX }] } })).toBeNull()
  })

  // None of these may read as lost: a single loss is enough to turn the move off for good.
  it.each<[string, Shape, Shape?]>([
    ['the cut card above it folded', { cards: [{ id: 't1', y: 8, h: 30 }, { id: 't2', y: 48 }] }],
    ['the cut card above it grew by a reply', { cards: [{ id: 't1', y: -400, h: 440 }, { id: 't2', y: 48 }] }],
    ['the card he reads grew or folded under its head', { cards: [{ id: 't1', y: -60 }, { id: 't2', y: 48, h: 40 }] }],
    ['the order changed around the card he reads', { cards: [{ id: 't9', y: -60 }, { id: 't2', y: 48 }, { id: 't1', y: 400 }] }],
    ['the task was watched from the phone', { tools: `${THREADS}<button data-header-id="watch" aria-pressed="true"></button>` }],
    ['the task was unwatched by an agent', {}, { tools: `${THREADS}<button data-header-id="watch" aria-pressed="true"></button>` }],
    ['a view opened beside what was open', { tools: `${THREADS}<button data-header-id="board" aria-pressed="true"></button>` }],
    ['a chat at its end is at its end, new lines and all', { chat: { top: 4500, rows: [{ id: 'm12', y: 300 }] } }, { chat: { top: 4500, rows: [{ id: 'm9', y: 200 }] } }],
    ['a list at its top is at its top, a new card and all', { top: 0, cards: [{ id: 't9', y: 0 }, { id: 't1', y: 110 }] }, { top: 0, cards: [{ id: 't1', y: 0 }] }],
  ])('%s: nothing of his place moved', (_name, now, was = {}) => {
    expect(judged(before(was), now)).toBeNull()
  })

  // The number: how far down it stands from where it was, where that could be measured.
  it.each<[string, string, Shape, number?]>([
    ['every row he read was folded away', 'chat row', { chat: { rows: [{ id: 'm40', y: 10 }] } }],
    ['the card he read is gone, the list where it was', 'thread card', { cards: [{ id: 't1', y: -60 }, { id: 't3', y: 48 }] }],
    ['cards still to be drawn', 'thread card', { cards: [{ id: 't2', y: 300 }], soon: true }],
    ['the card he read got a reply and is the first now', 'thread card', { top: 0, cards: [{ id: 't2', y: 8 }, { id: 't1', y: 120 }] }, -40],
    ['the cards under his folded, and the list ends too soon to reach it', 'thread card', { top: 700, full: 1200, cards: [{ id: 't1', y: 20 }, { id: 't2', y: 340 }] }, 292],
    ['the chat under his row folded, and it ends too soon', 'chat row', { chat: { top: 300, full: 800, rows: [{ id: 'm4', y: 200 }] } }, 230],
    ['the header has no room for the tool now', 'panel view', { tools: '' }],
  ])('%s: it says it does not know, and nothing is lost', (_name, part, now, px) => {
    expect(judged(before(), now)).toEqual({ part, lost: false, ...(px === undefined ? {} : { px }) })
  })

  // Each of these he sees: a page that came back short, or as another window had it.
  it.each<[string, Shape, number?]>([
    ['session panel', { panel: 's2' }],
    ['chat', { chat: null }],
    ['threads view', { view: 'org-threads-view-time' }],
    ['session panels', { more: '<div class="session-panel" data-session-id="s9"></div>' }],
    ['thread card', { cards: [{ id: 't1', y: -60 }, { id: 't2', y: 90 }] }, 42],
    ['thread card', { top: 0, cards: [{ id: 't30', y: 0 }] }],
    ['thread card', { top: 0, cards: [{ id: 't30', y: 0 }, { id: 't2', y: 3000 }] }, 2952],
    ['thread card', { top: 4500, cards: [{ id: 't2', y: -1400 }, { id: 't40', y: 48 }] }, -1448],
    ['chat row', { chat: { rows: [{ id: 'm4', y: 90 }] } }, 120],
    ['chat row', { chat: { top: 4500, rows: [{ id: 'm4', y: -300 }, { id: 'm12', y: 300 }] } }, -270],
    ['panel view', { tools: '<button data-header-id="threads" aria-pressed="false"></button>' }],
  ])('put back elsewhere, the %s is lost', (part, now, px) => {
    expect(judged(before(), now)).toEqual({ part, lost: true, ...(px === undefined ? {} : { px }) })
  })

  it('a card that got shorter over what he reads in it is judged by that, as the list comes back by it', () => {
    const was = before({ cards: [{ id: 't1', y: -900, h: 1400, entry: 100 }] })
    expect(was.lists['n1@s1']!.parts).toEqual([{ id: 't1', key: 'e-t1', offset: 100 }])
    expect(judged(was, { cards: [{ id: 't1', y: -200, h: 700, entry: 100 }] })).toBeNull()
    expect(judged(was, { cards: [{ id: 't1', y: -900, h: 1400, entry: 400 }] })).toEqual({ part: 'thread card', lost: true, px: 300 })
  })

  it('a loss is said over what is not known beside it, and another page is lost', () => {
    expect(judged(before(), { tools: '', chat: { rows: [{ id: 'm4', y: 90 }] } })).toEqual({ part: 'chat row', lost: true, px: 120 })
    expect(movedFrom(before(), home(), '/org')).toEqual({ part: 'page', lost: true })
  })

  it('the same panels in another order are not where he left them', () => {
    const two = (a: string, b: string) => pageOf([a, b].map((id) => `<div class="session-panel" data-session-id="${id}"></div>`).join(''))
    const was = lookAt(two('s1', 's2'), '/')
    expect(movedFrom(was, two('s1', 's2'), '/')).toBeNull()
    expect(movedFrom(was, two('s2', 's1'), '/')).toEqual({ part: 'session panels', lost: true })
  })

  it('the one card of the Card view', () => {
    const on = (id: string) => pageOf(`<div data-testid="org-threads" data-threads-node="n1"><button data-testid="org-threads-view-card" aria-pressed="true"></button><ul data-testid="one-card-list" data-thing="${id}"></ul></div>`)
    const was = lookAt(on('r5'), '/')
    expect(was.lists['n1@page']!.card).toBe('r5')
    expect(movedFrom(was, on('r5'), '/')).toBeNull()
    expect(movedFrom(was, on('r9'), '/')).toEqual({ part: 'current card', lost: true })
    // Dealt with on his phone meanwhile: the view opened at it and it was none of his any more.
    foundGone('r5')
    try { expect(movedFrom(was, on('r9'), '/')).toEqual({ part: 'current card', lost: false }) } finally { foundThere('r5') }
  })

  it('a session the server has no more is not known, with all that stood in its panel; a loss beside it still is one', () => {
    const two = (...ids: string[]) => pageOf(ids.map((id) => `<div class="session-panel" data-session-id="${id}"><div class="session-history" data-box data-h="500" data-top="900"><p data-message-id="m-${id}" data-y="40"></p></div></div>`).join(''))
    const was: PageLook = { ...lookAt(two('s1', 's2', 's3'), '/'), full: 'home|s2', cursor: 'draft:chat:s2' }
    expect(movedFrom(was, two('s1', 's3'), '/')).toEqual({ part: 'full screen', lost: true })
    foundGone('s2')
    try {
      expect(movedFrom(was, two('s1', 's3'), '/')).toEqual({ part: 'session panel', lost: false })
      expect(movedFrom(was, two('s1', 's2', 's3'), '/'), 'its panel still closing').toEqual({ part: 'session panel', lost: false })
      expect(movedFrom(was, two('s3', 's1'), '/')).toEqual({ part: 'session panels', lost: true })
      expect(movedFrom(was, two('s1'), '/')).toEqual({ part: 'session panel', lost: true })
    } finally { foundThere('s2') }
  })

  describe.each<[string, (rows: string, top: number) => string, (id: string, y: number) => string]>([
    ['home', (rows, top) => `<div id="home-task-navigation"><div class="home-navigation-scroll is-stacked" data-h="500" data-top="${top}">${rows}</div></div>`, (id, y) => `<div class="todo-panel-item" data-task-id="${id}" data-y="${y}" data-h="40"></div>`],
    ['org', (rows, top) => `<div class="org-list-scroll" data-h="500" data-top="${top}">${rows}</div>`, (id, y) => `<div data-key="${id}" data-y="${y}" data-h="40"></div>`],
  ])('the %s list', (name, list, item) => {
    const at = (top: number, rows: Array<[string, number]>) => pageOf(list(rows.map(([id, y]) => item(id, y)).join(''), top))
    const was = lookAt(at(300, [['a', -30], ['b', 10], ['c', 50]]), '/')

    it('is read by the first row whose top shows, and holds nothing', () => {
      expect(holdsAt(at(300, [['a', -30], ['b', 10]]))).toBeNull()
      expect(was.rows).toEqual({ [name]: { id: 'b', nth: 0, top: 10 } })
      expect(lookAt(at(0, [['a', 0]]), '/').rows, 'at its start it has no place').toEqual({})
    })

    it('rows that came in above, at the same pixels: his row is not where it stood', () => {
      expect(movedFrom(was, at(300, [['x', -30], ['a', 10], ['b', 50]]), '/')).toEqual({ part: `${name} list`, lost: true, px: 40 })
      expect(movedFrom(was, at(340, [['a', -30], ['b', 10]]), '/')).toBeNull()
    })

    it('his row gone from the list is not known, the list gone or back at its start is lost', () => {
      expect(movedFrom(was, at(300, [['c', 10]]), '/')).toEqual({ part: `${name} list`, lost: false })
      expect(movedFrom(was, at(0, [['c', 10]]), '/')).toEqual({ part: `${name} list`, lost: true })
      expect(movedFrom(was, pageOf(''), '/')).toEqual({ part: `${name} list`, lost: true })
    })

    it('comes back at that row after a move, and at its pixels where there was none', () => {
      const store = new Map<string, string>()
      vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null })
      const doc = at(300, [['x', -30], ['a', 10], ['b', 50]]), box = rowBox(name as 'home' | 'org', doc)!
      let top = 300
      // The rows stand by how far the box is scrolled; it ends at `end`.
      let end = 5000
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, end) } })
      const his = box.children[2] as HTMLElement
      Object.defineProperty(his, 'getBoundingClientRect', { value: () => ({ top: 350 - top, bottom: 390 - top, height: 40 }) })
      expect(backToRow(name as 'home' | 'org', box)).toBe('none')
      store.set('walnut.selfMove.note', JSON.stringify({ look: was }))
      end = 310
      expect(backToRow(name as 'home' | 'org', box), 'rows under it are still to come').toBe('short')
      end = 5000
      expect(backToRow(name as 'home' | 'org', box)).toBe('back')
      expect(top).toBe(340)
      store.set('walnut.selfMove.note', JSON.stringify({ look: { rows: { [name]: { id: 'gone', nth: 0, top: 10 } } } }))
      expect(backToRow(name as 'home' | 'org', box)).toBe('gone')
    })
  })

  describe('a chat is judged by the line he read, where it stands on the screen: that is how it is put back', () => {
    /** One message with the two lines he looks at; `from`: where its text begins, `box`: where the chat's own box does. */
    const chat = ({ from = -400, lineAt = 240, box = 0 }: { from?: number; lineAt?: number; box?: number } = {}) => pageOf(`<div class="session-panel" data-session-id="s1"><div class="session-history" data-box data-h="500" data-y="${box}" data-top="900"><div data-message-id="m1" data-row-keys="m:m1" data-y="${from}" data-h="1200"><p data-y="${from}" data-h="${lineAt - from}">What stands over it.</p><p data-y="${lineAt}" data-h="60">The line he reads.</p></div></div></div>`)
    const was = lookAt(chat(), '/')

    it('what is over that line in its own message drew taller: nothing of his place moved', () => {
      expect(was.chats['s1#0']!.lines?.length).toBeGreaterThan(0)
      expect(movedFrom(was, chat({ from: -423 }), '/')).toBeNull()
      expect(movedFrom(was, chat({ lineAt: 263 }), '/')).toMatchObject({ part: 'chat row', lost: true, px: 23 })
    })

    it('a card that lay over the chat is there no more: its box begins higher, and his line stands where it stood', () => {
      expect(movedFrom(lookAt(chat({ box: 160 }), '/'), chat(), '/')).toBeNull()
    })

    it('a notice came over the chat while nobody saw the page: it did not move in its box; held where that put it as the notice goes, it did', () => {
      expect(movedFrom(was, chat({ box: 160, from: -240, lineAt: 400 }), '/')).toBeNull()
      expect(movedFrom(was, chat({ from: -240, lineAt: 400 }), '/')).toMatchObject({ part: 'chat row', lost: true, px: 160 })
    })
  })

  it('leaves with each list\'s place as it stands then, read before what the window keeps is written', () => {
    const order: string[] = [], kept = new Map<string, string>()
    vi.stubGlobal('window', { sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { order.push('left'); kept.set(k, v) }, removeItem: () => {} } })
    vi.stubGlobal('document', pageOf(''))
    const gone = listOnPage(() => { order.push('read') })
    try { selfMovePage.leave() } finally { gone() }
    expect(order).toEqual(['read', 'left'])
  })

  it('the sheet that fills the page is as wide as it was, or the column beside its text is lost; a wider one is not known', () => {
    const at = (sheet: number, page = 2865) => { const doc = pageOf(`<div class="open-walnut-fullscreen" data-wide="${sheet}"></div>`); doc.documentElement.setAttribute('data-wide', String(page)); return doc }
    const was = lookAt(at(2675), '/')
    expect(movedFrom(was, at(2675), '/')).toBeNull()
    expect(movedFrom(was, at(2355), '/')).toEqual({ part: 'full screen width', lost: true, px: -320 })
    expect(movedFrom(was, at(2995), '/')).toEqual({ part: 'full screen width', lost: false, px: 320 })
    expect(movedFrom(was, at(1100, 1280), '/'), 'another window size').toBeNull()
  })

  it('while the review column of a full-screen chat has its room and no card yet, whether it is back cannot be said', () => {
    const at = (sheet: number, column: string) => { const doc = pageOf(`<div class="open-walnut-fullscreen" data-wide="${sheet}"><div ${column}</div></div>`); doc.documentElement.setAttribute('data-wide', '2865'); return doc }
    const OPEN = 'data-review-sidebar="open">', CARD = '<div class="thread-review-card"></div>'
    const was = lookAt(at(2675, OPEN + CARD), '/')
    expect(movedFrom(was, at(2675, OPEN), '/')).toEqual({ part: 'review column', lost: false })
    expect(movedFrom(was, at(2675, OPEN + CARD), '/')).toBeNull()
    expect(movedFrom(was, at(2355, '>'), '/'), 'no card came, and the room went').toEqual({ part: 'full screen width', lost: true, px: -320 })
  })

  it('a full screen that is not there is lost: another window leaving its own changes nothing here', () => {
    const was: PageLook = { ...before(), full: 'home|s1' }
    expect(movedFrom(was, home(), '/')).toEqual({ part: 'full screen', lost: true })
    expect(movedFrom(was, home({ more: '<div class="open-walnut-fullscreen"></div>' }), '/')).toBeNull()
  })
})
