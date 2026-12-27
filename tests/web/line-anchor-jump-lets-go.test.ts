/**
 * A box chased to its end after it changed size (useLineAnchor.ts) is let go once a jump takes it (jump-landing.ts
 * tellJump). 2026-12-27: a chat the jump itself brought on screen was laid out in the jump's first frame, and the chase
 * took it back to its end, some 20,900 px from the message the jump had marked.
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { useLineAnchor } from '../../web/src/components/sessions/useLineAnchor';
import { READER_SCROLL_EVENT } from '../../web/src/components/sessions/phone-session-layer';
import { chat, page, six } from './reader-anchor-model';
import { installLineAnchorPage } from './line-anchor-model';

beforeAll(installLineAnchorPage);
beforeEach(() => {
  page.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => page.clock);
});
afterEach(() => vi.restoreAllMocks());

it.each([['told of a jump, it stays where the jump puts it', true], ['told of none, it is chased to its end', false]])('%s', async (_what, told) => {
  const c = chat(Array.from({ length: 12 }, (_r, i) => six(i)), 1e6);
  const end = () => c.box.scrollHeight - c.box.clientHeight;
  c.state.scrollTop = end();
  const was = end();
  const containerRef = { current: c.box as HTMLDivElement };
  const isAtBottom = { current: true };
  function Chat() { useLineAnchor({ containerRef, isAtBottom, shown: null, selectionActive: () => false }); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Chat)); });
  page.frame();
  c.state.view -= 200;
  c.state.width -= 100;
  page.resized(c.box);
  expect(c.state.scrollTop, 'a box of a new size is at its new end').toBe(was + 200);
  if (told) {
    isAtBottom.current = false;
    c.box.dispatchEvent(new window.Event(READER_SCROLL_EVENT));
  }
  // The jump's scroll sets out from where the box stood before.
  c.state.scrollTop = was;
  for (let f = 0; f < 8; f++) page.frame();
  expect(c.state.scrollTop).toBe(told ? was : was + 200);
  await act(async () => { root.unmount(); });
});
