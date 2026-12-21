/**
 * The prompt of one Organize action (experiment threads_organize), opened from "View prompt" on its
 * row of the menu: the action's name, the prompt in force, whether that is Walnut's default or his
 * own version (with when), and, read-only, what the server never lets this action do, whatever the
 * prompt says.
 *
 * "Edit" turns the words into a field with the composer's mic, as every box where words are written.
 * What he types or says is kept as a draft per action (useDraft), so closing the dialog, by Escape or
 * a press outside, never loses it: the dialog opens on the draft again. "Save" waits for words still
 * being dictated, then stores his version; a save the server refuses says the server's sentence
 * under the field and keeps his words. "Reset to default" is offered only for his own version and asks once.
 * An emptied field is no version of his: Save is off and one line says so, pointing at "Reset to
 * default", so his version is never removed without the question (the server reads an empty text
 * as a reset).
 *
 * The product's dialog: the family's panel over its scrim, focus inside and back to the key on close
 * (useDialogFocus), Escape and the scroll lock from useModalOverlay.
 */
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { organizeServerWords, organizeUnreached, resetOrganizePrompt, saveOrganizePrompt, type OrganizeActionRow, type OrganizePrompt } from '@/api/org-organize';
import { useConfirm } from '@/hooks/useConfirm';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { useDraft } from '@/hooks/useDraft';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { draftKey } from '@/utils/drafts';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import { MicField, type BoxMicHandle } from '../common/BoxMic';
import { ICON_CLOSE } from '../common/Icons';
import { NEVER_HEADING, NEVER_NOTE, emptyPromptWords, promptOwnerWords } from './thread-organize-model';
import { UNREACHED_WORDS } from './thread-write-failure';
import '@/styles/thread-organize.css';

export const PROMPT_NOT_SAVED_WORDS = 'Not saved. Your words are still here.';

export function ThreadOrganizePrompt({ action, onClose }: { action: OrganizeActionRow; onClose: () => void }) {
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [prompt, setPrompt] = useState<OrganizePrompt>(() => ({ text: action.prompt, default: action.default, overridden: action.overridden, ...(action.at ? { at: action.at } : {}), ...(action.by ? { by: action.by } : {}) }));
  // His unsaved words for this action: the field starts from the prompt in force, and words equal to it are no draft.
  const draft = useDraft(draftKey('organize-prompt', action.id), { baseline: prompt.text });
  // Words typed and not saved open the field again; else the prompt reads as text until Edit.
  const [editing, setEditing] = useState(() => draft.text !== prompt.text);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const phone = usePhoneLayout();
  const confirm = useConfirm();
  const label = `${action.name}: the prompt`;
  const fieldLabel = `Your version of the prompt of ${action.name}`;
  const area = useRef<HTMLTextAreaElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  const emptyId = useId();
  // An emptied field: nothing to save, and never a silent reset.
  const empty = editing && !draft.text.trim();
  useDialogFocus(panel, label);
  useModalOverlay(onClose);

  const failed = (err: unknown, what: string): string => {
    log.warn('org-threads', what, { action: action.id, error: err instanceof Error ? err.message : String(err) });
    return organizeUnreached(err) ? UNREACHED_WORDS : organizeServerWords(err) ?? PROMPT_NOT_SAVED_WORDS;
  };
  const save = async (): Promise<void> => {
    if (busy || !draft.text.trim()) return;
    setBusy(true);
    setFailure(null);
    const key = draft.key;
    const text = draft.text;
    try {
      const next = await saveOrganizePrompt(action.id, text);
      setPrompt(next);
      mic.current?.clear();
      draft.clear(key, text);
      setEditing(false);
    } catch (err) {
      setFailure(failed(err, 'organize prompt not saved'));
    } finally {
      setBusy(false);
    }
  };
  const reset = async (): Promise<void> => {
    if (busy) return;
    if (!(await confirm({ title: `Reset "${action.name}" to Walnut's default?`, message: 'Your own version of this prompt is removed.', confirmLabel: 'Reset to default', cancelLabel: 'Keep mine', focusCancel: true }))) return;
    setBusy(true);
    setFailure(null);
    try {
      setPrompt(await resetOrganizePrompt(action.id));
      mic.current?.clear();
      draft.clear();
      setEditing(false);
    } catch (err) {
      setFailure(failed(err, 'organize prompt not reset'));
    } finally {
      setBusy(false);
    }
  };
  // Save waits for words still being dictated, then saves them too.
  const gate = useSendAfterDictation([mic], () => { void save(); }, draft.key);
  const discard = (): void => { mic.current?.clear(); draft.clear(); setFailure(null); setEditing(false); };
  const stop = (e: { stopPropagation: () => void }): void => e.stopPropagation();
  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={(e) => { e.stopPropagation(); onClose(); }} onPointerDown={stop} onClick={stop} onKeyDown={keepKeysInside}>
      <div ref={setPanel} className="app-modal wn-dialog org-organize-prompt" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} data-testid="thread-organize-prompt" data-action={action.id} data-editing={editing ? 'true' : undefined} onMouseDown={stop}>
        {/* The header rule (HeaderFit.tsx): its one control is the fixed close key, so the attributes
            alone. The name tells one action's prompt from another's, so it wraps and is never cut. */}
        <div className="wn-dialog-head" data-fit-header="" data-fit-top="">
          <div className="app-modal-title wn-title" data-fit-title="" data-testid="thread-organize-prompt-name">{action.name}</div>
          <button type="button" className="btn btn-icon wn-dialog-close" aria-label="Close" data-testid="thread-organize-prompt-close" onClick={onClose}>{ICON_CLOSE}</button>
        </div>
        <p className="org-organize-prompt-owner" data-testid="thread-organize-prompt-owner" data-own={prompt.overridden ? 'true' : 'false'}>
          The prompt Walnut gives the model for this action. {promptOwnerWords(prompt, (at) => pointInTime(at, { now: Date.now() }))}
        </p>
        {editing ? (
          <MicField boxRef={area} text={draft.text} setText={draft.setText} handleRef={mic} target={draft.key} disabled={busy}>
            <textarea
              ref={area}
              className="app-modal-input org-organize-prompt-field"
              rows={10}
              value={draft.text}
              data-draft-key={draft.key ?? undefined}
              aria-label={fieldLabel}
              aria-invalid={failure ? true : undefined}
              aria-describedby={empty ? emptyId : undefined}
              readOnly={busy}
              data-testid="thread-organize-prompt-field"
              onChange={(e) => { draft.setText(e.target.value); if (failure) setFailure(null); }}
            />
          </MicField>
        ) : (
          <pre className="org-organize-prompt-text" tabIndex={0} aria-label="The prompt in force" data-testid="thread-organize-prompt-text">{prompt.text}</pre>
        )}
        {failure && <p className="org-thread-error org-organize-prompt-failed" role="alert" data-testid="thread-organize-prompt-failed">{failure}</p>}
        {/* The field's own note (why Save is off), which the field names as its description: a line about a field that is drawn, not a place with nothing to show. */}
        {empty && !failure && <p className="org-organize-prompt-field-note" id={emptyId} data-testid="thread-organize-prompt-empty">{emptyPromptWords(prompt.overridden)}</p>}
        <section className="org-organize-never" aria-label={NEVER_HEADING} data-testid="thread-organize-never">
          <h4 className="org-organize-never-head">{NEVER_HEADING}</h4>
          <ul className="org-organize-never-list">
            {action.never.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <p className="org-organize-never-note">{NEVER_NOTE}</p>
        </section>
        <div className="app-modal-actions wn-dialog-foot">
          {/* His own version can go back to the default from the field too: the one way an emptied field points at. */}
          {prompt.overridden && <button type="button" className="btn" disabled={busy} data-testid="thread-organize-prompt-reset" onClick={() => void reset()}>Reset to default</button>}
          {editing ? (<>
            <button type="button" className="btn btn-ghost" disabled={busy} data-testid="thread-organize-prompt-cancel" onClick={discard}>Discard changes</button>
            <button type="button" className="btn btn-primary" disabled={busy || empty} aria-busy={busy || undefined} data-testid="thread-organize-prompt-save" onClick={gate.send}>Save</button>
          </>) : (
            <button type="button" className="btn" disabled={busy} data-testid="thread-organize-prompt-edit" onClick={() => setEditing(true)}>Edit</button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
