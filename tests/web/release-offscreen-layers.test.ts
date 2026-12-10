/**
 * WebKit keeps old layer surfaces for rows that scroll away while replies stream into a session
 * history (graphics-leak round 4, 2026-11-26: 19 surfaces, 60 MB after 12 replies in one column;
 * a column Evan keeps open all day held about 1 GB). release-offscreen-layers.ts drops them after
 * each reply. Every element rendered as a session history (the `session-history` scroller) either
 * runs that hook or is listed below as one replies never stream into.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { rowsToRelease } from '../../web/src/components/sessions/release-offscreen-layers';
import { isMacDesktopWebKit, isWebKitEngine, isWebKitRendering } from '../../web/src/utils/webkit-engine';
import { KEEP_TILED_ATTR, backToLeftEdge, keepTiledProps } from '../../web/src/utils/webkit-layer-tiling';

// The view: top edge at 100 (a 1200x800 window's session column).
const VIEW_TOP = 100;
const row = (top: number, height: number) => ({ top, bottom: top + height, height });

describe('rowsToRelease', () => {
  it('takes only rows wholly above the view by more than the margin', () => {
    const rows = [row(-1500, 1300), row(-250, 300), row(60, 400), row(460, 300)];
    // The second ends 50 above the view (inside the 200px margin); the last two are on screen.
    expect(rowsToRelease(rows, VIEW_TOP)).toEqual([0]);
  });

  it('never takes a row with no box of its own (display:contents, a zero-height card layer)', () => {
    // A history scrolled 300px down: a box-less row reads all zeros, which is "above" the view.
    expect(rowsToRelease([{ top: 0, bottom: 0, height: 0 }, row(-900, 400)], 400)).toEqual([1]);
    expect(rowsToRelease([row(-2000, 0)], VIEW_TOP)).toEqual([]);
  });

  it('takes the rows nearest the view first, at most the limit, with no reach cap', () => {
    const rows = [row(-90000, 1000), row(-8000, 1300), row(-2400, 1300), row(-900, 26), row(-870, 700)];
    expect(rowsToRelease(rows, VIEW_TOP)).toEqual([0, 1, 2, 3, 4]);
    expect(rowsToRelease(rows, VIEW_TOP, 2)).toEqual([3, 4]);
  });

  it('takes nothing when every row is on screen', () => {
    expect(rowsToRelease([row(110, 200), row(320, 300)], VIEW_TOP)).toEqual([]);
  });
});

const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

describe('isWebKitEngine', () => {
  it('is WebKit itself, not a Chromium that names AppleWebKit', () => {
    expect(isWebKitEngine(SAFARI_MAC)).toBe(true);
    expect(isWebKitEngine(CHROME_MAC)).toBe(false);
    expect(isWebKitEngine('')).toBe(false);
  });
});

describe('isWebKitRendering', () => {
  it('is any browser WebKit draws, the iPhone ones that name another brand too', () => {
    const CHROME_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
    const EDGE_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0 Mobile/15E148 Safari/605.1.15';
    expect(isWebKitRendering(SAFARI_MAC)).toBe(true);
    expect(isWebKitRendering(IPHONE)).toBe(true);
    expect(isWebKitRendering(CHROME_IPHONE)).toBe(true);
    expect(isWebKitRendering(EDGE_IPHONE)).toBe(true);
    expect(isWebKitRendering(CHROME_MAC)).toBe(false);
    expect(isWebKitRendering('')).toBe(false);
  });
});

describe('isMacDesktopWebKit', () => {
  it('is the Mac app or Safari on a Mac, not an iPhone or an iPad', () => {
    expect(isMacDesktopWebKit(SAFARI_MAC, 0)).toBe(true);
    expect(isMacDesktopWebKit(SAFARI_MAC, 5)).toBe(false); // an iPad names Macintosh too
    expect(isMacDesktopWebKit(IPHONE, 5)).toBe(false);
    expect(isMacDesktopWebKit(CHROME_MAC, 0)).toBe(false);
  });
});

const WEB_SRC = path.join(__dirname, '../../web/src');
/** Session histories replies never stream into, and why. */
const NO_STREAM = new Map<string, string>([
  ['components/notes/NotesSessionChat.tsx', 'the shell shown before the note chat starts its session: queued user messages only, no reply streams into it'],
]);

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...tsxFiles(full));
    else if (e.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

describe('every streaming session history drops its old layer surfaces', () => {
  const rendering = tsxFiles(WEB_SRC)
    .map((f) => ({ rel: path.relative(WEB_SRC, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
    .filter(({ text }) => /className=\{?[`'"]session-history(?![\w-])/.test(text));

  it('finds the histories (the scan works)', () => {
    expect(rendering.map((r) => r.rel)).toContain('components/sessions/SessionChatHistory.tsx');
  });

  it('each runs useReleaseOffscreenLayers or is listed as one replies never stream into', () => {
    const missing = rendering.filter(({ rel, text }) => !NO_STREAM.has(rel) && !/useReleaseOffscreenLayers\(/.test(text)).map((r) => r.rel);
    expect(missing).toEqual([]);
  });

  it('lists no history that is gone', () => {
    const seen = new Set(rendering.map((r) => r.rel));
    expect([...NO_STREAM.keys()].filter((k) => !seen.has(k))).toEqual([]);
  });
});

/**
 * WebKit keeps the old layer, with its surface or its tiles, each time a composited layer crosses
 * 2048 CSS px and swaps between one surface and tiles (graphics-leak round 5, 2026-11-30: a session
 * column about 2000 px tall left 13 surfaces, 71 MB, after eight window resizes; none with the
 * history kept tiled). webkit-layer-tiling.ts keeps every session history's content layer tiled
 * from its first frame on Mac desktop WebKit: the mark in its render, a hidden line wider than
 * 2048 px in globals.css, and a guard against sideways scroll.
 */
describe('every session history keeps its content layer tiled in Mac WebKit', () => {
  const css = fs.readFileSync(path.join(WEB_SRC, 'styles/globals.css'), 'utf8');
  const rule = (sel: string) => {
    const at = css.indexOf(`${sel} {`);
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
  };

  it('marks the history on Mac desktop WebKit only, with the sideways guard', () => {
    const mac = keepTiledProps(SAFARI_MAC, 0);
    expect(mac[KEEP_TILED_ATTR]).toBe('');
    expect(mac.onScroll).toBe(backToLeftEdge);
    expect(keepTiledProps(CHROME_MAC, 0)).toEqual({});
    expect(keepTiledProps(SAFARI_MAC, 5)).toEqual({});
    expect(keepTiledProps(IPHONE, 5)).toEqual({});
  });

  it('puts a sideways scroll back to the left edge, and leaves an unscrolled box alone', () => {
    const box = { scrollLeft: 1600 };
    backToLeftEdge({ currentTarget: box as unknown as HTMLElement });
    expect(box.scrollLeft).toBe(0);
    let writes = 0;
    const still = { get scrollLeft() { return 0; }, set scrollLeft(_v: number) { writes++; } };
    backToLeftEdge({ currentTarget: still as unknown as HTMLElement });
    expect(writes).toBe(0);
  });

  it('renders the mark with the history scroller itself, from its first render', () => {
    const text = fs.readFileSync(path.join(WEB_SRC, 'components/sessions/SessionChatHistory.tsx'), 'utf8');
    const at = text.indexOf('className="session-history"\n');
    expect(at).toBeGreaterThan(0);
    // The scroller's own opening tag: from its class to the first line that closes the tag.
    const tag = text.slice(at, text.indexOf('\n      >\n', at));
    expect(tag).toContain('ref={containerRef}');
    expect(tag).toContain('{...keepTiledProps()}');
    // The scroller takes no onScroll of its own that the guard's would replace, or the reverse.
    expect(tag).not.toMatch(/\bonScroll=/);
  });

  it('gives the marked history a hidden line wider than 2048 px that adds nothing to its height', () => {
    const line = rule(`.session-history[${KEEP_TILED_ATTR}]::after`);
    expect(line).not.toBe('');
    const width = Number(/\bwidth:\s*(\d+)px/.exec(line)?.[1]);
    expect(width).toBeGreaterThan(2048);
    expect(line).toMatch(/\bheight:\s*1px/);
    expect(line).toMatch(/margin-top:\s*calc\(-1px - var\(--timeline-gap\)\)/);
    expect(line).toMatch(/visibility:\s*hidden/);
    expect(line).toMatch(/flex:\s*none/);
    // The line is out of reach only while the history cannot be scrolled sideways.
    const box = rule('.session-history');
    expect(box).toMatch(/overflow-x:\s*hidden/);
    expect(box).toMatch(/display:\s*flex/);
    expect(box).toMatch(/--timeline-gap:/);
  });
});
