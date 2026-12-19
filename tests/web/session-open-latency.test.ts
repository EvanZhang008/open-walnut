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
vi.mock('../../web/src/utils/client-budgets', () => ({ clientBudgets: () => ({ record: budgetRecord,
  afterPaint: (then: (at: number) => void) => { const run = () => then(performance.now()); if (paints.queue) paints.queue.push(run); else run(); } }) }));
import { beginSessionOpen, noteSessionOpenSource, observeSessionOpen, hasVisibleSessionContent, hasReadableOpenRows, sessionOpenStageRecorder, sessionOpenCurrentRecorder, rowsChange, noteSessionRowsSettled } from '../../web/src/utils/session-open-latency';

const stops: Array<() => void> = [];
// A panel's cleanup ends its open in a microtask (a left row): it runs before the globals go.
afterEach(async () => { stops.splice(0).forEach(stop => stop()); await Promise.resolve(); paints.queue = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });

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
    // Two first-content rows, one an open; the first open's wait for its history ends as reopened.
    const firsts = vi.mocked(log.info).mock.calls.filter(c => String(c[1]).startsWith('first content '));
    expect(firsts).toHaveLength(2);
    expect(firsts[1][2]).toMatchObject({ ms: 100, source: 'memory', cache: 'cached' });
    expect(vi.mocked(log.info).mock.calls.filter(c => !String(c[1]).startsWith('first content ')).map(c => [String(c[1]).split(' ').slice(0, 2).join(' '), (c[2] as { excluded?: string }).excluded]))
      .toEqual([['not current', 'reopened']]);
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
    expect(record()).toEqual([expect.objectContaining({
      outcome: 'content', ms: 5016, outsideViewportAtAttach: true, viewportSeen: true, viewportEnteredMs: 5000, hiddenDuringOpen: true,
    })]);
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

  it("a read started for an earlier open never speaks for a reopen; a recorder made with no open is silent", () => {
    const h = harness();
    beginSessionOpen('metric-current-reopen', 'home-column');
    const old = sessionOpenCurrentRecorder('metric-current-reopen');
    stops.push(observeSessionOpen(h.panel, 'metric-current-reopen', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    beginSessionOpen('metric-current-reopen', 'home-column');
    h.paint(200); h.paint(216);
    vi.mocked(log.info).mockClear();
    old({ rowsBefore: 1, rowsAfter: 2, keptRows: 1, outcome: 'current' });
    expect(log.info).not.toHaveBeenCalled();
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
    noteSessionRowsSettled('cur-rows', false);
    const read = sessionOpenCurrentRecorder('cur-rows');
    h.show(); h.paint(100); h.paint(116);
    h.paint(800); read(change); h.paint(816); flush();
    expect(samples('chatCurrent'), 'rows still growing').toEqual([]);
    h.paint(2_000); noteSessionRowsSettled('cur-rows', true);
    h.paint(2_016); flush();
    expect(samples('chatCurrent')).toEqual([2_016]);
    expect(rows('current')).toEqual([expect.objectContaining({ ms: 800, drawnMs: 816, settledMs: 2_016, currentMs: 2_016 })]);
    noteSessionRowsSettled('cur-rows', null);
  });

  it('rows already still at the full read: current at its draw', () => {
    const h = harness();
    beginSessionOpen('cur-rows-still', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-rows-still', () => 'claude'));
    noteSessionRowsSettled('cur-rows-still', true);
    const read = sessionOpenCurrentRecorder('cur-rows-still');
    h.show(); h.paint(100); h.paint(116);
    h.paint(700); read(change);
    expect(samples('chatCurrent')).toEqual([700]);
    noteSessionRowsSettled('cur-rows-still', null);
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

  it('a page hidden during the wait is no sample, and its row says why', () => {
    const h = harness();
    beginSessionOpen('cur-hidden', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'cur-hidden', () => 'claude'));
    const read = sessionOpenCurrentRecorder('cur-hidden');
    h.show(); h.paint(100); h.paint(116);
    h.document.visibilityState = 'hidden'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.document.visibilityState = 'visible'; h.document.dispatchEvent(new Event('visibilitychange'));
    h.paint(4_000); read(change);
    expect(rows('current')).toEqual([expect.objectContaining({ excluded: 'hidden', counted: [] })]);
    expect(samples('chatCurrent')).toEqual([]);
  });
});

// Every open ends in exactly one place (2026-12-19, the class "the budget's clock stops while he
// still waits"): a chatCurrent or chatCurrentMount sample, a chatLeft sample, or a row that says
// why it is in neither. The one double: a person's open left after waiting over the budget is a
// chatLeft sample and, its wait so far, a chatCurrent one (a page's own mount: chatCurrentMount).
describe('every chat open ends in exactly one place, whatever happens (seeded sequences)', () => {
  const NAMES = new Set(['chatCurrent', 'chatCurrentMount', 'chatLeft']);
  const ENDS = /^(current|left|not current) (\S+) open (\d+)$/;

  function rng(seed: number) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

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
    let away = false;
    const box = { width: 300, height: 800, top: 100, bottom: 900, left: 0, right: 300 };
    const row = { width: 300, height: 80, top: 100, bottom: 180, left: 0, right: 300 };
    const panels = new Map<string, { el: HTMLElement; shown: boolean; stop: () => void }>();
    document.querySelector = (sel: string) => [...panels].find(([sid]) => sel.includes(`"${sid}"`))?.[1].el ?? null;
    paints.queue = [];
    return {
      panels,
      get away() { return away; },
      setAway(v: boolean) { away = v; mutations.forEach(cb => cb()); },
      mount(sid: string) {
        const p = { shown: false, stop: () => {} } as { el: HTMLElement; shown: boolean; stop: () => void };
        p.el = {
          getBoundingClientRect: () => box, querySelector: () => null,
          closest: (sel: string) => (away && sel === '.main-page-wrapper-hidden' ? {} : null),
          querySelectorAll: (sel: string) => p.shown && sel.includes('> .markdown-body') ? [{ textContent: 'A row', getBoundingClientRect: () => row }] : [],
        } as unknown as HTMLElement;
        p.stop = observeSessionOpen(p.el, sid, () => 'claude');
        panels.set(sid, p);
      },
      show(sid: string) { const p = panels.get(sid); if (p) { p.shown = true; mutations.forEach(cb => cb()); } },
      frame(ms: number) {
        now += ms;
        frames.splice(0).forEach(cb => cb(now));
        paints.queue!.splice(0).forEach(run => run());
      },
      async jump(ms: number) { now += ms; await vi.advanceTimersByTimeAsync(ms); },
      setHidden(hidden: boolean) { document.visibilityState = hidden ? 'hidden' : 'visible'; document.dispatchEvent(new Event('visibilitychange')); },
    };
  }

  /** How the runs' opens ended, across every seed: the runs are no test if they never reach an end. */
  const seen = new Set<string>();

  async function run(seed: number) {
    const r = rig();
    const pick = rng(seed);
    const n = (k: number) => Math.floor(pick() * k);
    const sids = [`fz${seed}-a`, `fz${seed}-b`, `fz${seed}-c`];
    let reads: Array<{ sid: string; read: ReturnType<typeof sessionOpenCurrentRecorder> }> = [];
    const commits: Array<() => void> = [];
    const close = async (sid: string) => {
      r.panels.get(sid)?.stop(); r.panels.delete(sid);
      // The chat's history view goes with its panel.
      noteSessionRowsSettled(sid, null);
      // The hook's own cleanup drops the reads it sent.
      for (const x of reads.filter(x => x.sid === sid)) x.read.drop();
      reads = reads.filter(x => x.sid !== sid);
      await Promise.resolve();
    };
    // The first and the last open of the run bound the open numbers it made: every one between is one of its opens.
    const marker = async (sid: string) => { beginSessionOpen(sid, 'home-column'); r.mount(sid); await close(sid); };
    await marker(`fz${seed}-first`);
    for (let step = 0; step < 60; step++) {
      const sid = sids[n(sids.length)]!;
      const mounted = r.panels.has(sid);
      switch (n(12)) {
        case 0: case 1: // a click: a card, a node, the ask slot, again on the same chat
          beginSessionOpen(sid, ['home-column', 'org-node', 'ask-slot'][n(3)]!);
          if (!mounted) r.mount(sid);
          break;
        case 2: // the page's own mount, or a restore
          if (!mounted) { if (pick() < 0.5) beginSessionOpen(sid, 'restore'); r.mount(sid); }
          break;
        case 3: if (mounted) reads.push({ sid, read: sessionOpenCurrentRecorder(sid) }); break;
        case 4: { // a read answers, its rows committed now or later
          const x = reads.splice(n(reads.length + 1), 1)[0];
          const outcome = (['current', 'current', 'stale', 'error'] as const)[n(4)]!;
          if (x) x.read({ rowsBefore: 1, rowsAfter: 2, keptRows: 1, outcome }, pick() < 0.5 ? undefined : (then) => { commits.push(then); });
          break;
        }
        case 5: commits.splice(0).forEach(then => then()); break;
        case 6: r.show(sid); break;
        case 7: r.frame(16 + n(900)); break;
        case 8: if (mounted) await close(sid); break;
        case 9: r.setAway(!r.away); break;
        case 10: if (pick() < 0.5) r.setHidden(pick() < 0.5); else noteSessionRowsSettled(sid, mounted ? pick() < 0.6 : null); break;
        default: await r.jump(n(4) === 0 ? 31_000 + n(100_000) : n(2_000));
      }
    }
    for (const sid of [...r.panels.keys()]) await close(sid);
    commits.splice(0).forEach(then => then());
    r.frame(16);
    await r.jump(130_000);
    r.setHidden(false);
    await marker(`fz${seed}-last`);

    const ends = vi.mocked(log.info).mock.calls.filter(c => c[0] === 'session-open' && ENDS.test(String(c[1])));
    const byOpen = new Map<number, Array<Record<string, unknown> & { kind: string }>>();
    for (const [, message, data] of ends) {
      const [, kind, , id] = ENDS.exec(String(message))!;
      byOpen.set(Number(id), [...(byOpen.get(Number(id)) ?? []), { ...(data as Record<string, unknown>), kind: kind! }]);
    }
    const first = Math.min(...byOpen.keys());
    const last = Math.max(...byOpen.keys());
    expect(ends.filter(c => String(c[1]).includes(`fz${seed}-first `)), 'the first marker').toHaveLength(1);
    expect(ends.filter(c => String(c[1]).includes(`fz${seed}-last `)), 'the last marker').toHaveLength(1);
    const expected: string[] = [];
    for (let id = first; id <= last; id++) {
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
    for (const end of ['current: chatCurrent', 'current: chatCurrentMount', 'current: hidden', 'current: not-visible',
      'left before-content: chatLeft', 'left before-content: chatLeft+chatCurrent', 'left before-current: chatLeft+chatCurrent',
      'left before-current: chatCurrentMount', 'left away: chatLeft+chatCurrent', 'left before-content: mount-left-in-budget', 'not current: no-read',
      'not current: reopened', 'not current: chatCurrent']) {
      expect([...seen], `no run ended an open as "${end}": ${[...seen].sort().join(" | ")}`).toContain(end);
    }
  });
});
