/**
 * One experiment's switch as server code reads it: `now()` the value last read (sync, for a prompt
 * builder or a pure rule), `on()` the value read from the config now (a route right after Settings
 * changed it agrees), `set()` for the status sync, which reads every switch on each config change.
 * Server only: experimental.ts stays browser-safe, so this lives beside it.
 *
 * It never imports config-manager itself: config-manager hands it its reader when it loads
 * (setExperimentConfigReader). A module the fast CLI bundles (src/cli-fast.ts) reads a switch
 * through here (org/one-card.ts, via the ops catalog), and a literal import of config-manager
 * here took the whole server into dist/cli-fast.js (2,400 modules instead of about 250,
 * tests/scripts/cli-fast-bytecode.test.ts). Before config-manager loaded (or where a test mocks it,
 * so its own code never runs), on() loads it by a specifier built at run time, which no bundler
 * follows; in a bundle with no config-manager that load fails and on() keeps the last value read.
 */
import { experimentalEnabled, type ExperimentalFeatureId } from './experimental.js';
import { switchesMoved } from './switch-epoch.js';

type ExperimentalConfig = Parameters<typeof experimentalEnabled>[0];
let readConfig: (() => Promise<{ experimental?: ExperimentalConfig }>) | null = null;
/** The same read, allowed to take the config kept in memory (config-memory.ts): for a `kept` switch only. */
let readKeptConfig: (() => Promise<{ experimental?: ExperimentalConfig }>) | null = null;

// Built at run time so the bundler never follows it (a literal, even a dynamic import, would).
const CONFIG_MANAGER = ['.', 'config-manager.js'].join('/');

async function loadConfigManager(): Promise<{ experimental?: ExperimentalConfig }> {
  const mod = await import(/* @vite-ignore */ CONFIG_MANAGER) as { getConfig?: () => Promise<{ experimental?: ExperimentalConfig }> };
  if (typeof mod.getConfig !== 'function') throw new Error('config-manager has no getConfig');
  return mod.getConfig();
}

/** config-manager's getConfig, handed over when it loads (and its kept read); nothing else sets it. */
export function setExperimentConfigReader(read: () => Promise<{ experimental?: ExperimentalConfig }>, readKept?: () => Promise<{ experimental?: ExperimentalConfig }>): void {
  readConfig = read;
  readKeptConfig = readKept ?? null;
}

export interface ExperimentCache {
  now(): boolean;
  on(): Promise<boolean>;
  set(value: boolean): void;
  /** The value was set from a real reading of the config in this process (set), not the boot default. */
  known(): boolean;
  /** Back to the boot state: unknown, off (tests). */
  forget(): void;
}

/**
 * `kept`: on() may answer the switch as kept in memory (config-memory.ts), a few watch polls older
 * than an edit made outside this process at most (the bound is there), instead of reading config.yaml: only for a switch read on a
 * path a person waits on that changes layout or wording, never what is allowed. Each one is named in
 * tests/core/config-kept-guard.test.ts with why it may lag.
 */
export function experimentCache(id: ExperimentalFeatureId, opts: { kept?: true } = {}): ExperimentCache {
  let value = false;
  let read = false;
  // Every change of the value moves the switch epoch (switch-epoch.ts): a view kept over it is read again.
  const put = (v: boolean) => { if (v !== value) { value = v; switchesMoved(); } };
  return {
    now: () => value,
    set: (v) => { put(v); read = true; },
    known: () => read,
    forget: () => { put(false); read = false; },
    on: async () => {
      const read = (opts.kept ? readKeptConfig : null) ?? readConfig ?? loadConfigManager;
      try {
        put(experimentalEnabled((await read()).experimental, id));
      } catch { /* the last value read stands */ }
      return value;
    },
  };
}
