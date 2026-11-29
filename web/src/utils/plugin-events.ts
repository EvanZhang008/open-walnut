import { holdRefreshes } from '@/utils/coalesce-refresh';

/**
 * Cross-component refresh signal for the Apps page's plugin views.
 *
 * usePluginStore (add/update/remove source) and PluginConfigCards (save
 * config) each mutate which plugins exist / their status, but they render from
 * independent fetches. Emitting this event after any mutation lets both
 * refetch without a page reload, so a plugin's detail page shows the new
 * plugin's form right after its source is added.
 */
export const PLUGINS_CHANGED_EVENT = 'walnut:plugins-changed';

/** The coalesced reloads of the plugin lists (the Apps page's, the plugin loader's catalogue). */
export const PLUGIN_REFRESH_GROUP = 'plugins';

/**
 * A change the page makes to the plugins (install, update, remove, turn on or off): the lists'
 * reloads wait for its answer, so the socket events it causes and the page's own reload after it
 * cost one reload, not one each (N2-10).
 */
export async function pluginChangeFetch(input: string, init: RequestInit): Promise<Response> {
  const release = holdRefreshes(PLUGIN_REFRESH_GROUP);
  try {
    return await fetch(input, init);
  } finally {
    release();
  }
}

/** Emit once per delay — a later echo covers the server's async soft reload. */
export function emitPluginsChanged(delaysMs: number[] = [0]): void {
  for (const delay of delaysMs) {
    setTimeout(() => window.dispatchEvent(new Event(PLUGINS_CHANGED_EVENT)), delay);
  }
}
