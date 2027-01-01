/**
 * One hold keeps the reader's place in a session chat (web/src/components/sessions/reader-anchor.ts,
 * experiment chat_reader_anchor): whatever grows late above the line read (a thread card that gains
 * rows, a picture, hidden lines a slow read brings, the card over the chat's top) is seen by that
 * hold's observers and put back by it, with no code of its own. Before it, each cause got a hold of
 * its own, and each new cause moved the line until one more hold was written for it.
 *
 * This keeps it one. Every write of a scroll position in the chat's code (the files of
 * web/src/components/sessions that are not about threads, every other file of web/src that names
 * the chat box by its class, and every shared hook or helper they reach) is listed here with what
 * it is:
 *   - 'hold': the one hold's own writes, in reader-anchor.ts only;
 *   - 'older hold': the holds that came before it. The list is closed: each asks the one hold first
 *     (`readerAnchor.put`) and writes only when it has no place, or is off while the experiment is on;
 *   - 'cause': keeps a place across a cause of its own that is no late growth (the box changed size,
 *     the reader's selection, WebKit's layer release, the passage a question is about). Closed too;
 *   - 'moves': moves the reader on purpose (the chat's end, a jump, a landing);
 *   - 'his input': a scroll on his own press or key;
 *   - 'own box': a box of its own, not the chat;
 *   - 'no write': the pattern's false hit.
 * A new write fails here until it is listed, and a new hold of the reader's place is refused: what
 * grows late is the one hold's, through its observers. The threads files of that folder are in
 * scroll-jump-guard.test.ts. Read from the source; the scanner's own cases run on invented files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const WRITE = /scrollIntoView\??\.?\(|\.scrollTo\(|\.scrollBy\(|\.scroll\(|\.scrollTop\s*(\+|-)?=[^=]/
const CHAT = 'web/src/components/sessions/SessionChatHistory.tsx'
const HOLD = 'web/src/components/sessions/reader-anchor.ts'

type Role = 'hold' | 'older hold' | 'cause' | 'moves' | 'his input' | 'own box' | 'no write'

/** `file: the line as written (trimmed)` → what it is; `n`: how many times the file writes that very line (1 when left out). */
const WRITERS: Record<string, { role: Role; why: string; n?: number }> = {
  'web/src/components/actions/SessionActionStrip.tsx: box.scrollTop += moved;': { role: 'cause', why: 'the row above the chat came, went or changed height: the first row in sight is put back in that same call' },
  'web/src/components/actions/top-written.ts: parts.forEach((p, i) => { if (w.scrolls[i] !== over.scrolls[i]) p.scrollTop = w.scrolls[i]!; });': { role: 'own box', why: 'the blocks inside the card above the chat, as a level tried before left them, within one fit: never a box around the card' },
  'web/src/components/actions/SessionActionStrip.tsx: box.scrollTop = at - px;': { role: 'cause', why: 'the room that row left above the first row goes once he scrolled past it, by the px it had' },
  'web/src/utils/size-try.ts: for (const [box, top] of stood) if (box.scrollTop !== top) box.scrollTop = top;': { role: 'cause', why: 'a size tried beside the chat only to be read (the composer at one line, the card above at each room) had the browser bring the chat up: put back in that same call' },
  'web/src/components/sessions/earlier-rows-place.ts: if (dist !== null && scroller) scroller.scrollTop = scroller.scrollHeight - dist;': { role: 'his input', why: '"Show earlier" inside a folded block, pressed: its rows open above and the box keeps its distance from the end; the hold reads the place after (another writer moved the box)' },
  'web/src/components/sessions/DiffComparePicker.tsx: listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: \'nearest\' });': { role: 'own box', why: 'the compare picker\'s list' },
  'web/src/utils/self-move-back.ts: box.scrollTop += off;': { role: 'own box', why: 'Home\'s task list or the Org channel list, never the chat: the row he read put back once, after a load the page made by itself' },
  'web/src/components/sessions/DraftTaskMenu.tsx: if (over > 0) menu.scrollTop += Math.min(over, row.offsetHeight - 2);': { role: 'own box', why: 'the draft\'s task menu' },
  'web/src/components/sessions/DraftWhereColumns.tsx: boxRef.current?.querySelectorAll(\'.is-target\').forEach((e) => e.scrollIntoView({ block: \'nearest\' }));': { role: 'own box', why: 'the draft\'s where columns' },
  'web/src/components/sessions/DraftWhereMenu.tsx: useEffect(() => { listRef.current?.querySelector(\'.is-active\')?.scrollIntoView({ block: \'nearest\' }); }, [sel]);': { role: 'own box', why: 'the draft\'s where menu' },
  'web/src/components/sessions/DraftWhereMenu.tsx: useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [listKind, query, host]);': { role: 'own box', why: 'the draft\'s where menu' },
  'web/src/components/sessions/EngineSettingsPopover.tsx: rows.scrollTop += offsetNow - remembered.offset;': { role: 'own box', why: 'the engine settings popover\'s rows' },
  'web/src/components/sessions/EngineSettingsPopover.tsx: if (row) requestAnimationFrame(() => row.scrollIntoView({ block: \'nearest\' }));': { role: 'own box', why: 'the engine settings popover\'s rows' },
  'web/src/components/sessions/KebabGroup.tsx: if (open) bodyRef.current?.scrollIntoView?.({ block: \'nearest\' });': { role: 'own box', why: 'a group in the session header\'s menu' },
  'web/src/components/sessions/PassageCommentMarks.tsx: el.scrollTop = el.scrollHeight;': { role: 'own box', why: 'a comment editor\'s own text field' },
  'web/src/components/sessions/PermissionNoteBox.tsx: (document.activeElement?.closest(\'.permission-note\') ?? document.activeElement)?.scrollIntoView?.({ block: \'nearest\' });': { role: 'his input', why: 'he opened the note box of a permission ask: the whole box comes into view' },
  'web/src/components/sessions/PhoneTimelinePills.tsx: if (last && card && card.getBoundingClientRect().height > (containerRef.current?.clientHeight ?? 0) * 0.8) last.scrollIntoView({ block: \'end\', behavior: \'smooth\' });': { role: 'his input', why: 'a tap on the phone\'s pill: to the prompt card' },
  'web/src/components/sessions/PhoneTimelinePills.tsx: else card?.scrollIntoView({ block: \'center\', behavior: \'smooth\' });': { role: 'his input', why: 'a tap on the phone\'s pill: to the prompt card' },
  'web/src/components/sessions/PromptCards.tsx: cardRef.current?.scrollIntoView?.({ block: \'nearest\' });': { role: 'his input', why: 'his key picked a choice of a prompt card: the card comes into view' },
  'web/src/components/sessions/SessionChatHistory.tsx: el.scrollTop = el.scrollHeight;': { role: 'moves', n: 10, why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/components/sessions/SessionChatHistory.tsx: el.scrollTop = el.scrollHeight - dist;': { role: 'older hold', why: '"Load earlier turns" with the experiment chat_render_window_bound off: the distance from the end' },
  'web/src/components/sessions/SessionChatHistory.tsx: el.scrollTop = 0;': { role: 'his input', why: 'Home or Cmd+Up: to the window\'s first row, once it is drawn' },
  'web/src/components/sessions/SessionChatHistory.tsx: ?.scrollIntoView({ block: \'nearest\', inline: \'nearest\' });': { role: 'his input', why: 'the comment card he opened comes into view whole' },
  'web/src/components/sessions/SessionChatHistory.tsx: if (Math.abs(delta) >= 1) box.scrollTop += delta;': { role: 'cause', why: 'the passage he asked about stays where he selected it while the view switches (askHold; the hold reads nothing meanwhile: `reading`)' },
  'web/src/components/sessions/follow-growth.ts: el.scrollTop = sh;': { role: 'moves', why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/components/sessions/SessionChatHistory.tsx: el.scrollTop = landingTop(top);': { role: 'moves', why: 'the phone opens a session at the start of its latest turn' },
  'web/src/components/sessions/SessionChatHistory.tsx: containerRef.current.scrollTop = containerRef.current.scrollHeight;': { role: 'moves', why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/components/sessions/SessionChatHistory.tsx: if (gap <= shrinkOwed.current + 2) el.scrollTop = el.scrollHeight;': { role: 'moves', why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/components/sessions/SessionChatHistory.tsx: if (p.row?.isConnected) el.scrollTop += p.row.getBoundingClientRect().top - el.getBoundingClientRect().top - p.top;': { role: 'older hold', why: 'a window step\'s rows (experiment chat_render_window_bound off)' },
  'web/src/components/sessions/SessionChatHistory.tsx: else el.scrollTop = el.scrollHeight - p.dist;': { role: 'older hold', why: 'a window step\'s distance from the end (experiment chat_render_window_bound off)' },
  'web/src/components/sessions/SessionChatHistory.tsx: el.scrollTop = el.scrollHeight - p.dist;': { role: 'older hold', why: 'a window step\'s distance from the end, when none of its rows is drawn any more' },
  'web/src/components/sessions/SessionChatHistory.tsx: box.scrollTop += delta;': { role: 'older hold', why: 'a fold above the reader: the first row on screen' },
  'web/src/components/sessions/jump-landing.ts: box.scrollTo({ top: box.scrollTop + short(), behavior });': { role: 'moves', why: 'a jump to a message or a passage (the hold is told its target first, `at`), Back from one (it lets go of it, `at(null)`), and the passage of a comment card' },
  'web/src/components/sessions/jump-landing.ts: box.scrollTo({ top: box.scrollTop + by, behavior: \'instant\' });': { role: 'moves', why: 'the rest of a jump whose smooth scroll was cut short, until it stands there; the hold was told its target (`at`)' },
  'web/src/components/sessions/jump-landing.ts: box.scrollTo({ top: box.scrollTop, behavior: \'instant\' });': { role: 'moves', why: 'a jump ends its own smooth scroll where the box is, before it goes the rest of the way' },
  'web/src/components/sessions/jump-landing.ts: if (moving) box.scrollTo({ top: box.scrollTop, behavior: \'instant\' });': { role: 'his input', why: 'his act on the way: the smooth scroll stops where it is' },
  'web/src/components/sessions/SessionDiffView.tsx: cell.scrollIntoView({ block: \'center\' });': { role: 'own box', why: 'the diff view' },
  'web/src/components/sessions/SessionFileExplorer.tsx: if (row) tree.scrollTop += row.getBoundingClientRect().top - tree.getBoundingClientRect().top - anchor.top;': { role: 'own box', why: 'the file tree' },
  'web/src/components/sessions/SessionFileExplorer.tsx: else tree.scrollTop = anchor.scrollTop;': { role: 'own box', why: 'the file tree' },
  'web/src/components/sessions/SessionPathSelector.tsx: items[selectedIdx]?.scrollIntoView({ block: \'nearest\' });': { role: 'own box', why: 'the path selector\'s list' },
  'web/src/components/sessions/SessionServerList.tsx: listRef.current?.querySelector(\'[data-other]\')?.scrollIntoView?.({ block: \'nearest\' });': { role: 'own box', why: 'the server list' },
  'web/src/components/sessions/SessionTaskbar.tsx: el.scrollIntoView({ block: \'nearest\' });': { role: 'own box', why: 'the taskbar\'s menu' },
  'web/src/components/sessions/UserMessagesSummary.tsx: scrollRef.current.scrollTop = scrollRef.current.scrollHeight;': { role: 'own box', why: 'the summary of his messages: its own scroll area' },
  'web/src/components/sessions/fold-reader-hold.ts: if (delta !== null && Math.abs(delta) >= 1) box.scrollTop += delta;': { role: 'older hold', why: 'restoreReaderRow: the row a commit absorbed; its caller asks first' },
  'web/src/components/sessions/late-draw-hold.ts: el.scrollTop += by;': { role: 'older hold', why: 'the late draw hold: off while the experiment chat_reader_anchor is on' },
  'web/src/components/sessions/line-anchor.ts: if (Math.abs(delta) > 0.5) el.scrollTop += delta;': { role: 'cause', why: 'the box itself changed size: its top line is kept (useLineAnchor); the hold leaves a box that changed size to it' },
  'web/src/components/sessions/load-bottom-pin.ts: el.scrollTop = el.scrollHeight;': { role: 'moves', why: 'the chat\'s end while its first load settles, each frame until the reader touches the box (the load-window bottom pin)' },
  'web/src/components/sessions/opened-row-reveal.ts: el.scrollTop += by;': { role: 'his input', why: 'a row he opened is brought into view' },
  'web/src/components/sessions/phone-session-layer.tsx: scroller.scrollTo({ top: Math.max(1, top - 8) });': { role: 'his input', why: 'a tap on the phone bar\'s title: to the start of the latest turn' },
  'web/src/components/sessions/reader-anchor.ts: if (top === c.before) box.scrollTop = c.wrote;': { role: 'hold', why: 'a write WebKit took back, made again' },
  'web/src/components/sessions/reader-anchor.ts: if (chase && box.scrollTop === chase.before) box.scrollTop = chase.wrote;': { role: 'hold', why: 'a write WebKit took back, made again' },
  'web/src/components/sessions/reader-anchor.ts: box.scrollTop = top + shift.by;': { role: 'hold', why: 'the place put back' },
  'web/src/components/sessions/reader-anchor.ts: p.scrollTop = top;': { role: 'no write', n: 2, why: 'the place\'s own field, not the box' },
  'web/src/components/sessions/reader-row.ts: el.scrollTop += r.getBoundingClientRect().top - boxTop - (m.top - place.moved);': { role: 'older hold', why: 'putPlaceBack: a window step\'s rows; its caller asks first' },
  'web/src/components/sessions/reader-row.ts: el.scrollTop += place.row.getBoundingClientRect().top - boxTop - (place.top - place.moved);': { role: 'older hold', why: 'putPlaceBack: a window step\'s rows; its caller asks first' },
  'web/src/components/sessions/reading-place.ts: el.scrollTop = el.scrollHeight;': { role: 'moves', why: 'a kept place landing at the chat\'s end' },
  'web/src/components/sessions/reading-place.ts: if (Math.abs(off) > 0.5) el.scrollTop += off;': { role: 'moves', why: 'a kept place landing on the line the reader looked at: as on its row, below' },
  'web/src/components/sessions/reading-place.ts: if (Math.abs(delta) > 0.5) el.scrollTop += delta;': { role: 'moves', why: 'a kept place landing on its row: the hold reads nothing while it lands (`reading`), and the place when it is over (`landed`)' },
  'web/src/components/sessions/release-offscreen-layers.ts: if (Math.abs(box.scrollTop - target) > 0.5) box.scrollTop = target;': { role: 'cause', why: 'WebKit\'s layer release keeps the box where it is across its own frame; the hold brings its rows back before it measures' },
  'web/src/components/sessions/release-offscreen-layers.ts: box.scrollTop += moved;': { role: 'cause', why: 'WebKit\'s layer release keeps the box where it is across its own frame; the hold brings its rows back before it measures' },
  'web/src/components/sessions/useLineAnchor.ts: if (widthChanged && !selectionActive()) chase(() => { el.scrollTop = el.scrollHeight; isAtBottom.current = true; });': { role: 'moves', why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/components/sessions/useReadingPlace.ts: el.scrollTop += drift;': { role: 'moves', why: 'a kept place\'s landing hold: the hold reads nothing while it lands (`reading`), and the place when it is over (`landed`)' },
  'web/src/components/sessions/useWindowEnd.ts: if (el) { el.scrollTop = el.scrollHeight; ignoreScrollUntil.current = Date.now() + 100; }': { role: 'moves', why: 'a pass to the chat\'s end' },
  'web/src/components/common/PageFind.tsx: root.scrollTop = 0;': { role: 'his input', why: 'the page find on his keys: room made above the chat\'s first row for a match there' },
  'web/src/components/common/PageFind.tsx: root.scrollTop += dy;': { role: 'his input', why: 'the page find on his keys brings a match into the room, clear of what lies over the box (clearInset)' },
  'web/src/components/common/PageFind.tsx: room.root.scrollTop = Math.max(0, st - room.px);': { role: 'his input', why: 'the page find closed: the room it made above the first row is given back' },
  'web/src/components/common/PageFind.tsx: row.scrollIntoView({ block: jumpBlock(row, s.root as HTMLElement) });': { role: 'his input', why: 'the page find on his keys lands on a row whose words are not in its visible text (chat-room.ts jumpBlock)' },
  'web/src/hooks/scroll-jump.ts: el.scrollIntoView?.(how);': { role: 'his input', why: 'jumpTo: a scroll that is his own act, done for him (a card he sent, a card\'s reply opened), the keepers above told first' },
  'web/src/hooks/scroll-jump.ts: box.scrollTop += under > 0 ? under : -over;': { role: 'his input', why: 'jumpTo: the rest of the same jump, clear of the pinned rows the browser does not count, after the keeper was told' },
  'web/src/hooks/scroll-jump.ts: box.scrollTop += drift + edge() - stood;': { role: 'his input', why: 'keepAt: his press folded or opened something above what he reads, which stays where he sees it, the keepers told first' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = top;': { role: 'moves', why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place' },
  'web/src/hooks/useThreadLanding.ts: if (rec) el.scrollTop = rec.scrollTop;': { role: 'moves', why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - visibleTopOf(el);': { role: 'moves', why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place' },
  'web/src/hooks/useThreadLanding.ts: if (Math.abs(delta) > 0.5) el.scrollTop += delta;': { role: 'moves', why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = rec.scrollTop;': { role: 'moves', n: 2, why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = 0;': { role: 'moves', n: 3, why: 'a thread page\'s landing in the chat\'s stack: the page opens at its own place (a new page is taken to its top before its rows are in, and once more in its first frame if they moved it)' },
  'web/src/hooks/useThreadMapLayout.ts: el.scrollTop = el.scrollHeight;': { role: 'moves', why: 'the chat\'s end: the box follows it or is taken there (the arrow), and the hold reads nothing there (`reading`)' },
  'web/src/hooks/useThreadMapLayout.ts: if (Math.abs(after - before.top) >= 1) el.scrollTop += after - before.top;': { role: 'cause', why: 'the thread map\'s gutter changed width and every row was laid out again: the top row is kept' },
  'web/src/utils/cm-search.ts: view.dispatch({ effects: EditorView.scrollIntoView(v.ranges[v.active]!.from, { y: \'center\' }) });': { role: 'own box', why: 'a code editor\'s own find (CodeMirror)' },
  'web/src/utils/cm-search.ts: effects: [setActiveEffect.of(next), EditorView.scrollIntoView(v.ranges[next]!.from, { y: \'center\' })],': { role: 'own box', why: 'a code editor\'s own find (CodeMirror)' },
  'web/src/utils/cm-search.ts: view.dispatch({ effects: [setActiveEffect.of(k), EditorView.scrollIntoView(v.ranges[k]!.from, { y: \'center\' })] });': { role: 'own box', why: 'a code editor\'s own find (CodeMirror)' },
  'web/src/utils/cm-search.ts: view.dispatch({ effects: [setActiveEffect.of(i), EditorView.scrollIntoView(v.ranges[i]!.from, { y: \'center\' })] });': { role: 'own box', why: 'a code editor\'s own find (CodeMirror)' },
  'web/src/utils/dom-text-search.ts: this.win.scrollTo({ top: rect.top + this.win.scrollY - this.win.innerHeight / 2 });': { role: 'his input', why: 'the page find on his keys, the window only' },
  'web/src/utils/kept-element.ts: el.scrollTop = 0;': { role: 'moves', why: 'a kept box handed to another owner starts at its top, as a fresh one does' },
  'web/src/utils/page-find-geometry.ts: if (canY && dy) a.scrollTop += dy;': { role: 'his input', why: 'the page find on his keys brings a match into view' },
  'web/src/utils/page-find-geometry.ts: window.scrollBy(0, rect.top + rect.height / 2 - window.innerHeight / 2);': { role: 'his input', why: 'the page find on his keys, the window only' },
  'web/src/utils/selection-guard.ts: el.scrollTop += delta;': { role: 'cause', why: 'his selection stays where it is while the rows change (the hold reads nothing meanwhile: `reading`)' },
  'web/src/utils/unsaved-work.ts: el.scrollIntoView?.({ block: \'center\' });': { role: 'his input', why: 'Go there on unsaved work: a composer' },
}

/** The older holds, by file: closed. A new hold of the reader's place is not added here. */
const OLDER_HOLDS: Record<string, number> = {
  [CHAT]: 5,
  'web/src/components/sessions/fold-reader-hold.ts': 1,
  'web/src/components/sessions/late-draw-hold.ts': 1,
  'web/src/components/sessions/reader-row.ts': 2,
}
/** The holds of another cause, by file: closed as well. A hold of what grows late is never one of these. */
const CAUSES: Record<string, number> = {
  'web/src/utils/size-try.ts': 1,
  'web/src/components/actions/SessionActionStrip.tsx': 2,
  [CHAT]: 1,
  'web/src/components/sessions/line-anchor.ts': 1,
  'web/src/components/sessions/release-offscreen-layers.ts': 2,
  'web/src/hooks/useThreadMapLayout.ts': 1,
  'web/src/utils/selection-guard.ts': 1,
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

/** Every .ts and .tsx file under `dir`, at any depth. */
function under(src: Source, dir: string): string[] {
  return src.list(dir).flatMap((f) => (/\.(ts|tsx)$/.test(f) ? [`${dir}/${f}`] : /\./.test(f) ? [] : under(src, `${dir}/${f}`)))
}

/**
 * The files scanned: the sessions folder less its threads files, every other file of web/src that
 * names the chat box (`session-history`: the page find, a notes chat), and every shared hook or
 * helper they reach at any depth, with what puts back the card above the chat (`top-written.ts`).
 */
function scanned(src: Source = disk): string[] {
  const dir = 'web/src/components/sessions'
  const threads = (f: string) => path.posix.dirname(f) === dir && /thread/i.test(path.posix.basename(f))
  const sessions = src.list(dir).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => `${dir}/${f}`).filter((f) => !threads(f)).sort()
  const named = under(src, 'web/src').filter((f) => !sessions.includes(f) && !threads(f) && src.read(f).includes('session-history')).sort()
  const own = [...sessions, ...named]
  const seen = new Set(own)
  const shared: string[] = []
  for (let todo = [...own]; todo.length;) {
    const f = todo.pop()!
    for (const m of src.read(f).matchAll(IMPORT)) {
      const hit = resolved(src, f, m[1]!)
      if (!hit || seen.has(hit) || !/^web\/src\/(hooks\/|utils\/|components\/actions\/top-written\.ts$)/.test(hit)) continue
      seen.add(hit)
      shared.push(hit)
      todo.push(hit)
    }
  }
  return [...own, ...shared.sort()]
}

const comment = (line: string) => line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')

/** Every line writing a scroll position, as `file: trimmed line` with its line number, comments left out. */
function writes(src: Source = disk): { site: string; file: string; at: number }[] {
  const out: { site: string; file: string; at: number }[] = []
  for (const f of scanned(src)) {
    src.read(f).split('\n').forEach((raw, at) => {
      const line = raw.trim()
      if (!comment(line) && WRITE.test(line)) out.push({ site: `${f}: ${line}`, file: f, at })
    })
  }
  return out
}

const unlisted = (src: Source = disk) => writes(src).filter((w) => !WRITERS[w.site]).map((w) => w.site)
const withRole = (role: Role) => writes().filter((w) => WRITERS[w.site]?.role === role)

describe('every scroll write in a session chat\'s code', () => {
  it('is listed with what it is', () => {
    expect(unlisted(), 'a new scroll write in the chat\'s code: list it in WRITERS with its role and why. If it keeps the reader\'s place across something that grows late, it is not needed: the reader anchor sees every row and the box (reader-anchor.ts), and holds the line read').toEqual([])
  })

  it('lists no write that is gone from the source, and each line as many times as the file writes it', () => {
    const seen = new Map<string, number>()
    for (const w of writes()) seen.set(w.site, (seen.get(w.site) ?? 0) + 1)
    expect(Object.keys(WRITERS).filter((k) => !seen.has(k))).toEqual([])
    const off = Object.entries(WRITERS).filter(([site, w]) => seen.get(site) !== (w.n ?? 1)).map(([site, w]) => `${site} (listed ${w.n ?? 1}, written ${seen.get(site)})`)
    expect(off, 'a line written once more (or once less) than listed: a second copy of a listed write is a new write. Say what it is and set its n').toEqual([])
  })

  it('the one hold writes in reader-anchor.ts and nowhere else', () => {
    const files = new Set(withRole('hold').map((w) => w.file))
    expect([...files]).toEqual([HOLD])
  })

  it('the older holds and the holds of another cause are closed lists: no new hold of the reader\'s place is added', () => {
    const count = (role: Role) => {
      const by: Record<string, number> = {}
      for (const w of withRole(role)) by[w.file] = (by[w.file] ?? 0) + 1
      return by
    }
    const why = 'a new hold of the reader\'s place: the reader anchor is the one hold for what grows late (reader-anchor.ts). Make the growth something it sees (a row or the box changes size), never a hold of its own'
    expect(count('older hold'), why).toEqual(OLDER_HOLDS)
    expect(count('cause'), `${why}. A hold of a cause that is no late growth needs its reason reviewed, then its count here`).toEqual(CAUSES)
  })

  it('each older hold asks the one hold first, or is off while it is on', () => {
    const chat = disk.read(CHAT).split('\n')
    // The ask guards the write: the nearest line of code above it that names `readerAnchor.put(` is
    // an `if` whose block holds the write (`... && !readerAnchor.put()) {`), or an early return
    // (`if (readerAnchor.put(true)) return;`) the write stands after, in the same function.
    const guarded = (lines: string[], at: number): string | null => {
      for (let i = at; i >= Math.max(0, at - 14); i--) {
        const line = lines[i]!.trim()
        if (comment(line) || !/readerAnchor\.put\(/.test(line)) continue
        const block = /^if \(.*!readerAnchor\.put\((true)?\)\) \{$/.test(line)
        const leaves = /^if \(readerAnchor\.put\((true)?\)\) return;$/.test(line)
        if (!block && !leaves) return `the line that names readerAnchor.put is no guard: ${line}`
        // From the guard to the write the braces never close the guard's block (or, after an early return, its function).
        let depth = 0
        for (let k = block ? i : i + 1; k <= at; k++) {
          const code = comment(lines[k]!.trim()) ? '' : lines[k]!
          for (const ch of k === at ? code.slice(0, code.search(WRITE) < 0 ? code.length : code.search(WRITE)) : code) {
            if (ch === '{') depth++
            else if (ch === '}' && --depth < (block ? 1 : 0)) return `the write stands outside the guard at line ${i + 1}`
          }
        }
        return null
      }
      return 'no readerAnchor.put above it'
    }
    for (const w of withRole('older hold').filter((x) => x.file === CHAT)) expect(guarded(chat, w.at), w.site).toBeNull()
    // The helpers that write for them are called from the chat only, each call under such an ask.
    const helpers = ['restoreReaderRow', 'putPlaceBack']
    for (const f of scanned()) {
      const lines = disk.read(f).split('\n')
      lines.forEach((raw, at) => {
        const line = raw.trim()
        if (comment(line)) return
        for (const h of helpers) {
          if (!new RegExp(`\\b${h}\\(`).test(line) || /^export function /.test(line)) continue
          expect(f, `${h} called outside the chat: ${f}:${at + 1}`).toBe(CHAT)
          const call = lines.map((l, k) => (k === at ? l.replace(new RegExp(`\\b${h}\\(`), 'x.scrollTop = (') : l))
          expect(guarded(call, at), `${h} at ${f}:${at + 1}`).toBeNull()
        }
      })
    }
    // The late draw hold stands down while the one hold is on.
    const late = chat.find((l) => l.includes('useLateDrawHold('))
    expect(late).toBeDefined()
    expect(late).toMatch(/\(\) => !readerAnchorOn &&/)
    // The guard's own cases: a write beside the ask, one after the guard's block, and an ask in a comment.
    const lines = (code: string) => code.split('\n')
    expect(guarded(lines('if (delta >= 1 && !readerAnchor.put()) {\n  box.scrollTop += delta;\n}'), 1)).toBeNull()
    expect(guarded(lines('if (readerAnchor.put(true)) return;\nif (far) { warn(); }\nel.scrollTop = el.scrollHeight - dist;'), 2)).toBeNull()
    expect(guarded(lines('readerAnchor.put();\nbox.scrollTop += delta;'), 1)).toMatch(/no guard/)
    expect(guarded(lines('if (!readerAnchor.put()) {\n  note();\n}\nbox.scrollTop += delta;'), 3)).toMatch(/outside the guard/)
    expect(guarded(lines('// readerAnchor.put() first\nbox.scrollTop += delta;'), 1)).toMatch(/no readerAnchor.put/)
  })

  // 2026-12-20, Chromium, the heavy Home: the exit of full screen while an older page came in. The
  // window's restore put its row back, untold, while the line anchor was still putting the reader's
  // line back; that chase took the write for another writer's and let go: the line stood 20 px off
  // (tests/web/line-anchor-told-hold.test.ts).
  it('each older hold in the chat tells the line anchor what it moved the box by', () => {
    const chat = disk.read(CHAT).split('\n')
    const OPENS = 'toldAsHeld(lineAnchor, '
    // The write stands inside a call of toldAsHeld(lineAnchor, ...): the nearest such call above it
    // (or on its line) is not closed before the write.
    const told = (lines: string[], at: number, col: number): string | null => {
      for (let i = at; i >= Math.max(0, at - 14); i--) {
        const raw = lines[i]!
        if (comment(raw.trim())) continue
        const from = i === at ? raw.slice(0, col).lastIndexOf(OPENS) : raw.lastIndexOf(OPENS)
        if (from < 0) continue
        let depth = 0
        for (let k = i; k <= at; k++) {
          const code = comment(lines[k]!.trim()) ? '' : lines[k]!
          const end = k === at ? col : code.length
          for (let x = k === i ? from + OPENS.indexOf('(') : 0; x < end; x++) {
            if (code[x] === '(') depth++
            else if (code[x] === ')' && --depth < 1) return `the write stands after the toldAsHeld call at line ${i + 1}`
          }
        }
        return null
      }
      return 'no toldAsHeld(lineAnchor, ...) around it'
    }
    for (const w of withRole('older hold').filter((x) => x.file === CHAT)) {
      expect(told(chat, w.at, chat[w.at]!.search(WRITE)), w.site).toBeNull()
    }
    for (const h of ['restoreReaderRow', 'putPlaceBack']) {
      chat.forEach((raw, at) => {
        const col = raw.search(new RegExp(`\\b${h}\\(`))
        if (col < 0 || comment(raw.trim())) return
        expect(told(chat, at, col), `${h} at ${CHAT}:${at + 1}`).toBeNull()
      })
    }
    // An older hold in a file of its own, wired here: its callback, which hears what it scrolled the
    // box by, tells the line anchor. Every such file is listed; a new one fails until it is.
    const WIRED: Record<string, RegExp> = {
      'web/src/components/sessions/late-draw-hold.ts': /useLateDrawHold\([\s\S]*?\(by\) => \{([\s\S]*?)\n {2}\}\);/,
    }
    const elsewhere = [...new Set(withRole('older hold').map((w) => w.file).filter((f) => f !== CHAT && f !== 'web/src/components/sessions/reader-row.ts' && f !== 'web/src/components/sessions/fold-reader-hold.ts'))]
    expect(elsewhere.sort(), 'an older hold in a file of its own: list how the chat tells the line anchor what it scrolled').toEqual(Object.keys(WIRED).sort())
    const chatText = chat.join('\n')
    for (const [file, call] of Object.entries(WIRED)) expect(call.exec(chatText)?.[1], `${file}: its callback in the chat`).toMatch(/\blineAnchor\.held\(by\);/)
    // The guard's own cases: a write inside the call, one on the call's line, one after the call, none.
    const lines = (code: string) => code.split('\n')
    expect(told(lines('toldAsHeld(lineAnchor, el, () => {\n  el.scrollTop = 1;\n});'), 1, 2)).toBeNull()
    const oneLine = 'toldAsHeld(lineAnchor, box, () => restoreReaderRow(box, hold));'
    expect(told(lines(oneLine), 0, oneLine.indexOf('restoreReaderRow'))).toBeNull()
    expect(told(lines('toldAsHeld(lineAnchor, el, () => {});\nel.scrollTop = 1;'), 1, 0)).toMatch(/after the toldAsHeld call/)
    expect(told(lines('if (x) {\n  el.scrollTop = 1;\n}'), 1, 2)).toMatch(/no toldAsHeld/)
  })

  // The hold's place is alive from a window step's take to its commit (a transition, with other
  // commits between): what lands late meanwhile is put back, and the step asks `put` with a place
  // read before its rows opened. A `reading` that says no while a step holds a place undoes both.
  it('the one hold reads on while a window step holds its own place', () => {
    const chat = disk.read(CHAT)
    const reading = /const readerAnchor = useReaderAnchor\(\{[\s\S]*?reading: \(\) => ([\s\S]*?),\n\s*onPut:/.exec(chat)?.[1]
    expect(reading).toBeDefined()
    expect(reading).not.toMatch(/stepPlace/)
  })

  it('the one hold settles after every older hold and every hold of another cause in the chat', () => {
    const chat = disk.read(CHAT).split('\n')
    const settle = chat.findIndex((l) => l.trim() === 'useLayoutEffect(() => { readerAnchor.settle(); });')
    expect(settle).toBeGreaterThan(0)
    const after = writes().filter((w) => w.file === CHAT && w.at > settle && ['older hold', 'cause'].includes(WRITERS[w.site]?.role ?? '')).map((w) => w.site)
    expect(after, 'a hold declared after the reader anchor\'s settle: its layout effect would run after the place was put back').toEqual([])
  })

  // A thread's card over the chat's top can leave a room smaller than a reply. A jump that centers such
  // a reply in the box puts its first lines behind the card, so the target is placed by the room.
  it('a jump puts its target in the room the chat shows rows in, never in the middle of the box by itself', () => {
    /** A box of its own, or a target that lands by a rule of its own. */
    const OWN: Record<string, string> = {
      'web/src/components/sessions/PhoneTimelinePills.tsx': 'the phone\'s prompt card: a tall one lands at its end, where its buttons are',
      'web/src/components/sessions/SessionDiffView.tsx': 'a cell of the diff view: its own box',
      'web/src/utils/unsaved-work.ts': 'a composer with unsaved work: no chat row',
      'web/src/utils/page-find-geometry.ts': 'the page find: in a session chat its own reveal clears what lies over the box (PageFind.tsx, clearInset)',
      'web/src/components/common/PageFind.tsx': 'the page find\'s reveal of a match, a few words tall, between the room\'s edges it clears itself (clearInset)',
    }
    const CENTRES = /block:\s*['"`]center['"`]|\.height \/ 2\) - \(/
    const files = [...scanned(), 'web/src/components/sessions/chat-thread-card-foot.tsx']
    const centred = files.filter((f) => disk.read(f).split('\n').some((raw) => !comment(raw.trim()) && CENTRES.test(raw)))
    expect(centred.filter((f) => !OWN[f]), 'a scroll that centres its target in the chat box by itself: a target taller than the room starts behind the card over the box\'s top. Ask chat-room.ts: jumpBlock for scrollIntoView, roomMiddleShift for a passage').toEqual([])
    expect(Object.keys(OWN).filter((f) => !centred.includes(f)), 'an entry with no centring left').toEqual([])
    // The chat's own jumps ask it, all through their one owner.
    expect(disk.read(CHAT)).not.toMatch(/roomMiddleShift/)
    const jump = disk.read('web/src/components/sessions/jump-landing.ts')
    expect(jump).toMatch(/jumpBlock\(row, box\) === 'start' \? r\.top - room\.top : roomMiddleShift\(r, room\)/)
    expect(jump).toMatch(/roomMiddleShift\(rect, chatRoom\(box\)\)/)
    expect(disk.read('web/src/components/sessions/chat-thread-card-foot.tsx')).toMatch(/jumpTo\(to, \{ block: jumpBlock\(to\) \}\);/)
    expect(disk.read('web/src/components/common/PageFind.tsx')).toMatch(/row\.scrollIntoView\(\{ block: jumpBlock\(row, s\.root as HTMLElement\) \}\);/)
  })

  it('a role\'s reason is written for every entry', () => {
    expect(Object.entries(WRITERS).filter(([, w]) => w.why.trim().length < 8).map(([site]) => site)).toEqual([])
  })
})

describe('the scanner itself, on invented files', () => {
  const invented = (files: Record<string, string>): Source => ({
    read: (f) => files[f] ?? '',
    exists: (f) => f in files,
    list: (d) => Object.keys(files).filter((f) => path.posix.dirname(f) === d).map((f) => path.posix.basename(f)),
  })

  it('finds a new hold in the chat\'s folder, and a writer two imports away; a threads file is the other guard\'s', () => {
    const src = invented({
      'web/src/components/sessions/GardenRows.tsx': "import { water } from '@/hooks/use-water';\nbed.scrollTop += grown;",
      'web/src/components/sessions/ThreadHedge.tsx': 'hedge.scrollTop = 0;',
      'web/src/hooks/use-water.ts': "import { soak } from '../utils/soak';",
      'web/src/utils/soak.ts': "row.scrollIntoView({ block: 'nearest' });",
    })
    expect(unlisted(src)).toEqual(['web/src/components/sessions/GardenRows.tsx: bed.scrollTop += grown;', "web/src/utils/soak.ts: row.scrollIntoView({ block: 'nearest' });"])
  })

  it('reads no comment as a write', () => {
    const src = invented({ 'web/src/components/sessions/SeedTray.ts': '// tray.scrollTop = 0;\n * tray.scrollTop = 0;\nconst top = tray.scrollTop === 0;' })
    expect(unlisted(src)).toEqual([])
  })
})
