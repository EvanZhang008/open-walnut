/**
 * TeamCard — tab-based container for viewing team agents in a session.
 *
 * Shows a tab strip with team members, and renders the active agent's
 * conversation (from polled JSONL events) or a placeholder for unloaded tabs.
 */

import { useDraft } from '@/hooks/useDraft';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { draftKey } from '@/utils/drafts';
import { useState, useCallback, useEffect, useRef, memo, useMemo } from 'react';
import { useTeamStream, type TeamMember, type TeamAgentEvent } from '@/hooks/useTeamStream';
import { wsClient } from '@/api/ws';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { Tabs } from '@/components/controls';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { ICON_CHECK, ICON_CROSS, ICON_STATE_DOT, ICON_GEAR_BOLD, ICON_PHASE_WAITING } from '@/components/common/Icons';

interface TeamCardProps {
  sessionId: string;
  teamName: string;
  /** Agent tool status map: agentName → 'calling' | 'done' | 'error' */
  agentStatuses?: Map<string, 'calling' | 'done' | 'error'>;
}

/** Extract a short model label from the full model string */
function shortModel(model: string): string {
  if (model.includes('haiku')) return 'haiku';
  if (model.includes('sonnet')) return 'sonnet';
  if (model.includes('opus')) return 'opus';
  if (model.includes('fable')) return 'fable';
  // Remove provider prefix (e.g., "us.anthropic.claude-opus-4-6-v1" → "opus-4-6")
  const parts = model.split('.');
  const last = parts[parts.length - 1];
  return last.replace(/^claude-/, '').replace(/-v\d+.*$/, '');
}

/** Tab status indicator */
function StatusDot({ status }: { status?: 'calling' | 'done' | 'error' }) {
  if (!status) return <span className="team-tab-dot team-tab-dot-pending wn-text-icon" title="Pending">{ICON_PHASE_WAITING}</span>;
  if (status === 'calling') return <span className="team-tab-dot team-tab-dot-running wn-text-icon" title="Running">{ICON_STATE_DOT}</span>;
  if (status === 'done') return <span className="team-tab-dot team-tab-dot-done wn-text-icon" title="Done">{ICON_CHECK}</span>;
  return <span className="team-tab-dot team-tab-dot-error wn-text-icon" title="Error">{ICON_CROSS}</span>;
}

/** Render a single JSONL event for the agent conversation */
const AgentEventView = memo(function AgentEventView({ event }: { event: TeamAgentEvent }) {
  if (event.type === 'user-sent') {
    return (
      <div className="team-agent-user-sent">
        <span className="team-agent-user-sent-label">You:</span>
        {event.text}
      </div>
    );
  }
  if (event.type === 'text' && event.text) {
    return <div className="team-agent-text">{event.text}</div>;
  }
  if (event.type === 'tool_use') {
    return (
      <div className="team-agent-tool">
        <span className="team-agent-tool-icon wn-text-icon">{ICON_GEAR_BOLD}</span>
        <span className="team-agent-tool-name">{event.toolName}</span>
        {event.input && Object.keys(event.input).length > 0 && (
          <span className="team-agent-tool-input">
            {Object.entries(event.input).slice(0, 2).map(([k, v]) => {
              const val = typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v).slice(0, 80);
              return <span key={k} className="team-agent-tool-param">{k}: {val}</span>;
            })}
          </span>
        )}
      </div>
    );
  }
  if (event.type === 'tool_result') {
    return (
      <div className="team-agent-result">
        <span className="team-agent-result-text">{event.result?.slice(0, 500)}</span>
      </div>
    );
  }
  if (event.type === 'system' && event.subtype === 'init') {
    return null; // Don't show system init events
  }
  return null;
});

/** Chat input for sending messages to a teammate */
function TeamChatInput({ teamName, agentName, agentStatus, onSent }: {
  teamName: string;
  agentName: string;
  agentStatus?: 'calling' | 'done' | 'error';
  onSent?: (text: string) => void;
}) {
  const draft = useDraft(draftKey('team-message', teamName, agentName));
  const { text: message, setText: setMessage } = draft;
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLInputElement | null>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  // Another teammate's tab: a late transcription must not land in its box.
  useEffect(() => () => mic.current?.clear(), [agentName]);

  const handleSend = useCallback(async () => {
    if (!message.trim() || sending) return;
    const text = message.trim();
    setSending(true);
    const sentKey = draft.key;
    try {
      await wsClient.sendRpc('session:team-send', { teamName, agentName, message: text });
      draft.clear(sentKey);
      mic.current?.clear();
      // Show the sent message in the UI immediately
      onSent?.(text);
    } catch (err) {
      console.error('Failed to send team message:', err);
    } finally {
      setSending(false);
    }
  }, [teamName, agentName, message, onSent, draft, sending]);
  // Send (button or Enter) while the mic records waits for its last words.
  const gate = useSendAfterDictation([mic], () => { void handleSend(); });
  const sendGated = gate.send;

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendGated();
    }
  }, [sendGated]);

  const isBusy = agentStatus === 'calling';

  return (
    <div className="team-chat-input">
      {isBusy && (
        <div className="team-chat-hint">Delivered after current turn ends</div>
      )}
      <input
        ref={box}
        type="text"
        data-draft-key={draft.key ?? undefined}
        value={message}
        onChange={e => setMessage(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={isBusy ? `Message ${agentName} (queued)…` : `Message ${agentName}…`}
        readOnly={sending}
        className="team-chat-input-field"
      />
      <BoxMic boxRef={box} text={message} setText={setMessage} handleRef={mic} disabled={sending} />
      <button data-sends-words="" onClick={gate.send} disabled={(!message.trim() && !gate.micBusy && !gate.waiting) || sending} className="btn btn-primary" {...dictationWaitProps(gate)}>
        Send
      </button>
    </div>
  );
}

/** Agent conversation panel (rendered when a tab is active) */
function AgentPanel({
  agentName,
  events,
  loading,
  teamName,
  agentStatus,
  onSent,
}: {
  agentName: string;
  events: TeamAgentEvent[];
  loading: boolean;
  teamName: string;
  agentStatus?: 'calling' | 'done' | 'error';
  onSent?: (text: string) => void;
}) {
  // Coalesce consecutive text events into single blocks (memoized to avoid re-computing on every render)
  const coalesced = useMemo(() => {
    const result: TeamAgentEvent[] = [];
    for (const event of events) {
      if (event.type === 'text' && result.length > 0) {
        const last = result[result.length - 1];
        if (last.type === 'text') {
          result[result.length - 1] = { ...last, text: (last.text ?? '') + (event.text ?? '') };
          continue;
        }
      }
      result.push(event);
    }
    return result;
  }, [events]);

  if (loading) {
    return (
      <div className="team-agent-panel">
        <LoadingState size="section" title="Loading the conversation…" />
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="team-agent-panel">
        <EmptyState size="section" title="No conversation yet" />
      </div>
    );
  }

  return (
    <div className="team-agent-panel">
      <div className="team-agent-events">
        {coalesced.map((event, i) => (
          <AgentEventView key={i} event={event} />
        ))}
      </div>
      <TeamChatInput teamName={teamName} agentName={agentName} agentStatus={agentStatus} onSent={onSent} />
    </div>
  );
}

/**
 * Main TeamCard component — rendered inside session chat when team tools are detected.
 */
export const TeamCard = memo(function TeamCard({
  sessionId,
  teamName,
  agentStatuses,
}: TeamCardProps) {
  const {
    members,
    activeAgent,
    agentEvents,
    agentLoading,
    selectAgent,
    loaded,
    addSentMessage,
  } = useTeamStream(sessionId, teamName);

  if (!loaded || members.length === 0) {
    if (!loaded) return <div className="team-card"><LoadingState size="section" title="Loading the team…" /></div>;
    return null;
  }

  // Count completed agents
  const nonLeadMembers = members.filter(m => !m.isLead);
  const doneCount = nonLeadMembers.filter(m => agentStatuses?.get(m.name) === 'done').length;

  return (
    <div className="team-card">
      <div className="team-card-header">
        <span className="team-card-title">Team: {teamName}</span>
        <span className="badge badge-count team-card-count">{doneCount}/{nonLeadMembers.length}</span>
      </div>
      <Tabs
        className="team-card-tabs"
        aria-label="Team members"
        value={activeAgent ?? ''}
        onChange={selectAgent}
        items={nonLeadMembers.map(member => ({
          value: member.name,
          className: 'team-tab',
          title: `${member.name} (${shortModel(member.model)})`,
          label: <><StatusDot status={agentStatuses?.get(member.name)} /><span className="team-tab-name">{member.name}</span></>,
        }))}
      />
      {activeAgent && (
        <AgentPanel
          agentName={activeAgent}
          events={agentEvents}
          loading={agentLoading}
          teamName={teamName}
          agentStatus={agentStatuses?.get(activeAgent)}
          onSent={addSentMessage}
        />
      )}
      {!activeAgent && (
        <div className="team-card-placeholder">
          Click an agent tab to view their conversation
        </div>
      )}
    </div>
  );
});
