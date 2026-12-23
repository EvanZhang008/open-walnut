import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSearchParamsNow } from '@/hooks/useSearchParamsNow';
import { SessionPanel } from '@/components/sessions/SessionPanel';
import { EmptyState } from '@/components/common/EmptyState';
import { ICON_CHAT } from '@/components/common/Icons';
import { DraftSessionPanel } from '@/components/sessions/DraftSessionPanel';
import { draftComposerKey, type DraftColumn } from '@/components/sessions/draft-column';
import { discardDraft } from '@/utils/drafts';
import { TasksProvider } from '@/contexts/TasksContext';
import { NotificationProvider, useNotificationActions } from '@/contexts/notifications';
import { FocusBarProvider } from '@/contexts/FocusBarContext';
import { NotificationToaster } from '@/components/common/NotificationToaster';
import { OperationErrorBridge } from '@/components/common/OperationErrorBridge';
import { TransferDialogHost } from '@/components/transfer/TransferDialogHost';
import { ThreadPeekHost } from '@/components/org/ThreadPeekHost';
import { useConfirm } from '@/hooks/useConfirm';
import { yieldFullscreen } from '@/hooks/useFullscreen';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { fetchSession, forkSessionInWalnut } from '@/api/sessions';
import { sessionRecordTitle } from '@/stores/entity-label-store';
import { useLabelReader } from '@/hooks/useEntityLabels';
import type { SessionRecord } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import { openPopout, openTaskInApp, popoutPath } from './openPopout';
import './popout-session.css';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

export function PopoutSession() {
  return <TasksProvider><NotificationProvider><FocusBarProvider>
    <PopoutSessionPanel />
    <NotificationToaster />
    <OperationErrorBridge />
    <TransferDialogHost />
    <ThreadPeekHost />
  </FocusBarProvider></NotificationProvider></TasksProvider>;
}

/**
 * The window's title: the session's name, as the label store names it (a lead's session by its
 * task). A part of its own that draws nothing: the name is read through a label reader, so a task
 * list that comes after the session's record, or a rename, sets the title again, and the chat
 * panel beside it is not drawn for it. The desktop app's window shows `document.title` as its own.
 */
function PopoutSessionTitle({ id }: { id: string }) {
  const [fetched, setFetched] = useState<{ id: string; session: SessionRecord | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchSession(id).then(session => { if (!cancelled) setFetched({ id, session }); }).catch(() => {});
    return () => { cancelled = true; };
  }, [id]);
  const labels = useLabelReader();
  // Another session's record names nothing here: the title stays until this one's has come.
  const session = fetched?.id === id ? fetched.session : undefined;
  const title = session === undefined
    ? undefined
    : `${(session && labels.read(() => sessionRecordTitle(session))) || session?.description || 'Session'} · Walnut`;
  useEffect(() => { if (title !== undefined) document.title = title; }, [title]);
  return null;
}

function PopoutSessionPanel() {
  const keptChat = useKeptChatScrollers();
  const [params, setParams] = useSearchParamsNow();
  const navigate = useNavigate();
  const id = params.get('id') ?? '';
  const [fork, setFork] = useState<DraftColumn | null>(null);
  const [forking, setForking] = useState(false);
  const { notify } = useNotificationActions();
  const confirm = useConfirm();
  const { isKnownProject } = useProjectRegistry();

  const replaceSession = useCallback((_oldId: string, newId: string) => {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('id', newId);
      return next;
    }, { replace: true });
  }, [setParams]);

  const closeFork = useCallback(async () => {
    if (!fork || forking) return;
    const text = document.querySelector<HTMLTextAreaElement>('.popout-session-fork textarea')?.value ?? localStorage.getItem(draftComposerKey(fork.id));
    const hasImages = document.querySelector('.popout-session-fork .chat-image-preview') != null;
    if ((text?.trim() || hasImages) && !await confirm({ title: 'Close fork draft?', message: 'The unsent fork message will be discarded.', confirmLabel: 'Discard and Close', cancelLabel: 'Keep Open', danger: true })) return;
    discardDraft(draftComposerKey(fork.id));
    setFork(null);
  }, [fork, forking, confirm]);

  const startFork = useCallback(async (_draftId: string, text: string, images?: ImageAttachment[]) => {
    if (!fork?.forkOf || forking) return false;
    setForking(true);
    try {
      const result = await forkSessionInWalnut(fork.forkOf.sessionId, {
        ...(text.trim() ? { message: text.trim() } : {}),
        ...(images?.length ? { images } : {}),
        ...(fork.metaTouched && fork.meta.model ? { model: fork.meta.model } : {}),
      });
      navigate(popoutPath('session', { id: result.sessionId }));
      setFork(null);
      return true;
    } catch (error) {
      notify({ kind: 'operation-error', toastReason: 'failure', severity: 'error', title: 'Could not fork session', body: error instanceof Error ? error.message : 'Try again.', persistent: false, dedupKey: 'popout-fork-error' });
      return false;
    } finally { setForking(false); }
  }, [fork, forking, navigate, notify]);

  if (!id) return <EmptyState size="pane" icon={ICON_CHAT} title="No session to show" hint="This window was opened without a session id." />;

  return <div className="popout-session popout-session-interactive">
    <PopoutSessionTitle id={id} />
    <SessionPanel
      key={keptChatKey(keptChat, id)}
      sessionId={id}
      viewPlace="popout"
      embedded
      onClose={() => window.close()}
      onSessionClick={sessionId => openPopout('session', { id: sessionId })}
      onOpenTaskDetail={taskId => openTaskInApp(taskId)}
      onSessionReplaced={replaceSession}
      onOpenForkDraft={seed => {
        if (fork) return;
        yieldFullscreen('popout-fork');
        setFork({ ...seed, id: `popout-fork:${Date.now()}`, meta: { unread: false, priority: 'none', pinTier: undefined, model: seed.model, engine: undefined } });
      }}
    />
    {fork && <div className="popout-session-fork" aria-busy={forking}>
      <DraftSessionPanel
        draft={fork}
        autoFocus
        onStart={startFork}
        onSaveAsTask={() => {}}
        onClose={() => { void closeFork(); }}
        onPathChange={(_id, path, meta) => setFork(current => current && { ...current, cwd: path.cwd, host: path.host ?? null, meta })}
        onProjectChange={(_id, project) => setFork(current => current && { ...current, project })}
        onMetaChange={(_id, update) => setFork(current => current && { ...current, meta: update(current.meta), metaTouched: true })}
        isKnownProject={isKnownProject}
      />
    </div>}
  </div>;
}
