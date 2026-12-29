/**
 * The phone's plugin launcher (`/popout?view=phone-apps`): the Apps plugins added to this Walnut,
 * one row each, and a tap opens the App alone in this same window (`view=app`, PopoutAppView).
 *
 * The iPhone app shows this page in a web view signed in with its own device token
 * (ios-native/Walnut/Views/Apps/PluginAppsView.swift), so a plugin's App runs on the phone with
 * no phone code of its own: the same module, the same server routes and ops the console uses.
 * The phone's Back goes from an App to this list (the web view's own history); its Done closes
 * the page. Rows come from the App Registry (phone-apps-model.ts), so a plugin turned off or
 * uninstalled is gone from here too, and so is an App hidden in the focus space the person is in.
 */
import { useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { useAppCatalog } from '@/apps/hooks';
import { useFocusSnapshot } from '@/focus-spaces/focus-store';
import { useHiddenInFocus } from '@/focus-spaces/useFocusApps';
import { useWebPluginRuntime } from '@/plugins/runtime-store';
import { AppGlyph } from '@/components/apps-page/app-bits';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { phoneAppRows } from './phone-apps-model';
import './popout-phone-apps.css';

export function PopoutPhoneApps() {
  const catalog = useAppCatalog();
  const runtime = useWebPluginRuntime();
  const navigate = useNavigate();
  useEffect(() => { document.title = 'Apps · Walnut'; }, []);

  const hiddenInFocus = useHiddenInFocus();
  // Until the focus is known no row shows: one hidden there would flash and could be tapped.
  const focusUnknown = !useFocusSnapshot().loaded;
  const all = phoneAppRows(catalog.all);
  const rows = focusUnknown ? [] : all.filter((row) => !hiddenInFocus(row.app));
  const loading = focusUnknown || !runtime.ready || runtime.loading || catalog.loadingWebviews;

  if (rows.length === 0) {
    if (loading) return <LoadingState size="pane" title="Loading apps…" testId="phone-apps-loading" />;
    return (
      <EmptyState
        size="pane"
        title={all.length ? 'No apps in this focus space' : 'No plugin apps yet'}
        hint={all.length
          ? 'Show one on your computer: Settings, Focus. It shows up here by itself.'
          : 'Add one on your computer: Walnut, Apps. It shows up here by itself.'}
        testId="phone-apps-empty"
      />
    );
  }

  return (
    <main className="phone-apps" data-testid="phone-apps">
      <ul className="phone-apps-list" aria-label="Plugin apps">
        {rows.map((row) => {
          return (
            <li key={row.key}>
              <button
                type="button"
                className="btn btn-block btn-ghost phone-apps-row"
                data-testid={`phone-apps-row-${row.key}`}
                onClick={() => navigate(row.to)}
              >
                <span className="phone-apps-tile" aria-hidden="true"><AppGlyph app={row.app} size={20} /></span>
                <span className="phone-apps-text">
                  <span className="phone-apps-title">{row.title}</span>
                  {row.pluginName ? <span className="phone-apps-plugin">{row.pluginName}</span> : null}
                </span>
                <span className="phone-apps-chevron" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
