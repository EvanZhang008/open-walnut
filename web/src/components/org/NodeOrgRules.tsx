/**
 * A node's ORG rules and memory (src/core/org/org-rules.ts), in its Memory & instructions panel
 * (the CEO, a VP) or a Director's own dialog (2026-12-11, the user: each level keeps at most 20
 * rules, each 1 to 3 sentences). Two short lists; each item shows in full with who wrote it and
 * when. Add, edit and delete each save at once; a refused save keeps the words and says why (the
 * server holds every limit; the counter here only says it before the click).
 *
 * One box is open at a time (an Add or one item's Edit), and while it is, no other row can be edited
 * or deleted: a delete above an open Edit would move the box onto another item. An edit or delete
 * names the words it was opened on (`was`), so a list an agent changed meanwhile is refused, not overwritten.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ORG_RULE_CHARS_MAX, ORG_RULE_SENTENCES_MAX, ORG_RULES_MAX, sentenceCount, tidyRuleText, type OrgRuleItem, type OrgRuleKind } from '@open-walnut/org-tree';
import { addOrgRule, deleteOrgRule, editOrgRule, fetchOrgRules, type OrgRulesView } from '@/api/org-rules';
import { UnavailableState, LoadingState } from '@/components/common/EmptyState';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import '@/styles/org-rules.css';

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Who reads a node's lists, said with its name. */
const whoReads = (node: OrgRulesView['node']): string => (
  node.level === 'ceo' ? 'every session'
    : node.level === 'vp' ? `every session of the projects ${node.name} leads, and ${node.name}`
      : `${node.name} and every task below it`
);

/** What a draft breaks before it is sent, measured as the server measures it; null when it is fine. */
function draftProblem(text: string): string | null {
  const t = tidyRuleText(text);
  if (!t) return null;
  if (t.length > ORG_RULE_CHARS_MAX) return `${t.length} of ${ORG_RULE_CHARS_MAX} characters: say it shorter.`;
  const n = sentenceCount(t);
  if (n > ORG_RULE_SENTENCES_MAX) return `${n} sentences: at most ${ORG_RULE_SENTENCES_MAX}.`;
  return null;
}

function Draft({ kind, initial, onSave, onCancel, busy, label, onDirty }: {
  kind: OrgRuleKind; initial?: OrgRuleItem; busy: boolean; label: string;
  onSave: (text: string, source: string) => void; onCancel: () => void; onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState(initial?.text ?? '');
  const [source, setSource] = useState(initial?.source ?? '');
  const countId = useId();
  const dirty = tidyRuleText(text) !== (initial?.text ?? '') || tidyRuleText(source) !== (initial?.source ?? '');
  // The panel around it closes on an outside click or Escape only while no words are held here.
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const problem = draftProblem(text);
  const n = text.trim() ? sentenceCount(tidyRuleText(text)) : 0;
  const ready = !!text.trim() && !problem && !busy;
  const send = () => { if (ready) onSave(tidyRuleText(text), tidyRuleText(source)); };
  return (
    <div className="or-draft" data-testid={`or-draft-${kind}`}>
      <textarea
        className="app-modal-input or-box"
        rows={2}
        value={text}
        data-no-draft="document"
        aria-label={label}
        aria-describedby={countId}
        // The box takes the place of the button that opened it: the keys go on in it.
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
        readOnly={busy}
        data-testid={`or-input-${kind}`}
      />
      {kind === 'memory' && <span className="am-hint">Source: a path or a link to the proof</span>}
      {kind === 'memory' && (
        <input
          className="app-modal-input or-source"
          value={source}
          aria-label="Source: a path or a link to the proof"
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
          <button type="button" className="btn btn-primary btn-sm" onClick={send} disabled={!ready} data-testid={`or-save-${kind}`}>
            {initial ? 'Save' : 'Add'}
          </button>
        </span>
      </div>
    </div>
  );
}

/** The one open box: an Add (`n` null) or item n's Edit; or a delete waiting for its second click. */
type Open = { kind: OrgRuleKind; n: number | null } | null;

function List({ view, kind, busy, run, open, setOpen, confirm, setConfirm, onDirty }: {
  view: OrgRulesView; kind: OrgRuleKind; busy: boolean;
  run: (what: string, call: () => Promise<OrgRulesView>) => Promise<boolean>;
  open: Open; setOpen: (o: Open) => void; confirm: Open; setConfirm: (o: Open) => void; onDirty: (dirty: boolean) => void;
}) {
  const items = kind === 'rule' ? view.rules : view.memory;
  const full = items.length >= ORG_RULES_MAX;
  const title = kind === 'rule' ? 'Rules' : 'Memory';
  const one = kind === 'rule' ? 'rule' : 'memory';
  // Another box open anywhere: this list's rows wait for it.
  const locked = busy || open !== null;
  const adding = open?.kind === kind && open.n === null;
  return (
    <div className="or-list" data-testid={`or-list-${kind}`}>
      <div className="or-list-head">
        <span className="or-list-name">{title}</span>
        <span className="am-count" data-testid={`or-n-${kind}`}>{items.length} / {ORG_RULES_MAX}</span>
      </div>
      {items.length === 0 && !adding && (
        <p className="am-hint">{kind === 'rule' ? 'No rules yet.' : 'Nothing learned yet.'}</p>
      )}
      <ol className="or-items">
        {items.map((item, i) => {
          const n = i + 1;
          const asking = confirm?.kind === kind && confirm.n === n;
          return (
            <li key={`${n}:${item.text}`} className="or-item" data-testid={`or-item-${kind}-${n}`}>
              {open?.kind === kind && open.n === n ? (
                <Draft kind={kind} initial={item} busy={busy} onDirty={onDirty} label={`Edit ${one} ${n}`}
                  onCancel={() => setOpen(null)}
                  onSave={async (text, source) => {
                    const ok = await run('edit', () => editOrgRule(view.node.id, kind, n, { text, ...(kind === 'memory' ? { source } : {}) }, item.text));
                    if (ok) setOpen(null);
                  }} />
              ) : (
                <>
                  <span className="or-text">{item.text}</span>
                  {item.source && <span className="or-src" title={item.source}>{item.source}</span>}
                  <span className="or-meta">
                    <span className="am-hint">{[item.by, item.at ? pointInTime(item.at) : ''].filter(Boolean).join(', ')}</span>
                    <span className={`or-acts${asking ? ' is-asking' : ''}`}>
                      {asking ? (
                        <>
                          <button type="button" className="am-link" disabled={busy} onClick={() => setConfirm(null)} aria-label={`Keep ${one} ${n}`}>Keep</button>
                          <button type="button" className="am-link am-error" disabled={busy} aria-label={`Delete ${one} ${n} for good`}
                            onClick={async () => { if (await run('delete', () => deleteOrgRule(view.node.id, kind, n, item.text))) setConfirm(null); }}
                            data-testid={`or-delete-sure-${kind}-${n}`}>Delete for good</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="am-link" disabled={locked} onClick={() => { setConfirm(null); setOpen({ kind, n }); }} aria-label={`Edit ${one} ${n}`} data-testid={`or-edit-${kind}-${n}`}>Edit</button>
                          <button type="button" className="am-link am-error" disabled={locked} onClick={() => setConfirm({ kind, n })} aria-label={`Delete ${one} ${n}`} data-testid={`or-delete-${kind}-${n}`}>Delete</button>
                        </>
                      )}
                    </span>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {adding ? (
        <Draft kind={kind} busy={busy} onDirty={onDirty} label={kind === 'rule' ? 'New rule' : 'New memory'} onCancel={() => setOpen(null)}
          onSave={async (text, source) => {
            const ok = await run('add', () => addOrgRule(view.node.id, kind, text, source || undefined));
            if (ok) setOpen(null);
          }} />
      ) : (
        <button type="button" className="am-link or-add" disabled={locked || full} onClick={() => { setConfirm(null); setOpen({ kind, n: null }); }}
          title={full ? `${ORG_RULES_MAX} is the most: fold one into another or delete one first` : undefined} data-testid={`or-add-${kind}`}>
          {kind === 'rule' ? 'Add a rule' : 'Add a memory'}
        </button>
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
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [open, setOpenBox] = useState<Open>(null);
  const [confirm, setConfirm] = useState<Open>(null);
  const report = useRef(onDirty);
  report.current = onDirty;
  // Stable across renders: the open Draft's effect depends on it.
  const [boxDirty] = useState(() => (d: boolean) => report.current?.(d));
  // A refusal belongs to the box it was said for: it goes with it.
  const setOpen = (o: Open) => { setOpenBox(o); setError(''); };

  useEffect(() => {
    let live = true;
    setLoadError('');
    fetchOrgRules(nodeId)
      .then((v) => { if (live) setView(v); })
      .catch((err) => { if (live) setLoadError(errText(err)); });
    return () => { live = false; };
  }, [nodeId, attempt]);

  const run = async (what: string, call: () => Promise<OrgRulesView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      setView(await call());
      log.info('org-rules', `item ${what}`, { nodeId });
      return true;
    } catch (err) {
      setError(errText(err));
      log.warn('org-rules', `item not ${what === 'add' ? 'added' : what === 'edit' ? 'changed' : 'deleted'}`, { nodeId, error: errText(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <UnavailableState size="row" title="Could not read the ORG rules" detail={loadError} onRetry={() => setAttempt((n) => n + 1)} retryLabel="Try again" testId="or-load-error" />;
  if (!view) return <LoadingState size="row" title="Reading the ORG rules…" />;
  const lists = { view, busy, run, open, setOpen, confirm, setConfirm, onDirty: boxDirty };
  return (
    <section className="or-rules" data-testid="org-rules">
      {!titled && <span className="am-label">ORG rules &amp; memory</span>}
      <span className="am-hint" data-testid="or-who">
        Read by {whoReads(view.node)}, at each start and after a compaction. Each 1 to {ORG_RULE_SENTENCES_MAX} sentences.
      </span>
      {view.over > 0 && <p className="am-note am-error">{view.over} items are past the limit ({ORG_RULES_MAX} a list, {ORG_RULE_CHARS_MAX} characters): sessions read them cut or not at all. Shorten or delete them.</p>}
      <List kind="rule" {...lists} />
      <List kind="memory" {...lists} />
      {error && <p className="am-note am-error" role="alert" data-testid="or-error">Not saved. {error}</p>}
    </section>
  );
}
