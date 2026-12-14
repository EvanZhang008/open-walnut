/**
 * Settings > Phones & Cloud itself: it has no page of its own, it opens the tab the
 * phone uses (cloud/PhonesCloudTabs.tsx) once the device list says which, and shows
 * the tab bar over a loading line until then.
 *
 * The bar is live while it waits (Tailscale's first probe can take seconds), so the
 * person may pick a tab first, and the tab they pick wins (2026-11-05, WebKit: a tab
 * pressed just as the answer came in did nothing). Three rules keep it so: the move
 * waits while a press on the bar is down, read as it is when the move would run, because
 * moving swaps the tab under the pointer for another one and the browser then clicks
 * neither; a press that comes while the move is still on its way takes the move back;
 * and the move happens only while the page is still where it opened, so a tab opened
 * meanwhile is kept (ways-model `landingMayMove`, `landingTakeBackAtPress`).
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { SettingsSection, SettingsGroup } from '../SettingsSection';
import { LoadingState } from '../../common/EmptyState';
import { PHONES_CLOUD_PANE } from '../settings-way-panes';
import { PRESS_MAX_MS } from '../../controls/press-keeps-target';
import { PANE_TITLE, TabBar, usePhonesCloudView } from './cloud/PhonesCloudTabs';
import { landingMayMove, landingTakeBackAtPress } from './cloud/ways-model';

/**
 * Whether a press on the bar is down: as state, so the landing's effect runs again when it ends, and
 * live, for that effect to read when it runs. The effect a render scheduled before the press can run
 * only as the press goes down (React runs pending effects before the press's own update), and its
 * render's state still says no press. The press ends after the release's own click has run.
 */
function usePressDown(): [boolean, { readonly current: boolean }, (e: ReactPointerEvent) => void] {
  const [down, setDown] = useState(false);
  const live = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const onPointerDownCapture = useCallback((e: ReactPointerEvent) => {
    if (!e.isPrimary || stop.current) return;
    live.current = true;
    setDown(true);
    const release = () => {
      stop.current?.();
      // A timer, not now: the release's click is dispatched right after pointerup, in the same task.
      // Live again only if no other press went down meanwhile.
      window.setTimeout(() => {
        if (!stop.current) live.current = false;
        setDown(false);
      }, 0);
    };
    const timer = window.setTimeout(release, PRESS_MAX_MS);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    // A tab is a link: dragged, it starts the browser's own drag, and WebKit then sends no pointerup.
    window.addEventListener('dragstart', release, true);
    window.addEventListener('blur', release);
    stop.current = () => {
      stop.current = null;
      window.clearTimeout(timer);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('dragstart', release, true);
      window.removeEventListener('blur', release);
    };
  }, []);
  return [down, live, onPointerDownCapture];
}

/** Phones & Cloud itself: opens the tab in use once the list says which. */
export function PhonesCloudLanding() {
  const navigate = useNavigate();
  const view = usePhonesCloudView();
  const [pressDown, pressing, onPressDown] = usePressDown();
  // The tab the landing moved the address to. This pane still shows while that move renders.
  const movedTo = useRef<string | null>(null);
  const onPointerDownCapture = (e: ReactPointerEvent) => {
    onPressDown(e);
    // A main-button press only: a right click opens no tab, so it leaves the landing's move alone.
    if (!e.isPrimary || e.button !== 0) return;
    // A press while the move is on its way: take it back, so the pane is not swapped under the press.
    const back = landingTakeBackAtPress(window.location.hash, movedTo.current, PHONES_CLOUD_PANE);
    movedTo.current = null;
    if (back) navigate({ hash: back }, { replace: true });
  };
  useEffect(() => {
    // A tab the person picked while the list loaded stays open, and a press on the bar ends before
    // the landing moves the tabs under it (landingMayMove, on the address and the press as they are now).
    if (!view.landing || pressDown) return;
    if (landingMayMove(window.location.hash, PHONES_CLOUD_PANE, pressing.current)) {
      movedTo.current = view.landing;
      navigate({ hash: `#${view.landing}` }, { replace: true });
    }
  }, [view.landing, pressDown, navigate]);
  return (
    <SettingsSection id={PHONES_CLOUD_PANE} title={PANE_TITLE}>
      <div
        className="pc-head"
        onPointerDownCapture={onPointerDownCapture}
        data-landing-waits={view.landing && pressDown ? 'press' : undefined}
      >
        <TabBar tabs={view.tabs} current={null} />
      </div>
      <SettingsGroup>
        <LoadingState title={view.now.title} />
      </SettingsGroup>
    </SettingsSection>
  );
}
