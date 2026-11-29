/**
 * A plugin's one "Runs on" row (experiment `plugin_backend_on_host`): GET
 * /api/plugin-runtime/<id>/runs-on reads it (src/core/plugins/runs-on-view.ts writes every word),
 * PUT .../jobs/run-on picks a machine ('' is Automatic), POST .../backend/sign-in-here lifts the hold
 * a sign-in changed on another machine puts on it.
 */
import { apiGet, apiPost, apiPut } from './client';
import type { RunsOnOption, RunsOnView } from '../../../src/core/plugins/runs-on-view';

export type { RunsOnOption, RunsOnView };

const base = (pluginId: string) => `/api/plugin-runtime/${encodeURIComponent(pluginId)}`;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const STATES = ['automatic', 'chosen', 'misfit', 'choose', 'none'] as const;

/** The view, or null for an answer this page cannot read (an older server, a row that does not apply). */
export function readRunsOnView(raw: unknown): RunsOnView | null {
  const r = obj(raw);
  const pluginId = str(r?.pluginId);
  if (!r || !pluginId || r.applies !== true) return null;
  const button = obj(r.button);
  const help = obj(r.help);
  if (!button || !help || !STATES.includes(r.state as typeof STATES[number])) return null;
  const options: RunsOnOption[] = [];
  for (const o of Array.isArray(r.options) ? r.options : []) {
    const x = obj(o);
    const key = str(x?.key);
    const name = str(x?.name);
    if (key === null || !name) continue;
    options.push({ key, name, detail: str(x?.detail) ?? '', enabled: x?.enabled === true, picked: x?.picked === true, dot: x?.dot === 'on' || x?.dot === 'off' ? x.dot : null });
  }
  const away = obj(r.away);
  const hold = obj(r.hold);
  return {
    pluginId,
    applies: true,
    state: r.state as RunsOnView['state'],
    chosen: str(r.chosen),
    runsOn: str(r.runsOn),
    runsOnLabel: str(r.runsOnLabel),
    elsewhere: r.elsewhere === true,
    button: { label: str(button.label) ?? '', disabled: button.disabled === true },
    help: { text: str(help.text) ?? '', tone: help.tone === 'warning' ? 'warning' : null },
    options,
    away: away && str(away.host) ? { host: str(away.host)!, label: str(away.label) ?? str(away.host)!, words: str(away.words) ?? '', needs: str(away.needs) ?? '' } : null,
    hold: hold && str(hold.host) ? {
      host: str(hold.host)!, label: str(hold.label) ?? str(hold.host)!, words: str(hold.words) ?? '', action: str(hold.action) ?? 'Sign in here', actionTitle: str(hold.actionTitle) ?? '',
    } : null,
    needs: str(r.needs),
  };
}

export async function fetchRunsOn(pluginId: string): Promise<RunsOnView | null> {
  const raw = await apiGet<unknown>(`${base(pluginId)}/runs-on`, undefined, { quietStatuses: [404, 503], priority: 'low' });
  return readRunsOnView(raw);
}

/** Pick where it runs: '' is Automatic. Answers the words the server has for a placement, if any. */
export async function putRunsOn(pluginId: string, runOn: string): Promise<{ backend?: string }> {
  return apiPut<{ backend?: string }>(`${base(pluginId)}/jobs/run-on`, { runOn });
}

/** Run it here again with this machine's own sign-in (the hold's way out). Answers what happened. */
export async function signInHere(pluginId: string): Promise<{ backend?: string }> {
  return apiPost<{ backend?: string }>(`${base(pluginId)}/backend/sign-in-here`, {});
}
