/**
 * The drawing editor's frame follows its box once the box stops changing size, and the box clips
 * the frame for as long as it holds it (web/src/components/drawing/settled-size.ts).
 *
 * 2026-12-09: the box clipped only while a burst of changes went on, and one frame late. On every
 * narrowing the frame kept the wider size it had for at least a frame, spilled into the page's
 * scroll box, and the page drew 6 px scrollbars that moved the drawing's whole top bar 6 px left
 * (the walkthrough layout spec, about half its CI runs). Node has no layout, so the elements and
 * the observer here are stand-ins that carry only what the hook reads and writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachSettledSize, SETTLE_MS } from '../../web/src/components/drawing/settled-size';

interface Box { style: Record<string, string>; dataset: Record<string, string>; clientWidth: number; clientHeight: number; offsetWidth: number; offsetHeight: number }
const box = (w: number, h: number): Box => ({ style: {}, dataset: {}, clientWidth: w, clientHeight: h, offsetWidth: w, offsetHeight: h });

let observers: Array<() => void> = [];
let frames: Array<() => void> = [];
let now = 1_000;

beforeEach(() => {
  vi.useFakeTimers();
  observers = [];
  frames = [];
  now = 1_000;
  vi.stubGlobal('ResizeObserver', class {
    private readonly cb: () => void;
    constructor(cb: () => void) { this.cb = cb; }
    observe() { observers.push(this.cb); }
    disconnect() { observers = observers.filter((c) => c !== this.cb); }
  });
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { if (id > 0) frames[id - 1] = () => {}; });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The box takes a new size: the observer is told, in the frame the page laid it out. */
function resize(host: Box, w: number, h: number, after = SETTLE_MS) {
  now += after;
  vi.advanceTimersByTime(after);
  host.clientWidth = w; host.clientHeight = h; host.offsetWidth = w; host.offsetHeight = h;
  for (const cb of observers) cb();
}
function nextFrame() {
  const run = frames;
  frames = [];
  for (const f of run) f();
}

describe('the editor frame and its box', () => {
  it('clips the frame from the start, through a held change and after it', () => {
    const host = box(808, 735);
    const inner = box(808, 735);
    inner.style.width = '808px'; inner.style.height = '735px';
    const stop = attachSettledSize(host as unknown as HTMLElement, inner as unknown as HTMLElement);
    expect(host.style.overflow).toBe('clip');

    // A window narrowed after a quiet moment: until the next frame the frame keeps its wider size.
    resize(host, 760, 691);
    expect(inner.style.width).toBe('808px');
    expect(host.style.overflow, 'a frame wider than its box spilled into the page').toBe('clip');
    nextFrame();
    expect({ w: inner.style.width, h: inner.style.height }).toEqual({ w: '760px', h: '691px' });

    // A divider dragged: the frame is held at its last size while the changes go on.
    resize(host, 700, 691);
    nextFrame();
    expect(inner.style.width).toBe('700px');
    resize(host, 640, 691, 16);
    resize(host, 600, 691, 16);
    nextFrame();
    expect(host.dataset.resizing).toBe('true');
    expect(inner.style.width).toBe('700px');
    expect(host.style.overflow, 'a held frame spilled into the page').toBe('clip');

    // Once the changes stop it follows, and the box still clips it.
    vi.advanceTimersByTime(SETTLE_MS);
    nextFrame();
    expect({ w: inner.style.width, resizing: host.dataset.resizing ?? null, overflow: host.style.overflow }).toEqual({ w: '600px', resizing: null, overflow: 'clip' });
    stop();
  });

  it('gives the box its own overflow back when it stops', () => {
    const host = box(400, 300);
    host.style.overflow = 'visible';
    const stop = attachSettledSize(host as unknown as HTMLElement, box(400, 300) as unknown as HTMLElement);
    expect(host.style.overflow).toBe('clip');
    stop();
    expect(host.style.overflow).toBe('visible');
    expect(observers).toEqual([]);
  });

  it('follows a box shown again at once, never left blank', () => {
    const host = box(400, 300);
    const inner = box(0, 0);
    attachSettledSize(host as unknown as HTMLElement, inner as unknown as HTMLElement);
    resize(host, 500, 300);
    resize(host, 520, 300, 16);
    nextFrame();
    expect(inner.style.width).toBe('520px');
    expect(host.dataset.resizing).toBeUndefined();
  });
});
