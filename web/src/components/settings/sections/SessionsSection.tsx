import { ClaudeDefaultModeRow } from './ClaudeDefaultModeRow';
import { SESSION_MODES, DEFAULT_SESSION_OUTPUT_MODE } from '@open-walnut/core';
import type { Config, SessionMode, SessionOutputMode } from '@open-walnut/core';
import { SettingsGroup, SettingsRow, SettingsSection } from '../SettingsSection';
import { NumberInput } from '../inputs/NumberInput';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { ControlGroup, masterProps } from '@/components/controls';
import { SegmentedControl } from '../inputs/SegmentedControl';
import { SettingsCheckbox } from '../inputs/SettingsCheckbox';
import { useOptimisticSetting } from '../inputs/useOptimisticSetting';
import { useCommitField } from '../inputs/useCommitField';
import { clampHistoryDays } from './history-days';
import { MicInput } from '@/components/common/BoxMic';
import '@/styles/settings-mic.css';
import { useSerialSave, type OnSave } from './GeneralSection';
import { EngineSplitRow } from './EngineSplitRow';
import { DefaultEngineRow } from './DefaultEngineRow';
import { PickerEnginesGroup } from './PickerEnginesGroup';
import { EngineSignInGroup } from './EngineSignInGroup';
import { FallbackEngineRow } from './FallbackEngineRow';
import { ClaudeLaunchDefaultsRow } from './ClaudeLaunchDefaultsRow';
import { ClaudeCodeImportGroups } from './ClaudeCodeImportGroup';
import { MessageHintsGroup } from './MessageHintsGroup';
import { HistoryRemoteGroup } from './HistoryRemoteGroup';
import { DEFAULT_IDLE_COMPACT_LIMIT_PERCENT, IDLE_COMPACT_LIMIT_PERCENT_RANGE } from '../../../../../src/core/sessions/prompt-cache';

interface Props {
  config: Config;
  onSave: OnSave;
}

type SessionBlock = NonNullable<Config['session']>;

/**
 * The DEFAULT ticks are narrowed to the three real intents (look / vetted run /
 * full trust). Must stay identical to DEFAULT_MODES in
 * web/src/hooks/useEnabledModes.ts.
 */
export const DEFAULT_MODES: SessionMode[] = ['plan', 'auto', 'bypass'];

/** The checklist offers every registry mode; only the default ticks narrow. */
const ALL_MODES = SESSION_MODES;

/** Settings copy per mode (the registry's labels serve the composer pill). */
export const MODE_COPY: Record<SessionMode, { label: string; help: string }> = {
  plan: { label: 'Plan', help: 'Reads and plans, never edits.' },
  default: { label: 'Default', help: 'Asks before each risky action.' },
  dontAsk: { label: "Don't ask", help: 'Denies anything not already allowed.' },
  accept: { label: 'Accept edits', help: 'Applies file edits without asking.' },
  auto: { label: 'Auto', help: 'A classifier decides what needs asking.' },
  bypass: { label: 'Bypass', help: 'Never asks.' },
};

/** Toggle one mode, never leaving the list empty. Keeps registry order. */
export function toggleMode(enabled: readonly SessionMode[], mode: SessionMode, on: boolean): SessionMode[] {
  const set = new Set(enabled);
  if (on) set.add(mode);
  else if (set.size > 1) set.delete(mode);
  return ALL_MODES.map((m) => m.id).filter((id) => set.has(id));
}

const OUTPUT_OPTIONS: { value: SessionOutputMode; label: string; testId: string }[] = [
  { value: 'rich', label: 'Rich HTML', testId: 'session-output-rich' },
  { value: 'markdown', label: 'Plain markdown', testId: 'session-output-markdown' },
];

/**
 * How a Claude Code session runs: idle reaping, permission interception, the
 * mode cycle, the reply style. Numbers are empty when unset: the server's own
 * per-host defaults apply, and saving another row never writes a guess back.
 */
export function SessionsSection({ config, onSave }: Props) {
  const save = useSerialSave(config, onSave);
  const saveSession = (patch: Partial<SessionBlock>, rowKey: string) =>
    // Spread config.session: updateConfig replaces the whole `session` key.
    save((c) => ({ session: { ...(c.session ?? {}), ...patch } as SessionBlock }), { rowKey });
  // The idle compaction's two rows share one object: each merges into the one just saved, not the render's.
  const saveIdleCompaction = (patch: NonNullable<SessionBlock['idle_compaction']>, rowKey: string) =>
    save((c) => ({
      session: { ...(c.session ?? {}), idle_compaction: { ...(c.session?.idle_compaction ?? {}), ...patch } } as SessionBlock,
    }), { rowKey });

  const idle = useCommitField<number | undefined>(
    config.session?.idle_timeout_minutes,
    (v) => saveSession({ idle_timeout_minutes: v }, 'sessions.idle-timeout'),
    { rowKey: 'sessions.idle-timeout', kind: 'number' },
  );
  const maxIdle = useCommitField<number | undefined>(
    config.session?.max_idle,
    (v) => saveSession({ max_idle: v }, 'sessions.max-idle'),
    { rowKey: 'sessions.max-idle', kind: 'number' },
  );
  // Empty = the server's 60 days; 0 turns the archive off.
  const historyDays = useCommitField<number | undefined>(
    config.session?.history_compress_days,
    (v) => saveSession({ history_compress_days: v }, 'sessions.history-compress'),
    { rowKey: 'sessions.history-compress', kind: 'number', clamp: clampHistoryDays },
  );
  const idleCompact = useOptimisticSetting<boolean>(
    config.session?.idle_compaction?.enabled !== false,
    (v) => saveIdleCompaction({ enabled: v }, 'sessions.idle-compaction'),
    { rowKey: 'sessions.idle-compaction' },
  );
  // The share of where a session compacts by itself. Empty = DEFAULT_IDLE_COMPACT_LIMIT_PERCENT (80); outside 50..99 it is pulled in on commit.
  const compactPercent = useCommitField<number | undefined>(
    config.session?.idle_compaction?.limit_percent ?? undefined,
    (v) => saveIdleCompaction({ limit_percent: v ?? null }, 'sessions.idle-compaction-percent'),
    {
      rowKey: 'sessions.idle-compaction-percent', kind: 'number',
      clamp: (v) => (v == null ? v : Math.min(IDLE_COMPACT_LIMIT_PERCENT_RANGE.max, Math.max(IDLE_COMPACT_LIMIT_PERCENT_RANGE.min, Math.round(v)))),
    },
  );
  const permission = useOptimisticSetting<boolean>(
    config.session?.permission_prompt ?? true,
    (v) => saveSession({ permission_prompt: v }, 'sessions.permission-prompt'),
    { rowKey: 'sessions.permission-prompt' },
  );
  const bypass = useOptimisticSetting<boolean>(
    config.session?.auto_approve_bypass !== false,
    (v) => saveSession({ auto_approve_bypass: v }, 'sessions.auto-approve-bypass'),
    { rowKey: 'sessions.auto-approve-bypass' },
  );
  const modes = useOptimisticSetting<SessionMode[]>(
    config.session?.enabled_modes ?? DEFAULT_MODES,
    (v) => saveSession({ enabled_modes: v }, 'sessions.modes'),
    { rowKey: 'sessions.modes' },
  );
  const output = useOptimisticSetting<SessionOutputMode>(
    config.session?.output_mode ?? DEFAULT_SESSION_OUTPUT_MODE,
    (v) => saveSession({ output_mode: v }, 'sessions.output-mode'),
    { rowKey: 'sessions.output-mode' },
  );
  // '' clears it: the server adds no line for an empty setting.
  const replyLanguage = useCommitField<string>(
    config.session?.reply_language ?? '',
    (v) => saveSession({ reply_language: v.trim() || undefined }, 'sessions.reply-language'),
    { rowKey: 'sessions.reply-language', kind: 'text' },
  );
  const turnSnapshots = useOptimisticSetting<boolean>(
    config.session?.turn_snapshots?.enabled !== false,
    (v) => saveSession({ turn_snapshots: { ...(config.session?.turn_snapshots ?? {}), enabled: v } }, 'sessions.turn-snapshots'),
    { rowKey: 'sessions.turn-snapshots' },
  );

  return (
    <SettingsSection id="sessions" title="Sessions">
      {/* A session's model and effort are picked in its picker; the two Claude Code
          defaults below are the user's own fallback, Not set unless they set them. */}
      <SettingsGroup>
        <DefaultEngineRow config={config} save={save} />
        <ClaudeLaunchDefaultsRow config={config} save={save} />
        <ClaudeDefaultModeRow config={config} />
        <FallbackEngineRow config={config} save={save} />
      </SettingsGroup>
      {/* The engines the model picker offers come right under the defaults: they are set far
          more often than Share new tasks, and stay on the first screen at a 1280x800 window. */}
      <PickerEnginesGroup config={config} save={save} />
      {/* A multi-select list of engines: a checklist, like Session modes (C14). */}
      <SettingsGroup className="settings-checklist engine-split-list">
        <EngineSplitRow config={config} save={save} />
      </SettingsGroup>
      {/* A sign-in belongs to the host, not to the picker's tick: always shown. */}
      <EngineSignInGroup engine="antigravity" />
      <ClaudeCodeImportGroups />
      <SettingsGroup>
        <SettingsRow
          anchor="idle-timeout-row"
          label="Idle timeout"
          help="Minutes a quiet session keeps running before Walnut stops it; empty uses 60 here and 120 on remote hosts, 0 never stops."
          htmlFor="idle-timeout"
          error={idle.error}
          control={<NumberInput id="idle-timeout" field={idle.inputProps} unit="minutes" placeholder="60" min={0} />}
        />
        <SettingsRow
          anchor="max-idle-row"
          label="Max idle sessions"
          help="Idle sessions kept alive at once; empty uses 30 here and 40 on remote hosts."
          htmlFor="max-idle"
          error={maxIdle.error}
          control={<NumberInput id="max-idle" field={maxIdle.inputProps} placeholder="30" min={0} unit="sessions" />}
        />
      </SettingsGroup>

      <SettingsGroup heading="History">
        <SettingsRow
          anchor="history-compress-row"
          label="Compress session history after"
          help="A session unopened this many days shrinks to about a third; opening it restores it. Empty uses 60 days, 0 never."
          title="Claude Code's own session list in a terminal shows a compressed session again once Walnut opened it."
          htmlFor="history-compress"
          error={historyDays.error}
          control={<NumberInput id="history-compress" field={historyDays.inputProps} unit="days" placeholder="60" min={0} step="any" />}
        />
      </SettingsGroup>
      <HistoryRemoteGroup config={config} save={(patch) => saveSession(patch, 'sessions.history-remote')} />

      <SettingsGroup heading="Context">
        <SettingsRow
          anchor="idle-compaction-row"
          label="Compact idle sessions before the cache expires"
          help="An idle session near compacting is summarized just before its prompt cache runs out, so your next message costs less."
          title="Summarizing costs about one message that resends the whole conversation, so only sessions that would compact soon get it."
          htmlFor="idle-compaction"
          error={idleCompact.error}
          control={
            <ToggleSwitch id="idle-compaction" checked={idleCompact.value} busy={idleCompact.busy} onChange={idleCompact.set}
              {...masterProps('idle-compaction-group')} />
          }
        />
        <ControlGroup id="idle-compaction-group" off={!idleCompact.value} className="settings-rows-contents"
          reason="Turn on Compact idle sessions to set when it runs.">
        <SettingsRow
          indent
          disabled={!idleCompact.value}
          anchor="idle-compaction-percent-row"
          label="When the context reaches"
          help={`Of the session's auto-compaction limit, always at least 45K below it. Empty uses ${DEFAULT_IDLE_COMPACT_LIMIT_PERCENT}%; ${IDLE_COMPACT_LIMIT_PERCENT_RANGE.min} to ${IDLE_COMPACT_LIMIT_PERCENT_RANGE.max}.`}
          title="The limit is the auto-compaction window set on its host, else its model's context window; with neither known, Walnut does not compact."
          htmlFor="idle-compaction-percent"
          error={compactPercent.error}
          control={(
            <NumberInput
              id="idle-compaction-percent" field={compactPercent.inputProps} placeholder={String(DEFAULT_IDLE_COMPACT_LIMIT_PERCENT)}
              min={IDLE_COMPACT_LIMIT_PERCENT_RANGE.min} max={IDLE_COMPACT_LIMIT_PERCENT_RANGE.max} unit="% of the limit"
              disabled={!idleCompact.value}
            />
          )}
        />
        </ControlGroup>
      </SettingsGroup>

      <SettingsGroup heading="Permissions">
        <SettingsRow
          label="Intercept permission prompts"
          help="Ask in Walnut before Claude Code writes sensitive files or runs destructive commands."
          htmlFor="permission-prompt"
          error={permission.error}
          control={
            <ToggleSwitch id="permission-prompt" checked={permission.value} busy={permission.busy} onChange={permission.set}
              {...masterProps('permission-prompt-group')} />
          }
        />
        <ControlGroup id="permission-prompt-group" off={!permission.value} className="settings-rows-contents"
          reason="Turn on Intercept permission prompts to change this.">
        <SettingsRow
          indent
          disabled={!permission.value}
          label="Auto approve in bypass mode"
          help="Sessions in bypass mode never ask; turn off to review every action."
          htmlFor="auto-approve-bypass"
          error={bypass.error}
          control={
            <ToggleSwitch
              id="auto-approve-bypass"
              checked={bypass.value}
              busy={bypass.busy}
              disabled={!permission.value}
              onChange={bypass.set}
            />
          }
        />
        </ControlGroup>
      </SettingsGroup>

      {/* Turn-error auto-retry is a DAEMON POLICY, so it lives in Hooks with the
          other automatic behaviors; two editors for one key would race. */}
      <SettingsGroup heading="Session modes" className="settings-checklist" footer="Modes the composer's mode button cycles through." data-testid="session-modes">
        {ALL_MODES.map((entry) => {
          const mode = entry.id;
          const checked = modes.value.includes(mode);
          const last = checked && modes.value.length <= 1;
          return (
            <SettingsCheckbox
              key={mode}
              id={`session-mode-${mode}`}
              data-testid={`session-mode-${mode}`}
              checked={checked}
              disabled={last}
              title={last ? 'Keep at least one mode.' : undefined}
              label={
                <span className="settings-checkbox-copy">
                  <span className="settings-row-label">{MODE_COPY[mode].label}</span>
                  <span className="settings-row-help">{MODE_COPY[mode].help}</span>
                </span>
              }
              onChange={(on) => modes.set(toggleMode(modes.value, mode, on))}
            />
          );
        })}
        {modes.error && <p className="settings-row-error" role="alert">{modes.error}</p>}
      </SettingsGroup>

      <SettingsGroup heading="Replies">
        <SettingsRow
          label="Output mode"
          help="The output mode pill in a session overrides this."
          error={output.error}
          control={
            <SegmentedControl<SessionOutputMode>
              id="session-output-mode"
              aria-label="Output mode"
              value={output.value}
              options={OUTPUT_OPTIONS}
              onChange={output.set}
            />
          }
        />
        <SettingsRow
          anchor="settings-reply-language"
          label="Reply language"
          help="One sentence in every session's instructions; a running session hears a change. Empty says nothing about language."
          htmlFor="session-reply-language"
          error={replyLanguage.error}
          control={
            // The sentence can be spoken: Enter saves it once words still being dictated are in.
            <MicInput
              id="session-reply-language"
              data-no-draft="autosave"
              data-testid="session-reply-language"
              type="text"
              className="settings-input settings-input--long"
              fieldClassName="settings-mic-field settings-mic-field-long"
              placeholder="Answer me in Chinese; code and commits stay English."
              maxLength={300}
              {...replyLanguage.micInputProps}
            />
          }
        />
      </SettingsGroup>

      <MessageHintsGroup />

      <SettingsGroup heading="Files">
        <SettingsRow
          anchor="turn-snapshots-row"
          label="Snapshot files after each turn"
          help="Records a git repo's files in a hidden ref when a turn ends, so the Changed tab can show and restore any turn."
          htmlFor="turn-snapshots"
          error={turnSnapshots.error}
          control={
            <ToggleSwitch id="turn-snapshots" checked={turnSnapshots.value} busy={turnSnapshots.busy} onChange={turnSnapshots.set} />
          }
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
