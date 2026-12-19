/**
 * Ask Walnut about ONE object — a mail row, a Slack message, anything a surface can name.
 *
 * The ask is an ordinary Ask Walnut session, drawn with the same panels as every other session: the
 * draft panel (with a quote of the object) until the first question goes out, then `SessionPanel`
 * itself, with its title, tool cards, composer and Locate (which, off Home, finds the task on Home).
 * The object's context rides the first message as a leading block the panel folds into one row, so the
 * first bubble reads as the question (see ask-object-session.ts). A `preset` + `autoSend` pair is the
 * "open AND ask" entries (`Summarize…`, `Draft a reply…`): sent once per session, into the object's
 * existing session when it has one. Ask-mode passes no preset and lands the caret in the composer.
 * The draft offers the Home draft's fork: Ask Walnut by default, or Start Task in a folder and host the
 * person picks, with More for the task fields; the task starts in Focus (ask-object-draft.ts).
 *
 * It was a lane conversation drawn by `PluginChatView` until 2026-09-25, when the person asked for "the
 * same UI like regular session". The Slack plugin reaches this through `ui.views.AskObjectView`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ImageAttachment } from '@/api/chat';
import { apiPost } from '@/api/client';
import { fetchSession, fetchSessionsForTask } from '@/api/sessions';
import { createTask } from '@/api/tasks';
import { sendSessionMessage } from '@/api/session-send';
import { ICON_CHEVRON_LEFT, ICON_CLOSE, ICON_CROSS } from '@/components/common/Icons';
import { DraftSessionPanel } from '@/components/sessions/DraftSessionPanel';
import { SessionPanel } from '@/components/sessions/SessionPanel';
import { draftComposerKey } from '@/components/sessions/draft-column';
import { useNotificationActions } from '@/contexts/notifications/notification-context';
import { getEngineCatalog } from '@/hooks/useEngineCatalog';
import { useEvent } from '@/hooks/useWebSocket';
import { log } from '@/utils/log';
import { discardDraft } from '@/utils/drafts';
import { locateTaskOnHome } from '@/utils/open-session';
import { projectDisplayName } from '@/utils/project-display';
import { visibleInterval } from '@/utils/page-visibility';
import { askLaunchBody, askTaskForLater } from './ask-object-draft';
import { useAskObjectDraft } from './useAskObjectDraft';
import {
  askSessionAsked, objectContextHints, storeObjectContext, firstAskView, forgetAskSession, launchAskSession, readAskSession,
  withAsked, writeAskSession, type AskSessionLaunch, type AskSessionRecord, type AskSessionScope,
} from './ask-object-session';
import '@/styles/ask-object-drawer.css';
import '@/styles/header-fit.css';
import '@/styles/walnut-agent.css';
import { keptChatKey, useKeptChatScrollers } from '@/components/common/KeptBox';

export interface AskObjectQuote {
  /** Who the object is from. */
  who: string;
  /** When it happened, already formatted for reading. */
  when: string;
  /** Where it lives — a folder, a channel, an account label. */
  where: string;
  /** The first few lines of the object, as plain text. */
  preview: string;
}

export interface AskObjectDrawerProps {
  /** Stable identity of the object — `<surface>:<account>:<id>`. Its session is remembered under it. */
  objectKey: string;
  /** The drawer's name for itself (its landmark label). */
  title: string;
  quote: AskObjectQuote;
  agentId: string;
  /** What Walnut is told about the object, sent ahead of the FIRST question and never again. */
  contextBlock: string;
  /** What the folded context row in the first turn says: `Mail you are asking about`. */
  contextName: string;
  /** The question the menu entry stands for. Sent on open when `autoSend`; otherwise it is not used. */
  preset?: string;
  /** Send `preset` as soon as the drawer opens. Once per session, across reopens. */
  autoSend?: boolean;
  onClose: () => void;
  /** Present when the drawer was opened from somewhere the user wants to return to (a thread). */
  onBack?: () => void;
  /**
   * The thing the keyboard goes back to when this closes, as a CSS selector.
   *
   * Needed because of WHEN this drawer mounts: the click that opens it is a click on a context-menu
   * row, so `document.activeElement` at mount is that row, and the menu unmounts a moment later. The
   * captured element is then disconnected and nothing is focused, which drops a keyboard user at the
   * top of the document instead of on the message they were working through. The opener knows what to
   * come back to; a selector (rather than an element) survives the list re-rendering in between.
   */
  restoreFocusTo?: string;
  /** Called just before the first question goes out: the context as it is then (the browser side
   *  panel saves the page's text only when a question is really asked). Replaces `contextBlock`. */
  prepareContext?: (draft: { walnut?: boolean; host?: string | null }, question: string) => Promise<string>;
  /** The task (and session, once known) this object's conversation runs in. */
  onRecord?: (record: { taskId: string; sessionId?: string }) => void;
  /**
   * A plain chat about the object (the browser side panel): always Ask Walnut, with no Start Task
   * fork, no task fields, no drawer head (the host has its own), and the panels in their plain
   * chat mode (SessionPanel `plainChat`). Other hosts leave it off and keep the full drawer.
   */
  plainChat?: boolean;
  /** The first question's placeholder in plain chat. */
  composerPlaceholder?: string;
  /** In plain chat: a pill in the conversation's composer (SessionPanel `composerPill`). */
  composerPill?: ReactNode;
  /** In plain chat, before the first question: a pill line in the composer (the side panel's page chip). */
  composerDraftPill?: ReactNode;
  /** In plain chat: controls in the composer's bottom row, before the first question and after (`composerBar`). */
  composerBar?: ReactNode;
  /** In plain chat: no quote of the object over the first question (the host names it in the composer). */
  noQuote?: boolean;
  /** In plain chat with no quote: what the empty conversation shows in place of Walnut's starter
   *  asks ("Schedule my day" means nothing to a drawing's assistant). */
  intro?: ReactNode;
  /** The quote's own ×: the host leaves what it quotes out of the first question (the side panel's selection). */
  onDropQuote?: () => void;
  /**
   * The host's last word on the first question's launch (the browser side panel: its asks are not
   * pinned to the board, and Main's composer launches on Main's own task). Absent: the draft's launch.
   */
  adjustLaunch?: (body: AskSessionLaunch) => AskSessionLaunch | Promise<AskSessionLaunch>;
}

type View =
  | { kind: 'resolving' }
  | { kind: 'compose' }
  /** A launch in flight, or failed (`error`), carrying what Retry replays. */
  | { kind: 'starting'; question: string; preset?: string; images?: ImageAttachment[]; error?: string }
  /** The task exists and its engine has not reported the session id yet. */
  | { kind: 'linking'; taskId: string; error?: string }
  | { kind: 'session'; sessionId: string; sendError?: { preset: string; message: string } };

/** How long a task may take to report its session before the drawer says so (visible time). */
const LINK_TIMEOUT_MS = 60_000;
const LINK_POLL_MS = 400;

/** Overlays that close themselves on Escape: a menu, a list, a dialog, a context menu. */
const OVERLAY = '[role="menu"], [role="listbox"], [role="dialog"], .wn-context-menu';

/**
 * Is this Escape someone else's? The panels inside the drawer have popovers (the model picker, the
 * composer's + and send menus, the control pills, the plan preview, a quote pin) that listen for
 * Escape later than this drawer does, so without this check one Escape closed the menu AND the whole
 * drawer under it. An input being edited (the session title) takes Escape as "cancel the edit".
 */
export function escapeBelongsToAnOverlay(e: KeyboardEvent, drawer: HTMLElement | null): boolean {
  const target = e.target instanceof Element ? e.target : null;
  if (target instanceof HTMLInputElement) return true;
  if (target && isDrawn(target.closest(OVERLAY))) return true;
  if (drawer && Array.from(drawer.querySelectorAll(`${OVERLAY}, [aria-haspopup][aria-expanded="true"]`)).some(isDrawn)) return true;
  // Portalled overlays hang off <body>, outside the app root.
  return Array.from(document.querySelectorAll(OVERLAY)).some((one) => !one.closest('#root') && isDrawn(one));
}

/**
 * Only an overlay on screen owns Escape. Some stay mounted while closed (the session header's
 * labels flyout is a `hidden` portal at the end of <body>, so its count reads the pills that
 * render), and counting one of those kept every Escape from closing this drawer (2026-11-02).
 */
function isDrawn(el: Element | null): boolean {
  return !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
}

async function sendIntoSession(sessionId: string, message: string): Promise<void> {
  await sendSessionMessage({ sessionId, message });
}

export function AskObjectDrawer(props: AskObjectDrawerProps) {
  const keptChat = useKeptChatScrollers();
  const { objectKey, agentId, quote, contextBlock, contextName, preset, autoSend } = props;
  const scope = useMemo<AskSessionScope>(() => ({ agentId, key: objectKey }), [agentId, objectKey]);
  // Drawn from the remembered record in the first frame (firstAskView); the effect below checks it.
  const [view, setView] = useState<View>(() => firstAskView(readAskSession(scope), autoSend && preset ? preset : ''));
  // The draft row: Ask Walnut by default, Start Task (a folder and host) one tab away, More for the
  // task fields. What it launches is askLaunchBody's rule.
  const askDraft = useAskObjectDraft(`ask-object:${agentId}:${objectKey}`);
  // The scope a result belongs to: an answer that lands after the drawer moved to another object must
  // not paint that object's session here.
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const contextRef = useRef({ contextBlock, contextName });
  contextRef.current = { contextBlock, contextName };
  // A question that joined another launch still in flight, sent once the session is known (adopt).
  const followUpRef = useRef('');
  const drawerRef = useRef<HTMLElement | null>(null);

  /** Open a remembered session, sending `ask` into it first when it has not been asked there yet. */
  const openSession = useCallback(async (record: AskSessionRecord & { sessionId: string }, ask: string) => {
    if (ask && !askSessionAsked(record, ask)) {
      try {
        await sendIntoSession(record.sessionId, ask);
        writeAskSession(scope, withAsked(record, ask, Date.now()));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn('ask-object', 'preset send into an existing session failed', { sessionId: record.sessionId, error: message });
        if (scopeRef.current === scope) setView({ kind: 'session', sessionId: record.sessionId, sendError: { preset: ask, message } });
        return;
      }
    } else {
      writeAskSession(scope, withAsked(record, undefined, Date.now()));
    }
    if (scopeRef.current === scope) setView({ kind: 'session', sessionId: record.sessionId });
  }, [scope]);

  const prepareRef = useRef(props.prepareContext);
  prepareRef.current = props.prepareContext;
  const adjustRef = useRef(props.adjustLaunch);
  adjustRef.current = props.adjustLaunch;
  const launch = useCallback(async (question: string, fromPreset?: string, images?: ImageAttachment[]): Promise<boolean> => {
    const { contextName: name } = contextRef.current;
    let block = contextRef.current.contextBlock;
    if (prepareRef.current) {
      setView({ kind: 'starting', question, ...(fromPreset ? { preset: fromPreset } : {}), ...(images?.length ? { images } : {}) });
      try {
        block = await prepareRef.current(askDraft.draftRef.current, question);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (scopeRef.current === scope) setView({ kind: 'starting', question, ...(fromPreset ? { preset: fromPreset } : {}), ...(images?.length ? { images } : {}), error: text });
        return false;
      }
      if (scopeRef.current !== scope) return false;
    }
    setView({ kind: 'starting', question, ...(fromPreset ? { preset: fromPreset } : {}), ...(images?.length ? { images } : {}) });
    // The object's context rides as a Walnut hint beside the question, never in the person's words.
    let contextId = '';
    try {
      contextId = await storeObjectContext(name, block, (path, b) => apiPost<{ id: string }>(path, b));
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (scopeRef.current === scope) setView({ kind: 'starting', question, ...(fromPreset ? { preset: fromPreset } : {}), ...(images?.length ? { images } : {}), error: text });
      return false;
    }
    if (scopeRef.current !== scope) return false;
    let body: AskSessionLaunch = {
      ...askLaunchBody({
        draft: askDraft.draftRef.current,
        agentId,
        message: question,
        ...(images?.length ? { images } : {}),
        tierKnown: askDraft.tierKnown,
        catalog: getEngineCatalog(),
      }),
      ...(contextId ? { hints: objectContextHints(contextId) } : {}),
    };
    try {
      if (adjustRef.current) body = await adjustRef.current(body);
      if (scopeRef.current !== scope) return false;
      const { record, joined } = await launchAskSession(scope, body, fromPreset);
      log.info('ask-object', 'ask session launched', { objectKey: scope.key, taskId: record.taskId, sessionId: record.sessionId ?? null, joined });
      if (scopeRef.current !== scope) return true;
      // Another launch for this object was already out, carrying ITS question: this one goes into the
      // session as a follow-up (`openSession` skips it when it is the same canned question).
      if (joined && question) {
        if (record.sessionId) {
          await openSession({ ...record, sessionId: record.sessionId }, question);
          return true;
        }
        followUpRef.current = question;
      }
      setView(record.sessionId ? { kind: 'session', sessionId: record.sessionId } : { kind: 'linking', taskId: record.taskId });
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      log.warn('ask-object', 'ask session launch failed', { objectKey: scope.key, error: text });
      if (scopeRef.current === scope) {
        setView({ kind: 'starting', question, ...(fromPreset ? { preset: fromPreset } : {}), ...(images?.length ? { images } : {}), error: text });
      }
      return false;
    }
  }, [agentId, scope, openSession, askDraft.draftRef, askDraft.tierKnown]);

  // Which session is this object's, and what to do on open. Re-runs for a new object or a new canned
  // question; StrictMode's second run is harmless because a launch is single-flight per scope and an
  // existing session's preset is only sent by the run still live when its lookup lands.
  const ask = autoSend && preset ? preset : '';
  // A plain chat opens the conversation it remembers at once and checks it is still there after
  // (the side panel: each open used to wait on that round trip with an empty "Opening…").
  const trustRemembered = !!props.plainChat;
  useEffect(() => {
    let live = true;
    const record = readAskSession(scope);
    if (record?.sessionId && trustRemembered && !ask) {
      const sessionId = record.sessionId;
      writeAskSession(scope, withAsked(record, undefined, Date.now()));
      setView({ kind: 'session', sessionId });
      void fetchSession(sessionId).then((session) => {
        if (!live || session) return;
        log.info('ask-object', 'remembered session is gone, starting over', { objectKey: scope.key, sessionId });
        forgetAskSession(scope);
        setView({ kind: 'compose' });
      }, () => { /* a failed read is not "gone" */ });
      return () => { live = false; };
    }
    void (async () => {
      if (record?.sessionId) {
        let exists = true;
        try {
          const session = await fetchSession(record.sessionId);
          exists = Boolean(session);
        } catch {
          // A failed read is not "gone": keep the session, the panel has its own retry.
        }
        if (!live) return;
        if (exists) {
          await openSession({ ...record, sessionId: record.sessionId }, ask);
          return;
        }
        log.info('ask-object', 'remembered session is gone, starting over', { objectKey: scope.key, sessionId: record.sessionId });
        forgetAskSession(scope);
      } else if (record?.taskId) {
        setView({ kind: 'linking', taskId: record.taskId });
        return;
      }
      if (!live) return;
      if (ask) void launch(ask, ask);
      else setView({ kind: 'compose' });
    })();
    return () => { live = false; };
  }, [scope, ask, openSession, launch, trustRemembered]);

  // An engine that mints its own session id reports it after the task: the task event first, a poll
  // behind it, and a deadline so the drawer never spins forever.
  const linkingTaskId = view.kind === 'linking' && !view.error ? view.taskId : '';
  const onRecordRef = useRef(props.onRecord);
  onRecordRef.current = props.onRecord;
  const shownSession = view.kind === 'session' ? view.sessionId : '';
  useEffect(() => {
    if (!shownSession && !linkingTaskId) return;
    const record = readAskSession(scope);
    if (record?.taskId) onRecordRef.current?.({ taskId: record.taskId, ...(record.sessionId ? { sessionId: record.sessionId } : {}) });
  }, [scope, shownSession, linkingTaskId]);
  const adopt = useCallback((sessionId: string) => {
    const record = readAskSession(scope);
    if (!record || record.sessionId) return;
    const linked = { ...record, sessionId };
    writeAskSession(scope, linked);
    const followUp = followUpRef.current;
    followUpRef.current = '';
    void openSession(linked, followUp || ask);
  }, [scope, ask, openSession]);
  useEvent('task:updated', (data: unknown) => {
    if (!linkingTaskId) return;
    const task = (data as { task?: { id?: string; exec_session_id?: string; plan_session_id?: string } }).task;
    if (task?.id !== linkingTaskId) return;
    const sessionId = task.exec_session_id ?? task.plan_session_id;
    if (sessionId) adopt(sessionId);
  });
  useEffect(() => {
    if (!linkingTaskId) return;
    let cancelled = false;
    // Counted in polls, which only run while the page is visible: a tab left in the background does not
    // use up the wait, and the last poll is still a real check before the drawer gives up.
    let polls = 0;
    const cancel = visibleInterval(async () => {
      polls += 1;
      try {
        const sessions = await fetchSessionsForTask(linkingTaskId);
        const active = sessions.find((one) => one.claudeSessionId && !one.archived);
        if (active && !cancelled) {
          cancel();
          adopt(active.claudeSessionId);
          return;
        }
      } catch { /* next tick */ }
      if (!cancelled && polls * LINK_POLL_MS >= LINK_TIMEOUT_MS) {
        cancel();
        setView({ kind: 'linking', taskId: linkingTaskId, error: 'The session has not started yet.' });
      }
    }, LINK_POLL_MS);
    return () => { cancelled = true; cancel(); };
  }, [linkingTaskId, adopt]);

  // Escape closes, and focus goes back to whatever had it (the row the menu opened from). A key the
  // panel inside already answered, or one an open menu will answer, is theirs, not a close. Both
  // callbacks ride refs: an opener that passes a fresh arrow each render must not re-run this effect,
  // whose cleanup is the focus return.
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  const restoreFocusRef = useRef(props.restoreFocusTo);
  restoreFocusRef.current = props.restoreFocusTo;
  // Zero-argument on purpose: the panels call `onClose(sessionId)` / `onClose(draftId)`, and an opener's
  // close must not receive an id it never asked for.
  const onClose = useCallback(() => { onCloseRef.current(); }, []);
  // What had focus when the drawer FIRST opened. A ref, so a replay of the effect below (React's
  // StrictMode in development, a subtree that reconnects) keeps the opener, not the composer.
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  useEffect(() => {
    if (openerRef.current === undefined) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    const own = drawerRef.current;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (escapeBelongsToAnOverlay(e, drawerRef.current)) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      // Still on the page: the effect is being replayed (StrictMode, a reconnect), not closed. Moving
      // focus here took the caret out of the composer the drawer had just focused (2026-11-10: S4-3
      // read the row focused; the composer's focus request runs once per open since 031b89ebe).
      if (own?.isConnected) return;
      // The opener's answer first, resolved NOW rather than at mount so a list that re-rendered in
      // between is followed. The element captured at mount is the fallback, and it is usually the
      // context-menu row that opened this and is gone by now.
      const previous = openerRef.current;
      const selector = restoreFocusRef.current;
      const named = selector ? document.querySelector(selector) : null;
      const back = named instanceof HTMLElement && named.isConnected
        ? named
        : (previous && previous.isConnected && previous !== document.body ? previous : null);
      back?.focus({ preventScroll: true });
    };
  }, []);

  const backButton = props.onBack ? (
    <button
      type="button"
      className="btn btn-icon btn-sm"
      data-testid="ask-object-back"
      aria-label="Back"
      title="Back"
      onClick={props.onBack}
    >
      {ICON_CHEVRON_LEFT}
    </button>
  ) : null;

  const quoteCard = (
    <blockquote className="ask-object-quote" data-testid="ask-object-quote">
      <span className="ask-object-who">{[quote.who, quote.when, quote.where].filter(Boolean).join(' · ')}</span>
      <span className="ask-object-preview">{quote.preview || '(no text)'}</span>
      {props.onDropQuote && (
        <button
          type="button"
          className="ask-object-quote-drop"
          data-testid="ask-object-quote-drop"
          aria-label="Leave the selection out"
          title="Leave the selection out of the message"
          onClick={props.onDropQuote}
        >{ICON_CROSS}</button>
      )}
    </blockquote>
  );

  const { requestFolder, draftRef } = askDraft;
  const onStart = useCallback(async (_id: string, text: string, images?: ImageAttachment[]): Promise<boolean> => {
    // Start Task runs in a folder: without one, open the picker and keep the text (the panel checks
    // this first; this is the same rule if the row changed under it).
    if (!draftRef.current.walnut && !draftRef.current.cwd) {
      requestFolder();
      return false;
    }
    return launch(text.trim(), undefined, images);
  }, [launch, draftRef, requestFolder]);

  // "Save as task" (Start Task mode): the text becomes a task that carries the object's
  // context, and the drawer closes with a notice that can find it on Home.
  const { notify } = useNotificationActions();
  const navigate = useNavigate();
  const [saveError, setSaveError] = useState('');
  const onSaveAsTask = useCallback(async (draftId: string, text: string) => {
    const input = askTaskForLater({
      draft: draftRef.current, text, contextBlock: contextRef.current.contextBlock, tierKnown: askDraft.tierKnown,
    });
    if (!input) return;
    setSaveError('');
    try {
      const task = await createTask(input);
      discardDraft(draftComposerKey(draftId));
      log.info('ask-object', 'task for later created', { objectKey: scope.key, taskId: task.id });
      notify({
        kind: 'sort',
        toastReason: 'out-of-sight', severity: 'success',
        title: `Task created: ${task.title}`,
        body: projectDisplayName(input.project?.trim()),
        dedupKey: task.id,
        persistent: false,
        action: { label: 'Find on Home', kind: 'callback' },
        onAction: () => { locateTaskOnHome(task.id, navigate); },
      });
      onCloseRef.current();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn('ask-object', 'task for later failed', { objectKey: scope.key, error: message });
      setSaveError(message);
    }
  }, [draftRef, askDraft.tierKnown, notify, navigate, scope]);

  // One retry at a time: a double click on Try again must not send the question twice.
  const [retrying, setRetrying] = useState(false);
  const retrySend = useCallback((question: string) => {
    const record = readAskSession(scope);
    if (!record?.sessionId || retrying) return;
    setRetrying(true);
    void openSession({ ...record, sessionId: record.sessionId }, question).finally(() => setRetrying(false));
  }, [scope, retrying, openSession]);

  let body: ReactNode;
  if (view.kind === 'session') {
    body = (
      <div className="ask-object-session" data-testid="ask-object-session" data-session-id={view.sessionId}>
        {view.sendError ? (
          <p className="ask-object-error" data-testid="ask-object-error">
            Could not send the quick question. {view.sendError.message}
            <button
              type="button"
              className="btn btn-link btn-link-inline ask-object-retry"
              data-testid="ask-object-retry"
              disabled={retrying}
              aria-busy={retrying || undefined}
              onClick={() => retrySend(view.sendError!.preset)}
            >
              Try again
            </button>
          </p>
        ) : null}
        <SessionPanel
          key={keptChatKey(keptChat, view.sessionId)}
          sessionId={view.sessionId}
          viewPlace="ask-object"
          embedded
          // Ask mode (no canned question) is the person about to type: the caret goes to the composer,
          // on a reopened session as much as on a new one.
          focusComposer={!ask}
          {...(backButton ? { headerLeading: backButton } : {})}
          onClose={onClose}
          {...(props.plainChat ? { plainChat: true, composerPill: props.composerPill, composerBar: props.composerBar } : {})}
        />
      </div>
    );
  } else if (view.kind === 'compose') {
    body = (
      <div className="ask-object-compose" data-testid="ask-object-compose">
        <DraftSessionPanel
          draft={askDraft.draft}
          autoFocus
          {...(backButton ? { headerLeading: backButton } : {})}
          {...(props.plainChat && props.noQuote ? (props.intro ? { intro: props.intro } : {}) : { intro: quoteCard })}
          onStart={onStart}
          onSaveAsTask={onSaveAsTask}
          onClose={onClose}
          onPathChange={askDraft.onPathChange}
          onProjectChange={askDraft.onProjectChange}
          onMetaChange={askDraft.onMetaChange}
          {...(props.plainChat ? {
            plainChat: true,
            composerBar: props.composerBar,
            onModeChange: askDraft.onModeChange,
            ...(props.composerDraftPill ? { composerPill: props.composerDraftPill } : {}),
            ...(props.composerPlaceholder ? { placeholder: props.composerPlaceholder } : {}),
          } : {
            onWalnutToggle: askDraft.onWalnutToggle,
            onTaskFieldChange: askDraft.onTaskFieldChange,
            onReturnFieldToWalnut: askDraft.onReturnFieldToWalnut,
          })}
          isKnownProject={askDraft.isKnownProject}
          {...(saveError ? {
            launchNotice: (
              <div className="draft-needs-folder" role="alert" data-testid="ask-object-save-error">
                Could not create the task. {saveError}
              </div>
            ),
          } : {})}
        />
      </div>
    );
  } else {
    const failed = view.kind === 'starting' || view.kind === 'linking' ? view.error : undefined;
    body = (
      <div className="ask-object-pending" data-testid="ask-object-pending">
        {!props.plainChat && <div className="ask-object-head" data-fit-header="">
          {backButton}
          <h2 className="ask-object-title wn-title" data-fit-title="">{props.title}</h2>
          <button
            type="button"
            className="btn btn-icon btn-sm"
            data-testid="ask-object-close"
            aria-label="Close"
            title="Close"
            onClick={onClose}
          >
            {ICON_CLOSE}
          </button>
        </div>}
        {props.plainChat && props.noQuote ? null : quoteCard}
        <div className="ask-walnut-pending">
          {failed ? (
            <>
              <p className="ask-walnut-pending-error" data-testid="ask-object-error">
                {view.kind === 'linking' ? failed : <>Walnut couldn&apos;t start: {failed}</>}
              </p>
              <div className="ask-walnut-pending-actions">
                {view.kind === 'starting' ? (
                  <button
                    className="btn btn-sm btn-primary"
                    data-testid="ask-object-retry"
                    onClick={() => { void launch(view.question, view.preset, view.images); }}
                  >
                    Retry
                  </button>
                ) : null}
                {view.kind === 'linking' ? (
                  <>
                    {/* The task exists and may still get its session: waiting on is the safe default,
                        and starting over is named as what it is (the old task stays in the asks). */}
                    <button
                      className="btn btn-sm btn-primary"
                      data-testid="ask-object-keep-waiting"
                      onClick={() => setView({ kind: 'linking', taskId: view.taskId })}
                    >
                      Keep waiting
                    </button>
                    <button
                      className="btn btn-sm"
                      data-testid="ask-object-start-over"
                      onClick={() => {
                        forgetAskSession(scope);
                        setView({ kind: 'compose' });
                      }}
                    >
                      Start over
                    </button>
                  </>
                ) : (
                  <button className="btn btn-sm btn-ghost" onClick={() => setView({ kind: 'compose' })}>
                    Back
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="ask-walnut-pending-status">
              <span className="spinner ask-walnut-pending-spinner" />
              {view.kind === 'resolving' ? 'Opening…' : askDraft.draft.walnut ? 'Starting Walnut…' : 'Starting the session…'}
            </p>
          )}
          {view.kind === 'starting' && view.question ? <p className="ask-walnut-pending-echo">{view.question}</p> : null}
        </div>
      </div>
    );
  }

  return (
    <aside
      ref={drawerRef}
      className="ask-object-drawer"
      data-testid="ask-object-drawer"
      data-object-key={objectKey}
      data-view={view.kind}
      aria-label={props.title}
    >
      {body}
    </aside>
  );
}
