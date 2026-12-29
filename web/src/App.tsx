import { QuickBarHost } from '@/components/quickbar/QuickBarHost';
import { QuickBarPanelPage } from '@/components/quickbar/QuickBarPanelPage';
import { withRecentHumanInput } from '@/utils/recent-opened';
import { isHomePath } from './utils/home-path';
import { memo, useEffect, useRef, useState } from 'react';
import { useWebSocket } from './hooks/useWebSocket';
import { FirstRunHost } from './components/first-run/FirstRunHost';
import { Routes, Route, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { NavigateFunction } from 'react-router-dom';
import { AppHostPage, CoreAppView } from './apps/AppHostPage';
import { syncAppCommands } from './apps/commands';
import { ensureCoreAppsRegistered } from './apps/core-apps';
import { useAppCatalog } from './apps/hooks';
import { navigateToTarget, openSessionOnHome, openTaskHere } from './utils/open-session';
import { placeOfPage, placesUnder, rememberLocation } from './utils/last-location';
import { useFocusAppPlace, type PlaceMemory } from './focus-spaces/useFocusAppPlace';
import { pageKeyForPath, recordVisit } from './api/page-visits';
import { parseSessionInboxTarget } from './components/inbox/session-inbox-link';
import { AppShell } from './components/layout/AppShell';
import { DebugCrashProbe } from './components/common/AppErrorBoundary';
import { StaleBuildPill } from './components/common/StaleBuildPill';
import { DialogResizeEdges } from './components/common/DialogResizeEdges';
import { PageFind } from './components/common/PageFind';
import { useHidesHighlights } from './hooks/useHidesHighlights';
import { UnpairedNotice } from './components/common/UnpairedNotice';
import { ApprovalPrompts } from './components/approvals/ApprovalPrompts';
import { HostConnectCard } from './components/hosts/HostConnectCard';
import { VoiceElsewhereCards } from './components/sessions/VoiceElsewhereCard';
import { PluginBoundary } from './components/common/PluginBoundary';
import { PluginBounds } from './plugins/PluginBounds';
import { LoadingState } from './components/common/EmptyState';
import { usePluginUi, useWebPluginRuntime } from './plugins/hooks';
import { LinkCaptureHost } from './plugins/LinkCaptureHost';
import { PluginDialogHost } from './plugins/PluginDialogHost';
import { PasswordsUnlockHost } from './plugins/PasswordsUnlockHost';
import { SessionRawViewHost } from './components/sessions/SessionRawView';
import { SessionContextLayersHost } from './components/context/SessionContextLayers';
import { TopicDialogsHost } from './components/topics/TopicDialogsHost';
import { MainPage } from './pages/MainPage';
import { AgentsPage } from './pages/AgentsPage';
import { OrgPage } from './pages/OrgPage';
import { OpenAgentRefPage } from './pages/OpenAgentRefPage';
import { ConnectExtensionPage } from './pages/ConnectExtensionPage';
import { CommandsPage } from './pages/CommandsPage';
import { MemoryPage } from './pages/MemoryPage';
import { CreatePluginPage } from './pages/CreatePluginPage';
import { PopoutRoot } from './popout/PopoutRoot';
import { isPopoutPath, OPEN_TASK_CHANNEL } from './popout/openPopout';
import { scheduleNotesPrefetch } from './utils/notes-prefetch';
import { RecoverUnsavedNotes } from './components/notes/RecoverUnsavedNotes';
import { useTaskLinkClickFallback } from './hooks/useTaskLinkClickFallback';
import { useAgentLinkClickFallback, useOpenLetterRequests } from './utils/open-anywhere';
import { AnywhereFileViewer } from './components/common/AnywhereFileViewer';
import { LateRefusals } from './components/org/LateRefusals';
import { startKeptPresses } from './components/org/kept-press';
import { ThreadLinkOpener } from './components/org/ThreadLinkOpener';
import { ThreadLinksSwitch } from './components/org/ThreadLinksSwitch';
import { PLUGIN_STORE_PATH, peekPendingInstall, subscribeOpenLinks, subscribeOpenTargets, takePendingTarget } from './utils/open-link';
import { RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter, useRouteShownSignal } from './contexts/RouteShownContext';
import { usePageSwitchLatency } from './utils/page-switch-latency';
import { HeldRouteLocation } from './contexts/HeldRouteLocation';
import { useExperimental } from './hooks/useExperimental';
import { HOME_AWAY_CLASS } from './utils/home-away';
import { useMotionHeld } from './hooks/useMotionHeld';
import { censusWanted, startScrollerCensus } from './utils/scroller-census';
import { askThreadsView } from './components/sessions/session-threads-model';
import { HiddenHomeKeeper } from './hooks/useHiddenHome';

ensureCoreAppsRegistered();

const StableMainPage = memo(MainPage);
/** Hidden Home changes no inherited property, so a switch restyles none of it (utils/home-away.ts).
 *  It is never skipped with content-visibility (2026-12-10): in Chromium a page opened while Home was
 *  skipped could stay without layout boxes for seconds (a new note's editor had no box, so it never
 *  took the caret: quick-question-names.spec.ts), and in WebKit, the Mac app's engine, turning it
 *  costs a whole-page style recalc. Its readers read nothing while it is away (RouteShownContext.ts). */

function SessionsRedirect() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const id = searchParams.get('id');
  useEffect(() => {
    if (!id) { navigate('/', { replace: true }); return; }
    // `&tab=inbox[&letter=…]` on a pasted/bookmarked link lands on the session's
    // Inbox tab, same as clicking "Open session" inside a letter.
    const inbox = parseSessionInboxTarget(searchParams);
    withRecentHumanInput(() => openSessionOnHome(id, (to) => navigate(to, { replace: true }), inbox
      ? { inboxTab: true, ...(inbox.letterId ? { inboxLetterId: inbox.letterId } : {}) }
      : undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/**
 * `/tasks/:id` has no page: the task opens on Home, selected and scrolled to in the task
 * panel with its session open (utils/task-path.ts; 2026-11-02, the user: "don't have this
 * stupid page, for ever"). Old links, notifications and outside deep links still work.
 */
function TaskRedirect() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    const go = (to: string) => navigate(to, { replace: true });
    // `?view=threads`: the task's Threads open beside its chat (a thread push, session-threads-model.ts).
    if (id && new URLSearchParams(window.location.search).get('view') === 'threads') askThreadsView(id);
    if (id) withRecentHumanInput(() => openTaskHere(id, go));
    else go('/');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return null;
}

/**
 * The app's window answers a pop-out that asks it to open a task (popout/openPopout.ts
 * `openTaskInApp`): the task opens on Home here, and the pop-out keeps what it shows.
 */
function useOpenTaskRequests(navigate: (to: string) => void, inPopout: boolean): void {
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    if (inPopout || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(OPEN_TASK_CHANNEL);
    channel.onmessage = (e: MessageEvent) => {
      const { ask, taskId, human } = (e.data ?? {}) as { ask?: string; taskId?: string; human?: boolean };
      if (!ask || !taskId) return;
      if (human === true) withRecentHumanInput(() => openTaskHere(taskId, navigateRef.current));
      else openTaskHere(taskId, navigateRef.current);
      channel.postMessage({ answer: ask });
      try { window.focus(); } catch { /* the browser decides */ }
    };
    return () => channel.close();
  }, [inPopout]);
}

/** The places a sidebar click returns to: every page but the two that only pass through. */
const sidebarPlaces: PlaceMemory = {
  remember: (location, prefix) => { if (location.pathname !== '/open-ref' && location.pathname !== '/quickbar') rememberLocation(location, placesUnder(prefix)); },
  placeOf: (pathname, prefix) => placeOfPage(pathname, placesUnder(prefix)),
};

export function App() {
  // What he pressed or wrote on a thread before this page, not taken by the server yet: before any card draws its box.
  useState(startKeptPresses);
  useWebSocket();
  const location = useLocation();
  usePageSwitchLatency(location.pathname);
  const navigate = useNavigate();
  const pluginUi = usePluginUi();
  const pluginRuntime = useWebPluginRuntime();
  const apps = useAppCatalog();
  // A task pill on a surface with no click handler of its own stays in the app,
  // or in the pop-out when this window is one.
  useTaskLinkClickFallback(navigate);
  // A path or a letter in agent text opens from every surface (utils/open-anywhere.ts).
  useAgentLinkClickFallback();
  useOpenLetterRequests(isPopoutPath(location.pathname));
  useOpenTaskRequests(navigate, isPopoutPath(location.pathname));

  useEffect(() => {
    syncAppCommands(apps.discoverable);
  }, [apps.discoverable]);

  // An install link (utils/open-link.ts) opens the Plugin Store, which shows the link's card.
  useEffect(() => {
    const go = () => { if (peekPendingInstall()) navigate(PLUGIN_STORE_PATH); };
    go();
    return subscribeOpenLinks(go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // An open link (a launcher's "open this task", utils/open-link.ts) goes there like a notification's link.
  useEffect(() => {
    const go = (to: string) => withRecentHumanInput(() => navigateToTarget(to, navigate));
    const waiting = takePendingTarget();
    if (waiting) go(waiting);
    return subscribeOpenTargets(go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sidebar links return the user to where they last were in a section (Calendar's
  // ?view=&d=, Settings' #pane) — see utils/last-location.ts for which locations
  // are recorded.
  useFocusAppPlace(sidebarPlaces);
  // Local page-use counts (Settings > Page use); Settings records its pane itself.
  useEffect(() => { if (location.pathname !== '/open-ref' && location.pathname !== '/quickbar') recordVisit(pageKeyForPath(location.pathname)); }, [location.pathname]);

  // Warm the Notes page's tree + autocomplete corpora once the app has settled,
  // at low priority, so the first note the user opens is served from memory.
  useEffect(() => {
    if (isPopoutPath(location.pathname) || location.pathname === '/quickbar') return;
    scheduleNotesPrefetch({ pathname: location.pathname });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every hook sits above the popout return: a popout window that navigates to
  // an app path renders the whole App on its next render, and a hook declared
  // below a conditional return then crashes it ("Rendered more hooks than during
  // the previous render"). tests/web/hook-order-ratchet.test.ts pins this.
  const navigateRef = useRef<NavigateFunction>(navigate);
  navigateRef.current = navigate;
  // Experiment stable_chat_scrollers: the scroller census (diagnostic) runs in the Mac app's main
  // window. Hidden Home keeps its scroll boxes for everyone: its hide sets no visibility
  // (utils/home-away.ts).
  const keepScrollers = useExperimental('stable_chat_scrollers');
  const mainWindow = !isPopoutPath(location.pathname) && location.pathname !== '/quickbar';
  useEffect(() => (mainWindow && censusWanted(keepScrollers) ? startScrollerCensus() : undefined), [keepScrollers, mainWindow]);
  // Home stays mounted, out of the window, off its route; its chats' marks must not paint on this page.
  useHidesHighlights(!isHomePath(location.pathname));
  // Home's shown or away, read without a render (RouteShownContext.ts); moved by its setter below.
  const homeShown = useRouteShownSignal(isHomePath(location.pathname));
  const homeRef = useRef<HTMLDivElement>(null);
  // Home's endless animations held while it is away: nobody sees them (utils/hidden-motion.ts).
  useMotionHeld(homeRef, mainWindow && !isHomePath(location.pathname));

  // The Mac app's floating quick bar panel (desktop/QuickBarPanel.swift): the bar alone, no app around it.
  if (location.pathname === '/quickbar') return <QuickBarPanelPage />;
  if (isPopoutPath(location.pathname)) return <><StaleBuildPill /><LinkCaptureHost /><PluginDialogHost /><PasswordsUnlockHost /><SessionRawViewHost /><SessionContextLayersHost /><AnywhereFileViewer /><ThreadLinksSwitch /><VoiceElsewhereCards /><PopoutRoot /><DialogResizeEdges /></>;

  const isHome = isHomePath(location.pathname);

  return (
    <AppShell>
      <DebugCrashProbe />
      <StaleBuildPill />
      <RecoverUnsavedNotes />
      <LinkCaptureHost />
      <PluginDialogHost />
      <PasswordsUnlockHost />
      <SessionRawViewHost />
      <SessionContextLayersHost />
      <AnywhereFileViewer />
      <ThreadLinkOpener />
      <LateRefusals />
      <PageFind />
      <UnpairedNotice />
      <ApprovalPrompts />
      <QuickBarHost />
      <HostConnectCard />
      <VoiceElsewhereCards />
      <FirstRunHost />
      <TopicDialogsHost />
      <DialogResizeEdges />
      <div ref={homeRef} className={isHome ? 'main-page-wrapper' : `main-page-wrapper ${HOME_AWAY_CLASS}`} aria-hidden={isHome ? undefined : true}>
        <HiddenHomeKeeper home={homeRef} hidden={!isHome} />
        <RouteShownSignalSetter signal={homeShown} shown={isHome} />
        <RouteShownContext.Provider value={isHome}>
          <RouteShownSignalContext.Provider value={homeShown}>
            <HeldRouteLocation>
              <StableMainPage visible={isHome} navigateRef={navigateRef} />
            </HeldRouteLocation>
          </RouteShownSignalContext.Provider>
        </RouteShownContext.Provider>
      </div>
      {/* Every other page, in one box that is always there (display: contents, so the page is laid
          out as a child of the page area). Home's siblings never change: in WebKit a page leaving
          beside Home restyled all of Home (it became the area's last child), 1.1 s on a dev host. */}
      <div className="app-routed-page">
      <Routes>
        <Route path="/" element={null} />
        {apps.all.filter((app) => app.kind === 'core' && !app.persistent && app.component).map((app) => (
          <Route key={`${app.key}:${app.generation}`} path={app.path} element={<CoreAppView app={app} />} />
        ))}
        <Route path="/tasks/:id" element={<TaskRedirect />} />
        <Route path="/search" element={<Navigate to="/" replace />} />
        <Route path="/sessions" element={<SessionsRedirect />} />
        <Route path="/cron" element={<Navigate to="/routines" replace />} />
        <Route path="/usage" element={<Navigate to="/settings#usage" replace />} />
        <Route path="/org" element={<OrgPage />} />
        <Route path="/open-ref" element={<OpenAgentRefPage />} />
        <Route path="/connect-extension" element={<ConnectExtensionPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/commands" element={<CommandsPage />} />
        {/* The Skills page was removed 2026-10-31 (its on/off switch was never used and
            Claude Code never read it); an old link lands on Settings. */}
        <Route path="/skills" element={<Navigate to="/settings" replace />} />
        <Route path="/memory" element={<MemoryPage />} />
        <Route path="/plugins/new" element={<CreatePluginPage />} />
        <Route path="/hooks" element={<Navigate to="/settings#hooks" replace />} />
        {/* Repositories has no Settings section for now (feature not ready). */}
        <Route path="/repos" element={<Navigate to="/settings" replace />} />
        {/* The Time UI is the walnut-time Plugin App; the old Settings section it
            used to point at was deleted with the duplicate views. An uninstalled
            App answers with its own "disabled or uninstalled" card, which is a
            better answer than a Settings page with no Time row on it. */}
        <Route path="/time" element={<Navigate to="/apps/walnut-time~main" replace />} />
        <Route path="/timeline" element={<Navigate to="/settings" replace />} />
        <Route path="/chat" element={<Navigate to="/" replace />} />
        <Route path="/apps/:appId/*" element={<AppHostPage />} />
        {pluginUi.pages.map((page) => {
          const PluginPage = page.value.component;
          return (
            <Route
              key={`${page.key}:${page.generation}`}
              path={page.value.path}
              element={(
                <PluginBoundary
                  pluginId={page.pluginId}
                  pluginName={page.pluginName}
                  resetKey={page.generation}
                >
                  <PluginBounds className="plugin-native-page" data-plugin-id={page.pluginId}>
                    <PluginPage />
                  </PluginBounds>
                </PluginBoundary>
              )}
            />
          );
        })}
        <Route path="*" element={pluginRuntime.ready ? <Navigate to="/" replace /> : <LoadingState size="pane" title="Loading plugins…" />} />
      </Routes>
      </div>
    </AppShell>
  );
}
