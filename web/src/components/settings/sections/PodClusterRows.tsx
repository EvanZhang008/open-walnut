/**
 * Settings > Remote Hosts: one row per Kubernetes cluster coding tasks run in (docs/reference/kubernetes-pods.md),
 * after the machines and closed until opened, so its pods never read as machines. Inside, one line per pod:
 * its task, how it stands, what it keeps and costs, and when it goes. Nothing while no cluster is set up.
 * A pod has no Delete here: it goes by itself once its task is done and nothing on it would be lost.
 */
import { useEffect, useRef, useState } from 'react';
import { fetchPods, sleepPod, wakePod, type PodOverviewRow, type PodsOverview } from '@/api/pods';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { EmptyState } from '@/components/common/EmptyState';
import { NoticeClose } from '@/components/common/NoticeClose';
import { SettingsDisclosure } from '../SettingsSection';
import { dayDate } from '@/utils/time';
import { useOpenTask } from '@/hooks/useOpenTask';
import { log } from '@/utils/log';
import '@/styles/pods.css';

const POLL_MS = 10_000;

const STATE_WORDS: Record<PodOverviewRow['state'], string> = {
  wanted: 'Waiting', opening: 'Opening', awake: 'Awake', sleeping: 'Going to sleep', asleep: 'Asleep',
  waking: 'Waking', crashed: 'Stopped by itself', failed: 'Failed', closing: 'Being deleted', closed: 'Deleted',
};

/** The row's key, by state: what a press does, or that it is under way. */
const KEYS: Partial<Record<PodOverviewRow['state'], { words: string; act?: 'sleep' | 'wake' }>> = {
  awake: { words: 'Sleep', act: 'sleep' }, sleeping: { words: 'Sleeping...' }, asleep: { words: 'Wake', act: 'wake' }, waking: { words: 'Waking...' }, wanted: { words: 'Waking...' },
};

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en-US')}`;

/** The row's summary: pods awake of how many may be, and the month against its limit. Pure. */
export function clusterSummary(b: PodsOverview['backends'][number]): string {
  if (!b.status) return b.error ? 'Cannot be read' : 'Not read yet';
  const { awake, limits, month } = b.status;
  return `${awake} of ${limits.maxAwake} pods awake, ${usd(month.usd)} this month (estimate)`;
}

/** What the opened row says of its cluster. Pure. */
export function clusterHelp(b: PodsOverview['backends'][number]): string {
  if (b.removed && b.error) return `Taken out of the settings, and its pods may still cost money, but it cannot be reached: ${b.error.replace(/[.\s]+$/, '')}. Its host must stay in Remote Hosts until its pods are gone.`;
  if (b.removed) return 'Taken out of the settings. It opens no new pod; the ones it has go on until their tasks are done and they are deleted, then it leaves this list.';
  return b.error ?? (b.opens ? 'New coding tasks on the repositories you chose run here, one pod each.' : 'This cluster opens no new pod; the ones it has go on.');
}

export interface MonthRow { id: string; label: string; spent: string; help: string; setting: string }

/** The month over every cluster, then each kind of pod with an amount of its own: what happens there, and the setting that moves it. Pure. */
export function monthRows(m: NonNullable<PodsOverview['month']>, tests?: PodsOverview['tests']): MonthRow[] {
  const spent = (n: number, stop: number) => `${usd(n)} of ${usd(stop)}`;
  const hasTests = !!tests || m.tests_usd > 0;
  const rows: MonthRow[] = [{
    id: 'all', label: 'All pods this month', spent: `${spent(m.usd, m.stop_usd)} (estimate)`, setting: 'pods.month_stop_usd',
    help: 'Walnut\'s own limit, not the clusters\': at it no new pod opens. The most awake is in each controller\'s config.json.',
  }];
  if (hasTests || m.tasks_stop_usd !== m.stop_usd) rows.push({
    id: 'tasks', label: 'Coding tasks', spent: spent(Math.max(0, m.usd - m.tests_usd), m.tasks_stop_usd), setting: 'pods.tasks_month_stop_usd',
    help: 'At this amount no new pod opens for a task; the ones there go on.',
  });
  if (hasTests) rows.push({
    id: 'tests', label: 'Pods that run tests', spent: spent(m.tests_usd, m.tests_stop_usd), setting: 'pods.tests_month_stop_usd',
    help: 'At this amount none opens or wakes for a test; a running test goes on.',
  });
  return rows;
}

/** What a pod keeps, costs and when it goes, in one line. Pure. */
export function podFacts(p: PodOverviewRow, day: (iso: string) => string = dayDate): string {
  return [
    p.kept_gb ? `${Math.round(p.kept_gb)} GB disk` : '',
    p.month_usd !== undefined ? `${usd(p.month_usd)} this month` : '',
    p.kept_reason ? `Kept: ${p.kept_reason.replace(/[.\s]+$/, '')}` : p.delete_at ? `Goes ${day(p.delete_at)}` : '',
  ].filter(Boolean).join(', ');
}

export function PodClusterRows() {
  const on = useExperimental('task_pods');
  const [data, setData] = useState<PodsOverview | null>(null);
  const alive = useRef(true);
  const load = useLeanCallback(() => fetchPods().then((d) => { if (alive.current) setData(d); }, (err: unknown) => {
    log.warn('pods', 'the pods could not be read', { error: String(err) });
  }), []);
  useEffect(() => {
    alive.current = true;
    if (!on) return () => { alive.current = false; };
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => { alive.current = false; clearInterval(timer); };
  }, [on, load]);
  if (!on || !data?.on) return null;
  return <>{data.backends.map((b) => (
    <SettingsDisclosure key={b.id} id={`pods-${b.id}`} label={b.label} summary={clusterSummary(b)} data-testid={`pods-cluster-${b.id}`}
      help={clusterHelp(b)}>
      <PodLines rows={data.pods.filter((p) => p.backend === b.id)} onChanged={load} />
    </SettingsDisclosure>
  ))}
    {data.month && monthRows(data.month, data.tests).map((r) => (
      <div key={r.id} className={r.id === 'all' ? 'settings-row' : 'settings-row settings-row-indent'} data-testid={`pods-month-${r.id}`}>
        <span className="settings-row-copy">
          <span className="settings-row-label">{r.label}</span>
          <span className="settings-row-help">{r.help} Change the amount in config.yaml: <code>{r.setting}</code></span>
        </span>
        <span className="settings-row-actions"><span className="settings-row-value">{r.spent}</span></span>
      </div>
    ))}
  </>;
}

function PodLines({ rows, onChanged }: { rows: PodOverviewRow[]; onChanged: () => Promise<void> }) {
  if (!rows.length) return <EmptyState size="row" title="No pods now" className="settings-row settings-row-indent" />;
  return <>{rows.map((p) => <PodLine key={p.name} pod={p} onChanged={onChanged} />)}</>;
}

function PodLine({ pod, onChanged }: { pod: PodOverviewRow; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); await onChanged(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const openTask = useOpenTask();
  const facts = podFacts(pod);
  const taskId = pod.task?.id;
  return (
    <div className="settings-row settings-row-indent pods-row" data-indent="true" data-testid={`pods-row-${pod.name}`} data-state={pod.state}>
      <span className="settings-row-copy">
        {taskId
          ? <span className="settings-row-label"><button type="button" className="btn btn-link btn-link-title" onClick={() => openTask(taskId)}>{pod.task!.title}</button></span>
          : <span className="settings-row-label">{pod.test ? `Test pod${pod.test.to ? `, in use by ${pod.test.to}` : ''}` : 'A pod with no task'}</span>}
        <span className="settings-row-help">{STATE_WORDS[pod.state]}{pod.message ? `: ${pod.message}` : ''}</span>
        {facts && <span className="settings-row-help">{facts}</span>}
        {error && <span className="settings-row-help pods-row-error" role="alert">{error} <NoticeClose onClose={() => setError(null)} label="Hide this line" testId="pods-row-error-close" /></span>}
      </span>
      <span className="settings-row-actions">
        {/* One key through sleep and wake, so the focus stays on it while the pod changes under it. */}
        {KEYS[pod.state] && !pod.test && (
          <button type="button" className="btn btn-sm" aria-disabled={busy || !KEYS[pod.state]!.act || undefined} aria-busy={busy || !KEYS[pod.state]!.act || undefined}
            aria-label={`${KEYS[pod.state]!.words}: the pod of ${pod.task?.title ?? pod.name}`}
            onClick={() => { const what = KEYS[pod.state]?.act; if (what && !busy) void act(() => (what === 'sleep' ? sleepPod : wakePod)(pod.name)); }}>
            {KEYS[pod.state]!.words}
          </button>
        )}
      </span>
    </div>
  );
}
