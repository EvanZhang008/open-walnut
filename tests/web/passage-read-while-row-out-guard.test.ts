/**
 * Guard: what reads a thread mark's passage asks first whether WebKit's layer release has its row out.
 *
 * On Mac desktop WebKit (the Mac app, Safari) the layer release (components/sessions/
 * release-offscreen-layers.ts) takes the content of chat rows far off the view out of the layout for
 * a frame or more: the row keeps its height and place, and every rect of the text inside it reads
 * empty. The review column's measure (hooks/useReviewSidebar.ts) read the passages then, took each one
 * in a row out as gone and dropped its card; folded, the bar went with the last card, which gave the
 * text its width back and started another release pass over the same rows. The bar came and went
 * every pass, and a click on it never landed (2026-12-21, session-thread-review-sidebar.spec.ts :982
 * failed 2 of 3 WebKit runs). It now keeps a passage whose row is out where it was
 * (utils/review-sidebar.ts passageAnchors) and reads it again once the row is back.
 *
 * The class, in web/src: a file that takes the derived marks (names the `ThreadMark` type, or wires
 * `onDerived`) and reads layout. Each is listed in READERS: it asks insideLayerRelease
 * (utils/layer-release-mark.ts) before it reads a passage, or says why an empty read there does no
 * harm. A new one fails here until it is judged; a listed asker that stops asking fails too.
 * The observers that watch an element inside a row are chat-row-observers-out-guard.test.ts's.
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

/** Takes the derived marks: names their type, or wires the callback that hands them out. */
const TAKES_MARKS = /\bThreadMark\b|\bonDerived\b/;
const READS_LAYOUT = /\.(getClientRects|getBoundingClientRect)\(/;
const ASKS = /\binsideLayerRelease\(/;

type Why =
  /** Reads a passage's rects, and asks insideLayerRelease first: a passage whose row is out keeps what it had. */
  | 'asks if its row is out'
  /** Reads a passage's rects; an empty read there writes nothing that outlives the frames the row is out. */
  | 'harmless while out'
  /** Takes the marks but reads the layout of other boxes only (the layer, the cards, the box). */
  | 'reads no passage';

const READERS: Record<string, { why: Why; note: string }> = {
  'hooks/useReviewSidebar.ts': { why: 'asks if its row is out', note: 'the review column\'s anchors: read as gone, a card left the column and, folded, the bar went (2026-12-21)' },
  'utils/thread-mark-hit.ts': { why: 'harmless while out', note: 'a hit test at the pointer: a row out lies more than 200 px off the view, where no pointer is' },
  'hooks/useThreadMarks.ts': { why: 'harmless while out', note: 'the live answer bars: a row out is off the view, and its bars are drawn again on the next scroll, resize or derive' },
  'components/sessions/useThreadReviewPane.tsx': { why: 'reads no passage', note: 'whether a picked card is on screen: the card and the box only' },
  'components/sessions/SessionChatHistory.tsx': { why: 'reads no passage', note: 'hands the marks to the review column (onDerived); its own reads are rows, the box and a landing\'s range, none from the marks' },
};

describe('a passage read while its row is out of the layout', () => {
  const found = sourceFiles().filter((f) => TAKES_MARKS.test(read(f)) && READS_LAYOUT.test(read(f))).sort();

  it('every file that takes the marks and reads layout is judged, and the list names no other', () => {
    expect(found, 'a file that takes the derived thread marks and reads layout changed. A new one: ask insideLayerRelease (utils/layer-release-mark.ts) before reading a passage (a row the layer release has out reads no rect, and is back where it was), or list it in READERS with why an empty read does no harm. One gone: take it out').toEqual(Object.keys(READERS).sort());
  });

  it('a file listed as asking asks', () => {
    for (const [file, r] of Object.entries(READERS)) {
      if (r.why !== 'asks if its row is out') continue;
      expect(ASKS.test(read(file)), `${file}: listed as asking whether a passage's row is out, but it no longer calls insideLayerRelease`).toBe(true);
    }
  });
});
