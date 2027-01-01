/**
 * Owns a transfer from the menu click to the task's session (the task stays the same: in-task.ts).
 *
 * The request lives here, not in the dialog: packing and copying a workspace
 * can take minutes, so the person may hide the dialog and keep working. The
 * answer still lands: success opens the task's
 * session on Home (the same path a fork's result takes). A refusal shows in the dialog while that is in
 * view, with every choice as it was; once it is gone (Walnut took the transfer, or the person hid it) it
 * never comes back by itself over what is being typed: the line over the task's message box tells how it
 * ended, and the choices wait for the next window.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { fetchTransferOptions, LOCAL_HOST, transferTask, type TransferOptions } from '@/api/transfer';
import { useNotificationActions } from '@/contexts/notifications';
import { openSessionOnHome, openTaskHere } from '@/utils/open-session';
import { log } from '@/utils/log';
import { registerTransferHost, TRANSFER_OPEN_EVENT } from './transfer-events';
import { buildTransferBody, formWithPicks, picksOf, type KeptPicks, type TransferForm } from './transfer-model';
import { useAllHostStatus } from '@/hooks/useHostStatus';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { redialHosts } from '@/api/sessions';
import { operationErrorWords } from '@/utils/operation-error-words';
import { TRANSFER_MISSED_EVENT, type TransferMissed } from '@/components/sessions/EngineSwitch';
import { serverClockNow } from '@/utils/server-clock';
import { TransferDialog } from './TransferDialog';

interface TransferState {
  taskId: string;
  visible: boolean;
  options: TransferOptions | null;
  loadError: string | null;
  form: TransferForm | null;
  busy: boolean;
  error: string | null;
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) return operationErrorWords(err.message || 'Internal Server Error');
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return 'The transfer is still running on the server; the task\'s session opens here when it finishes.';
  }
  return operationErrorWords(err instanceof Error ? err.message : String(err));
}

/** How often one window reads its options again while a host is asked about its engines. */
const ASK_AGAIN_MAX = 3;

/**
 * Says when a host of the window connected, dropped or could not be reached (the live host frames), so
 * the window reads its options again. Mounted while they show: opening the window is no change of its own.
 */
function LinkWatch({ hosts, onChange }: { hosts: string[]; onChange: () => void }) {
  const key = useAllHostStatus().filter((s) => hosts.includes(s.host))
    .map((s) => `${s.host}:${s.connected ? 'up' : s.phase === 'failed' || s.lastError ? 'away' : 'open'}`).join(' ');
  const last = useRef(key);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    // Several hosts at once (a network that comes back) read it once.
    const t = setTimeout(() => latest.current(), 400);
    return () => clearTimeout(t);
  }, [key]);
  return null;
}

export function TransferDialogHost() {
  const navigate = useNavigate();
  const { notify } = useNotificationActions();
  // Written at once and drawn next: an answer, a close and a cancel each build on what the one before left.
  const [state, stateRef, setState] = useHeldState<TransferState | null>(null);
  const update = useLeanCallback((to: (held: TransferState | null) => TransferState | null) => setState(to(stateRef.current)), [setState]);

  // What was picked in a window that was closed, per task, until its transfer starts.
  const kept = useRef(new Map<string, KeptPicks>());

  /** `again`: the window already shows an answer, and keeps it when this one does not come. */
  const load = useCallback((taskId: string, again = false) => {
    if (!again) update((s) => (s && s.taskId === taskId ? { ...s, loadError: null } : s));
    fetchTransferOptions(taskId).then((options) => {
      update((s) => (s && s.taskId === taskId && !(again && s.busy)
        ? { ...s, options, form: s.form ?? (options.source ? formWithPicks(options, options.source, kept.current.get(taskId)) : null) }
        : s));
      // Dialed behind the window: a host that answers can be picked as soon as its link is up, and one
      // nobody asked yet is known to be away before it is picked, not after.
      if (!again) redialHosts(options.hosts.map((h) => h.alias).filter((h) => h !== LOCAL_HOST));
    }).catch((err) => {
      if (again) return;
      log.warn('transfer', 'options failed', { taskId, error: errorText(err) });
      update((s) => (s && s.taskId === taskId ? { ...s, loadError: errorText(err) } : s));
    });
  }, []);

  useEffect(() => registerTransferHost(), []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const taskId = (e as CustomEvent<{ taskId?: string }>).detail?.taskId;
      if (!taskId) return;
      const cur = stateRef.current;
      if (cur && cur.taskId !== taskId && cur.busy) {
        // One transfer at a time: the running one keeps its dialog.
        notify({ kind: 'hint', toastReason: 'failure', severity: 'info', title: 'A transfer is still running', body: 'Wait for it to finish, then try again.', dedupKey: 'transfer:busy', persistent: false });
      }
      update((s) => {
        if (s && (s.taskId === taskId || s.busy)) return { ...s, visible: true };
        return { taskId, visible: true, options: null, loadError: null, form: null, busy: false, error: null };
      });
      log.info('transfer', 'dialog opened', { taskId });
    };
    window.addEventListener(TRANSFER_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(TRANSFER_OPEN_EVENT, onOpen);
  }, [notify]);

  // A fresh dialog (no options yet) loads them.
  const needsLoad = !!state && !state.options && !state.loadError;
  const loadFor = needsLoad ? state!.taskId : null;
  useEffect(() => { if (loadFor) load(loadFor); }, [loadFor, load]);

  // Right after a switch the new session's conversation is not on record yet: asked again while the window is open.
  const emptyFor = state?.visible && state.options && !state.options.source ? state : null;
  useEffect(() => {
    if (!emptyFor) return;
    const t = setTimeout(() => load(emptyFor.taskId), 3_000);
    return () => clearTimeout(t);
  }, [emptyFor, load]);

  // A host connected or dropped while the window is open, or said which engines it has: read again.
  const shown = state?.visible && !state.busy && state.options ? state : null;
  const askAgain = shown?.options?.asking ? shown.options : null;
  const askFor = shown?.taskId ?? null;
  const asked = useRef(0);
  useEffect(() => {
    if (!askFor) asked.current = 0;
    if (!askAgain || !askFor || asked.current >= ASK_AGAIN_MAX) return;
    const t = setTimeout(() => { asked.current++; load(askFor, true); }, 2_000);
    return () => clearTimeout(t);
  }, [askAgain, askFor, load]);

  const setForm = useCallback((patch: Partial<TransferForm>) => {
    update((s) => (s?.form && !s.busy ? { ...s, form: { ...s.form, ...patch }, error: null } : s));
  }, []);

  const close = useCallback(() => {
    // A running transfer keeps going with the dialog hidden; otherwise the picks wait for the next window.
    const s = stateRef.current;
    if (s && !s.busy && s.form && s.options?.source) {
      const picks = picksOf(s.options.source, s.form);
      if (picks) kept.current.set(s.taskId, picks); else kept.current.delete(s.taskId);
    }
    update((cur) => (cur?.busy ? { ...cur, visible: false } : null));
  }, []);

  const submit = useCallback(() => {
    const s = stateRef.current;
    if (!s?.options?.source || !s.form || s.busy) return;
    const { taskId, form } = s;
    const { source } = s.options;
    const from = source.sessionId;
    const body = buildTransferBody(source, form);
    // A second of room for the two clocks.
    const asked = serverClockNow() - 1_000;
    kept.current.delete(taskId);
    setState({ ...s, busy: true, error: null });
    log.info('transfer', 'submit', { taskId, engine: body.engine, host: body.host, mode: body.mode, cwd: body.cwd });
    const picks = picksOf(source, form);
    // Walnut works on it: the line over the task's message box says each step and holds Cancel, so the
    // window goes and the chat it covered is there to read and write in.
    const taken = () => {
      if (stateRef.current?.taskId !== taskId || !stateRef.current.visible) return;
      update((cur) => (cur && cur.taskId === taskId ? { ...cur, visible: false } : cur));
      shown = true;
      openSessionOnHome(from, navigate, { inPlaceOf: from, taskId });
    };
    /** The task's column was put in view when Walnut took it: its result opens no other one, and moves no page. */
    let shown = false;
    transferTask(taskId, body, taken).then((res) => {
      log.info('transfer', 'done', { taskId, sameTask: res.sameTask === true, sessionId: res.sessionId, history: res.history });
      // On another page by now: it waits on Home, and the page being read stays.
      const elsewhere = stateRef.current?.taskId === taskId && !stateRef.current.visible && window.location.pathname !== '/';
      update((cur) => (cur && cur.taskId === taskId ? null : cur));
      // The task's session opens: that is the result, so no toast says it (the UI standard's toast rule).
      // A task open, not a Locate: a hidden task panel stays hidden, and on the Org page the task
      // opens there, as every task opened on that page does (openTaskHere).
      // It goes on in the column of the session it came from: a second column would push another task
      // off the strip and leave the old one beside it.
      if (res.sessionId) openSessionOnHome(res.sessionId, elsewhere || shown ? () => {} : navigate, { inPlaceOf: from, taskId, ...(shown ? { standingOnly: true } : {}) });
      else openTaskHere(res.taskId, navigate);
    }).catch((err) => {
      const message = errorText(err);
      const code = err instanceof ApiError ? (err.body as { code?: string } | undefined)?.code : undefined;
      log.warn('transfer', 'failed', { taskId, error: message, code });
      if (code === 'switch_cancelled') {
        // Called off on the line, or by a newer pick: what was asked for, so no window comes back. The picks wait for the next one.
        if (picks) kept.current.set(taskId, picks);
        update((cur) => (cur && cur.taskId === taskId ? null : cur));
        return;
      }
      const cur = stateRef.current;
      if (cur?.taskId === taskId && cur.visible) { setState({ ...cur, busy: false, error: message }); return; }
      // The two texts with them: the window they were typed in dropped their drafts when it sent them.
      kept.current.set(taskId, { sessionId: from, patch: { ...picks?.patch, message: form.message, customPath: form.customPath } });
      if (cur?.taskId === taskId) setState(null);
      // Walnut no longer knows this transfer (a restart), or never answered: the task's own record says what became of it.
      const unconfirmed = !(err instanceof ApiError) || code === 'transfer_not_found';
      const missed = new CustomEvent<TransferMissed>(TRANSFER_MISSED_EVENT, {
        cancelable: true,
        detail: {
          taskId, engine: form.engine, ...(form.host !== source.host ? { host: form.host } : {}),
          error: unconfirmed ? 'Walnut stopped while it worked on it. If the task stays here, transfer it again.' : message,
          ...(unconfirmed ? { unconfirmed: true } : {}), asked,
        },
      });
      // No panel of the task on screen to tell it.
      if (window.dispatchEvent(missed) && !unconfirmed) notify({ kind: 'hint', toastReason: 'failure', severity: 'warning', title: 'The transfer did not go through', body: message, dedupKey: `transfer:${taskId}`, persistent: false });
    });
  }, [notify, navigate]);

  if (!state?.visible) return null;
  return (
    <>
    {shown && <LinkWatch hosts={shown.options!.hosts.map((h) => h.alias)} onChange={() => load(shown.taskId, true)} />}
    <TransferDialog
      options={state.options}
      loadError={state.loadError}
      form={state.form}
      busy={state.busy}
      error={state.error}
      onChange={setForm}
      onSubmit={submit}
      onClose={close}
      onRetryLoad={() => load(state.taskId)}
    />
    </>
  );
}
