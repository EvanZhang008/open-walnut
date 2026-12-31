import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
vi.mock('../../web/src/utils/log', () => ({ log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { log } from '../../web/src/utils/log';
const budgetRecord = vi.hoisted(() => vi.fn());
/** clientBudgets().afterPaint: at once by default; a test that times the drawn frame queues it. */
const paints = vi.hoisted(() => ({ queue: null as Array<() => void> | null }));
/** The page's resource timing for the whole file: the module watches it from its first open on. */
const timing = vi.hoisted(() => {
  const held = { deliver: (_entries: Array<{ name: string; startTime: number; requestStart?: number; responseEnd: number }>) => {}, original: globalThis.PerformanceObserver };
  (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = class {
    constructor(cb: (list: { getEntries: () => unknown[] }) => void) { held.deliver = (entries) => cb({ getEntries: () => entries }); }
    observe() {}
  };
  return held;
});
afterAll(() => { (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver = timing.original; });
/** What runs before the page's last report (pagehide). */
const lastWords = vi.hoisted(() => [] as Array<() => void>);
vi.mock('../../web/src/utils/client-budgets', async (orig) => ({ ...(await orig<Record<string, unknown>>()), beforeLastReport: (then: () => void) => { lastWords.push(then); },
  clientBudgets: () => ({ record: budgetRecord,
    afterPaint: (then: (at: number) => void) => { const run = () => then(performance.now()); if (paints.queue) paints.queue.push(run); else run(); } }) }));
import { beginSessionOpen, noteSessionOpenSource, noteSessionReadHeld, observeSessionOpen, hasVisibleSessionContent, hasReadableOpenRows, sessionOpenStageRecorder, noteFullReadCut, sessionOpenCurrentRecorder, rowsChange, noteGrowthDrawn, noteGrowthStep, noteSessionRowsSettled } from '../../web/src/utils/session-open-latency';

import { personWaits, resetPressServedForTests } from '../../web/src/utils/press-served';

const stops: Array<() => void> = [];
// A panel's cleanup ends its open in a microtask (a left row): it runs before the globals go.
afterEach(async () => { stops.splice(0).forEach(stop => stop()); await Promise.resolve(); paints.queue = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); resetPressServedForTests(); });

function harness() {
  vi.useFakeTimers();
  const window = new EventTarget() as EventTarget & { setTimeout: typeof setTimeout };
  window.setTimeout = setTimeout;
  const document = new EventTarget() as EventTarget & { visibilityState: string };
  document.visibilityState = 'visible';
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('innerHeight', 900);
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('navigator', { userAgent: 'Test WebKit' });
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible', display: 'block', opacity: '1' }));
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  let mutate = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: () => void) { mutate = cb; }
    observe() {} disconnect = disconnect;
  });
  let intersect = () => {};
  const intersectionDisconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: () => void) { intersect = cb; }
    observe() {} disconnect = intersectionDisconnect;
  });
  let visible = false;
  let offscreen = false;
  const box = { width: 300, height: 80, top: 100, bottom: 180, left: 0, right: 300 };
  const panel = {
    getBoundingClientRect: () => offscreen ? { ...box, left: 2000, right: 2300 } : { ...box, height: 800, bottom: 900 },
    querySelector: () => null,
    querySelectorAll: (selector: string) => visible && selector.includes('> .markdown-body') ? [{ textContent: 'Latest answer', getBoundingClientRect: () => box }] : [],
  } as unknown as HTMLElement;
  return { panel, document, window, disconnect, intersectionDisconnect,
    offscreen(value: boolean) { offscreen = value; },
    intersect() { intersect(); },
    show() { visible = true; mutate(); },
    paint(ms: number) { now = ms; frames.splice(0).forEach(cb => cb(ms)); },
  };
}

describe('chat open measurement', () => {
  it('every history-source notification uses the full session id, never its diagnostic prefix', () => {
    const hook = fs.readFileSync('web/src/hooks/useSessionHistory.ts', 'utf8');
    const calls = [...hook.matchAll(/noteSessionOpenSource\(([^,]+),/g)];
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(call => call[1].trim() === 'sessionId')).toBe(true);
  });

  it('notices and an acknowledgement alone are not readable content', () => {
    expect(hasReadableOpenRows([{ role: 'assistant', text: '<walnut-turn status="agent-ack"/>', timestamp: '' }])).toBe(false);
    expect(hasReadableOpenRows([{ role: 'assistant', text: 'Latest answer', timestamp: '' }])).toBe(true);
  });

  it('tool and thinking rows alone do not satisfy the conversational body selector', () => {
    const h = harness();
    const tool = { textContent: 'Ran a command', getBoundingClientRect: () => ({ width: 300, height: 40, top: 100, bottom: 140, left: 0, right: 300 }) };
    h.panel.querySelectorAll = ((selector: string) => selector.includes('> .markdown-body') ? [] : [tool]) as typeof h.panel.querySelectorAll;
    expect(hasVisibleSessionContent(h.panel)).toBe(false);
  });

  it('the timeout starts at the click even if no panel ever mounts', async () => {
    const h = harness();
    beginSessionOpen('metric-no-panel', 'org-node');
    h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ ms: 30_000, outcome: 'timeout', entry: 'org-node' }));
  });

  it('mount-only opens do not inherit the previous source classification', () => {
    const h = harness();
    noteSessionOpenSource('metric-mount', 'network');
    stops.push(observeSessionOpen(h.panel, 'metric-mount', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ source: 'unknown', entry: 'mount' }));
  });

  it('records first stage offsets without changing the click-to-paint total', () => {
    const h = harness();
    beginSessionOpen('metric-stages', 'home-column');
    const stage = sessionOpenStageRecorder('metric-stages');
    h.paint(20); stage('historyEffect'); stage('idbStart');
    h.paint(420); stage('idbReady'); stage('historyReady');
    stage('historyAdopted');
    h.paint(440); stage('historyReady');
    noteSessionOpenSource('metric-stages', 'idb');
    stops.push(observeSessionOpen(h.panel, 'metric-stages', () => 'claude'));
    h.show(); h.paint(1000); h.paint(1016);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      ms: 1016, source: 'idb', stages: { historyEffect: 20, idbStart: 20, idbReady: 420,
        historyReady: 420, historyAdopted: 420, contentDetected: 1000 },
    }));
  });

  it('late stage callbacks cannot annotate a reopened attempt of the same session', () => {
    const h = harness();
    beginSessionOpen('metric-late-stage', 'home-column');
    const old = sessionOpenStageRecorder('metric-late-stage');
    stops.push(observeSessionOpen(h.panel, 'metric-late-stage', () => 'claude'));
    h.paint(20);
    beginSessionOpen('metric-late-stage', 'home-column');
    old('idbReady');
    h.paint(30); sessionOpenStageRecorder('metric-late-stage')('historyReady');
    h.show(); h.paint(100); h.paint(116);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      ms: 96, stages: { historyReady: 10, contentDetected: 80 },
    }));
  });

  describe("a page load's chats show: from then on their full reads wait for no slot", () => {
    /** Two chats in the window: the first still waits for its first screen, the second has its own. */
    const load = () => {
      const h = harness();
      const waiting = { ...h.panel, querySelectorAll: () => [] } as unknown as HTMLElement;
      const close = observeSessionOpen(waiting, 'load-waiting', () => 'claude');
      stops.push(close, observeSessionOpen(h.panel, 'load-shown', () => 'claude'));
      const stage = sessionOpenStageRecorder('load-waiting');
      h.show(); h.paint(100); h.paint(116);
      expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content load-shown'), expect.anything());
      return { close, stage };
    };

    it('not while one in the window still waits for its first screen', () => {
      const { stage } = load();
      stage('historyReady');
      expect(personWaits()).toBe(false);
    });

    it.each(['historyUnreadable', 'firstScreenFailed'] as const)('one that waits for its own full read holds no other back: %s', (what) => {
      load().stage(what);
      expect(personWaits()).toBe(true);
    });

    it('nor does one that is closed before it shows', async () => {
      load().close();
      await Promise.resolve();
      expect(personWaits()).toBe(true);
    });
  });

  it('a recorder created without an open cannot claim a later mount', () => {
    const h = harness();
    const early = sessionOpenStageRecorder('metric-before-mount');
    stops.push(observeSessionOpen(h.panel, 'metric-before-mount', () => 'claude'));
    early('idbReady');
    h.show(); h.paint(100); h.paint(116);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      stages: { contentDetected: 100 },
    }));
  });

  it('mount measurement starts in layout before the passive history read can finish', () => {
    const panel = fs.readFileSync('web/src/components/sessions/SessionPanel.tsx', 'utf8');
    expect(panel).toMatch(/useLayoutEffect\(\(\) => \{\s*const panel = panelRef\.current;[\s\S]*?return observeSessionOpen/);
    const hook = fs.readFileSync('web/src/hooks/useSessionHistory.ts', 'utf8');
    expect(hook).toContain('const stage = sessionOpenStageRecorder(sessionId)');
    expect(hook).toMatch(/stage\('idbStart'\);\s*idbGetHistory\(sessionId\)/);
    expect(hook).toMatch(/if \(cancelled\) return;\s*stage\('idbReady'\)/);
    expect(hook.indexOf('const stage = sessionOpenStageRecorder')).toBeGreaterThan(hook.indexOf('if (version > 0)'));
    expect(hook).toMatch(/const readable = noteReady\(partial\.messages, 'network'\);\s*setMessages\(partial\.messages\);\s*if \(readable\) stage\('historyAdopted'\)/);
    expect(hook).toMatch(/if \(result\.stale\) \{\s*if \(beatsScreen\(result\.messages\)\) \{\s*const readable = noteReady/);
  });

  it('a first host-ready view is cold, not a cached visit', () => {
    const h = harness();
    beginSessionOpen('metric-ready', 'home-column');
    noteSessionOpenSource('metric-ready', 'ready');
    stops.push(observeSessionOpen(h.panel, 'metric-ready', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ cache: 'cold', source: 'ready' }));
  });

  it('measures click to painted content once and keeps the first cache source', () => {
    const h = harness();
    beginSessionOpen('metric-cached', 'home-column');
    noteSessionOpenSource('metric-cached', 'idb');
    stops.push(observeSessionOpen(h.panel, 'metric-cached', () => 'claude'));
    h.paint(10);
    expect(log.info).not.toHaveBeenCalled();
    h.show(); h.paint(100);
    expect(log.info).not.toHaveBeenCalled();
    noteSessionOpenSource('metric-cached', 'network');
    h.paint(116);
    expect(log.info).toHaveBeenCalledExactlyOnceWith('session-open', expect.stringContaining('first content '), expect.objectContaining({
      sessionId: 'metric-cached', ms: 116, source: 'idb', cache: 'cached', outcome: 'content', client: 'browser', userAgent: 'Test WebKit',
    }));
    expect(h.disconnect).toHaveBeenCalled();
  });

  it('an offscreen restored column is not a thirty-second visible loading timeout', async () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-offscreen', () => 'claude'));
    h.show(); h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      outcome: 'not-visible', outsideViewportAtAttach: true, viewportSeen: false, measurementVersion: 3,
    }));
    expect(h.intersectionDisconnect).toHaveBeenCalled();
  });

  it.each([
    ['checkVisibility', (panel: HTMLElement) => { (panel as unknown as { checkVisibility: (o?: { visibilityProperty?: boolean }) => boolean }).checkVisibility = (o) => !o?.visibilityProperty; }],
    ['computed style', () => { vi.stubGlobal('getComputedStyle', () => ({ visibility: 'hidden', display: 'block', opacity: '1' })); }],
    // Experiment stable_chat_scrollers: hidden Home stays visibility: visible (see-through, inert) so
    // its scroll boxes stay; its class says it is away (utils/home-away.ts).
    ['the kept way, by class', (panel: HTMLElement) => { (panel as unknown as { closest: (s: string) => unknown }).closest = (sel) => (sel === '.main-page-wrapper-hidden' ? {} : null); }],
  ])('a chat laid out but hidden by the page (%s) is not a visible timeout (2026-11-14)', async (_how, hide) => {
    // Home stays mounted under visibility:hidden behind /org: its columns keep their boxes.
    const h = harness();
    hide(h.panel);
    stops.push(observeSessionOpen(h.panel, `metric-hidden-page-${_how}`, () => 'claude'));
    h.show(); h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      outcome: 'not-visible', outsideViewportAtAttach: true, viewportSeen: false,
    }));
  });

  it('a chat hidden under a peek after it opened times out as not visible, not as a slow open', async () => {
    // task-board.css hides the chat column's children, not the panel: the history scroller tells.
    const h = harness();
    let peek = false;
    const scroller = { checkVisibility: (o?: { visibilityProperty?: boolean }) => !(peek && o?.visibilityProperty) } as unknown as HTMLElement;
    (h.panel as unknown as { querySelector: (s: string) => unknown }).querySelector = (sel: string) => sel === '.session-history' ? scroller : null;
    stops.push(observeSessionOpen(h.panel, 'metric-hidden-peek', () => 'claude'));
    h.paint(16);
    peek = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      outcome: 'not-visible', hiddenByPage: true,
    }));
  });

  it('the page hides a mounted chat in a way the measurement reads', () => {
    // Each member of the class (a chat kept mounted but not drawn) must hide it in a way
    // chatHiddenByPage() sees. Hidden Home is moved out of the window, with no inherited property
    // (utils/home-away.ts), so the measurement asks for its wrapper by name.
    const rule = (file: string, selector: string) => {
    const css = fs.readFileSync(file, 'utf8');
    const at = css.indexOf(selector);
    expect(at, `${selector} in ${file}`).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };
    // The full-screen peek tab that also hid a mounted chat is gone (2026-11-13, every task link opens on Home).
    expect(rule('web/src/styles/globals.css', '.main-page-wrapper-hidden {')).toMatch(/transform:\s*translate\(-\d+px,\s*-\d+px\)/);
    const src = fs.readFileSync('web/src/utils/session-open-latency.ts', 'utf8');
    expect(src.slice(src.indexOf('function hiddenByStyle'))).toMatch(/^function hiddenByStyle[^{]*\{[^}]*?if \(insideAwayHome\(el\)\) return true;/);
  });

  it('intersection changes reveal an existing body without a DOM mutation and retain the original total', () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-intersection', () => 'claude'));
    h.show(); h.paint(100);
    expect(log.info).not.toHaveBeenCalled();
    h.offscreen(false); h.intersect(); h.paint(5000); h.paint(5016);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({
      ms: 5016, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 5000,
    }));
  });

  it.each(['scroll', 'resize'])('%s checks existing content without a DOM mutation', event => {
    const h = harness();
    stops.push(observeSessionOpen(h.panel, `metric-geometry-${event}`, () => 'claude'));
    h.show(); h.offscreen(true); h.paint(100);
    h.offscreen(false); h.window.dispatchEvent(new Event(event)); h.paint(200); h.paint(216);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.any(String), expect.objectContaining({ ms: 216, outcome: 'content' }));
  });

  it('a hidden page or empty timeline never counts as content and times out explicitly', async () => {
    const h = harness();
    beginSessionOpen('metric-hidden', 'ask-slot');
    noteSessionOpenSource('metric-hidden', 'preview');
    stops.push(observeSessionOpen(h.panel, 'metric-hidden', () => 'codex'));
    h.document.visibilityState = 'hidden';
    h.show(); h.paint(100); h.paint(116);
    expect(hasVisibleSessionContent(h.panel)).toBe(false);
    expect(log.info).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ source: 'preview', cache: 'cold', outcome: 'timeout', hiddenDuringOpen: true }));
  });

  it('closing or switching before paint does not report a successful open', () => {
    const h = harness();
    beginSessionOpen('metric-switch', 'org-node');
    const stop = observeSessionOpen(h.panel, 'metric-switch', () => 'claude');
    h.show(); h.paint(100); stop(); h.paint(116);
    expect(log.info).not.toHaveBeenCalled();
  });

  it('StrictMode setup cleanup setup keeps the click clock and classification', async () => {
    const h = harness();
    beginSessionOpen('metric-strict', 'home-column');
    noteSessionOpenSource('metric-strict', 'ready');
    const stop = observeSessionOpen(h.panel, 'metric-strict', () => 'claude');
    stop();
    stops.push(observeSessionOpen(h.panel, 'metric-strict', () => 'claude', false));
    await Promise.resolve();
    h.show(); h.paint(100); h.paint(116);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ ms: 116, entry: 'home-column', cache: 'cold' }));
  });

  it('moving a session between panels keeps its click clock across cleanup', async () => {
    const h = harness();
    beginSessionOpen('metric-move', 'org-node');
    const stop = observeSessionOpen(h.panel, 'metric-move', () => 'claude');
    stop();
    stops.push(observeSessionOpen(h.panel, 'metric-move', () => 'claude'));
    await Promise.resolve();
    h.show(); h.paint(200); h.paint(216);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ ms: 216, entry: 'org-node' }));
  });

  it('a real unmount cancels the timeout rather than reporting a slow open', async () => {
    const h = harness();
    beginSessionOpen('metric-closed', 'org-node');
    observeSessionOpen(h.panel, 'metric-closed', () => 'claude')();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    // No first-content row: the open was left, and says so once (chatCurrent's `left` row).
    expect(vi.mocked(log.info).mock.calls.map(c => c[1])).toEqual([expect.stringMatching(/^left metric-closed open \d+$/)]);
    expect(vi.mocked(log.info).mock.calls[0][2]).toMatchObject({ phase: 'before-content', entry: 'org-node' });
  });

  it('reopening an already mounted panel records a new attempt without repeated live-mutation logs', () => {
    const h = harness();
    beginSessionOpen('metric-reopen', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'metric-reopen', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    beginSessionOpen('metric-reopen', 'home-column');
    noteSessionOpenSource('metric-reopen', 'memory');
    h.paint(200); h.paint(216);
    // Two first-content rows, one an open; the first open's wait for its history goes on (its start kept).
    const firsts = vi.mocked(log.info).mock.calls.filter(c => String(c[1]).startsWith('first content '));
    expect(firsts).toHaveLength(2);
    expect(firsts[1][2]).toMatchObject({ ms: 100, source: 'memory', cache: 'cached' });
    expect(vi.mocked(log.info).mock.calls.filter(c => !String(c[1]).startsWith('first content '))).toEqual([]);
  });
});

// A panel that mounts out of sight and shows later logs one open record, with where it was as it
// mounted and when it was first seen (observeSessionOpen reads that at the mount). Case by case, without
// the page loads of session-open-instant.spec.ts, whose offscreen reload checks the first case. Moving
// the mount's read to the frame (2026-12-13) changed three of these records: a page hidden at the mount
// left the chat unseen, or seen late, and a panel in the window by its first frame read as never out.
describe('an offscreen panel revealed later', () => {
  const record = () => vi.mocked(log.info).mock.calls.filter(c => c[0] === 'session-open').map(c => c[2] as Record<string, unknown>);

  it('out of the window at the mount and in its first frame, shown by a resize: one record, seen when shown', () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-resize', () => 'claude'));
    h.show(); h.paint(100);
    expect(record(), 'nothing while out of the window').toEqual([]);
    h.offscreen(false); h.window.dispatchEvent(new Event('resize')); h.paint(5000); h.paint(5016);
    expect(record()).toEqual([expect.objectContaining({
      outcome: 'content', ms: 5016, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 5000, hiddenDuringOpen: false,
    })]);
  });

  it('mounted while the page is hidden, its content there: seen in the first frame once the page shows', () => {
    const h = harness();
    h.document.visibilityState = 'hidden';
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-hidden-mount', () => 'claude'));
    h.show();
    // No frames while hidden; the page shows, and its first frame draws the chat.
    h.document.visibilityState = 'visible'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(16); h.paint(32);
    expect(record()).toEqual([expect.objectContaining({
      outcome: 'content', ms: 32, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 16,
    })]);
  });

  it('mounted while the page is hidden, its content later: seen in the first frame once the page shows', () => {
    const h = harness();
    h.document.visibilityState = 'hidden';
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-hidden-later', () => 'claude'));
    h.document.visibilityState = 'visible'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(16);
    h.show(); h.paint(100); h.paint(116);
    expect(record()).toEqual([expect.objectContaining({
      outcome: 'content', ms: 116, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 16,
    })]);
  });

  it('shown while the page is hidden: one record once the page shows, as a hidden open', () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-while-hidden', () => 'claude'));
    h.show(); h.paint(16);
    h.document.visibilityState = 'hidden'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.offscreen(false); h.window.dispatchEvent(new Event('resize'));
    // No frames while hidden.
    h.document.visibilityState = 'visible'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(5000); h.paint(5016);
    expect(record()).toEqual([
      // Its wait for the history, never in the window when the tab went: no one's, and over; back
      // on the tab, the chat waits again (a restore), current with its first content.
      expect.objectContaining({ phase: 'hidden', excluded: 'not-visible', counted: [] }),
      expect.objectContaining({ outcome: 'content', ms: 5016, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 5000, hiddenDuringOpen: true }),
      expect.objectContaining({ entry: 'restore', noRead: true }),
    ]);
  });

  it('never shown: a not-visible timeout, never a slow open', async () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-never', () => 'claude'));
    h.show(); h.paint(100);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(record()).toEqual([expect.objectContaining({ outcome: 'not-visible', outsideViewportAtAttach: true, viewportSeen: false })]);
  });

  it('out of the window at the mount, in it by its first frame: one record, seen in that frame', () => {
    const h = harness(); h.offscreen(true);
    stops.push(observeSessionOpen(h.panel, 'metric-reveal-before-frame', () => 'claude'));
    h.offscreen(false); h.show(); h.paint(100); h.paint(116);
    expect(record()).toEqual([expect.objectContaining({
      outcome: 'content', ms: 116, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 100,
    })]);
  });
});

describe('chat open: click to current', () => {
  it('logs a current row after first content, with the click-to-current time and what the full read kept', () => {
    const h = harness();
    beginSessionOpen('metric-current', 'home-column');
    const current = sessionOpenCurrentRecorder('metric-current');
    noteSessionOpenSource('metric-current', 'snapshot');
    stops.push(observeSessionOpen(h.panel, 'metric-current', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    h.paint(2400);
    current({ rowsBefore: 40, rowsAfter: 400, keptRows: 40, outcome: 'current' });
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('current metric-current open'), expect.objectContaining({
      ms: 2400, firstMs: 116, source: 'snapshot', rowsBefore: 40, rowsAfter: 400, keptRows: 40, outcome: 'current',
    }));
    vi.mocked(log.info).mockClear();
    current({ rowsBefore: 1, rowsAfter: 1, keptRows: 1, outcome: 'current' });
    expect(log.info).not.toHaveBeenCalled();
  });

  it('a full read that lands before first content is a stage, and no later read logs a current row for that open', () => {
    const h = harness();
    beginSessionOpen('metric-current-early', 'home-column');
    const first = sessionOpenCurrentRecorder('metric-current-early');
    h.paint(300);
    first({ rowsBefore: 0, rowsAfter: 10, keptRows: 0, outcome: 'current' });
    // A second surface's read of the same session, started while the open is in progress.
    const second = sessionOpenCurrentRecorder('metric-current-early');
    stops.push(observeSessionOpen(h.panel, 'metric-current-early', () => 'claude'));
    h.show(); h.paint(320); h.paint(336);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({
      stages: expect.objectContaining({ historyCurrent: 300 }),
    }));
    vi.mocked(log.info).mockClear();
    h.paint(5000);
    second({ rowsBefore: 10, rowsAfter: 10, keptRows: 10, outcome: 'current' });
    expect(log.info).not.toHaveBeenCalled();
  });

  it("a reopen before the history was current is the same open: the read sent for it ends it, from its first start; a recorder made with no open is silent", () => {
    const h = harness();
    beginSessionOpen('metric-current-reopen', 'home-column');
    const old = sessionOpenCurrentRecorder('metric-current-reopen');
    stops.push(observeSessionOpen(h.panel, 'metric-current-reopen', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    beginSessionOpen('metric-current-reopen', 'home-column');
    h.paint(200); h.paint(216);
    vi.mocked(log.info).mockClear();
    h.paint(900);
    old({ rowsBefore: 1, rowsAfter: 2, keptRows: 1, outcome: 'current' });
    expect(vi.mocked(log.info).mock.calls.map(c => [String(c[1]).split(' ')[0], (c[2] as { currentMs?: number }).currentMs, (c[2] as { firstMs?: number }).firstMs]))
      .toEqual([['current', 900, 116]]);
    vi.mocked(log.info).mockClear();
    sessionOpenCurrentRecorder('metric-current-none')({ rowsBefore: 1, rowsAfter: 1, keptRows: 1, outcome: 'current' });
    expect(log.info).not.toHaveBeenCalled();
  });

  it('kept rows count shown rows the new list still holds by id, and the lost ones are named', () => {
    const change = rowsChange([{ msgId: 'a', role: 'user', timestamp: 't0' }, { msgId: 'b' }, {}], [{ msgId: 'b' }, { msgId: 'c' }], 'current');
    expect(change).toEqual({ rowsBefore: 3, rowsAfter: 2, keptRows: 1, outcome: 'current',
      lost: [{ at: 0, role: 'user', msgId: 'a', timestamp: 't0' }] });
    expect(rowsChange([{ msgId: 'a' }], [{ msgId: 'a' }], 'current')).not.toHaveProperty('lost');
  });

  it('a send renamed across a seam (take time vs enqueue time, 1 ms apart) is kept, not lost', () => {
    // 2026-11-19 (the Mac app): queue-…320Z from a window that held only the take, then queue-…321Z
    // once the enqueue was in the read: the same message on screen, reported as lost.
    const sent = (ts: string) => ({ msgId: `queue-${ts}`, role: 'user', timestamp: ts, text: 'a trigger message' });
    const change = rowsChange([sent('2026-11-18T19:47:26.320Z')], [sent('2026-11-18T19:47:26.321Z')], 'current');
    expect(change.keptRows).toBe(1);
    expect(change).not.toHaveProperty('lost');
    const far = rowsChange([sent('2026-11-18T19:47:26.320Z')], [sent('2026-11-18T19:47:36.320Z')], 'current');
    expect(far.lost).toHaveLength(1);
  });
});

describe('the chat-open speed budget', () => {
  const opened = () => budgetRecord.mock.calls.filter(([name]) => name === 'chatOpen').map(([, ms]) => ms as number);

  it('a person\'s slow open counts, its read never answered: the 30 s timeout is a sample', async () => {
    const h = harness();
    beginSessionOpen('budget-slow', 'home-column');
    h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opened()).toEqual([30_000]);
  });

  it('an open with nothing to show is no sample: only tool runs, a failed read, or the empty state', async () => {
    const h = harness();
    beginSessionOpen('budget-tools-only', 'home-column');
    sessionOpenStageRecorder('budget-tools-only')('historyUnreadable');
    beginSessionOpen('budget-failed', 'home-column');
    sessionOpenCurrentRecorder('budget-failed')({ rowsBefore: 0, rowsAfter: 0, keptRows: 0, outcome: 'error' });
    beginSessionOpen('budget-empty', 'home-column');
    (h.panel as unknown as { querySelector: (s: string) => unknown }).querySelector = (s: string) => (s === '.session-history-empty' ? {} : null);
    stops.push(observeSessionOpen(h.panel, 'budget-empty', () => 'claude'));
    h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content budget-empty'), expect.objectContaining({ outcome: 'timeout' }));
    expect(opened()).toEqual([]);
  });

  it('rows adopted but slow to paint still count, and a boot mount never does', async () => {
    const h = harness();
    beginSessionOpen('budget-adopted', 'home-column');
    sessionOpenStageRecorder('budget-adopted')('historyUnreadable');
    sessionOpenStageRecorder('budget-adopted')('historyAdopted');
    stops.push(observeSessionOpen(h.panel, 'budget-mount', () => 'claude'));
    h.paint(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opened()).toEqual([30_000]);
  });
});

// The chat-current budgets (2026-12-19): chatOpen ends at one message body on screen, often a
// cached or first-screen row with the rest still to come, and an open left before it had no sample
// and no row. chatCurrent ends where he stops waiting: the frame that drew the open's full read.
describe('the chat-current budgets', () => {
  const samples = (name: string) => budgetRecord.mock.calls.filter(([n]) => n === name).map(([, ms]) => Math.round(ms as number));
  const rows = (kind: string) => vi.mocked(log.info).mock.calls
    .filter(c => c[0] === 'session-open' && String(c[1]).startsWith(`${kind} `)).map(c => c[2] as Record<string, unknown>);
  const change = { rowsBefore: 40, rowsAfter: 400, keptRows: 40, outcome: 'current' as const };

  it('a click is current at the frame after the commit that put its full read on screen', () => {
    const h = harness();
    paints.queue = [];
    beginSessionOpen('cur-click', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-click', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-click');
    h.show(); h.paint(100); h.paint(116);
    expect(samples('chatOpen')).toEqual([116]);
    h.paint(900);
    let commit: (() => void) | undefined;
    read(change, (then) => { commit = then; });
    expect(samples('chatCurrent'), 'not before its commit').toEqual([]);
    h.paint(950); commit!();
    expect(samples('chatCurrent'), 'not before that frame is drawn').toEqual([]);
    h.paint(980); paints.queue.splice(0).forEach(run => run());
    expect(samples('chatCurrent')).toEqual([980]);
    expect(rows('current')).toEqual([expect.objectContaining({ ms: 900, drawnMs: 980, currentMs: 980, firstMs: 116, entry: 'home-column',
      counted: ['chatCurrent'], measurementVersion: 3, rowsAfter: 400 })]);
    expect(samples('chatCurrentMount')).toEqual([]);
  });

  describe('an answer the server held from before the click, its host asked after it', () => {
    /** A click, its first content at 116, the held page landed at 300 and drawn at 340, `read` as the page's reads. */
    const heldOpen = (sid: string) => {
      const h = harness();
      paints.queue = [];
      beginSessionOpen(sid, 'home-column');
      const stop = observeSessionOpen(h.panel, sid, () => 'claude');
      stops.push(stop);
      const read = sessionOpenCurrentRecorder(sid);
      h.show(); h.paint(100); h.paint(116); h.paint(300);
      const ask = read.held(change, (then) => then())!;
      const drawn = (at: number) => { h.paint(at); paints.queue!.splice(0).forEach(run => run()); };
      drawn(340);
      return { h, ask, drawn, stop };
    };

    it('nothing new: one row, current when it was drawn, the ask not in it', () => {
      const { h, ask } = heldOpen('held-same');
      expect(rows('current'), 'not before its host said').toEqual([]);
      h.paint(800); ask.asked('same');
      expect(rows('current')).toEqual([expect.objectContaining({ ms: 300, landedMs: 300, drawnMs: 340, currentMs: 340, held: true, measurementVersion: 3 })]);
      expect(rows('current')[0]).not.toHaveProperty('heldShort');
      expect(rows('current')[0]).not.toHaveProperty('heldUnasked');
      expect(samples('chatCurrent')).toEqual([340]);
    });

    it('something was missing: current when that is drawn, and the row says so', () => {
      const { h, ask, drawn } = heldOpen('held-short');
      h.paint(800); ask.asked('short');
      drawn(820);
      expect(rows('current')).toEqual([]);
      h.paint(1_200); ask.read(true, (then) => then());
      expect(rows('current')).toEqual([]);
      drawn(1_240);
      expect(rows('current')).toEqual([expect.objectContaining({ ms: 1_200, landedMs: 1_200, drawnMs: 1_240, currentMs: 1_240, held: true, heldShort: true, heldLandedMs: 300 })]);
      expect(samples('chatCurrent')).toEqual([1_240]);
    });

    it('what it lacked in before it was drawn itself: current when that is drawn, never at the page\'s own draw', () => {
      for (const later of [false, true]) {
        vi.mocked(log.info).mockClear(); budgetRecord.mockClear();
        const sid = `held-early-${later}`;
        const h = harness();
        paints.queue = [];
        beginSessionOpen(sid, 'home-column');
        stops.push(observeSessionOpen(h.panel, sid, () => 'claude'));
        const read = sessionOpenCurrentRecorder(sid);
        h.show(); h.paint(100); h.paint(116); h.paint(300);
        const ask = read.held(change, (then) => then())!;
        h.paint(320); ask.asked('short');
        // The whole chat may be read for it: the page's own draw comes between.
        if (!later) ask.read(true, (then) => then());
        const own = paints.queue!.splice(0, 1);
        h.paint(340); own[0]!();
        expect(rows('current')).toEqual([]);
        if (later) { h.paint(900); ask.read(true, (then) => then()); }
        const at = later ? 940 : 360;
        h.paint(at); paints.queue!.splice(0).forEach(run => run());
        expect(rows('current')).toEqual([expect.objectContaining({ currentMs: at, drawnMs: at, held: true, heldShort: true, heldLandedMs: 300 })]);
      }
    });

    it('its host did not say: nothing is claimed until a read reaches it', () => {
      const back = heldOpen('held-back');
      back.h.paint(800); back.ask.asked('failed');
      back.h.paint(9_000); expect(rows('current')).toEqual([]);
      back.ask.read(false);
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 340, held: true, failedReads: 1 })]);
    });

    it('its host did not say, and what a later read brings is new: current then', () => {
      const { h, ask, drawn } = heldOpen('held-later');
      h.paint(800); ask.asked('failed');
      h.paint(9_000); ask.read(true, (then) => then());
      drawn(9_040);
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 9_040, held: true, heldShort: true, failedReads: 1 })]);
    });

    it('its host never says: no slow open of anyone, whether he stays or leaves, and the row says why and when it was drawn', async () => {
      const said = { excluded: 'held-unanswered', counted: [], held: true, heldDrawnMs: 340, failedReads: 2 };
      const stays = heldOpen('held-silent');
      stays.h.paint(800); stays.ask.asked('failed'); stays.ask.asked('failed');
      stays.h.paint(120_000); await vi.advanceTimersByTimeAsync(120_000);
      expect(rows('not current')).toEqual([expect.objectContaining({ ...said, outcome: 'read-failed' })]);
      const leaves = heldOpen('held-silent-left');
      leaves.h.paint(800); leaves.ask.asked('failed'); leaves.ask.asked('failed');
      leaves.h.paint(40_000); leaves.stop(); await Promise.resolve();
      expect(rows('left')).toEqual([expect.objectContaining(said)]);
      for (const budget of ['chatCurrent', 'chatCurrentMount', 'chatLeft']) expect(samples(budget)).toEqual([]);
    });

    it('its host said what was missing, then no read brought it: as any open whose reads failed', async () => {
      const { h, ask } = heldOpen('held-short-silent');
      h.paint(800); ask.asked('short'); ask.asked('failed');
      h.paint(120_000); await vi.advanceTimersByTimeAsync(120_000);
      expect(rows('not current')).toEqual([expect.objectContaining({ outcome: 'read-failed', excluded: 'read-failed', counted: [], heldShort: true, failedReads: 1 })]);
      expect(samples('chatCurrent')).toEqual([]);
    });

    it('its rows never drawn: a slow open, though its host says nothing either', async () => {
      const h = harness();
      paints.queue = [];
      beginSessionOpen('held-undrawn', 'home-column');
      stops.push(observeSessionOpen(h.panel, 'held-undrawn', () => 'claude'));
      const read = sessionOpenCurrentRecorder('held-undrawn');
      h.show(); h.paint(100); h.paint(116); h.paint(300);
      const done = noteSessionReadHeld('held-undrawn');
      read.held(change, () => {})!.asked('failed');
      h.paint(120_000); await vi.advanceTimersByTimeAsync(120_000);
      done();
      expect(rows('not current')).toEqual([expect.objectContaining({ outcome: 'timeout', counted: ['chatCurrent'] })]);
    });

    it('left while the ask is out: current at its draw, said to be unasked; left once the ask failed or it was short: a left row', async () => {
      const out = heldOpen('held-left');
      out.h.paint(400); out.stop(); await Promise.resolve();
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 340, held: true, heldUnasked: true })]);
      out.ask.asked('short'); out.ask.read(true);
      expect(rows('current')).toHaveLength(1);
      for (const [sid, answer] of [['held-left-failed', 'failed'], ['held-left-short', 'short']] as const) {
        vi.mocked(log.info).mockClear();
        const one = heldOpen(sid);
        one.h.paint(500); one.ask.asked(answer); one.h.paint(600); one.stop(); await Promise.resolve();
        expect(rows('current')).toEqual([]);
        expect(rows('left')).toEqual([expect.objectContaining({ phase: 'before-current', waitedMs: 600, held: true, ...(answer === 'short' ? { heldShort: true } : { failedReads: 1 }) })]);
      }
    });

    it('a newer read of the chat takes the place of the ask: current at its draw, said to be unasked', () => {
      const { h, ask } = heldOpen('held-turn');
      h.paint(500); ask.drop();
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 340, held: true, heldUnasked: true })]);
    });

    it('any other open says nothing of it', () => {
      const h = harness();
      beginSessionOpen('held-not', 'home-column');
      stops.push(observeSessionOpen(h.panel, 'held-not', () => 'claude'));
      h.show(); h.paint(100); h.paint(116); h.paint(300);
      sessionOpenCurrentRecorder('held-not')(change);
      expect(Object.keys(rows('current')[0]!).filter((k) => k.startsWith('held'))).toEqual([]);
    });
  });

  it('a full read drawn before the first content: current at the first content', () => {
    const h = harness();
    beginSessionOpen('cur-early', 'org-node');
    sessionOpenCurrentRecorder('cur-early')(change);
    stops.push(observeSessionOpen(h.panel, 'cur-early', () => 'claude'));
    h.show(); h.paint(300); h.paint(316);
    expect(samples('chatCurrent')).toEqual([316]);
  });

  it("a page's own mount and a restore are chatCurrentMount, never chatCurrent", () => {
    const h = harness();
    stops.push(observeSessionOpen(h.panel, 'cur-mount', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-mount');
    h.show(); h.paint(100); h.paint(116);
    h.paint(500); read(change);
    beginSessionOpen('cur-restore', 'restore');
    stops.push(observeSessionOpen(h.panel, 'cur-restore', () => 'claude'));
    sessionOpenCurrentRecorder('cur-restore')(change);
    h.paint(600); h.paint(616);
    expect(samples('chatCurrentMount')).toEqual([500, 116]);
    expect(samples('chatCurrent')).toEqual([]);
  });

  it('leaving before the first content logs a left row and a chatLeft sample; over the budget it is chatCurrent too', async () => {
    const h = harness();
    beginSessionOpen('cur-left-quick', 'home-column');
    const quick = observeSessionOpen(h.panel, 'cur-left-quick', () => 'claude');
    h.paint(300); quick(); await Promise.resolve();
    beginSessionOpen('cur-left-slow', 'home-column');
    const slow = observeSessionOpen(h.panel, 'cur-left-slow', () => 'claude');
    h.paint(1_800); slow(); await Promise.resolve();
    expect(rows('left')).toEqual([
      expect.objectContaining({ sessionId: 'cur-left-quick', phase: 'before-content', waitedMs: 300, counted: ['chatLeft'] }),
      expect.objectContaining({ sessionId: 'cur-left-slow', phase: 'before-content', waitedMs: 1_500, counted: ['chatLeft', 'chatCurrent'] }),
    ]);
    expect(samples('chatLeft')).toEqual([300, 1_500]);
    expect(samples('chatCurrent')).toEqual([1_500]);
    expect(rows('first content'), 'no first content row').toEqual([]);
  });

  it('leaving after the first content, before the full read, is a left row; the read landing later says nothing', async () => {
    const h = harness();
    beginSessionOpen('cur-left-after', 'home-column');
    const stop = observeSessionOpen(h.panel, 'cur-left-after', () => 'claude');
    const read = sessionOpenCurrentRecorder('cur-left-after');
    h.show(); h.paint(100); h.paint(116);
    h.paint(2_500); stop(); await Promise.resolve();
    read(change);
    expect(rows('left')).toEqual([expect.objectContaining({ phase: 'before-current', waitedMs: 2_500, firstMs: 116, counted: ['chatLeft', 'chatCurrent'] })]);
    expect(rows('current')).toEqual([]);
    expect(samples('chatCurrent')).toEqual([2_500]);
  });

  it('a read sent after the first content (held until Home showed) speaks for the open of that moment', () => {
    // Before 2026-12-19 the recorder was made when the history effect began: a read held until
    // shown went out for an open begun meanwhile and wrote no row.
    const h = harness();
    beginSessionOpen('cur-held', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-held', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    h.paint(300);
    const read = sessionOpenCurrentRecorder('cur-held');
    h.paint(800); read(change);
    expect(samples('chatCurrent')).toEqual([800]);
    expect(rows('current')).toEqual([expect.objectContaining({ ms: 800, firstMs: 116, counted: ['chatCurrent'] })]);
  });

  it('an open of a panel already standing: current at its first content with no read on its way, else at that read', () => {
    const h = harness();
    vi.stubGlobal('CSS', { escape: (s: string) => s });
    (h.document as unknown as { querySelector: () => unknown }).querySelector = () => h.panel;
    stops.push(observeSessionOpen(h.panel, 'cur-standing', () => 'claude'));
    h.paint(50);
    beginSessionOpen('cur-standing', 'home-column');
    h.show(); h.paint(100); h.paint(116);
    expect(rows('current')).toEqual([expect.objectContaining({ sessionId: 'cur-standing', currentMs: 66, noRead: true, counted: ['chatCurrent'] })]);
    expect(samples('chatCurrent')).toEqual([66]);
  });

  it("an open starts at the click's own time, not when its handler ran; with no person's event, at the call", () => {
    // 2026-12-19, a fixture in Chromium: the handler ran 36 to 198 ms after the click event.
    const h = harness();
    h.paint(200);
    vi.stubGlobal('event', { type: 'click', isTrusted: true, timeStamp: 40 });
    beginSessionOpen('cur-event', 'home-column');
    vi.stubGlobal('event', { type: 'message', isTrusted: true, timeStamp: 60 });
    beginSessionOpen('cur-no-event', 'org-node');
    vi.stubGlobal('event', undefined);
    sessionOpenCurrentRecorder('cur-event')(change);
    sessionOpenCurrentRecorder('cur-no-event')(change);
    stops.push(observeSessionOpen(h.panel, 'cur-event', () => 'claude'));
    stops.push(observeSessionOpen(h.panel, 'cur-no-event', () => 'claude'));
    h.show(); h.paint(300); h.paint(316);
    expect(samples('chatOpen')).toEqual([276, 116]);
    expect(samples('chatCurrent')).toEqual([276, 116]);
  });

  it("current waits for the chat's rows to stop changing, at the frame after the commit that says so", () => {
    // 2026-12-19, the same fixture: rows went on growing 1.1 to 3.0 s after the full read (the
    // render window's steps, each read again for its written replies).
    const h = harness();
    paints.queue = [];
    const flush = () => paints.queue!.splice(0).forEach(run => run());
    beginSessionOpen('cur-rows', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-rows', () => 'claude'));
    const view = {};
    noteSessionRowsSettled('cur-rows', view, false);
    const read = sessionOpenCurrentRecorder('cur-rows');
    h.show(); h.paint(100); h.paint(116);
    h.paint(800); read(change); h.paint(816); flush();
    expect(samples('chatCurrent'), 'rows still growing').toEqual([]);
    h.paint(2_000); noteSessionRowsSettled('cur-rows', view, true);
    h.paint(2_016); flush();
    expect(samples('chatCurrent')).toEqual([2_016]);
    expect(rows('current')).toEqual([expect.objectContaining({ ms: 800, drawnMs: 816, settledMs: 2_016, currentMs: 2_016 })]);
    noteSessionRowsSettled('cur-rows', view, null);
  });

  it('the current row says how the chat drew its older rows: owed at the first step, steps, their time and the wait in it', () => {
    const h = harness();
    paints.queue = [];
    const flush = () => paints.queue!.splice(0).forEach(run => run());
    beginSessionOpen('cur-grow', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-grow', () => 'claude'));
    const view = {};
    noteSessionRowsSettled('cur-grow', view, false);
    const read = sessionOpenCurrentRecorder('cur-grow');
    h.show(); h.paint(100); h.paint(116);
    read(change); h.paint(132); flush();
    const at = (ms: number, run: () => void) => { h.paint(ms); run(); };
    // Asked for at 116, but nothing grows before the first step: its wait is not counted.
    at(200, () => noteGrowthStep('cur-grow', null, 30, 116));
    at(240, () => noteGrowthDrawn('cur-grow', null));
    at(300, () => noteGrowthStep('cur-grow', null, 18, 240));
    at(330, () => noteGrowthDrawn('cur-grow', null));
    at(430, () => noteGrowthStep('cur-grow', null, 6, 330));
    at(450, () => noteGrowthDrawn('cur-grow', null));
    noteSessionRowsSettled('cur-grow', view, true);
    h.paint(466); flush();
    expect(rows('current')).toEqual([expect.objectContaining({ settledMs: 466, currentMs: 466, growthOwedRows: 30, growthSteps: 3, growthMs: 250, growthWaitMs: 160, measurementVersion: 3 })]);
    // After its end, and for a chat no open waits on, nothing is kept.
    noteGrowthStep('cur-grow', null, 12, 460);
    noteGrowthDrawn('no-open', null);
    expect(rows('current')).toHaveLength(1);
    noteSessionRowsSettled('cur-grow', view, null);
  });

  it('an open whose chat owed no rows says nothing of growth, nor of a chat in another panel', () => {
    const h = harness();
    beginSessionOpen('cur-grow-none', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-grow-none', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-grow-none');
    Object.assign(h.panel, { contains: () => false });
    const elsewhere = {} as Element;
    noteGrowthStep('cur-grow-none', elsewhere, 360, 0);
    noteGrowthDrawn('cur-grow-none', elsewhere);
    h.show(); h.paint(100); h.paint(116);
    h.paint(700); read(change); h.paint(716);
    expect(rows('current')).toHaveLength(1);
    expect(Object.keys(rows('current')[0] as object).filter((k) => k.startsWith('growth'))).toEqual([]);
  });

  it('rows already still at the full read: current at its draw', () => {
    const h = harness();
    beginSessionOpen('cur-rows-still', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-rows-still', () => 'claude'));
    const view = {};
    noteSessionRowsSettled('cur-rows-still', view, true);
    const read = sessionOpenCurrentRecorder('cur-rows-still');
    h.show(); h.paint(100); h.paint(116);
    h.paint(700); read(change);
    expect(samples('chatCurrent')).toEqual([700]);
    noteSessionRowsSettled('cur-rows-still', view, null);
  });

  it("the row says where the read's time went: handed to the queue, the browser's fetch start and its answer", () => {
    const h = harness();
    beginSessionOpen('cur-times', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-times', () => 'claude'));
    h.paint(20);
    const read = sessionOpenCurrentRecorder('cur-times');
    h.show(); h.paint(100); h.paint(116);
    const url = (q: string) => `http://localhost/api/sessions/cur-times/history?${q}`;
    timing.deliver([
      { name: url('source=streams&screen=1&tail=400&turns=10'), startTime: 5, responseEnd: 30 },
      { name: url('tail=400&turns=10&loadingOk=1'), startTime: 420, requestStart: 470, responseEnd: 760 },
      { name: url('tail=84&turns=0&raw=1&loadingOk=1'), startTime: 500, responseEnd: 600 },
    ]);
    h.paint(790); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ sentMs: 20, fetchStartMs: 420, requestStartMs: 470, responseEndMs: 760, fetches: 1, ms: 790 })]);
  });

  it('an open whose read brings the replies as written is timed by that read all the same', () => {
    const h = harness();
    beginSessionOpen('cur-written', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-written', () => 'claude'));
    h.paint(20);
    const read = sessionOpenCurrentRecorder('cur-written');
    h.show(); h.paint(100); h.paint(116);
    const url = (q: string) => `http://localhost/api/sessions/cur-written/history?${q}`;
    timing.deliver([
      { name: url('source=streams&screen=1&tail=400&turns=10&raw=1&written=1'), startTime: 5, responseEnd: 30 },
      { name: url('tail=400&turns=10&raw=1&written=1&loadingOk=1'), startTime: 420, requestStart: 470, responseEnd: 760 },
      { name: url('tail=84&turns=0&raw=1&loadingOk=1'), startTime: 500, responseEnd: 600 },
    ]);
    h.paint(790); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ sentMs: 20, fetchStartMs: 420, requestStartMs: 470, responseEndMs: 760, fetches: 1, ms: 790 })]);
  });

  it('a read cut for a first screen is timed from the ask that was answered, not from the one that was cut', () => {
    const h = harness();
    beginSessionOpen('cur-cut', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-cut', () => 'claude'));
    h.paint(20);
    const read = sessionOpenCurrentRecorder('cur-cut');
    h.show(); h.paint(100); h.paint(116);
    const name = 'http://localhost/api/sessions/cur-cut/history?tail=400&turns=10&loadingOk=1';
    // The first ask is answered "still loading"; the second is cut at 300; the third brings the rows.
    h.paint(300); noteFullReadCut('cur-cut');
    timing.deliver([
      { name, startTime: 21, requestStart: 22, responseEnd: 150 },
      { name, startTime: 160, requestStart: 161, responseEnd: 300 },
      { name, startTime: 640, requestStart: 641, responseEnd: 760 },
    ]);
    h.paint(790); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ sentMs: 20, fetchStartMs: 21, responseEndMs: 760, fetches: 2 })]);
  });

  it('a read cut before any answer is timed from the ask that followed the cut', () => {
    const h = harness();
    beginSessionOpen('cur-cut-first', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-cut-first', () => 'claude'));
    h.paint(20);
    const read = sessionOpenCurrentRecorder('cur-cut-first');
    h.show(); h.paint(100); h.paint(116);
    const name = 'http://localhost/api/sessions/cur-cut-first/history?tail=400&turns=10&loadingOk=1';
    h.paint(300); noteFullReadCut('cur-cut-first');
    timing.deliver([{ name, startTime: 21, requestStart: 22, responseEnd: 299 }, { name, startTime: 640, requestStart: 641, responseEnd: 760 }]);
    h.paint(790); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ sentMs: 20, fetchStartMs: 640, requestStartMs: 641, fetches: 1 })]);
  });

  it('another tab taken during the wait: left at that moment; back, the chat waits again as a restore', () => {
    const h = harness();
    beginSessionOpen('cur-hidden', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-hidden', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-hidden');
    h.show(); h.paint(100); h.paint(116);
    h.paint(1_500);
    h.document.visibilityState = 'hidden'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(40_000);
    h.document.visibilityState = 'visible'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(40_300); read(change);
    expect(rows('left')).toEqual([expect.objectContaining({ phase: 'hidden', waitedMs: 1_500, counted: ['chatLeft', 'chatCurrent'] })]);
    expect(rows('current')).toEqual([expect.objectContaining({ entry: 'restore', currentMs: 300, counted: ['chatCurrentMount'] })]);
    expect(samples('chatCurrent')).toEqual([1_500]);
    expect(samples('chatCurrentMount')).toEqual([300]);
  });

  it('an open begun on a hidden page is no sample, and its row says why', () => {
    const h = harness();
    h.document.visibilityState = 'hidden';
    beginSessionOpen('cur-hidden-start', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-hidden-start', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-hidden-start');
    h.document.visibilityState = 'visible';
    h.show(); h.paint(100); h.paint(116);
    h.paint(900); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ excluded: 'hidden', counted: [] })]);
    expect(samples('chatCurrent')).toEqual([]);
  });
});

// The review of the chat-current clocks (2026-12-19): each way they wrote a wrong sample, alone.
describe('the chat-current clocks stop where the person stopped waiting', () => {
  const samples = (name: string) => budgetRecord.mock.calls.filter(([n]) => n === name).map(([, ms]) => Math.round(ms as number));
  const rows = (kind: string) => vi.mocked(log.info).mock.calls
    .filter(c => c[0] === 'session-open' && String(c[1]).startsWith(`${kind} `)).map(c => c[2] as Record<string, unknown>);
  const change = { rowsBefore: 40, rowsAfter: 400, keptRows: 40, outcome: 'current' as const };
  /** The page a panel is on (RouteShownContext): Home goes behind /org and comes back. */
  const page = () => {
    const fns = new Set<(on: boolean) => void>();
    const sig = { shown: true, watch(fn: (on: boolean) => void) { fns.add(fn); return () => { fns.delete(fn); }; } };
    return { sig, set(on: boolean) { sig.shown = on; fns.forEach(fn => fn(on)); } };
  };

  it('Home left for another page: the open ends then, as left; back, it waits again as a restore, never 30 s or 120 s', async () => {
    const h = harness();
    const home = page();
    beginSessionOpen('rv-away', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-away', () => 'claude', true, home.sig));
    const read = sessionOpenCurrentRecorder('rv-away');
    h.paint(16);
    h.paint(400); home.set(false);
    expect(rows('left')).toEqual([expect.objectContaining({ phase: 'away', waitedMs: 400, counted: ['chatLeft'] })]);
    h.paint(8_000); read(change);
    await vi.advanceTimersByTimeAsync(30_000);
    h.paint(60_000); home.set(true);
    h.show(); h.paint(60_100); h.paint(60_116);
    await vi.advanceTimersByTimeAsync(130_000);
    expect(samples('chatLeft')).toEqual([400]);
    expect(samples('chatCurrent')).toEqual([]);
    expect(rows('current')).toEqual([expect.objectContaining({ entry: 'restore', counted: ['chatCurrentMount'] })]);
    expect(Math.max(...samples('chatCurrentMount'))).toBeLessThan(1_000);
  });

  it('two panels of one chat: the one he opened it in closed before its first content is left then, not 120 s later', async () => {
    const h = harness();
    const other = { ...h.panel } as HTMLElement;
    stops.push(observeSessionOpen(other, 'rv-two', () => 'claude', false));
    beginSessionOpen('rv-two', 'org-node');
    const mine = observeSessionOpen(h.panel, 'rv-two', () => 'claude', false);
    sessionOpenCurrentRecorder('rv-two');
    h.paint(16); h.paint(700); mine(); await Promise.resolve(); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(rows('left')).toEqual([expect.objectContaining({ phase: 'before-content', waitedMs: 700, counted: ['chatLeft'] })]);
    expect(rows('not current')).toEqual([]);
    expect(samples('chatCurrent')).toEqual([]);
  });

  it("rows still: each view of the chat says so for itself; a reader pane closing never speaks for the main view, a view on another page never holds it", () => {
    const h = harness();
    const main = {}; const reader = {}; const elsewhere = {};
    const mainEl = {} as Element; const readerEl = {} as Element; const otherEl = {} as Element;
    (h.panel as unknown as { contains: (el: unknown) => boolean }).contains = (el) => el === mainEl || el === readerEl;
    beginSessionOpen('rv-views', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-views', () => 'claude'));
    noteSessionRowsSettled('rv-views', main, false, mainEl);
    noteSessionRowsSettled('rv-views', reader, true, readerEl);
    noteSessionRowsSettled('rv-views', elsewhere, false, otherEl);
    const read = sessionOpenCurrentRecorder('rv-views');
    h.show(); h.paint(100); h.paint(116);
    h.paint(800); read(change);
    noteSessionRowsSettled('rv-views', reader, null);
    h.paint(900);
    expect(samples('chatCurrent'), 'the main view still grows').toEqual([]);
    h.paint(1_500); noteSessionRowsSettled('rv-views', main, true, mainEl);
    expect(samples('chatCurrent')).toEqual([1_500]);
    noteSessionRowsSettled('rv-views', main, null);
    noteSessionRowsSettled('rv-views', elsewhere, null);
  });

  it('opened again, or remounted, before its history was current: the same open goes on, from its first start and of its kind', () => {
    const h = harness();
    beginSessionOpen('rv-again', 'home-column');
    const first = observeSessionOpen(h.panel, 'rv-again', () => 'claude');
    const read = sessionOpenCurrentRecorder('rv-again');
    h.show(); h.paint(100); h.paint(116);
    h.paint(2_000);
    first(); stops.push(observeSessionOpen(h.panel, 'rv-again', () => 'claude', true));
    beginSessionOpen('rv-again', 'home-column');
    h.paint(2_100); h.paint(2_116);
    h.paint(4_000); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ entry: 'home-column', currentMs: 4_000, firstMs: 116, counted: ['chatCurrent'] })]);
    expect(samples('chatCurrent')).toEqual([4_000]);
    expect(samples('chatCurrentMount')).toEqual([]);
    expect(rows('not current')).toEqual([]);
  });

  it('a full read that failed or brought the last good copy is not current: it waits for one that works, or the cap', async () => {
    const h = harness();
    beginSessionOpen('rv-fail', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-fail', () => 'claude'));
    const failed = sessionOpenCurrentRecorder('rv-fail');
    h.show(); h.paint(100); h.paint(116);
    h.paint(300); failed({ ...change, outcome: 'error' });
    expect(rows('current')).toEqual([]);
    const retry = sessionOpenCurrentRecorder('rv-fail');
    h.paint(2_000); retry(change);
    expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 2_000, failedReads: 1, failedOutcome: 'error', counted: ['chatCurrent'] })]);
    beginSessionOpen('rv-stale', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-stale', () => 'claude'));
    const stale = sessionOpenCurrentRecorder('rv-stale');
    h.paint(2_100); h.paint(2_116);
    stale({ ...change, outcome: 'stale' });
    await vi.advanceTimersByTimeAsync(120_000);
    // Every read of it failed and none is on its way (a host that cannot be reached): no 120 s
    // sample, the row says so with its reads.
    expect(rows('not current')).toEqual([expect.objectContaining({ sessionId: 'rv-stale', outcome: 'read-failed', excluded: 'read-failed', failedOutcome: 'stale', failedReads: 1, counted: [] })]);
    expect(samples('chatCurrent')).toEqual([2_000]);
    // A read still on its way at the cap: a slow read, its sample the cap.
    beginSessionOpen('rv-stale-more', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-stale-more', () => 'claude'));
    const first = sessionOpenCurrentRecorder('rv-stale-more');
    h.paint(122_200); h.paint(122_216);
    first({ ...change, outcome: 'error' });
    sessionOpenCurrentRecorder('rv-stale-more');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(rows('not current').filter(row => row.sessionId === 'rv-stale-more')).toEqual([expect.objectContaining({ outcome: 'timeout', failedOutcome: 'error', counted: ['chatCurrent'] })]);
    expect(samples('chatCurrent')).toEqual([2_000, 120_000]);
  });

  describe("a chat in the window whose messages are not: current when its rows stand still, never at the first content's 30 s timeout", () => {
    // Seen on a copy of real data in WebKit: an open of a chat shown as its thread cards had no
    // message in the window, so its first content timed out as not-visible and its wait gave no sample.
    const open = (sid: string, h: ReturnType<typeof harness>, rowsEl: Element) => {
      (h.panel as unknown as { contains: (el: unknown) => boolean }).contains = (el) => el === rowsEl;
      beginSessionOpen(sid, 'home-column');
      stops.push(observeSessionOpen(h.panel, sid, () => 'claude'));
      const view = {};
      noteSessionRowsSettled(sid, view, false, rowsEl);
      const read = sessionOpenCurrentRecorder(sid);
      h.paint(16);
      h.paint(300); sessionOpenStageRecorder(sid)('historyAdopted');
      h.paint(900); read(change);
      expect(samples('chatCurrent'), 'its rows still change').toEqual([]);
      h.paint(1_200); noteSessionRowsSettled(sid, view, true, rowsEl);
      return () => noteSessionRowsSettled(sid, view, null);
    };
    /** The panel's conversation and its thread cards, each shown or hidden by style (display: none). */
    const layout = (h: ReturnType<typeof harness>, conversation: boolean, cards: boolean | null) => {
      const shown = (on: boolean) => ({ checkVisibility: () => on, querySelectorAll: () => [] }) as unknown as HTMLElement;
      (h.panel as unknown as { querySelector: (s: string) => unknown }).querySelector = (s: string) =>
        s === '.session-history' ? shown(conversation) : s === '.threads-only-view' && cards !== null ? shown(cards) : null;
    };

    it('shown as its thread cards, its conversation hidden behind them (threads-only.css): current at its rows standing still; its first content is still no sample', async () => {
      const h = harness();
      layout(h, false, true);
      const done = open('kept-cards', h, {} as Element);
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 1_200, settledMs: 1_200, drawnMs: 900, messagesOff: true, counted: ['chatCurrent'] })]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(samples('chatCurrent')).toEqual([1_200]);
      expect(samples('chatOpen'), 'no message of it was on screen').toEqual([]);
      expect(log.info).toHaveBeenCalledWith('session-open', expect.stringContaining('first content '), expect.objectContaining({ outcome: 'not-visible' }));
      done();
    });

    it('only its thread cards in the window, every message row below it: current at its rows standing still', async () => {
      const h = harness();
      const done = open('kept-below', h, {} as Element);
      expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 1_200, messagesOff: true, counted: ['chatCurrent'] })]);
      const first = () => vi.mocked(log.info).mock.calls.filter(([, line]) => String(line).startsWith('first content ')).map(([, , data]) => data);
      expect(first(), 'its first content is over with it, with what the panel held').toEqual([expect.objectContaining({ outcome: 'messages-off', notVisible: expect.objectContaining({ bodies: 0 }) })]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(samples('chatCurrent')).toEqual([1_200]);
      expect(samples('chatOpen'), 'an open long done is no open as slow as the cap').toEqual([]);
      expect(first(), 'one row').toHaveLength(1);
      done();
    });

    it('its conversation hidden with nothing in its place (a peek tab over it): still not seen, no sample', async () => {
      const h = harness();
      layout(h, false, null);
      const done = open('kept-peek', h, {} as Element);
      expect(rows('current')).toEqual([]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(rows('current')).toEqual([expect.objectContaining({ excluded: 'not-visible', counted: [] })]);
      expect(samples('chatCurrent')).toEqual([]);
      done();
    });

    it('its thread cards hidden too: not seen, no sample', async () => {
      const h = harness();
      layout(h, false, false);
      const done = open('kept-none', h, {} as Element);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(samples('chatCurrent')).toEqual([]);
      done();
    });

    it('no view of its rows has spoken yet: its rows are still to come, so it waits for its first content', () => {
      const h = harness();
      beginSessionOpen('kept-no-view', 'home-column');
      stops.push(observeSessionOpen(h.panel, 'kept-no-view', () => 'claude'));
      const read = sessionOpenCurrentRecorder('kept-no-view');
      h.paint(16);
      h.paint(300); sessionOpenStageRecorder('kept-no-view')('historyAdopted');
      h.paint(900); read(change);
      expect(samples('chatCurrent')).toEqual([]);
      h.show(); h.paint(1_000); h.paint(1_016);
      expect(rows('current')).toEqual([expect.not.objectContaining({ messagesOff: true })]);
      expect(samples('chatCurrent')).toEqual([1_016]);
    });
  });

  it('a reload or a closed tab during a slow open: left then, before the last report goes', () => {
    const h = harness();
    beginSessionOpen('rv-reload', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'rv-reload', () => 'claude'));
    h.paint(1_500);
    lastWords.forEach(then => then());
    expect(rows('left').filter(row => row.sessionId === 'rv-reload')).toEqual([expect.objectContaining({ phase: 'pagehide', waitedMs: 1_500, counted: ['chatLeft', 'chatCurrent'] })]);
  });

  it('the cap counts from the click, the sample never past it', async () => {
    const h = harness();
    h.paint(9_000);
    vi.stubGlobal('event', { type: 'click', isTrusted: true, timeStamp: 1_000 });
    beginSessionOpen('rv-cap', 'home-column');
    vi.stubGlobal('event', undefined);
    stops.push(observeSessionOpen(h.panel, 'rv-cap', () => 'claude'));
    sessionOpenCurrentRecorder('rv-cap');
    await vi.advanceTimersByTimeAsync(112_000);
    expect(rows('not current')).toEqual([expect.objectContaining({ ms: 120_000, counted: ['chatCurrent'] })]);
    expect(samples('chatCurrent')).toEqual([120_000]);
  });

  it('a full read given up for the stored copy speaks for no open: the hook drops it', () => {
    const hook = fs.readFileSync('web/src/hooks/useSessionHistory.ts', 'utf8');
    expect(hook).toMatch(/\.finally\(\(\) => \{\s*\/\/[^\n]*\n\s*if \(dropped\(\)\) \{ current\.drop\(\); return; \}/);
  });
});

// Every open ends in exactly one place (2026-12-19, the class "the budget's clock stops while he
// still waits"): a chatCurrent or chatCurrentMount sample, a chatLeft sample, or a row that says
// why it is in neither. The one double: a person's open left after waiting over the budget is a
// chatLeft sample and, its wait so far, a chatCurrent one (a page's own mount: chatCurrentMount).
// No sample is longer than the person was there waiting: away (another page, another tab, the page
// going) ends it.
describe('the chat-current clocks, second review: the held read, the owner, the host down, the mount cut short', () => {
  const samples = (name: string) => budgetRecord.mock.calls.filter(([n]) => n === name).map(([, ms]) => Math.round(ms as number));
  const rows = (kind: string) => vi.mocked(log.info).mock.calls
    .filter(c => c[0] === 'session-open' && String(c[1]).startsWith(`${kind} `)).map(c => c[2] as Record<string, unknown>);
  const change = { rowsBefore: 40, rowsAfter: 400, keptRows: 40, outcome: 'current' as const };
  const page = (shown = true) => {
    const fns = new Set<(on: boolean) => void>();
    const sig = { shown, watch(fn: (on: boolean) => void) { fns.add(fn); return () => { fns.delete(fn); }; } };
    return { sig, set(on: boolean) { sig.shown = on; fns.forEach(fn => fn(on)); } };
  };

  it('back on Home after leaving a chat past its first content: the restore waits for the read held while Home was away, never current at 0 ms', () => {
    // The page signal moves in the show's commit; the held read goes a task later (whileShown afterCommit).
    const h = harness();
    const home = page();
    beginSessionOpen('r2-held', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'r2-held', () => 'claude', true, home.sig));
    h.show(); h.paint(100); h.paint(116);
    h.paint(400); home.set(false);
    const release = noteSessionReadHeld('r2-held');
    h.paint(5_000); home.set(true);
    expect(rows('current'), 'its read is not sent yet').toEqual([]);
    const read = sessionOpenCurrentRecorder('r2-held'); release();
    h.paint(5_600); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ entry: 'restore', ms: 600, counted: ['chatCurrentMount'] })]);
    expect(samples('chatCurrentMount')).toEqual([600]);
  });

  it('a column mounted behind another page, its read held: on its first show the restore waits for that read, not its first content', () => {
    const h = harness();
    const home = page(false);
    stops.push(observeSessionOpen(h.panel, 'r2-behind', () => 'claude', true, home.sig));
    const release = noteSessionReadHeld('r2-behind');
    h.paint(2_000); home.set(true);
    h.show(); h.paint(2_100); h.paint(2_116);
    expect(rows('current'), 'shown, its read not sent yet').toEqual([]);
    const read = sessionOpenCurrentRecorder('r2-behind'); release();
    h.paint(2_700); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ entry: 'restore', ms: 700, counted: ['chatCurrentMount'] })]);
  });

  it('a show of Home and a tab return read no panel style when no open of its chat was left unfinished', () => {
    const h = harness();
    const home = page();
    const styleReads = vi.fn(() => true);
    (h.panel as unknown as { checkVisibility: () => boolean }).checkVisibility = styleReads;
    stops.push(observeSessionOpen(h.panel, 'r2-style', () => 'claude', false, home.sig));
    styleReads.mockClear();
    home.set(false); home.set(true);
    h.document.dispatchEvent(new Event('visibilitychange'));
    expect(styleReads).not.toHaveBeenCalled();
  });

  it("a chat on two pages, opened on the one in front: that panel's rows decide, never the column behind it", () => {
    const h = harness();
    const org = page();
    const home = page(false);
    const orgEl = {} as Element; const homeEl = {} as Element;
    const orgPanel = { ...h.panel, contains: (el: unknown) => el === orgEl } as unknown as HTMLElement;
    // Home's column behind /org: hidden by the page (home-away.ts), its window paused.
    const homePanel = { ...h.panel, contains: (el: unknown) => el === homeEl, checkVisibility: () => false } as unknown as HTMLElement;
    stops.push(observeSessionOpen(orgPanel, 'r2-two', () => 'claude', false, org.sig));
    stops.push(observeSessionOpen(homePanel, 'r2-two', () => 'claude', false, home.sig));
    const orgView = {}; const homeView = {};
    noteSessionRowsSettled('r2-two', orgView, false, orgEl);
    noteSessionRowsSettled('r2-two', homeView, false, homeEl);
    beginSessionOpen('r2-two', 'org-node');
    const read = sessionOpenCurrentRecorder('r2-two');
    h.show(); h.paint(100); h.paint(116);
    h.paint(700); read(change);
    h.paint(900); noteSessionRowsSettled('r2-two', orgView, true, orgEl);
    expect(rows('current')).toEqual([expect.objectContaining({ currentMs: 900, counted: ['chatCurrent'] })]);
    noteSessionRowsSettled('r2-two', orgView, null);
    noteSessionRowsSettled('r2-two', homeView, null);
  });

  it("the page's mount cut short by his click past its budget: its wait so far is its sample; within it, no one's", () => {
    const h = harness();
    stops.push(observeSessionOpen(h.panel, 'r2-cut', () => 'claude'));
    h.paint(1_500); beginSessionOpen('r2-cut', 'home-column');
    expect(rows('not current')).toEqual([expect.objectContaining({ entry: 'mount', outcome: 'opened', ms: 1_500, counted: ['chatCurrentMount'] })]);
    expect(samples('chatCurrentMount')).toEqual([1_500]);
    stops.push(observeSessionOpen(h.panel, 'r2-cut-soon', () => 'claude'));
    h.paint(1_900); beginSessionOpen('r2-cut-soon', 'home-column');
    expect(rows('not current').filter(row => row.sessionId === 'r2-cut-soon')).toEqual([expect.objectContaining({ entry: 'mount', excluded: 'opened', counted: [] })]);
    expect(samples('chatCurrentMount')).toEqual([1_500]);
  });

  it('a chat he left and then closed is not waited for again when a panel of it shows later', async () => {
    const h = harness();
    const home = page();
    beginSessionOpen('r2-closed', 'home-column');
    const stop = observeSessionOpen(h.panel, 'r2-closed', () => 'claude', true, home.sig);
    h.paint(16); h.paint(400); home.set(false);
    expect(rows('left')).toEqual([expect.objectContaining({ sessionId: 'r2-closed', phase: 'away' })]);
    stop(); await Promise.resolve(); await Promise.resolve();
    home.set(true);
    stops.push(observeSessionOpen(h.panel, 'r2-closed', () => 'claude', false, home.sig));
    home.set(false); home.set(true);
    expect(vi.mocked(log.debug).mock.calls.filter(c => String(c[1]).startsWith('wait r2-closed ')).length, 'only its first open').toBe(1);
  });
});

describe('every chat open ends in exactly one place, whatever happens (seeded sequences)', () => {
  const NAMES = new Set(['chatCurrent', 'chatCurrentMount', 'chatLeft']);
  const ENDS = /^(current|left|not current) (\S+) open (\d+)$/;
  const STARTS = /^wait (\S+) open (\d+)$/;

  function rng(seed: number) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  type Panel = { el: HTMLElement; shown: boolean; stop: () => void; views: Array<{ key: object; el: Element }> };
  function rig() {
    vi.useFakeTimers();
    const window = new EventTarget() as EventTarget & { setTimeout: typeof setTimeout };
    window.setTimeout = setTimeout;
    const document = new EventTarget() as EventTarget & { visibilityState: string; querySelector: (s: string) => unknown };
    document.visibilityState = 'visible';
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('innerHeight', 900);
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('navigator', { userAgent: 'Test WebKit' });
    vi.stubGlobal('CSS', { escape: (s: string) => s });
    vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible', display: 'block', opacity: '1' }));
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const mutations = new Set<() => void>();
    vi.stubGlobal('MutationObserver', class {
      constructor(private cb: () => void) {}
      observe() { mutations.add(this.cb); }
      disconnect() { mutations.delete(this.cb); }
    });
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    // The page signal: he goes to a page with no chat on it (both panels of a chat behind it), and back.
    const fns = new Set<(on: boolean) => void>();
    const home = { shown: true, watch(fn: (on: boolean) => void) { fns.add(fn); return () => { fns.delete(fn); }; } };
    // When he stopped being there: Home behind another page, the tab hidden, the page going.
    const absent: Array<[number, number]> = [];
    let awayFrom: number | null = null;
    let hiddenFrom: number | null = null;
    const box = { width: 300, height: 800, top: 100, bottom: 900, left: 0, right: 300 };
    const row = { width: 300, height: 80, top: 100, bottom: 180, left: 0, right: 300 };
    const panels = new Map<string, Panel>();
    document.querySelector = (sel: string) => [...panels].find(([key]) => sel.includes(`"${key.split('@')[0]}"`))?.[1].el ?? null;
    paints.queue = [];
    const make = (key: string): Panel => {
      const p = { shown: false, stop: () => {}, views: [] } as unknown as Panel;
      p.el = {
        getBoundingClientRect: () => box, querySelector: () => null,
        contains: (el: unknown) => p.views.some(v => v.el === el),
        closest: (sel: string) => (!home.shown && sel === '.main-page-wrapper-hidden' ? {} : null),
        querySelectorAll: (sel: string) => p.shown && sel.includes('> .markdown-body') ? [{ textContent: 'A row', getBoundingClientRect: () => row }] : [],
      } as unknown as HTMLElement;
      return p;
    };
    return {
      panels, absent,
      get now() { return now; },
      get away() { return !home.shown; },
      setAway(v: boolean) {
        if (v === !home.shown) return;
        home.shown = !v;
        if (v) awayFrom = now; else if (awayFrom !== null) { absent.push([awayFrom, now]); awayFrom = null; }
        fns.forEach(fn => fn(!v)); mutations.forEach(cb => cb());
      },
      /** A panel of `sid` on a page (Home or /org), its main view and maybe a reader pane. */
      mount(key: string, sid: string, mountAttempt = true) {
        const p = make(key);
        p.views.push({ key: {}, el: {} as Element });
        p.stop = observeSessionOpen(p.el, sid, () => 'claude', mountAttempt, home);
        panels.set(key, p);
        return p;
      },
      remount(key: string, sid: string) {
        const p = panels.get(key); if (!p) return;
        p.stop(); p.stop = observeSessionOpen(p.el, sid, () => 'claude', true, home);
      },
      show(key: string) { const p = panels.get(key); if (p) { p.shown = true; mutations.forEach(cb => cb()); } },
      frame(ms: number) {
        now += ms;
        frames.splice(0).forEach(cb => cb(now));
        paints.queue!.splice(0).forEach(run => run());
      },
      async jump(ms: number) { now += ms; await vi.advanceTimersByTimeAsync(ms); },
      setHidden(hidden: boolean) {
        if (hidden === (document.visibilityState === 'hidden')) return;
        if (hidden) hiddenFrom = now; else if (hiddenFrom !== null) { absent.push([hiddenFrom, now]); hiddenFrom = null; }
        document.visibilityState = hidden ? 'hidden' : 'visible'; document.dispatchEvent(new Event('visibilitychange'));
      },
      pagehide() { absent.push([now, Infinity]); lastWords.forEach(then => then()); },
      closeAbsences() {
        if (awayFrom !== null) absent.push([awayFrom, Infinity]);
        if (hiddenFrom !== null) absent.push([hiddenFrom, Infinity]);
      },
    };
  }

  /** How the runs' opens ended, across every seed: the runs are no test if they never reach an end. */
  const seen = new Set<string>();

  async function run(seed: number) {
    const r = rig();
    const pick = rng(seed);
    const n = (k: number) => Math.floor(pick() * k);
    const sids = [`fz${seed}-a`, `fz${seed}-b`];
    const keys = sids.flatMap(sid => [`${sid}@home`, `${sid}@org`]);
    const sidOf = (key: string) => key.split('@')[0]!;
    let reads: Array<{ sid: string; read: ReturnType<typeof sessionOpenCurrentRecorder> }> = [];
    const commits: Array<() => void> = [];
    const close = async (key: string) => {
      const p = r.panels.get(key); if (!p) return;
      p.stop(); r.panels.delete(key);
      // The panel's history views go with it.
      for (const v of p.views) noteSessionRowsSettled(sidOf(key), v.key, null);
      const sid = sidOf(key);
      // The hook's own cleanup drops the reads it sent, once no panel of the chat is left.
      if (![...r.panels.keys()].some(k => sidOf(k) === sid)) { for (const x of reads.filter(x => x.sid === sid)) x.read.drop(); reads = reads.filter(x => x.sid !== sid); }
      await Promise.resolve(); await Promise.resolve();
    };
    let paged = false;
    for (let step = 0; step < 70 && !paged; step++) {
      const key = keys[n(keys.length)]!;
      const sid = sidOf(key);
      const p = r.panels.get(key);
      switch (n(16)) {
        case 0: case 1: // a click: a card, a node, the ask slot, again on the same chat (on a page he sees)
          if (r.away) break;
          beginSessionOpen(sid, ['home-column', 'org-node', 'ask-slot'][n(3)]!);
          if (!p) r.mount(key, sid, false);
          break;
        case 2: // the page's own mount, or a restore
          if (!p) { if (pick() < 0.5) beginSessionOpen(sid, 'restore'); r.mount(key, sid); }
          break;
        case 3: if (p) reads.push({ sid, read: sessionOpenCurrentRecorder(sid) }); break;
        case 4: { // a read answers (or fails, or brings the last good copy), its rows committed now or later
          const x = reads.splice(n(reads.length + 1), 1)[0];
          const outcome = (['current', 'current', 'stale', 'error'] as const)[n(4)]!;
          if (x) x.read({ rowsBefore: 1, rowsAfter: 2, keptRows: 1, outcome }, pick() < 0.5 ? undefined : (then) => { commits.push(then); });
          break;
        }
        case 5: { // a network read gives way to the stored copy: dropped, never answered
          const x = reads.splice(n(reads.length + 1), 1)[0];
          x?.read.drop();
          break;
        }
        case 6: commits.splice(0).forEach(then => then()); break;
        case 7: r.show(key); break;
        case 8: r.frame(16 + n(900)); break;
        case 9: if (p) await close(key); break;
        case 10: r.setAway(!r.away); break;
        case 11: r.setHidden(pick() < 0.5); break;
        case 12: { // a view says whether its rows still change; a reader pane opens or closes
          if (!p) break;
          if (pick() < 0.3) {
            if (p.views.length > 1) { const v = p.views.pop()!; noteSessionRowsSettled(sid, v.key, null); } else p.views.push({ key: {}, el: {} as Element });
          } else { const v = p.views[n(p.views.length)]!; noteSessionRowsSettled(sid, v.key, pick() < 0.6, v.el); }
          break;
        }
        case 13: if (p) r.remount(key, sid); break;
        case 14: if (n(8) === 0) { r.pagehide(); paged = true; } else await r.jump(n(2_000)); break;
        default: await r.jump(n(4) === 0 ? 31_000 + n(100_000) : n(2_000));
      }
    }
    for (const key of [...r.panels.keys()]) await close(key);
    commits.splice(0).forEach(then => then());
    r.frame(16);
    await r.jump(130_000);
    r.closeAbsences();

    const starts = new Map<number, { sid: string; at: number }>();
    for (const [, message, data] of vi.mocked(log.debug).mock.calls) {
      const m = STARTS.exec(String(message));
      if (m) starts.set(Number(m[2]), { sid: m[1]!, at: (data as { at: number }).at });
    }
    const byOpen = new Map<number, Array<Record<string, unknown> & { kind: string }>>();
    for (const [, message, data] of vi.mocked(log.info).mock.calls) {
      const m = ENDS.exec(String(message));
      if (!m) continue;
      byOpen.set(Number(m[3]), [...(byOpen.get(Number(m[3])) ?? []), { ...(data as Record<string, unknown>), kind: m[1]! }]);
    }
    for (const id of byOpen.keys()) expect(starts.has(id), `seed ${seed}: open ${id} ended, never started`).toBe(true);
    const expected: string[] = [];
    for (const [id, start] of starts) {
      const got = byOpen.get(id) ?? [];
      expect(got.map(e => e.kind), `seed ${seed}: open ${id} ends exactly once`).toHaveLength(1);
      const e = got[0]!;
      const counted = e.counted as string[];
      if (e.excluded) expect(counted, `seed ${seed}: open ${id} excluded (${e.excluded}) yet counted`).toEqual([]);
      else expect(counted.length, `seed ${seed}: open ${id} neither counted nor excluded`).toBeGreaterThan(0);
      if (counted.length === 2) {
        expect(e.kind, `seed ${seed}: open ${id} counted twice`).toBe('left');
        expect(counted).toEqual(['chatLeft', 'chatCurrent']);
        expect(e.waitedMs as number).toBeGreaterThan(1_000);
      }
      if (counted.includes('chatLeft')) expect(e.kind).toBe('left');
      // No sample is longer than he was there: from its start, nothing took him away before it ended.
      if (counted.length) {
        const v = Math.round(e.kind === 'left' ? e.waitedMs as number : e.kind === 'current' ? e.currentMs as number : e.ms as number);
        const gone = r.absent.find(([from, to]) => from < start.at + v - 1 && to > start.at);
        expect(gone, `seed ${seed}: open ${id} (${e.kind} ${e.phase ?? ''}) counted ${v} ms from ${start.at}, he was away ${gone}`).toBeUndefined();
      }
      expected.push(...counted);
      seen.add(`${e.kind}${e.phase ? ` ${e.phase}` : ''}: ${(e.excluded as string | undefined) ?? counted.join('+')}`);
    }
    // The samples are exactly the rows' counted budgets: none without its row.
    expect(budgetRecord.mock.calls.map(([name]) => name as string).filter(name => NAMES.has(name)).sort(), `seed ${seed}`).toEqual(expected.sort());
    stops.splice(0);
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }

  it('over 300 seeds', async () => {
    for (let seed = 1; seed <= 300; seed++) await run(seed);
    for (const end of ['current: chatCurrent', 'current: chatCurrentMount', 'current: hidden', 'left away: not-visible',
      'left before-content: chatLeft', 'left before-content: chatLeft+chatCurrent', 'left before-current: chatLeft+chatCurrent',
      'left away: chatLeft', 'left away: chatLeft+chatCurrent', 'left hidden: chatLeft', 'left pagehide: chatLeft',
      'left before-content: mount-left-in-budget', 'not current: no-read', 'not current: chatCurrentMount', 'not current: opened']) {
      expect([...seen], `no run ended an open as "${end}": ${[...seen].sort().join(" | ")}`).toContain(end);
    }
  });
});
