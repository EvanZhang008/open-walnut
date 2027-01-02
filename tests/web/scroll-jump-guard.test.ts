/**
 * A scroll that is his own act is never undone by the list's hold (2026-12-09, measured on the live
 * build: a search hit's card aligned 35,000 px down the Threads list was put back where the row under
 * his still pointer had been, then glided down over 49 s).
 *
 * Every write of a scroll position in the Threads list's code (web/src/components/org, the sessions
 * files about threads, every shared hook or helper they reach) and in the keeper itself is listed here
 * with what it is: a scroll done for him goes through jumpTo (web/src/hooks/scroll-jump.ts), which
 * tells the keeper first; the keepers' own writes; scrolls of his own input; and writes to a box of its
 * own, not the list. A focus() without preventScroll scrolls too. A new write fails here until it is
 * listed: a new focus-like writer must call jumpTo, or say why its box is not the list. Read from the
 * source; the scanner's own cases (a writer two imports away, a focus, a raw write beside a jumpTo)
 * run on invented files at the end.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { jumpEndsAt, SCROLL_JUMP_EVENT, stepJump } from '../../web/src/hooks/scroll-anchor'
import { followGrown, jumpStays, jumpTo } from '../../web/src/hooks/scroll-jump'

const ROOT = process.cwd()
const WRITE = /scrollIntoView\??\.?\(|\.scrollTo\(|\.scrollBy\(|\.scroll\(|\.scrollTop\s*(\+|-)?=[^=]/
/** A focus() scrolls its element into view unless it says preventScroll. */
const FOCUS = /\.focus\((?![^)]*preventScroll)/

type Role = 'keeper' | 'own box' | 'down only' | 'his input'

/** `file: the line as written (trimmed)` → what it is. Every line that calls jumpTo is a jump and needs no entry. */
const WRITERS: Record<string, { role: Role; why: string }> = {
  'web/src/components/org/OneCardView.tsx: if (row && box && row.getBoundingClientRect().bottom > view.bottom - (belowRef.current ? 0 : 36)) el.scrollTop = Math.max(0, box.getBoundingClientRect().top - view.top - over);': { role: 'own box', why: 'the Card view\'s middle, a box of its own with one thing in it: a whole thread that asks him comes at its question, as his press brings it' },
  'web/src/components/org/OneCardView.tsx: body.scrollBy(0, !of && !fits && by < 8 ? Math.max(80, view.height - 160) : by);': { role: 'his input', why: 'the Card view\'s middle, a box of its own with one thing in it: his press on Choices below, or on a number of an option out of sight, brings the options in sight' },
  'web/src/components/org/OneCardView.tsx: if (body && !of && below === \'More\') body.scrollBy(0, Math.max(80, room.current - 48));': { role: 'his input', why: 'the same box: his press on More below brings the next page of a long answer, as Space does' },
  'web/src/components/org/OneCardView.tsx: if (words && low > -12) el.scrollTop += low + 24;': { role: 'own box', why: 'the same box: a card with words he began there comes at them, as his press brings it' },
  'web/src/components/org/OneCardView.tsx: el.scrollTop = 0;': { role: 'own box', why: 'the Card view\'s middle, a box of its own with one thing in it: each thing comes at its start, as his press brings it' },
  'web/src/components/org/OneCardView.tsx: if (always || at.top > view.bottom - 80 || at.bottom < top + 40) body.scrollBy({ top: at.top - top - 12, behavior: atOnce || matchMedia(\'(prefers-reduced-motion: reduce)\').matches ? \'auto\' : \'smooth\' });': { role: 'own box', why: 'the same box: after his press on a part of a whole card, the next part that waits for him is brought in sight, and his press on Unread above brings the beginning of that answer' },
  'web/src/components/org/OneCardView.tsx: if (more > 8) { brings(); actedAt.current = -Infinity; body.scrollBy(0, Math.min(more + 8, body.clientHeight - 72)); return; }': { role: 'his input', why: 'the same box: his Enter on an answer whose end is below brings that in sight, as Space does' },
  'web/src/components/org/OneCardView.tsx: keys.words.focus();': { role: 'his input', why: 'the same box: his 0 puts the caret in the field for his own words, in sight as he writes' },
  'web/src/components/org/thread-news.tsx: box.scrollTop = 0;': { role: 'his input', why: 'the Time view\'s red dot pressed: the list goes to its very top, where what waited is drawn, its keeper told just above' },
  'web/src/hooks/useScrollAnchor.ts: box.scrollTop = to;': { role: 'keeper', why: 'the reading hold itself (write)' },
  'web/src/hooks/useHeldInWindow.ts: const scrollTo = (top: number) => { markProgrammaticScroll(box); box.scrollTop = top; };': { role: 'keeper', why: 'a list hidden and shown again put back where it stood (its keeper still holds that place), and a notice above a list with nothing held, its keeper told first' },
  'web/src/hooks/scroll-jump.ts: el.scrollIntoView?.(how);': { role: 'keeper', why: 'jumpTo: the jump, after the keeper was told' },
  'web/src/hooks/scroll-jump.ts: box.scrollTop += under > 0 ? under : -over;': { role: 'keeper', why: 'jumpTo: the rest of the same jump, clear of the pinned rows the browser does not count, after the keeper was told' },
  'web/src/components/org/threads-search-place.ts: if (Math.abs(to - scroller.scrollTop) >= 0.5) { markProgrammaticScroll(scroller); scroller.scrollTop = to; }': { role: 'keeper', why: 'the Threads view search ending (cleared or closed) puts the list back where it stood as the search began covering it, each card at its old y on screen; after the write, where the cards moved inside the box, it has the list\'s keeper read its place again (tellIfMoved, tellKeepersMoved), so the place read inside the open field is never pulled back to' },
  'web/src/hooks/scroll-jump.ts: box.scrollTop += drift + edge() - stood;': { role: 'keeper', why: 'keepAt: what his press changed the height of stays where he sees it (a card folded or shown, a message folded, Load earlier), after the keeper was told' },
  'web/src/components/org/thread-cards-tree.tsx: if (Math.abs(box.scrollTop - to) >= 0.5) { markProgrammaticScroll(box); box.scrollTop = to; }': { role: 'keeper', why: 'List and Tree share one box and each keeps its place: the view he comes back to by the switch takes the place saved when he left it, the box\'s keeper told right before the write (tellKeeperOf); taken again only while the pane settles (thread-focus.ts whileSettling)' },
  'web/src/components/org/thread-list-bar-model.ts: if (short > 0) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop -= short; }': { role: 'keeper', why: 'a control his Tab key focused under the bar row kept at the list\'s top (2026-12-20): the list moves by what the row covers, a scroll done for him at his own key, told to the keepers first' },
  'web/src/components/org/leave-scroll.ts: if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(b); b.scrollTop = to; }': { role: 'keeper', why: 'the close motion\'s own writes; it holds the box (SCROLL_STAY_ATTR) and tells the keeper (SCROLL_REPICK_EVENT, SCROLL_PUTBACK_EVENT)' },
  'web/src/components/org/thread-card-boxes-sight.ts: ground.scrollTop = to;': { role: 'own box', why: 'the compact card\'s block of boxes above a chat: its own window' },
  'web/src/components/org/use-reveal.ts: if (shown) ref.current?.scrollIntoView?.({ block: \'nearest\' });': { role: 'own box', why: 'an error in the router settings, not in a Threads list' },
  'web/src/utils/self-move-back.ts: box.scrollTop += off;': { role: 'own box', why: 'the channel list, or Home\'s task list with its keeper told: the row he read put back once, after a load the page made by itself' },
  'web/src/components/org/OrgChannelList.tsx: if (top && (row === \'none\' || row === \'gone\')) el.scrollTop = top;': { role: 'own box', why: 'the channel list\'s saved place, taken again while the list gets taller and he has not moved it' },
  'web/src/components/org/OrgNewDirector.tsx: useEffect(() => { if (editing) { setProject(first); input.current?.focus(); form.current?.scrollIntoView({ block: \'nearest\' }); } }, [editing, first]);': { role: 'own box', why: 'the Org page\'s new lead form' },
  'web/src/components/org/OrgNodeDetail.tsx: if (teamShown && el && saved?.key === row.key && saved.top) el.scrollTop = saved.top;': { role: 'own box', why: 'a node\'s team list, its saved place' },
  'web/src/components/org/OrgTaskRail.tsx: if (el && bodyRef.current) bodyRef.current.scrollTop += el.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top;': { role: 'own box', why: 'the task rail' },
  'web/src/components/org/thread-reply-card.tsx: useEffect(() => { setWhole(false); if (fold.ref.current) fold.ref.current.scrollTop = 0; }, [text, setWhole, fold.ref]);': { role: 'own box', why: 'a reply\'s folded box inside a card' },
  'web/src/components/org/thread-reply-card.tsx: words.scrollTop = 0;': { role: 'own box', why: 'Show less on the card above a chat: the reply\'s folded box starts at its first line again' },
  'web/src/components/org/thread-reply-card.tsx: if (box.scrollTop > 0) { box.scrollTop = Math.max(0, box.scrollTop + words.getBoundingClientRect().top - box.getBoundingClientRect().top); return; }': { role: 'own box', why: 'Show less on the card above a chat (CardTextFolds, never a card in the Threads list): the block of that card the opened reply was read in goes back to its first line; the walk up stops at .top-thread-list' },
  'web/src/components/sessions/ThreadsOnlyView.tsx: root.scrollTop = stood.current;': { role: 'keeper', why: 'WebKit makes the list\'s box anew as the chat comes beside it, at its top: back where it stood, in the same commit' },
  'web/src/components/sessions/ThreadCommentCard.tsx: for (const b of list.splice(0)) if (Math.abs(b.el.scrollTop - b.after) < 1) b.el.scrollTop = b.before;': { role: 'own box', why: 'a review comment card in a file view' },
  'web/src/components/sessions/ThreadCommentCard.tsx: if (body) body.scrollTop = body.scrollHeight;': { role: 'own box', why: 'a review comment card\'s own body' },
  'web/src/components/sessions/ThreadCommentCard.tsx: card.scrollIntoView({ block: \'nearest\', inline: \'nearest\' });': { role: 'own box', why: 'a review comment card in a file view' },
  'web/src/components/sessions/ThreadCommentCard.tsx: cardRef.current?.scrollIntoView({ block: \'nearest\', inline: \'nearest\' });': { role: 'own box', why: 'a review comment card in a file view' },
  'web/src/components/sessions/ThreadCommentCard.tsx: if (body && pinned.current) body.scrollTop = body.scrollHeight;': { role: 'own box', why: 'a review comment card\'s own body' },
  'web/src/components/sessions/ThreadMap.tsx: if (r.top < b.top) box.scrollTop -= b.top - r.top;': { role: 'own box', why: 'the thread map\'s own box' },
  'web/src/components/sessions/ThreadMap.tsx: else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;': { role: 'own box', why: 'the thread map\'s own box' },
  'web/src/components/sessions/ThreadReviewSidebar.tsx: body.scrollTop = body.scrollHeight;': { role: 'own box', why: 'the review sidebar' },
  'web/src/components/sessions/ThreadTreeRows.tsx: if (r.top < b.top) box.scrollTop -= b.top - r.top;': { role: 'own box', why: 'the thread tree\'s own box' },
  'web/src/components/sessions/ThreadTreeRows.tsx: else if (r.bottom > b.bottom) box.scrollTop += Math.min(r.bottom - b.bottom, r.top - b.top);': { role: 'own box', why: 'the thread tree\'s own box' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = top;': { role: 'own box', why: 'a chat timeline\'s stack page (the compact card\'s boxes above a chat)' },
  'web/src/hooks/useThreadLanding.ts: if (rec) el.scrollTop = rec.scrollTop;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - visibleTopOf(el);': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: if (Math.abs(delta) > 0.5) el.scrollTop += delta;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = rec.scrollTop;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = 0;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/utils/open-at-newest.ts: el.scrollTop = el.scrollHeight;': { role: 'own box', why: 'a conversation with its own scroll area, at its end' },
  'web/src/utils/open-at-newest.ts: box.scrollTop += need;': { role: 'down only', why: 'a card\'s conversation opened inline: only ever down, which the keeper never reads as the engine\'s pull (enginePull, endClamp), and its glide owes no scroll since the mark; it stops on his own input (keepAtNewest)' },
  'web/src/utils/focus-unless-typing.ts: target.focus(opts);': { role: 'own box', why: 'a form\'s first field (dialogs); the Threads list passes preventScroll (OrgThreadsByState MoveNote)' },
  'web/src/utils/unsaved-work.ts: el.scrollIntoView?.({ block: \'center\' });': { role: 'own box', why: 'Go there on unsaved work: a composer in a chat, outside the Threads list' },
  'web/src/utils/open-anywhere.ts: try { window.focus(); } catch { /* the browser decides */ }': { role: 'own box', why: 'the window, no element: nothing scrolls' },
  'web/src/utils/dom-text-search.ts: this.win.scrollTo({ top: rect.top + this.win.scrollY - this.win.innerHeight / 2 });': { role: 'his input', why: 'the page find on his keys, the window only' },
  'web/src/utils/page-find-geometry.ts: if (canY && dy) a.scrollTop += dy;': { role: 'his input', why: 'the page find on his keys brings a match into view, the box\'s keeper told first (tellKeeperOf): it takes the scroll as his' },
  'web/src/utils/page-find-geometry.ts: window.scrollBy(0, rect.top + rect.height / 2 - window.innerHeight / 2);': { role: 'his input', why: 'the page find on his keys, the window only' },
  'web/src/utils/focus-walk.ts: stop.focus(options);': { role: 'his input', why: 'the one walk of a Tab trap, on his Tab key: kept inside a dialog, a sheet or a layer (a layer passes preventScroll)' },
  'web/src/components/org/AgentMemoryPanel.tsx: useEffect(() => { if (fresh) area.current?.focus(); }, [fresh]);': { role: 'own box', why: 'a node\'s memory editor, not a Threads list' },
  'web/src/components/org/AgentMemoryPanel.tsx: <button type="button" className="btn btn-link btn-sm am-restore" disabled={busy} onClick={() => { mic.current?.clear(); setText(fallback); setNote(null); area.current?.focus(); }} data-testid="am-restore-default">': { role: 'own box', why: 'a node\'s memory editor, not a Threads list' },
  'web/src/components/org/OrgChannelList.tsx: all[at + (e.key === \'ArrowDown\' ? 1 : -1)]?.focus();': { role: 'his input', why: 'the channel list on his arrow keys' },
  'web/src/components/org/OrgChannelList.tsx: listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(next)}"]`)?.focus();': { role: 'his input', why: 'the channel list on his keys' },
  'web/src/components/org/OrgChartSheet.tsx: if (from?.isConnected) requestAnimationFrame(() => from.focus());': { role: 'own box', why: 'the org chart sheet gives the focus back to its opener' },
  'web/src/components/org/OrgChartSheet.tsx: if (menu) { setMenu(null); menu.from.focus(); return; }': { role: 'his input', why: 'Escape closes the org chart\'s menu: back to its button' },
  'web/src/components/org/OrgChartSheet.tsx: if (nodeMenu) { setNodeMenu(null); nodeMenu.from.focus(); return; }': { role: 'his input', why: 'Escape closes the org chart\'s node menu: back to its button' },
  'web/src/components/org/OrgChartSheet.tsx: panel?.querySelector<HTMLElement>(`[data-testid="org-chart-project"][data-project="${CSS.escape(projectGroupKey(about))}"] [data-testid="org-chart-project-toggle"]`)?.focus();': { role: 'own box', why: 'the org chart sheet\'s project toggle' },
  'web/src/components/sessions/ThreadPathBar.tsx: if (e.key === \'ArrowDown\') { e.preventDefault(); list[(at + 1) % list.length]?.focus(); }': { role: 'his input', why: 'the path bar\'s menu on his arrow keys' },
  'web/src/components/sessions/ThreadPathBar.tsx: else if (e.key === \'ArrowUp\') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }': { role: 'his input', why: 'the path bar\'s menu on his arrow keys' },
  'web/src/components/sessions/ThreadStackCrumbs.tsx: if (e.key === \'ArrowDown\') { e.preventDefault(); list[(at + 1) % list.length]?.focus(); }': { role: 'his input', why: 'the stack crumbs\' menu on his arrow keys' },
  'web/src/components/sessions/ThreadStackCrumbs.tsx: else if (e.key === \'ArrowUp\') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus(); }': { role: 'his input', why: 'the stack crumbs\' menu on his arrow keys' },
  'web/src/components/sessions/ThreadStackMenu.tsx: const move = (i: number) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };': { role: 'his input', why: 'the stack menu on his arrow keys' },
}

/** Where the scanner reads: the disk, or invented files for its own cases. */
interface Source { read: (file: string) => string; exists: (file: string) => boolean; list: (dir: string) => string[] }
const disk: Source = {
  read: (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'),
  exists: (f) => fs.existsSync(path.join(ROOT, f)),
  list: (d) => fs.readdirSync(path.join(ROOT, d)),
}

const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g

/** The file an import names (`@/...` or relative), or null for a package. */
function resolved(src: Source, from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? `web/src/${spec.slice(2)}` : spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)) : null
  if (!base) return null
  return ['.ts', '.tsx', '/index.ts', '/index.tsx'].map((x) => base + x).find((f) => src.exists(f)) ?? null
}

/**
 * The files scanned: the Threads list's code (web/src/components/org), the sessions files about
 * threads, and every shared hook or helper (web/src/hooks, web/src/utils) they reach, by an alias or
 * a relative import, at any depth: a helper that scrolls for the list is in the class too.
 */
function scanned(src: Source = disk): string[] {
  const of = (dir: string, keep: (f: string) => boolean) => src.list(dir).filter((f) => /\.(ts|tsx)$/.test(f) && keep(f)).map((f) => `${dir}/${f}`).sort()
  const own = [...of('web/src/components/org', () => true), ...of('web/src/components/sessions', (f) => /thread/i.test(f))]
  const seen = new Set(own)
  const shared: string[] = []
  for (let todo = [...own]; todo.length;) {
    const f = todo.pop()!
    for (const m of src.read(f).matchAll(IMPORT)) {
      const hit = resolved(src, f, m[1]!)
      if (!hit || seen.has(hit) || !/^web\/src\/(hooks|utils)\//.test(hit)) continue
      seen.add(hit)
      shared.push(hit)
      todo.push(hit)
    }
  }
  return [...own, ...shared.sort()]
}

/**
 * Every line writing a scroll position or calling jumpTo, as `file: trimmed line`, comments left out:
 * `write` when it scrolls by itself (a raw write, a focus without preventScroll), beside a jumpTo on
 * the same line too.
 */
function writes(src: Source = disk): { site: string; jump: boolean; write: boolean }[] {
  const out: { site: string; jump: boolean; write: boolean }[] = []
  for (const f of scanned(src)) {
    for (const raw of src.read(f).split('\n')) {
      const line = raw.trim()
      if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
      const jump = /\bjumpTo\(/.test(line) && !line.startsWith('export function')
      const write = WRITE.test(line) || FOCUS.test(line)
      if (jump || write) out.push({ site: `${f}: ${line}`, jump, write })
    }
  }
  return out
}

/** The writes not listed in WRITERS. */
const unlisted = (src: Source = disk) => writes(src).filter((w) => w.write && !WRITERS[w.site]).map((w) => w.site)

describe('every scroll write in the Threads list\'s code', () => {
  it('is a jump through jumpTo, a keeper\'s own write, or a write to a box of its own (listed)', () => {
    expect(unlisted(), 'a new scroll write: if it scrolls for him (a focus, a link, an open), call jumpTo; else list it in WRITERS with why').toEqual([])
  })

  it('lists no write that is gone from the source', () => {
    const seen = new Set(writes().filter((w) => w.write).map((w) => w.site))
    expect(Object.keys(WRITERS).filter((k) => !seen.has(k))).toEqual([])
  })

  // 2026-12-11: the Threads view search's restore put the list back with the list's keeper never told;
  // the keeper's next keep pulled every card 81 px to a place it had read inside the open field.
  it('every write that puts the list in place outside the keeper tells the keeper, or says its box has none', () => {
    const keeperOwn = new Set(['web/src/hooks/useScrollAnchor.ts', 'web/src/hooks/scroll-jump.ts'])
    // A box no list keeper (useScrollAnchor) holds: nothing to tell.
    const NO_KEEPER: Record<string, string> = {}
    const TELLS = /\btellKeeper(s(Moved)?|Of)\(|\bjumpTo\(|dispatchEvent\(new \w+\(SCROLL_(REPICK|PUTBACK|RELEASED|RELAID)_EVENT/
    const files = [...new Set(Object.entries(WRITERS).filter(([, w]) => w.role === 'keeper').map(([site]) => site.split(': ')[0]!))].filter((f) => !keeperOwn.has(f))
    expect(files.length).toBeGreaterThan(0)
    const silent = files.filter((f) => !NO_KEEPER[f] && !TELLS.test(disk.read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')))
    expect(silent, 'a write of the list\'s place the keeper is not told of: call tellKeepers(box) before it when it is a jump, or tellKeepersMoved(box) after it when the layout under the rows moved (scroll-jump.ts), or list the box in NO_KEEPER with why').toEqual([])
    expect(Object.keys(NO_KEEPER).filter((f) => !files.includes(f)), 'a NO_KEEPER entry with no keeper write left').toEqual([])
  })

  it('the focus by id, a group he opens, a card he sent, the field a message\'s Reply opens (and as his words make it higher), a conversation opened at his message, a chat card\'s link to its thread\'s latest reply, a thread clicked in a chat row and the panel of an Organize run brought under the list\'s bar row (thread-focus.ts bringUnderBar, the one write for it) scroll through jumpTo; a greyed old card\'s Undo scrolls nothing (2026-12-14: it is drawn where his press was)', () => {
    const jumps = writes().filter((w) => w.jump).map((w) => w.site.split(':')[0])
    expect(new Set(jumps)).toEqual(new Set(['web/src/hooks/scroll-jump.ts', 'web/src/components/org/answer-fields.tsx', 'web/src/components/org/land-on-decision.ts', 'web/src/components/org/OneCardView.tsx', 'web/src/components/org/undelivered-answers.tsx', 'web/src/components/sessions/ChatThreadRef.tsx', 'web/src/components/sessions/ChatThreadRefs.tsx', 'web/src/components/org/thread-focus.ts', 'web/src/components/org/OrgThreadsByState.tsx', 'web/src/components/org/thread-box-reply.tsx', 'web/src/components/org/thread-light-reply.tsx', 'web/src/components/sessions/ThreadsOnlyView.tsx', 'web/src/components/sessions/chat-thread-card-foot.tsx', 'web/src/utils/open-at-newest.ts', 'web/src/hooks/useOverlayLayer.ts']))
  })

  it('jumpTo tells the keeper before it scrolls, unless the scroll moves nothing', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/hooks/scroll-jump.ts'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    expect(src).toMatch(/const told = !jumpStays\(el, how\);\s*if \(told\) tellKeepers\(el\);\s*el\.scrollIntoView\?\.\(how\);/)
    expect(src).toMatch(/export function tellKeepers\(el: Element\): void \{\s*const Ev = el\.ownerDocument\?\.defaultView\?\.Event \?\? Event;\s*el\.dispatchEvent\(new Ev\(SCROLL_JUMP_EVENT, \{ bubbles: true \}\)\);/)
    const hook = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useScrollAnchor.ts'), 'utf8')
    expect(hook).toMatch(/box\.addEventListener\(SCROLL_JUMP_EVENT, onJump\)/)
    // The layout under the rows changed, no scroll: its own notice, which the keeper reads again (never the jump's).
    expect(src).toMatch(/export function tellKeepersMoved\(box: Element\): void \{\s*const Ev = box\.ownerDocument\?\.defaultView\?\.Event \?\? Event;\s*box\.dispatchEvent\(new Ev\(SCROLL_RELAID_EVENT\)\);/)
    expect(hook).toMatch(/box\.addEventListener\(SCROLL_RELAID_EVENT, onRelaid\)/)
  })
})

describe('jumpStays counts the room an element keeps on each side', () => {
  // A field over the rows pinned at a card's foot: in the list's view, yet inside the room those rows take. The engine
  // scrolls it out of there; taken as no scroll, the keepers were not told and put it back under them (2026-12-24).
  const scrolls = (at: { top: number; bottom: number }, room: Record<string, string>, pads: Record<string, string> = {}) => {
    const box = { clientTop: 0, clientHeight: 600, scrollHeight: 2000, scrollTop: 300, parentElement: null, getBoundingClientRect: () => ({ top: 0, bottom: 600 }) }
    const el = { parentElement: box, getBoundingClientRect: () => at }
    vi.stubGlobal('getComputedStyle', (x: unknown) => (x === box ? { overflowY: 'auto', ...pads } : { overflowY: 'visible', ...room }))
    try { return !jumpStays(el as unknown as Element, { block: 'nearest' }) } finally { vi.unstubAllGlobals() }
  }
  it.each([
    ['in view, clear of everything', { top: 200, bottom: 240 }, {}, {}, false],
    ['in view, in the room it keeps below', { top: 550, bottom: 590 }, { scrollMarginBottom: '118px' }, {}, true],
    ['in view, in the room it keeps above', { top: 40, bottom: 80 }, { scrollMarginTop: '96px' }, {}, true],
    ['in view, in the room the list keeps at its end', { top: 550, bottom: 590 }, {}, { scrollPaddingBottom: '60px' }, true],
    ['in view, in the room the list keeps at its top', { top: 40, bottom: 80 }, {}, { scrollPaddingTop: '60px' }, true],
  ] as const)('%s', (_name, at, room, pads, moves) => { expect(scrolls(at, room, pads)).toBe(moves) })
})

describe('a field that grows as he dictates (followGrown)', () => {
  // Each new line of a dictated Reply took the chat back to the field, 128 and then 226 px, from what he had scrolled up to read.
  const follows = (at: { top: number; bottom: number }, was: number) => {
    let scrolled = 0
    const box = { clientTop: 0, clientHeight: 600, scrollHeight: 2000, scrollTop: 300, parentElement: null, getBoundingClientRect: () => ({ top: 0, bottom: 600 }) }
    const el = { parentElement: box, getBoundingClientRect: () => ({ ...at, height: at.bottom - at.top }), dispatchEvent: () => true, scrollIntoView: () => { scrolled++ } }
    vi.stubGlobal('getComputedStyle', (x: unknown) => (x === box ? { overflowY: 'auto', scrollPaddingBottom: '100px' } : { overflowY: 'visible' }))
    try { followGrown(el as unknown as Element, was); return scrolled > 0 } finally { vi.unstubAllGlobals() }
  }
  it.each([
    ['it stood at the end of what shows: its new line comes into sight', { top: 454, bottom: 520 }, 46, true],
    ['it still fits', { top: 300, bottom: 366 }, 46, false],
    ['he scrolled away and it is under the end', { top: 580, bottom: 646 }, 46, false],
    ['half of it is under the end', { top: 480, bottom: 546 }, 46, false],
    ['it is over the top', { top: -90, bottom: -24 }, 46, false],
  ] as const)('%s', (_name, at, was, moves) => { expect(follows(at, was)).toBe(moves) })

  it('is the one way a size change scrolls: no ResizeObserver of the chat or the Threads list calls jumpTo', () => {
    const bad = ['web/src/components/sessions', 'web/src/components/org'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => {
      const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8')
      return src.split('new ResizeObserver(').slice(1).filter((after) => /\b(?:jumpTo|scrollIntoView)\??\.?\(/.test(after.slice(0, after.search(/\.observe\(/)))).map(() => `${dir}/${f}`)
    }))
    expect(bad).toEqual([])
  })
})

describe('jumpTo on an element of another window', () => {
  // A page element whose window is not the global one (a test's DOM, a frame): the global Event cannot
  // be dispatched on it, and a jump from a timer then threw after its test ended (an unhandled error
  // that failed a whole run with every test passing).
  it('tells the keepers above with that window\'s own Event, never throwing', () => {
    const { document } = parseHTML('<!DOCTYPE html><html><body><div id="box"><div id="row"></div></div></body></html>')
    const heard: string[] = []
    document.getElementById('box')!.addEventListener(SCROLL_JUMP_EVENT, (e: Event) => heard.push(e.type))
    const row = document.getElementById('row') as unknown as Element
    expect(() => row.dispatchEvent(new Event(SCROLL_JUMP_EVENT, { bubbles: true }))).toThrow()
    expect(jumpTo(row, { block: 'start' })).toBe(true)
    expect(heard).toEqual([SCROLL_JUMP_EVENT])
  })
})

describe('the hold after his jump (jumpEndsAt)', () => {
  const at = { x: 400, y: 480 }
  it('a wheel, a key, a press or a touch ends it', () => {
    for (const type of ['wheel', 'keydown', 'pointerdown', 'touchstart', 'touchmove']) expect(jumpEndsAt(at, { type, x: 400, y: 480 }), type).toBe(true)
  })
  it('a release, a cancel or a drag\'s end of a press made before does not', () => {
    for (const type of ['pointerup', 'pointercancel', 'dragend']) expect(jumpEndsAt(at, { type, x: 400, y: 480 }), type).toBe(false)
  })
  it('a move the engine sends where the pointer rests does not; his move elsewhere does', () => {
    expect(jumpEndsAt(at, { type: 'pointermove', x: 400, y: 480 })).toBe(false)
    expect(jumpEndsAt(at, { type: 'pointermove', x: 401, y: 482 })).toBe(false)
    expect(jumpEndsAt(at, { type: 'pointermove', x: 410, y: 480 })).toBe(true)
    expect(jumpEndsAt(at, { type: 'pointermove', x: 400, y: 470 })).toBe(true)
  })
  it('a move with no place known ends nothing (it says where the pointer rests)', () => {
    expect(jumpEndsAt({ x: null, y: null }, { type: 'pointermove', x: 10, y: 10 })).toBe(false)
  })
})

describe('the jump\'s hold, one input at a time (stepJump)', () => {
  const card = { id: 'bed-7' }
  it('the first pointer move says where the pointer rests; one there keeps it; one elsewhere ends it', () => {
    let j = stepJump({ el: card, x: null, y: null }, { type: 'pointermove', x: 400, y: 480 })
    expect(j).toEqual({ el: card, x: 400, y: 480 })
    j = stepJump(j, { type: 'pointermove', x: 401, y: 480 })
    expect(j?.el).toBe(card)
    expect(stepJump(j, { type: 'pointermove', x: 420, y: 480 })).toBeNull()
  })
  it('a wheel or a key ends it before any move; a release does not; null stays null', () => {
    expect(stepJump({ el: card, x: null, y: null }, { type: 'wheel', x: 0, y: 0 })).toBeNull()
    expect(stepJump({ el: card, x: null, y: null }, { type: 'keydown', x: null, y: null })).toBeNull()
    expect(stepJump({ el: card, x: null, y: null }, { type: 'pointerup', x: 5, y: 5 })?.el).toBe(card)
    expect(stepJump(null, { type: 'pointermove', x: 1, y: 1 })).toBeNull()
  })
})

describe('the scanner itself, on invented files', () => {
  const invented = (files: Record<string, string>): Source => ({
    read: (f) => files[f] ?? '',
    exists: (f) => f in files,
    list: (d) => Object.keys(files).filter((f) => path.posix.dirname(f) === d).map((f) => path.posix.basename(f)),
  })
  const base = { 'web/src/components/sessions/SessionPane.tsx': '' }

  it('scans a writer reached by a relative import, and one two imports away', () => {
    const src = invented({
      ...base,
      'web/src/components/org/GardenList.tsx': "import { water } from '@/hooks/use-water';\nimport { prune } from '../../utils/prune';",
      'web/src/hooks/use-water.ts': "import { soak } from './soak';",
      'web/src/hooks/soak.ts': 'bed.scrollTop = 0;',
      'web/src/utils/prune.ts': "row.scrollIntoView({ block: 'nearest' });",
    })
    expect(unlisted(src)).toEqual(['web/src/hooks/soak.ts: bed.scrollTop = 0;', "web/src/utils/prune.ts: row.scrollIntoView({ block: 'nearest' });"])
  })

  it('counts a focus() without preventScroll as a scroll writer, and not one with it', () => {
    const src = invented({ ...base, 'web/src/components/org/SeedTray.tsx': 'tray.focus();\nlid.focus({ preventScroll: true });' })
    expect(unlisted(src)).toEqual(['web/src/components/org/SeedTray.tsx: tray.focus();'])
  })

  it('a raw scroll on the same line as a jumpTo call is not let through', () => {
    const src = invented({ ...base, 'web/src/components/org/Hedge.tsx': "jumpTo(rose, { block: 'start' }); tulip.scrollIntoView();\njumpTo(fern, { block: 'nearest' });" })
    expect(unlisted(src)).toEqual(["web/src/components/org/Hedge.tsx: jumpTo(rose, { block: 'start' }); tulip.scrollIntoView();"])
    expect(writes(src).filter((w) => w.jump).length).toBe(2)
  })
})
