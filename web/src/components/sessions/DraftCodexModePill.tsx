import type { SessionMode } from '@open-walnut/core';
import type { SessionControl } from '@/api/sessions';
import { SessionControlPills } from './SessionControlPills';

/** Codex's presets a start can name; read-only comes only from the user's own Codex settings. */
const READ_ONLY = { value: 'read-only', name: 'Read-only' };
const PICKABLE = [{ value: 'agent', name: 'Agent' }, { value: 'agent-full-access', name: 'Agent (full access)' }];

/** The preset a Walnut mode starts Codex in (acp-permission-posture.ts codexPresetForSessionMode). */
const presetOf = (mode: SessionMode): string => (mode === 'bypass' ? 'agent-full-access' : 'agent');

/**
 * The two controls a running Codex session shows (its approval preset, its plan mode), for a draft:
 * `picked` is the mode the task or its project names, `preset` what a start that names none takes.
 */
export function draftCodexControls(picked: SessionMode | undefined, preset: string): SessionControl[] {
  const current = picked ? presetOf(picked) : preset;
  return [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: current, options: preset === READ_ONLY.value ? [READ_ONLY, ...PICKABLE] : PICKABLE },
    { id: 'collaboration_mode', name: 'Collaboration mode', category: 'mode', type: 'select', currentValue: picked === 'plan' ? 'plan' : 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
  ];
}

/**
 * The permission a new Codex task starts in, in the running session's own pill, words and menu. A
 * draft showed no permission at all for Codex, while a start with none set ran with no sandbox
 * (2026-12-27). `undefined` from onPick: no pick of this task's own (what the user's Codex settings
 * say); 'plan-off': back to the permission it had before Plan.
 */
export function DraftCodexModePill({ controls, engineName, onPick }: {
  controls: SessionControl[];
  engineName: string;
  onPick: (mode: SessionMode | 'plan-off' | undefined) => void;
}) {
  return (
    <SessionControlPills
      controls={controls}
      engineName={engineName}
      showThoughtLevel={false}
      setControl={(id, value) => {
        if (id === 'collaboration_mode') onPick(value === 'plan' ? 'plan' : 'plan-off');
        else onPick(value === READ_ONLY.value ? undefined : value === 'agent-full-access' ? 'bypass' : 'default');
        return Promise.resolve();
      }}
    />
  );
}
