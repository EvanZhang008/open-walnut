/**
 * The Transfer dialog: pick a harness, a host, the model, effort and
 * permissions the session runs with, a directory and how the task's next session
 * starts. Every choice is a row of radios (TransferChoice; no native
 * <select>); a pair the server marks blocked stays visible, disabled, with its
 * reason. State lives in TransferDialogHost so it survives a hide; the two text
 * boxes are also kept as drafts of the task being moved, so a Cancel-less close
 * or a reload gives them back. A submit drops them (the host keeps the form while
 * it runs) and a refusal keeps them again.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useDraft } from '@/hooks/useDraft';
import { draftKey, shownDraft } from '@/utils/drafts';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import type { TransferOptions } from '@/api/transfer';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { offeredEngines } from '@/utils/engines';
import {
  blockedReason, effectiveDir, effectiveMode, hostKindLabel, hostLabel, sourceLine, submitBlocker, withEngine,
  type DirChoice, type TransferForm,
} from './transfer-model';
import { TransferLaunchRows } from './TransferLaunchRows';
import { TransferChoice } from './TransferChoice';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import '@/styles/transfer.css';
import { ICON_CLOSE } from '../common/Icons';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import '@/styles/header-fit.css';

interface Props {
  options: TransferOptions | null;
  loadError: string | null;
  form: TransferForm | null;
  busy: boolean;
  error: string | null;
  onChange: (patch: Partial<TransferForm>) => void;
  onSubmit: () => void;
  onClose: () => void;
  onRetryLoad: () => void;
}

function Group({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="xfer-group">
      <div className="xfer-label" id={`xfer-${label.toLowerCase()}`}>{label}</div>
      <div className={`xfer-opts${wide ? ' is-wide' : ''}`} role="group" aria-labelledby={`xfer-${label.toLowerCase()}`}>{children}</div>
    </div>
  );
}

/** What was typed in the window, kept per task while it is closed, and given to a fresh form. */
export function useKeptWords({ options, form, busy, error, onChange }: Pick<Props, 'options' | 'form' | 'busy' | 'error' | 'onChange'>) {
  const taskId = options?.taskId ?? null;
  const messageDraft = useDraft(taskId ? draftKey('transfer', taskId, 'message') : null);
  const pathDraft = useDraft(taskId ? draftKey('transfer', taskId, 'path') : null);
  // A fresh form (the dialog was closed, or the page reloaded) takes the kept words back.
  const hasForm = !!form;
  useEffect(() => {
    if (!hasForm || busy) return;
    const patch: Partial<TransferForm> = {};
    // Read from the store: the form and the task's id arrive in one render, in which the two drafts still
    // show the words of no task (the field came back empty after a stray click closed the window).
    const message = shownDraft(messageDraft.key), customPath = shownDraft(pathDraft.key);
    if (!form!.message && message) patch.message = message;
    if (!form!.customPath && customPath) patch.customPath = customPath;
    if (Object.keys(patch).length) onChange(patch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasForm, taskId]);
  // A refused transfer: the words in the form are unsent again (each refusal
  // ends a busy spell, so the same message twice is caught too).
  useEffect(() => {
    if (busy || !error || !form) return;
    if (form.message) messageDraft.setText(form.message);
    if (form.customPath) pathDraft.setText(form.customPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, busy]);
  return { messageDraft, pathDraft };
}

export function TransferDialog({ options, loadError, form, busy, error, onChange, onSubmit, onClose, onRetryLoad }: Props) {
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  useServerPlatform();
  useModalOverlay(onClose);
  const customRef = useRef<HTMLInputElement>(null);
  const messageBox = useRef<HTMLTextAreaElement | null>(null);
  const messageMic = useRef<BoxMicHandle | null>(null);
  const source = options?.source ?? null;
  // The harnesses Settings, Sessions shows in the model picker, and the one the task runs on or picked.
  const engineCatalog = useEngineCatalog();
  const dir: DirChoice | null = form && source ? effectiveDir(form, source) : null;
  const mode = form && options ? effectiveMode(form, options) : null;
  useEffect(() => { if (form?.dir === 'custom') customRef.current?.focus(); }, [form?.dir]);

  const { messageDraft, pathDraft } = useKeptWords({ options, form, busy, error, onChange });
  const setMessage = (message: string) => { messageDraft.setText(message); onChange({ message }); };
  const setCustomPath = (customPath: string) => { pathDraft.setText(customPath); onChange({ customPath }); };
  // Transfer while the mic records waits for the final words, then transfers.
  const gate = useSendAfterDictation([messageMic], () => { messageMic.current?.clear(); messageDraft.clear(); pathDraft.clear(); onSubmit(); });

  const blocker = options && form ? submitBlocker(options, form) : null;
  const isNow = (engine: string, host: string) => !!source && source.engine === engine && source.host === host;

  let body: ReactNode;
  if (loadError) {
    body = (
      <UnavailableState title="Couldn't read where this task can go" detail={loadError} onRetry={onRetryLoad} retryLabel="Try again" />
    );
  } else if (!options) {
    body = <LoadingState title="Reading where this task can go…" />;
  } else if (!source || !form) {
    body = <EmptyState title="This task has no conversation to move" />;
  } else {
    body = (
      <fieldset className="xfer-fields" disabled={busy}>
        <Group label="Harness">
          {offeredEngines(options.engines, engineCatalog, [source.engine, form.engine]).map((e) => {
            const reason = blockedReason(options, e.id, form.host);
            return (
              <TransferChoice
                group="Harness"
                key={e.id}
                checked={form.engine === e.id}
                disabled={!!reason}
                onPick={() => onChange(withEngine(form, source, e.id))}
                name={e.displayName}
                now={source.engine === e.id}
                sub={reason ?? undefined}
                testId={`xfer-engine-${e.id}`}
              />
            );
          })}
        </Group>
        <Group label="Host">
          {options.hosts.map((h) => {
            const reason = blockedReason(options, form.engine, h.alias);
            return (
              <TransferChoice
                group="Host"
                key={h.alias}
                checked={form.host === h.alias}
                disabled={!!reason}
                onPick={() => onChange({ host: h.alias })}
                name={hostLabel(h.alias, options.hosts)}
                now={source.host === h.alias}
                tag={h.kind && h.kind !== 'unknown' ? hostKindLabel(h.kind) : undefined}
                sub={reason ?? undefined}
                testId={`xfer-host-${h.alias}`}
              />
            );
          })}
        </Group>
        <TransferLaunchRows
          options={options}
          source={source}
          form={form}
          onChange={onChange}
          group={(label, children, wide) => <Group label={label} wide={wide}>{children}</Group>}
        />
        <Group label="Directory" wide>
          <TransferChoice group="Directory" checked={dir === 'auto'} onPick={() => onChange({ dir: 'auto' })} name="Let Walnut choose" sub="Walnut finds or makes the repository on the target." testId="xfer-dir-auto" />
          <TransferChoice
            group="Directory"
            checked={dir === 'same'}
            disabled={!source.cwd}
            onPick={() => onChange({ dir: 'same' })}
            name="Same directory"
            sub={source.cwd ? <span className="xfer-mono">{source.cwd}</span> : 'The session has no directory.'}
            testId="xfer-dir-same"
          />
          <TransferChoice group="Directory" checked={dir === 'custom'} onPick={() => onChange({ dir: 'custom' })} name="Another directory" testId="xfer-dir-custom" />
          {dir === 'custom' && (
            <input
              ref={customRef}
              data-draft-key={pathDraft.key ?? undefined}
              className="app-modal-input xfer-path"
              value={form.customPath}
              placeholder="/absolute/path/on/the/host"
              aria-label="Directory on the target host"
              onChange={(e) => setCustomPath(e.target.value)}
              data-testid="xfer-dir-input"
            />
          )}
        </Group>
        <Group label="Start">
          <TransferChoice group="Start" checked={mode === 'brief'} onPick={() => onChange({ mode: 'brief' })} name="Start from a summary" sub="This session writes one first: what is done, what is left, what matters. The whole transcript goes along as a file." testId="xfer-mode-brief" />
          <TransferChoice group="Start" checked={mode === 'carry'} onPick={() => onChange({ mode: 'carry' })} name="Carry the conversation" sub="The new session gets the whole text. One too long to fit goes as a summary." testId="xfer-mode-carry" />
        </Group>
        <label className="xfer-label xfer-label-field" htmlFor="xfer-message">First instruction (optional)</label>
        <MicField boxRef={messageBox} text={form.message} setText={setMessage} handleRef={messageMic} disabled={busy}>
          <textarea
            ref={messageBox}
            data-draft-key={messageDraft.key ?? undefined}
            id="xfer-message"
            className="app-modal-input xfer-message"
            rows={2}
            value={form.message}
            placeholder="Run the tests there first"
            onChange={(e) => setMessage(e.target.value)}
            data-testid="xfer-message"
          />
        </MicField>
      </fieldset>
    );
  }

  return createPortal(
    <div
      className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`}
      onMouseDown={onClose}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      // Typing here must not reach the panel's shortcuts; Escape still reaches useModalOverlay.
      onKeyDown={keepKeysInside}
    >
      <div
        className="app-modal xfer-modal wn-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Transfer task"
        data-testid="transfer-dialog"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="xfer-head wn-dialog-head" data-fit-header="">
          <div className="app-modal-title" data-fit-title="">Transfer to another harness or host</div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={onClose} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        <div className="xfer-intro wn-dialog-lede">
          Same task: only where and how it runs changes.{options?.source ? ` ${sourceLine(options)}.` : ''}
        </div>
        <div className="xfer-body">{body}</div>
        {error && <div className="wn-form-error xfer-error" role="alert" data-testid="xfer-error">{error}</div>}
        <div className="app-modal-actions xfer-actions wn-dialog-foot">
          {blocker && options?.source && !busy && <span className="xfer-hint" data-testid="xfer-hint">{blocker}</span>}
          {busy && <span className="xfer-hint">You can close this. Walnut opens the task's session when it is ready.</span>}
          <button type="button" className="btn btn-ghost" onClick={() => { if (!busy) { messageDraft.clear(); pathDraft.clear(); } onClose(); }}>{busy ? 'Hide' : 'Cancel'}</button>
          <button
            aria-busy={busy ? true : undefined}
            type="button"
            className="btn btn-primary"
            disabled={busy || !!blocker || !form}
            onClick={gate.send}
            data-testid="xfer-submit"
            {...dictationWaitProps(gate, blocker ?? undefined)}
          >
            {busy ? 'Transferring…' : 'Transfer'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
