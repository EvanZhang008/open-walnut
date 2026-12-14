import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
vi.mock('../../web/src/utils/log', () => ({ log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { log } from '../../web/src/utils/log';
const budgetRecord = vi.hoisted(() => vi.fn());
vi.mock('../../web/src/utils/client-budgets', () => ({ clientBudgets: () => ({ record: budgetRecord }) }));
import { beginSessionOpen, noteSessionOpenSource, observeSessionOpen, hasVisibleSessionContent, hasReadableOpenRows, sessionOpenStageRecorder, sessionOpenCurrentRecorder, rowsChange } from '../../web/src/utils/session-open-latency';

const stops: Array<() => void> = [];
afterEach(() => { stops.splice(0).forEach(stop => stop()); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });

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
      outcome: 'not-visible', outsideViewportAtAttach: true, viewportSeen: false, measurementVersion: 2,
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
    expect(log.info).not.toHaveBeenCalled();
  });

  it('reopening an already mounted panel records a new attempt without repeated live-mutation logs', () => {
    const h = harness();
    beginSessionOpen('metric-reopen', 'home-column');
    stops.push(observeSessionOpen(h.panel, 'metric-reopen', () => 'claude'));
    h.show(); h.paint(100); h.paint(116);
    beginSessionOpen('metric-reopen', 'home-column');
    noteSessionOpenSource('metric-reopen', 'memory');
    h.paint(200); h.paint(216);
    expect(log.info).toHaveBeenCalledTimes(2);
    expect(vi.mocked(log.info).mock.calls[1][2]).toMatchObject({ ms: 100, source: 'memory', cache: 'cached' });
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
