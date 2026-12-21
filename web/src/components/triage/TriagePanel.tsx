import { useState, useEffect, useCallback } from 'react';
import { stableHtml } from '@/hooks/useStableHtml';
import { fetchTriageHistory, type ChatEntry } from '@/api/chat';
import { fetchSessionHistory, type SessionHistoryMessage } from '@/api/sessions';
import { useEvent } from '@/hooks/useWebSocket';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import { useLabelReader } from '@/hooks/useEntityLabels';
import { timeAgo } from '@/utils/time';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { SessionMessage } from '@/components/sessions/SessionMessage';
import { AgentText } from '@/components/common/AgentText';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import '@/styles/header-fit.css';
import { DisclosureChevron } from '@/components/controls';
import { ICON_CLOSE } from '@/components/common/Icons';

interface TriagePanelProps {
  onClose: () => void;
  /** When set, only show triage entries for this task */
  taskId?: string;
  onSessionClick?: (sessionId: string) => void;
}

/** Strip internal tags (e.g. <memory_update>...</memory_update>) from triage text. */
function stripInternalTags(text: string): string {
  return text.replace(/<memory_update>[\s\S]*?<\/memory_update>/g, '').trim();
}

/**
 * Extract the triage summary from the content string.
 * Content format: "**Triage** ([taskId|label]): actual summary text..."
 */
function parseTriageContent(content: string): { taskRef: string; summary: string } {
  const match = content.match(/^\*\*Triage\*\*\s*\(([^)]+)\):\s*(.*)/s);
  if (match) {
    return { taskRef: match[1], summary: stripInternalTags(match[2]) };
  }
  return { taskRef: '', summary: stripInternalTags(content.replace(/^\*\*Triage\*\*\s*/, '')) };
}

/**
 * Filter session history for triage display:
 * - Skip the first user message (system prompt / internal context)
 * - Keep all assistant messages with text or tool calls
 */
function filterTriageMessages(msgs: SessionHistoryMessage[]): SessionHistoryMessage[] {
  if (msgs.length === 0) return msgs;
  // First message is always the user system prompt — skip it
  const filtered = msgs.slice(1);
  // Also skip any remaining user messages (all internal for triage)
  return filtered.filter((m) => m.role === 'assistant');
}

/** A single collapsible triage session section */
function TriageSessionSection({
  entry,
  index,
  defaultExpanded,
  onSessionClick,
}: {
  entry: ChatEntry;
  index: number;
  defaultExpanded: boolean;
  onSessionClick?: (sessionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [messages, setMessages] = useState<SessionHistoryMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const content = typeof entry.content === 'string' ? entry.content : '';
  const { taskRef, summary } = parseTriageContent(content);
  // The pill's title is read through this row's own label reader: it draws again when that task's name changes.
  const labels = useLabelReader();
  const taskRefHtml = taskRef ? labels.read(() => renderMarkdownWithRefs(`[${taskRef}]`)) : '';
  const hasSessionId = !!entry.sessionId;

  // Lazy-load session history on first expand (only if entry has a linked session)
  useEffect(() => {
    if (!expanded || loaded || !hasSessionId) return;
    setLoadingHistory(true);
    setHistoryError(null);
    fetchSessionHistory(entry.sessionId!)
      .then((result) => {
        setMessages(filterTriageMessages(result.messages));
        setLoaded(true);
      })
      .catch((e) => setHistoryError(e.message ?? 'Failed to load'))
      .finally(() => setLoadingHistory(false));
  }, [expanded, loaded, hasSessionId, entry.sessionId]);

  // The summary is the triage session's words: its paths open on that session's host.
  const source = entry.sessionId ? { sessionId: entry.sessionId } : { unknownSource: true };
  const file = useAgentFileOpener(source);
  const handleEntityClick = useEntityClickHandler(onSessionClick, file.onFileOpen, file.fileHost, file.fileSessionId, file.refusesAll);
  // stopPropagation needed because these links sit inside the collapsible section
  // header button — without it, clicking a task ref would also toggle section expand/collapse.
  const handleTaskRefClick = useCallback((e: React.MouseEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    handleEntityClick(e);
  }, [handleEntityClick]);

  const hasHistory = messages.length > 0;

  return (
    <div className={`triage-session-section${expanded ? ' triage-session-expanded' : ''}`}>
      {/* Collapsible header */}
      <button
        className="triage-session-header"
        onClick={() => setExpanded((p) => !p)}
        aria-expanded={expanded}
      >
        <DisclosureChevron open={expanded} className="triage-session-chevron" />
        <span className="triage-session-index">#{index + 1}</span>
        {entry.timestamp && (
          <span className="triage-session-time">{timeAgo(entry.timestamp)}</span>
        )}
        {taskRefHtml && (
          <span
            className="triage-session-task-ref wn-model-html"
            onClick={handleTaskRefClick}
            dangerouslySetInnerHTML={stableHtml(taskRefHtml)}
          />
        )}
      </button>

      {/* Summary preview (always visible when collapsed) */}
      {!expanded && (
        <div className="triage-session-summary" onClick={() => setExpanded(true)}>
          <AgentText text={summary || 'Triage completed'} compact {...source} onClick={handleEntityClick} />
        </div>
      )}

      {/* Expanded: full session history with tool calls, or summary fallback */}
      {expanded && (
        <div className="triage-session-body">
          {loadingHistory && (
            <LoadingState size="row" title="Loading session history…" />
          )}
          {historyError && (
            <UnavailableState size="row" title="Couldn't load session history" detail={historyError} />
          )}

          {/* Full session history with tool calls (when JSONL data exists) */}
          {hasHistory && messages.map((msg, mi) => (
            <SessionMessage
              key={mi}
              message={msg}
              sessionId={entry.sessionId}
              sessionHost={file.render.host}
              onFileOpen={file.onFileOpen}
              onSessionClick={onSessionClick}
            />
          ))}

          {/* Fallback: render summary as markdown when no session history available */}
          {!loadingHistory && !historyError && !hasHistory && (loaded || !hasSessionId) && (
            <AgentText text={summary} className="triage-session-summary-full" {...source} onClick={handleEntityClick} />
          )}
        </div>
      )}
    </div>
  );
}

export function TriagePanel({ onClose, taskId, onSessionClick }: TriagePanelProps) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const loadEntries = useCallback(() => {
    fetchTriageHistory(100, taskId)
      .then((resp) => {
        setEntries(resp.entries);
        setTotal(resp.total);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [taskId]);

  useEffect(() => {
    setLoading(true);
    loadEntries();
  }, [loadEntries]);

  // Listen for new triage entries in real-time
  useEvent('chat:history-updated', (data) => {
    const d = data as { entry?: { source?: string; taskId?: string } };
    if (d.entry?.source === 'triage') {
      // If filtering by task, only add matching entries
      if (taskId && d.entry.taskId !== taskId) return;
      const entry = d.entry as ChatEntry;
      setEntries((prev) => [entry, ...prev]);
      setTotal((prev) => prev + 1);
    }
  });

  const headerTitle = taskId ? 'Triage Sessions' : 'All Triage Sessions';

  return (
    // data-task-id: the single time-tracking listener attributes interaction
    // inside this panel to the task being triaged (web/src/utils/time-attribution.ts).
    <div className="triage-panel" data-task-id={taskId || undefined}>
      <div className="triage-panel-header" data-fit-header="">
        <div className="triage-panel-title-area">
          <span className="triage-panel-title" data-fit-title="">{headerTitle}</span>
          <span className="badge badge-count triage-panel-count">{total}</span>
        </div>
        <button
          className="btn btn-icon btn-sm"
          onClick={onClose}
          aria-label="Close triage panel"
        >{ICON_CLOSE}</button>
      </div>

      <div className="triage-panel-body">
        {loading && (
          <LoadingState size="pane" title="Loading triage sessions…" />
        )}
        {!loading && entries.length === 0 && (
          <EmptyState size="pane" title="No triage sessions yet" />
        )}
        {entries.map((entry, i) => (
          <TriageSessionSection
            key={`${entry.timestamp}-${i}`}
            entry={entry}
            index={i}
            defaultExpanded={i === 0}
            onSessionClick={onSessionClick}
          />
        ))}
      </div>
    </div>
  );
}
