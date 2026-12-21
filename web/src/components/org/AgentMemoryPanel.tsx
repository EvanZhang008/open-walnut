/**
 * "Memory & instructions" for Main, a lead or a VP, opened from the session header's ⋮
 * (2026-10-26: the user sees and edits what each org agent remembers and is told).
 *
 *  - Core instructions: the user's own (Task.org_instructions), edited here as on the org chart,
 *    else Walnut's default for the role (org/core-instructions.ts), which the box opens on. They
 *    ride the agent's session prompt, so it reads an edit with its next message
 *    (src/core/sessions/instruction-notice.ts); nothing is woken for it. Saved unchanged, emptied,
 *    or restored, the role follows the default again.
 *  - Its own MEMORY.md: the overview of its work the agent writes for itself (artifacts/nodes/<id>/MEMORY.md),
 *    its size against the limit (a file past it says so in one line, the words the agent's own tools say:
 *    agent-memory-room.ts overShort). Folded and read-only: the agent owns it.
 *  - Its duties (NodeDuties.tsx): one switch per registry entry, saved at once.
 *  - Main also reads Walnut's memory (MEMORY.md / USER.md), edited on the Memory page, which keeps
 *    the one editor with its write lock.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import type { Task } from '@open-walnut/core';
import { createAgentMemoryRoom } from '@open-walnut/agent-memory-room';
import { ORG_INSTRUCTIONS_MAX, defaultOrgInstructions, isDefaultOrgInstructions, orgDisplayTitle, orgInstructionsShown } from '@open-walnut/org-tree';
import { editOrgNode } from '@/api/org';
import { fetchTask } from '@/api/tasks';
import { fetchAgentMemory, type AgentMemory } from '@/api/agent-memory';
import { fetchGlobalMemory, fetchUserMemory } from '@/api/memory';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { log } from '@/utils/log';
import { instructionsSource } from './instructions-source';
import { NodeDuties } from './NodeDuties';
import { NodeOrgRules } from './NodeOrgRules';
import { Fold, ReadingArea, ScrollBody, kChars } from './MemoryFold';
import { useConfirm } from '@/hooks/useConfirm';
import { useScrollEdges } from '@/hooks/useScrollEdges';
import { useExperimental } from '@/hooks/useExperimental';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import '@/styles/agent-memory.css';
import { ICON_CLOSE } from '../common/Icons';
import '@/styles/header-fit.css';

/** Org agents have instructions and a memory of their own; other tasks have neither. */
export function hasMemoryAndInstructions(task: Pick<Task, 'org_role'> | null | undefined): boolean {
  return task?.org_role === 'main' || task?.org_role === 'lead';
}

const ROOM = createAgentMemoryRoom();

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; message: string };
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `reading`: its words in the shared reading box (a Director's panel, behind its flag); else the panel's own look. */
function OwnMemory({ load, open, reading }: { load: Load<AgentMemory>; open?: boolean; reading?: boolean }) {
  if (load.state === 'loading') return <LoadingState size="row" title="Reading its memory…" />;
  if (load.state === 'error') return <UnavailableState size="row" title="Could not read its memory" detail={load.message} />;
  const { memory, chars, limit, own_chars: own = chars, kept_chars: kept = 0 } = load.value;
  const over = chars > limit;
  return (
    <Fold testId="am-own-memory" open={open} summary={<>Its own MEMORY.md <span className="am-count">· {kChars(chars)} of {kChars(limit)}</span></>}>
      {over && (
        // Over only by the lines Walnut keeps, entries still land: said quietly, not as an error.
        <p className={ROOM.fits(own, kept) ? 'am-hint' : 'am-hint am-error'} data-testid="am-own-memory-over">{ROOM.overShort(own, kept)}</p>
      )}
      {memory?.refused && !over && (
        <p className="am-hint am-error">Its last write was refused: {kChars(memory.refused.chars)} characters is over the limit.</p>
      )}
      {memory?.text.trim()
        ? reading
          ? <ReadingArea text={memory.text} testId="am-own-memory-text" label="Its own MEMORY.md" />
          : <pre className="am-text" data-testid="am-own-memory-text">{memory.text}</pre>
        : <p className="am-hint">Empty: it has written nothing yet.</p>}
      <p className="am-hint">It writes this itself; read-only here.</p>
    </Fold>
  );
}

const WALNUT_DOCS = [
  { path: 'MEMORY.md', id: 'memory', read: fetchGlobalMemory },
  { path: 'USER.md', id: 'user', read: fetchUserMemory },
] as const;

/** `held`: words typed and not saved, which leaving for the Memory page would drop. */
function WalnutMemory({ onOpen, held }: { onOpen: (path: string) => void; held: boolean }) {
  const [docs, setDocs] = useState<Record<string, Load<string>>>({});
  useEffect(() => {
    let live = true;
    for (const doc of WALNUT_DOCS) {
      doc.read()
        .then((d) => { if (live) setDocs((prev) => ({ ...prev, [doc.path]: { state: 'ready', value: d.content } })); })
        .catch((err) => { if (live) setDocs((prev) => ({ ...prev, [doc.path]: { state: 'error', message: errText(err) } })); });
    }
    return () => { live = false; };
  }, []);
  return (
    <Fold testId="am-walnut-memory" summary="Walnut memory (MEMORY.md / USER.md)">
      {WALNUT_DOCS.map((doc) => {
        const load = docs[doc.path] ?? { state: 'loading' };
        return (
          <div key={doc.path} className="am-doc">
            <div className="am-doc-head">
              <span>{doc.path}</span>
              <button
                type="button"
                className="btn btn-link btn-sm"
                onClick={() => onOpen(doc.path)}
                disabled={held}
                title={held ? 'Save or cancel the instructions first' : undefined}
                data-testid={`am-edit-${doc.id}`}
              >Edit in Memory</button>
            </div>
            {load.state === 'loading' && <LoadingState size="row" title="Reading this file…" />}
            {load.state === 'error' && <UnavailableState size="row" title="Could not read this file" detail={load.message} />}
            {load.state === 'ready' && (load.value.trim() ? <pre className="am-text">{load.value}</pre> : <EmptyState size="row" title="This file is empty" />)}
          </div>
        );
      })}
    </Fold>
  );
}

/**
 * A Director's panel (experiment session_context_layers): it has no core instructions or duties of its
 * own, so the panel is its own MEMORY.md, open and read-only, in the shared reading box (keys and touch
 * scroll it), closed by its X (or Escape). Its head stays outside the scrolling body (ScrollBody); on a
 * phone it is a phone layer, so its controls take the 44 px targets. Its ORG rules and memory stay on
 * their own row of its menu (OrgRulesDialog.tsx).
 */
function DirectorMemoryPanel({ task, onClose, opener }: { task: Task; onClose: () => void; opener?: () => HTMLElement | null }) {
  const [own, setOwn] = useState<Load<AgentMemory>>({ state: 'loading' });
  const name = orgDisplayTitle(task);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const phone = usePhoneLayout();
  useModalOverlay(onClose);
  // Focus moves in, Tab stays inside (its fold's summary and reading box too), and goes back to the
  // menu's button on close (its row went with its menu).
  useDialogFocus(panel, `Memory: ${name}`, opener);
  useEffect(() => {
    let live = true;
    fetchAgentMemory(task.id)
      .then((value) => { if (live) setOwn({ state: 'ready', value }); })
      .catch((err) => { if (live) setOwn({ state: 'error', message: errText(err) }); });
    return () => { live = false; };
  }, [task.id]);
  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={onClose}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={keepKeysInside}>
      <div className="app-modal am-modal am-split wn-dialog" role="dialog" aria-modal="true" aria-label={`Memory: ${name}`}
        data-testid="agent-memory-panel" data-director="true" tabIndex={-1} ref={setPanel} onMouseDown={(e) => e.stopPropagation()}>
        <div className="am-head wn-dialog-head" data-fit-header="" data-fit-top="" data-testid="am-head">
          <div className="am-head-text">
            <div className="app-modal-title" data-fit-title="">Memory &amp; instructions</div>
            <div className="am-sub">{name} · Director</div>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={onClose} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        <ScrollBody testId="am-body">
          <p className="am-hint am-director-hint">A Director has no core instructions of its own. Its MEMORY.md below is what it keeps for itself; its session reads it again after each compaction.</p>
          <OwnMemory load={own} open reading />
        </ScrollBody>
      </div>
    </div>,
    document.body,
  );
}

/** `opener`: the menu's button that opened it, where the focus goes back once its menu row is gone. */
export function AgentMemoryPanel({ task, onClose, opener }: { task: Task; onClose: () => void; opener?: () => HTMLElement | null }) {
  if (!hasMemoryAndInstructions(task)) return <DirectorMemoryPanel task={task} onClose={onClose} opener={opener} />;
  return <OrgAgentMemoryPanel task={task} onClose={onClose} />;
}

function OrgAgentMemoryPanel({ task, onClose }: { task: Task; onClose: () => void }) {
  const phone = usePhoneLayout();
  const navigate = useNavigate();
  const isMain = task.org_role === 'main';
  const rulesOn = useExperimental('org_rules_panel');
  const [rulesHeld, setRulesHeld] = useState(false);
  const confirm = useConfirm();
  const role = isMain ? 'main' : 'lead';
  const fallback = defaultOrgInstructions(role);
  // An empty box is the default. The box opens on what the agent reads now: the user's own words,
  // else Walnut's default (followed by an agent's lines, so a fix to one of them keeps the default).
  const reads = (words: string) => (words.trim() ? words.trim() : fallback);
  const [saved, setSaved] = useState(orgInstructionsShown(role, task.org_instructions));
  // The stored words' stamp: who wrote them (the user or an agent) and when.
  const [stored, setStored] = useState(task.org_instructions);
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [own, setOwn] = useState<Load<AgentMemory>>({ state: 'loading' });
  const name = orgDisplayTitle(task);
  // The pinned head and footer fade the rows on the side that has more to scroll.
  const [scrollBox, edges] = useScrollEdges();
  const followsDefault = !text.trim() || isDefaultOrgInstructions(role, text);
  // Following the default before and after (a respaced copy of it, say) is no change.
  const dirty = !(followsDefault && isDefaultOrgInstructions(role, saved)) && reads(text) !== saved;
  // The X and Cancel ask before they drop words typed in an ORG rule's box (the instructions' Cancel is the discard itself).
  const closeAsked = async () => {
    const lost = dirty ? 'The open ORG rules box and the Core instructions hold words that are not saved.' : 'The open ORG rules box holds words that are not saved.';
    if (rulesHeld && !(await confirm({ title: 'Discard the unsaved words?', message: lost, confirmLabel: 'Discard', cancelLabel: 'Keep', danger: true, focusCancel: true }))) return;
    onClose();
  };
  // Escape mid-save waits for the answer, and never drops typed words (Cancel does that).
  useModalOverlay(() => { if (!busy && !dirty && !rulesHeld) onClose(); });

  // The row it was opened from may be a list copy: read the stored words before any typing, and
  // never offer the box over words it could not read (a save would replace them unseen).
  const [fresh, setFresh] = useState(false);
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  useEffect(() => {
    let live = true;
    setReadError('');
    fetchTask(task.id).then((t) => {
      if (!live) return;
      const words = orgInstructionsShown(role, t.org_instructions);
      setStored(t.org_instructions);
      setSaved(words);
      setText(words);
      setFresh(true);
    }).catch((err) => {
      if (!live) return;
      log.warn('agent-memory', 'stored instructions not read', { taskId: task.id, error: errText(err) });
      setReadError(errText(err));
    });
    return () => { live = false; };
  }, [task.id, attempt]);
  // The box opens read-only until the stored words are in; then it takes the focus.
  useEffect(() => { if (fresh) area.current?.focus(); }, [fresh]);

  useEffect(() => {
    let live = true;
    fetchAgentMemory(task.id)
      .then((value) => { if (live) setOwn({ state: 'ready', value }); })
      .catch((err) => { if (live) setOwn({ state: 'error', message: errText(err) }); });
    return () => { live = false; };
  }, [task.id]);

  const saveNow = async () => {
    if (!dirty || busy || !fresh) return;
    setBusy(true);
    setNote(null);
    try {
      // Words equal to the default are stored as none (the server says so too): the role keeps following it.
      const t = await editOrgNode(task.id, { instructions: followsDefault ? '' : text.trim() });
      log.info('agent-memory', 'org instructions saved', { taskId: t.id, role: task.org_role, chars: text.trim().length, followsDefault });
      setSaved(reads(text));
      setStored(t.org_instructions);
      if (!text.trim()) setText(fallback);
      setNote({ ok: true, text: 'Saved. It reads them with its next message.' });
    } catch (err) {
      log.warn('agent-memory', 'org instructions not saved', { taskId: task.id, error: errText(err) });
      setNote({ ok: false, text: `Not saved. ${typeof (err as { status?: unknown }).status === 'number' ? errText(err) : 'Try again.'}` });
    } finally {
      setBusy(false);
    }
  };
  // Save (the button, or Cmd/Ctrl+Enter) waits for words still being dictated, then saves them too.
  const gate = useSendAfterDictation([mic], () => void saveNow(), task.id);
  const openMemory = (path: string) => {
    onClose();
    navigate(`/memory?path=${encodeURIComponent(path)}`);
  };

  return createPortal(
    <div
      className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`}
      // A click outside closes it, unless that would drop unsaved words.
      onMouseDown={() => { if (!busy && !dirty && !rulesHeld) onClose(); }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      // Typing here must not reach the panel's shortcuts; Escape still reaches useModalOverlay.
      onKeyDown={keepKeysInside}
    >
      <div
        className="app-modal am-modal wn-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Memory and instructions: ${name}`}
        data-testid="agent-memory-panel"
        ref={scrollBox}
        data-more-above={edges.above || undefined}
        data-more-below={edges.below || undefined}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Whose panel it is stays in the pinned head: a long list scrolls the rest away. */}
        <div className="am-head wn-dialog-head" data-fit-header="" data-fit-top="" data-testid="am-head">
          <div className="am-head-text">
            <div className="app-modal-title" data-fit-title="">Memory &amp; instructions</div>
            <div className="am-sub">{name}</div>
          </div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={() => void closeAsked()} disabled={busy} aria-label="Close">{ICON_CLOSE}</button>
        </div>

        <label className="am-field">
          <span className="am-label">Core instructions {fresh && <em className="am-source" data-testid="am-instructions-source">{instructionsSource({ followsDefault, edited: reads(text) !== saved, stored })}</em>}</span>
          <span className="am-hint">What {isMain ? 'the CEO' : 'this VP'} is told in every session: Walnut's default until you write your own. It reads an edit with its next message.</span>
          {/* The composer's mic inside the box, as in every box where words are written. */}
          <MicField boxRef={area} text={text} setText={(t) => { setText(t); setNote(null); }} handleRef={mic} target={task.id} disabled={busy || !fresh}>
            <textarea
              className="app-modal-input am-instructions"
              data-no-draft="document"
              value={text}
              onChange={(e) => { setText(e.target.value); setNote(null); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); gate.send(); }
              }}
              maxLength={ORG_INSTRUCTIONS_MAX}
              rows={6}
              // Read only, never disabled, while saving: WebKit blurs a disabled focused box.
              readOnly={busy || !fresh}
              ref={area}
              data-testid="am-instructions"
            />
          </MicField>
          <span className="am-count am-right" aria-hidden="true">{text.length} / {ORG_INSTRUCTIONS_MAX}</span>
        </label>
        {fresh && !text.trim() && <p className="am-note" data-testid="am-default-hint">Empty: Walnut's default applies.</p>}
        {fresh && !followsDefault && (
          <button type="button" className="btn btn-link btn-sm am-restore" disabled={busy} onClick={() => { mic.current?.clear(); setText(fallback); setNote(null); area.current?.focus(); }} data-testid="am-restore-default">
            Restore Walnut's default
          </button>
        )}
        {readError && (
          <UnavailableState size="row" title="Could not read the stored instructions" detail={readError} testId="am-read-error"
            onRetry={() => setAttempt((n) => n + 1)} retryLabel="Try again" />
        )}
        {note && <p className={`am-note${note.ok ? '' : ' am-error'}`} role={note.ok ? 'status' : 'alert'} data-testid="am-note">{note.text}</p>}

        {rulesOn && <NodeOrgRules nodeId={task.id} onDirty={setRulesHeld} />}
        <NodeDuties task={task} />
        <OwnMemory load={own} />
        {isMain && <WalnutMemory onOpen={openMemory} held={dirty || rulesHeld} />}

        <div className="app-modal-actions wn-dialog-foot">
          <button type="button" className="btn btn-ghost" onClick={() => void closeAsked()} disabled={busy}>{dirty || rulesHeld ? 'Cancel' : 'Close'}</button>
          <button aria-busy={busy ? true : undefined} type="button" className="btn btn-primary" onClick={gate.send} disabled={(!dirty && !gate.micBusy && !gate.waiting) || busy || !fresh} data-testid="am-save" {...dictationWaitProps(gate)}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
