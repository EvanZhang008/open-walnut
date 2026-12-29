/**
 * The saved messages (Save for later) above a session's composer. Collapsed it is one line: a count
 * on a little stack (two edges peek behind the line when there are more), "Saved not sent" and the
 * first message; opened it lists every one in full, each sent, edited or deleted on its own, and
 * Send all. Nothing here ever sends by itself. The stacked card design was chosen on 2026-12-02:
 * it takes little space while collapsed and makes it clear that it expands to show more.
 */
import { useEffect, useRef, useState } from 'react';
import { isBoolean, usePageViewOf } from '@/utils/view-memory';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { NoticeClose } from '@/components/common/NoticeClose';
import { DisclosureChevron } from '@/components/controls/Disclosure';
import { useDraft } from '@/hooks/useDraft';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic';
import { draftKey } from '@/utils/drafts';
import type { SavedMessage } from '@/api/saved-messages';
import type { SavedMessagesApi } from '@/hooks/useSavedMessages';
import '@/styles/saved-strip.css';

const ARROW = (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>
);
const PENCIL = (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 2.5l2.5 2.5L6 12.5H3.5V10z" /></svg>
);
const XMARK = (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
);

interface Props {
  sessionId: string;
  saved: SavedMessagesApi;
}

export function SavedStrip({ sessionId, saved }: Props) {
  const { items, deleted } = saved;
  const [expanded, setExpanded] = usePageViewOf<boolean>('session', 'savedExpanded', sessionId, false, isBoolean);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmList, setConfirmList] = useState<SavedMessage[] | null>(null);
  const [busy, setBusy] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const hideRef = useRef<HTMLButtonElement>(null);

  // The one being edited went away (sent or deleted on another device): the edit ends.
  useEffect(() => { if (editingId && !items.some((m) => m.id === editingId)) setEditingId(null); }, [items, editingId]);

  if (items.length === 0 && deleted.length === 0) return null;
  const n = items.length;
  const lastDeleted = deleted[deleted.length - 1];
  const editing = editingId !== null;

  const open = () => { setExpanded(true); requestAnimationFrame(() => hideRef.current?.focus()); };
  const close = () => { if (editing) return; setExpanded(false); requestAnimationFrame(() => rowRef.current?.focus()); };
  const sendList = async (list: SavedMessage[]) => {
    setBusy(true);
    try { await saved.send(list); } finally { setBusy(false); }
  };
  const startEdit = (m: SavedMessage) => { setEditingId(m.id); };

  const notice = saved.notice && (
    <div className="saved-strip-notice" role="status">
      <span>{saved.notice}</span>
      <NoticeClose onClose={saved.clearNotice} testId="saved-notice-close" />
    </div>
  );

  if (!expanded) {
    return (
      <div className="saved-strip-wrap" data-testid="saved-strip">
        {notice}
        {n > 1 && <div className="saved-strip-edges" data-n={Math.min(n - 1, 2)} aria-hidden="true"><i /><i /></div>}
        {/* The opener and Undo sit side by side: a key never sits inside another. */}
        <div className="saved-strip wn-glass-frost saved-strip-compact">
          {n > 0 ? (
            <div
              ref={rowRef}
              className="saved-strip-open"
              role="button"
              tabIndex={0}
              aria-expanded={false}
              aria-label={`${n} saved, not sent. Show all`}
              title={items[0]?.text ?? ''}
              data-testid="saved-strip-row"
              onClick={open}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
            >
              <span className="badge badge-accent badge-count saved-strip-count" data-testid="saved-count">{n}</span>
              <b className="saved-strip-label">Saved</b>
              <span className="saved-strip-state">not sent</span>
              <span className="saved-strip-sep" aria-hidden="true" />
              {lastDeleted
                ? <span className="saved-strip-first is-muted">Deleted “{lastDeleted.item.text}”</span>
                : <span className="saved-strip-first" data-testid="saved-first">{items[0]?.text ?? ''}</span>}
              <span className="saved-strip-show">Show all <DisclosureChevron className="saved-strip-chev is-up" /></span>
            </div>
          ) : (
            <span className="saved-strip-first is-muted saved-strip-gone">Deleted “{lastDeleted?.item.text ?? ''}”</span>
          )}
          {lastDeleted && <button type="button" className="btn btn-sm" onClick={() => void saved.undo(lastDeleted)}>Undo</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="saved-strip-wrap" data-testid="saved-strip">
      {notice}
      <div className="saved-strip wn-glass-frost is-open" data-editing={editing ? '' : undefined}>
        <div className="saved-strip-head">
          <span className="badge badge-accent badge-count saved-strip-count" data-testid="saved-count">{n}</span>
          <b className="saved-strip-label">Saved</b>
          <span className="saved-strip-state">not sent</span>
          <span className="saved-strip-spacer" />
          {n >= 2 && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="saved-send-all"
              disabled={editing || busy}
              title={editing ? 'Save or cancel your edit first' : 'Send all, in this order'}
              onClick={() => setConfirmList(items.map((m) => ({ ...m })))}
            >Send all {n}</button>
          )}
          <button ref={hideRef} type="button" className="btn btn-sm btn-ghost saved-strip-hide" aria-expanded={true} disabled={editing}
            title={editing ? 'Save or cancel your edit first' : 'Collapse to one line'} onClick={close}>
            Hide <DisclosureChevron open className="saved-strip-chev" />
          </button>
        </div>
        <ol className="saved-strip-rows" data-testid="saved-rows">
          {deleted.map((d) => (
            <li key={`del-${d.item.id}-${d.at}`} className="saved-strip-row is-deleted">
              <span className="saved-strip-text">Deleted “{d.item.text}”</span>
              <button type="button" className="btn btn-sm" onClick={() => void saved.undo(d)}>Undo</button>
            </li>
          ))}
          {items.map((m, i) => m.id === editingId ? (
            <SavedEditRow key={m.id} sessionId={sessionId} item={m} saved={saved} onDone={() => setEditingId(null)} />
          ) : (
            <li key={m.id} className="saved-strip-row" data-testid="saved-row">
              <span className="saved-strip-n">{i + 1}</span>
              <span className="saved-strip-text">
                {m.text}
                {m.images?.length ? <span className="badge saved-strip-pics"><span>{m.images.length === 1 ? '1 picture' : `${m.images.length} pictures`}</span></span> : null}
                {m.sending ? <span className="saved-strip-sending">Sending…</span> : null}
              </span>
              <span className="saved-strip-tools">
                <button type="button" className="btn btn-sm btn-icon saved-strip-send" title="Send this one" aria-label="Send this one"
                  disabled={editing || busy || !!m.sending} onClick={() => void sendList([m])}>{ARROW}</button>
                <button type="button" className="btn btn-sm btn-icon" title="Edit" aria-label="Edit"
                  disabled={editing || !!m.sending} onClick={() => startEdit(m)}>{PENCIL}</button>
                <button type="button" className="btn btn-sm btn-icon" title="Delete" aria-label="Delete"
                  disabled={editing || !!m.sending} onClick={() => void saved.remove(m)}>{XMARK}</button>
              </span>
            </li>
          ))}
        </ol>
      </div>
      {confirmList && (
        <ConfirmDialog
          title={`Send these ${confirmList.length}?`}
          message={(
            <ol className="saved-strip-confirm" data-testid="saved-confirm-list">
              {confirmList.map((m) => <li key={m.id}>{m.text}{m.images?.length ? ` (${m.images.length} picture${m.images.length > 1 ? 's' : ''})` : ''}</li>)}
            </ol>
          )}
          confirmLabel={`Send all ${confirmList.length}`}
          cancelLabel="Cancel"
          focusCancel
          onConfirm={() => { const list = confirmList; setConfirmList(null); void sendList(list); }}
          onCancel={() => setConfirmList(null)}
        />
      )}
    </div>
  );
}

/** One saved message edited in place. Its unsent words are a draft (they survive a reload or a
 *  switch away); Save changes writes them on the version shown, Cancel or Esc drops them. */
function SavedEditRow({ sessionId, item, saved, onDone }: { sessionId: string; item: SavedMessage; saved: SavedMessagesApi; onDone: () => void }) {
  const draft = useDraft(draftKey('saved-edit', sessionId, item.id), { baseline: item.text });
  const ref = useRef<HTMLTextAreaElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  // The version this edit started from: when another device changes it meanwhile, its words show
  // here, and Save writes these words over them only on a second, informed press.
  const [base, setBase] = useState(item.version);
  const newer = item.version !== base;
  useEffect(() => { ref.current?.focus(); }, []);
  const cancel = () => { draft.clear(); onDone(); };
  const save = async () => {
    const key = draft.key;
    if (await saved.edit(item, draft.text)) { mic.current?.clear(); draft.clear(key); onDone(); }
  };
  // Save waits for words still being dictated, as a send does.
  const gate = useSendAfterDictation([mic], () => { void save(); }, draft.key);
  return (
    <li className="saved-strip-row is-editing">
      <MicField boxRef={ref} text={draft.text} setText={draft.setText} handleRef={mic} target={draft.key} fieldClassName="saved-strip-edit-field">
        <textarea ref={ref} className="saved-strip-edit" value={draft.text} aria-label="Edit saved message"
          data-draft-key={draft.key ?? undefined}
          onChange={(e) => draft.setText(e.target.value)}
          onKeyDown={(e) => {
            // Esc while an input method is composing only closes its candidates.
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); cancel(); }
          }} />
      </MicField>
      <div className="saved-strip-edit-actions">
        {newer && (
          <>
            <span className="saved-strip-newer" title={item.text}>Changed on another device to “{item.text}”</span>
            <button type="button" className="btn btn-sm" onClick={() => { draft.setText(item.text); setBase(item.version); }}>Use that</button>
          </>
        )}
        <button type="button" className="btn btn-sm btn-ghost" onClick={cancel}>Cancel</button>
        <button type="button" className="btn btn-sm btn-primary" disabled={!draft.text.trim() && !item.images?.length}
          onClick={() => { if (newer) setBase(item.version); gate.send(); }}>{newer ? 'Save mine' : 'Save changes'}</button>
      </div>
    </li>
  );
}
