import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ModalOverlayOwner, useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useDraft } from '@/hooks/useDraft';
import { draftHash, draftKey } from '@/utils/drafts';
import { MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { dictationWaitProps, useSendAfterDictation } from '@/hooks/useSendAfterDictation';

interface ConfirmDialogProps {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  /** Omitted for alert-style dialogs (single OK button). */
  cancelLabel?: string;
  danger?: boolean;
  /** Start on the cancel button, so Enter keeps what the person has (a discard). */
  focusCancel?: boolean;
  /** When defined, renders a single-line text input (prompt mode). The submitted
   *  value is passed to onConfirm; an empty/whitespace value is rejected (no-op)
   *  unless promptAllowEmpty is set. */
  promptDefaultValue?: string;
  promptPlaceholder?: string;
  /** Allow submitting an empty value (prompt mode) — e.g. "clear" semantics. */
  promptAllowEmpty?: boolean;
  /** onConfirm receives the input value in prompt mode, undefined otherwise. */
  onConfirm: (value?: string) => void;
  onCancel: () => void;
}

/**
 * The app's own confirm/alert/prompt dialog — replaces browser-native
 * `confirm`/`alert`/`prompt` (rendered by useConfirm's ConfirmProvider). Portal to
 * body, Esc-to-cancel + scroll-lock via useModalOverlay, Enter confirms. Reuses the
 * modal-overlay styling conventions (.app-modal-*). In prompt mode it renders a text
 * input (auto-focused + selected) and submits its value.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  focusCancel,
  promptDefaultValue,
  promptPlaceholder,
  promptAllowEmpty,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  const modalOwner = useModalOverlay(onCancel);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  const isPrompt = promptDefaultValue !== undefined;
  // A prompt's typed text is kept under its title and the value it started from
  // (the group or project being renamed, the link being edited), so a dialog that
  // closed by Esc or outside click, or a reload, gives it back. Confirm or the
  // Cancel button drops it.
  const draft = useDraft(
    isPrompt ? draftKey('prompt', draftHash(`${title}\n${promptDefaultValue ?? ''}`)) : null,
    { baseline: promptDefaultValue ?? '' },
  );
  const value = draft.text;
  const setValue = draft.setText;

  // Prompt: focus + select the input so the user can type/replace immediately.
  // Otherwise focus the confirm button so Enter works and the default is obvious.
  useEffect(() => {
    const t = setTimeout(() => {
      if (isPrompt) inputRef.current?.select();
      else if (focusCancel && cancelRef.current) cancelRef.current.focus();
      else confirmRef.current?.focus();
    }, 10);
    return () => clearTimeout(t);
  }, [isPrompt, focusCancel]);

  // Submit the prompt value (rejecting empty/whitespace unless allowed); plain confirm otherwise.
  const submit = () => {
    if (isPrompt) {
      const trimmed = value.trim();
      if (!trimmed && !promptAllowEmpty) return; // empty rejected — keep the dialog open
      draft.clear();
      onConfirm(trimmed);
    } else {
      onConfirm();
    }
  };

  const sendGate = useSendAfterDictation([mic], submit, draft.key);

  return createPortal(
    <ModalOverlayOwner.Provider value={modalOwner}>
      <div
        className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={onCancel}
      >
        <div className="app-modal wn-dialog" onMouseDown={(e) => e.stopPropagation()}>
          <div className="app-modal-title">{title}</div>
          {message != null && message !== '' && (
            <div className="app-modal-message">{message}</div>
          )}
          {isPrompt && (
            <MicInput
              ref={inputRef}
              data-draft-key={draft.key ?? undefined}
              className="app-modal-input"
              value={value}
              placeholder={promptPlaceholder}
              setText={setValue}
              micRef={mic}
              target={draft.key}
              onEnter={sendGate.send}
            />
          )}
          <div className="app-modal-actions wn-dialog-foot">
            {cancelLabel && (
              // The key the keyboard starts on (focusCancel) shows a ring while focused, even when a mouse click
              // opened the dialog: a ghost button has no other look of being the default.
              <button ref={cancelRef} className="btn btn-ghost" data-default-key={focusCancel || undefined} onClick={() => { draft.clear(); onCancel(); }}>
                {cancelLabel}
              </button>
            )}
            <button
              ref={confirmRef}
              className={`btn btn-primary${danger ? ' btn-danger' : ''}`}
              {...dictationWaitProps(sendGate)}
              onClick={sendGate.send}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </ModalOverlayOwner.Provider>,
    document.body,
  );
}
