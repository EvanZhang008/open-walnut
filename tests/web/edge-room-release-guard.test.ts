/**
 * Room added at an edge of a box goes once its reason is gone (2026-12-05, Threads only: the scroll
 * keeper's room at the top, made to hold a card in its place, stayed 318 px tall for good after the
 * card left Pending triage at a reply's end, the pointer resting over the room itself).
 *
 * Every write in web/src that adds room at a box's edge (an inline padding-top or padding-bottom, or
 * a room of useScrollAnchor's edgeRoom) is listed here with what lets it go, and every way it is let
 * go is listed too. A new write fails here until it is listed: an adder names the releases it relies
 * on, each of them a listed release; a release that is no longer in the source fails as well. Read
 * from the source, so a new member of the class is found wherever it is written.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const SRC = path.join(ROOT, 'web/src')

type Site = { role: 'adds'; releasedBy: string[]; why: string } | { role: 'lets go'; id: string; why: string } | { role: 'mechanism'; why: string }

/** `file: the line as written (trimmed)` → what it is. */
const SITES: Record<string, Site> = {
  // The scroll keeper (web/src/hooks/useScrollAnchor.ts): its rooms are edgeRoom's, set to 0 to go.
  'web/src/hooks/scroll-anchor-rows.ts: box.style[side] = px > 0 ? `${was.px + px}px` : was.inline;': { role: 'mechanism', why: 'edgeRoom itself: every room below writes through it, 0 puts the box\'s own padding back' },
  'web/src/hooks/useScrollAnchor.ts: room.top.set(box, step.slack);': { role: 'adds', releasedBy: ['anchor-leave', 'anchor-stop', 'anchor-jump'], why: 'room at the top for the row he reads (or its stand-in), with something of the rows where he is, when what stood above it got shorter than the box can scroll up; the same write with standInStep (nothing of the rows where he is) sets it to 0' },
  // roomFor, from the keep of a box with `reading` (a held row past the true end, none at the very top:
  // roomBelow) and from putBackHeld (a row put back while another keeper holds the box: what it pulled).
  'web/src/hooks/useScrollAnchor.ts: room.bottom.set(box, px);': { role: 'adds', releasedBy: ['anchor-trim', 'anchor-stop', 'anchor-jump'], why: 'roomFor: room at the bottom for a held row past the true end, or for what a put-back pulled' },
  'web/src/hooks/useScrollAnchor.ts: room.bottom.set(box, more);': { role: 'adds', releasedBy: ['anchor-trim', 'anchor-stop', 'anchor-jump'], why: 'roomFor: what the range still lacks under a list shorter than its box (moreRoom)' },
  'web/src/hooks/useScrollAnchor.ts: if (letIn && room.top.px > 0) room.top.set(box, roomAfterLetIn(room.top.px, went));': { role: 'lets go', id: 'anchor-let-in', why: 'a row let in above the held one at the very top takes the room first (roomAfterLetIn): it only shrinks, by how far the held row went down' },
  'web/src/hooks/useScrollAnchor.ts: room.top.set(box, 0);': { role: 'lets go', id: 'anchor-leave', why: 'presence: he left the box (readCard null): the rows glide to their place; room that news made in his sight waits till he has scrolled past it (roomStays)' },
  'web/src/hooks/useScrollAnchor.ts: room.top.set(box, Math.max(0, room.top.px - went));': { role: 'lets go', id: 'anchor-wheel', why: 'roomTakesWheel: his wheel down with no scroll left for it takes the room news made, by as much as he wheels' },
  'web/src/hooks/useScrollAnchor.ts: if (room.bottom.px > 0) room.bottom.set(box, Math.min(room.bottom.px, roomBelow(box.scrollTop, endOf(box))));': { role: 'lets go', id: 'anchor-trim', why: 'trimBelow: shrinks to what the scroll still stands in (his scroll up, his leaving, any keep with nothing held), none at the very top' },
  'web/src/hooks/useScrollAnchor.ts: room.bottom.set(box, 0);': { role: 'lets go', id: 'anchor-stop', why: 'the box let go (unmounted, another box): both rooms go' },
  'web/src/hooks/useScrollAnchor.ts: room.top.set(box, 0); room.bottom.set(box, 0);': { role: 'lets go', id: 'anchor-jump', why: 'his own jump (SCROLL_JUMP_EVENT): the hold the rooms were made for goes, both rooms with it, the scroll taking the room at the top out so nothing on screen moves' },
  // A Threads list's room under a card that left (web/src/components/org/leave-motion*.ts).
  'web/src/components/org/leave-motion-run.ts: if (b) { holdBox(b); g.box = b; room.set(root, was + pad); }': { role: 'adds', releasedBy: ['motion-same-frame', 'motion-trim', 'motion-stop'], why: 'room enough that no scroll clamps while the copy leaves the flow' },
  'web/src/components/org/leave-motion-run.ts: room.set(root, Math.max(was, roomBelow(to, b.scrollHeight - b.clientHeight - room.px)));': { role: 'lets go', id: 'motion-same-frame', why: 'in the same frame: only the room the scroll stands in stays (none at the very top)' },
  'web/src/components/org/leave-motion.ts: room.set(root, Math.min(room.px, roomBelow(b.scrollTop, b.scrollHeight - b.clientHeight - room.px)));': { role: 'lets go', id: 'motion-trim', why: 'trimRoom: his own scroll takes it back' },
  'web/src/components/org/leave-motion.ts: room.set(root, 0);': { role: 'lets go', id: 'motion-stop', why: 'the list\'s motion stops (unmount)' },
  // A fold's room past the end (web/src/hooks/useFoldAnchor.ts).
  'web/src/hooks/useFoldAnchor.ts: scroller.style.paddingBottom = `${endRoom.base + px}px`;': { role: 'adds', releasedBy: ['fold-drain'], why: 'room past the end so a folded row stays where it was clicked' },
  'web/src/hooks/useFoldAnchor.ts: scroller.style.paddingBottom = endRoom.inline;': { role: 'lets go', id: 'fold-drain', why: 'setEndRoom(0): drained by his scroll to what is on screen, and on unmount' },
  // A resized pane's room while it is dragged (web/src/hooks/useResizableHeight.ts).
  'web/src/hooks/useResizableHeight.ts: lock.el.style.paddingBottom = `${lock.basePad + shrink}px`;': { role: 'adds', releasedBy: ['resize-ease', 'resize-end', 'resize-cleanup', 'resize-cancel'], why: 'padding that keeps the scroll from clamping while the pane shrinks under a drag' },
  'web/src/hooks/useResizableHeight.ts: el.style.paddingBottom = `${basePad + extra}px`;': { role: 'lets go', id: 'resize-ease', why: 'the drag ended: eased out over a few frames' },
  "web/src/hooks/useResizableHeight.ts: el.style.paddingBottom = '';": { role: 'lets go', id: 'resize-end', why: 'the ease ended, or was cleaned up' },
  "web/src/hooks/useResizableHeight.ts: settleCleanup.current = () => { el.style.paddingBottom = ''; };": { role: 'lets go', id: 'resize-cleanup', why: 'an unmount in the middle of the ease' },
  "web/src/hooks/useResizableHeight.ts: lock.el.style.paddingBottom = '';": { role: 'lets go', id: 'resize-cancel', why: 'a cancelled drag drops it at once' },
  // The page find's room above a chat's first row (web/src/components/common/PageFind.tsx).
  'web/src/components/common/PageFind.tsx: root.style.paddingTop = `${base + need}px`;': { role: 'adds', releasedBy: ['find-back'], why: 'room above the first row so a match there clears the find bar' },
  'web/src/components/common/PageFind.tsx: room.root.style.paddingTop = room.inline;': { role: 'lets go', id: 'find-back', why: 'giveRoomBack: the find closes or moves on' },
}

const WRITE = /\broom(?:\.top|\.bottom)?\.set\(|\.style\.(?:paddingTop|paddingBottom)\s*=[^=]|\.style\[side\]\s*=[^=]|setProperty\(\s*['"]padding-(?:top|bottom)/

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** Every write of edge room in web/src, as `file: line`, with where it is. */
function sites(): Array<{ key: string; at: string }> {
  return sourceFiles(SRC).flatMap((file) => {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (WRITE.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*') ? [{ key: `${rel}: ${line.trim()}`, at: `${rel}:${i + 1}` }] : []))
  })
}

describe('room at an edge of a box', () => {
  const found = sites()

  it('every write of it is listed, with what it is', () => {
    const unlisted = found.filter((s) => !(s.key in SITES)).map((s) => `${s.at}  ${s.key.slice(s.key.indexOf(': ') + 2)}`)
    expect(unlisted, 'a new write of room at an edge: list it in SITES (an adder with the releases it relies on, or a release)').toEqual([])
  })

  it('every listed write is still in the source', () => {
    const keys = new Set(found.map((s) => s.key))
    expect(Object.keys(SITES).filter((k) => !keys.has(k))).toEqual([])
  })

  it('every adder names releases, each of them a listed release', () => {
    const releases = new Set(Object.values(SITES).flatMap((s) => (s.role === 'lets go' ? [s.id] : [])))
    for (const [key, s] of Object.entries(SITES)) {
      if (s.role !== 'adds') continue
      expect(s.releasedBy.length, `${key}: no release`).toBeGreaterThan(0)
      for (const r of s.releasedBy) expect(releases.has(r), `${key}: release ${r} is not listed`).toBe(true)
    }
  })

  // The scroll keeper's room at the top goes once no one reads there: his leaving, or the list drawn
  // away from under a still pointer (2026-12-05), asked at every pick; and it goes by a glide.
  it('the keeper\'s room at the top is only made with something of the rows where he is, let go at every pick that finds none, and the rows glide', () => {
    const hook = fs.readFileSync(path.join(SRC, 'hooks/useScrollAnchor.ts'), 'utf8')
    expect(hook).toContain('if (readingRef.current) presence(box, reading !== null);')
    expect(hook).toMatch(/const was = rowsTop\(box\);\s*room\.top\.set\(box, 0\);[\s\S]{0,120}glideDue\.current \+= was - now/)
    // Room at the top is only ever made with something of the rows where he is; else the row is held
    // by the scroll alone (standInStep: the room goes), and the rows glide up. Room that news made, still in
    // his sight, stays till he has scrolled past it (keptStep, roomStays): the glide moved the lines he read.
    expect(hook).toContain('const own = held.read && (onRowRef.current?.() ?? true);')
    expect(hook).toContain('const wants = own ? slackStep(room.top.px, raw) : held.read ? (roomStays(box) ? keptStep : standInStep)(room.top.px, raw) : { slack: room.top.px, scrollTop: raw };')
    expect(hook.match(/slackStep\(/g)).toHaveLength(1)
    expect(hook).toContain('stillRef.current && !!partsRef.current && !roomIsHis.current && room.top.px > Math.max(0, box.scrollTop);')
    // A list too short to scroll past that room: it goes as he leaves the page, by either way out, with no glide.
    expect(hook).toContain('if (!roomStays(box) || room.top.px <= box.scrollHeight - box.clientHeight) return;')
    expect(hook.match(/roomGoesUnseen\(box\)/g)).toHaveLength(2)
    // Every keep reads the rows at rest (one read of the row list for the whole look), and a glide due starts after the row is picked.
    expect(hook).toMatch(/atRest\(glides\.current, \(\) => inOneLook\(\(\) => keepAt\(box, from, his\)\)\);[\s\S]{0,200}glides\.current = glideOn\(glides\.current, box, shift\)/)
    // A new glide starts where the rows are drawn: one still playing carries its offset into it.
    const glide = fs.readFileSync(path.join(SRC, 'hooks/room-glide.ts'), 'utf8')
    expect(glide).toMatch(/export function glideOn\([^)]*\): Animation\[\] \{\s*const from = shift \+ glideLeft\(glides\);\s*endGlides\(glides\);\s*return glideRows\(box, from\);/)
    expect(hook.match(/glideRows\(|glideOn\(/g), 'the keeper starts glides only through glideOn').toEqual(['glideOn('])
    // A Threads list makes room only with something of its rows where he is (somethingUnder).
    const read = fs.readFileSync(path.join(SRC, 'components/org/useThreadsHold.ts'), 'utf8')
    expect(read).toContain('threadRowKey, () => somethingUnder(rootRef.current, pointer.current, document, hit.current), stable, THREAD_CARD_PARTS, topFree, stable ? THREAD_GROUP_HEADS : undefined, () => viewOf(rootRef.current!));')
  })
})
