// MUST be the first import: patches the async dispatchers (timers, rAF,
// MessagePort/WebSocket onmessage) so main-thread blocks self-attribute.
// React's scheduler creates its MessageChannel at react-dom module init, so
// any later install misses it.
import './utils/trace-dispatchers';
// Second: starts loading the app this window shows (App, or a pop-out's own view) while the
// rest of this entry evaluates (boot-shell.ts).
import { isPopoutWindow, loadPluginLoader, shellReady } from './boot-shell';
import { StrictMode, startTransition, useEffect, useLayoutEffect, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { AppErrorBoundary } from './components/common/AppErrorBoundary';
import { errorText } from './utils/error-text';
import { ConfirmProvider } from './hooks/useConfirm';
import { RoutePathname } from './contexts/RoutePathname';
import { initAppInfo } from './utils/app-info';
import { browserLogIdentity, initBrowserLogger, sendBrowserReport } from './utils/browser-logger';
import { initClientBudgets } from './utils/client-budgets';
import { initClickLatency } from './utils/click-latency';
import { initScrollLatency } from './utils/scroll-latency';
import { initLongTaskMonitor } from './utils/longtask-monitor';
import { initInputLatencyMonitor } from './utils/input-latency-monitor';
import { initFrameTiming } from './utils/frame-timing';
import { initTypingIntegrity } from './utils/typing-integrity';
import { initComposerCaretKeep } from './utils/composer-caret-keep';
import { log } from './utils/log';
import { initWindowReport } from './utils/window-report';
import { watchMotionInView } from './utils/hidden-motion';
import { initPageVitals } from './utils/page-vitals';
import { installPressServed } from './utils/press-served';
import { installTypingWatch } from './utils/typing-now';
import { keepBootTimings, reportBootLoad } from './utils/boot-load-report';
import { initMainThreadTracer, startPhase, endPhase, tracePhase } from './utils/main-thread-tracer';
import { setLatePrefsHost } from './utils/ui-prefs-sync';
import { pressKeepsSelection, selectionIntersects } from './utils/selection-guard';
import { releaseSelectionAtPress } from './utils/selection-release';
import { initSessionStatusStore } from './stores/init-session-status-store';
import { initRecapTipStore } from './stores/recap-tip-store';
import { resendAfterResetWhen } from './api/client';
import { experimentalOn } from './hooks/useExperimental';
import { initTurnSpeedStore } from './stores/turn-speed-store';
import { installGlobalAutofillSuppression } from './utils/no-autofill';
import { installEscapeBeepGuard } from './utils/escape-beep-guard';
import { installMenuPressFocus } from './utils/menu-press-focus';
import { installMotionMode } from './utils/motion';
import { installEngineMark } from './utils/webkit-engine';
import { installOverlayExit } from './utils/overlay-exit';
import { installInlineOverlayFit } from './utils/inline-overlay-fit';
import { silenceAutomatedAudio } from './utils/automation-silence';
import { installImageSizeHold } from './utils/image-size-hold';
import { installMissedPictureWatch } from './utils/missed-pictures';
import { installVideoControls } from '../../src/lib/video-controls';
import { installHighlightRules } from './utils/highlight-rules';
import { installCodeBlockActions } from './utils/code-block-actions';
import { installTruncationPeek } from './utils/truncation-peek';
import { installGlassCapability } from './utils/glass-capability';
import { hasUnsavedWork, initSelfMoveCheck, initStaleAssetRecovery, initStaleBuildUpgrade } from './utils/stale-assets';
import { bootGuard } from './utils/boot-guard';
import { installDesktopBridge } from './utils/desktop-bridge';
import { installPluginHostRuntime } from './plugins/runtime';
import { installAuthFetch } from './api/auth-fetch';
import { STORAGE_KEY as DEVICE_TOKEN_KEY, startSignInRenewal, syncDeviceCookie } from './api/device-token';
import { getUnpairedState, subscribeUnpaired } from './api/unpaired';
import { hasPendingPairCode } from './api/browser-pair';
import { startSignInGate, whenMountReady, type BootStart } from './console-boot';
import { SIGN_IN_NO_ANSWER } from './components/common/sign-in-copy';
import { UnpairedNotice } from './components/common/UnpairedNotice';
import { installOpenLinks } from './utils/open-link';
import { installOpIdFetch } from './api/op-id';
import { installLeaderPresence } from './hooks/useLeaderPresence';


// Every file this start loads keeps its timing entry, for the boot line (boot-load-report.ts).
keepBootTimings();
// A browser under automation (every Playwright run) makes no sound on the machine,
// whatever this page shows (automation-silence.ts).
silenceAutomatedAudio();
installVideoControls();
// Every same-origin fetch write carries an op id (api/op-id.ts), the raw ones too,
// before anything below sends one.
installOpIdFetch();
// A call reset by a restart is asked once more only with restarts by handover on (api/client.ts
// fetchOnce). Here, the entry, not in a module tests load: a call at a module's top level breaks
// every test that mocks '@/api/client' without that export (tests/web/client-export-top-level-ratchet.test.ts).
resendAfterResetWhen(() => experimentalOn('restart_handover'));
// A host replica says whether the Mac answers (hooks/useLeaderPresence.ts): its
// /ws event, its close codes and the headers of every fetch.
installLeaderPresence();
// A signed-in browser on another device sends its token on every /api fetch,
// including the loaders that call fetch() directly, and on every <img>.
installAuthFetch();
syncDeviceCookie();
// An `#open-link=<open-walnut://…>` fragment (the Mac app opening a link, or a
// pasted address): taken out of the address bar now and on every hash change.
installOpenLinks();


// Sign-in first (console-boot.ts, api/sign-in-gate.ts): a `#pair=` code is traded
// before the console mounts, and a browser that is not signed in gets the sign-in
// screen alone instead of a console whose every request is refused. Only an answer
// decides: a browser last told "signed in" mounts the console at once, and no answer
// keeps what the page shows while the probe asks again.
// While a `#pair=` code is being traded the sign-in screen shows its pending
// state, until the reload that follows a right one.
// A code kept from a trade that got no answer before a reload counts too.
const pairing = hasPendingPairCode();
// The stale-build backstop listens from the first moment, not from the console's start: a file the
// start's guard gave up on under the sign-in page (its walnut:file-gone at done()) still reloads.
initStaleAssetRecovery();
/**
 * The sign-in page is drawn once the app's code and stylesheets are in, as the console is. A file
 * of the app that did not load goes to the start's guard (it reloads, then offers Try again,
 * boot-guard-inline.ts) and the page is not drawn; code that threw still draws it.
 */
function signInReady(): Promise<unknown> {
  return shellReady.catch((error: unknown) => {
    if (!bootGuard().isLoadError(error)) {
      // Code that threw: the sign-in page is drawn all the same. Said here, since shellReady is
      // held for its readers (boot-shell.ts) and nothing else reports it until someone signs in.
      console.error('[boot] the app failed to load', { error: String((error as Error)?.stack ?? error) });
      return undefined;
    }
    bootGuard().failed(error);
    return new Promise<never>(() => {});
  });
}
const signInRoot = pairing ? createRoot(document.getElementById('root')!) : null;
// Drawn once the stylesheets are in (they load with the app, shellReady), as before the split.
if (signInRoot) void signInReady().then(() => { if (!booted && gateRoot === signInRoot) { signInRoot.render(<StrictMode><UnpairedNotice /></StrictMode>); bootGuard().done(); } });
let gateRoot = signInRoot;
let booted = false;
const gate = startSignInGate({
  pairing,
  boot: (start) => {
    booted = true;
    gateRoot?.unmount();
    gateRoot = null;
    bootApp(start);
  },
  // index.html's launch logo, with the words a sign-in page would say under it (its data-line style).
  noAnswerWords: (shown) => {
    const splash = document.querySelector('.boot-splash');
    if (!splash) return;
    if (shown) splash.setAttribute('data-line', SIGN_IN_NO_ANSWER);
    else splash.removeAttribute('data-line');
  },
  // A refusal, or no answer for a browser last refused (D5: its error line and Try again).
  showSignIn: (probeFailed) => {
    if (booted) return;
    gateRoot ??= createRoot(document.getElementById('root')!);
    const root = gateRoot;
    void signInReady().then(() => {
      if (booted || gateRoot !== root) return;
      root.render(<StrictMode><UnpairedNotice probeFailed={probeFailed} onRetryProbe={probeFailed ? gate.retry : undefined} /></StrictMode>);
      bootGuard().done();
    });
  },
});
// A sign-in link opened in a tab that already shows Walnut changes only the
// fragment, so nothing loads: load the page again and the gate trades the code.
window.addEventListener('hashchange', () => { if (/^#pair=/.test(window.location.hash)) window.location.reload(); });
// Signed out while the console runs (removed on the computer, its cookie gone): the
// console goes, with every task and note it drew and every request it would go on
// making, and the signed-out page stays alone. Signed in again (a refusal undone by
// its recheck): the page loads afresh.
let appRoot: Root | null = null;
let signedOutRoot: Root | null = null;
function leaveConsoleIfSignedOut(): void {
  const now = getUnpairedState();
  if (signedOutRoot) {
    if (now === 'ok') window.location.reload();
    return;
  }
  // Any refusal (a revoked or removed browser, one the server does not know): the console
  // mounted on this browser's last answer, before the server could say.
  // Still mounting: the mount itself checks (bootApp).
  if (!booted || !appRoot || now === 'ok') return;
  appRoot.unmount();
  appRoot = null;
  showSignedOutAlone();
}
function showSignedOutAlone(): void {
  // Its code not loading leaves no socket to close; a lost file is the guard's, as in startWebPlugins.
  void import('./api/ws').then(({ wsClient }) => wsClient.disconnect()).catch((error: unknown) => {
    if (!bootGuard().isLoadError(error)) throw error;
  });
  signedOutRoot = createRoot(document.getElementById('root')!);
  signedOutRoot.render(<StrictMode><UnpairedNotice /></StrictMode>);
}
// Also once the console has mounted: a refusal can land while it is still loading.
subscribeUnpaired(() => queueMicrotask(leaveConsoleIfSignedOut));
// This tab shows the sign-in screen (or the signed-out notice) and another tab of
// this browser just signed in: the token is this tab's too.
window.addEventListener('storage', (e) => {
  if (e.key === DEVICE_TOKEN_KEY && e.newValue && (!booted || getUnpairedState() !== 'ok')) window.location.reload();
});

/**
 * The installed plugins' web modules. Their loader reaches every view a plugin may mount (Notes,
 * Calendar, the session panel…), so it is its own chunk: the console loads it at once, a pop-out
 * once its view has drawn (the side panel must not wait on code it does not show first).
 */
function startWebPlugins(): void {
  // The loader's code that did not load is the start's guard's: it heard Vite's event for it and
  // loads the page again (boot-guard-inline.ts), or hands it to the stale-build recovery once the
  // console is up. Left with no reader here, the same failure was also reported as a rejection
  // nobody handled, on a start that recovered. Code that threw is still thrown, and still is one.
  const start = () => {
    void loadPluginLoader().then((m) => m.initWebPlugins()).catch((error: unknown) => {
      if (!bootGuard().isLoadError(error)) throw error;
    });
  };
  if (!isPopoutWindow) { start(); return; }
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  void shellReady.catch(() => undefined).then(() => {
    if (idle) idle(start, { timeout: 2_000 });
    else setTimeout(start, 500);
  });
}

/**
 * Catches up a Back or Forward the router missed while the tree mounted. The first mount is a
 * transition drawn in slices (about a second at the user's density), and BrowserRouter listens for
 * popstate only from its commit: a Back pressed meanwhile changed the address but not the page
 * (2026-11-26, settings-panes.spec C47). After the commit (a passive effect, so the router's own
 * listener, set in a layout effect, is already there) a URL that differs from the router's location
 * is replayed as one popstate, which the router reads from window.location as it does any Back.
 */
function RouterLocationResync(): null {
  const location = useLocation();
  useEffect(() => {
    const missed = popstateDuringMount;
    stopWatchingMountPopstate();
    // Only a Back or Forward the router could not hear is replayed: an address another part of
    // the app set with history.replaceState stays its own business.
    if (!missed) return;
    const here = window.location;
    if (here.pathname === location.pathname && here.search === location.search && here.hash === location.hash) return;
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    // Only the first mount can miss one: later popstates reach the router's listener directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/** Set by a popstate between the first render and the router's commit (watchMountPopstate). */
let popstateDuringMount = false;
const notePopstate = (): void => { popstateDuringMount = true; };
function watchMountPopstate(): void { window.addEventListener('popstate', notePopstate); }
function stopWatchingMountPopstate(): void { window.removeEventListener('popstate', notePopstate); }

/** Ends the boot's react-mount phase at the tree's first commit (a later remount ends nothing). */
let mountCommitted = false;
function MountCommitted(): null {
  useLayoutEffect(() => {
    if (mountCommitted) return;
    mountCommitted = true;
    // The start is over: a file that fails from now on is the stale-build recovery's (stale-assets.ts).
    bootGuard().done();
    endPhase('boot:react-mount');
    reportBootLoad(performance.now());
  }, []);
  return null;
}

function bootApp(start: BootStart): void {
  // A browser signed in with a code renews its sign-in before it runs out (api/device-token.ts).
  startSignInRenewal();
  // Persist browser console logs to disk (view with: open-walnut logs -s browser)
  initBrowserLogger();
  installPluginHostRuntime();
  startWebPlugins();
  // Subscribe before React mounts so the first WS status event cannot race ahead
  // of component hooks.
  tracePhase('boot:session-status-store', initSessionStatusStore);
  tracePhase('boot:recap-tip-store', initRecapTipStore);
  tracePhase('boot:turn-speed-store', initTurnSpeedStore);
  // Report main-thread blocks >200ms with attribution (rate-limited) — makes
  // starvation windows self-identify in the server log.
  initLongTaskMonitor();
  // Firefox has no `longtask` observer — the lag-sampler tracer covers it and
  // attributes blocks to the boot/render phases active at the time.
  initMainThreadTracer();
  // The browser's own reports of slow input events and long frames, where the engine has them,
  // for the over-budget lines of keys, clicks and sends (utils/frame-timing.ts).
  initFrameTiming();
  // Keystroke → paint latency per 30s window, tagged mac-app vs browser, so
  // "typing feels laggy" is a number in the server log, not a description.
  initInputLatencyMonitor();
  // The speed budgets (key, Cmd+N, chat open, send), one report a minute and at pagehide, into
  // the server log's `client budgets` line (utils/client-budgets.ts).
  initClientBudgets((budgets, how) => sendBrowserReport({ entries: [], budgets: { ...budgets, ...browserLogIdentity() } }, how));
  // Every click: to its first frame drawn (`click`) and to its work done (`clickSettled`), named.
  initClickLatency();
  // Every scroll by the reader's wheel: its longest frame, into the same report (utils/scroll-latency.ts).
  initScrollLatency();
  // Where a typed key went when it did not reach its box (prevented, dropped, overwritten,
  // or typed after the box lost the caret), with the code that did it.
  // First, so a key it moves into a replaced composer reaches the typing record as that box's key.
  initComposerCaretKeep({ restored: (via, key, kept) => log.info('composer', kept ? 'caret given back to the composer that lost it' : 'caret given back to a replaced composer', { via, draftKey: key }) });
  initTypingIntegrity();
  // Endless animations stand still while they are out of view (utils/hidden-motion.ts). Before the app
  // mounts, so it hears each one start.
  watchMotionInView();
  // How much the page holds, every 5 min while visible, beside the Mac app's memory lines.
  initPageVitals();
  // Cache server version/mode for crash reports (survives to server-down crashes).
  initAppInfo();
  // How much room a scrollbar takes (`--wn-scrollbar-h`) is published by boot-shell.ts
  // once the global stylesheets are in, before shellReady resolves: code blocks reserve
  // their horizontal track up front and subtract it from their bottom padding.
  // A deploy replaces the build this tab runs. The server keeps the old build's
  // chunks servable so nothing breaks under a click; this pair tells the reader a
  // newer build is there (the reload is the reader's press, or the page's own while
  // nobody has looked at it for ten minutes: self-move.ts) and, as the backstop,
  // reloads if a chunk is genuinely gone, never on top of unsaved text.
  // (The backstop, initStaleAssetRecovery, starts with the module, next to the sign-in gate.)
  initStaleBuildUpgrade();
  // This page was loaded by a self-move: once it is in view, it checks that it came back as it was.
  initSelfMoveCheck();
  // The server is told whether this window is hidden and how long it has been behind (/api/version).
  initWindowReport();
  // The Mac app shell asks this before it swaps the page process for a fresh one
  // (its memory watchdog), so it applies the same unsaved-text rule.
  installDesktopBridge();
  // No login form anywhere in Walnut — suppress password-manager autofill popups
  // (iCloud Passwords etc.) on every input/textarea, present and future.
  installGlobalAutofillSuppression();
  // The Mac app is a WKWebView: an Escape nobody preventDefault()s reaches AppKit
  // and NSBeeps. The guard swallows that default only once the page is finished
  // with the key, so `defaultPrevented` stays honest for in-page handlers (the
  // editors skip their own Escape bindings when it is set). Installed here, before
  // the app mounts, so its window-bubble listener runs ahead of every app handler's.
  installEscapeBeepGuard();
  // A press on a menu item focuses it without a scroll, so WebKit never moves a capped
  // menu's cut row out from under the pointer between mousedown and mouseup.
  installMenuPressFocus();
  // How much the app moves (data-motion on <html>: Reduce Motion and automation make it
  // "reduced"), and the closing fade of every menu, popover and dialog (styles/motion.css).
  installMotionMode();
  // Which engine draws the page (data-rendering-engine on <html>), for the rules that differ by engine
  // (styles/working-pulse.css). Before the app mounts: no working dot is drawn one way, then the other.
  installEngineMark();
  installOverlayExit();
  // A pop-up hung on its key by CSS (not portalled) is kept inside the window (inline-overlay-fit.ts).
  installInlineOverlayFit();
  // A chat image drawn again (a reply's persisted row replacing its stream blocks)
  // keeps its box while it decodes, so nothing around it moves for a frame.
  installImageSizeHold();
  // A picture of a session on another machine whose request failed (its host was away) is asked
  // for again when the server says it may load now.
  installMissedPictureWatch();
  // ::highlight paint rules only for the highlight names registered now (every
  // linked one costs a style per element per recalc). Before mount: the first
  // highlight set already finds its rules.
  installHighlightRules();
  // Copy and Wrap on every rendered code block (utils/code-block-actions.ts), and
  // the saved wrap preference on <html> before the first message paints.
  installCodeBlockActions();
  // A press is being served until the page drew what it did: background passes that read layout
  // wait for it (utils/press-served.ts).
  installPressServed();
  // The person is typing until the keys pause: what the task list shows of the server's writes
  // waits for that (utils/typing-now.ts, hooks/useHeldWhileTyping.ts).
  installTypingWatch();
  installTruncationPeek();
  installGlassCapability();

  // Clear text selection instantly on mousedown to avoid macOS inactive-selection pink flash.
  // Scoped (was unconditional, which broke copy entirely): never on right/middle click —
  // the context menu needs the selection alive for "Copy" — and never when the click
  // lands inside the selection itself (drag-of-selected-text, copy affordances).
  // Inside-selection clicks are cleared by the BROWSER on mouseup (native collapse
  // when a click lands in a selection without dragging) — this handler only owns
  // the outside-click instant-clear; don't "complete" it or right-click Copy breaks.
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    if (e.target instanceof Node && selectionIntersects(e.target)) return;
    // …and never on a control that opts out (`data-keep-selection`): the mic, where
    // the press IS the user acting on the passage they just selected. This handler
    // was measured deselecting it the instant they reached for voice input.
    if (pressKeepsSelection(e.target)) return;
    // Through the one door: a selection in the place being typed in waits for what the press does
    // to the focus, and goes in the press's frame when the focus left (selection-release.ts).
    releaseSelectionAtPress(sel);
  }, true);

  // The mount waits for the app's own code only (shellReady, asked at the top of this file, so it
  // is mostly in by now), never the server: layout prefs and unsent drafts start from this
  // browser's copy, and the server's arrive when it answers (console-boot.ts whenMountReady).
  // A first run alone, with no copy to start from, reads its prefs first (FIRST_RUN_WAITS).
  startPhase('boot:app-code');
  const shown = shellReady.then((one) => one, (error: unknown) => {
    // A file of the app that did not load (a lost request, a file a deploy replaced): the page
    // loads again, a few times, then says so with Try again (boot-guard-inline.ts). Nothing mounts.
    if (bootGuard().isLoadError(error)) {
      bootGuard().failed(error);
      return new Promise<never>(() => {});
    }
    console.error('[boot] the app failed to load', { error: String((error as Error)?.stack ?? error) });
    // Thrown at render, so the error boundary shows its recovery (and the stale-asset
    // recovery reloads a page whose chunks went away with a deploy).
    return (() => { throw error; }) as ComponentType;
  });
  void whenMountReady(shown, start).then((Shell) => {
    endPhase('boot:app-code');
    // Refused while the code came in: the sign-in page alone, never the console.
    if (getUnpairedState() !== 'ok') { if (!signedOutRoot) showSignedOutAlone(); return; }
    startPhase('boot:react-mount');
    // The react-mount phase ends with the first commit of the tree (MountCommitted, below):
    // the mount is a transition drawn in slices, so the first macrotask after it no longer
    // marks its end.
    // onUncaughtError / onCaughtError: React 19 reports render errors via
    // window.reportError by default — which bypasses the console monkey-patch, so
    // crashes never reached the server log. Route them through console.error.
    const logReactError = (label: string) => (error: unknown, errorInfo: { componentStack?: string | null }) => {
      console.error(`[react] ${label}`, {
        error: errorText(error),
        componentStack: (errorInfo?.componentStack ?? '').slice(0, 2000),
      });
    };
    const root = createRoot(document.getElementById('root')!, {
      onUncaughtError: logReactError('uncaught render error (root unmounted)'),
      onCaughtError: logReactError('render error caught by boundary'),
    });
    appRoot = root;
    // `generation` keys the whole tree: a new one mounts it again, so every useState
    // initializer reads localStorage afresh (the user's prefs that arrived late).
    const renderApp = (generation: number) => root.render(
      <StrictMode>
        <BrowserRouter key={generation}>
          <RoutePathname>
            <ConfirmProvider>
              <AppErrorBoundary>
                <Shell />
              </AppErrorBoundary>
            </ConfirmProvider>
          </RoutePathname>
          <RouterLocationResync />
        </BrowserRouter>
        <MountCommitted />
      </StrictMode>,
    );
    let generation = 0;
    // A transition: React draws the whole tree in slices of a few ms, so a key or a click during
    // the mount goes first. Drawn at once it was one task of 1.2 to 1.3 s on a 4x slower CPU at
    // the user's density (2026-11-16, task 9bceb9f2). The late-prefs remount below stays urgent.
    watchMountPopstate();
    startTransition(() => renderApp(generation));
    // The prefs answered after the render started (ui-prefs-sync.ts): mount once more on them
    // when that moves nothing in view, unless that would lose unsaved text or the console has gone.
    setLatePrefsHost({
      remount: () => { if (appRoot === root) renderApp(++generation); },
      canRemount: () => appRoot === root && !hasUnsavedWork(document, 'reload'),
    });
    queueMicrotask(leaveConsoleIfSignedOut);
  });
}
