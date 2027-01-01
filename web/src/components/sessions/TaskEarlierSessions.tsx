/**
 * The parts of a task's conversation that ran in other sessions (core/sessions/engine-switch.ts), each
 * where it happened in this session's chat (task-stages.ts): above its first message, or between its
 * words before it was left and those after it came back. Each part is a collapsed, read-only block
 * naming its engine, model and start; the newest one is drawn open while nothing was said in this session
 * since, so the last answer stays on screen. Opening one reads that session's transcript (the phone's row shape,
 * GET /api/v1/sessions/:id/transcript). Parts with nothing of this session between them are one line
 * that opens. A divider says where the engine changed and what went along.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { apiGet } from '@/api/client';
import { ApiError } from '@/api/api-error';
import { fetchTaskSessions, type TaskSessionRow } from '@/api/engine-switch';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { useHostDisplayLabels } from '@/hooks/useHostDisplayLabel';
import { engineCaps } from '@/utils/engine-capabilities';
import { engineEntry, type EngineCatalog } from '@/utils/engines';
import { formatModelName } from '@/hooks/useSessionUsage';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import { AgentText } from '@/components/common/AgentText';
import { LoadEarlierButton } from './ChatEarlierBlock';
import { groupAcpModels } from './acp-model-id';
import { earlierParts, type ChatEarlierMessage } from './chat-earlier-parts';
import { useKeepPlaceBelow } from './earlier-rows-place';
import { markOpenedOnPurpose } from './EngineSwitch';
import { carriedWords, switchHead, turnsText } from './switch-head';
import { useRowDisclosure } from './row-disclosure';
import { placeStages, taskStages, type Stage, type StageEntry, type StageGroup, type StageRowLike } from './task-stages';
import { DisclosureButton } from '@/components/controls';
import '@/styles/chat-earlier.css';
import '@/styles/engine-switch.css';

/** The task's sessions, fetched once per (task, current session, its last switch). */
function useTaskSessions(taskId: string | undefined, sessionId: string, switchedAt: string | undefined): TaskSessionRow[] {
  const [rows, setRows] = useState<{ key: string; rows: TaskSessionRow[] } | null>(null);
  const key = `${taskId}|${sessionId}|${switchedAt ?? ''}`;
  useEffect(() => {
    if (!taskId || rows?.key === key) return;
    let cancelled = false;
    fetchTaskSessions(taskId).then(
      (a) => { if (!cancelled) setRows({ key, rows: a.sessions }); },
      (err: unknown) => {
        log.warn('engine-switch', 'task sessions read failed', { taskId, error: err instanceof Error ? err.message : String(err) });
        if (!cancelled) setRows({ key, rows: [] });
      },
    );
    return () => { cancelled = true; };
  }, [taskId, key, rows?.key]);
  return rows?.key === key ? rows.rows : NO_ROWS;
}
const NO_ROWS: TaskSessionRow[] = [];

export interface PlacedStages { rows: readonly TaskSessionRow[]; top: StageGroup | null; at: ReadonlyMap<number, StageGroup> }
const NONE: PlacedStages = { rows: NO_ROWS, top: null, at: new Map() };

/**
 * The other sessions' parts of this chat and the row each stands before (placeStages). `fromStart`: the
 * loaded rows begin where the transcript does. None while the rows are still to come (`ready` false), so
 * no part is drawn and then pushed away by the rows above it.
 */
export function usePlacedStages(at: {
  taskId: string | undefined; sessionId: string; switchedAt: string | undefined;
  messages: readonly StageRowLike[]; fromStart: boolean; ready: boolean;
}): PlacedStages {
  const { sessionId, messages, fromStart } = at;
  const rows = useTaskSessions(at.taskId, sessionId, at.switchedAt);
  const stages = useMemo(() => taskStages(rows), [rows]);
  return useMemo(() => (at.ready && stages.length > 1 ? { rows, ...placeStages(stages, sessionId, messages, fromStart) } : NONE),
    [rows, stages, sessionId, messages, fromStart, at.ready]);
}

/** One row of GET /api/v1/sessions/:id/transcript. */
type TranscriptRow = { role: 'user' | 'assistant'; text: string; timestamp?: string; kind?: ChatEarlierMessage['kind']; msgId?: string; id?: string };
/** Messages a page of a part reaches back for, at least. */
const PAGE_MESSAGES = 40;

interface StageRows { rows: ChatEarlierMessage[]; oldest?: string; more: 'page' | 'elsewhere' | null }

/** A page of `stage`'s rows, the newest one or the one before `held`. */
async function readStageRows(stage: Stage, held: StageRows | null): Promise<StageRows> {
  const before = held?.oldest ?? (stage.to !== null ? new Date(stage.to).toISOString() : undefined);
  const b = await apiGet<{ messages?: TranscriptRow[]; truncated?: boolean; pageable?: boolean }>(
    `/api/v1/sessions/${encodeURIComponent(stage.row.session_id)}/transcript`,
    // `whole`: each message in full, as the chat shows it.
    { rich: '1', whole: '1', visible: String(PAGE_MESSAGES), ...(before ? { before } : {}) }, { priority: 'low' },
  );
  const page = Array.isArray(b.messages) ? b.messages : [];
  const inStage = (at: string | undefined) => {
    const t = at ? Date.parse(at) : NaN;
    return Number.isNaN(t) || ((stage.from === null || t >= stage.from) && (stage.to === null || t < stage.to));
  };
  const rows = page.filter((m) => inStage(m.timestamp)).map((m, i): ChatEarlierMessage => ({
    id: m.id ?? `${m.timestamp ?? ''}:${m.msgId ?? ''}:${i}`, role: m.role, text: m.text, ...(m.kind ? { kind: m.kind } : {}),
  }));
  const oldest = page[0]?.timestamp;
  // Older rows of this part: some are left out, and the page did not begin before the part did.
  const older = !!b.truncated && (oldest === undefined ? page.length > 0 : oldest !== before && (stage.from === null || Date.parse(oldest) >= stage.from));
  return {
    rows: [...rows, ...(held?.rows ?? [])], ...(oldest ? { oldest } : {}),
    more: !older ? null : b.pageable && oldest ? 'page' : 'elsewhere',
  };
}

/** The name of the model `row` ran, as the picker lists it. */
function modelName(catalog: EngineCatalog, row: TaskSessionRow): string {
  if (!row.model) return '';
  if (!engineCaps(row.engine, catalog).isAcp) return formatModelName(row.model);
  return groupAcpModels([{ modelId: row.model, name: row.model_name ?? row.model }])[0].families[0].label;
}

function EarlierSessionBlock({ stage, newest, onOpen }: {
  stage: Stage;
  /** It holds the last words of the task (StageGroup.newest). */
  newest?: boolean;
  onOpen?: (sid: string) => void;
}) {
  const catalog = useEngineCatalog();
  const { row } = stage;
  const [open, setOpen] = useRowDisclosure(`stage-${stage.key}`, !!newest, { staysOpen: true });
  const [read, setRead] = useState<StageRows | null>(null);
  const [failed, setFailed] = useState<'unreadable' | 'nothing' | null>(null);
  const [asked, setAsked] = useState<'first' | 'older' | null>(null);
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const bodyRef = useRef<HTMLDivElement>(null);
  const keepPlace = useKeepPlaceBelow(bodyRef, read);
  const load = (held: StageRows | null) => {
    setAsked(held ? 'older' : 'first');
    setFailed(null);
    readStageRows(stage, held).then(
      (next) => { if (!shown.current) return; if (held) keepPlace(); setRead(next); setAsked(null); },
      (err: unknown) => {
        if (!shown.current) return;
        // A session left before any message has no transcript to read: that is no fault.
        setFailed(err instanceof ApiError && err.status === 404 && row.no_turns ? 'nothing' : 'unreadable');
        setAsked(null);
      },
    );
  };
  useEffect(() => { if (open && !read && !failed && !asked) load(null); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- one read per opening
  const parts = useMemo(() => earlierParts(read?.rows ?? []), [read]);
  const model = modelName(catalog, row);
  return (
    <section className="task-earlier-session" data-testid="task-earlier-session" data-session-id={row.session_id}>
      <div className="task-earlier-head">
        <DisclosureButton className="task-earlier-toggle" expanded={open} onClick={() => setOpen((o) => !o)}>
          {engineEntry(catalog, row.engine).displayName} session{model ? ` · ${model}` : ''}
          {stage.turns !== null ? ` · ${turnsText(stage.turns)}` : ''} · {pointInTime(stage.entry.at)}
        </DisclosureButton>
        {onOpen && (
          <button type="button" className="btn btn-sm" onClick={() => { markOpenedOnPurpose(row.session_id); onOpen(row.session_id); }}>Open</button>
        )}
      </div>
      {open && (
        <div ref={bodyRef} className="task-earlier-body chat-earlier">
          {!read && !failed && <LoadingState size="row" title="Loading this session…" />}
          {failed === 'unreadable' && <UnavailableState size="row" title={read ? 'The earlier turns could not be read' : 'This session could not be read'} onRetry={() => load(read)} />}
          {(failed === 'nothing' || (read && parts.length === 0 && !read.more)) && <EmptyState size="row" title="Nothing was said here" testId="task-earlier-nothing" />}
          {read?.more === 'page' && failed === null && (
            <LoadEarlierButton loading={asked === 'older'} onClick={() => load(read)} />
          )}
          {read?.more === 'elsewhere' && <p className="chat-earlier-steps">Its earlier turns are in the session itself.</p>}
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

/** "Switched Claude Code → Codex · the whole conversation went along" (switch-head.ts). */
function StageDivider({ entry, from, to, rows, overPart, nothingBefore }: {
  entry: StageEntry;
  /** A part stands under it, whose line says when. */
  overPart?: boolean;
  /** Nothing was said in the task before it: nothing went along either. */
  nothingBefore?: boolean;
  /** The session the reader sees before it, when the one it took over from held nothing to show. */
  from?: TaskSessionRow;
  to: TaskSessionRow;
  rows: readonly TaskSessionRow[];
}) {
  const catalog = useEngineCatalog();
  const hostName = useHostDisplayLabels();
  if (!entry.from) return null;
  const fromRow = from ?? rows.find((r) => r.session_id === entry.from!.session_id);
  const name = (engine: string) => engineEntry(catalog, engine).displayName;
  const head = switchHead(
    { engine: name(fromRow?.engine ?? entry.from.engine), ...(fromRow ? { host: hostName(fromRow.host) } : {}) },
    { engine: name(to.engine), host: hostName(to.host) }, entry.kind,
  );
  const carried = nothingBefore ? '' : carriedWords(entry);
  return (
    <div className="chat-earlier-divider task-earlier-divider" role="separator" data-testid="engine-switch-divider" data-kind={entry.kind}>
      <span>{head}{overPart ? '' : ` · ${pointInTime(entry.at)}`}{carried ? ` · ${carried}` : ''}</span>
    </div>
  );
}

/** The parts of `group` with the divider before each, and, when there are several, one line that opens them. */
function StageParts({ group, before, rows, onOpen }: {
  group: StageGroup;
  /** The session the reader sees above the group: this chat's own, unless the group stands over all of it. */
  before?: TaskSessionRow;
  rows: readonly TaskSessionRow[];
  onOpen?: (sid: string) => void;
}) {
  const catalog = useEngineCatalog();
  const [open, setOpen] = useRowDisclosure(group.stages.length > 1 ? group.key : undefined, !!group.newest, { staysOpen: true });
  const parts = group.stages.map((stage, i) => (
    <div key={stage.key}>
      <StageDivider entry={stage.entry} from={i > 0 ? group.stages[i - 1].row : before} to={stage.row} rows={rows} overPart />
      <EarlierSessionBlock stage={stage} newest={group.newest && i === group.stages.length - 1} onOpen={onOpen} />
    </div>
  ));
  if (parts.length < 2) return <>{parts}</>;
  const engines = [...new Set(group.stages.map((s) => engineEntry(catalog, s.row.engine).displayName))].join(', ');
  const turns = group.stages.every((s) => s.turns !== null) ? group.stages.reduce((n, s) => n + s.turns!, 0) : null;
  return (
    <section className="task-earlier-group" data-testid="task-earlier-group">
      <div className="task-earlier-head">
        <DisclosureButton className="task-earlier-toggle" expanded={open} onClick={() => setOpen((o) => !o)}>
          {parts.length} {group.back ? 'earlier' : 'later'} parts · {engines}{turns !== null ? ` · ${turnsText(turns)}` : ''} · {pointInTime(group.stages[0].entry.at)}
        </DisclosureButton>
      </div>
      {open && <div className="task-earlier-group-body">{parts}</div>}
    </section>
  );
}

/** The parts of the task's conversation that stand at one place of this session's chat, and how the chat went on after them. */
export function TaskEarlierSessions({ group, top, sessionId, rows, onOpenSession }: {
  group: StageGroup;
  /** It stands above everything of this session's own. */
  top?: boolean;
  sessionId: string;
  rows: readonly TaskSessionRow[];
  onOpenSession?: (sid: string) => void;
}) {
  const current = rows.find((r) => r.session_id === sessionId);
  const last = group.stages[group.stages.length - 1];
  return (
    <div className="task-earlier-sessions" data-testid="task-earlier-sessions" data-find-skip="">
      <StageParts group={group} before={top ? undefined : current} rows={rows} onOpen={onOpenSession} />
      {current && group.back && <StageDivider entry={group.back} from={last?.row} to={current} rows={rows} nothingBefore={!last} />}
    </div>
  );
}
