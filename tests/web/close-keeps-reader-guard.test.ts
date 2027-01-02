/**
 * Guard: a thread card's close keeps what he reads where it is (experiment threads_close_motion;
 * web/src/components/org/leave-motion-run.ts closeUp, leave-motion-parts.ts readsBelow,
 * leave-scroll.ts). 2026-12-05, a recording: the close held the scroll keeper down and pinned the
 * scroll, so after the hold the rows below glided up by the whole card (885 px) and the card under his
 * pointer left the view. 2026-12-06 review: a second close's scroll write dragged the first close's
 * fading copy 479 px, and a guard on `leave-*.ts` alone let `+=`, `++` and `.scroll({...})` through.
 *
 * The class, read from the source (comments left out):
 *  - every write of a scroll in web/src/components/org (every file, every form: `=`, `+=`, `-=`, `++`,
 *    `--`, `.scroll(`, `.scrollTo(`, `.scrollBy(`, `scrollIntoView(`, an object's `scrollTop:`) is listed
 *    in WRITES with why; a new one fails until it is listed. The close motion has one, writeScroll in
 *    leave-scroll.ts, which moves every copy placed in the box by what the scroll moved; it is called by
 *    closeUp, takeFraction and leave-grow.ts (a card above the one he reads growing while a close holds the box);
 *  - closeUp asks readsBelow once, and only closeUp does: when he reads below the card, the scroll
 *    takes the gap (never past its top, nor past the list's end once it left) through writeScroll, and the rows above glide down; else, or
 *    with a copy of another close among the rows above, the rows below glide up as before;
 *  - every glide starts where its row is drawn (spots read before a running glide is stopped).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const DIR = path.join(ROOT, 'web/src/components/org')
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const files = fs.readdirSync(DIR).filter((f) => /\.tsx?$/.test(f)).sort()
const read = (f: string) => strip(fs.readFileSync(path.join(DIR, f), 'utf8'))

/** Every form that writes a box's scroll; reads (`=== 0`, `- to`, `x = b.scrollTop`) never match. */
const WRITE = /\bscroll(?:Top|Left)\s*(?:[-+*/]?=(?!=)|\+\+|--)|(?:\+\+|--)\s*[\w.]*\.scroll(?:Top|Left)\b|\.scroll(?:To|By)?\(|scrollIntoView(?:IfNeeded)?\(|(?<![.\w])scroll(?:Top|Left)\s*:/

/** `file: the line as written (trimmed)` → why it writes the scroll. */
const WRITES: Record<string, string> = {
  'OneCardView.tsx: if (row && box && row.getBoundingClientRect().bottom > view.bottom - (belowRef.current ? 0 : 36)) el.scrollTop = Math.max(0, box.getBoundingClientRect().top - view.top - over);': 'the Card view\'s middle, a box of its own with one thing in it: a whole thread that asks him comes at its question, as his press brings it',
  'OneCardView.tsx: body.scrollBy(0, !of && !fits && by < 8 ? Math.max(80, view.height - 160) : by);': 'the Card view\'s middle, a box of its own with one thing in it: his press on Choices below, or on a number of an option out of sight, brings the options in sight',
  'OneCardView.tsx: if (body && !of && below === \'More\') body.scrollBy(0, Math.max(80, room.current - 48));': 'the same box: his press on More below brings the next page of a long answer, as Space does',
  'OneCardView.tsx: if (words && low > -12) el.scrollTop += low + 24;': 'the same box: a card with words he began there comes at them',
  'OneCardView.tsx: el.scrollTop = 0;': 'the Card view\'s middle, a box of its own with one thing in it: each comes at its start as his press brings it, and no list of cards is in it',
  'OneCardView.tsx: if (always || at.top > view.bottom - 80 || at.bottom < top + 40) body.scrollBy({ top: at.top - top - 12, behavior: atOnce || matchMedia(\'(prefers-reduced-motion: reduce)\').matches ? \'auto\' : \'smooth\' });':
    'the same box: after his press on a part of a whole card, the next part that waits for him is brought in sight, and his press on Unread above brings the beginning of that answer',
  'OneCardView.tsx: if (more > 8) { brings(); actedAt.current = -Infinity; body.scrollBy(0, Math.min(more + 8, body.clientHeight - 72)); return; }': 'the same box: his Enter on an answer whose end is below brings that in sight, as Space does',
  'leave-scroll.ts: if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(b); b.scrollTop = to; }':
    'writeScroll, the close motion\'s one write: closeUp\'s (the scroll where it stood, or less by the gap when he reads below the card) and takeFraction\'s (a kept close\'s part of a pixel); every copy placed in the box moved back by it',
  'OrgNodeDetail.tsx: if (teamShown && el && saved?.key === row.key && saved.top) el.scrollTop = saved.top;':
    'a node\'s teams come back scrolled where he left them (org-place.ts), once as they mount',
  'thread-news.tsx: box.scrollTop = 0;':
    'his press on the Time view\'s dot: the top is where he asked to go',
  'thread-cards-tree.tsx: if (Math.abs(box.scrollTop - to) >= 0.5) { markProgrammaticScroll(box); box.scrollTop = to; }':
    'List and Tree share one box and each keeps its place: the view he comes back to by the switch takes the place saved when he left it, as the list\'s distance from the box\'s top (thread-cards-tree-model.ts restoredTop), the box\'s keeper told; never while a close holds a placed copy in the box, and never for a view he came to for a card',
  'OrgChannelList.tsx: if (top && (row === \'none\' || row === \'gone\')) el.scrollTop = top;':
    'the channel list comes back scrolled where he left it (org-place.ts), once its rows are in: again while they come in parts, never after he moved it',
  'OrgNewDirector.tsx: useEffect(() => { if (editing) { setProject(first); input.current?.focus(); form.current?.scrollIntoView({ block: \'nearest\' }); } }, [editing, first]);':
    'his click on New: the form he opened comes into view',
  'thread-reply-card.tsx: useEffect(() => { setWhole(false); if (fold.ref.current) fold.ref.current.scrollTop = 0; }, [text, setWhole, fold.ref]);':
    'a folded description\'s own box starts at its top when its words change (not the list\'s box)',
  'thread-reply-card.tsx: words.scrollTop = 0;':
    'his click folding a description back: its own box to its top (not the list\'s box)',
  'thread-reply-card.tsx: if (box.scrollTop > 0) { box.scrollTop = Math.max(0, box.scrollTop + words.getBoundingClientRect().top - box.getBoundingClientRect().top); return; }':
    'the same click, in the block inside the card above a chat that he read it in: to its first line (never past .top-thread-list, so not the list\'s box)',
  'OrgTaskRail.tsx: if (el && bodyRef.current) bodyRef.current.scrollTop += el.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top;':
    'his click on a count in the task rail\'s header: its section to the top of the rail',
  'threads-search-place.ts: if (Math.abs(to - scroller.scrollTop) >= 0.5) { markProgrammaticScroll(scroller); scroller.scrollTop = to; }':
    'restorePlace, the Threads view search ending (cleared or closed): each card back at its y on screen, once, marked as the page\'s own (no close is running then)',
  'thread-list-bar-model.ts: if (short > 0) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop -= short; }':
    'keepTabFocusBelowBar: a control his Tab key focused under the bar row kept at the list\'s top comes out from under it, at his own key; no close moves it',
  'thread-card-boxes-sight.ts: ground.scrollTop = to;':
    'the boxes\' own box of the card above a chat brings its newest answer to its top, once per card, page or answer, never after his own scroll (not the list\'s box)',
}

describe('a close keeps what he reads where it is', () => {
  it('the pattern finds every form of a write and no read', () => {
    for (const w of ['b.scrollTop = x', 'b.scrollTop += 5', 'b.scrollTop -= x', 'el.scrollTop++', '++el.scrollTop', 'el.scrollLeft--', 'b.scroll({ top: 3 })', 'b.scrollTo(0, 1)', 'b.scrollBy(0, 1)', 'el.scrollIntoView()', 'el.scrollIntoViewIfNeeded()', 'Object.assign(b, { scrollTop: 1 })']) expect(w, w).toMatch(WRITE)
    for (const r of ['const st = b.scrollTop', 'if (b.scrollTop === 0) return', 'Math.abs(b.scrollTop - to)', 'b.scrollTop <= 0', 'b.scrollTop >= max', 'el.scrollHeight - el.clientHeight', 'onScroll()', 'scrollBoxOf(root)', 'fill(b, at ? b.scrollTop : 0)']) expect(r, r).not.toMatch(WRITE)
  })

  it('every scroll write of web/src/components/org is listed', () => {
    const found = files.flatMap((f) => read(f).split('\n').filter((l) => WRITE.test(l)).map((l) => `${f}: ${l.trim()}`))
    expect(found.filter((k) => !(k in WRITES)), 'a new scroll write: list it in WRITES with why (a close that moves the scroll goes through writeScroll)').toEqual([])
    expect(Object.keys(WRITES).filter((k) => !found.includes(k)), 'a listed write no longer in the source').toEqual([])
  })

  it('the close motion writes the scroll only through writeScroll, which keeps every copy placed in the box', () => {
    const scroll = read('leave-scroll.ts')
    expect(scroll).toMatch(/const moved = b\.scrollTop - from;[\s\S]*?querySelectorAll<HTMLElement>\(`\[\$\{PLACED_ATTR\}\]`\)[\s\S]*?if \(scrollBoxOf\(c\) === b\) c\.style\.top = `\$\{parseFloat\(c\.style\.top\) \+ moved\}px`;/)
    const callers = files.flatMap((f) => (read(f).match(/\bwriteScroll\(/g) ?? []).map(() => f))
    // leave-grow.ts: a card above the one he reads that grows while a close holds the box (2026-12-08).
    // leave-scroll.ts holdShrunkLine: a moved card's copy shrunk to its line in a box no keeper holds,
    // its line kept in view once (2026-12-12, round 17 finding B).
    expect(callers.sort(), 'closeUp, takeFraction and holdShrunkLine beside it, and the growth a close takes while it holds the box').toEqual(['leave-grow.ts', 'leave-motion-run.ts', 'leave-scroll.ts', 'leave-scroll.ts', 'leave-scroll.ts'])
    expect(read('leave-motion-run.ts')).toContain("if (!surface) { out.style.zIndex = String(z); out.setAttribute(PLACED_ATTR, ''); }")
  })

  it('closeUp asks readsBelow, and the scroll takes the gap only when it can', () => {
    const run = read('leave-motion-run.ts')
    const body = run.slice(run.indexOf('export function closeUp('), run.indexOf('\nexport function settle('))
    expect(body).toContain('const reads = !surface && !!b && followers.length > 0 && readsBelow(out, root, b);')
    // A copy of another close in its hold among the rows above: they wait where they are drawn until its
    // cover, so the scroll still takes the gap (2026-12-06 review: the reader glided up 480 px when the
    // lower card went first); only what cannot wait falls back to the rows below gliding up.
    expect(body).toContain('const waitAbove = reads ? holdAbove(above, g.plan?.coverMs ?? 0) : null;')
    expect(body).toContain('const keep = waitAbove !== null;')
    expect(body).toContain('wait: keep && i < above.length ? Math.max(delayMs, waitAbove!) : delayMs')
    expect(run).toMatch(/function holdAbove\([\s\S]*?if \(motionMode\(\) !== 'full'\) return null;[\s\S]*?if \(c\.hasAttribute\(PLACED_ATTR\) \|\| typeof clock !== 'number' \|\| clock >= coverMs\) return null;/)
    expect(body).toContain('const movers = keep ? [...above, ...followers] : followers;')
    expect(body).toMatch(/const above = reads \? followersOf\(out, b!, \{ top: b!\.getBoundingClientRect\(\)\.top - gap, bottom: window\.innerHeight \}, true\) : \[\];/)
    expect(body).toMatch(/const before = spotsOf\(movers\);\s*for \(const f of movers\) stopSlide\(f\);/)
    expect(body).toContain('const take = shift >= 0.5 && st0 - shift >= 0 ? st0 - shift : st0;')
    // With the rows above coming down, the scroll never stays past the list's true end: the room it would
    // need left the view blank (2026-12-11, r15 at 390 px; the stay-look guard's blank-list check).
    expect(body).toContain('const to = keep ? Math.min(take, Math.max(0, b.scrollHeight - b.clientHeight - room.px)) : take;')
    expect(body).toContain('writeScroll(b, to, st0);')
    expect(body, 'the copy is kept by writeScroll with every other copy, never by a line of its own').not.toMatch(/out\.style\.top\s*=/)
    expect(body).toContain('const moves = movers.map((f, i) => ({ el: f, glide: glideOf(f, before[i]!), wait:')
    const callers = files.flatMap((f) => (read(f).match(/\breadsBelow\(/g) ?? []).map(() => f))
    expect(callers.sort()).toEqual(['leave-motion-parts.ts', 'leave-motion-run.ts'])
  })

  it('what he reads is the row under his resting pointer, else a focus he reads by; with none, a card whose top is above the view', () => {
    const parts = read('leave-motion-parts.ts')
    expect(parts).toMatch(/export function readAt\(root: HTMLElement\): Element \| null \{[\s\S]*?if \(p && !p\.touch && windowHis\(\)\)[\s\S]*?hovered\(hit\)[\s\S]*?focusReads\(a\)/)
    expect(parts).toMatch(/export function readsBelow\([\s\S]*?DOCUMENT_POSITION_FOLLOWING\);\s*return el\.getBoundingClientRect\(\)\.top < box\.getBoundingClientRect\(\)\.top - 0\.5;/)
  })
})
