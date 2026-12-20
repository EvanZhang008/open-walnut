/**
 * Settings: Plugins, the two pieces that are about SOURCES rather than plugin rows:
 *
 *   - `UpdatesHead`: the Installed header's right half (one "Checked 3 min ago" for the
 *     whole list, Retry, Check now).
 *   - `PluginSourceHead`: one installed source's head on the Apps page, which groups the
 *     plugins by source (apps-page/source-sections.ts). A source is not a plugin (one repo
 *     can carry several), and it is the source that gets updated or removed, so its verbs
 *     live on its head. Same chip, same row key and ONE Update per slug page-wide as the
 *     plugin pages.
 */
import { useEffect, useState } from 'react';
import type { UsePluginUpdates } from '@/hooks/usePluginUpdates';
import { PluginUpdateChip } from '../PluginUpdateChip';
import { PluginUpdateButton } from '../PluginUpdateButton';
import { PluginUpdateFeedback } from '../PluginUpdateFeedback';
import { PluginProvenanceFlyout } from '../PluginProvenanceFlyout';
import { InlineConfirmButton } from '../inputs/InlineConfirmButton';
import { SettingsButton } from '../inputs/SettingsButton';
import { SettingsRow, SettingsTag } from '../SettingsSection';
import { timeAgo } from '@/utils/time';
import type { SourceAutoState } from '../plugin-auto-update-view';
import { plainText, resolveRowState, sourceShortLabel, updateButtonMode, type Feedback } from '../plugin-update-view';
import { sourceRowKey } from '../plugin-update-types';
import { EmptyState } from '@/components/common/EmptyState';

/** One plugin dir inside a source, as GET /api/plugin-sources reports it. */
export interface StorePlugin {
  dir: string;
  id: string | null;
  name: string | null;
  version: string | null;
  error?: string;
  status: 'loaded' | 'needs-config' | 'needs-dependency' | 'unsupported' | 'duplicate' | 'error' | 'pending-restart' | 'not-installed';
}

/** One installed source (git repo or npm package), as GET /api/plugin-sources reports it. */
export interface PluginSource {
  slug: string;
  kind?: 'git' | 'npm';
  type?: 'npm';
  url?: string;
  ref?: string;
  spec?: string;
  resolved?: string;
  packageName?: string;
  version?: string;
  integrity?: string;
  enabled: boolean;
  cloned: boolean;
  lastSha?: string;
  lastSyncedAt?: string;
  lastError?: string;
  plugins: StorePlugin[];
  /** What the source carried the last time its files were here; set only while `cloned` is false. */
  lastKnownPlugins?: Array<{ id: string; name: string | null }>;
  shareSnippet?: string;
  /** `open-walnut://install-plugin?…`: one click on a Mac with the app, and pastes anywhere a snippet does. */
  installLink?: string;
  /** git: the primary keeps it current by itself (absent from an older server). */
  autoUpdate?: boolean;
  /** git: what automatic updates did (plugin-auto-update-view.ts). */
  auto?: SourceAutoState;
}

type Tone = 'neutral' | 'warning' | 'success';

export const STATUS_LABELS: Record<StorePlugin['status'], { label: string; tone: Tone }> = {
  loaded: { label: 'Active', tone: 'success' },
  'needs-config': { label: 'Needs setup', tone: 'warning' },
  'needs-dependency': { label: 'Needs another plugin', tone: 'warning' },
  unsupported: { label: 'Needs newer Walnut', tone: 'neutral' },
  duplicate: { label: 'Shadowed', tone: 'neutral' },
  error: { label: 'Invalid', tone: 'warning' },
  'pending-restart': { label: 'Restart to activate', tone: 'warning' },
  'not-installed': { label: 'Not installed', tone: 'neutral' },
};

/** The four Provenance rows of a git or npm source: full URL, installed ref, integrity, id. */
export function sourceProvenance(
  slug: string,
  kind: 'git' | 'npm',
  source: PluginSource | undefined,
  fallback?: { url?: string; spec?: string },
): { url: string; installedAt?: string; integrity?: string; id: string } {
  const version = source?.version ?? (source?.resolved ? source.resolved.slice(source.resolved.lastIndexOf('@') + 1) : undefined);
  const installedAt = kind === 'npm'
    ? (version ? `v${version}` : undefined)
    : (source?.lastSha ? source.lastSha.slice(0, 7) : undefined);
  return {
    url: source?.url ?? source?.spec ?? fallback?.url ?? fallback?.spec ?? '',
    ...(installedAt ? { installedAt } : {}),
    ...(source?.integrity ? { integrity: source.integrity } : {}),
    id: slug,
  };
}

const OFFLINE_TITLE = 'You are offline. Check again when you are back online.';

/**
 * The Installed header's right half: ONE time for the whole list plus Check now.
 *
 * The time is the max `checkedAt` over rows, so a single row's re-check moves it too, and
 * the sentence never carries a number of rows: the title already says how many are
 * installed, and a request count would read as a different number of plugins.
 * `slowLoad` is the first GET still in flight after 3 s; a fast load shows nothing busy.
 * `onCheckAll` is the section's wrapper (it also clears every row's feedback line).
 */
export function UpdatesHead({ updates, slowLoad, onCheckAll }: {
  updates: UsePluginUpdates;
  slowLoad: boolean;
  onCheckAll: () => void;
}) {
  // The age of the last check, said in a sentence ("Checked 3 min ago"); the 30 s tick keeps it current.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const ago = updates.checkedAt ? timeAgo(updates.checkedAt, { long: true }) : null;
  const lastChecked = ago ? `last checked ${ago}` : 'not checked yet';
  const checking = updates.refreshing || (slowLoad && !updates.loaded);
  let text: string;
  let retry = false;
  if (updates.offline) text = `Offline, ${lastChecked}`;
  else if (updates.error) { text = 'Could not check'; retry = true; }
  // While it checks, the key that started it says so (Checking…, busy, not off): the line beside it
  // says nothing it would repeat, and no time it knew before the check.
  else if (checking) text = '';
  // Before the first GET answers the header says nothing: "Not checked yet" is the SERVER's
  // answer (checkedAt null), not the client's not-having-asked (N8). A load past 3 s is
  // covered by `checking` above.
  else if (!updates.loaded) text = '';
  else if (updates.allNetworkFailed) text = `Remote not reachable, ${lastChecked}`;
  else if (!ago) text = 'Not checked yet';
  else if (updates.failed > 0) text = `Checked ${ago}, ${updates.failed} of ${updates.attempted} could not be reached`;
  else text = `Checked ${ago}`;
  return (
    <span className="settings-addons-inline plugin-store-updates-head" data-loaded={updates.loaded ? 'true' : 'false'}>
      <span className="settings-addons-muted" data-testid="plugin-updates-checked-at" aria-live="polite">{text}</span>
      {/* After a failed GET the ONE verb is Retry: a second "Check now" next to it would be the
          same request under a second name (N9). */}
      {retry ? (
        <button type="button" className="btn btn-sm" data-testid="plugin-updates-retry" onClick={() => updates.retry()}>
          Retry
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          data-testid="plugin-updates-check-now"
          disabled={checking || updates.offline}
          aria-busy={checking && !updates.offline ? true : undefined}
          title={updates.offline ? OFFLINE_TITLE : undefined}
          onClick={onCheckAll}
        >
          {checking && !updates.offline ? 'Checking...' : 'Check now'}
        </button>
      )}
    </span>
  );
}

export interface PluginSourceHeadProps {
  source: PluginSource;
  /** Slugs an installed plugin already carries: its page owns the Update verb, the card does not. */
  ownedSlugs: ReadonlySet<string>;
  updates: UsePluginUpdates;
  /** The section's busy key ('add' | plugin id | source slug). */
  busy: string | null;
  copiedKey: string | null;
  feedback: Record<string, Feedback>;
  /** Whether the Apps page shows this source's plugins as cards under the head (then the head lists none). */
  cardsShown: boolean;
  onCopy: (text: string, key: string) => void;
  onUpdate: (slug: string, kind: 'git' | 'npm', feedbackId: string) => void;
  onRemove: (slug: string) => void;
  setRowFeedback: (rowId: string, next: Feedback | null) => void;
}

/**
 * One installed source's head on the Apps page, under its section title: where it comes from,
 * whether it is current, and its verbs (Copy install link, Update, Remove). Its plugins are the
 * cards below it; only a source whose plugins are not on the page (its clone is gone, a plugin
 * that did not load) lists them here.
 */
export function PluginSourceHead(props: PluginSourceHeadProps) {
  const { source, ownedSlugs, updates, busy, copiedKey, feedback, cardsShown } = props;
  // The plugin page owns the verbs (Update AND Remove, N3-17) while a plugin from
  // this source is loaded; the head here offers Restore / Update / Remove only when no
  // plugin row does (missing, failed load). Copy install link is its own verb.
  const rowId = `source-${source.slug}`;
  const rowKey = sourceRowKey(source.slug);
  const kind: 'git' | 'npm' = source.kind === 'npm' || source.type === 'npm' ? 'npm' : 'git';
  const updateRow = updates.rows[rowKey];
  const owned = ownedSlugs.has(source.slug);
  const state = resolveRowState({ known: updateRow?.state, loaded: updates.loaded, refreshing: updates.refreshing });
  const rowBusy = updates.busy[rowKey];
  const buttonMode = owned ? { render: false as const } : updateButtonMode(state, rowBusy);
  // A source whose clone is gone still has a name: the plugins it carried last time.
  const known = source.plugins.length > 0 ? source.plugins : (source.lastKnownPlugins ?? []);
  const names = known.map((plugin) => plugin.name ?? plugin.id).filter((name): name is string => Boolean(name));
  const title = names.length > 0 ? names.join(', ') : source.slug;
  // A source carrying ONE plugin that is not on the page as a card folds its status here.
  const only = !cardsShown && source.cloned && source.plugins.length === 1 ? source.plugins[0] : null;
  const onlyStatus = only ? (STATUS_LABELS[only.status] ?? STATUS_LABELS.error) : null;
  return (
    <div className="settings-addons-rows plugin-store-source" data-testid={`plugin-source-${source.slug}`}>
      <SettingsRow
        className="plugin-store-source-head"
        label={
          <span className="settings-addons-inline plugin-store-source-title">
            <span className="settings-addons-inline plugin-store-origin">
              {plainText(sourceShortLabel(source))}
              <PluginProvenanceFlyout
                rowId={rowId}
                kind="source"
                rows={sourceProvenance(source.slug, kind, source)}
                checkedAt={updateRow?.checkedAt ?? null}
              />
            </span>
            {onlyStatus && (
              <span data-testid={`plugin-source-status-${source.slug}`}>
                <SettingsTag tone={onlyStatus.tone}>{onlyStatus.label}</SettingsTag>
              </span>
            )}
            <PluginUpdateChip
              rowId={rowId}
              state={state}
              checkedAt={updateRow?.checkedAt ?? null}
              busy={rowBusy}
              transient={updateRow?.transient}
              toRef={updateRow?.target?.toRef}
              offline={updates.offline}
              updateElsewhere={owned}
              onCheck={() => {
                props.setRowFeedback(rowId, null);
                void updates.checkRow(rowKey, { kind: 'source', slug: source.slug });
              }}
            />
          </span>
        }
        control={
          <span className="settings-addons-inline plugin-store-source-actions">
            {(source.installLink ?? source.shareSnippet) && (
              <SettingsButton
                reserve={['Copy install link', 'Copied']}
                title="A link teammates click (Mac app) or paste into the Plugin Store, a quick question or `walnut plugin add`"
                onClick={() => props.onCopy((source.installLink ?? source.shareSnippet)!, source.slug)}
              >
                {copiedKey === source.slug ? 'Copied' : 'Copy install link'}
              </SettingsButton>
            )}
            {buttonMode.render && (
              <PluginUpdateButton rowId={rowId} mode={buttonMode} onClick={() => props.onUpdate(source.slug, kind, rowId)} />
            )}
            {!owned && (
              <InlineConfirmButton
                disabled={busy === source.slug}
                aria-label={`Remove ${title}`}
                onConfirm={() => props.onRemove(source.slug)}
              />
            )}
          </span>
        }
      />
      {feedback[rowId] && (
        <div className="settings-row settings-row-indent">
          <PluginUpdateFeedback rowId={rowId} feedback={feedback[rowId]} />
        </div>
      )}
      {source.lastError && (
        <p className="settings-row-error settings-row-error-indent" role="alert">{source.lastError}</p>
      )}
      {/* Not cloned: the chip says "Files not on this computer" and Restore is the verb. Cards shown:
          the plugins are the cards below. Otherwise the plugins the source carries, here. */}
      {!source.cloned || cardsShown ? null : only ? (
        <SettingsRow indent label={only.name ?? only.id ?? 'Unnamed'} help={only.error} state={only.error ? 'warning' : undefined} />
      ) : source.plugins.length === 0 ? (
        <EmptyState size="row" title={`No plugins found in this ${kind === 'npm' ? 'package' : 'repo'}`} />
      ) : (
        source.plugins.map((plugin) => {
          const status = STATUS_LABELS[plugin.status] ?? STATUS_LABELS.error;
          return (
            <SettingsRow
              key={plugin.dir}
              indent
              label={
                <span className="settings-addons-inline">
                  <span>{plugin.name ?? plugin.id ?? 'Unnamed'}</span>
                  {plugin.version && <span className="settings-addons-muted">v{plugin.version}</span>}
                </span>
              }
              help={plugin.error}
              control={<SettingsTag tone={status.tone}>{status.label}</SettingsTag>}
            />
          );
        })
      )}
    </div>
  );
}
