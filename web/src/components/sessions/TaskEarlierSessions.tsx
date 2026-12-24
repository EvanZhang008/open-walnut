/**
 * The task's earlier sessions above its current one (core/sessions/engine-switch.ts):
 * a task that switched engines keeps each earlier session as its history. Each one
 * is a collapsed, read-only block naming its engine and model; opening it reads
 * that session's transcript (the phone's row shape, GET /api/v1/sessions/:id/transcript).
 * A divider says where the engine changed and what the new session got.
 */
import { useEffect, useMemo, useState } from 'react';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { apiGet } from '@/api/client';
import { fetchTaskSessions, type TaskSessionRow } from '@/api/engine-switch';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { useHostDisplayLabels } from '@/hooks/useHostDisplayLabel';
import { engineEntry } from '@/utils/engines';
import { formatModelName } from '@/hooks/useSessionUsage';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import { AgentText } from '@/components/common/AgentText';
import { earlierParts, type ChatEarlierMessage } from './chat-earlier-parts';
import { markOpenedOnPurpose } from './EngineSwitch';
import { switchHead } from './switch-head';
import { DisclosureButton } from '@/components/controls';
import '@/styles/chat-earlier.css';
import '@/styles/engine-switch.css';

/** The task's sessions, fetched once per (task, current session). */
export function useTaskSessions(taskId: string | undefined, sessionId: string, enabled: boolean): TaskSessionRow[] {
  const [rows, setRows] = useState<{ key: string; rows: TaskSessionRow[] } | null>(null);
  const key = `${taskId}|${sessionId}`;
  useEffect(() => {
    if (!enabled || !taskId || rows?.key === key) return;
    let cancelled = false;
    fetchTaskSessions(taskId).then(
      (a) => { if (!cancelled) setRows({ key, rows: a.sessions }); },
      (err: unknown) => {
        log.warn('engine-switch', 'task sessions read failed', { taskId, error: err instanceof Error ? err.message : String(err) });
        if (!cancelled) setRows({ key, rows: [] });
      },
    );
    return () => { cancelled = true; };
  }, [enabled, taskId, key, rows?.key]);
  return rows?.key === key ? rows.rows : [];
}

function EarlierSessionBlock({ row, onOpen }: { row: TaskSessionRow; onOpen?: (sid: string) => void }) {
  const catalog = useEngineCatalog();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<ChatEarlierMessage[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || msgs) return;
    let cancelled = false;
    apiGet<{ messages?: ChatEarlierMessage[] }>(`/api/v1/sessions/${encodeURIComponent(row.session_id)}/transcript`, undefined, { priority: 'low' })
      .then((b) => { if (!cancelled) setMsgs(Array.isArray(b.messages) ? b.messages : []); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [open, msgs, row.session_id]);
  const parts = useMemo(() => earlierParts(msgs ?? []), [msgs]);
  const name = engineEntry(catalog, row.engine).displayName;
  return (
    <section className="task-earlier-session" data-testid="task-earlier-session" data-session-id={row.session_id}>
      <div className="task-earlier-head">
        <DisclosureButton className="task-earlier-toggle" expanded={open} onClick={() => setOpen((o) => !o)}>
          {name} session{row.model ? ` · ${formatModelName(row.model)}` : ''}
          {row.message_count ? ` · ${row.message_count} messages` : ''}
          {row.started_at ? ` · ${pointInTime(row.started_at)}` : ''}
        </DisclosureButton>
        {onOpen && (
          <button type="button" className="btn btn-sm" onClick={() => { markOpenedOnPurpose(row.session_id); onOpen(row.session_id); }}>Open</button>
        )}
      </div>
      {open && (
        <div className="task-earlier-body chat-earlier">
          {!msgs && !failed && <LoadingState size="row" title="Loading this session…" />}
          {failed && <UnavailableState size="row" title="This session could not be read" />}
          {parts.map((part) => part.kind === 'steps' ? (
            <div key={`steps-${part.key}`} className="chat-earlier-steps">
              {part.count === 1 ? '1 step' : `${part.count} steps`}
            </div>
          ) : part.row.kind === 'notification' ? (
            <div key={part.row.id} className="chat-earlier-steps">{part.row.text}</div>
          ) : (
            <div
              key={part.row.id}
              className={`session-msg ${part.row.role === 'user' ? 'session-msg-user' : 'session-msg-assistant'} chat-earlier-row`}
            >
              <div className="session-msg-content">
                {/* That earlier session's words: its own id, machine and folder, never the current one's. */}
                <AgentText text={part.row.text} sessionId={row.session_id} host={row.host ?? undefined} cwd={row.cwd ?? undefined} />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** The head of `row`'s divider: `earlier` is the session it took over from (its engine, and its row when the list holds it). */
function useSwitchHead(row: TaskSessionRow, earlier: { session_id: string; engine: string }, rows: readonly TaskSessionRow[]): { head: string; to: string } {
  const catalog = useEngineCatalog();
  const hostName = useHostDisplayLabels();
  const fromRow = rows.find((r) => r.session_id === earlier.session_id);
  const to = engineEntry(catalog, row.engine).displayName;
  return {
    head: switchHead(
      { engine: engineEntry(catalog, earlier.engine).displayName, ...(fromRow ? { host: hostName(fromRow.host) } : {}) },
      { engine: to, host: hostName(row.host) },
    ),
    to,
  };
}

/** "Switched Codex → Claude Code · 14:20 · resumed this session with the 3 turns it missed" */
function ResumeDivider({ row, rows }: { row: TaskSessionRow; rows: readonly TaskSessionRow[] }) {
  const r = row.resumed;
  const { head } = useSwitchHead(row, r ?? { session_id: '', engine: row.engine }, rows);
  if (!r) return null;
  return (
    <div className="chat-earlier-divider task-earlier-divider" role="separator" data-testid="engine-switch-divider" data-kind="resumed">
      <span>{head} · {pointInTime(r.at)} · resumed this session with the {r.carried_turns} turn{r.carried_turns === 1 ? '' : 's'} it missed</span>
    </div>
  );
}

/** "Switched Claude Code → Codex · 14:03 · carried 12 turns", or "Moved This Mac → Dev box · 14:03 · carried 12 turns" */
function SwitchDivider({ row, rows }: { row: TaskSessionRow; rows: readonly TaskSessionRow[] }) {
  const s = row.switched_from;
  const { head, to } = useSwitchHead(row, s ?? { session_id: '', engine: row.engine }, rows);
  if (!s) return null;
  const carried = `carried ${s.compacted ? 'the summary and ' : ''}${s.carried_turns} turn${s.carried_turns === 1 ? '' : 's'}`;
  const trimmed = s.trimmed_turns > 0 ? ` (${s.trimmed_turns} older left out to fit ${to}'s window)` : '';
  return (
    <div className="chat-earlier-divider task-earlier-divider" role="separator" data-testid="engine-switch-divider">
      <span>{head} · {pointInTime(s.at)} · {carried}{trimmed}</span>
    </div>
  );
}

export function TaskEarlierSessions({ taskId, sessionId, onOpenSession }: {
  taskId: string;
  sessionId: string;
  onOpenSession?: (sid: string) => void;
}) {
  const rows = useTaskSessions(taskId, sessionId, true);
  const current = rows.find((r) => r.session_id === sessionId);
  // Every other session of the task, oldest first: a resumed session has later ones too.
  const others = rows.filter((r) => r.session_id !== sessionId);
  if (!current || others.length === 0) return null;
  return (
    <div className="task-earlier-sessions" data-testid="task-earlier-sessions">
      {others.map((row, i) => (
        <div key={row.session_id}>
          {i > 0 && <SwitchDivider row={row} rows={rows} />}
          <EarlierSessionBlock row={row} onOpen={onOpenSession} />
        </div>
      ))}
      {current.resumed ? <ResumeDivider row={current} rows={rows} /> : <SwitchDivider row={current} rows={rows} />}
    </div>
  );
}
