/**
 * One row of an earlier, read-only part of a chat (chat-earlier-parts.ts): words as a bubble, and what Walnut, another
 * task or the CLI put there drawn as the chat itself draws it, never as the person's words.
 */
import { AgentText } from '@/components/common/AgentText';
import { TurnInterruptedRow } from '@/components/chat/ChatRowLines';
import type { AgentTextSource } from '@/utils/agent-text-source';
import { SessionEnvelopeSegments } from './SessionProvenanceCard';
import type { EarlierPart } from './chat-earlier-parts';

export function EarlierPartRow({ part, source, testId }: {
  part: EarlierPart;
  /** Whose words the assistant's are: its session, machine and folder, or that it is not known. */
  source: AgentTextSource;
  testId?: string;
}) {
  if (part.kind === 'steps') return <div className="chat-earlier-steps">{part.count === 1 ? '1 step' : `${part.count} steps`}</div>;
  if (part.kind === 'cut') return <TurnInterruptedRow id={part.key} />;
  if (part.kind === 'notes') {
    return (
      <div className="session-msg session-msg-envelope chat-earlier-row" data-testid="earlier-notes">
        <div className="session-msg-content"><SessionEnvelopeSegments segments={part.segments} bubble={!!part.own} /></div>
      </div>
    );
  }
  if (part.row.kind === 'notification') return <div className="chat-earlier-steps">{part.row.text}</div>;
  return (
    <div
      className={`session-msg ${part.row.role === 'user' ? 'session-msg-user' : 'session-msg-assistant'} chat-earlier-row`}
      {...(testId ? { 'data-testid': testId } : {})}
    >
      <div className="session-msg-content"><AgentText text={part.row.text} {...source} /></div>
    </div>
  );
}

/** The list key of a part. */
export const partKey = (part: EarlierPart): string => (part.kind === 'text' ? part.row.id : `${part.kind}-${part.key}`);
