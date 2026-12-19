/**
 * A row opened at the chat's end stands in view (web/src/components/sessions/opened-row-reveal.ts).
 *
 * - how far the chat scrolls for it: just enough for the row's bottom edge, never so far that
 *   its own line leaves the room;
 * - the chat learns that a click opened something from the store every row disclosure keeps its
 *   state in (row-disclosure.ts; tests/web/row-disclosure-ratchet.test.ts fails on one kept
 *   elsewhere), never from how the control is marked up: a new control that opens a row in place
 *   gets it with nothing to add (2026-12-08: "Show diff (N lines)" in an Edit card, with no
 *   `aria-expanded`, and "Walnut added N", which opens notes beside its own line, opened under
 *   the composer);
 * - a fold line still says whether it is open (`aria-expanded`): a click on an open one is a
 *   close, and a reader with a screen reader hears its state.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { openedRowRevealBy, watchOpenedRows } from '../../web/src/components/sessions/opened-row-reveal';
import { RowDisclosureScope, __resetRowDisclosuresForTests, rowsOpened, useDetailsDisclosure, useRowDisclosure } from '../../web/src/components/sessions/row-disclosure';
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer';

const room = { top: 100, bottom: 600 };

describe('openedRowRevealBy', () => {
  it('moves nothing for a row that stands in the room', () => {
    expect(openedRowRevealBy({ top: 300, bottom: 500 }, room)).toBe(0);
    expect(openedRowRevealBy({ top: 300, bottom: 600 }, room)).toBe(0);
  });

  it('brings the bottom edge of a row that fits to the room\'s bottom', () => {
    expect(openedRowRevealBy({ top: 560, bottom: 900 }, room)).toBe(300);
  });

  it('stops at the row\'s own line for a row taller than the room', () => {
    // 1,400px of row in a 500px room: the line goes to the room's top, no further.
    expect(openedRowRevealBy({ top: 560, bottom: 1960 }, room)).toBe(460);
  });

  it('never scrolls up: a row whose line is at or above the room\'s top stays', () => {
    expect(openedRowRevealBy({ top: 40, bottom: 900 }, room)).toBe(0);
    expect(openedRowRevealBy({ top: 100, bottom: 900 }, room)).toBe(0);
  });
});

/** Every `<button ...>` opening tag in a source text, whole (a `>` inside `{...}` does not end it). */
function buttonTags(src: string): string[] {
  const tags: string[] = [];
  for (let at = src.indexOf('<button'); at !== -1; at = src.indexOf('<button', at + 1)) {
    let depth = 0;
    for (let i = at; i < src.length; i++) {
      const c = src[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) { tags.push(src.slice(at, i + 1)); break; }
    }
  }
  return tags;
}

describe('fold lines of a transcript say whether they are open', () => {
  const root = path.resolve(__dirname, '../../web/src/components');
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.tsx') ? [path.join(dir, e.name)] : []));

  it('every .tool-run-toggle and .chat-tool-block-header button carries aria-expanded', () => {
    const found: string[] = [];
    const missing: string[] = [];
    for (const file of files(root)) {
      for (const tag of buttonTags(fs.readFileSync(file, 'utf8'))) {
        if (!/tool-run-toggle|chat-tool-block-header/.test(tag)) continue;
        found.push(file);
        if (!tag.includes('aria-expanded')) missing.push(`${path.relative(root, file)}: ${tag.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    // The scan found the rows it is about (a rename of the class would empty it silently).
    expect(found.length).toBeGreaterThanOrEqual(10);
    expect(missing).toEqual([]);
  });
});

/**
 * A chat box 600 px tall whose last message stands at its end, with a layout of its own: `grow()`
 * makes what a click opened `tall` px tall, and the box's scroll moves every edge up.
 */
describe('a click that opened a row disclosure brings what it opened into the room', () => {
  const edges = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 400, width: 400, x: 0, y: top, toJSON() {} }) as DOMRect;
  let frames: Array<() => void> = [];
  let delays: Array<() => void> = [];
  let catching = false;
  let setFold: (open: boolean) => void = () => {};
  let setFolded: (folded: boolean) => void = () => {};
  let setElsewhere: (open: boolean) => void = () => {};
  let toggleDetails: (open: boolean) => void = () => {};
  let root: ReturnType<typeof createRoot> | undefined;
  const realSetTimeout = globalThis.setTimeout;

  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>');
    Object.assign(globalThis, {
      window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
      getComputedStyle: () => ({ scrollPaddingTop: '0px', scrollPaddingBottom: '0px' }),
      requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length; },
      cancelAnimationFrame: () => {},
    });
  });
  beforeEach(async () => {
    frames = [];
    delays = [];
    // Every row starts shut: the store keeps what an earlier test opened.
    __resetRowDisclosuresForTests();
    // The watcher's own waits, run by hand; React's stay real.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number, ...rest: unknown[]) => {
      if (catching) { delays.push(cb); return 0; }
      return realSetTimeout(cb, ms, ...rest);
    }) as typeof setTimeout);
    // The rows' own state, as a row component keeps it: a fold, a details block, and a state
    // that is true while its row is shut (a waiting card folded to one line).
    function Rows() {
      const [, set] = useRowDisclosure('fold-of-this-test', false);
      const [, fold] = useRowDisclosure('folded-of-this-test', false, { trueIs: 'shut' });
      const details = useDetailsDisclosure('details-of-this-test');
      setFold = set;
      setFolded = fold;
      toggleDetails = (open) => details.onToggle({ currentTarget: { open } } as never);
      return null;
    }
    // Another session's rows, on the same page.
    function Elsewhere() {
      const [, set] = useRowDisclosure('fold-elsewhere', false);
      setElsewhere = set;
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => {
      root!.render(createElement('div', null,
        createElement(RowDisclosureScope.Provider, { value: 'this-chat' }, createElement(Rows)),
        createElement(RowDisclosureScope.Provider, { value: 'another-chat' }, createElement(Elsewhere))));
    });
  });
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    vi.restoreAllMocks();
    document.body.textContent = '';
  });

  /**
   * The box, a message at its end, and in it `html` (the row's own markup); `opened` is what a
   * click's handler does. `late`: it does it after the click's own task, as a details block's
   * toggle event does.
   */
  function chatWith(html: string, tall: number, opened: () => void, late = false) {
    const box = document.createElement('div');
    const state = { scrollTop: 1000, grown: 0, reveals: [] as number[] };
    Object.defineProperty(box, 'scrollTop', { get: () => state.scrollTop, set: (v: number) => { state.scrollTop = v; } });
    Object.defineProperty(box, 'clientHeight', { get: () => 600 });
    Object.defineProperty(box, 'scrollHeight', { get: () => 1600 + state.grown });
    box.getBoundingClientRect = () => edges(0, 600);
    const message = document.createElement('div');
    message.setAttribute('data-message-id', 'm-last');
    message.innerHTML = `<p>his words</p>${html}`;
    box.appendChild(message);
    document.body.appendChild(box);
    const shift = () => state.scrollTop - 1000;
    // The message: 80 px of words from 440, then the row's line, 40 px, down to 560; what opens stands under the line.
    message.getBoundingClientRect = () => edges(440 - shift(), 120 + state.grown);
    const line = message.querySelector('[data-line]') as HTMLElement;
    line.getBoundingClientRect = () => edges(520 - shift(), 40);
    // What the line stands in, up to the message: 40 px each, taller by what opened where marked `data-grows`.
    for (let el = line.parentElement as HTMLElement; el !== message; el = el.parentElement as HTMLElement) {
      const around = el;
      around.getBoundingClientRect = () => edges(520 - shift(), 40 + (around.hasAttribute('data-grows') ? state.grown : 0));
    }
    // The app's own handler is on the box itself, there before the watcher (React listens on the
    // box when something of the chat is drawn into it through a portal): on the click's way up it
    // runs first, so the watcher must have heard the click on its way down.
    const open = () => { opened(); state.grown = tall; if (line.hasAttribute('aria-expanded')) line.setAttribute('aria-expanded', line.getAttribute('aria-expanded') === 'true' ? 'false' : 'true'); };
    const app = () => { if (!late) open(); };
    // The box's click listeners, kept here and run as a browser runs them: those for the way down
    // first, then those for the way up, each in the order it was added (the test's DOM runs all
    // of an element's listeners in the order they were added, whatever their phase).
    const heard: { fn: (e: Event) => void; down: boolean }[] = [];
    const add = box.addEventListener.bind(box);
    box.addEventListener = ((type: string, fn: (e: Event) => void, o?: boolean | AddEventListenerOptions) => {
      if (type === 'click') heard.push({ fn, down: o === true || (typeof o === 'object' && !!o.capture) });
      else add(type, fn, o);
    }) as typeof box.addEventListener;
    box.addEventListener('click', app);
    const stop = watchOpenedRows(box, { following: () => true, nearEndPx: 5000, opened: () => rowsOpened('this-chat'), onReveal: (by) => state.reveals.push(by) });
    const click = async (el: Element) => {
      catching = true;
      await act(async () => {
        const e = { target: el } as unknown as Event;
        for (const l of heard.filter((h) => h.down)) l.fn(e);
        for (const l of heard.filter((h) => !h.down)) l.fn(e);
        // What stands above the box hears it last (the tests' own steps: a button taken away).
        document.body.dispatchEvent(new window.Event('click', { bubbles: true }));
      });
      catching = false;
      // Each wait, then its frame; what opens late does so after the first.
      for (const [i, d] of delays.splice(0).entries()) {
        d();
        for (const f of frames.splice(0)) f();
        if (late && i === 0) await act(async () => { open(); });
      }
    };
    return { box, state, line, click, done: () => { stop(); } };
  }

  it('the store marks a disclosure that opens, never one that shuts, in its own session only', async () => {
    const was = rowsOpened('this-chat');
    await act(async () => { setFold(true); });
    expect(rowsOpened('this-chat')).not.toBe(was);
    const open = rowsOpened('this-chat');
    await act(async () => { setFold(false); });
    expect(rowsOpened('this-chat')).toBe(open);
    await act(async () => { toggleDetails(true); });
    expect(rowsOpened('this-chat')).not.toBe(open);
    // Another session's row opens: this chat's mark stands.
    const mine = rowsOpened('this-chat');
    await act(async () => { setElsewhere(true); });
    expect(rowsOpened('this-chat')).toBe(mine);
    expect(rowsOpened('another-chat')).not.toBe(0);
  });

  it('a state that is true while its row is shut: folding it is no opening, showing it again is', async () => {
    // 2026-12-14, review: a waiting permission card folded to one line (`folded`), then "Show".
    const was = rowsOpened('this-chat');
    await act(async () => { setFolded(true); });
    expect(rowsOpened('this-chat')).toBe(was);
    await act(async () => { setFolded(false); });
    expect(rowsOpened('this-chat')).not.toBe(was);
  });

  it('"Show" on a folded card: the button is gone once it opened and its line did not grow; the card around it comes up', async () => {
    await act(async () => { setFolded(true); });
    const c = chatWith('<div class="card" data-grows><div class="head"><span>Waiting for your answer</span><button data-line>Show</button></div></div>', 240, () => setFolded(false));
    document.body.addEventListener('click', () => c.line.remove(), { once: true });
    await c.click(c.line);
    // The card: 40 px from 520, now 280 px: 208 px under the room's bottom (592).
    expect(c.state.reveals).toEqual([208]);
    c.done();
  });

  it('another session\'s row opening in the same moment moves nothing here', async () => {
    const c = chatWith('<div class="meta"><button data-line>Copy</button></div>', 300, () => setElsewhere(true));
    await c.click(c.line);
    expect(c.state.reveals).toEqual([]);
    c.done();
  });

  it('a click\'s looks give way to a move told to the box: a row the find bar opens and goes to moves nothing more', async () => {
    // 2026-12-18 (tests/e2e/browser/session-find-whole-cases.ts "every kind of card"): a click on a
    // line at the chat's end, then, within that click's looks, the find bar's step opened a shut run
    // elsewhere in this chat and scrolled to its match, telling the box first (PageFind.tsx
    // beforeScroll). The chat-wide mark read that opening as the click's, and its look scrolled the
    // box by all that grew around the line clicked: 1214 px, and the match left the view.
    let c: ReturnType<typeof chatWith> | undefined;
    c = chatWith('<div class="meta" data-grows><button data-line>Copy</button></div>', 300, () => {
      setFold(true);
      c!.box.dispatchEvent(new window.Event(READER_SCROLL_EVENT));
    }, true);
    await c.click(c.line);
    expect(c.state.reveals).toEqual([]);
    expect(c.state.scrollTop).toBe(1000);
    c.done();
  });

  it('the same opening with no move told: the click\'s look still brings it up (the order the tell stops)', async () => {
    const c = chatWith('<div class="meta" data-grows><button data-line>Copy</button></div>', 300, () => setFold(true), true);
    await c.click(c.line);
    expect(c.state.reveals).toEqual([268]);
    c.done();
  });

  it('a button with no aria-expanded that opens what stands beside its line: the message comes up, the line clicked stays in the room', async () => {
    // "Walnut added N": the notes open after the message's own line, outside what holds the button.
    const c = chatWith('<div class="meta"><button data-line>Walnut added 1</button></div>', 300, () => setFold(true));
    await c.click(c.line);
    // 300 px opened under a line that ended 32 px above the room's bottom (592): 268 px to show it all.
    expect(c.state.reveals).toEqual([268]);
    expect(c.state.scrollTop).toBe(1268);
    c.done();
  });

  it('a button that is gone once it opened ("Show diff"): its card comes up, from the card\'s own line when it is taller than the room', async () => {
    const c = chatWith('<div class="chat-tool-block" data-grows><button data-line class="edit-diff-expand">Show diff (120 lines)</button></div>', 2000, () => setFold(true));
    const card = c.line.parentElement as HTMLElement;
    document.body.addEventListener('click', () => c.line.remove(), { once: true });
    await c.click(c.line);
    // The card's line was 520 px down the room: it goes to the room's top and the diff reads on downward.
    expect(c.state.reveals).toEqual([520]);
    expect(card.getBoundingClientRect().top).toBe(0);
    c.done();
  });

  it('a details block: its summary is no button at all, and it says it opened after the click\'s own task', async () => {
    const c = chatWith('<details data-grows><summary data-line>Envelope details</summary></details>', 200, () => toggleDetails(true), true);
    await c.click(c.line);
    expect(c.state.reveals).toEqual([168]);
    c.done();
  });

  it('a click that opened nothing moves nothing, whatever grew meanwhile (a copy button under a reply still being written)', async () => {
    const c = chatWith('<div class="meta"><button data-line>Copy</button></div>', 300, () => {});
    await c.click(c.line);
    expect(c.state.reveals).toEqual([]);
    expect(c.state.scrollTop).toBe(1000);
    c.done();
  });

  it('a line inside an open details block opens in its own place: the block around it is not what comes up', async () => {
    // The block reaches 2000 px under the room already; the line's own holder grows by 100.
    const c = chatWith('<details open><div class="fold" data-grows><button data-line aria-expanded="false">3 lines</button></div></details>', 100, () => setFold(true));
    const block = c.line.closest('details') as HTMLElement;
    block.getBoundingClientRect = () => edges(520 - (c.state.scrollTop - 1000), 2000);
    await c.click(c.line);
    expect(c.state.reveals).toEqual([68]);
    c.done();
  });

  it('a click on a line that is open shuts it: nothing moves', async () => {
    const c = chatWith('<div class="tool-run-row" data-grows><button data-line class="tool-run-toggle" aria-expanded="true">3 steps</button></div>', 300, () => setFold(false));
    await c.click(c.line);
    expect(c.state.reveals).toEqual([]);
    c.done();
  });
});
