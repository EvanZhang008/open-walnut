/**
 * SubagentBlock — collapsible wrapper for inline subagent tool calls.
 *
 * Renders as a collapsible "agent box" in the main chat, containing:
 * - Header: tool name + prompt summary + status indicator
 * - Body: ClaudeStreamView rendering the streamed blocks
 * - Footer: cost/duration badge (extracted from the final system block)
 */

import { useState, useMemo, memo } from 'react';
import type { ToolCallBlock } from '@/api/chat';
import type { StreamingBlock } from '@/hooks/useSessionStream';
import { ClaudeStreamView } from '../common/ClaudeStreamView';
import { AgentText } from '../common/AgentText';
import { DisclosureChevron } from '@/components/controls';
import { ICON_CHECK, ICON_CROSS } from '@/components/common/Icons';

interface SubagentBlockProps {
  block: ToolCallBlock;
}

const EMPTY_BLOCKS: StreamingBlock[] = [];

export const SubagentBlock = memo(function SubagentBlock({ block }: SubagentBlockProps) {
  // Auto-open when actively streaming so the user sees output immediately
  const [open, setOpen] = useState(() => block.status === 'calling');
  const isStreaming = block.status === 'calling';
  const streamBlocks = block.streamBlocks ?? EMPTY_BLOCKS;

  // Extract prompt from input for header summary
  const prompt = typeof block.input?.prompt === 'string' ? block.input.prompt : '';
  const promptSummary = useMemo(
    () => prompt.length > 80 ? prompt.slice(0, 80) + '...' : prompt,
    [prompt],
  );

  // Extract model and background from input
  const model = typeof block.input?.model === 'string' ? block.input.model : 'opus';
  const background = block.input?.background === true;

  // Extract cost/duration from result text (format: "\n[Cost: $X.XXXX | Duration: X.Xs]")
  const meta = useMemo(() => {
    if (!block.result) return null;
    const match = block.result.match(/\[Cost: \$([0-9.]+) \| Duration: ([0-9.]+)s\]/);
    if (match) return { cost: match[1], duration: match[2] };
    return null;
  }, [block.result]);

  const statusIcon = isStreaming ? (
    <span className="spinner" style={{ width: 12, height: 12, borderWidth: 2, display: 'inline-block', verticalAlign: 'middle' }} />
  ) : block.status === 'done' ? ICON_CHECK : ICON_CROSS;

  return (
    <div className={`chat-tool-block subagent-block subagent-block--${block.status}`}>
      <button className="chat-tool-block-header subagent-block-header" aria-expanded={open} onClick={() => setOpen((p) => !p)}>
        <span className="chat-tool-block-icon wn-text-icon" role="img" aria-label={isStreaming ? 'running' : block.status === 'done' ? 'done' : 'failed'}>{statusIcon}</span>
        <span className="chat-tool-block-name">Subagent</span>
        <span className="badge subagent-model-badge"><span>{model}</span></span>
        {background && <span className="badge subagent-bg-badge">bg</span>}
        {!open && promptSummary && (
          <span className="chat-tool-block-summary">{promptSummary}</span>
        )}
        {!isStreaming && meta && (
          <span className="subagent-meta">
            ${meta.cost} · {meta.duration}s
          </span>
        )}
        <DisclosureChevron open={open} className="chat-tool-block-arrow" />
      </button>
      {open && (
        <div className="chat-tool-block-body subagent-block-body">
          {/* Show full prompt when expanded */}
          {prompt && (
            <div className="subagent-prompt">
              <div className="chat-tool-block-section-label">Prompt</div>
              <pre className="chat-tool-block-pre">{prompt}</pre>
            </div>
          )}
          {/* Stream content or fallback to plain result */}
          {streamBlocks.length > 0 || isStreaming ? (
            <div className="subagent-stream-content">
              <ClaudeStreamView blocks={streamBlocks} isStreaming={isStreaming} />
            </div>
          ) : block.result ? (
            <div className="subagent-result">
              <div className="chat-tool-block-section-label">Result</div>
              <AgentText unknownSource text={block.result} />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
