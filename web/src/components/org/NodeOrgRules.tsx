/**
 * A node's ORG rules and memory (src/core/org/org-rules.ts), in its Memory & instructions panel
 * (the CEO, a VP) or a Director's own dialog (2026-12-11, the user: each level keeps at most 20
 * rules, each 1 to 3 sentences). Two short lists; each item shows in full with who wrote it and
 * when. Add, edit and delete each save at once; a refused save keeps the words and says why (the
 * server holds every limit; the counter here only says it before the click).
 *
 * One box is open at a time (an Add or one item's Edit), and while it is, no other row can be edited
 * or deleted: a delete above an open Edit would move the box onto another item. An edit or delete
 * names the exact version it was opened on (the item's `rev`), so an item an agent changed meanwhile is
 * refused, never overwritten; the list is read again and the typed words stay, offered as a new item.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ORG_RULE_CHARS_MAX, ORG_RULE_SENTENCES_MAX, ORG_RULES_HINT_ROOM, ORG_RULES_MAX, sentenceCount, tidyRuleText, type OrgRuleItem, type OrgRuleKind } from '@open-walnut/org-tree';
import { addOrgRule, deleteOrgRule, editOrgRule, fetchOrgRules, type OrgRulesView } from '@/api/org-rules';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useConfirm } from '@/hooks/useConfirm';
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { EmptyState, UnavailableState, LoadingState } from '@/components/common/EmptyState';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import '@/styles/org-rules.css';

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Who is told a node's rules, in one sentence: told, not "follows", since a session reads them in its
 * hint (org-rules-hint.ts), which names a layer by its file when the whole would pass the room.
 */
const whoReads = (node: OrgRulesView['node']): string => (
  node.level === 'ceo' ? 'Every task\'s session, the CEO\'s own too, is told these when it starts and after each compaction.'
    : node.level === 'vp' ? 'This VP\'s session and every session of the projects it leads are told these when each starts and after each compaction.'
      : 'This Director\'s session and every session of the tasks below it are told these when each starts and after each compaction.'
);

/** What a session gets when every layer above it would not fit its room (org-rules-hint.ts `fit`). */
const ROOM = `When all the layers together pass ${ORG_RULES_HINT_ROOM.toLocaleString('en-US')} characters, rules go before memories and broader layers before narrower ones; a list that does not fit is named by its count and file.`;

const FULL = `${ORG_RULES_MAX} is the most a list keeps: fold one into another or delete one to add.`;
const ONE_BOX = 'One box is open at a time: save or cancel this one to edit, add or delete another.';

/** What a draft breaks before it is sent, measured as the server measures it; null when it is fine. */
function draftProblem(text: string): string | null {
  const t = tidyRuleText(text);
  if (!t) return null;
  if (t.length > ORG_RULE_CHARS_MAX) return `${t.length} of ${ORG_RULE_CHARS_MAX} characters: say it shorter.`;
  const n = sentenceCount(t);
  if (n > ORG_RULE_SENTENCES_MAX) return `${n} sentences: at most ${ORG_RULE_SENTENCES_MAX}.`;
  return null;
}

function Draft({ kind, initial, seed, onSave, onCancel, busy, label, onDirty }: {
  kind: OrgRuleKind; initial?: OrgRuleItem; busy: boolean; label: string;
  /** Words to start from (an edit refused because the list moved comes back as an add of the same words). */
  seed?: { text: string; source: string };
  onSave: (text: string, source: string) => void; onCancel: () => void; onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState(seed?.text ?? initial?.text ?? '');
  const [source, setSource] = useState(seed?.source ?? initial?.source ?? '');
  const countId = useId();
  const dirty = tidyRuleText(text) !== (initial?.text ?? '') || tidyRuleText(source) !== (initial?.source ?? '');
  // The panel around it closes on an outside click or Escape only while no words are held here.
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const problem = draftProblem(text);
  const n = text.trim() ? sentenceCount(tidyRuleText(text)) : 0;
  const ready = !!text.trim() && !problem && !busy;
  const area = useRef<HTMLTextAreaElement>(null);
  // An Edit opens with the caret after the words, so typing goes on from their end (autoFocus puts it at the start).
  useEffect(() => { const el = area.current; if (el) el.setSelectionRange(el.value.length, el.value.length); }, []);
  const mic = useRef<BoxMicHandle | null>(null);
  // Save (the key or Enter) waits for words still being dictated, then saves them too.
  const gate = useSendAfterDictation([mic], () => { if (ready) onSave(tidyRuleText(text), tidyRuleText(source)); }, label);
  return (
    <div className="or-draft" data-testid={`or-draft-${kind}`}>
      {/* The composer's mic inside the box, as in every box where words are written. */}
      <MicField boxRef={area} text={text} setText={setText} handleRef={mic} target={label} disabled={busy}>
        <textarea
          ref={area}
          className="app-modal-input or-box"
          rows={2}
          value={text}
          data-no-draft="document"
          aria-label={label}
          aria-describedby={countId}
          aria-invalid={problem ? true : undefined}
          // The box takes the place of the button that opened it: the keys go on in it.
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); gate.send(); } }}
          readOnly={busy}
          data-testid={`or-input-${kind}`}
        />
      </MicField>
      {kind === 'memory' && <span className="am-hint">Source (optional): a path or a link to the proof</span>}
      {kind === 'memory' && (
        <input
          className="app-modal-input or-source"
          value={source}
          aria-label="Source (optional): a path or a link to the proof"
          data-no-draft="document"
          onChange={(e) => setSource(e.target.value)}
          readOnly={busy}
          data-testid="or-source"
        />
      )}
      <div className="or-draft-foot">
        <span id={countId} className={`am-hint${problem ? ' am-error' : ''}`} data-testid={`or-count-${kind}`}>
          {problem ?? `${n} of ${ORG_RULE_SENTENCES_MAX} sentences`}
        </span>
        <span className="or-draft-keys">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={gate.send} disabled={(!ready && !gate.micBusy && !gate.waiting) || busy} aria-busy={busy || undefined} data-testid={`or-save-${kind}`} {...dictationWaitProps(gate)}>
            {busy ? 'Saving…' : `${initial ? 'Save' : 'Add'} ${kind === 'rule' ? 'rule' : 'memory'}`}
          </button>
        </span>
      </div>
      {/* While it is open the other rows' keys are off: said here, in words, not only by being off. */}
      <span className="am-hint" data-testid="or-one-box">{ONE_BOX}</span>
    </div>
  );
}

type Outcome = 'ok' | 'changed' | 'refused';


/** The one open box: an Add (`n` null, maybe with words to start from) or item n's Edit. */
type Open = { kind: OrgRuleKind; n: number | null; seed?: { text: string; source: string } } | null;

/** A refusal, said under the list it was for (under its open box, or under its rows for a delete). */
type Refusal = { kind: OrgRuleKind; text: string } | null;

function List({ view, kind, busy, run, open, setOpen, error, onDirty }: {
  view: OrgRulesView; kind: OrgRuleKind; busy: boolean;
  run: (what: 'add' | 'edit' | 'delete', kind: OrgRuleKind, call: () => Promise<OrgRulesView>) => Promise<Outcome>;
  open: Open; setOpen: (o: Open, keepError?: boolean) => void; error: Refusal; onDirty: (dirty: boolean) => void;
}) {
  const confirm = useConfirm();
  const items = kind === 'rule' ? view.rules : view.memory;
  const full = items.length >= ORG_RULES_MAX;
  const one = kind === 'rule' ? 'rule' : 'memory';
  const fullId = useId();
  // Another box open anywhere: this list's rows wait for it.
  const locked = busy || open !== null;
  const adding = open?.kind === kind && open.n === null;
  const note = error?.kind === kind ? <p className="am-note am-error" role="alert" data-testid="or-error">Not saved. {error.text}</p> : null;
  return (
    <div className="or-list" data-testid={`or-list-${kind}`}>
      <div className="or-list-head">
        <span className="or-list-name">{kind === 'rule' ? 'Rules' : 'Memory'}</span>
        <span className="am-count" data-testid={`or-n-${kind}`}>{items.length} / {ORG_RULES_MAX}</span>
      </div>
      {kind === 'memory' && <span className="am-hint">What the org learned, with its proof.</span>}
      {items.length === 0 && !adding && (
        <EmptyState size="row" title={kind === 'rule' ? 'No rules yet' : 'No memories yet'} testId={`or-empty-${kind}`} />
      )}
      {items.length > 0 && <ol className="or-items">
        {items.map((item, i) => {
          const n = i + 1;
          return (
            <li key={`${n}:${item.rev}`} className="or-item" data-testid={`or-item-${kind}-${n}`}>
              {open?.kind === kind && open.n === n ? (
                <>
                  <Draft key={open.seed ? 'seeded' : 'own'} kind={kind} initial={item} seed={open.seed} busy={busy} onDirty={onDirty} label={`Edit ${one} ${n}`}
                    onCancel={() => setOpen(null)}
                    onSave={async (text, source) => {
                      const r = await run('edit', kind, () => editOrgRule(view.node.id, kind, n, { text, ...(kind === 'memory' ? { source } : {}) }, item.rev));
                      if (r === 'ok') setOpen(null);
                      // The item changed under it: the list was read again, and the words stay, offered as a
                      // new item (never put over whatever item holds that number now).
                      if (r === 'changed') setOpen({ kind, n: null, seed: { text, source } }, true);
                    }} />
                  {note}
                </>
              ) : (
                <>
                  <span className="or-text">{item.text}</span>
                  {item.source && <span className="or-src">{item.source}</span>}
                  <span className="or-meta">
                    <span className="am-hint or-who">{[item.by, item.at ? pointInTime(item.at) : ''].filter(Boolean).join(', ')}</span>
                    <span className="or-acts">
                      <button type="button" className="btn btn-sm" disabled={locked} title={open !== null ? ONE_BOX : undefined} onClick={() => setOpen({ kind, n })} aria-label={`Edit ${one} ${n}`} data-testid={`or-edit-${kind}-${n}`}>Edit</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={locked} title={open !== null ? ONE_BOX : undefined} aria-label={`Delete ${one} ${n}`} data-testid={`or-delete-${kind}-${n}`}
                        onClick={async () => {
                          const sure = await confirm({ title: `Delete ${one} ${n}?`, message: `The ${one}: \u201c${item.text}\u201d`, confirmLabel: 'Delete', cancelLabel: 'Keep', danger: true, focusCancel: true });
                          if (sure) await run('delete', kind, () => deleteOrgRule(view.node.id, kind, n, item.rev));
                        }}>Delete</button>
                    </span>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ol>}
      {/* A delete's refusal, with no box open: under the rows it was for. */}
      {open === null && note}
      {adding ? (
        <>
          <Draft key={open?.seed ? 'seeded' : 'new'} kind={kind} busy={busy} onDirty={onDirty} seed={open?.seed} label={kind === 'rule' ? 'New rule' : 'New memory'} onCancel={() => setOpen(null)}
            onSave={async (text, source) => {
              if ((await run('add', kind, () => addOrgRule(view.node.id, kind, text, source || undefined))) === 'ok') setOpen(null);
            }} />
          {note}
        </>
      ) : (
        <>
          <button type="button" className="btn btn-sm or-add" disabled={locked || full} onClick={() => setOpen({ kind, n: null })}
            title={full ? FULL : open !== null ? ONE_BOX : undefined} aria-describedby={full ? fullId : undefined} data-testid={`or-add-${kind}`}>
            {kind === 'rule' ? 'Add a rule' : 'Add a memory'}
          </button>
          {/* A full list says so beside its Add, in words, not only by the key being off. */}
          {full && <span id={fullId} className="am-hint" data-testid={`or-full-${kind}`}>{FULL}</span>}
        </>
      )}
    </div>
  );
}

/**
 * `onDirty`: whether words typed and not saved are held in the open box.
 * `titled`: the dialog around it already says what it is, so it draws no heading of its own.
 */
export function NodeOrgRules({ nodeId, onDirty, titled }: { nodeId: string; onDirty?: (dirty: boolean) => void; titled?: boolean }) {
  const [view, setView] = useState<OrgRulesView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpenBox] = useState<Open>(null);
  // On a phone every key here is a 44 px target (buttons.css), as in the rest of the phone's layers.
  const phone = usePhoneLayout();
  // Stable across renders (the open Draft's effect depends on it), and calling the latest onDirty.
  const boxDirty = useLeanCallback((d: boolean) => { onDirty?.(d); }, [onDirty]);
  // A refusal belongs to the box it was said for: it goes with it (unless the box reopens with its words).
  const setOpen = (o: Open, keepError = false) => { setOpenBox(o); if (!keepError) setError(null); };

  useEffect(() => {
    let live = true;
    setLoadError('');
    fetchOrgRules(nodeId)
      .then((v) => { if (live) setView(v); })
      .catch((err) => { if (live) setLoadError(errText(err)); });
    return () => { live = false; };
  }, [nodeId, attempt]);

  const run = async (what: 'add' | 'edit' | 'delete', kind: OrgRuleKind, call: () => Promise<OrgRulesView>): Promise<Outcome> => {
    setBusy(true);
    setError(null);
    try {
      setView(await call());
      log.info('org-rules', `item ${what}`, { nodeId });
      return 'ok';
    } catch (err) {
      const moved = (err as { status?: number }).status === 409;
      log.warn('org-rules', `item not ${what === 'add' ? 'added' : what === 'edit' ? 'changed' : 'deleted'}`, { nodeId, error: errText(err) });
      if (!moved) {
        setError({ kind, text: errText(err) });
        return 'refused';
      }
      // Said once the list is read again, as it went: a failed read is said too, never claimed.
      const fresh = await fetchOrgRules(nodeId).catch(() => undefined);
      if (fresh) setView(fresh);
      const first = what === 'delete' ? 'That item changed since you read it, so nothing was deleted.' : 'That item changed since you opened it, so it was not overwritten.';
      const then = fresh
        ? (what === 'delete' ? 'The list above is the current one: check it.' : 'The list above is the current one; your words are kept here as a new item.')
        : (what === 'delete' ? 'The list could not be read again: close this and open it again.' : 'The list could not be read again; your words are kept here.');
      setError({ kind, text: `${first} ${then}` });
      return 'changed';
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <UnavailableState size="row" title="Could not read the ORG rules" detail={loadError} onRetry={() => setAttempt((n) => n + 1)} retryLabel="Try again" testId="or-load-error" />;
  if (!view) return <LoadingState size="row" title="Reading the ORG rules…" />;
  const lists = { view, busy, run, open, setOpen, error, onDirty: boxDirty };
  return (
    <section className={`or-rules${phone ? ' is-phone-layer' : ''}`} data-testid="org-rules">
      {!titled && <span className="am-label">ORG rules &amp; memory</span>}
      <span className="am-hint" data-testid="or-who">{whoReads(view.node)} Each rule and each memory is 1 to {ORG_RULE_SENTENCES_MAX} sentences. {ROOM}</span>
      {view.over > 0 && <p className="am-note am-error">{view.over} items are past the limit ({ORG_RULES_MAX} a list, {ORG_RULE_CHARS_MAX} characters): sessions read them cut or not at all. Shorten or delete them.</p>}
      <List kind="rule" {...lists} />
      <List kind="memory" {...lists} />
    </section>
  );
}
