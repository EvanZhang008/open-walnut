/**
 * A scroll that is his own act is never undone by the list's hold (2026-12-09, measured on the live
 * build: a search hit's card aligned 35,000 px down the Threads list was put back where the row under
 * his still pointer had been, then glided down over 49 s).
 *
 * Every write of a scroll position in the Threads list's code (web/src/components/org, the sessions
 * files about threads) and in the keeper itself is listed here with what it is: a scroll done for him
 * goes through jumpTo (web/src/hooks/scroll-jump.ts), which tells the keeper first; the keepers' own
 * writes; and writes to a box of its own, not the list. A new write fails here until it is listed: a
 * new focus-like writer must call jumpTo, or say why its box is not the list. Read from the source.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { jumpEndsAt, stepJump } from '../../web/src/hooks/scroll-anchor'

const ROOT = process.cwd()
const WRITE = /scrollIntoView\??\.?\(|\.scrollTo\(|\.scrollBy\(|\.scroll\(|\.scrollTop\s*(\+|-)?=[^=]/

type Role = 'keeper' | 'own box' | 'down only'

/** `file: the line as written (trimmed)` → what it is. Every line that calls jumpTo is a jump and needs no entry. */
const WRITERS: Record<string, { role: Role; why: string }> = {
  'web/src/hooks/useScrollAnchor.ts: box.scrollTop = to;': { role: 'keeper', why: 'the reading hold itself (write)' },
  'web/src/hooks/scroll-jump.ts: el.scrollIntoView?.(how);': { role: 'keeper', why: 'jumpTo: the jump, after the keeper was told' },
  'web/src/components/org/leave-scroll.ts: if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(); b.scrollTop = to; }': { role: 'keeper', why: 'the close motion\'s own writes; it holds the box (SCROLL_STAY_ATTR) and tells the keeper (SCROLL_REPICK_EVENT, SCROLL_PUTBACK_EVENT)' },
  'web/src/components/org/thread-card-boxes-sight.ts: ground.scrollTop = to;': { role: 'own box', why: 'the compact card\'s block of boxes above a chat: its own window' },
  'web/src/components/org/use-reveal.ts: if (shown) ref.current?.scrollIntoView?.({ block: \'nearest\' });': { role: 'own box', why: 'an error in the router settings, not in a Threads list' },
  'web/src/components/org/OrgChannelList.tsx: if (top) el.scrollTop = top;': { role: 'own box', why: 'the channel list\'s saved place' },
  'web/src/components/org/OrgNewDirector.tsx: useEffect(() => { if (editing) { setProject(first); input.current?.focus(); form.current?.scrollIntoView({ block: \'nearest\' }); } }, [editing, first]);': { role: 'own box', why: 'the Org page\'s new lead form' },
  'web/src/components/org/OrgNodeDetail.tsx: if (teamShown && el && saved?.key === row.key && saved.top) el.scrollTop = saved.top;': { role: 'own box', why: 'a node\'s team list, its saved place' },
  'web/src/components/org/OrgTaskRail.tsx: if (el && bodyRef.current) bodyRef.current.scrollTop += el.getBoundingClientRect().top - bodyRef.current.getBoundingClientRect().top;': { role: 'own box', why: 'the task rail' },
  'web/src/components/org/thread-reply-card.tsx: useEffect(() => { setWhole(false); if (fold.ref.current) fold.ref.current.scrollTop = 0; }, [text, setWhole, fold.ref]);': { role: 'own box', why: 'a reply\'s folded box inside a card' },
  'web/src/components/org/thread-reply-card.tsx: if (fold.whole && fold.ref.current) fold.ref.current.scrollTop = 0;': { role: 'own box', why: 'a reply\'s folded box inside a card' },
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
  'web/src/hooks/useOverlayLayer.ts: stops[next].scrollIntoView?.({ block: \'nearest\' });': { role: 'own box', why: 'Tab inside a menu or dialog layer: its own box' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = top;': { role: 'own box', why: 'a chat timeline\'s stack page (the compact card\'s boxes above a chat)' },
  'web/src/hooks/useThreadLanding.ts: if (rec) el.scrollTop = rec.scrollTop;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - visibleTopOf(el);': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: if (Math.abs(delta) > 0.5) el.scrollTop += delta;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = rec.scrollTop;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/hooks/useThreadLanding.ts: el.scrollTop = 0;': { role: 'own box', why: 'a chat timeline\'s stack page' },
  'web/src/utils/chat-row-jump.ts: row.scrollIntoView({ behavior: \'smooth\', block: \'center\' });': { role: 'own box', why: 'a row of a session\'s chat (Show in chat), outside the Threads list' },
  'web/src/utils/open-at-newest.ts: el.scrollTop = el.scrollHeight;': { role: 'own box', why: 'a conversation with its own scroll area, at its end' },
  'web/src/utils/open-at-newest.ts: box.scrollTop += need;': { role: 'down only', why: 'a card\'s conversation opened inline: only ever down, which the keeper never reads as the engine\'s pull (enginePull, endClamp), and its glide owes no scroll since the mark; it stops on his own input (keepAtNewest)' },
}

/**
 * The files scanned: the Threads list's code (web/src/components/org), the sessions files about
 * threads, and every shared hook or helper they import (`@/hooks/...`, `@/utils/...`), read from
 * their imports: a helper that scrolls for the list is in the class too.
 */
function scanned(): string[] {
  const org = fs.readdirSync(path.join(ROOT, 'web/src/components/org')).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => `web/src/components/org/${f}`)
  const sessions = fs.readdirSync(path.join(ROOT, 'web/src/components/sessions')).filter((f) => /thread/i.test(f) && /\.(ts|tsx)$/.test(f)).map((f) => `web/src/components/sessions/${f}`)
  const own = [...org, ...sessions]
  const shared = new Set<string>()
  for (const f of own) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/from '@\/((?:hooks|utils)\/[\w-]+)'/g)) {
      const hit = ['.ts', '.tsx'].map((x) => `web/src/${m[1]}${x}`).find((x) => fs.existsSync(path.join(ROOT, x)))
      if (hit) shared.add(hit)
    }
  }
  return [...own, ...[...shared].sort()]
}

/** Every line writing a scroll position, as `file: trimmed line`, comments left out. */
function writes(): { site: string; jump: boolean }[] {
  const out: { site: string; jump: boolean }[] = []
  for (const f of scanned()) {
    for (const raw of fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')) {
      const line = raw.trim()
      if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
      if (WRITE.test(line) || /\bjumpTo\(/.test(line)) out.push({ site: `${f}: ${line}`, jump: /\bjumpTo\(/.test(line) && !line.startsWith('export function') })
    }
  }
  return out
}

describe('every scroll write in the Threads list\'s code', () => {
  it('is a jump through jumpTo, a keeper\'s own write, or a write to a box of its own (listed)', () => {
    const unlisted = writes().filter((w) => !w.jump && !w.site.includes('export function jumpTo') && !WRITERS[w.site]).map((w) => w.site)
    expect(unlisted, 'a new scroll write: if it scrolls for him (a focus, a link, an open), call jumpTo; else list it in WRITERS with why').toEqual([])
  })

  it('lists no write that is gone from the source', () => {
    const seen = new Set(writes().map((w) => w.site))
    expect(Object.keys(WRITERS).filter((k) => !seen.has(k))).toEqual([])
  })

  it('the focus by id, a group he opens, a card he sent and a conversation opened at his message scroll through jumpTo', () => {
    const jumps = writes().filter((w) => w.jump).map((w) => w.site.split(':')[0])
    expect(new Set(jumps)).toEqual(new Set(['web/src/components/org/thread-focus.ts', 'web/src/components/org/OrgThreadsByState.tsx', 'web/src/components/sessions/ThreadsOnlyView.tsx', 'web/src/utils/open-at-newest.ts']))
  })

  it('jumpTo tells the keeper before it scrolls, unless the scroll moves nothing', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/hooks/scroll-jump.ts'), 'utf8')
    expect(src).toMatch(/const told = !jumpStays\(el, how\);\s*if \(told\) el\.dispatchEvent\(new Event\(SCROLL_JUMP_EVENT, \{ bubbles: true \}\)\);\s*el\.scrollIntoView\?\.\(how\);/)
    const hook = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useScrollAnchor.ts'), 'utf8')
    expect(hook).toMatch(/box\.addEventListener\(SCROLL_JUMP_EVENT, onJump\)/)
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
