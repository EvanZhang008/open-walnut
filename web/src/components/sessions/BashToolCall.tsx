import { useState, useMemo } from 'react';
import { disclosureIds, useRowDisclosure } from './row-disclosure';
import { StepIcon } from './StepIcon';
import { DisclosureChevron } from '@/components/controls';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { findImagePaths, resolveImagePath } from '@/utils/markdown';
import { isUserDenied, tooLongAnswer, TOO_LONG_ANSWER_NOTE } from './tool-run-phrase';
import { useRunLive } from './fold-body-context';
import { useCutCue } from './cut-cue';
import { AnswerText } from './RuleDetail';
import { answeredCallState, callAnswerText, callDecisionLabel, useDeniedNow, useSoleCall, useToolDecisions, useWaitingTools } from './waiting-tools';
import { bashCommandSummary, toolDescription } from '@open-walnut/tool-header-text';
import { useSessionTextRender } from '@/hooks/useAgentFileOpener';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { localImageSrc } from '@/utils/agent-text-source';
import { ICON_CLOSE } from '../common/Icons';
import '@/styles/header-fit.css';

// ── Bash tool call — terminal-style rendering ──
// Bash commands/output are shell text, not JSON: the command renders with real
// newlines under a `$` prompt and the output as a plain terminal pre (markdown
// would mangle kubectl/ls column output). An expand button opens a large popup
// with the untruncated command + output.

const INLINE_RESULT_LIMIT = 4000;

interface BashToolCallProps {
  tool: { name: string; input: Record<string, unknown>; toolUseId?: string };
  status?: 'calling' | 'done' | 'error';
  result?: string;
  sessionCwd?: string;
  /** The session's machine and id: an output's image path loads from there, a link while unknown. */
  sessionHost?: string;
  sessionId?: string;
  onFileOpen?: (path: string) => void;
}

/** Large-popup view of the full command + output (PlanPopup shell, terminal body). */
function BashPopup({ command, description, output, onClose }: {
  command: string;
  description?: string;
  output?: string;
  onClose: () => void;
}) {
  const phone = usePhoneLayout();
  useModalOverlay(onClose);
  return createPortal(
    <div className={`plan-popup-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-modal="true" aria-label="Bash command detail" onClick={onClose}>
      <div className="plan-popup-container wn-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="plan-popup-header wn-dialog-head" data-fit-header="">
          <span className="plan-popup-title" data-fit-title="">
            Bash{description ? ` · ${description}` : ''}
          </span>
          <button className="btn btn-icon plan-popup-close wn-dialog-close" onClick={onClose} aria-label="Close bash popup">{ICON_CLOSE}</button>
        </div>
        <div className="bash-popup-body">
          <div className="chat-tool-block-section-label">Command</div>
          <pre className="bash-tool-pre bash-popup-pre"><span className="bash-tool-prompt">$ </span>{command}</pre>
          {output !== undefined && (
            <>
              <div className="chat-tool-block-section-label">Output</div>
              <pre className="bash-tool-pre bash-popup-pre">{output || '(no output)'}</pre>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const hideOnImgError = (e: React.SyntheticEvent<HTMLImageElement>) => {
  (e.target as HTMLImageElement).style.display = 'none';
};

export function BashToolCall({ tool, status: statusProp = 'done', result: resultProp, sessionCwd, sessionHost, sessionId, onFileOpen }: BashToolCallProps) {
  const runLive = useRunLive();
  const [open, setOpen] = useRowDisclosure(disclosureIds.tool(tool.toolUseId), useSoleCall());
  const [popupOpen, setPopupOpen] = useState(false);

  const result = resultProp ?? (tool as { result?: string }).result;
  // An output the harness saved to a file for being too long: a note on the line. It keeps the
  // command's own outcome (a failed command stays failed), unless the harness worded it as an error.
  const tooLong = tooLongAnswer(result);
  const failed = ((tool as { isError?: boolean }).isError || statusProp === 'error') && !tooLong?.wordedAsError;
  // The person said no: not a failure. Held by an open prompt: not running yet (waiting-tools.ts).
  const waitingTools = useWaitingTools();
  const decision = useToolDecisions().get(tool.toolUseId ?? '');
  const answered = answeredCallState(tool.toolUseId, decision, useDeniedNow());
  const denied = (failed && isUserDenied(result)) || (result === undefined && answered === 'denied');
  const waiting = !denied && result === undefined && !!tool.toolUseId && waitingTools.has(tool.toolUseId);
  // Sent beside a call whose prompt is open: the CLI runs nothing until it is answered.
  const queued = !waiting && !denied && !failed && !answered && result === undefined && waitingTools.size > 0;
  const status = waiting || queued ? 'waiting' : denied ? 'denied' : failed ? 'error' : statusProp === 'error' ? 'done' : statusProp;
  const input = (tool.input && typeof tool.input === 'object') ? tool.input : {};
  const command = typeof input.command === 'string' ? input.command : '';
  const rawDesc = typeof input.description === 'string' ? input.description.trim() : '';
  const description = toolDescription(input);

  // Collapsed summary: first line of the command (terminal one-liner, not JSON)
  const commandSummary = useMemo(() => bashCommandSummary(command), [command]);

  // Image paths in output preview from the session's machine; a link (src null) while unknown.
  const { host: imageHost, images: imagesKnown } = useSessionTextRender({ sessionId, sessionHost, sessionCwd });
  const resultImages = useMemo(() => {
    if (!open || !result) return null;
    const render = { images: imagesKnown, ...(imageHost ? { host: imageHost } : {}), ...(sessionId ? { session: sessionId } : {}) };
    const resolved = findImagePaths(result)
      .map((p, i) => {
        const abs = resolveImagePath(p, sessionCwd);
        return abs ? { src: localImageSrc(abs, render), path: abs, key: `path-${imageHost ?? ''}-${i}`, caption: p } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return resolved.length > 0 ? resolved : null;
  }, [result, open, sessionCwd, imageHost, imagesKnown, sessionId]);
  const onLinkClick = useEntityClickHandler(undefined, onFileOpen ? (p) => onFileOpen(p) : undefined, sessionHost, sessionId);
  // The shared handler marks a link it took (preventDefault); no handler around the card takes it again.
  const handleImageLinkClick = (e: React.MouseEvent) => {
    onLinkClick(e);
    if (e.defaultPrevented) e.stopPropagation();
  };

  const inlineResult = result && result.length > INLINE_RESULT_LIMIT
    ? result.slice(0, INLINE_RESULT_LIMIT) + `\n… (${result.length - INLINE_RESULT_LIMIT} more chars — expand ⤢ for full output)`
    : result;

  const statusIcon = <StepIcon name={status === 'denied' ? 'ban' : status === 'error' ? 'alert' : 'terminal'} />;
  const statusClass = status === 'waiting' ? 'chat-tool-block-waiting' : status === 'denied' ? 'chat-tool-block-denied'
    : status === 'error' ? 'chat-tool-block-error'
    : status === 'done' ? 'chat-tool-block-done' : 'chat-tool-block-calling';

  // Its line shows the chevron at rest while its words are cut (cut-cue.ts).
  const headRef = useCutCue<HTMLButtonElement>(`${open}\n${status}\n${description ?? ''}\n${commandSummary ?? ''}\n${decision ?? ''}`);
  return (
    <div className={`chat-tool-block chat-tool-block-bash ${statusClass}${open ? ' chat-tool-block--open' : ''}`}>
      <button ref={headRef} className="chat-tool-block-header" aria-expanded={open} onClick={() => setOpen((p) => !p)}>
        <span className="chat-tool-block-icon">{statusIcon}</span>
        {/* The row reads the command itself, as a terminal does; the tool's name stays for
            screen readers and the run's own counts. */}
        <span className="chat-tool-block-name">Bash</span>
        {description
          ? <span className="chat-tool-block-desc">{description}</span>
          // Opened, the body shows the whole command: the row keeps its line, which find
          // skips then, so its words count once (the server's count, tool-header-text.ts).
          : commandSummary && <span className="chat-tool-block-summary chat-tool-block-command" {...(open ? { 'data-find-skip': '' } : {})}>{commandSummary}</span>}
        {status === 'calling' && runLive && <span className="chat-tool-block-calling-dot" />}
        {status === 'waiting' && <span className="chat-tool-block-waiting-label">{queued ? 'Queued' : 'Waiting for approval'}</span>}
        {status !== 'waiting' && decision && <span className="chat-tool-block-decision" title={decision}><AnswerText text={callDecisionLabel(decision)} /></span>}
        {status === 'done' && tooLong && <span className="chat-tool-block-decision" data-too-long-answer="" title={tooLong.file}>{TOO_LONG_ANSWER_NOTE}</span>}
        <DisclosureChevron open={open} className="chat-tool-block-arrow" />
        <span
          className="bash-tool-expand-btn"
          role="button"
          tabIndex={0}
          title="Expand command & output"
          aria-label="Expand command and output to popup"
          aria-haspopup="dialog"
          onClick={(e) => { e.stopPropagation(); setPopupOpen(true); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setPopupOpen(true); } }}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="10 2 14 2 14 6" />
            <polyline points="6 14 2 14 2 10" />
            <line x1="14" y1="2" x2="9" y2="7" />
            <line x1="2" y1="14" x2="7" y2="9" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="chat-tool-block-body">
          <div className="chat-tool-block-section">
            <div className="chat-tool-block-section-label">Command</div>
            <pre className="bash-tool-pre"><span className="bash-tool-prompt">$ </span>{command}</pre>
          </div>
          {/* The whole answer, which the header line cuts to fit. */}
          {status !== 'waiting' && decision && (
            <div className="chat-tool-block-section">
              <div className="chat-tool-block-section-label">Answer</div>
              <div className="chat-tool-block-answer"><AnswerText text={callAnswerText(decision, command)} /></div>
            </div>
          )}
          {status !== 'calling' && result !== undefined && (
            <div className="chat-tool-block-section">
              <div className="chat-tool-block-section-label">Output</div>
              {resultImages && (
                <div className="tool-result-images" onClick={handleImageLinkClick}>
                  {resultImages.map(img => (
                    <div key={img.key} className="tool-result-image-item">
                      {img.src
                        ? <img src={img.src} className="inline-image" data-lightbox-src={img.src} loading="lazy" onError={hideOnImgError} />
                        : <a className="file-link" data-file-path={img.path} href="#" title="Picture not loaded: the machine this session runs on is not known yet">{img.caption}</a>}
                      {img.src && img.caption && <span className="inline-image-path">{img.caption}</span>}
                    </div>
                  ))}
                </div>
              )}
              <pre className="bash-tool-pre">{inlineResult || '(no output)'}</pre>
            </div>
          )}
        </div>
      )}
      {popupOpen && (
        <BashPopup
          command={command}
          description={rawDesc || undefined}
          output={status !== 'calling' ? (result ?? undefined) : undefined}
          onClose={() => setPopupOpen(false)}
        />
      )}
    </div>
  );
}
