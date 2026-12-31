/**
 * Guard: what reads a chat passage's rects asks first whether WebKit's layer release has its row out.
 *
 * On Mac desktop WebKit (the Mac app, Safari) the layer release (components/sessions/
 * release-offscreen-layers.ts) takes the content of chat rows far off the view out of the layout for
 * a frame or more (seen 0.3 to 2.9 s on a loaded test box): the row keeps its height and place, and
 * every rect of the text inside it reads empty. The review column's measure (hooks/useReviewSidebar.ts)
 * read the passages then, took each one in a row out as gone and dropped its card; folded, the bar
 * went with the last card, which gave the text its width back and started another release pass over
 * the same rows. The bar came and went every pass, and a click on it never landed (2026-12-21,
 * session-thread-review-sidebar.spec.ts :982 failed 2 of 3 WebKit runs). The same empty read put an
 * open thread card at the top of the view (hooks/useThreadCardPlace.ts), and made a landing or a jump
 * take a passage for gone (hooks/useThreadLanding.ts, SessionChatHistory.tsx).
 *
 * A measure that keeps a place keeps what it had while the row is out (utils/layer-release-mark.ts
 * passageOut) and reads again when it is back; a one-time move brings the row back first
 * (release-offscreen-layers.ts passageRectBack).
 *
 * The class, in web/src: a file that uses a DOM Range (the type, createRange, getRangeAt, a mark's
 * `.range`, useThreadMarks) and reads rects (getClientRects, getBoundingClientRect, textRectsOf). Each
 * is listed in READERS: it asks (passageOut, insideLayerRelease, passageRectBack, endLayerRelease), or
 * says why an empty read there does no harm. A new one fails here until it is judged; a listed asker
 * that stops asking fails too.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../web/src');
const read = (f: string) => fs.readFileSync(path.join(WEB, f), 'utf8');

function sourceFiles(dir = WEB, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') sourceFiles(p, out); }
    else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'));
  }
  return out;
}

const USES_RANGE = /\bRange\b|createRange\(|getRangeAt\(|\.range\b|caretRangeFromPoint|useThreadMarks\(/;
const READS_RECTS = /\.(getClientRects|getBoundingClientRect)\(|\btextRectsOf\b/;
const ASKS = /\b(passageOut|insideLayerRelease|passageRectBack|endLayerRelease|layerReleaseOut)\(/;

type Why =
  /** Reads a chat passage, and asks first: a measure keeps what it had, a move brings the row back. */
  | 'asks if its row is out'
  /** Reads only what is on screen or under the pointer: a row out lies more than 200 px off the view. */
  | 'on screen only'
  /** Reads the reader's selection or focus: the release never takes a row that holds either (keepsRowAsIs). */
  | "the reader's selection"
  /** Reads a chat passage; an empty read writes nothing that outlives the frames its row is out. */
  | 'harmless while out'
  /** Reads ranges outside a session history's rows (a file, a note, the Org list, the composer, a header). */
  | 'not a chat row'
  /** Its `Range` is not a DOM Range. */
  | 'no DOM range';

const READERS: Record<string, { why: Why; note: string }> = {
  'hooks/useReviewSidebar.ts': { why: 'asks if its row is out', note: 'the review column\'s anchors keep their tops while a row is out (2026-12-21: the folded bar came and went)' },
  'hooks/useThreadCardPlace.ts': { why: 'asks if its row is out', note: 'an open thread card stays where it was while its passage\'s row is out (read as no passage, it went to the top of the view)' },
  'hooks/useThreadLanding.ts': { why: 'asks if its row is out', note: 'a landing brings the row back before it reads the passage (read empty, the passage counted as gone)' },
  'components/sessions/SessionChatHistory.tsx': { why: 'asks if its row is out', note: 'a pin jump and a card opening bring the row back before they read the passage (read empty, the jump fell back to the row)' },
  'components/sessions/release-offscreen-layers.ts': { why: 'asks if its row is out', note: 'the release itself: passageRectBack, and its own rows\' edges' },
  'utils/code-block-actions.ts': { why: 'asks if its row is out', note: 'a code block\'s short and fit marks' },
  'utils/page-find.ts': { why: 'asks if its row is out', note: 'find treats a row out as shown and does not recount for it' },
  'components/sessions/line-anchor.ts': { why: 'on screen only', note: 'the first line the box shows; useLineAnchor ends a release before it reads' },
  'components/sessions/PassageCommentMarks.tsx': { why: 'on screen only', note: 'markers only for passages inside the visible box, read again on every scroll and resize' },
  'components/sessions/QuotePinPopover.tsx': { why: 'on screen only', note: 'a click on a painted passage' },
  'hooks/useQuotePinPaint.ts': { why: 'on screen only', note: 'isPainting, on the click path only' },
  'utils/thread-mark-hit.ts': { why: 'on screen only', note: 'a hit test at the pointer' },
  'components/sessions/useHeldPassage.ts': { why: 'on screen only', note: 'the quote pill lets go once its words leave the scroller (rangeVisibleIn)' },
  'utils/truncation-peek-find.ts': { why: 'on screen only', note: 'the row a pointer is on' },
  'components/org/news-seat.ts': { why: 'harmless while out', note: 'the place of the key "1 new" in the head of a thread card: a head out of the layout seats nothing, and its size is watched (thread-light-news.tsx useSeat), so it is read again as the row is back' },
  'hooks/useThreadMarks.ts': { why: 'harmless while out', note: 'the live answer bars: a row out is off the view, and its bars are drawn again on the next scroll, resize or derive' },
  'utils/thread-live-lines.ts': { why: 'harmless while out', note: 'textRectsOf, for useThreadMarks\'s live bars (above)' },
  'components/sessions/QuotePinSelectionBar.tsx': { why: "the reader's selection", note: 'the pin pill at the selection' },
  'components/common/SelectionAskPill.tsx': { why: "the reader's selection", note: 'the ask pill at the selection' },
  'hooks/useHiddenHome.ts': { why: "the reader's selection", note: 'the selection kept while Home hides' },
  'utils/selection-echo.ts': { why: "the reader's selection", note: 'whether a press lands on the selection' },
  'utils/selection-guard.ts': { why: "the reader's selection", note: 'a live selection in an auto-scrolling surface' },
  'utils/selection-quote.ts': { why: "the reader's selection", note: 'whether the selected passage is in view' },
  'components/sessions/SessionDiffView.tsx': { why: 'not a chat row', note: 'the Changed tab\'s diff' },
  'components/common/FileContentView.tsx': { why: 'not a chat row', note: 'the file viewer' },
  'components/common/FileThreadLayer.tsx': { why: 'not a chat row', note: 'a file card\'s passage in the file viewer' },
  'utils/file-thread.ts': { why: 'not a chat row', note: 'a file\'s passages' },
  'utils/reading-line-dom.ts': { why: 'not a chat row', note: 'a file view\'s reading line' },
  'utils/reading-place.ts': { why: 'not a chat row', note: 'a file view\'s reading place' },
  'components/common/doc-comments-dom.ts': { why: 'not a chat row', note: 'a document\'s comments' },
  'components/common/DocCommentsLayer.tsx': { why: 'not a chat row', note: 'a document\'s comments' },
  'utils/dom-text-search.ts': { why: 'not a chat row', note: 'find inside a file view or a frame' },
  'utils/page-find-geometry.ts': { why: 'not a chat row', note: 'a find match\'s place; page-find.ts asks for the chat' },
  'components/common/HeaderFit.tsx': { why: 'not a chat row', note: 'a header\'s title' },
  'components/notes/NotesBubbleMenu.tsx': { why: 'not a chat row', note: 'the notes editor' },
  'components/org/ThreadPlaces.tsx': { why: 'not a chat row', note: 'the letter at the middle of the Threads list, which stays where it is as the column of places comes or goes' },
  'components/org/WatchedCard.tsx': { why: 'not a chat row', note: 'the lines of the card open over the Threads list; one not drawn is not seen yet' },
  'components/org/threads-found-marks.ts': { why: 'not a chat row', note: 'the Org list\'s found cards' },
  'components/sessions/SheetWidthEdges.tsx': { why: 'no DOM range', note: 'its own Range type, the sheet\'s width' },
};

describe('a chat passage read while its row is out of the layout', () => {
  const found = sourceFiles().filter((f) => { const t = read(f); return USES_RANGE.test(t) && READS_RECTS.test(t); }).sort();

  it('every file that uses a Range and reads rects is judged, and the list names no other', () => {
    expect(found, 'a file that uses a DOM Range and reads rects changed. A new one: before reading a chat passage, ask whether its row is out (utils/layer-release-mark.ts passageOut: keep what you had; release-offscreen-layers.ts passageRectBack for a one-time move), or list it in READERS with why an empty read does no harm. One gone: take it out').toEqual(Object.keys(READERS).sort());
  });

  it('a file listed as asking asks', () => {
    for (const [file, r] of Object.entries(READERS)) {
      if (r.why !== 'asks if its row is out') continue;
      expect(ASKS.test(read(file)), `${file}: listed as asking whether a passage's row is out, but it no longer asks`).toBe(true);
    }
  });
});
