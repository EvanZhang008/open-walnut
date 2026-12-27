import type { ReactNode } from 'react';
import { DEFAULT_SESSION_MODE, type SessionEngine, type SessionMode } from '@open-walnut/core';
import { useClaudeLaunchMode, useCodexLaunchMode } from '@/hooks/useClaudeLaunchMode';
import { useEnabledModes } from '@/hooks/useEnabledModes';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { LaunchSourceRow } from '@/utils/launch-source';
import { DraftCodexModePill, draftCodexControls } from './DraftCodexModePill';
import { DraftModePill } from './DraftModePill';
import { nextSessionControlValue, sessionModeLabel } from './SessionControlPills';
import type { QuickStartTaskMeta } from './SessionPathSelector';
import { nextSessionMode } from './session-mode-cycle';

/**
 * What a new task's session may do before it starts: read, shown and changed in one place, for every
 * engine. `picked` is the mode the task or its project names; none: the engine's own default.
 */
export function useDraftPermission({ draft, engine, engineName, claudeModes, model, picked, projectMode, onModeChange, onMetaChange }: {
  draft: { id: string; host?: string | null; cwd?: string; meta: QuickStartTaskMeta; metaTouched?: boolean };
  engine: SessionEngine;
  engineName: string;
  /** The engine takes Claude Code's own modes. */
  claudeModes: boolean;
  model: string | undefined;
  picked: SessionMode | undefined;
  projectMode: SessionMode | undefined;
  /** Absent: this draft shows no permission (a fork runs in its source's). */
  onModeChange: ((draftId: string, mode: SessionMode) => void) | undefined;
  onMetaChange: (draftId: string, updater: (m: QuickStartTaskMeta) => QuickStartTaskMeta, opts?: { touched?: boolean }) => void;
}): {
  mode: SessionMode | null | undefined;
  /** The words the launch note uses where the mode's own label is not them. */
  modeLabel?: string;
  /** Codex's pill stands here: its words are wider, so the bar's own rules apply. */
  codexPill: boolean;
  pill: (source: LaunchSourceRow | undefined) => ReactNode;
  /** Shift+Tab. */
  cycle: (() => void) | undefined;
} {
  const codex = engine === 'codex';
  const enabledModes = useEnabledModes();
  const claude = useClaudeLaunchMode(draft.host, draft.cwd, claudeModes, model);
  const codexLaunch = useCodexLaunchMode(draft.host, codex);
  // No one picked a mode: Claude Code starts in its own default (claude-launch-mode.ts), Codex in
  // the user's own or one that asks (codex-launch-mode.ts), another engine in Walnut's.
  // Absent while that default is read, null when it could not be (never a guess).
  const mode = picked ?? (claudeModes ? claude.mode : codex ? codexLaunch.mode : DEFAULT_SESSION_MODE);
  // Codex's own two controls, as its running session shows them; absent while the default is read.
  const preset = codexLaunch.preset;
  const controls = codex && (picked || preset) ? draftCodexControls(picked, (!projectMode && preset) || 'agent') : null;

  const setOwn = (next: SessionMode | undefined, modeBeforePlan?: SessionMode | null) =>
    onMetaChange(draft.id, (m) => ({ ...m, mode: next, modeBeforePlan }), { touched: !!draft.metaTouched });
  // Plan off goes back to the permission it was turned on over: dropping the pick put a task its
  // user had set to ask back on the full access their Codex settings name (2026-12-27).
  const leavePlan = () => {
    const before = draft.meta.modeBeforePlan;
    // None kept (Plan came with the draft): the user's own setting, unless it is full access nobody named here.
    const unnamed = before === null || (!projectMode && !!preset && preset !== 'agent-full-access');
    setOwn(before ?? (projectMode !== 'plan' && unnamed ? undefined : 'default'));
  };
  const pickCodex = (next: SessionMode | 'plan-off' | undefined) => {
    if (next === 'plan-off') leavePlan();
    else if (next === 'plan' && picked !== 'plan') setOwn('plan', draft.meta.mode ?? null);
    else setOwn(next);
  };

  const next: SessionMode = claudeModes ? (mode ? nextSessionMode(mode, enabledModes) : enabledModes[0] ?? 'auto')
    : controls ? (nextSessionControlValue(controls[0]) === 'agent-full-access' ? 'bypass' : 'default')
      // Codex's permission here is not known yet: a step never picks full access over a host that may say read-only.
      : codex ? 'default' : mode === 'bypass' ? 'default' : 'bypass';
  const cycle = useLeanCallback(() => {
    if (codex && picked === 'plan') leavePlan();
    else if (codex) setOwn(next);
    else onModeChange?.(draft.id, next);
  }, [codex, picked, next, preset, projectMode, onModeChange, onMetaChange, draft.id, draft.meta.modeBeforePlan, draft.metaTouched]);

  return {
    mode,
    ...(controls ? { modeLabel: picked === 'plan' ? 'Plan' : sessionModeLabel(controls[0]) }
      : mode ? {} : { modeLabel: mode === null ? `${engineName}'s own default` : `Reading ${engineName} settings…` }),
    codexPill: !!controls,
    pill: (source) => onModeChange && (controls
      ? <DraftCodexModePill controls={controls} engineName={engineName} onPick={pickCodex} />
      : <DraftModePill mode={claudeModes || !mode ? mode : mode === 'bypass' ? 'bypass' : 'default'} nextMode={next}
          onPick={(m) => onModeChange(draft.id, m)} autoLimit={claudeModes ? claude.autoLimit : undefined}
          askOrFull={!claudeModes} engineName={engineName} source={source} />),
    cycle: onModeChange ? cycle : undefined,
  };
}
