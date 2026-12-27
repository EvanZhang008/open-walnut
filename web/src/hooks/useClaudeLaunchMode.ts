import { useEffect, useState } from 'react';
import { apiGet } from '@/api/client';
import { ENGINE_SETTINGS_CHANGED } from '@/api/engine-settings';
import { VALID_SESSION_MODE_IDS, isClaudeModelName, type SessionMode } from '@open-walnut/core';
import type { AutoLimitView } from '@/utils/auto-limit-words';

/**
 * The mode a Claude Code start that names none runs in on this host and folder (its own
 * settings, else Auto), as the server reads it (claude-launch-mode.ts).
 *
 * Never a guess: `undefined` = being read, `null` = the read failed and nothing is known. A pill
 * that said "Default mode" while the answer was on its way, after a refocus refetch or after a
 * failed read showed people a mode their settings never named (2026-12-10: a Mac whose settings
 * say bypassPermissions showed a new task's draft as "Default mode" while its busy page waited
 * on the answer). The last answer per host and folder is kept, in memory and in localStorage,
 * so a refetch never blanks it and a new draft in a folder read before shows its mode at once;
 * the new answer corrects it. Another folder's answer is never used: a project's own Claude Code
 * settings can name another mode. `model`: the start's, for Auto does not run on another maker's;
 * `autoLimit` says why Auto does not run here, whatever mode starts; a failed re-read keeps the last one.
 */
export function useClaudeLaunchMode(
  host: string | null | undefined, cwd: string | undefined, enabled: boolean, model?: string,
): { mode: SessionMode | null | undefined; autoLimit?: AutoLimitView } {
  return useEngineLaunchMode('claude', host, cwd, enabled, model);
}

/** The approval preset a Codex start that names no mode takes on this host (its config.toml, else
 *  `session.codex_default_mode`, else one that asks: codex-launch-mode.ts), and its Walnut mode. */
export function useCodexLaunchMode(
  host: string | null | undefined, enabled: boolean,
): { mode: SessionMode | null | undefined; preset?: string } {
  return useEngineLaunchMode('codex', host, undefined, enabled);
}

function useEngineLaunchMode(
  engine: 'claude' | 'codex', host: string | null | undefined, cwd: string | undefined, enabled: boolean, model?: string,
): { mode: SessionMode | null | undefined; autoLimit?: AutoLimitView; preset?: string } {
  // Only a name that is not Claude's changes the answer, so a pick among Claude's models reads nothing again.
  const other = model && model !== 'default' && !isClaudeModelName(model) ? model : undefined;
  const key = (engine === 'claude' ? '' : `${engine}:`) + launchModeKey(host, cwd) + (other ? `\n${other}` : '');
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const reload = () => setNonce(n => n + 1);
    const events = ['walnut:claude-default-mode-changed', ENGINE_SETTINGS_CHANGED, 'focus'];
    for (const name of events) window.addEventListener(name, reload);
    return () => { for (const name of events) window.removeEventListener(name, reload); };
  }, []);
  // The last read's outcome, a new object each time so an answer always draws (the mode itself
  // lands in the cache; null = that read failed).
  const [lastRead, setLastRead] = useState<{ key: string; mode: SessionMode | null } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    apiGet<{ mode: SessionMode; autoLimit?: AutoLimitView; preset?: string; degraded?: true }>(`/api/engines/${engine}/launch-mode`, {
      host: host || '__local__', ...(cwd ? { cwd } : {}), ...(other ? { model: other } : {}),
    }, { signal: controller.signal, timeoutMs: 7000 }).then(result => {
      if (controller.signal.aborted) return;
      if (!isSessionMode(result.mode)) { setLastRead({ key, mode: null }); return; }
      // Codex's config.toml on that host was not read: an earlier answer stands, and with none the mode is not known.
      if (result.preset && result.degraded) { setLastRead({ key, mode: null }); return; }
      rememberLaunchMode(key, result.mode);
      if (result.preset) presets.set(key, result.preset);
      if (result.autoLimit) limits.set(key, { ...result.autoLimit, ...(host && host !== '__local__' ? { host } : {}) });
      else limits.delete(key);
      setLastRead({ key, mode: result.mode });
    }, () => { if (!controller.signal.aborted) setLastRead({ key, mode: null }); });
    return () => controller.abort();
  }, [key, engine, host, cwd, other, enabled, nonce]);
  const read = lastRead?.key === key ? lastRead : null;
  // Codex's stored mode alone does not tell read-only from Agent: the pill waits for this page's own read.
  const mode = engine === 'codex' && !presets.has(key) ? undefined : loadKnown().get(key);
  return { mode: mode ?? (read?.mode === null ? null : undefined), autoLimit: limits.get(key), preset: presets.get(key) };
}

const STORE_KEY = 'walnut:claude-launch-modes';
/** Folders kept: enough for every folder a person starts tasks in, small enough to rewrite whole. */
const MAX_KEPT = 64;
let known: Map<string, SessionMode> | null = null;
/** Auto's limit per key, from this page's own reads. */
const limits = new Map<string, AutoLimitView>();
/** Codex's own preset per key, from this page's own reads (two presets share the mode 'default'). */
const presets = new Map<string, string>();

function launchModeKey(host: string | null | undefined, cwd: string | undefined): string {
  return `${host || '__local__'}\n${cwd ?? ''}`;
}

function isSessionMode(mode: unknown): mode is SessionMode {
  return typeof mode === 'string' && VALID_SESSION_MODE_IDS.has(mode);
}

function readStored(): Map<string, SessionMode> {
  const map = new Map<string, SessionMode>();
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as unknown;
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && isSessionMode(entry[1])) map.set(entry[0], entry[1]);
      }
    }
  } catch { /* unreadable storage: start empty */ }
  return map;
}

function loadKnown(): Map<string, SessionMode> {
  known ??= readStored();
  return known;
}

function rememberLaunchMode(key: string, mode: SessionMode): void {
  if (loadKnown().get(key) === mode) return;
  // Merge with what other windows stored since, newest last.
  const map = new Map([...readStored(), ...loadKnown()]);
  map.delete(key);
  map.set(key, mode);
  while (map.size > MAX_KEPT) map.delete(map.keys().next().value as string);
  known = map;
  try { localStorage.setItem(STORE_KEY, JSON.stringify([...map])); } catch { /* full or blocked: memory still holds it */ }
}
