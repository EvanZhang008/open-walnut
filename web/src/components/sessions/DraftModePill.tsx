import { SESSION_MODES, SESSION_MODE_LABELS, type SessionMode } from '@open-walnut/core';
import type { LaunchSourceRow } from '@/utils/launch-source';
import { autoLimitWords, type AutoLimitView } from '@/utils/auto-limit-words';
import { PermissionModeMenu } from './PermissionModeMenu';

/** Mode names that also name a model or an effort, so the draft's pill adds "mode" (no prefix). */
const MODE_NAMES_THAT_NEED_A_NOUN: ReadonlySet<SessionMode> = new Set<SessionMode>(['default', 'auto']);

const ASK_OR_FULL = SESSION_MODES.filter((m) => m.id === 'default' || m.id === 'bypass');

/**
 * DraftModePill — the permission mode the session will START in, in the same
 * spot and dress as a running session's mode pill (`.mode-toggle-pill`, Plan in
 * amber). Before any pick it reads the launch default (Bypass), because that is
 * what the spawn does with no mode; a click opens the mode menu and Shift+Tab
 * steps through the enabled cycle (Settings › Sessions). A user who starts a task
 * could not see, let alone choose, whether it would run with full trust or in
 * Plan mode until the session was already up (2026-10-01).
 */
export function DraftModePill({ mode, onPick, nextMode, source, autoLimit, askOrFull, engineName = 'Claude Code' }: {
  /** Absent: Claude Code's settings for this folder are still being read; null: they could not
   *  be. The pill says so and never names a mode they may not hold (2026-12-10: "Default mode" on
   *  a Mac set to Bypass). */
  mode: SessionMode | null | undefined;
  nextMode: SessionMode;
  onPick: (mode: SessionMode) => void;
  /** Where the mode comes from (its project's default, the global one): said in the title, and a
   *  project's default also on the pill. */
  source?: LaunchSourceRow;
  /** Auto does not run here (or stops on 2027-02-16): the menu says so over its modes. */
  autoLimit?: AutoLimitView;
  /** An engine that knows only asking and full access (every ACP engine but Codex, which has a pill of
   *  its own: DraftCodexModePill): the menu offers those two, and any other mode asks. */
  askOrFull?: boolean;
  engineName?: string;
}) {
  const labels = SESSION_MODE_LABELS as Record<string, string>;
  if (!mode) {
    return (
      <PermissionModeMenu
        mode={undefined}
        onPick={onPick}
        className="draft-mode-pill"
        heading="This task starts in"
        data-source={source?.source}
        label={mode === null ? 'Mode' : 'Mode…'}
        aria-busy={mode === undefined}
        aria-label={mode === null ? `Permission mode: ${engineName}'s own default` : `Permission mode: reading ${engineName}'s settings`}
        title={mode === null
          ? `${engineName}'s settings for this folder could not be read: the task starts in their default. Click to choose a mode`
          : `Reading ${engineName}'s settings for this folder. Click to choose a mode`}
      />
    );
  }
  const note = autoLimit ? autoLimitWords(autoLimit) : undefined;
  const label = labels[mode] ?? mode;
  const description = SESSION_MODES.find((m) => m.id === mode)?.description;
  // Default and Auto are also words for a model or an effort: beside the model pill they say they
  // are the mode ("Default mode").
  return (
    <PermissionModeMenu
      mode={mode}
      onPick={onPick}
      {...(askOrFull ? { modes: ASK_OR_FULL } : {})}
      className="draft-mode-pill"
      heading="This task starts in"
      note={note}
      data-mode={mode}
      data-source={source?.source}
      {...(MODE_NAMES_THAT_NEED_A_NOUN.has(mode) ? { label: `${label} mode` } : {})}
      aria-label={`Permission mode: ${label}`}
      title={`Starts in ${label} mode${description ? ` (${description.toLowerCase()})` : ''}${source ? `: ${source.words.charAt(0).toLowerCase()}${source.words.slice(1)}` : ''}. Click to choose a mode; Shift+Tab steps to ${labels[nextMode] ?? nextMode}${note && mode === 'auto' ? `. ${note}` : ''}`}
    />
  );
}
