/**
 * A working line's seconds (WorkingIndicator, StreamingBlockView.tsx), drawn by real React with
 * the page's one second clock (working-clock.ts) running.
 *
 * The clock tells the line as its second turns and the line writes the second into the text node
 * React drew it in: React commits nothing for it. As state committed at once (flushSync), each
 * second started again whatever render React had under way; in the lab every page switch that was
 * rendered twice had such a commit in it (2026-12-21). What is drawn stays the same nodes with the
 * same words.
 *
 * A draw reads the clock as it renders, and React writes that reading when it commits. The line
 * writes the second again after every commit, before the frame (a layout effect), so a draw
 * committed after the clock wrote a newer second (a render that yields, as a page switch's does)
 * leaves the newer one on screen. It writes it once more as it joins the clock (a passive effect,
 * later than the commit), so a second that turned in between shows then and not a second late.
 * And the line leaves the clock when it waits and when it is gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, Fragment, Profiler, useLayoutEffect, type ReactNode } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

vi.mock('@/api/ws', () => ({ wsClient: new Proxy({}, { get: (_t, prop) => (prop === 'state' ? 'connected' : () => () => {}) }) }));
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }));
// No page switch in flight: the clock runs (press-served.ts reads these).
vi.mock('../../web/src/utils/page-switch-latency', () => ({ switchMoving: () => false, switchMovedAt: () => null, switchCommittedAt: () => null }));

const FRAME_MS = 16;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement;
let commits = 0;

// The document first, then the component, as the file is collected (no hook's time limit applies to the import).
const dom = parseHTML('<html><body></body></html>');
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
const { WorkingIndicator } = await import('../../web/src/components/sessions/StreamingBlockView');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  // A frame every FRAME_MS (its callbacks), as a timer.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  commits = 0;
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

const line = (props: { tokens: number; waiting?: boolean; note?: ReactNode }) =>
  createElement(Profiler, { id: 'line', onRender: () => { commits++; } }, createElement(WorkingIndicator, { label: 'Claude Code', ...props }));
const render = (props: Parameters<typeof line>[0]) => act(async () => { root!.render(line(props)); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const meta = () => host.querySelector('.session-working-meta');
/** The meta's children as drawn: an element by its tag, a text by its words. */
const drawn = () => [...(meta()?.childNodes ?? [])].map((node) => (node.nodeType === 3 ? node.nodeValue : (node as Element).tagName.toLowerCase()));

describe('a working line\'s seconds', () => {
  it('the clock moves them each second, and React commits nothing for it', async () => {
    await render({ tokens: 0 });
    expect(meta()?.textContent).toBe('0s');
    const mounted = commits;
    // Past the first second and the frame it is told in; then a second at a time.
    await pass(1000 + 4 * FRAME_MS);
    const seen = [meta()!.textContent];
    for (let i = 0; i < 2; i++) { await pass(1000); seen.push(meta()!.textContent); }
    expect(seen).toEqual(['1s', '2s', '3s']);
    expect(commits - mounted, 'React commits of the line over three seconds').toBe(0);
    expect(drawn(), 'the nodes React drew, the first holding the second').toEqual(['3', 's']);
  });

  it('a draw for something else shows the second it is then; with a note the separator stays an element', async () => {
    await render({ tokens: 0 });
    await pass(3000 + 4 * FRAME_MS);
    expect(meta()?.textContent).toBe('3s');
    await render({ tokens: 1200 });
    expect(meta()?.textContent).toBe('3s · 1.2k tokens');
    await pass(1000);
    expect(drawn()).toEqual(['4', 's', ' · 1.2k tokens']);
    await render({ tokens: 1200, note: createElement('b', null, '1 subagent running') });
    await pass(1000);
    expect(drawn(), 'the second goes into the text after the separator, not into it').toEqual(['span', '5', 's', ' · 1.2k tokens']);
    expect(meta()?.querySelector('.session-working-meta-sep')?.textContent).toBe('· ');
  });

  it('waiting for an answer shows no clock; back at work, the right second at once', async () => {
    await render({ tokens: 0 });
    await pass(2000 + 4 * FRAME_MS);
    await render({ tokens: 0, waiting: true });
    expect(meta()).toBeNull();
    await pass(3000);
    await render({ tokens: 0 });
    expect(meta()?.textContent).toBe('5s');
    await pass(1000);
    expect(meta()?.textContent).toBe('6s');
  });

  it('a draw committed after the clock wrote a newer second leaves that second on screen, not the one the draw read', async () => {
    await render({ tokens: 0 });
    await pass(3900);
    expect(meta()?.textContent).toBe('3s');
    // The line renders at 3.9 s and reads 3. Before React commits, its second turns: the sibling
    // drawn after the line lets 200 ms pass, the clock's timer and its frame with them, and the
    // clock writes 4. The commit then writes what the draw read.
    let betweenDrawAndCommit: string | null | undefined;
    let inTheCommit: string | null | undefined;
    const Later = () => {
      vi.advanceTimersByTime(200);
      betweenDrawAndCommit = meta()?.textContent;
      // Read where the frame is not yet drawn: a commit's layout effects run in the tree's order,
      // the line's before this one, and all of them before the frame and before any passive effect.
      useLayoutEffect(() => { inTheCommit = meta()?.textContent; });
      return null;
    };
    await act(async () => { root!.render(createElement(Fragment, null, line({ tokens: 1200 }), createElement(Later))); });
    expect(betweenDrawAndCommit, 'the clock wrote the newer second while the draw was not committed').toBe('4s');
    expect(inTheCommit, 'the second it is at the commit, written before the frame: not the one the draw read').toBe('4s · 1.2k tokens');
    expect(meta()?.textContent).toBe('4s · 1.2k tokens');
    expect(drawn()).toEqual(['4', 's', ' · 1.2k tokens']);
  });

  it('a second that turns between a commit and the line joining the clock shows as it joins, and no second after it is skipped', async () => {
    await render({ tokens: 0 });
    await pass(2000);
    await render({ tokens: 0, waiting: true });
    await pass(1900);
    // Back at work at 3.9 s. The commit writes 3. The line joins the clock in a passive effect,
    // which runs after the commit's layout effects (in a page, mostly a task later): the sibling
    // after the line lets 200 ms pass in its layout effect, so the line's second turns in between.
    let inTheCommit: string | null | undefined;
    let passed = false;
    const Later = () => {
      useLayoutEffect(() => {
        if (passed) return;
        passed = true;
        inTheCommit = meta()?.textContent;
        vi.advanceTimersByTime(200);
      });
      return null;
    };
    await act(async () => { root!.render(createElement(Fragment, null, line({ tokens: 0 }), createElement(Later))); });
    expect(inTheCommit, 'the commit wrote the second it was then').toBe('3s');
    // Read every 100 ms over the next two seconds: what the line showed, each change once.
    const seen = [meta()!.textContent];
    for (let i = 0; i < 20; i++) {
      await pass(100);
      if (meta()!.textContent !== seen[seen.length - 1]) seen.push(meta()!.textContent);
    }
    expect(seen, 'the second it is as the line joins the clock, then each second after it').toEqual(['4s', '5s', '6s']);
  });

  it('the line leaves the clock while it waits and when it is gone: the clock holds no timer with no line', async () => {
    await render({ tokens: 0 });
    await pass(1000 + 4 * FRAME_MS);
    expect(vi.getTimerCount(), 'at work: the clock is armed for the line\'s next second').toBeGreaterThan(0);
    await render({ tokens: 0, waiting: true });
    expect(vi.getTimerCount(), 'waiting: the line left the clock').toBe(0);
    await render({ tokens: 0 });
    expect(vi.getTimerCount(), 'at work again: on the clock again').toBeGreaterThan(0);
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(vi.getTimerCount(), 'gone: the line left the clock').toBe(0);
  });
});
