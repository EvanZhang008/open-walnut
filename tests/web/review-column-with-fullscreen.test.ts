/**
 * The review column comes and goes with full screen in the same commit (web/src/hooks/useReviewSidebar.ts
 * `fullscreen`, given by SessionPanel's `shownFullscreen` through SessionChatHistory).
 *
 * 2026-12-19, WebKit, the heavy Home, a reader 2400 px above the end: the column followed the
 * panel's class through a MutationObserver, a commit after the class changed. The exit's first
 * layout had the narrow box with the column's gutter still in it, its padding wider than the box
 * (382 px wide, 673932 px high), a window step held the reader's place in that layout, and after
 * the round the chat stood 38157 px from its end. A layout no frame shows, of the whole chat.
 *
 * Coming, the column follows the class: read in the class's commit, before the panel placed the
 * sheet, the box was 628 px wide and the column waited for a frame to tell its width (2026-12-20,
 * WebKit: the first card 2 frames after the press, not 1; seconds on that page).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, act, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useReviewSidebar, type ReviewSidebar } from '../../web/src/hooks/useReviewSidebar';
import { installPage, page, rect } from './reader-anchor-model';

vi.mock('@/utils/view-memory', () => ({
  usePageView: <T,>(_page: string, _name: string, initial: T | (() => T)) => useState<T>(initial),
}));

beforeAll(installPage);
beforeEach(() => page.reset());

describe('the review column and full screen', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
  });

  /** The chat in its panel. The panel's class is drawn from `full`; its own layout effect then places
   *  the sheet (useSheetInHost, useFullscreenArea: after the chat's layout effects), so in the class's
   *  commit the box is 628 px wide, and 1200 once placed. */
  async function mount(full: boolean) {
    const commits: Array<{ full: boolean; gutter: ReviewSidebar['gutter'] }> = [];
    const size = { width: 229 };
    let review: ReviewSidebar | null = null;
    function History({ full }: { full: boolean }) {
      const box = useRef<HTMLDivElement | null>(null);
      const r = useReviewSidebar({ containerRef: box, conversationMode: true, hasQuestions: true, fullscreen: full });
      review = r;
      useLayoutEffect(() => { commits.push({ full: !!box.current?.closest('.open-walnut-fullscreen'), gutter: r.gutter }); });
      const sized = (el: HTMLDivElement | null) => {
        if (el && !Object.getOwnPropertyDescriptor(el, 'clientWidth')) {
          Object.defineProperty(el, 'clientWidth', { get: () => size.width });
          Object.defineProperty(el, 'clientHeight', { get: () => 800 });
        }
        box.current = el;
      };
      const layer = (el: HTMLDivElement | null) => {
        if (el) el.getBoundingClientRect = () => rect(0, 0);
        r.layerRef.current = el;
      };
      return createElement('div', { ref: sized, className: 'session-history', ...(r.gutter ? { 'data-review-sidebar': r.gutter } : {}) },
        createElement('div', { 'data-message-id': 'm1' }, createElement('p', null, 'the passage asked about')),
        createElement('div', { ref: layer, className: 'thread-review-layer' }));
    }
    function Panel({ full }: { full: boolean }) {
      const was = useRef(full);
      if (full !== was.current) size.width = full ? 628 : 229;
      useLayoutEffect(() => { was.current = full; size.width = full ? 1200 : 229; }, [full]);
      return createElement('div', { className: full ? 'session-panel open-walnut-fullscreen' : 'session-panel' }, createElement(History, { full }));
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(createElement(Panel, { full })); });
    // The marks derived (useThreadMarks): one passage beside the text, so one card.
    const text = host.querySelector('[data-message-id="m1"] p')!.firstChild!;
    const range = { startContainer: text, getClientRects: () => [rect(120, 20)], getBoundingClientRect: () => rect(120, 20) };
    await act(async () => { review!.onMarks([{ key: 'q1', headId: 'h1', range } as unknown as Parameters<ReviewSidebar['onMarks']>[0][number]]); });
    /** The class drawn from `to`, and the class's change told to its watchers once that commit is over (a microtask in the page). */
    const draw = async (to: boolean) => {
      await act(async () => { root!.render(createElement(Panel, { full: to })); });
      await act(async () => { page.changed(host.querySelector('.session-panel')!, []); });
    };
    return { commits, draw };
  }

  it('goes in the commit that takes full screen\'s class away: no layout with its gutter in the narrow box', async () => {
    const { commits, draw } = await mount(true);
    expect(commits.at(-1), 'full screen, its column open beside the text').toEqual({ full: true, gutter: 'open' });
    commits.length = 0;
    await draw(false);
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.filter((c) => !c.full && c.gutter !== null), 'a commit out of full screen with the column\'s gutter').toEqual([]);
  });

  it('comes once the panel placed the sheet, with no frame between: its width is not read in the class\'s commit', async () => {
    const { commits, draw } = await mount(false);
    expect(commits.at(-1)).toEqual({ full: false, gutter: null });
    await draw(true);
    // No frame ran: a width read in the class's commit (628 px) waited for one to tell the real one.
    expect(commits.at(-1), 'the column open, before any frame').toEqual({ full: true, gutter: 'open' });
  });

  it('the panel gives the chat its full screen, as the render that draws its class has it', () => {
    const panel = readFileSync(new URL('../../web/src/components/sessions/SessionPanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('fullscreen={shownFullscreen}');
    const own = readFileSync(new URL('../../web/src/hooks/useFullscreen.tsx', import.meta.url), 'utf8');
    expect(own, 'the class is drawn from the same value').toContain('const fullscreenClass = shownFullscreen ?');
    const history = readFileSync(new URL('../../web/src/components/sessions/SessionChatHistory.tsx', import.meta.url), 'utf8');
    expect(history).toContain('sessionId, containerRef, conversationMode: convMode, hasQuestions, fullscreen, tree: threadTree,');
    const pane = readFileSync(new URL('../../web/src/components/sessions/useThreadReviewPane.tsx', import.meta.url), 'utf8');
    expect(pane).toContain('hasQuestions: a.hasQuestions, fullscreen: a.fullscreen });');
  });
});
