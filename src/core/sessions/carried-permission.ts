/**
 * The permission a session a switch or a move starts takes over from the one before it.
 *
 * A mode someone named goes along. One nobody named never comes out wider than the old session ran:
 * until 2026-12-27 a Codex session that asked had its unnamed mode dropped here, so the same task on
 * another ACP engine ran in bypass, and on another host in whatever that host's config.toml said.
 */
import { engineCaps, isAcpEngine } from '../agents/engine-registry.js';
import { ACP_ASKING_MODE_VALUES } from '../../providers/acp-permission-posture.js';
import type { CodexPreset } from '../../providers/codex-launch-mode.js';
import type { SessionEngine, SessionMode, SessionRecord } from '../types.js';
import { recordedSessionMode } from './acp-recorded-mode.js';

/** `mode`: the start names it; none: the engine's own default stands. `codexPreset`: the exact preset of a Codex start. */
export interface CarriedPermission { mode?: SessionMode; codexPreset?: CodexPreset }

/** Codex's presets, the one that lets it do least first. */
const NARROW_FIRST: readonly CodexPreset[] = ['read-only', 'agent', 'agent-full-access'];
const isPreset = (v: string | undefined): v is CodexPreset => NARROW_FIRST.includes(v as CodexPreset);

export async function carriedPermission(
  old: Pick<SessionRecord, 'engine' | 'mode' | 'modeChosen' | 'modeFromImport' | 'human_note' | 'acpConfig' | 'acpStartMode'>,
  engine: SessionEngine, host: string,
): Promise<CarriedPermission> {
  let recorded = recordedSessionMode(old);
  const presetNow = old.acpConfig?.mode;
  // The session's own approval control changes the preset, never the record's mode: a session set back
  // to asking there is one that asks.
  const repicked = old.acpStartMode !== undefined && presetNow !== old.acpStartMode;
  if (isAcpEngine(old.engine) && recorded.mode !== 'plan' && presetNow && ACP_ASKING_MODE_VALUES.includes(presetNow)
    && (recorded.mode === 'bypass' || repicked)) recorded = { mode: 'default', chosen: true };
  const named = recorded.chosen ? { mode: recorded.mode } : {};
  if (engineCaps(engine).approvalPresets) {
    const hadPreset = engineCaps(old.engine).approvalPresets === true;
    const before = hadPreset
      ? isPreset(presetNow) ? presetNow : recorded.mode === 'bypass' ? 'agent-full-access' : 'agent'
      : isAcpEngine(old.engine) && !recorded.chosen && recorded.mode === 'default' ? 'agent' : undefined;
    if (!before) return named;
    // Picked for this session (its start named it, or its own control did): exactly that, on any host.
    const picked = hadPreset && (old.modeChosen === true || (isPreset(presetNow) && presetNow !== old.acpStartMode));
    // Full access picked in the session's control over a start that asked: its mode says so too, or the start undoes it.
    if (picked) return { ...(before === 'agent-full-access' && recorded.mode === 'default' ? { mode: 'bypass' as const } : named), codexPreset: before };
    // Taken from a setting or the default: what the new host's own config.toml says, when that lets it do less.
    const { chosenCodexPreset } = await import('../../providers/codex-launch-mode.js');
    const there = await chosenCodexPreset(host, { retry: true });
    const own = there.source === 'settings' && there.preset ? there.preset : before;
    return { ...(recorded.mode === 'plan' ? named : {}), codexPreset: NARROW_FIRST[Math.min(NARROW_FIRST.indexOf(before), NARROW_FIRST.indexOf(own))] };
  }
  // Another ACP engine starts in bypass when nothing is named: a session that asked goes on asking.
  if (isAcpEngine(engine) && isAcpEngine(old.engine) && recorded.mode === 'default') return { mode: 'default' };
  return named;
}
