/**
 * Page use: where the user goes in Walnut and what he never opens (2026-10-31, the user:
 * panes nobody opened in a year should not be kept). Counts come from this machine only
 * (api/page-visits.ts, src/core/page-visits.ts); the list of what exists comes from the
 * same sources the nav and the sidebar draw, so a page nobody opened shows as such.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { clearVisits, fetchVisits, type VisitStore } from '@/api/page-visits';
import { knownPlaces, placeOfKey, type PaneName } from './page-use-model';
import { useAppCatalog } from '@/apps/hooks';
import { SettingsGroup, SettingsNotice, SettingsRow } from '../SettingsSection';
import { EmptyState, LoadingState } from '../../common/EmptyState';
import { SettingsButton } from '../inputs/SettingsButton';
import { SectionCard } from '../inputs/SectionCard';
import '@/styles/settings-sections-addons.css';
import '@/styles/page-use.css';
import { dayDate, fullTime, timeAgo } from '@/utils/time';
import { localHostWords } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';

/** The pane's lead sentence; it names the server's machine by its platform. */
export function pageUseBlurb(): string {
  return `How often you open each page and Settings pane on ${localHostWords()}. Only counts and dates are kept, never what was on the page, and nothing leaves this machine.`;
}

const DAY_MS = 86_400_000;

function lastDays(days: Record<string, number>, n: number, now: number): number {
  const cutoff = new Date(now - n * DAY_MS).toISOString().slice(0, 10);
  return Object.entries(days).reduce((sum, [d, c]) => (d >= cutoff ? sum + c : sum), 0);
}

export function PageUseSection({ corePanes }: { corePanes: ReadonlyArray<PaneName> }) {
  useServerPlatform();
  const apps = useAppCatalog();
  const [armed, setArmed] = useState(false);
  const [store, setStore] = useState<VisitStore | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try { setStore(await fetchVisits()); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Settings holds Walnut's own panes only; a plugin's settings are on its page in Apps.
  const places = useMemo(() => knownPlaces(apps.all, corePanes), [apps.all, corePanes]);
  const now = Date.now();
  const opened = useMemo(() => {
    if (!store) return [];
    const labelOf = new Map(places.map((p) => [p.key, p]));
    return Object.entries(store.keys)
      .map(([key, e]) => ({ key, entry: e, place: labelOf.get(key) ?? placeOfKey(key) }))
      .sort((a, b) => b.entry.count - a.entry.count || b.entry.lastAt.localeCompare(a.entry.lastAt));
  }, [store, places]);
  const never = useMemo(() => (store ? places.filter((p) => !store.keys[p.key]) : []), [store, places]);

  // Two presses, not a confirm dialog (the Mac app's web view shows none).
  const reset = async () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    await clearVisits().catch(() => {});
    await load();
  };

  const actions = (
    <SettingsButton onClick={() => void load()} busy={loading} busyLabel="Refreshing...">Refresh</SettingsButton>
  );

  return (
    <SectionCard id="page-use" title="Page Use" description={pageUseBlurb()} actions={actions}>
      <div className="settings-addons-contents page-use" data-testid="page-use">
        {loading && !store && <LoadingState title="Reading the counts..." />}
        {error && <SettingsNotice kind="error" role="alert">{`Couldn't read it: ${error}`}</SettingsNotice>}
        {store && (
          <SettingsGroup
            heading="Opened"
            footer={`Counting since ${dayDate(store.since)}.`}
          >
            {opened.length === 0 && <EmptyState title="Nothing counted yet" hint="Open a page and it shows here within a few seconds." />}
            {opened.length > 0 && (
              <div className="settings-row settings-row-stacked" data-wide="true">
                <table className="page-use-table" data-testid="page-use-opened">
                  <thead>
                    <tr><th>Page</th><th>Where</th><th>Visits</th><th>Last 30 days</th><th>Last opened</th></tr>
                  </thead>
                  <tbody>
                    {opened.map(({ key, entry, place }) => (
                      <tr key={key} data-key={key}>
                        <td title={key}>{place.label}</td>
                        <td>{place.where}</td>
                        <td>{entry.count}</td>
                        <td>{lastDays(entry.days, 30, now)}</td>
                        <td title={fullTime(entry.lastAt)}>{timeAgo(entry.lastAt, { now })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SettingsGroup>
        )}
        {store && (
          <SettingsGroup heading={`Never opened (${never.length})`}>
            {never.length === 0
              ? <SettingsRow label="You have opened every page." />
              : (
                <div className="settings-row settings-row-stacked" data-wide="true">
                  <ul className="page-use-never" data-testid="page-use-never">
                    {never.map((p) => <li key={p.key} data-key={p.key}><span>{p.label}</span> <span className="page-use-where">{p.where}</span></li>)}
                  </ul>
                </div>
              )}
          </SettingsGroup>
        )}
        {store && (
          <SettingsGroup>
            <SettingsRow label="Clear the counts" help="Starts counting again from now." control={<SettingsButton onClick={() => void reset()}>{armed ? 'Press again to clear' : 'Clear'}</SettingsButton>} />
          </SettingsGroup>
        )}
      </div>
    </SectionCard>
  );
}
