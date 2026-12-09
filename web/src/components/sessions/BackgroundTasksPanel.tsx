/**
 * BackgroundTasksPanel — the "Background tasks" reader, Claude Code desktop style.
 *
 * Two columns. Left: every background job of the session. Agents and shell commands
 * are different things, so they get their own tabs (Agents, Commands, and Other for
 * any other kind; the tabs appear only when more than one kind is present), each
 * split into Running and Finished. An agent row is a card (title, subagent type,
 * `Agent · elapsed · tokens · tool uses · what it is doing`); a command row is one
 * dense line (title, elapsed), since a session can run hundreds. Right: the selected
 * job's transcript or command output, live while it runs. Each tab keeps its own
 * selection; a tab opens on its first running row unless the caller names one.
 *
 * The chat never shows individual agents: its `N running tasks` chip
 * (BackgroundTasksChip) opens this panel, and so does the pinned Background bar's
 * "View transcript". The panel is rendered by `BackgroundTasksPanelHost` (one per
 * session panel, always mounted) off the background-panel store, so it survives the
 * chip that opened it being replaced (stream chip → history chip at turn end). The row set is the union of two sources: the live ledger
 * (what the CLI process reports) and the agents the caller
 * already knows from the conversation (the Agent tool calls in history or in the
 * stream). The ledger arrives through the background-agents store (published by the
 * pinned bar, which is always mounted), so opening the panel costs no fetch and
 * misses nothing. The ledger row wins when both know an agent; a session whose CLI process
 * is gone still lists its agents from history, with their transcripts readable.
 */

import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useHostDisplayLabel } from '@/hooks/useHostDisplayLabel';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import type { BackgroundTask } from '@/hooks/useBackgroundTasks';
import { isAgentTask, isCommandTask, isWalnutSubagent } from './workflow-layout';
import { buildAgentMeta, fmtElapsed, rowElapsedMs } from './background-ledger';
import { StatusDot } from './WorkflowGraph';
import { BackgroundTaskStopButton } from './BackgroundTaskStopButton';
import { useDetailsDisclosure } from './row-disclosure';
import '@/styles/light-subagent.css';
import '@/styles/header-fit.css';
import { agentModelLabel } from './SessionMessage';
import { TranscriptBody } from './WorkflowTranscriptModal';
import { ICON_CHECK, ICON_CLOSE, ICON_CROSS, ICON_PHASE_TODO, ICON_STATE_DOT } from '../common/Icons';
import { Tab, TabList } from '@/components/controls';
import { AgentText } from '../common/AgentText';
import type { SessionHistoryMessage } from '@/types/session';
import { commandOutput, commandView, findToolInBlocks, findToolInHistory, type ToolSource } from '@/stream/command-view';
import { isSubagentCall } from '@open-walnut/tool-header-text';
import { useLiveAgentsForSession, useLiveTasksForSession, type LiveAgentStatus } from '@/stores/background-agents-store';
import { openBackgroundPanel, closeBackgroundPanel, registerKnownAgents, unregisterKnownAgents, useBackgroundPanelOpen, useKnownAgents, useLiveLanes, useToolSource } from '@/stores/background-panel-store';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

/** An agent the conversation knows about (an Agent tool call), independent of the ledger. */
export interface KnownAgent {
  toolUseId?: string;
  /** Subagent id when the parser learned it (the hex id the transcript endpoint reads). */
  agentId?: string;
  description: string;
  subagentType?: string;
  /** Proven finished by the conversation itself (tool_result settled / task-notification). */
  finished: boolean;
  /** Proven in flight by the conversation itself (a stream tool_call not yet settled). */
  running?: boolean;
  /** The tool_use settled with an error (stream status `error`). */
  failed?: boolean;
  /** Tool result text: the reader's fallback when no transcript can be fetched. */
  result?: string;
  promptInput?: Record<string, unknown>;
  preloaded?: SessionHistoryMessage[];
}

interface Row {
  key: string;
  title: string;
  subagentType?: string;
  status: string;
  isAgent: boolean;
  /** A shell command the CLI runs in the background (`local_bash`): a different
   *  thing from an agent, and shown as one — its own pill, its own reader. */
  isCommand: boolean;
  /** Ledger data when the ledger knows this job (drives the meta line). */
  task?: BackgroundTask;
  /** Conversation data when the chat knows this agent. */
  known?: KnownAgent;
  /** Id the transcript endpoint reads (ledger taskId or the parser's agentId). */
  agentId?: string;
}

const RUNNING = new Set(['running', 'paused', 'pending']);

/** The panel's tabs, in order. `other` holds whatever is neither (rare CLI task kinds). */
type Kind = 'agents' | 'commands' | 'other';
const KINDS: Kind[] = ['agents', 'commands', 'other'];
const KIND_LABEL: Record<Kind, string> = { agents: 'Agents', commands: 'Commands', other: 'Other' };
const kindOf = (r: Row): Kind => (r.isAgent ? 'agents' : r.isCommand ? 'commands' : 'other');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const KIND_NOUN: Record<Kind, string> = { agents: 'agent', commands: 'command', other: 'other task' };

/** Union of ledger tasks and conversation-known agents, keyed by toolUseId / agentId. */
function buildRows(tasks: readonly BackgroundTask[], known: KnownAgent[]): Row[] {
  const rows: Row[] = [];
  const claimedToolUse = new Set<string>();
  const claimedAgent = new Set<string>();
  for (const t of tasks) {
    const isAgent = isAgentTask(t);
    const k = known.find(a => (a.toolUseId && a.toolUseId === t.toolUseId) || (a.agentId && a.agentId === t.taskId));
    if (k?.toolUseId) claimedToolUse.add(k.toolUseId);
    if (k?.agentId) claimedAgent.add(k.agentId);
    rows.push({
      key: t.taskId,
      title: t.description || k?.description || t.subagentType || t.taskId.slice(0, 8),
      subagentType: t.subagentType || k?.subagentType,
      status: t.status,
      isAgent,
      isCommand: isCommandTask(t),
      task: t,
      known: k,
      // A light subagent has no CLI transcript: its reader is the prompt and what it said.
      agentId: isAgent && !isWalnutSubagent(t) ? t.taskId : undefined,
    });
  }
  for (const k of known) {
    if ((k.toolUseId && claimedToolUse.has(k.toolUseId)) || (k.agentId && claimedAgent.has(k.agentId))) continue;
    rows.push({
      key: k.agentId ?? k.toolUseId ?? k.description,
      title: k.description,
      subagentType: k.subagentType,
      // The conversation sees a run's start and end, never its progress; with the
      // ledger silent and neither proven, the row is pending (⏳), not a guess.
      status: k.failed ? 'failed' : k.finished ? 'completed' : k.running ? 'running' : 'pending',
      isAgent: true,
      isCommand: false,
      known: k,
      agentId: k.agentId,
    });
  }
  return rows;
}

/** The pill the reader's header wears: an agent's subagent type (accent), `Command`
 *  (amber) for a shell command. List rows need it only for agents: the tab names the rest.
 *  A Walnut subagent says so first (`Walnut subagent`), then its engine, then its host
 *  when it runs on another machine: it is a hidden Walnut session, not a CLI agent. */
function KindPill({ row }: { row: Row }) {
  if (row.isCommand) return <span className="bg-task-kind bg-task-kind--command" title="Background shell command">Command</span>;
  if (row.task && isWalnutSubagent(row.task)) return <WalnutSubagentChips engineLabel={row.subagentType} host={row.task.host} />;
  if (row.isAgent && row.subagentType) return <span className="task-group-agent-type" title="Subagent type">{row.subagentType}</span>;
  if (row.isAgent) return <span className="task-group-agent-type" title="Subagent">Agent</span>;
  return <span className="bg-task-kind bg-task-kind--task" title="Background task">Task</span>;
}

/** `Walnut subagent`, its engine, and the host it runs on when not this machine (by its label). */
function WalnutSubagentChips({ engineLabel, host }: { engineLabel?: string; host?: string }) {
  const hostName = useHostDisplayLabel(host);
  // The engine label may name the host itself (`Codex · gpt-6.1-sol · on clouddev`): the host chip says it once.
  const suffix = host ? [host, hostName].map((name) => ' · on ' + name).find((end) => engineLabel?.endsWith(end)) : undefined;
  const engine = suffix ? engineLabel!.slice(0, -suffix.length) : engineLabel;
  return (
    <>
      <span className="bg-task-kind bg-task-kind--walnut" title="A Walnut subagent: its own hidden Walnut session">Walnut subagent</span>
      {engine && <span className="task-group-agent-type" title="Engine">{engine}</span>}
      {host && <span className="bg-task-kind bg-task-kind--host" title={`Runs on ${hostName}`}>on {hostName}</span>}
    </>
  );
}

/** A shell command's reader: the command it ran and what it printed, straight from
 *  the conversation (stream while the turn runs, history after). */
function CommandDetail({ row, source }: { row: Row; source: ToolSource }) {
  const task = row.task!;
  const view = commandView({ toolUseId: task.toolUseId, taskId: task.taskId }, source);
  const running = RUNNING.has(row.status);
  if (!view) {
    return (
      running
        ? <LoadingState size="section" title="Waiting for the command…" hint="It is running; its call has not reached this conversation yet." />
        : <EmptyState size="section" title="This command is not in this conversation" hint="Its call and its output were not recorded here." />
    );
  }
  const output = commandOutput(view);
  return (
    <div className="bg-tasks-command">
      {view.description && view.description !== row.title && (
        <div className="bg-tasks-command-desc">{view.description}</div>
      )}
      <div className="chat-tool-block-section-label">Command</div>
      <pre className="bash-tool-pre"><span className="bash-tool-prompt">$ </span>{view.command || '(command not captured)'}</pre>
      <div className="chat-tool-block-section-label">Output</div>
      <pre className="bash-tool-pre">
        {output ?? (running || view.status === 'calling' ? 'Running…' : '(no output)')}
      </pre>
    </div>
  );
}

/** A light subagent's reader: what it was asked, then what it says (live) or answered. */
function LightSubagentDetail({ task, sessionId }: { task: BackgroundTask; sessionId: string }) {
  const running = RUNNING.has(task.status);
  const failed = task.status === 'failed' || task.status === 'stopped';
  // Kept open across ledger updates and a reopen of the reader.
  const promptDisclosure = useDetailsDisclosure(`light-prompt:${task.taskId}`);
  return (
    <div className="bg-tasks-light" data-testid="light-subagent-detail">
      {task.prompt && (
        <details className="bg-tasks-light-prompt" {...promptDisclosure}>
          <summary>Prompt</summary>
          <pre>{task.prompt}</pre>
        </details>
      )}
      <div className="bg-tasks-light-label">{running ? 'Saying' : failed ? 'Why it ended' : 'Answer'}</div>
      {task.summary
        ? <AgentText compact sessionId={sessionId} text={task.summary} />
        : running
          ? <LoadingState size="row" title={task.lastTool ? `Running ${task.lastTool}…` : 'Starting…'} />
          : <EmptyState size="row" title="It answered nothing" />}
    </div>
  );
}

/** A Walnut subagent's own session, the normal chat view: its whole conversation, live
 *  while it runs, and the composer to write to it, as for any Walnut session (it is a
 *  hidden, taskless one). A plain chat: the reader's head above already names it, so the
 *  panel draws no header of its own; inset: no split views, popout or full screen inside a
 *  dialog; no onClose, so nothing in it closes the dialog. */
function WalnutSubagentChat({ walnutSessionId }: { walnutSessionId: string }) {
  const keptChat = useKeptChatScrollers();
  return (
    <div className="bg-tasks-subagent-chat" data-testid="walnut-subagent-chat">
      <Suspense fallback={<LoadingState size="pane" title="Loading the conversation…" />}>
        <SessionPanel key={keptChatKey(keptChat, walnutSessionId)} sessionId={walnutSessionId} viewPlace="subagent-pane" embedded inset plainChat
          emptyHistory="The subagent has not written anything yet." />
      </Suspense>
    </div>
  );
}

/** Loaded on use, not imported: the chat draws this panel (SessionChatHistory hosts it), so a
 *  static import would make the session panel a module of its own chat rows (an import cycle,
 *  and every composer control inside the rows' closure, tests/web/row-disclosure-ratchet.test.ts).
 *  The module is in the app already, so the load is one microtask. */
const SessionPanel = lazy(() => import('./SessionPanel').then((m) => ({ default: m.SessionPanel })));

/** ONE 1s clock per panel for the elapsed counters; armed only while a row runs. */
function useSecondTick(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

/** `Agent · 58s · 64.5k tokens · 16 tool uses · Running a command` for an agent;
 *  `Command · 34s` for a background shell command (the ledger lists those too). */
function rowMeta(row: Row, now: number): string[] {
  if (!row.task) return ['Agent'];
  if (row.isAgent) return buildAgentMeta(row.task, now);
  const out = [row.task.taskType === 'local_bash' ? 'Command' : 'Task'];
  const elapsed = fmtElapsed(rowElapsedMs(row.task, now));
  if (elapsed) out.push(elapsed);
  if (row.task.lastTool) out.push(row.task.lastTool);
  return out;
}

const TaskListRow = memo(function TaskListRow({
  row, now, selected, onSelect,
}: { row: Row; now: number; selected: boolean; onSelect: (key: string) => void }) {
  if (!row.isAgent) {
    // A command (or other job) is one row: the tab already names its kind, and a
    // session can run hundreds, so the list must stay scannable. Its name wraps
    // rather than cut (.wn-title); the time keeps its room (.wn-fixed).
    const elapsed = row.task ? fmtElapsed(rowElapsedMs(row.task, now)) : '';
    return (
      <button data-peek-row=""
        className={`bg-task-row bg-task-row--compact bg-task-row-${row.status} ${selected ? 'bg-task-row--selected' : ''}`}
        onClick={() => onSelect(row.key)}
        aria-pressed={selected}
        title={row.task?.summary && RUNNING.has(row.status) ? `${row.title}\n${row.task.summary}` : row.title}
      >
        <StatusDot status={row.status} />
        <span className="bg-task-row-name wn-title">{row.title}</span>
        {elapsed && <span className="bg-task-row-time wn-fixed">{elapsed}</span>}
      </button>
    );
  }
  const meta = rowMeta(row, now);
  // A Walnut subagent's three chips get a line of their own: beside the title they left it a few letters.
  const walnut = !!row.task && isWalnutSubagent(row.task);
  return (
    <button data-peek-row=""
      className={`bg-task-row bg-task-row-${row.status} ${selected ? 'bg-task-row--selected' : ''}`}
      onClick={() => onSelect(row.key)}
      aria-pressed={selected}
    >
      <div className="bg-task-row-head">
        <StatusDot status={row.status} />
        <span className="bg-task-row-name wn-title">{row.title}</span>
        {!walnut && <KindPill row={row} />}
      </div>
      {walnut && <div className="bg-task-row-chips"><KindPill row={row} /></div>}
      <div className="bg-task-row-meta">
        {meta.map((seg, i) => <span key={i} className="wf-agent-row-meta-item">{seg}</span>)}
      </div>
    </button>
  );
});

/** `RUNNING 3` / `FINISHED 38 · 2 failed`, then its rows: agent cards as they are,
 *  one-line rows inside one bordered group. */
function TaskSection({ title, count, failed = 0, compact, children }: {
  title: string; count: number; failed?: number; compact: boolean; children: ReactNode;
}) {
  return (
    <>
      <div className="bg-tasks-section">
        <span className="bg-tasks-section-title">{title}</span>
        <span className="bg-tasks-section-count">{count}</span>
        {failed > 0 && <span className="bg-tasks-section-failed">{failed} failed</span>}
      </div>
      {compact ? <div className="bg-task-group">{children}</div> : children}
    </>
  );
}

export function BackgroundTasksPanel({
  sessionId, knownAgents, initialKey, onClose,
}: {
  sessionId: string;
  knownAgents?: KnownAgent[];
  /** Row to select on open: a ledger taskId, a toolUseId, or an agentId. */
  initialKey?: string;
  onClose: () => void;
}) {
  useModalOverlay(onClose);
  const tasks = useLiveTasksForSession(sessionId);
  const lanes = useLiveLanes(sessionId);
  const source = useToolSource(sessionId);
  const rows = useMemo(() => buildRows(tasks, knownAgents ?? []), [tasks, knownAgents]);
  const groups = useMemo(() => {
    const out: Record<Kind, Row[]> = { agents: [], commands: [], other: [] };
    for (const r of rows) out[kindOf(r)].push(r);
    return out;
  }, [rows]);
  const present = KINDS.filter(k => groups[k].length > 0);
  const allRunning = rows.filter(r => RUNNING.has(r.status)).length;
  const now = useSecondTick(rows.some(r => r.task != null && RUNNING.has(r.status)));

  // The tab: the user's choice, else the kind of the row the caller named, else the
  // first kind present (agents before commands). Each tab remembers its own selection.
  const [chosenTab, setChosenTab] = useState<Kind | null>(null);
  const [picked, setPicked] = useState<Partial<Record<Kind, string>>>({});
  const initialRow = initialKey
    ? rows.find(r => r.key === initialKey || r.task?.toolUseId === initialKey || r.known?.toolUseId === initialKey || r.agentId === initialKey)
    : undefined;
  const tab: Kind = chosenTab && groups[chosenTab].length > 0
    ? chosenTab
    : initialRow ? kindOf(initialRow) : present[0] ?? 'agents';
  const tabRows = groups[tab];
  const running = tabRows.filter(r => RUNNING.has(r.status));
  const finished = tabRows.filter(r => !RUNNING.has(r.status));
  const finishedFailed = finished.filter(r => r.status === 'failed').length;
  const selected = tabRows.find(r => r.key === picked[tab])
    ?? (initialRow && kindOf(initialRow) === tab ? initialRow : undefined)
    ?? running[0] ?? tabRows[0];
  const select = (key: string) => setPicked(p => ({ ...p, [tab]: key }));

  // A running agent whose lane is in the stream buffer reads from there (it IS the
  // live stream: nothing to fetch, nothing to poll). Otherwise the transcript is
  // readable when the endpoint has an id to read, or the conversation carried the
  // transcript / result itself. A history agent with neither (its lane was never
  // captured) shows its title and nothing else — no fetch by a toolUseId the
  // endpoint cannot resolve.
  const selectedToolUseId = selected?.task?.toolUseId ?? selected?.known?.toolUseId;
  const liveLane = selected && selected.isAgent && RUNNING.has(selected.status) && selectedToolUseId
    ? lanes.get(selectedToolUseId)
    : undefined;
  const readable = selected?.isAgent
    && (liveLane || selected.agentId || selected.known?.preloaded?.length || selected.known?.result);
  // One reader for the live lane and the saved transcript (TranscriptBody), so
  // the saved rows take over the rows the stream drew when the agent finishes.
  const target = selected && readable
    ? {
        agentId: selected.agentId ?? selected.known?.toolUseId ?? selected.key,
        label: selected.title,
        meta: rowMeta(selected, now).join(' · '),
        workflow: false,
        live: RUNNING.has(selected.status),
        preloaded: selected.agentId ? undefined : selected.known?.preloaded,
        fallbackResult: selected.known?.result || undefined,
        promptInput: selected.known?.promptInput ?? agentCallInput(source, selectedToolUseId, selected.agentId),
        fetchable: !!selected.agentId,
        startedAt: selected.task?.startedAt,
        agentLabel: selected.subagentType ? `${selected.subagentType} agent` : 'Agent',
        toolUseId: selectedToolUseId,
      }
    : null;
  const detailLive = !!liveLane || target?.live === true;

  return createPortal(
    <div className="wf-modal-overlay wn-scrim" onClick={onClose}>
      <div className="wf-modal wf-modal--tasks wn-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="wf-modal-header wn-dialog-head" data-fit-header="">
          <span className="wf-modal-title" data-fit-title="">Background tasks</span>
          <span className="wf-modal-meta" data-fit-sub="">
            {[...present.map(k => plural(groups[k].length, KIND_NOUN[k])), allRunning > 0 && `${allRunning} running`].filter(Boolean).join(' · ')}
          </span>
          <button className="btn btn-icon wn-dialog-close" onClick={onClose} aria-label="Close background tasks" title="Close (Esc)">
            {ICON_CLOSE}
          </button>
        </div>
        <div className="bg-tasks-body">
          <div className="bg-tasks-side">
            {present.length > 1 && (
              <TabList className="bg-tasks-tabs" aria-label="Kind of background task">
                {present.map(k => {
                  const live = groups[k].filter(r => RUNNING.has(r.status)).length;
                  return (
                    <Tab
                      key={k}
                      selected={k === tab}
                      data-kind={k}
                      className="bg-tasks-tab"
                      onClick={() => setChosenTab(k)}
                      title={live > 0 ? `${plural(groups[k].length, KIND_NOUN[k])}, ${live} running` : plural(groups[k].length, KIND_NOUN[k])}
                      count={groups[k].length}
                    >
                      {live > 0 && <span className="bg-tasks-tab-live" aria-hidden="true"><span className="task-group-streaming-dot" /></span>}
                      <span className="bg-tasks-tab-label">{KIND_LABEL[k]}</span>
                    </Tab>
                  );
                })}
              </TabList>
            )}
            <div className="bg-tasks-list" role={present.length > 1 ? 'tabpanel' : undefined} data-kind={tab}>
              {rows.length === 0 && <EmptyState size="section" title="No background tasks yet" hint="Agents, commands and workflows this session runs in the background show here." />}
              {running.length > 0 && (
                <TaskSection title="Running" count={running.length} compact={tab !== 'agents'}>
                  {running.map(r => <TaskListRow key={r.key} row={r} now={now} selected={r.key === selected?.key} onSelect={select} />)}
                </TaskSection>
              )}
              {finished.length > 0 && (
                <TaskSection title="Finished" count={finished.length} failed={finishedFailed} compact={tab !== 'agents'}>
                  {finished.map(r => <TaskListRow key={r.key} row={r} now={now} selected={r.key === selected?.key} onSelect={select} />)}
                </TaskSection>
              )}
            </div>
          </div>
          <div className="bg-tasks-detail">
            {selected && (
              <div className={`bg-tasks-detail-head${selected.task && isWalnutSubagent(selected.task) ? ' bg-tasks-detail-head--walnut' : ''}`} data-fit-header="">
                <StatusDot status={selected.status} />
                <span className="bg-tasks-detail-title wn-title" data-fit-title="">{selected.title}</span>
                <KindPill row={selected} />
                {detailLive && <span className="wf-modal-live wn-text-icon" title="Agent still running — this is its live output">{ICON_STATE_DOT}</span>}
                {/* The pill already names a command's kind; the meta keeps only the timing. */}
                <span className="wf-modal-meta" data-fit-sub="">{rowMeta(selected, now).slice(selected.isAgent ? 0 : 1).join(' · ')}</span>
                {selected.task && RUNNING.has(selected.status) && (
                  <BackgroundTaskStopButton key={selected.task.taskId} sessionId={sessionId} taskId={selected.task.taskId}
                    noun={selected.isAgent ? 'agent' : selected.isCommand ? 'command' : selected.task.taskType === 'local_workflow' ? 'workflow' : 'task'} />
                )}
              </div>
            )}
            <div className={`bg-tasks-detail-body${selected?.task && isWalnutSubagent(selected.task) && selected.task.walnutSessionId && !selected.task.closed ? ' bg-tasks-detail-body--chat' : ''}`}>
              {target ? (
                <div className="bg-tasks-transcript" {...(liveLane ? { 'data-live-lane': '' } : {})}>
                  <TranscriptBody key={selectedToolUseId ?? target.agentId} target={target} sessionId={sessionId} {...(liveLane ? { liveLane } : {})} />
                </div>
              ) : selected?.isCommand && selected.task ? (
                <CommandDetail row={selected} source={source} />
              ) : selected?.task && isWalnutSubagent(selected.task) && selected.task.walnutSessionId && !selected.task.closed ? (
                <WalnutSubagentChat walnutSessionId={selected.task.walnutSessionId} />
              ) : selected?.task && isWalnutSubagent(selected.task) ? (
                <LightSubagentDetail task={selected.task} sessionId={sessionId} />
              ) : selected?.task?.summary ? (
                <AgentText compact sessionId={sessionId} text={selected.task.summary} />
              ) : selected ? (
                <EmptyState size="pane" title={selected.isAgent ? 'No transcript for this agent' : selected.title}
                  hint={selected.isAgent ? 'This session did not record what this agent said.' : undefined} />
              ) : (
                <EmptyState size="pane" title="No task selected" hint="Select a task on the left to read its transcript." />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── The chat's one entry point ─────────────────────────────────────────────────

/** Sum of what the live ledger says about a set of agents, with the conversation's
 *  own settled/unsettled knowledge as the fallback for agents the ledger never saw. */
function summarize(agents: KnownAgent[], live: ReadonlyMap<string, LiveAgentStatus>): { running: number; failed: number; done: number; toolUses: number } {
  let running = 0; let failed = 0; let done = 0; let toolUses = 0;
  for (const a of agents) {
    const entry = a.toolUseId ? live.get(a.toolUseId) : undefined;
    const s = entry?.status;
    toolUses += entry?.toolUses ?? 0;
    if (s === 'running' || s === 'paused' || s === 'pending' || (s == null && a.running && !a.finished)) running++;
    else if (s === 'failed' || a.failed) failed++;
    else if (s != null || a.finished) done++;
    // else: outcome unknown here (reload, no heartbeat yet) — counted in neither.
  }
  return { running, failed, done, toolUses };
}

/** Distinct non-empty values, in first-seen order. */
function distinct(values: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const v of values) if (v && !out.includes(v)) out.push(v);
  return out;
}

/** Gap between the chip's flex items (keep in step with `.bg-tasks-chip` in CSS). */
const CHIP_GAP_PX = 6;

/** True when the title cannot share the chip's first line with the pills and the
 *  status, measured, not guessed: a narrow column full of pills left the title
 *  as a few clipped characters. The row 1 items (icon, label, type and model pills,
 *  status, tool count) are the same width in either layout, so the answer is stable
 *  across the switch; the ResizeObserver re-measures on every width change. */
function useStackedTitle(ref: RefObject<HTMLElement | null>, deps: unknown[]): boolean {
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const desc = el.querySelector<HTMLElement>('.bg-tasks-chip-desc');
      // The inline text span keeps its full width under the clipping box, so this
      // is the title's natural width in either layout (scrollWidth would report
      // the box, which in the stacked layout is always the whole line).
      const text = desc?.firstElementChild;
      if (!desc || !text) return;
      let others = 0;
      let count = 0;
      for (const child of Array.from(el.children)) {
        count++;
        if (child !== desc) others += child.getBoundingClientRect().width;
      }
      const style = getComputedStyle(el);
      const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const available = inner - others - CHIP_GAP_PX * (count - 1);
      setStacked(text.getBoundingClientRect().width > available + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return stacked;
}

/** `● Agent  general-purpose  opus  Check the messaging code …  Running  16 tools` —
 *  the ONLY thing the chat shows for a burst of subagents (Claude Code desktop
 *  parity): one row per spawn burst carrying what the old per-agent card carried
 *  (type, model, title, tool count, state), never a card per agent and never a
 *  dropdown. A burst of several agents reads `3 agents`, the distinct types and
 *  models, the titles joined, and `2 running · 1 done`. In a column too narrow for
 *  all of that on one line the title moves to a second line of its own, full width,
 *  under the pills. Click opens the panel (owned by the session's
 *  `BackgroundTasksPanelHost`) with the burst's first agent selected. */
export function BackgroundTasksChip({ sessionId, agents }: { sessionId: string; agents: KnownAgent[] }) {
  const live = useLiveAgentsForSession(sessionId);
  const chipKey = agents[0]?.toolUseId ?? agents[0]?.agentId ?? agents[0]?.description ?? '';
  // Publish on every render: `agents` is rebuilt per stream delta (a running
  // agent's status) and the panel must read the current one.
  useEffect(() => { if (sessionId && chipKey) registerKnownAgents(sessionId, chipKey, agents); });
  useEffect(() => () => { if (sessionId && chipKey) unregisterKnownAgents(sessionId, chipKey); }, [sessionId, chipKey]);
  const n = agents.length;
  const { running, failed, done, toolUses } = summarize(agents, live);
  const state = running > 0 ? 'running' : failed > 0 ? 'failed' : done === n ? 'done' : 'idle';
  const types = distinct(agents.map(a => a.subagentType));
  const models = distinct(agents.map(a => agentModelLabel(a.promptInput)));
  const titles = agents.map(a => a.description).filter(Boolean).join(' · ');
  const status = n === 1
    ? (state === 'running' ? 'Running' : state === 'failed' ? 'Failed' : state === 'done' ? 'Done' : '')
    : [running > 0 && `${running} running`, done > 0 && `${done} done`, failed > 0 && `${failed} failed`].filter(Boolean).join(' · ');
  const ref = useRef<HTMLButtonElement>(null);
  const stacked = useStackedTitle(ref, [titles, types.join(), models.join(), status, toolUses, n]);
  return (
    <button
      ref={ref}
      className={`btn btn-sm btn-block btn-ghost bg-tasks-chip bg-tasks-chip--${state}${stacked ? ' bg-tasks-chip--stacked' : ''}`}
      onClick={() => openBackgroundPanel(sessionId, agents[0]?.toolUseId ?? agents[0]?.agentId)}
      title={`${titles}\nOpen background tasks`}
    >
      <span className="bg-tasks-chip-icon wn-text-icon">
        {state === 'running' ? <span className="task-group-streaming-dot" /> : state === 'failed' ? ICON_CROSS : state === 'done' ? ICON_CHECK : ICON_PHASE_TODO}
      </span>
      <span className="bg-tasks-chip-label">{n === 1 ? 'Agent' : `${n} agents`}</span>
      {types.map(t => <span key={t} className="task-group-agent-type" title="Subagent type">{t}</span>)}
      {models.map(m => <span key={m} className="task-group-model" title="Model">{m}</span>)}
      <span className="bg-tasks-chip-desc"><span>{titles}</span></span>
      {(status || toolUses > 0) && (
        <span className="bg-tasks-chip-meta">
          {status && <span className="bg-tasks-chip-status">{status}</span>}
          {toolUses > 0 && <span className="badge task-group-badge"><span>{toolUses} tool{toolUses === 1 ? '' : 's'}</span></span>}
        </span>
      )}
    </button>
  );
}

/** The Agent call's own input, read from the conversation: a chip folded into its
 *  turn is not mounted, so it registers nothing (the turn fold, 2026-11-12), and the
 *  panel opened from the working line or the session menu must still show the
 *  call's settings. Only a subagent call counts: an agent a SendMessage continued
 *  is listed under that SendMessage's toolUseId, so its own call is found by its
 *  agentId, never the message's input read as settings. */
function agentCallInput(source: ToolSource, toolUseId: string | undefined, agentId: string | undefined): Record<string, unknown> | undefined {
  const view = toolUseId ? findToolInBlocks(source.blocks, toolUseId) ?? findToolInHistory(source.messages, toolUseId) : undefined;
  if (view && isSubagentCall(view.name) && Object.keys(view.input).length > 0) return view.input;
  if (!agentId) return undefined;
  for (const m of source.messages) {
    for (const t of m.tools ?? []) {
      if (t.agentId === agentId && isSubagentCall(t.name) && t.input && Object.keys(t.input).length > 0) return t.input;
    }
  }
  return undefined;
}

/** One per session panel, always mounted: renders the Background tasks panel while
 *  the store says it is open for this session, fed by every chip's registration. */
export function BackgroundTasksPanelHost({ sessionId }: { sessionId: string | undefined }) {
  const request = useBackgroundPanelOpen(sessionId);
  const known = useKnownAgents(sessionId);
  if (!request || !sessionId) return null;
  return (
    <BackgroundTasksPanel
      key={request.nonce}
      sessionId={sessionId}
      knownAgents={known}
      initialKey={request.initialKey}
      onClose={closeBackgroundPanel}
    />
  );
}
