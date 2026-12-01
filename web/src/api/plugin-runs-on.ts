/**
 * A plugin's one "Runs on" row (experiment `plugin_backend_on_host`): GET
 * /api/plugin-runtime/<id>/runs-on reads it (src/core/plugins/runs-on-view.ts writes every word),
 * PUT .../jobs/run-on picks a machine ('' is Automatic), POST .../backend/sign-in-here lifts the hold
 * a sign-in changed on another machine puts on it.
 */
import { apiGet, apiPost, apiPut } from './client';
import { ApiError } from './api-error';
import type { RunsOnOption, RunsOnView } from '../../../src/core/plugins/runs-on-view';

export type { RunsOnOption, RunsOnView };

const base = (pluginId: string) => `/api/plugin-runtime/${encodeURIComponent(pluginId)}`;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const STATES = ['automatic', 'chosen', 'misfit', 'choose', 'none'] as const;
const THERE = ['running', 'starting', 'away'] as const;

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
  const signIn = obj(r.signIn);
  const retry = obj(r.retry);
  const menuLink = obj(r.menuLink);
  const helpLink = obj(r.helpLink);
  // The three facts every view reads alike (picked, runs where, can do its work); an older server
  // that sends none reads as nothing known.
  const facts = obj(r.facts);
  return {
    pluginId,
    applies: true,
    state: r.state as RunsOnView['state'],
    chosen: str(r.chosen),
    runsOn: str(r.runsOn),
    runsOnLabel: str(r.runsOnLabel),
    elsewhere: r.elsewhere === true,
    placedElsewhere: r.placedElsewhere === true,
    button: { label: str(button.label) ?? '', disabled: button.disabled === true },
    help: { text: str(help.text) ?? '', tone: help.tone === 'warning' ? 'warning' : null },
    options,
    away: away && str(away.host) ? {
      host: str(away.host)!, label: str(away.label) ?? str(away.host)!, words: str(away.words) ?? '', needs: str(away.needs) ?? '', settingsSave: away.settingsSave === true,
    } : null,
    hold: hold && str(hold.host) ? {
      host: str(hold.host)!, label: str(hold.label) ?? str(hold.host)!, words: str(hold.words) ?? '', action: str(hold.action), actionTitle: str(hold.actionTitle) ?? '',
    } : null,
    ...(signIn && str(signIn.host) ? { signIn: { host: str(signIn.host)!, label: str(signIn.label) ?? str(signIn.host)!, words: str(signIn.words) ?? '', more: str(signIn.more) ?? '' } } : {}),
    ...(retry && str(retry.host) && str(retry.action) ? { retry: { host: str(retry.host)!, label: str(retry.label) ?? str(retry.host)!, action: str(retry.action)!, title: str(retry.title) ?? '', ...(str(retry.offline) ? { offline: str(retry.offline)! } : {}) } } : {}),
    ...(helpLink && str(helpLink.text) && /^https:\/\//.test(str(helpLink.href) ?? '') ? { helpLink: { text: str(helpLink.text)!, href: str(helpLink.href)! } } : {}),
    details: str(r.details),
    menuNote: str(r.menuNote),
    ...(menuLink && str(menuLink.label) && /^https:\/\//.test(str(menuLink.href) ?? '') ? { menuLink: { label: str(menuLink.label)!, href: str(menuLink.href)! } } : {}),
    facts: {
      picked: str(facts?.picked),
      runsNow: str(facts?.runsNow),
      readable: facts?.readable === true,
      there: THERE.includes(facts?.there as typeof THERE[number]) ? facts!.there as typeof THERE[number] : null,
    },
    needs: str(r.needs),
  };
}

/**
 * One read of the row: a view; `none`, the server answered that the row does not apply (a replica, a
 * plugin with nothing to place); `absent`, an older server with no such read (a 404, or a page where
 * JSON was due), so the page keeps the control it had. Anything else throws: a deadline (the
 * route's 4 s 503), a server restarting, a lost link.
 */
export type RunsOnRead = { kind: 'view'; view: RunsOnView } | { kind: 'none' } | { kind: 'absent' };

export async function fetchRunsOn(pluginId: string): Promise<RunsOnRead> {
  let raw: unknown;
  try {
    raw = await apiGet<unknown>(`${base(pluginId)}/runs-on`, undefined, { quietStatuses: [404, 503], priority: 'low' });
  } catch (err) {
    const status = err instanceof ApiError ? err.status : null;
    // 404: no such route. A 200 that is no JSON: an older server's page fallback.
    if (status === 404 || (status !== null && status >= 200 && status < 300)) return { kind: 'absent' };
    throw err;
  }
  const view = readRunsOnView(raw);
  return view ? { kind: 'view', view } : { kind: 'none' };
}

/** A write's receipt: one short line (`backend`) and the detail behind it (`backendMore`). */
export interface RunsOnReceipt { backend?: string; backendMore?: string }

/** Pick where it runs: '' is Automatic. Answers the receipt the server has for a placement, if any. */
export async function putRunsOn(pluginId: string, runOn: string): Promise<RunsOnReceipt> {
  return apiPut<RunsOnReceipt>(`${base(pluginId)}/jobs/run-on`, { runOn });
}

/** Run it here again with this machine's own sign-in (the hold's way out). Answers what happened. */
export async function signInHere(pluginId: string): Promise<RunsOnReceipt> {
  return apiPost<RunsOnReceipt>(`${base(pluginId)}/backend/sign-in-here`, {});
}
