/**
 * Which Apps the phone's plugin launcher lists (`/popout?view=phone-apps`, PopoutPhoneApps.tsx).
 *
 * The iPhone app opens this launcher in a web view (ios-native PluginAppsView.swift): it lists
 * every App a plugin added, native or legacy webview, read from the same App Registry the
 * console's Apps page reads, so the phone shows exactly the Apps this Walnut runs and nothing
 * the registry would not open. It is the phone's Apps page, so an App hidden from the Sidebar
 * and the Command Palette is listed here as it is there. Core Apps stay out: the phone draws its own Tasks, Notes, Inbox
 * and Settings natively.
 *
 * Pure, so a unit test pins the choice without a browser.
 */
import type { RegisteredApp } from '@/apps/registry';
import { popoutPath } from './openPopout';

export interface PhoneAppRow {
  key: string;
  app: RegisteredApp;
  title: string;
  /** The plugin's name when it says more than the App's own title (a plugin with two Apps). */
  pluginName?: string;
  /** Where a tap goes: the App alone in this same window (PopoutAppView). */
  to: string;
}

/** The launcher's rows: plugin Apps only, ordered by title so a reinstall does not reshuffle them. */
export function phoneAppRows(apps: readonly RegisteredApp[]): PhoneAppRow[] {
  return apps
    .filter((app) => app.kind !== 'core' && !!app.pluginId)
    .map((app) => ({
      key: app.key,
      app,
      title: app.title,
      ...(app.pluginName && app.pluginName !== app.title ? { pluginName: app.pluginName } : {}),
      to: popoutPath('app', { app: app.key }),
    }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
}
