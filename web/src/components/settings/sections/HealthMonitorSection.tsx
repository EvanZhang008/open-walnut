/**
 * Settings > Walnut Health: Walnut's own alarms, like a CloudWatch alarm list
 * (server: src/core/health-monitor/). One row per alarm with its state, value,
 * condition and 24-hour spark; a row opens to its history and what Walnut did
 * (an auto-fix, a fix task, a card), with Mute and Turn off.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useElementWidth } from '@/hooks/useElementWidth';
import { tableFit } from '../table-fit';
import { Link } from 'react-router-dom';
import { changeAlarm, fetchAlarm, fetchHealth, setFixTasks, type AlarmDetail, type AlarmRow, type AlarmState, type FixTasksMode, type HealthView } from '@/api/health-monitor';
import { useEvent } from '@/hooks/useWebSocket';
import { taskPath } from '@/utils/task-path';
import { SettingsGroup, SettingsNotice, SettingsRow } from '../SettingsSection';
import { SettingsDataCard } from '../SettingsDataCard';
import { EmptyState, LoadingState } from '../../common/EmptyState';
import { SettingsButton } from '../inputs/SettingsButton';
import { SectionCard } from '../inputs/SectionCard';
import { NoticeStatus, type NoticeTone } from '@/components/common/NoticeCard';
import { SegmentedControl } from '../inputs/SegmentedControl';
import { HealthErrorLog } from './HealthErrorLog';
import '@/styles/settings-sections-addons.css';
import '@/styles/health-monitor.css';
import { lineStart, pointInTime, timeAgo } from '@/utils/time';

export const HEALTH_BLURB = 'Walnut watches its own health every minute: disk, host links, stalls, slow sends, hung sessions, restarts and every kind of warning or error in its logs. An alarm first tries a safe fix, then files one fix task; only what needs you reaches you.';

const FIX_OPTIONS: ReadonlyArray<{ value: FixTasksMode; label: string; testId: string; title: string }> = [
  { value: 'start', label: 'Start fixing it', testId: 'health-fix-start', title: 'File a fix task and start a session on it (at most 5 a day; sessions cost model usage)' },
  { value: 'record', label: 'Only file a task', testId: 'health-fix-record', title: 'File a fix task in the Walnut project; nothing runs until someone starts it' },
  { value: 'off', label: 'Do nothing', testId: 'health-fix-off', title: 'Show the alarm here only' },
];

const STATE_LABEL: Record<AlarmState, string> = { ALARM: 'Alarm', OK: 'OK', INSUFFICIENT_DATA: 'No data' }; // empty-state-ok: state label map
/** An alarm's state is a dot and a word: red when it fires, green when clear, grey with no data. */
const STATE_TONE: Record<AlarmState, NoticeTone> = { ALARM: 'error', OK: 'ok', INSUFFICIENT_DATA: 'muted' };

/** How long ago a moment in ms was, as every age reads in a sentence (timeAgo long). */
const ago = (ms: number, now: number): string => timeAgo(new Date(ms).toISOString(), { long: true, now });

function fmt(v: number | null, unit: string): string {
  if (v === null) return '-';
  const n = Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : String(Math.round(v * 10) / 10);
  return unit ? `${n} ${unit}` : n;
}

export function Spark({ points, state }: { points: Array<number | null>; state: AlarmState }) {
  const vals = points.filter((p): p is number => p !== null);
  // An alarm with too little data draws no line: a flat line would read as a steady reading.
  if (!vals.length || state === 'INSUFFICIENT_DATA') return <span className="health-spark-empty">No data</span>; // empty-state-ok: a table cell's value
  // One reading is not a line: drawn as one it is a stray tick at the cell's edge.
  if (vals.length < 2) return <span className="health-spark-empty">One reading</span>;
  const max = Math.max(...vals, 1e-9);
  const min = Math.min(...vals, 0);
  const w = 120;
  const h = 22;
  const step = points.length > 1 ? w / (points.length - 1) : w;
  let d = '';
  // A reading with no neighbour is a dot: as a path it is a one-pixel tick at the cell's edge.
  const dots: Array<[number, number]> = [];
  points.forEach((p, i) => {
    if (p === null) return;
    const x = i * step;
    const y = h - 2 - ((p - min) / (max - min || 1)) * (h - 4);
    const joined = (i > 0 && points[i - 1] != null) || (i < points.length - 1 && points[i + 1] != null);
    if (!joined) { dots.push([x, y]); return; }
    d += `${d && points[i - 1] !== null ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
  });
  return (
    <svg className={`health-spark health-spark-${state}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {d && <path d={d} fill="none" strokeWidth="1.5" />}
      {dots.map(([x, y]) => <circle key={x} cx={Math.min(w - 2, Math.max(2, x))} cy={y} r="2" />)}
    </svg>
  );
}

/**
 * The row's last action, with when: it is a record of what was done, which a server whose actions
 * are off (or a later mute) does not undo, so it reads as the past (2026-11-22 audit: "opened a fix
 * task and started it" under "nothing is filed or started" read as a contradiction).
 */
function whatWalnutDid(row: AlarmRow, now: number): string {
  if (row.held) return row.override?.enabled === false ? 'Turned off: no actions' : 'Muted: no actions for now';
  const last = row.actions[row.actions.length - 1];
  if (!last) return row.state === 'ALARM' ? 'Nothing done yet' : ''; // empty-state-ok: a table cell's value
  return `${last.detail}, ${ago(last.at, now)}`;
}

function AlarmDetailView({ id, now, onChanged }: { id: string; now: number; onChanged: () => void }) {
  const [detail, setDetail] = useState<AlarmDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setDetail(await fetchAlarm(id)); setError(null); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  const change = async (body: Parameters<typeof changeAlarm>[1]) => {
    setBusy(true);
    try { await changeAlarm(id, body); await load(); onChanged(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  if (error) return <SettingsNotice kind="error" role="alert">{`Couldn't read it: ${error}`}</SettingsNotice>;
  if (!detail) return <LoadingState title="Reading the alarm..." />;
  const muted = detail.override?.mutedUntil !== undefined && detail.override.mutedUntil > now;
  const off = detail.override?.enabled === false;
  return (
    <div className="health-detail" data-testid="health-detail">
      <p className="health-detail-desc">{detail.description}</p>
      {detail.signature && <p className="health-detail-sig"><code>{detail.signature}</code></p>}
      {detail.sample && <p className="health-detail-sample">Latest: {detail.sample}</p>}
      <p className="health-detail-cond">Alarm when: {detail.condition}</p>
      {detail.override && (
        <p className="health-detail-by">
          Changed {ago(detail.override.at, now)} by {detail.override.by === 'human' ? 'you' : detail.override.by.startsWith('task:') ? 'an agent' : detail.override.by}
          {detail.override.threshold !== undefined ? ` (threshold ${detail.override.threshold})` : ''}
          {detail.override.ownerTask ? ': a task owns it, so it hears this alarm instead of a new fix task' : ''}
        </p>
      )}
      <div className="health-detail-actions">
        {muted
          ? <SettingsButton busy={busy} onClick={() => void change({ muted_until: null })}>Unmute</SettingsButton>
          : <SettingsButton busy={busy} onClick={() => void change({ muted_for: '24h' })}>Mute 24 hours</SettingsButton>}
        <SettingsButton busy={busy} onClick={() => void change({ enabled: off })}>{off ? 'Turn on' : 'Turn off'}</SettingsButton>
        {detail.fixTaskId && <Link className="health-task-link" to={taskPath(detail.fixTaskId)}>{detail.override?.ownerTask === detail.fixTaskId ? 'Open the task that owns it' : 'Open its fix task'}</Link>}
      </div>
      {detail.actions.length > 0 && (
        <>
          <h4 className="health-detail-h">What Walnut did</h4>
          <ul className="health-list">
            {detail.actions.map((a) => (
              <li key={`${a.kind}-${a.at}`}>
                <span className="health-when">{ago(a.at, now)}</span>
                <span className={a.ok ? '' : 'health-failed'}>{a.detail}</span>
                {a.taskId && <> · <Link to={taskPath(a.taskId)}>task</Link></>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4 className="health-detail-h">History</h4>
      {detail.history.length === 0
        ? <EmptyState size="row" title="No state change yet" />
        : (
          <ul className="health-list">
            {[...detail.history].reverse().slice(0, 12).map((e) => (
              <li key={e.at}>
                <span className="health-when">{lineStart(pointInTime(e.at))}</span>
                {STATE_LABEL[e.from]} → <b>{STATE_LABEL[e.to]}</b>: {e.reason}
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

export function HealthMonitorSection() {
  const [view, setView] = useState<HealthView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setView(await fetchHealth()); setError(null); } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { void load(); }, 60_000);
    return () => clearInterval(t);
  }, [load]);
  useEvent('health-monitor:changed', () => { void load(); });

  const now = view?.checkedAt ?? Date.now();
  const actions = <SettingsButton onClick={() => void load()} busy={loading} busyLabel="Refreshing...">Refresh</SettingsButton>;

  return (
    <>
    <SectionCard id="walnut-health" title="Walnut Health" description={HEALTH_BLURB} actions={actions}>
      <div className="settings-addons-contents health-monitor" data-testid="health-monitor">
        {loading && !view && <LoadingState title="Reading the alarms..." />}
        {error && <SettingsNotice kind="error" role="alert">{`Couldn't read it: ${error}`}</SettingsNotice>}
        {view && (
          <>
            <div className="health-summary" data-testid="health-summary">
              {/* Alarm colour only when something is in alarm: a zero reads as plain text, like the other counts. */}
              <span className={view.counts.ALARM > 0 ? 'health-count health-count-ALARM' : 'health-count'}>{view.counts.ALARM} in alarm</span>
              <span className="health-count">{view.counts.OK} OK</span>
              <span className="health-count">{view.counts.INSUFFICIENT_DATA} no data</span>
            </div>
            {/* What Walnut may do sits with the control that sets it, apart from the counts (2026-11-22 audit). */}
            <FixTasksRow mode={view.fixTasks ?? 'record'} onChanged={() => void load()}
              fixesToday={view.fixesToday} fixesPerDay={view.fixesPerDay} actionsOn={view.actions} />
            <AlarmTable alarms={view.alarms} now={now} onChanged={() => void load()} />
          </>
        )}
      </div>
    </SectionCard>
    <HealthErrorLog />
    </>
  );
}

/**
 * The alarms, one row each, one opened at a time. A small pane (table-fit.ts) has room for the state, the
 * alarm and its reading: the last 24 hours and the last action are then rendered in the opened row, never
 * as hidden columns (a fixed-layout table keeps a hidden column's room: 2026-12-10 audit, the alarm names
 * wrapped a word a line at 390 px).
 */
export function AlarmTable({ alarms, now, onChanged }: { alarms: AlarmRow[]; now: number; onChanged: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const fit = tableFit(useElementWidth(boxRef));
  const small = fit === 'small';
  return (
    <SettingsDataCard boxRef={boxRef}>
      <table className="health-table" data-fit={fit}>
        <thead>
          <tr><th>State</th><th>Alarm</th><th>Now</th>{!small && <><th>Last 24 h</th><th>Last action</th></>}</tr>
        </thead>
        <tbody>
          {alarms.map((row) => (
            <AlarmRows key={row.id} row={row} now={now} small={small} open={openId === row.id}
              onToggle={() => setOpenId(openId === row.id ? null : row.id)} onChanged={onChanged} />
          ))}
        </tbody>
      </table>
    </SettingsDataCard>
  );
}

/**
 * The saved choice for an alarm that needs a fix. On a server whose actions are off (an isolated
 * one) nothing is filed or started whatever it says, so it reads disabled with the reason beside it
 * (2026-11-21 review: "Start fixing it" looked like a live pick while nothing could act on it).
 */
function FixTasksRow({ mode, actionsOn, onChanged, fixesToday, fixesPerDay }: {
  mode: FixTasksMode; actionsOn: boolean; onChanged: () => void; fixesToday: number; fixesPerDay: number;
}) {
  const [shown, setShown] = useState<FixTasksMode>(mode);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setShown(mode); }, [mode]);
  const pick = async (next: FixTasksMode) => {
    const before = shown;
    setShown(next);
    try { await setFixTasks(next); setError(null); onChanged(); } catch (err) { setShown(before); setError(err instanceof Error ? err.message : String(err)); }
  };
  // A saved choice is a row in a card, like every setting (2026-12-10 audit: it stood on the grey ground).
  return (
    <SettingsGroup data-testid="health-fix-tasks">
      <SettingsRow
        label="When an alarm needs a fix"
        help={<>
          <span className="health-count" data-testid="health-fixes-today">Fix tasks today: {fixesToday} of {fixesPerDay}</span>
          {/* One short line (a help line is 120 characters at most, with the count above it); the rest is on its hover. */}
          {!actionsOn && <span className="health-fix-note" data-testid="health-fix-actions-off" title="Last action shows what was done before.">Actions are off on this server, so nothing new is filed or started.</span>}
        </>}
        wide
        disabled={!actionsOn}
        error={error ? `Couldn't change it: ${error}` : undefined}
        control={<SegmentedControl<FixTasksMode> value={shown} options={FIX_OPTIONS} onChange={(v) => void pick(v)}
          aria-label="When an alarm needs a fix" disabled={!actionsOn} />}
      />
    </SettingsGroup>
  );
}

export function AlarmRows({ row, now, small, open, onToggle, onChanged }: { row: AlarmRow; now: number; small: boolean; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const label = row.signature ?? (row.labels ? Object.values(row.labels).join(', ') : '');
  const did = whatWalnutDid(row, now);
  return (
    <>
      <tr className={`health-row health-row-${row.state}${open ? ' is-open' : ''}`} data-alarm={row.id} onClick={onToggle}
        role="button" tabIndex={0} aria-expanded={open}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}>
        <td><NoticeStatus className="health-pill" tone={STATE_TONE[row.state]}>{STATE_LABEL[row.state]}</NoticeStatus></td>
        <td className="health-name">
          <span className="health-title">{row.title}</span>
          {label && <span className="health-label">{label}</span>}
          <span className="health-since">since {ago(row.since, now)}</span>
        </td>
        <td className="health-value">{fmt(row.value, row.unit)}</td>
        {!small && <><td><Spark points={row.spark} state={row.state} /></td><td className="health-did">{did}</td></>}
      </tr>
      {open && (
        <tr className="health-detail-row">
          <td colSpan={small ? 3 : 5}>
            {small && (
              <dl className="health-small-facts" data-testid="health-small-facts">
                <div><dt>Last 24 h</dt><dd><Spark points={row.spark} state={row.state} /></dd></div>
                {did && <div><dt>Last action</dt><dd className="health-did">{did}</dd></div>}
              </dl>
            )}
            <AlarmDetailView id={row.id} now={now} onChanged={onChanged} />
          </td>
        </tr>
      )}
    </>
  );
}
