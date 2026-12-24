/**
 * A narrow board's opened card (spec 3.0): there is no column beside the board
 * to peek in, so the task REPLACES the board in the same pane. `Back` (or
 * Escape) returns to the board with its scroll and folds as they were (the
 * board stays mounted under this view, hidden). Shows the whole card: title,
 * chips, status, the full summary, waiting on, last activity, and at least
 * everything the card offers (N20): the linked ticket, the session on Home, a
 * message, Complete, and More (Move to lane, the editors). There is no column
 * beside a narrow board, so it never offers to open the task beside it.
 *
 * R3-05: under that header the TASK itself: its session as a real chat (the
 * host's renderSession, so this module never imports SessionPanel), or, with no
 * session, its description and open subtasks (KanbanDetailTask).
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ICON_CHAT, ICON_CHECK, ICON_CHEVRON_LEFT, ICON_NEW_TAB } from '@/components/common/Icons';
import { TagChip } from '@/components/tasks/TagChip';
import { AgentText } from '@/components/common/AgentText';
import { useTagDisplay } from '@/stores/tag-display-store';
import { READ_ONLY_TITLE } from './kanban-contract';
import type { KanbanCardVM } from './kanban-card-model';
import { KanbanCardComposer } from './KanbanCardComposer';
import { KanbanCardContext } from './KanbanCard';
import { KanbanCardEditor } from './KanbanCardEditor';
import { KanbanCardMenu } from './KanbanCardMenu';
import { KanbanCardPrompt } from './KanbanCardPrompt';
// The one ask card's frame (actions/AskCard.tsx): a prompt here reads as it does everywhere.
import { OneCardFrame } from '@/components/actions/AskCard';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { KanbanDetailTask } from './KanbanDetailTask';
import { MenuCaret } from '@/components/controls';

/** The host's real session chat for a card opened in place (SessionPanel's inset mode). */
export type KanbanRenderSession = (sessionId: string, opts: { onClose(): void }) => ReactNode;

export interface KanbanCardDetailProps {
  card: KanbanCardVM;
  laneName: string;
  readOnly: boolean;
  onBack(): void;
  onOpenSession(taskId: string, sessionId?: string): void;
  onSeen(taskId: string): void;
  renderSession?: KanbanRenderSession;
}

export function KanbanCardDetail({ card, laneName, readOnly, onBack, onOpenSession, onSeen, renderSession }: KanbanCardDetailProps) {
  const inline = !!(card.sessionId && renderSession);
  const backRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const ctx = useContext(KanbanCardContext);
  const { compiled: tagDisplay } = useTagDisplay();
  const [composer, setComposer] = useState(false);
  const [sent, setSent] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editor, setEditor] = useState<{ field: 'summary' | 'waiting_on'; openedAt: string } | null>(null);
  // The prompt's ×: one line under the status that says it still waits, with Show, kept per request (AskFold.tsx).
  const prompt = card.status.prompt;
  const promptFold = useAskFold('kanban-prompt', prompt ? prompt.sessionId : '', prompt?.requestId ?? prompt?.toolName ?? '');
  const openEditor = (field: 'summary' | 'waiting_on') => {
    const raw = ctx?.getCard(card.taskId);
    setEditor({ field, openedAt: (field === 'summary' ? raw?.summary_at : raw?.waiting_on_at) ?? '' });
  };
  useEffect(() => { backRef.current?.focus(); onSeen(card.taskId); }, [card.taskId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') && (t as HTMLInputElement).value.trim()) return;
      if (document.querySelector('.task-kebab-menu, [role="menu"], .lightbox-overlay')) return;
      e.preventDefault();
      onBack();
    };
    // Capture: the full screen sheet's document listener would otherwise close the Board first.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onBack]);

  return (
    <div className={`kanban-card-detail${inline ? ' has-session' : ''}`} data-testid="kanban-card-detail" data-task-id={card.taskId} role="region" aria-label={card.title}>
      {/* The card itself. Above an open session it is a box of its own that scrolls, Back and the
          actions held at its edges, so the chat keeps most of the pane (board-kanban.css). */}
      <div className="kanban-detail-block" data-testid="kanban-detail-head">
        <div className="kanban-detail-bar">
          <button ref={backRef} type="button" className="btn btn-ghost btn-sm kanban-detail-back" data-testid="kanban-detail-back" onClick={onBack}><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Back</button>
          <span className="kanban-detail-lane">{laneName}</span>
        </div>
        <h3 className="kanban-detail-title wn-title">{card.title}</h3>
        {(card.ticket || card.sev) && (
          <div className="kanban-card-ids">
            {card.ticket && (
              <span className="kanban-card-ticket" data-testid="kanban-detail-ticket">
                <TagChip tag={card.ticket.tag} inline whole valueOnly href={tagDisplay.linkFor(card.ticket.tag)} />
              </span>
            )}
            {card.sev && <span className={`kanban-card-sev kanban-sev-${card.sev === '1' ? '1' : card.sev === '2' ? '2' : 'other'}`}>Sev {card.sev}</span>}
          </div>
        )}
        <div className={`kanban-card-status kanban-tone-${card.status.tone} kanban-detail-status`} data-tone={card.status.tone} title={card.status.tooltip}>
          <span className="kanban-card-dot" aria-hidden="true" /><AgentText compact inline {...(card.status.textSource ?? { unknownSource: true })} className="kanban-card-status-text" text={card.status.text} />
        </div>
        {prompt && <div className="kanban-card-prompt">{promptFold.folded
          ? <AskFoldLine testId="kanban-card-ask-folded" showTestId="kanban-card-ask-show" onShow={promptFold.show} lead="Waits on you"
              words={<span className={FOLD_WORDS}>{prompt.fromTitle ? `${prompt.fromTitle}: ` : ''}{prompt.toolName === 'AskUserQuestion' ? 'Question' : `Allow ${prompt.toolName}`}</span>} />
          : <OneCardFrame testId="kanban-card-ask" onClose={promptFold.fold} closeLabel="Fold it to one line: it still waits on you" closeTestId="kanban-card-ask-close"><KanbanCardPrompt request={prompt} onAnswered={() => onSeen(card.taskId)} /></OneCardFrame>}</div>}
        {editor ? (
          <div className="kanban-card-editor">
            <KanbanCardEditor field={editor.field} card={card} openedAt={editor.openedAt} api={ctx!.api} onClose={() => { setEditor(null); moreRef.current?.focus(); }} />
          </div>
        ) : card.summary && <AgentText compact {...card.summary.textSource} className="kanban-detail-summary wn-title" testId="kanban-detail-summary" text={card.summary.text} title={card.summary.tooltip} />}
        {card.waiting?.kind === 'text' && <div className="kanban-card-waiting"><span className="kanban-card-waiting-label">Waiting on</span> <AgentText compact inline {...(card.waiting.textSource ?? { unknownSource: true })} text={card.waiting.text ?? ''} /></div>}
        <div className="kanban-card-foot"><span title={card.foot.activeTooltip}>{sent ? 'Sent' : card.foot.activeText}</span>{card.foot.stale && <span className="kanban-card-stale">{card.foot.stale}</span>}</div>
        <div className="kanban-detail-actions">
          <button type="button" className="btn btn-sm" data-testid="kanban-detail-open" onClick={() => onOpenSession(card.taskId, card.sessionId)}>
            <span aria-hidden="true">{ICON_NEW_TAB}</span> {card.hasSession ? 'Open session' : 'Open the task'}
          </button>
          {!inline && <button type="button" className="btn btn-sm" data-testid="kanban-detail-message" aria-disabled={readOnly || !card.hasSession || undefined}
            title={readOnly ? READ_ONLY_TITLE : card.hasSession ? 'Message the worker' : 'No session yet. Use Start worker.'}
            onClick={() => { if (!readOnly && card.hasSession) setComposer(true); }}>
            <span aria-hidden="true">{ICON_CHAT}</span> Message
          </button>}
          {!card.isComplete && (
            <button type="button" className="btn btn-sm" data-testid="kanban-detail-complete" aria-disabled={readOnly || undefined}
              title={readOnly ? READ_ONLY_TITLE : 'Complete this task'} onClick={() => { if (!readOnly) void ctx?.api.completeTask(card.taskId); }}>
              <span aria-hidden="true">{ICON_CHECK}</span> Complete
            </button>
          )}
          {ctx && (
            <button ref={moreRef} type="button" className="btn btn-sm" data-testid="kanban-detail-more" aria-haspopup="menu" aria-expanded={menu}
              title="Move to lane, edit summary, more" onClick={() => setMenu((v) => !v)}>More<MenuCaret /></button>
          )}
        </div>
      </div>
      {menu && ctx && (
        <KanbanCardMenu
          card={card} anchor={{ kind: 'button', from: 'kebab' }} triggerRef={moreRef} lanes={ctx.lanes} api={ctx.api}
          onEdit={openEditor} onClose={(back) => { setMenu(false); if (back) moreRef.current?.focus(); }}
        />
      )}
      {composer && <KanbanCardComposer card={card} onSent={() => { setComposer(false); setSent(true); onSeen(card.taskId); }} onClose={() => setComposer(false)} />}
      {inline && card.sessionId ? (
        <div className="kanban-detail-session" data-testid="kanban-detail-session" data-session-id={card.sessionId}>
          {renderSession!(card.sessionId, { onClose: onBack })}
        </div>
      ) : <KanbanDetailTask taskId={card.taskId} />}
    </div>
  );
}
