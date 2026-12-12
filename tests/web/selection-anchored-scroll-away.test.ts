/**
 * The selection guard's hold (web/src/utils/selection-guard.ts useSelectionAnchoredScroll) keeps a
 * selected passage where it is on screen while the chat changes, by the passage's top in the window.
 * Home, hidden behind another page, is moved far up off the window (web/src/utils/home-away.ts):
 * a change in the box while Home was away scrolled it by that whole distance, to its top, and the
 * first change once Home showed again by it the other way. Nothing is written while Home is away,
 * and the place held from before stays (2026-12-12 review of the layer release pass fix, the same
 * class: a place read in the window, put back across a move of Home).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useRef } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useSelectionAnchoredScroll } from '../../web/src/utils/selection-guard';
import { HOME_AWAY_CLASS } from '../../web/src/utils/home-away';

const frames: Array<() => void> = [];
const frame = () => { const now = frames.splice(0); now.forEach((cb) => cb()); };

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (cb: () => void) => { frames.push(cb); return frames.length; }, cancelAnimationFrame: () => {},
  });
  Object.assign(dom.window, { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame });
});

describe('the selection guard while Home is away', () => {
  it('writes no scroll while Home is away, and keeps the place held from before it left', async () => {
    const wrapper = document.createElement('div');
    wrapper.className = 'main-page-wrapper';
    document.body.appendChild(wrapper);
    // Where Home is on the page: 0 shown, far up off the window away (as home-away.ts moves it).
    const page = { top: 0 };
    const writes: number[] = [];
    let box: HTMLElement | null = null;
    // The selection's ends: stable nodes (the guard compares them), its box stubbed below.
    const passage = document.createTextNode('the passage the reader selected');
    // The passage sits 300 px down the window while Home shows; a selection holds it.
    const range = {
      startContainer: passage, startOffset: 0, endContainer: passage, endOffset: 5, collapsed: false,
      intersectsNode: () => true,
      getBoundingClientRect: () => ({ top: page.top + 300, bottom: page.top + 320, width: 80, height: 20 }),
    };
    Object.assign(window, { getSelection: () => ({ type: 'Range', isCollapsed: false, rangeCount: 1, getRangeAt: () => range }) });
    function History() {
      const ref = useRef<HTMLDivElement | null>(null);
      useSelectionAnchoredScroll(ref);
      return createElement('div', {
        ref: (el: HTMLDivElement | null) => {
          ref.current = el;
          if (el && el !== box) {
            box = el;
            let top = 2000;
            Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { writes.push(v - top); top = v; } });
          }
        },
        className: 'session-history',
      }, createElement('p', null, 'the passage the reader selected'));
    }
    const host = document.createElement('div');
    wrapper.appendChild(host);
    const root = createRoot(host);
    await act(async () => { root.render(createElement(History)); });
    expect(box).not.toBeNull();

    // Home leaves; a reply streams into the box while it is away.
    wrapper.classList.add(HOME_AWAY_CLASS);
    page.top = -100_000;
    await act(async () => { box!.appendChild(document.createElement('p')); });
    await act(async () => { frame(); });
    expect(writes, 'nothing written while Home is away').toEqual([]);

    // Home shows again with the passage where it was: the next change finds nothing to put back.
    wrapper.classList.remove(HOME_AWAY_CLASS);
    page.top = 0;
    await act(async () => { box!.appendChild(document.createElement('p')); });
    await act(async () => { frame(); });
    expect(writes, 'nothing to put back once Home shows').toEqual([]);

    // The guard still holds the passage once Home shows: a change that moves it 40 px is put back.
    range.getBoundingClientRect = () => ({ top: page.top + 340, bottom: page.top + 360, width: 80, height: 20 });
    await act(async () => { box!.appendChild(document.createElement('p')); });
    await act(async () => { frame(); });
    expect(writes).toEqual([40]);
    await act(async () => { root.unmount(); });
  });
});
