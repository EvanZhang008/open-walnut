/**
 * The review column comes and goes with full screen in the same commit (web/src/hooks/useReviewSidebar.ts
 * `fullscreen`, given by SessionPanel's `shownFullscreen` through SessionChatHistory).
 *
 * 2026-12-19, WebKit, the heavy Home, a reader 2400 px above the end: the column followed the
 * panel's class through a MutationObserver, a commit after the class changed. The exit's first
 * layout had the narrow box with the column's gutter still in it, its padding wider than the box
 * (382 px wide, 673932 px high), a window step held the reader's place in that layout, and after
 * the round the chat stood 38157 px from its end. A layout no frame shows, of the whole chat.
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

  it('goes in the commit that takes full screen\'s class away: no layout with its gutter in the narrow box', async () => {
    /** Each commit as the chat's layout effects meet it: the panel's class, and the gutter the history draws. */
    const commits: Array<{ full: boolean; gutter: ReviewSidebar['gutter'] }> = [];
    let review: ReviewSidebar | null = null;
    function History({ full }: { full: boolean }) {
      const box = useRef<HTMLDivElement | null>(null);
      const r = useReviewSidebar({ containerRef: box, conversationMode: true, hasQuestions: true, fullscreen: full });
      review = r;
      useLayoutEffect(() => { commits.push({ full: !!box.current?.closest('.open-walnut-fullscreen'), gutter: r.gutter }); });
      const sized = (el: HTMLDivElement | null) => {
        if (el && !Object.getOwnPropertyDescriptor(el, 'clientWidth')) {
          Object.defineProperty(el, 'clientWidth', { get: () => 1200 });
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
      return createElement('div', { className: full ? 'session-panel open-walnut-fullscreen' : 'session-panel' }, createElement(History, { full }));
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(createElement(Panel, { full: true })); });
    // The marks derived (useThreadMarks): one passage beside the text, so one card.
    const text = host.querySelector('[data-message-id="m1"] p')!.firstChild!;
    const range = { startContainer: text, getClientRects: () => [rect(120, 20)], getBoundingClientRect: () => rect(120, 20) };
    await act(async () => { review!.onMarks([{ key: 'q1', headId: 'h1', range } as unknown as Parameters<ReviewSidebar['onMarks']>[0][number]]); });
    expect(commits.at(-1), 'full screen, its column open beside the text').toEqual({ full: true, gutter: 'open' });

    commits.length = 0;
    await act(async () => { root!.render(createElement(Panel, { full: false })); });
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.filter((c) => !c.full && c.gutter !== null), 'a commit out of full screen with the column\'s gutter').toEqual([]);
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
