/**
 * The sign-ins trigger checks read through, as the user named them once (config
 * `trigger_sign_ins`), sent to each host with its defs (TriggerDef.signIns). The host's Walnut
 * server reads a quiet or failed run of a check that names one while it is signed out as "could
 * not read" (providers/trigger-sign-in-core.ts), so no script has to say so itself (2026-12-21:
 * one watch said "no change" 257 times while its sign-in was out).
 *
 * signInsForHost reads the value last read (checkDefOf is sync); readTriggerSignIns reads the
 * config, before a compile.
 */
import { validateSignIns, type TriggerSignIn } from '../../providers/trigger-sign-in-core.js';

export interface TriggerSignInConfig { name: string; check: string; uses: string[]; hosts: string[]; except?: string[] }

let kept: TriggerSignInConfig[] = [];

/** Read the config's sign-ins now; keeps the last value when the config cannot be read. */
export async function readTriggerSignIns(): Promise<TriggerSignInConfig[]> {
  try {
    const { getConfig } = await import('../config-manager.js');
    const raw: unknown = (await getConfig({ view: true })).trigger_sign_ins;
    kept = Array.isArray(raw) ? raw.filter((s): s is TriggerSignInConfig => !!s && typeof s === 'object') : [];
  } catch { /* the last value read stands */ }
  return kept;
}

/**
 * The sign-ins a def of this host carries (malformed entries dropped), or undefined. `host`: its name,
 * or every name of that one machine. Only a sign-in that names it in `hosts`: a probe run where that sign-in never lives would say "signed out"
 * forever. `except`: the triggers that name its words without reading through it (its own watcher).
 */
export function signInsForHost(host: string | readonly string[], triggerId?: string, list: readonly TriggerSignInConfig[] = kept): TriggerSignIn[] | undefined {
  const names = typeof host === 'string' ? [host] : host;
  const mine = list.filter((s) => Array.isArray(s.hosts) && s.hosts.some((h) => names.includes(h))
    && !(triggerId && Array.isArray(s.except) && s.except.includes(triggerId)));
  return validateSignIns(mine.map((s) => ({ name: s.name, check: s.check, uses: s.uses })));
}

/** A fingerprint of the list: a config change that moves it pushes the triggers again. */
export function triggerSignInsKey(list: unknown): string {
  return JSON.stringify(Array.isArray(list) ? list : []);
}

/** Tests: set the list as if read. */
export function setTriggerSignIns(list: TriggerSignInConfig[]): void { kept = list; }
