/**
 * A node's ORG rules and memory (src/core/org/org-rules.ts), in its Memory & instructions panel
 * (the CEO, a VP) or a Director's own dialog (2026-12-11, the user: each level keeps at most 20
 * rules, each 1 to 3 sentences). Two short lists; each item shows in full with who wrote it and
 * when. Add, edit and delete each save at once; a refused save keeps the words and says why (the
 * server holds every limit; the counter here only says it before the click).
 */
import { useEffect, useRef, useState } from 'react';
import { ORG_RULE_CHARS_MAX, ORG_RULE_SENTENCES_MAX, ORG_RULES_MAX, sentenceCount } from '@open-walnut/org-tree';
import { addOrgRule, deleteOrgRule, editOrgRule, fetchOrgRules, type OrgRuleItem, type OrgRuleKind, type OrgRulesView } from '@/api/org-rules';
import { UnavailableState, LoadingState } from '@/components/common/EmptyState';
import { log } from '@/utils/log';
import { pointInTime } from '@/utils/time';
import '@/styles/org-rules.css';

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const WHO_READS: Record<OrgRulesView['node']['level'], string> = {
  ceo: 'every session',
  vp: 'every session of its projects',
  director: 'every task of its team',
};

/** What a draft breaks before it is sent, said as the server would; null when it is fine. */
function draftProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (t.length > ORG_RULE_CHARS_MAX) return `${t.length} of ${ORG_RULE_CHARS_MAX} characters: say it shorter.`;
  const n = sentenceCount(t);
  if (n > ORG_RULE_SENTENCES_MAX) return `${n} sentences: at most ${ORG_RULE_SENTENCES_MAX}.`;
  return null;
}

function Draft({ kind, initial, onSave, onCancel, busy, label, onDirty }: {
  kind: OrgRuleKind; initial?: OrgRuleItem; busy: boolean; label: string;
  onSave: (text: string, source: string) => void; onCancel?: () => void; onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState(initial?.text ?? '');
  const [source, setSource] = useState(initial?.source ?? '');
  const dirty = text.trim() !== (initial?.text ?? '').trim() || source.trim() !== (initial?.source ?? '').trim();
  // The panel around it closes on an outside click only while no words are held here.
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const problem = draftProblem(text);
  const n = text.trim() ? sentenceCount(text) : 0;
  const ready = !!text.trim() && !problem && !busy;
  const send = () => { if (ready) onSave(text, source); };
  return (
    <div className="or-draft" data-testid={`or-draft-${kind}`}>
      <textarea
        className="app-modal-input or-box"
        rows={2}
        value={text}
        data-no-draft="document"
        aria-label={label}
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
        <span className={`am-hint${problem ? ' am-error' : ''}`} data-testid={`or-count-${kind}`}>
          {problem ?? `${n} of ${ORG_RULE_SENTENCES_MAX} sentences`}
        </span>
        <span className="or-draft-keys">
          {onCancel && <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>Cancel</button>}
          <button type="button" className="btn btn-primary btn-sm" onClick={send} disabled={!ready} data-testid={`or-save-${kind}`}>
            {initial ? 'Save' : 'Add'}
          </button>
        </span>
      </div>
    </div>
  );
}

function List({ view, kind, busy, run, onDirty }: {
  view: OrgRulesView; kind: OrgRuleKind; busy: boolean; onDirty: (dirty: boolean) => void;
  run: (what: string, call: () => Promise<OrgRulesView>) => Promise<boolean>;
}) {
  const items = kind === 'rule' ? view.rules : view.memory;
  const [editing, setEditing] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const full = items.length >= ORG_RULES_MAX;
  const title = kind === 'rule' ? 'Rules' : 'Memory';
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
        {items.map((item, i) => (
          <li key={`${i}:${item.text}`} className="or-item" data-testid={`or-item-${kind}-${i + 1}`}>
            {editing === i ? (
              <Draft kind={kind} initial={item} busy={busy} onDirty={onDirty} label={`Edit ${title.toLowerCase()} ${i + 1}`}
                onCancel={() => setEditing(null)}
                onSave={async (text, source) => {
                  const ok = await run('edit', () => editOrgRule(view.node.id, kind, i + 1, { text, ...(kind === 'memory' ? { source } : {}) }));
                  if (ok) setEditing(null);
                }} />
            ) : (
              <>
                <span className="or-text">{item.text}</span>
                {item.source && <span className="or-src" title={item.source}>{item.source}</span>}
                <span className="or-meta">
                  <span className="am-hint">{[item.by, item.at ? pointInTime(item.at) : ''].filter(Boolean).join(', ')}</span>
                  <span className="or-acts">
                    <button type="button" className="am-link" disabled={busy} onClick={() => setEditing(i)} data-testid={`or-edit-${kind}-${i + 1}`}>Edit</button>
                    <button type="button" className="am-link" disabled={busy}
                      onClick={() => void run('delete', () => deleteOrgRule(view.node.id, kind, i + 1))} data-testid={`or-delete-${kind}-${i + 1}`}>Delete</button>
                  </span>
                </span>
              </>
            )}
          </li>
        ))}
      </ol>
      {adding ? (
        <Draft kind={kind} busy={busy} onDirty={onDirty} label={kind === 'rule' ? 'New rule' : 'New memory'} onCancel={() => setAdding(false)}
          onSave={async (text, source) => {
            const ok = await run('add', () => addOrgRule(view.node.id, kind, text, source.trim() || undefined));
            if (ok) setAdding(false);
          }} />
      ) : (
        <button type="button" className="am-link or-add" disabled={busy || full} onClick={() => setAdding(true)}
          title={full ? `${ORG_RULES_MAX} is the most: fold one into another or delete one first` : undefined} data-testid={`or-add-${kind}`}>
          {kind === 'rule' ? 'Add a rule' : 'Add a memory'}
        </button>
      )}
    </div>
  );
}

/** `onDirty`: whether words typed and not saved are held in any box here. */
export function NodeOrgRules({ nodeId, onDirty }: { nodeId: string; onDirty?: (dirty: boolean) => void }) {
  const [view, setView] = useState<OrgRulesView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  // One list's open box at a time is enough to hold words: either list's counts.
  const held = useRef({ rule: false, memory: false });
  const report = useRef(onDirty);
  report.current = onDirty;
  const dirtyOf = (kind: OrgRuleKind) => (d: boolean) => { held.current[kind] = d; report.current?.(held.current.rule || held.current.memory); };
  // Kept stable across renders: a Draft's effect depends on it.
  const [ruleDirty] = useState(() => dirtyOf('rule'));
  const [memoryDirty] = useState(() => dirtyOf('memory'));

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
  return (
    <section className="or-rules" data-testid="org-rules">
      <span className="am-label">ORG rules &amp; memory</span>
      <span className="am-hint">
        Read by {WHO_READS[view.node.level]} under {view.node.name}, at its start and after a compaction. Each 1 to {ORG_RULE_SENTENCES_MAX} sentences.
      </span>
      {view.over > 0 && <p className="am-note am-error">{view.over} items in {view.file} are past the limit and not read.</p>}
      <List view={view} kind="rule" busy={busy} run={run} onDirty={ruleDirty} />
      <List view={view} kind="memory" busy={busy} run={run} onDirty={memoryDirty} />
      {error && <p className="am-note am-error" role="alert" data-testid="or-error">Not saved. {error}</p>}
    </section>
  );
}
