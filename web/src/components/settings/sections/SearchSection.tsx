import { useState, useEffect, useCallback, useRef } from 'react';
import type { Config } from '@open-walnut/core';
import {
  SettingsGroup, SettingsNotice, SettingsRow, SettingsSection, SettingsTag,
} from '../SettingsSection';
import { EmptyState, LoadingState } from '../../common/EmptyState';
import { SettingsButton } from '../inputs/SettingsButton';
import { InlineConfirmButton } from '../inputs/InlineConfirmButton';
import { SegmentedControl } from '../inputs/SegmentedControl';
import { useOptimisticSetting } from '../inputs/useOptimisticSetting';
import {
  DEFAULT_AUTO_MIN_MB, followerSearchHelp, gb, memoryWarningMessage, onNeedsMemoryWarning, visibleFollowers,
  type CompanionSearchMode, type FollowerSearchStatus,
} from './companion-search-copy';
import { log } from '@/utils/log';
import { visibleInterval } from '@/utils/page-visibility';
import { useConfirm } from '@/hooks/useConfirm';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import { useSerialSave, type OnSave } from './GeneralSection';
import { ComponentDownloadButton, componentHelp, useComponentStatus } from './component-download';
import { localHostWords } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';

interface Props {
  config: Config;
  onSave: OnSave;
}

/**
 * Search settings.
 *
 * There is no model picker any more: the embedding model is an ONNX model the
 * embed worker fetches on first use (env override WALNUT_SEARCH_EMBED_MODEL for
 * experiments). The library that runs it is a component the compiled Walnut
 * downloads when the person turns search by meaning on here (its row offers the
 * download); running from source or an npm install it is already there. What the
 * panel also owns: index health, a manual re-index, and the excluded-folders
 * list.
 */

/**
 * Parse the excluded-folders input (comma/newline separated) into normalized
 * vault-relative prefixes: trimmed, slashes stripped from both ends, deduped
 * case-insensitively. Mirrors the server's normalizeExcludeFolders.
 */
export function parseExcludedFolders(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[,\n]/)) {
    const f = raw.trim().replace(/^\/+|\/+$/g, '');
    if (!f) continue;
    const key = f.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

// ── Types for API responses (see src/web/routes/search-index.ts) ──

interface ModelInfo {
  name: string;
  file: string;
  size: string | null;
  path: string | null;
  downloaded: boolean | null;
}

interface StoreStats {
  collections: number;
  totalIndexed: number;
  totalEmbedded: number | null;
  totalChunks: number | null;
}

interface IndexStatus {
  model: ModelInfo;
  stores: Record<string, StoreStats | null>;
  status: 'ready' | 'indexing' | 'error';
  error: string | null;
  /** Each follower's copy of this index (the cloud companion, a server on a host); empty before the first round. */
  followers?: FollowerSearchStatus[];
}

const COMPANION_MODE_OPTIONS: Array<{ value: CompanionSearchMode; label: string; testId: string }> = [
  { value: 'auto', label: 'Auto', testId: 'companion-search-auto' },
  { value: 'on', label: 'On', testId: 'companion-search-on' },
  { value: 'off', label: 'Off', testId: 'companion-search-off' },
];

const STORE_LABELS: Array<[string, string]> = [
  ['tasks', 'Tasks'],
  ['sessions', 'Sessions'],
  ['notes', 'Notes'],
  ['memory', 'Memory'],
  ['skills', 'Skills'],
];


const STATUS_TAG: Record<IndexStatus['status'], { text: string; tone: 'success' | 'neutral' | 'warning' }> = {
  ready: { text: 'Ready', tone: 'success' },
  indexing: { text: 'Indexing', tone: 'neutral' },
  error: { text: 'Error', tone: 'warning' },
};

/** `Tasks 6,367, Sessions 40` for the stores that report (pure, unit tested). */
export function indexedSummary(stores: Record<string, StoreStats | null>): string {
  return STORE_LABELS
    .filter(([key]) => stores[key])
    .map(([key, label]) => `${label} ${stores[key]!.totalIndexed.toLocaleString('en-US')}`)
    .join(', ');
}

/** Hybrid keyword and semantic index: its health, a rebuild, the excluded folders. */
export function SearchSection({ config, onSave }: Props) {
  useServerPlatform();
  const confirm = useConfirm();
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionPending, setActionPending] = useState(false);
  // A folder typed and not added yet survives leaving the pane; Add (shown in the list at once) ends it.
  const folderDraft = useDraft(draftKey('search-excluded-folder', 'new'));
  const { text: draft, setText: setDraft } = folderDraft;
  const pollRef = useRef<(() => void) | undefined>(undefined);

  const save = useSerialSave(config, onSave);
  // Search by meaning loads a model library the compiled Walnut downloads on first use (src/core/components/).
  const embedding = useComponentStatus('embedding');
  const excluded = useOptimisticSetting<string[]>(
    config.search?.excluded_folders ?? [],
    (next) => save((c) => ({ search: { ...c.search, excluded_folders: next.length > 0 ? next : undefined } }), { rowKey: 'search.excluded' }),
    { rowKey: 'search.excluded' },
  );
  const companionMode = useOptimisticSetting<CompanionSearchMode>(
    config.search?.companion_semantic ?? 'auto',
    (next) => save((c) => ({ search: { ...c.search, companion_semantic: next === 'auto' ? undefined : next } }), { rowKey: 'search.companion' }),
    { rowKey: 'search.companion' },
  );

  const fetchStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch('/api/search-index/status', { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: IndexStatus = await res.json();
      setIndexStatus(data);
      setFetchError(null);
      return data;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      const msg = err instanceof Error ? err.message : String(err);
      setFetchError(msg);
      log.warn('settings', 'search index status fetch failed', { error: msg });
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void fetchStatus(ac.signal);
    return () => ac.abort();
  }, [fetchStatus]);

  // Poll while indexing or while the companion's copy fills; visibleInterval
  // skips hidden tabs (a rebuild, or a first copy, takes minutes).
  const followers = visibleFollowers(indexStatus?.followers);
  const polling = indexStatus?.status === 'indexing' || followers.some((f) => f.state === 'syncing');
  useEffect(() => {
    pollRef.current?.();
    if (polling) pollRef.current = visibleInterval(fetchStatus, 5000);
    return () => { pollRef.current?.(); };
  }, [polling, fetchStatus]);

  // A new mode reaches the companion in the Mac's next round (a few seconds
  // after the save); look again a few times so the row says what it did.
  const followUps = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => () => { for (const t of followUps.current) clearTimeout(t); }, []);
  const chooseCompanionMode = async (next: CompanionSearchMode) => {
    if (next === companionMode.value) return;
    if (onNeedsMemoryWarning(next, followers) && !(await confirm({
      title: 'Turn on semantic search anyway?',
      message: memoryWarningMessage(followers),
      confirmLabel: 'Turn on',
    }))) return;
    companionMode.set(next);
    for (const t of followUps.current) clearTimeout(t);
    followUps.current = [5_000, 12_000, 25_000].map((ms) => setTimeout(() => { void fetchStatus(); }, ms));
  };

  const handleReindex = async () => {
    if (!(await confirm({
      title: 'Rebuild the search index?',
      message: 'Re-reads every task, session, note, memory file and skill. This may take a few minutes; search keeps working while it runs.',
      confirmLabel: 'Rebuild',
    }))) return;
    setActionPending(true);
    try {
      const res = await fetch('/api/search-index/reindex', { method: 'POST' });
      if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}`);
      log.info('settings', 'search index rebuild triggered');
      await fetchStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('settings', 'search index rebuild trigger failed', { error: msg });
      setFetchError(msg);
    } finally {
      setActionPending(false);
    }
  };

  const add = () => {
    const merged = parseExcludedFolders([...excluded.value, draft].join('\n'));
    folderDraft.clear();
    if (merged.length !== excluded.value.length) excluded.set(merged);
  };

  const isBusy = indexStatus?.status === 'indexing';
  const tag = indexStatus ? STATUS_TAG[indexStatus.status] : null;
  const summary = indexStatus ? indexedSummary(indexStatus.stores ?? {}) : '';
  const autoMinMb = followers[0]?.autoMinMb ?? DEFAULT_AUTO_MIN_MB;

  return (
    <SettingsSection id="search" title="Search">
      <SettingsGroup heading="Index">
        {loading && !indexStatus ? <LoadingState title="Loading the search index..." /> : (
          <>
            <SettingsRow
              label="Status"
              help={indexStatus?.error ? `Error: ${indexStatus.error}` : summary || undefined}
              state={indexStatus?.error ? 'warning' : undefined}
              control={
                <span className="settings-control-cluster">
                  {tag && <SettingsTag tone={tag.tone}>{tag.text}</SettingsTag>}
                  <SettingsButton
                    busy={isBusy || actionPending}
                    busyLabel="Rebuilding..."
                    onClick={() => void handleReindex()}
                    data-testid="search-index-reindex-btn"
                  >
                    Rebuild index
                  </SettingsButton>
                </span>
              }
            />
            {indexStatus && (() => {
              // No model (the server answers 'keyword-only' or 'disabled'): search by keyword only.
              const laneOn = !!indexStatus.model.name && indexStatus.model.name !== 'disabled' && indexStatus.model.name !== 'keyword-only';
              const comp = embedding.status;
              if (laneOn && comp && comp.state !== 'ready' && comp.state !== 'unsupported') {
                return (
                  <SettingsRow
                    label="Search by meaning"
                    help={componentHelp(comp)}
                    state={comp.state === 'failed' ? 'warning' : undefined}
                    data-testid="search-embedding-component"
                    control={<ComponentDownloadButton status={comp} onInstall={() => { void embedding.install(); }} testId="search-embedding-download" />}
                  />
                );
              }
              return (
                <SettingsRow
                  label="Search by meaning"
                  help={laneOn && comp?.state === 'unsupported'
                    ? 'Not available on this system, so search matches words only.'
                    : laneOn ? 'Finds results by what they mean, not only the words typed.' : 'Search matches the words you type.'}
                  data-testid="search-meaning-row"
                  control={laneOn && comp?.state !== 'unsupported'
                    ? <span title={`Model: ${indexStatus.model.name}`}>On</span>
                    : <span className="settings-addons-muted">Off</span>}
                />
              );
            })()}
          </>
        )}
        {fetchError && (
          <SettingsNotice kind="error" role="alert" action={<SettingsButton onClick={() => void fetchStatus()}>Retry</SettingsButton>}>
            Couldn&apos;t load the index status: {fetchError}
          </SettingsNotice>
        )}
      </SettingsGroup>

      {followers.length > 0 && (
        <SettingsGroup heading="Other servers" data-testid="companion-search-group">
          <SettingsRow
            label={`Semantic search while ${localHostWords()} is away`}
            help={`Auto turns it on for each server with ${gb(autoMinMb)} of memory.`}
            error={companionMode.error ?? undefined}
            data-testid="companion-search-row"
            control={
              <SegmentedControl<CompanionSearchMode>
                aria-label="Semantic search on other servers"
                value={companionMode.value}
                options={COMPANION_MODE_OPTIONS}
                onChange={(v) => { void chooseCompanionMode(v); }}
              />
            }
          />
          {followers.map((f) => {
            const h = followerSearchHelp(f);
            return (
              <SettingsRow
                key={f.id}
                indent
                label={f.label}
                help={h.text || undefined}
                state={h.warning ? 'warning' : undefined}
                data-testid="follower-search-row"
                data-follower={f.id}
              />
            );
          })}
        </SettingsGroup>
      )}

      <SettingsGroup
        heading="Excluded folders"
        footer="Hidden from results with their subfolders; content stays indexed, so removing one restores it at once."
        data-testid="search-excluded-folders"
      >
        {excluded.value.length === 0 && <EmptyState size="row" title="No folders excluded" />}
        {excluded.value.map((folder) => (
          <SettingsRow
            key={folder}
            label={<code className="settings-mono-value">{folder}</code>}
            data-testid="search-excluded-folder"
            control={
              <InlineConfirmButton
                aria-label={`Remove ${folder}`}
                onConfirm={() => excluded.set(excluded.value.filter((f) => f !== folder))}
              />
            }
          />
        ))}
        <SettingsRow
          wide
          label="Add folder"
          htmlFor="search-excluded-folders"
          error={excluded.error}
          control={
            <span className="settings-control-cluster">
              <input
                id="search-excluded-folders"
                type="text"
                data-draft-key={folderDraft.key ?? undefined}
                className="settings-input settings-input--long settings-input--mono"
                placeholder="Folder name"
                spellCheck={false}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') { e.preventDefault(); add(); }
                }}
                data-testid="search-excluded-folders-input"
              />
              <SettingsButton disabled={!draft.trim()} title={draft.trim() ? undefined : 'Type a folder first.'} onClick={add} data-testid="search-excluded-folders-add">Add</SettingsButton>
            </span>
          }
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
