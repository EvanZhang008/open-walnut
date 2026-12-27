/**
 * The mode a session's record names, and whether a person or an agent chose it.
 *
 * Before 2026-11-05 every ACP start that named no mode recorded 'default' (a
 * hardcoded fallback in the ACP start), so on an ACP record a 'default' without
 * `modeChosen` tells nothing: it reads as Walnut's default (bypass), the mode such
 * a start runs in now, and never moves the adapter off full access or fails a
 * start. Every other value was named by someone (the fallback wrote only
 * 'default'), and `modeChosen` marks a 'default' that was. A Claude Code record's
 * mode is the one its CLI ran with, except the placeholder an import of a session
 * started outside Walnut wrote (imported-mode.ts): nobody chose that one either.
 *
 * An unchosen 'default' whose record keeps a preset that asks (the one its start took, or one
 * picked since) ran asking: it reads as 'default', so a resume never carries it on as bypass; what a
 * switch or a move takes over is carried-permission.ts.
 */
import { isAcpEngine } from '../agents/engine-registry.js';
import { ACP_ASKING_MODE_VALUES } from '../../providers/acp-permission-posture.js';
import { DEFAULT_SESSION_MODE, type SessionMode, type SessionRecord } from '../types.js';
import { importedModeUnchosen } from './imported-mode.js';

export function recordedSessionMode(
  record: Pick<SessionRecord, 'engine' | 'modeChosen' | 'modeFromImport' | 'human_note' | 'acpConfig' | 'acpStartMode'> & { mode?: SessionMode },
): { mode: SessionMode; chosen: boolean } {
  if (!record.mode) return { mode: DEFAULT_SESSION_MODE, chosen: false };
  if (importedModeUnchosen(record)) return { mode: DEFAULT_SESSION_MODE, chosen: false };
  if (isAcpEngine(record.engine) && record.mode === 'default' && record.modeChosen !== true) {
    const preset = record.acpConfig?.mode ?? record.acpStartMode;
    if (preset && ACP_ASKING_MODE_VALUES.includes(preset)) return { mode: 'default', chosen: false };
    return { mode: DEFAULT_SESSION_MODE, chosen: false };
  }
  return { mode: record.mode, chosen: true };
}
