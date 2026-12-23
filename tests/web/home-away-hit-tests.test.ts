/**
 * Hidden Home and the reads that ask what is at a point, or what is in the window (2026-12-11).
 *
 * Hidden Home is moved far up and left of the window at its own size (web/src/utils/home-away.ts),
 * so a point inside one of its boxes is outside the window. document.elementFromPoint there (and
 * elementsFromPoint, caretRangeFromPoint, caretPositionFromPoint) returns nothing, and an
 * IntersectionObserver of the window sees none of it. Under the old hide (visibility: hidden and a
 * height-0 clip) the same point hit the page shown instead, and the observer saw nothing then either.
 * A read made while Home is away that needs what lies at a point of a Home box gets null. A growth
 * step's held place, measured again on a scroll while Home was away, lost its row that way and put
 * the reader 16 rows off on the way back (home-hidden-keeps-place.spec.ts, WebKit).
 *
 * So every file Home loads (pages/MainPage.tsx and what it imports, lazily too) that hit-tests a
 * point, or watches what is in the window, is listed here with why hidden Home does not mislead it.
 * A new one fails here until it is placed. A read that compares a box with the window's size by hand
 * (getBoundingClientRect against innerHeight) has no one shape to find: hidden Home's boxes read as
 * out of the window there, above and left of it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { reached, WEB } from './web-import-graph'

/** The point a pointer is at, or a press was made at: nothing of hidden Home is in the window, so no
 *  such point is in it (as under visibility: hidden, which took it out of hit testing). */
const POINTER = 'at the pointer, or where a press was made: no such point is in hidden Home'

/** Files under Home that hit-test a point, and why hidden Home does not mislead each. */
const POINT_READS: Record<string, string> = {
  'components/board/kanban/KanbanLanes.tsx': `the lane under a drag, ${POINTER}`,
  'components/board/kanban/useHoverAnchor.ts': `the card under a held pointer, ${POINTER}`,
  'components/common/ContextMenu.tsx': 'what lies below an open menu\'s holder on a scroll of its pane: a holder in hidden Home has nothing in the window below it, so the menu closes (its `under` is null), as an away menu should',
  'components/common/FileThreadLayer.tsx': `the block a pointer hovers in a file, ${POINTER}`,
  'components/common/corner-stack.tsx': 'inSight asks shown() first, which leaves hidden Home out (insideAwayHome)',
  'components/controls/press-keeps-target.ts': `the element drawn again under a press, ${POINTER}`,
  'components/org/leave-glide.ts': 'a point of the element\'s box clamped to the window: a box of hidden Home leaves no room there, so it returns null before any hit test',
  // pointerBelow moved here from leave-motion.ts (that file kept under 500 lines): the same read.
  'components/org/leave-motion-parts.ts': `what he reads as a card leaves (readAt), and whether the pointer rests on a card below (pointerBelow), ${POINTER}`,
  'components/org/useThreadsHold.ts': `the card under the pointer, ${POINTER}`,
  'components/sessions/QuotePinPopover.tsx': `the text under a press on a quote mark, ${POINTER}`,
  'components/sessions/reader-row.ts': 'placeUnderTop, the row under a chat box\'s top edge (chat_render_window_bound off): read for a growth step\'s place and again on each scroll while that place is held. While Home is away the edge is out of the window and no row is found, so it must not be read then (home-hidden-keeps-place.spec.ts, WebKit, 2026-12-11; the chat history holds the fix)',
  'components/tasks/TodoPanel.tsx': `the zone or head under a drag, ${POINTER}`,
  'components/tasks/useInlineTitleEdit.ts': `the caret at the click that starts an edit, ${POINTER}`,
  'hooks/useMoreBelow.ts': 'footHeld, whether a row kept at the foot of a cut list stands on the pane\'s foot: asked only with solidFoot, which only a list a pane cuts sets (useCutListFade with cut, the Org page\'s rail above its chat, never under Home: Home\'s Threads pass no cut and watch no box)',
  'hooks/usePanelKeyRouter.ts': `which panel a key goes to, by the pointer's last place, ${POINTER}`,
  'utils/dom-text-search.ts': `wordAtPoint, the word under a double click in a file or a diff, ${POINTER}`,
  'utils/reading-place.ts': 'readPlace, the reader\'s place in a chat box: recorded only while its page shows (useReadingPlace asks the page signal), and read on a view switch or as the reading pane opens, his presses on Home shown',
  'utils/thread-mark-hit.ts': `the thread mark under the pointer or a click, ${POINTER}`,
  'utils/truncation-peek.ts': `what a still pointer is on after a scroll, ${POINTER}`,
}

/** Files under Home that watch what is in the window, and why hidden Home does not mislead each. */
const WINDOW_WATCHERS: Record<string, string> = {
  'components/common/PdfPreview.tsx': 'a page in view of its own scroll box (the observer\'s root), which moves with Home: as on show, and nothing scrolls it while Home is away',
  'components/org/cards-soon.tsx': 'a stand-in on screen draws ahead of its turn: none is on screen while Home is away, the rest still draw in their order a few a frame, and once Home shows the observer reports the ones in view',
  'components/org/keys-below.ts': 'an answer counts as read to its end, for "Acknowledge n replies", only while its first and last line are in its list and in the window: none while Home is away, and once Home shows the observer reports the ones in view (keys-below-home-away.test.ts)',
  'components/org/thread-seen-write.ts': 'an answer counts as read only while on screen: none while Home is away (hidden-home-away.spec.ts)',
  'components/org/useThreadCompact.ts': 'a record Walnut combined by itself is held back while its card is in the window and taken once the card is out of it, so nothing changes under his eyes (threads_compact): a card of hidden Home is out of the window, so the record is taken while Home is away, where he sees no change, and the card is drawn combined once Home shows',
  'components/org/useThreadSweep.ts': 'the end of the card that has the sweep\'s focus counts as seen only while on screen (Enter acknowledges a long card only after it): never seen while Home is away, where he reads nothing, and once Home shows the observer reports an end in view',
  'components/sessions/SessionBrowserCard.tsx': 'a live browser view runs while in view: it stops while Home is away, as under the old clip',
  'components/sessions/SessionBrowserReplay.tsx': 'a filmstrip frame in view asks for its thumbnail: none asks while Home is away, as under the old clip',
  'components/settings/settings-pane-context.tsx': 'a pane\'s header in view of the pane itself (the observer\'s root), which moves with Home: as on show',
  'utils/session-open-latency.ts': 'a probe of whether an opened chat is on screen: off screen while Home is away is the answer it wants',
}

const HIT = /\b(?:elementFromPoint|elementsFromPoint|caretRangeFromPoint|caretPositionFromPoint)\s*\(/
const OBSERVER = /\bnew\s+IntersectionObserver\s*\(/
/** A file's code, its comments out. */
const code = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

describe('hidden Home and what is at a point or in the window', () => {
  const underHome = reached('pages/MainPage.tsx')

  it('every file under Home that hit-tests a point is listed with why hidden Home does not mislead it', () => {
    const found = underHome.filter((f) => HIT.test(code(f))).sort()
    expect(found, 'a hit test under Home: a point in hidden Home is outside the window and hits nothing. Say why this one never needs it (or ask insideAwayHome or the page signal), then list it').toEqual(Object.keys(POINT_READS).sort())
  })

  it('every file under Home that watches what is in the window is listed with why', () => {
    const found = underHome.filter((f) => OBSERVER.test(code(f))).sort()
    expect(found, 'an IntersectionObserver under Home: nothing of hidden Home is in the window. Say why that is right for this one, then list it').toEqual(Object.keys(WINDOW_WATCHERS).sort())
  })
})
