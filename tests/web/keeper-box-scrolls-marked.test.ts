/**
 * The scroll keeper of the home list's boxes and the mail accounts pane (web/src/hooks/useScrollAnchor.ts,
 * no `reading`) skips its keep on a commit that changed nothing at or above the row it holds. It is
 * told of a scroll by the input that makes one (scroll-anchor-changes.ts watchScrollInput: a wheel, a
 * finger, a key, a press on the box, a focus moved into it), by the page's own mark
 * (markProgrammaticScroll), by a notice that his own scroll is done for him (scroll-jump.ts jumpTo,
 * tellKeepers, tellKeeperOf), or by the scroll's event, which comes a frame after the write. A scroll
 * the page makes with none of these leaves that frame to a commit that judges by the row held before
 * it (2026-12-15, review of the keeper's quiet commits): a row added between that row and the new top
 * moves what he sees, and nothing puts it back.
 *
 * So every scroll write in the code that can reach those boxes is listed here with what it is. That
 * code is what draws them (components/tasks, the mail accounts pane), what names one of them (its
 * class, homeListScroller, findPageScroller), and what looks up the box it scrolls from the element
 * it starts at (its overflow, its clipping boxes: a find's reveal, the phone title's tap):
 *   - 'marked': a scroll the page makes, a markProgrammaticScroll call on its line or on the code line
 *     before it (an entry's `within` widens that, checked);
 *   - 'told': his own scroll done for him, the keepers told first (jumpTo, keepAt, tellKeepers,
 *     tellKeeperOf) on its line or the code line before it;
 *   - 'held': a landing that holds the box while it runs (scroll-land.ts, SCROLL_HELD_ATTR): the
 *     keeper stands down and picks afresh once it lets go;
 *   - 'kept still': a write that puts the box back at the offset it had, so no row it held moves;
 *   - 'own box': a box of its own, which no such keeper holds.
 * A file of the last kind whose every write scrolls a box no such keeper holds is listed whole
 * (OTHER_BOXES). A new write fails until it is listed, and a marked or told one that loses its notice
 * fails. The writes in the hooks that keep, land or jump those boxes (THEIRS) are theirs.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const DRAWN = ['web/src/components/tasks', 'web/src/apps/mail/MailAccountsPane.tsx']
/** A file elsewhere in web/src that names one of those boxes. */
const NAMES_A_BOX = /home-navigation-scroll|todo-panel-list|todo-pinned-list-scroll|homeListScroller|homeScroller|mail-accounts-pane|findPageScroller/
/** A file that looks up the box it scrolls from an element: by its overflow or its clipping boxes, itself or through keepAt (scroll-jump.ts). */
const FINDS_A_SCROLLER = /overflowY|overflow-y|clippingAncestors|clipAncestors|scrollerOf\(|\bkeepAt\(|scrollParent|closestScroller/
/** The hooks that keep, land or jump those boxes: their writes are theirs. */
const THEIRS = ['web/src/hooks/useScrollAnchor.ts', 'web/src/hooks/useFoldAnchor.ts', 'web/src/utils/scroll-land.ts', 'web/src/hooks/scroll-jump.ts']
const WRITE = /scrollIntoView(IfNeeded)?\??\.?\(|\.scrollTo\??\.?\(|\.scrollBy\??\.?\(|\.scroll\(|\.scrollTop\s*(\+|-)?=([^=]|$)|landOnRow\(|\bjumpTo\(|\bkeepAt\(/
const MARK = /markProgrammaticScroll\(/
const TELL = /\bjumpTo\(|\bkeepAt\(|\btellKeepers\(|\btellKeeperOf\(/

type Role = 'marked' | 'told' | 'held' | 'kept still' | 'own box'
/** `file: the line as written (trimmed)` → what it is; `n`: how many times the file writes that very line (1 when left out);
 *  `within`: how many code lines before it its notice may be (1 when left out: the line before). */
const WRITES: Record<string, { role: Role; why: string; n?: number; within?: number }> = {
  'web/src/components/org/decided-parts.tsx: if (was && rows.current && was.place.list?.scrollTop === was.scrolled) keepAt(rows.current, was.place);': { role: 'told', why: 'the options of a decision he made come or go with a word above them as he changes his pick: they stay under his pointer, in the same commit' },
  'web/src/components/org/fold-as-he-leaves.ts: keepAt(el, h.at);': { role: 'told', why: 'what he is done with folds as he leaves the page, hidden by then: the line he read stays where it was, and the keeper goes on from there' },
  'web/src/components/org/fold-as-he-leaves.ts: if (h.field) keepAt(el, h.at);': { role: 'told', why: 'the same write again for his field: pinned as the first one measured it, it is at its own place by then' },
  'web/src/components/org/foot-sent.ts: if (at?.was && at.el.isConnected) keepAt(at.el, at.was, (list) => Math.max(roomOver(list, at.unread) + tookDown(list, at), underRow(list, at.el)));': { role: 'told', why: 'his sentence from a card\'s foot comes in above the field he types in: the field stays where it is, in the same commit, no further up than keeps an unread message on the screen' },
  'web/src/components/org/keep-reading.tsx: if (held) keepAt(held.el, held.at);': { role: 'told', why: 'another task\'s write changed what is above the line he reads in a long card: that line stays where it was, in the same commit' },
  'web/src/components/org/request-folds.tsx: if (key?.el.isConnected) keepAt(key.el, key.at);': { role: 'told', why: 'Expand all and Collapse all: the key he pressed stays under his pointer as the lines over it open or shut, in the same commit' },
  'web/src/components/org/request-folds.tsx: keepAt(stands.el, stands.at);': { role: 'told', why: 'what he is done with folds to one line as he comes back to the card: the line he sees first stays where it is, in the same commit' },
  'web/src/components/org/RequestCard.tsx: if (at && titleRef.current) keepAt(titleRef.current, at);': { role: 'told', why: 'he folds a Request by its name, pinned over the words he read down to: the name stays where he pressed it, in the same commit' },
  'web/src/components/org/thread-card-boxes.tsx: if (k?.el.isConnected) keepAt(k.el, k.at);': { role: 'told', why: 'a formal thread\'s Load earlier: the earlier conversations open above the open ones, the list kept still by what they pushed the first open one' },
  'web/src/components/org/ThreadPlaces.tsx: keepAt(el, { ...at, top: at.top - inBox });': { role: 'told', why: 'he puts the column of places beside the cards or away, and their words wrap anew: the line he reads stays where it was, in the same commit' },
  'web/src/components/org/ThreadTimeList.tsx: if (el) keepAt(el, p!.at);': { role: 'told', why: 'what he opens or folds in the Time view stays where he pressed it' },
  'web/src/components/org/keep-past-clear.ts: requestAnimationFrame(() => { const now = el.isConnected ? el : root?.querySelector(`:is(${CARD_ROWS})[data-thread-id="${CSS.escape(id)}"]`); if (now) keepAt(now, at); });': { role: 'told', why: 'his Hide all in the Time view: what he pressed it on, or the one before it, stands where it stood once the folds are drawn' },
  'web/src/components/org/thread-fold.tsx: if (el) keepAt(el, k.at);': { role: 'told', why: 'his fold or Show of a card: its line, or its head, stays where the one he pressed on stood' },
  'web/src/components/tasks/FilterBar.tsx: if (el && el.scrollTop > 0) { markProgrammaticScroll(el); el.scrollTop += delta; }': { role: 'marked', why: 'the list kept still as the filter row changes height' },
  'web/src/components/tasks/HomeBoardSheet.tsx: if (titleBox.top < top || titleBox.height > bottom - top) body.scrollTop += titleBox.top - top;': { role: 'own box', why: 'the board sheet\'s body brings its title into view' },
  'web/src/components/tasks/HomeBoardSheet.tsx: else if (titleBox.bottom > bottom) body.scrollTop += titleBox.bottom - bottom;': { role: 'own box', why: 'the board sheet\'s body brings its title into view' },
  'web/src/components/tasks/PhoneQueuedUpdatesPill.tsx: if (box) { if (box.scrollTop > 0) tellKeeperOf(box); box.scrollTo({ top: 0, behavior: \'smooth\' }); }': { role: 'told', why: 'his tap on the phone\'s updates pill: the list to its top' },
  'web/src/components/org/thread-focus.ts: return jumpTo(el, { block: \'start\', behavior: \'auto\' });': { role: 'told', why: 'the card or message he opened, went to or came back to, under the Threads list\'s bar' },
  'web/src/components/org/thread-focus.ts: jumpTo(card, { block: \'end\', behavior: \'auto\' });': { role: 'told', why: 'the end of the card he went to, above the bar of the Threads list', n: 2 },
  'web/src/components/org/land-on-decision.ts: jumpTo(decision, { block: \'start\' });': { role: 'told', why: 'the card he opened or paged to over the chat, landed on what he decides until his first input' },
  'web/src/components/org/land-on-decision.ts: if (box.firstElementChild) jumpTo(box.firstElementChild, { block: \'start\' });': { role: 'told', why: 'the card he opened or paged to over the chat, at its top' },
  'web/src/components/tasks/PhoneRowExtras.tsx: jumpTo(row, { block: \'center\', behavior: \'smooth\' });': { role: 'told', why: 'the child of the phone row he opened, shown once it is drawn' },
  'web/src/components/tasks/TodoPanel.tsx: scroller.scrollTop = elTopInContainer - Math.max(containerRect.height / 3, covered);': { role: 'marked', why: 'the task he picked scrolled into view' },
  'web/src/components/tasks/TodoPanel.tsx: if (scroller && top < covered) scroller.scrollBy({ top: top - covered, behavior: \'smooth\' });': { role: 'marked', why: 'revealBelowHeadings: a card brought out from under the stuck headings (its mark opens the function)', within: 7 },
  'web/src/components/tasks/TodoPanel.tsx: else if (scroller && under > 0) scroller.scrollBy({ top: Math.min(under + 8, top - covered), behavior: \'smooth\' });': { role: 'marked', why: 'revealBelowHeadings: a card brought up from under the bottom padding', within: 8 },
  'web/src/components/tasks/TodoPanel.tsx: else el.scrollIntoView({ block: \'nearest\', behavior: \'smooth\' });': { role: 'marked', why: 'revealBelowHeadings: the nearest reveal', within: 9 },
  'web/src/components/tasks/TodoPanel.tsx: if (Math.abs(delta) >= 1) { markProgrammaticScroll(scroller); scroller.scrollTop += delta; }': { role: 'marked', why: 'a row kept in place across a change of its own' },
  'web/src/components/tasks/TodoPanel.tsx: if (!first) { const heading = document.querySelector(`[data-testid="status-section-${key}"]`); if (heading) jumpTo(heading, { block: \'start\', behavior: \'smooth\' }); return; }': { role: 'told', why: 'his press on the Limited count, none of its rows drawn: to its section heading' },
  'web/src/components/tasks/TodoPanel.tsx: limitLanding.current = landOnRow(first, { focus: false, settleMs: LIMIT_FLASH_MS, topPx: parseFloat(getComputedStyle(first).scrollMarginTop) || 0, follow: firstLed });': { role: 'held', why: 'the Limited count lands on its first row' },
  'web/src/components/tasks/ViewDropdown.tsx: ref={cur ? (el) => el?.scrollIntoView({ block: \'nearest\' }) : undefined}': { role: 'own box', why: 'the view menu\'s own list brings its current choice into view' },
  'web/src/components/tasks/locate-hold-in-view.ts: if (shift !== 0) { markProgrammaticScroll(s); s.scrollTop += shift; }': { role: 'marked', why: 'a located row held in view while the list settles' },
  'web/src/components/tasks/useRowsStillUnderBar.ts: for (const [box, top] of s.boxes) if (box.isConnected) { markProgrammaticScroll(box); box.scrollTop = Math.max(0, top - s.taken); }': { role: 'marked', why: 'the rows kept under the pointer as the selection bar leaves' },
  'web/src/components/tasks/useRowsStillUnderBar.ts: for (const [box, top] of s.boxes) { markProgrammaticScroll(box); box.scrollTop = top + d; s.boxes.set(box, box.scrollTop); }': { role: 'marked', why: 'the rows kept under the pointer as the selection bar comes' },
  'web/src/components/tasks/useTableWindow.ts: if (shift) el.scrollTop += shift;': { role: 'own box', why: 'the Tasks page table\'s window, which no keeper holds' },
  'web/src/components/common/ContextMenu.tsx: if (top < box.scrollTop) box.scrollTop = top;': { role: 'own box', why: 'a context menu\'s own list brings its focused item into view' },
  'web/src/components/common/ContextMenu.tsx: else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;': { role: 'own box', why: 'a context menu\'s own list brings its focused item into view' },
  'web/src/components/notes/useBesideCaret.ts: if (scrolled) panel.scrollTop = scrolled;': { role: 'own box', why: 'the list beside the caret in a note (slash menu, [[ list, # tags), drawn on the body: the scroll it had before it was measured' },
  'web/src/components/notes/useBesideCaret.ts: useLayoutEffect(() => { panelRef.current?.querySelector(\'[data-active="true"]\')?.scrollIntoView({ block: \'nearest\' }); }, [maxHeight, panelRef]);': { role: 'own box', why: 'the same list, cut shorter by a low window: its picked row brought into view' },
  'web/src/hooks/usePhoneRestore.ts: if (box) { markProgrammaticScroll(box); box.scrollTop = homeScrollTop; }': { role: 'marked', why: 'the phone\'s home list put back where it was after a reload' },
  'web/src/utils/self-move-back.ts: box.scrollTop += off;': { role: 'marked', why: 'the row he read put back once, after a load the page made by itself' },
  'web/src/pages/MainPage.tsx: target.scrollTop = saved;': { role: 'marked', why: 'the home list\'s scroll put back once after its first load' },
  'web/src/pages/MainPage.tsx: if (!isPhoneLayout() && target) jumpTo(target, { block: \'nearest\' });': { role: 'told', why: 'his close of a chat: the row that opened it brought into view' },
  'web/src/components/layout/PhoneTopBar.tsx: if (box) { if (box.scrollTop > 0) tellKeeperOf(box); box.scrollTo({ top: 0, behavior: \'smooth\' }); }': { role: 'told', why: 'his tap on the phone\'s title: the page\'s box (on Home, the home list) to its top' },
  'web/src/utils/page-find-geometry.ts: if (canY && dy) a.scrollTop += dy;': { role: 'told', why: 'a find step brings a match into view in each box that holds it, the home list on Home among them (its offsets read again after the tell)', within: 3 },
  'web/src/utils/page-find-geometry.ts: window.scrollBy(0, rect.top + rect.height / 2 - window.innerHeight / 2);': { role: 'own box', why: 'a find step, the window only' },
  'web/src/hooks/useResizableHeight.ts: if (lock.el.scrollTop !== lock.top) lock.el.scrollTop = lock.top;': { role: 'kept still', why: 'a tier resized in the home list: its box pinned at the offset it had at the grab' },
  'web/src/hooks/useResizableHeight.ts: if (l && l.el.scrollTop !== l.top) l.el.scrollTop = l.top;': { role: 'kept still', why: 'the same, again after the frame\'s commit' },
}

/**
 * A mark names the box it scrolls (web/src/utils/programmatic-scroll.ts): only the keepers of that
 * box and of the boxes around it keep in their next commit. Counted page-wide, one keeper's own
 * correction had every other keeper on the page read its scroll in its next commit, a layout of the
 * whole page inside it (2026-12-19: the home list's, and each pinned tier's keeper in the next
 * push's commit). The mark takes an element, never null: a call that may hand it none (a box looked
 * up, not found) does not compile. A scroll that may move several boxes names the element they are
 * all around (revealBelowHeadings: the card). Checked here as written too: the declaration, and a
 * call with no argument or a null written out.
 */
const MARK_DECLARED = 'export function markProgrammaticScroll(box: Element, ms: number = INSTANT_MS): void {'
const MARK_CALL = /markProgrammaticScroll\(\s*([^,)]*)/g

/** Files that look up the box they scroll whose every write scrolls a box no such keeper holds. */
const OTHER_BOXES: Record<string, string> = {
  'web/src/components/actions/top-give-way.ts': 'the card above a chat: its words, its options and itself (never a box around the top)',
  'web/src/components/board/kanban/useHoverAnchor.ts': 'the board\'s columns',
  'web/src/components/chat/ChatInput.tsx': 'the composer\'s own text box',
  'web/src/components/common/corner-stack.tsx': 'the stack of cards in a corner of the page',
  'web/src/components/common/doc-comments-dom.ts': 'a document and its comments',
  'web/src/components/common/DocCommentsLayer.tsx': 'a document and its comments',
  'web/src/components/common/FileThreadLayer.tsx': 'a file\'s view and its thread',
  'web/src/components/common/PageFind.tsx': 'a session chat its find searches (its own writes are for a session scope; a reveal in any box goes through page-find-geometry.ts)',
  'web/src/components/org/leave-scroll.ts': 'the Org page\'s Threads boxes, whose keeper reads every commit (reading)',
  'web/src/components/routines/RoutinesView.tsx': 'the routines page',
  'web/src/components/sessions/phone-session-layer.tsx': 'a session chat',
  'web/src/components/sessions/ThreadCommentCard.tsx': 'a thread comment card in a chat',
  'web/src/hooks/useOverlayLayer.ts': 'the key Tab reaches in an open menu or floating card, in that layer\'s own box',
  'web/src/utils/code-block-actions.ts': 'a code block\'s box in a message or a note',
  'web/src/utils/open-at-newest.ts': 'a session chat opened at its newest',
  'web/src/utils/reading-line-dom.ts': 'a session chat\'s reading line',
}

function sources(rel: string): string[] {
  const full = path.join(ROOT, rel)
  if (!fs.statSync(full).isDirectory()) return [rel]
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((e) => sources(path.join(rel, e.name)))
    .filter((f) => /\.tsx?$/.test(f))
}

/** The code that draws those boxes, every other file of web/src that names one of them or looks up the box it scrolls. */
function scanned(): Array<{ file: string; lines: string[] }> {
  const drawn = DRAWN.flatMap(sources)
  return sources('web/src').filter((f) => !THEIRS.includes(f)).flatMap((file) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    return drawn.includes(file) || NAMES_A_BOX.test(src) || FINDS_A_SCROLLER.test(src) ? [{ file, lines: src.split('\n') }] : []
  })
}

const isComment = (code: string) => code === '' || code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')

/** Every scroll write in the scanned code: its key, and the code lines from `within` before it to it. */
function findWrites(): Array<{ file: string; key: string; upTo: (within: number) => string }> {
  return scanned().flatMap(({ file, lines }) => lines.flatMap((line, i) => {
    const code = line.trim()
    if (!WRITE.test(code) || isComment(code)) return []
    const upTo = (within: number) => {
      const out = [code]
      for (let j = i - 1; j >= 0 && out.length <= within; j--) if (!isComment(lines[j]!.trim())) out.push(lines[j]!.trim())
      return out.join('\n')
    }
    return [{ file, key: `${file}: ${code}`, upTo }]
  }))
}

describe('a scroll of a box the scroll keeper holds is one it is told of', () => {
  const writes = findWrites()

  it('every scroll write in the code that can reach those boxes is listed with what it is', () => {
    const found = new Map<string, number>()
    for (const w of writes) if (!OTHER_BOXES[w.file]) found.set(w.key, (found.get(w.key) ?? 0) + 1)
    const unlisted = [...found.keys()].filter((k) => !WRITES[k])
    expect(unlisted, 'a scroll write of a box the keeper may hold: mark it (a scroll the page makes) or tell the keepers (his own scroll done for him), or hold the box, then list it').toEqual([])
    const counts = Object.entries(WRITES).filter(([k, w]) => (found.get(k) ?? 0) !== (w.n ?? 1)).map(([k, w]) => `${k}: listed ${w.n ?? 1}, found ${found.get(k) ?? 0}`)
    expect(counts, 'a listed write gone or written more often: update the list').toEqual([])
  })

  it('each file listed whole looks up the box it scrolls and writes one', () => {
    const files = new Set(writes.map((w) => w.file))
    expect(Object.keys(OTHER_BOXES).filter((f) => !files.has(f)), 'listed whole but no write of it is scanned: take it off the list').toEqual([])
  })

  it('every mark in web/src names an element, and the mark takes none that may be null', () => {
    expect(fs.readFileSync(path.join(ROOT, 'web/src/utils/programmatic-scroll.ts'), 'utf8'), 'the mark\'s box is an Element, not one that may be null: tsc then refuses a call that may hand it none').toContain(MARK_DECLARED)
    const calls = sources('web/src').filter((f) => f !== 'web/src/utils/programmatic-scroll.ts').flatMap((file) =>
      fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').flatMap((line) => {
        const code = line.trim()
        if (isComment(code)) return []
        return [...code.matchAll(MARK_CALL)].map((m) => ({ key: `${file}: ${code}`, box: m[1]!.trim() }))
      }))
    expect(calls.length, 'the marks the scan finds (the keeper\'s own, the fold\'s, the home list\'s)').toBeGreaterThanOrEqual(10)
    // No argument, or a null or undefined written out (`a ?? null`): no box named.
    const unnamed = calls.filter((c) => c.box === '' || /\b(null|undefined)\b/.test(c.box)).map((c) => c.key)
    expect(unnamed, 'a mark with no element: pass the box it scrolls, or the element every box it may scroll is around').toEqual([])
  })

  it('keepAt, a notice of its own as jumpTo is, tells the keepers of the box and marks the write before it scrolls', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/hooks/scroll-jump.ts'), 'utf8')
    const body = /export function keepAt\(.*\{\n([\s\S]*?)\n\}/.exec(src)?.[1]?.split('\n').map((l) => l.trim()) ?? []
    expect(body.slice(-3)).toEqual(['tellKeepers(box);', 'markProgrammaticScroll(box);', 'box.scrollTop += drift + edge() - stood;'])
  })

  it('each one listed as marked or told has its notice on its line or just before', () => {
    const lacking = writes.flatMap((w) => {
      const e = WRITES[w.key]
      if (!e || (e.role !== 'marked' && e.role !== 'told')) return []
      return (e.role === 'marked' ? MARK : TELL).test(w.upTo(e.within ?? 1)) ? [] : [`${w.key} (${e.role})`]
    })
    expect(lacking, 'no markProgrammaticScroll (marked) or keepers told (told) on the line or the code line before it: the keeper is not told of this scroll').toEqual([])
  })
})
