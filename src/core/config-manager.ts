import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import { log } from '../logging/index.js';
import { CONFIG_FILE, WALNUT_HOME } from '../constants.js';
import {
  VALID_PRIORITIES,
  type Config,
  type PushTokenEntry,
  type TaskPriority,
} from './types.js';
import { MODEL_CATALOG } from '../model/providers/model-catalog.js';
import { KNOWN_PROVIDERS } from '../model/providers/defaults.js';
import { scanSshConfig, type DiscoveredHost } from './ssh-config-scanner.js';
import { cloneYamlData, copyConfigDoc, copyPlanOf, type CopyPlan } from './config-file-io.js';
import { realSshReachAllowed } from '../lib/real-ssh-guard.js';
import { getCloudBoxState, injectCloudBoxHost, withoutCloudBoxHost } from './hosts/cloud-box-host.js';
import { isFollower, isHostReplicaProgram } from './server-role.js';
import { COMPANION_ALIAS, migrateLegacyCompanionKeep } from './replication/companion-keep.js';
import { applyFoundHostAnswers, askingAboutFoundHosts, mergeFoundHosts } from './hosts/found-hosts.js';
import { keepNotOfferedRows } from './hosts/found-host-offer.js';
import { withoutAddresslessNewHosts } from './net/net-hosts.js';
import { marksOf } from './hosts/shared-marks.js';
import { newHostsKeepNoNotes } from './hosts/new-host-keep.js';
import { noteRequestTagConfig } from './sessions/request-tag.js';
import { deepFreeze } from '../utils/json-kept.js';
import { copyCallerCounter } from './observability/memory-ledger.js';
import { firstRunStampAllowed, homeHoldsWork, stampFirstRun } from './first-run.js';
import { writeConfigSection, type ConfigWriteOptions } from './config-section-write.js';
import { dropCopyOnlyConfigKeys, isCopyOnlyConfigKey } from './replication/copy-only-keys.js';
import { noteLeaderMachine } from './replication/needs-leader.js';
import { setExperimentConfigReader } from './experimental-cache.js';
import { readingConfigKept, withConfigReadKept } from './config-memory.js';
import { runExperimentIds, THREADS_BY_RUN, THREADS_EXPERIMENT, withoutRunMark } from './experimental.js';
import {
  dumpConfig,
  modifyConfigDoc,
  readConfigDoc,
  refreshConfigBackup,
  withWriteLock,
  writeConfigWithBackup,
} from './config-store.js';
export {
  ConfigBusyError,
  ConfigUnreadableError,
  _configRepairIdleForTest,
  _resetWriteLockForTest,
  _setBeforeConfigCommitForTest,
  _setConfigTimingsForTest,
  announceConfigWritten,
  configContentHash,
  isOwnConfigWrite,
  onConfigWritten,
  refreshConfigBackup,
  writeFileAtomic,
} from './config-store.js';

const DEFAULT_CONFIG: Config = {
  version: 1,
  user: {},
  // New tasks default to Inbox (no project) and stay local, so quick-add is
  // instant and never silently routed to an external sync target.
  // `platform: 'local'` makes the source explicit. Existing users keep whatever
  // `defaults` is already on disk (getConfig spreads parsed over DEFAULT_CONFIG),
  // so this never re-routes an established setup.
  defaults: { priority: 'none', platform: 'local' },
  provider: { type: 'claude-code' },
  // getConfig() spreads the parsed file OVER these defaults at the TOP level, so
  // anything put in this object is dropped by any config.yaml that has an `agent:`
  // section at all. Per-key defaults belong at their reader.
  agent: {},
};

// ── One-time config migration: category removal (project-only model) ────────

/**
 * Strip the retired category fields from a parsed config object, in place.
 *
 * Field-level and idempotent (same pattern as the boot seed):
 *   - `defaults.category`      → deleted (Inbox is now "no project")
 *   - `local.categories`       → deleted (whole `local` section goes with it)
 *   - `favorites.categories`   → deleted (`favorites.projects` already flat)
 *   - `ordering.categories` + nested `ordering.projects` map
 *                              → flat `ordering.projects: string[]`, expanded in
 *                                old category order, NOCASE-deduped
 *   - `plugins.jira.category`  → `plugins.jira.project`
 *
 * Returns true when something changed (i.e. the file needs rewriting).
 */
export function migrateConfigToProjectOnly(config: Record<string, unknown>): boolean {
  let changed = false;

  const defaults = config.defaults as Record<string, unknown> | undefined;
  if (defaults && 'category' in defaults) {
    delete defaults.category;
    changed = true;
  }

  if ('local' in config) {
    delete config.local;
    changed = true;
  }

  const favorites = config.favorites as Record<string, unknown> | undefined;
  if (favorites && 'categories' in favorites) {
    delete favorites.categories;
    changed = true;
  }

  const ordering = config.ordering as Record<string, unknown> | undefined;
  if (ordering && ('categories' in ordering || !Array.isArray(ordering.projects))) {
    const catOrder = Array.isArray(ordering.categories) ? (ordering.categories as unknown[]) : [];
    const nested = ordering.projects;
    const flat: string[] = [];
    const seen = new Set<string>();
    const push = (raw: unknown): void => {
      const name = typeof raw === 'string' ? raw.trim() : '';
      if (!name) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      flat.push(name);
    };
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const byCategory = nested as Record<string, unknown>;
      // Categories in their configured order first, then any leftover keys.
      const ordered = [
        ...catOrder.map((c) => (typeof c === 'string' ? c : '')),
        ...Object.keys(byCategory).filter(
          (k) => !catOrder.some((c) => typeof c === 'string' && c.toLowerCase() === k.toLowerCase()),
        ),
      ];
      for (const cat of ordered) {
        const key = Object.keys(byCategory).find((k) => k.toLowerCase() === cat.toLowerCase());
        if (!key) continue;
        const list = byCategory[key];
        if (Array.isArray(list)) for (const p of list) push(p);
      }
    } else if (Array.isArray(nested)) {
      for (const p of nested) push(p);
    }
    delete ordering.categories;
    ordering.projects = flat;
    changed = true;
  }

  // Generic across ALL plugin entries (not just jira): validateProjectSource and
  // seedProjectsFromConfig read plugins.<id>.project generically, so any plugin
  // still carrying the legacy `category` key would silently lose its name
  // reservation (observed in real configs on third-party sync plugins).
  const plugins = config.plugins as Record<string, unknown> | undefined;
  for (const entry of Object.values(plugins ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    const plugin = entry as Record<string, unknown>;
    if ('category' in plugin) {
      if (plugin.project === undefined && typeof plugin.category === 'string') {
        plugin.project = plugin.category;
      }
      delete plugin.category;
      changed = true;
    }
    // The retired local plugin's `categories` reservation list has no project-only
    // equivalent (Inbox is unclaimable by design) — drop it.
    if ('categories' in plugin) {
      delete plugin.categories;
      changed = true;
    }
  }

  return changed;
}

/**
 * config.yaml as stored (after the sidecar fallback), or null when it cannot be
 * read and parsed: missing with no backup, empty, or not a YAML mapping. For a
 * caller that must decide NOTHING on a broken file: getConfig never throws and
 * answers DEFAULT_CONFIG then, which reads as "no API keys, no rows". Unmerged
 * (no discovered hosts, no cloud box).
 */
export async function readStoredConfig(): Promise<Partial<Config> | null> {
  if (isHostReplicaProgram()) return (await import('./replication/kinds/config.js')).readConfigCopy() as Promise<Partial<Config> | null>;
  try {
    const read = await readConfigDoc();
    if (read.source === 'primary') return read.doc as Partial<Config>;
    // The backup stands in for a file that is gone or empty. A file that does not
    // parse holds the user's newest text, which the backup may not: decide nothing.
    if (read.source === 'backup' && (read.state === 'missing' || read.state === 'empty')) return read.doc as Partial<Config>;
    return null;
  } catch {
    return null;
  }
}

/** Configs replicaConfig answered with before the leader's settings came. */
const uncopiedConfigs = new WeakSet<object>();
/** The last config replicaConfig built, with the copies' versions it was asked at. */
let replicaBuilt: { key: string; config: Config; leaderMachine: unknown; copied: boolean } | null = null;

/**
 * getConfig() on a host replica (docs/plan/walnut-replica-servers-impl.md WP5), and what the
 * companion answers a session on its own machine from (replica/companion-own-reads.ts), whose
 * getConfig() is its own settings: the
 * Mac's config as the copy holds it (allowlisted keys only, replication/config-allowlist.ts)
 * over the defaults, the defaults alone before the first round. No ssh hosts merged,
 * no cloud box row: a replica reaches no host of its own. `favorites` is not in
 * the config copy (the allowlist drops it): it is the prefs copy's
 * (replication/kinds/prefs.ts), so every favorites read through getConfig() (the
 * project list, the phone's GET /api/v1/favorites, the notes routes) gets the
 * Mac's favorites, and none when that copy is not here.
 *
 * Built once per change of either copy (their versions, file-copy.ts: only this process writes
 * them), and every call gets its own copy of it (structuredClone, about 10 KB), so a caller that
 * changes its config changes no other's. A host replica asks for its config many times a
 * second while it starts.
 */
export async function replicaConfig(): Promise<Config> {
  const [configCopy, prefsCopy] = await Promise.all([import('./replication/kinds/config.js'), import('./replication/kinds/prefs.js')]);
  const key = `${configCopy.configCopyVersion()}:${prefsCopy.prefsCopyVersion()}`;
  let built = replicaBuilt?.key === key ? replicaBuilt : null;
  if (!built) {
    const [copy, favorites] = await Promise.all([configCopy.readConfigCopy(), prefsCopy.readFavoritesCopy()]);
    const { favorites: _never, ...copied } = (copy ?? {}) as Record<string, unknown>;
    const config = withMarksRead(normalizeReadConfig(withCopiedSession({ ...DEFAULT_CONFIG, ...copied, ...(favorites ? { favorites } : {}) } as Config)));
    // Under the versions it was asked at: a copy that changed during the reads is read again next time.
    built = replicaBuilt = { key, config, leaderMachine: copied.leader_machine, copied: copy !== null };
  }
  // What the replica's own words call the leader (replication/needs-leader.ts leaderWords).
  noteLeaderMachine(built.leaderMachine);
  const config = structuredClone(built.config);
  if (!built.copied) uncopiedConfigs.add(config);
  return config;
}

/**
 * The copy's session row leaves the user's two language settings out; the copy-only row
 * `user_languages` carries them (replication/config-allowlist.ts): folded back into `session` here,
 * once, so every reader of a replica's config reads them where the leader's does. The row stays on
 * the config too: its presence says this leader sends it (sessions/block-sources.ts).
 */
function withUserLanguages(config: Config): Config {
  const row = config.user_languages;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return config;
  const session = { ...(config.session ?? {}) } as NonNullable<Config['session']>;
  delete session.reply_language;
  delete session.outward_language;
  if (typeof row.reply_language === 'string') session.reply_language = row.reply_language;
  if (row.outward_language && typeof row.outward_language === 'object') session.outward_language = row.outward_language;
  return { ...config, session };
}

/** The user's language settings and his two Codex settings, each a copy-only row of its own, folded back into `session`. */
function withCopiedSession(config: Config): Config {
  const read = withUserLanguages(config);
  const codex = {
    ...(config.codex_provider_guard === true ? { codex_provider_guard: true } : {}),
    ...(config.codex_default_mode ? { codex_default_mode: config.codex_default_mode } : {}),
  };
  return Object.keys(codex).length > 0 ? { ...read, session: { ...(read.session ?? {}), ...codex } } : read;
}

/**
 * What every read of a stored config gets in memory (the Mac's config.yaml, or a
 * host replica's copy of it, which holds what the yaml holds): retired fields
 * migrated, a legacy priority mapped to the 3-tier values, the model defaults
 * seeded. One function, so the two servers read the same config the same way.
 */
export function normalizeReadConfig(config: Config): Config {
  // In-memory field migration so readers never see retired category fields,
  // even before seedConfigDefaults() persists the cleanup.
  migrateConfigToProjectOnly(config as unknown as Record<string, unknown>);
  // The companion's keep choice where an older build kept it: read from cloud_bridge.
  migrateLegacyCompanionKeep(config as unknown as Record<string, unknown>);
  // Sanitize legacy priority values to new 3-tier system
  if (config.defaults?.priority && !(VALID_PRIORITIES as readonly string[]).includes(config.defaults.priority)) {
    const p = config.defaults.priority as string;
    config.defaults = { ...config.defaults };
    if (p === 'high') config.defaults.priority = 'immediate';
    else if (p === 'medium' || p === 'low') config.defaults.priority = 'backlog';
    else config.defaults.priority = 'none';
  }
  // Seed the main model from MODEL_CATALOG
  if (!config.agent?.main_model) {
    config.agent = { ...config.agent, main_model: (MODEL_CATALOG.bedrock ?? [])[0]?.id };
  }
  config.experimental = withRunExperiments(config.experimental);
  return config;
}

/** The run's own experiments (experimental.ts runExperimentIds: the test runs) set where this config never chose. */
export function withRunExperiments<T extends Config['experimental'] | undefined>(flags: T): T {
  const ids = runExperimentIds();
  if (ids.length === 0 || (flags !== undefined && (flags === null || typeof flags !== 'object'))) return flags;
  const unset = ids.filter((id) => typeof flags?.[id] !== 'boolean');
  if (unset.length === 0) return flags;
  // Threads on by the run alone: their parts keep the rule from before the one set (THREADS_BY_RUN).
  const byRun = unset.includes(THREADS_EXPERIMENT) ? { [THREADS_BY_RUN]: true } : {};
  return { ...flags, ...Object.fromEntries(unset.map((id) => [id, true])), ...byRun } as T;
}

/** Configs getConfig made up because config.yaml could not be read. */
const fallbackConfigs = new WeakSet<object>();
/** The ones of them made up because there is no config.yaml and no backup of one: a first run. */
const firstRunConfigs = new WeakSet<object>();

/**
 * True for the defaults of an install that has no config.yaml yet. A fallback config too, but its
 * switches are a real reading: nobody chose anything, so each is at its default.
 */
export function isFirstRunConfig(config: object): boolean {
  return firstRunConfigs.has(config);
}

/** Are this config's experiment switches a reading of what the user chose (never one made up over an unreadable file)? */
export function readsSwitches(config: object): boolean {
  return !isFallbackConfig(config) || isFirstRunConfig(config);
}

/**
 * True for the defaults getConfig answers with when config.yaml could not be
 * read (or the backup it answers with while config.yaml does not parse): its
 * `hosts` says nothing sure about which hosts exist, so a caller that acts on a
 * host being gone must not act on it.
 */
export function isFallbackConfig(config: object): boolean {
  return fallbackConfigs.has(config);
}

/**
 * Do this config's `hosts` and `shared_hosts` say what the user set? Not one made up over an unreadable
 * file, nor a replica's before the leader's settings came. A first run does: nobody set anything yet.
 */
export function readsHostSettings(config: object): boolean {
  return (!isFallbackConfig(config) || isFirstRunConfig(config)) && !uncopiedConfigs.has(config);
}

/** What getConfig answers for a parsed config.yaml, made on a copy of it. */
function mergedConfig(doc: Record<string, unknown>, discovered: ReadonlyMap<string, DiscoveredHost> | null): Config {
  const config = normalizeReadConfig({ ...DEFAULT_CONFIG, ...cloneYamlData(doc) as unknown as Config });
  // A key only the config copy says (a host replica's) means nothing in the leader's own file.
  dropCopyOnlyConfigKeys(config);
  mergeSshDiscoveredHosts(config, discovered);
  // The paired cloud box, reached over the daemon tunnel (in memory only:
  // saveConfig / updateConfig strip it again, see withoutCloudBoxHost).
  injectCloudBoxHost(config, isFollower());
  return withMarksRead(config);
}

/** `shared_hosts` as it counts, once every row it may name is there: what the settings page and every rule read (hosts/shared-marks.ts). */
function withMarksRead(config: Config): Config {
  if (config.shared_hosts !== undefined) config.shared_hosts = marksOf(config.shared_hosts, config.hosts);
  return config;
}

/**
 * The merged config kept for what it was made from, and a copy of it for each caller. The merge walks
 * every host, and each caller of getConfig walked them again: with 186 of them a wave of reads held
 * the event loop 1.6 s, most of it in that walk (2026-12-31 01:11Z).
 */
let kept: { from: readonly unknown[]; config: Config; plan: CopyPlan; view?: Config } | null = null;
let merges = 0;
/** Tests: how many times a config was merged with its hosts. */
export const _configMergesForTesting = (): number => merges;
function copyOfMerged(doc: Record<string, unknown>, discovered: ReadonlyMap<string, DiscoveredHost> | null, view = false): Config {
  // Everything the merge reads beside constants: the file's parse, ~/.ssh/config's, the companion as
  // last known (each replaced whole when it changes), this server's role, the run's experiments, the model a config with none gets.
  const from = [doc, discovered, getCloudBoxState(), isFollower(), runExperimentIds().join(), (MODEL_CATALOG.bedrock ?? [])[0]?.id];
  if (!kept || kept.from.some((v, i) => v !== from[i])) {
    const config = mergedConfig(doc, discovered);
    merges++;
    kept = { from, config, plan: copyPlanOf(config as unknown as Record<string, unknown>) };
  }
  // One frozen copy for every caller that only reads (getConfig `view`).
  if (view) {
    if (!kept.view) {
      const all = copyConfigDoc(kept.config, kept.plan);
      void Object.values(all); // Every section copied now: what is frozen holds values, no copy still to make.
      kept.view = deepFreeze(all);
    }
    return kept.view;
  }
  return copyConfigDoc(kept.config, kept.plan);
}

/** Who gets a copy of the config (a `view` copies nothing): `configReadBy` on every `memory sample` line. */
const noteConfigRead = copyCallerCounter('configRead', 16, 2);

const leaderConfigScope = new AsyncLocalStorage<true>();

/**
 * `fn` reads the leader's config (the copy, replicaConfig) where it asks for this server's: the cloud
 * companion building what a host of the leader's would get, the start of a session on its own
 * machine (leader/start-here.ts). Everything else in this process goes on reading its own.
 */
export function withLeaderConfig<T>(fn: () => Promise<T>): Promise<T> {
  return leaderConfigScope.run(true, fn);
}

/**
 * Read config.yaml. Returns default config if file doesn't exist.
 * Also merges auto-discovered SSH hosts.
 * `view`: for a caller that only reads, on a path that runs for every host or file read. It gets one
 * frozen config shared with the others and copies nothing; a reader of `hosts` copied every host of it.
 */
export async function getConfig(o: { view?: boolean } = {}): Promise<Config> {
  if (!o.view) noteConfigRead();
  if (isHostReplicaProgram() || leaderConfigScope.getStore()) return replicaConfig();
  try {
    const read = await readConfigDoc({ shared: true });
    if (read.source === 'none') throw new Error('no config file and no backup');
    if (read.source === 'broken') throw new Error(`config.yaml is ${read.state}${read.error ? `: ${read.error}` : ''}`);
    // The ~/.ssh/config hosts. A server under test reads no real ~/.ssh/config: its hosts would be
    // swept over real ssh at startup (src/lib/real-ssh-guard.ts).
    // No ssh config is a new empty map at each scan: null, so what is kept (copyOfMerged) stays kept.
    const scan = realSshReachAllowed() ? await scanSshConfig() : null;
    const discovered = scan?.size ? scan : null;
    // The backup answering for the file is read afresh each time: its config is this caller's own.
    const config = read.source === 'primary' ? copyOfMerged(read.doc, discovered, o.view) : mergedConfig(read.doc, discovered);
    // A backup answering for a file that does not parse runs the system on the
    // last good settings, but says nothing about what the user's newest text
    // holds: a caller that acts on something being absent must not act on it.
    if (read.source === 'backup' && read.state !== 'missing' && read.state !== 'empty') fallbackConfigs.add(config);
    // The Claude Code spawn path reads this switch synchronously (sessions/request-tag.ts). Only from a
    // read of the file: a kept read (config-kept.ts) may answer an older text, and this switch decides
    // what leaves this machine (the task and project headers of a session's requests).
    if (!readingConfigKept()) noteRequestTagConfig(config);
    return config;
  } catch (err) {
    // Was log.debug — invisible in prod, which is precisely why a wiped
    // config.yaml went unnoticed for hours twice (2026-07-25 voice input,
    // 2026-07-26 `host "<alias>" not found`). Falling back to defaults is only correct on
    // a genuine first run; any other time it means settings that exist nowhere
    // else are gone, so say so at a level that shows up.
    const firstRun = err instanceof Error && err.message === 'no config file and no backup';
    const detail = { error: err instanceof Error ? err.message : String(err), configFile: CONFIG_FILE };
    if (firstRun) log.session.info('config-manager: no config.yaml and no backup — first run, using defaults', detail);
    else log.session.error('config-manager: config.yaml UNREADABLE and backup did not cover it — falling back to DEFAULTS. Machine-local settings (hosts/plugins/stt/provider) are missing until this is fixed.', detail);
    // Spread DEFAULT_CONFIG.agent — do NOT replace the object, so a key added to
    // the defaults keeps surviving this path. Dropping one here reads to the user
    // as an unrelated outage: on 2026-08-28 06:03 a lost `agent:` section sent one
    // turn at credentials this box does not keep, and the phone reported "Could
    // not load credentials from any providers".
    const fallback: Config = {
      ...DEFAULT_CONFIG,
      agent: { ...DEFAULT_CONFIG.agent, main_model: (MODEL_CATALOG.bedrock ?? [])[0]?.id },
      experimental: withRunExperiments(DEFAULT_CONFIG.experimental),
    };
    fallbackConfigs.add(fallback);
    if (firstRun) firstRunConfigs.add(fallback);
    return fallback;
  }
}

/**
 * getConfig's `experimental`, for the experiment switches (experimental-cache.ts): config.yaml read
 * as getConfig reads it, its parse taken as kept (read only), not a copy of the whole config made
 * and merged with the hosts for one section. A Threads read made about 9 config reads, nearly all of
 * them switches, each a whole getConfig: 3 to 5 ms of a 110 ms read on his data (2026-12-14). A
 * replica, no file and a file no backup covers go through getConfig itself.
 */
export async function experimentalConfig(): Promise<{ experimental?: Config['experimental'] }> {
  if (isHostReplicaProgram() || leaderConfigScope.getStore()) return getConfig();
  try {
    const read = await readConfigDoc({ shared: true });
    // The file, or the backup answering for it (as getConfig reads them both); none or broken: getConfig.
    if (read.source === 'primary' || read.source === 'backup') {
      // getConfig keeps the request tag switch from every read of the file; this read is one too (a
      // kept read is not: see getConfig).
      if (!readingConfigKept()) noteRequestTagConfig(read.doc);
      const flags = read.doc.experimental;
      // A copy of the section (the parse is shared); anything else as getConfig hands it on.
      return { experimental: withRunExperiments((flags && typeof flags === 'object' ? { ...flags } : flags) as Config['experimental']) };
    }
  } catch { /* getConfig says why */ }
  return getConfig();
}

// The experiment switches server code reads through experimental-cache.ts read this config.
setExperimentConfigReader(experimentalConfig, () => withConfigReadKept(experimentalConfig));

/**
 * Merge the ~/.ssh/config hosts into config.hosts (core/hosts/found-hosts.ts): a
 * found host is listed, and once the server asks it waits for the person's yes
 * before anything dials it. A found host already written follows ~/.ssh/config for
 * every field the person did not change in Walnut (`scanned` on the row); any other
 * entry is never touched, and a found host is skipped when its alias, or its hostname
 * with the same port, already exists in config (the user's entry IS that machine).
 * Then the read rule: a found host without the yes is off.
 */
function mergeSshDiscoveredHosts(config: Config, discovered: ReadonlyMap<string, DiscoveredHost> | null): void {
  // `companion` names the cloud companion (replication/companion-keep.ts): no host takes it.
  if (discovered) mergeFoundHosts(config, discovered, { reserved: new Set([COMPANION_ALIAS]), asking: askingAboutFoundHosts(config) });
  applyFoundHostAnswers(config.hosts);
}


/**
 * Write config object to config.yaml (full replacement).
 *
 * WARNING: This replaces the entire file. Use `updateConfig()` for partial updates
 * to avoid accidentally dropping unmentioned sections.
 */
export async function saveConfig(config: Config): Promise<void> {
  return withWriteLock(async () => {
    // A caller that read config through getConfig() holds the injected cloud
    // box row; it is never persisted.
    const hosts = withoutCloudBoxHost(config.hosts);
    const toWrite = (hosts === config.hosts ? { ...config } : { ...config, hosts }) as Config;
    // Nor a test run's own Threads (withRunExperiments).
    if (toWrite.experimental) toWrite.experimental = withoutRunMark(toWrite.experimental);
    migrateLegacyCompanionKeep(toWrite as unknown as Record<string, unknown>);
    dropCopyOnlyConfigKeys(toWrite);
    await writeConfigWithBackup(dumpConfig(toWrite as unknown as Record<string, unknown>));
  });
}

/**
 * Partial config update: read, merge, write. Top-level keys left out are kept.
 * A section of fixed fields (`session`, `defaults`, ...) merges one level deep:
 * the keys sent replace the stored ones, keys left out are kept, and a key sent
 * as `null` (or `undefined`) is removed; objects below that level are replaced
 * whole. A map of named entries (`hosts`, `providers`, `plugins`, ...) is replaced
 * by the map sent, unless `mergeEntries` (a writer that does not hold the whole map)
 * merges it by entry. The table and its reasons: config-section-write.ts.
 * `wholeSections` writes each section as sent (an older web client's write).
 *
 * The base is config.yaml as it stands after any save in flight lands (modifyConfigDoc):
 * merging into `{}` or into an older backup used to persist a config with every
 * unmentioned section (stt, hosts, plugins, tools) dropped, or roll back an edit the
 * user had just saved. A file that does not parse is refused, never replaced.
 */
export async function updateConfig(partial: Partial<Config>, opts: ConfigWriteOptions = {}): Promise<void> {
  // One switch of `shared_hosts` is written over the marks as they are read: a list or another letter case stays what it marks.
  const rows = partial.shared_hosts === undefined ? undefined : (await getConfig({ view: true })).hosts;
  const marks = partial.shared_hosts === undefined && partial.hosts === undefined ? null : await (await import('./hosts/shared-host.js')).marksWriter();
  // The machines switched off are the user's own: under each of their names, whichever one the mark was written by.
  const own = opts.wholeSections ? [] : Object.entries(partial.shared_hosts ?? {}).filter(([, on]) => !on).map(([name]) => name);
  await modifyConfigDoc((existing) => {
    // The companion's keep choice where an older build kept it moves to cloud_bridge
    // first, so a partial that replaces `hosts` or `cloud_bridge` never drops it.
    migrateLegacyCompanionKeep(existing);
    const hostsBefore = existing.hosts && typeof existing.hosts === 'object' ? existing.hosts as Record<string, unknown> : undefined;
    for (const [key, value] of Object.entries(partial)) {
      // A key only the config copy says is never written here (replication/copy-only-keys.ts).
      if (isCopyOnlyConfigKey(key)) continue;
      // The flags a reader got from getConfig carry a test run's own Threads (withRunExperiments): never stored.
      const sent = key === 'experimental' ? withoutRunMark(value) : value;
      const read = key === 'shared_hosts' ? marksOf(existing[key], { ...rows, ...existing.hosts as Config['hosts'] }) : existing[key];
      const stored = key === 'shared_hosts' && own.length && read && marks ? marks.unmark(read as Record<string, boolean>, own) : read;
      if (sent !== undefined) existing[key] = writeConfigSection(key, stored, sent, opts);
    }
    migrateLegacyCompanionKeep(existing);
    dropLegacyBucketBesideDestination(existing);
    // A whole `hosts` map sent back from a getConfig() read carries the
    // injected cloud box row; it must never reach config.yaml.
    if (existing.hosts && typeof existing.hosts === 'object') {
      existing.hosts = withoutCloudBoxHost(existing.hosts as Record<string, unknown>);
      // A found host's not Linux mark, which no editor carries, stays on the row as stored now
      // (core/hosts/found-host-offer.ts): a save never offers the host again.
      if (partial.hosts !== undefined) existing.hosts = keepNotOfferedRows(existing.hosts as Record<string, unknown>, hostsBefore);
      // A merged write patches hosts; it never makes one with no address (net-hosts.ts).
      if (partial.hosts !== undefined && opts.mergeEntries) existing.hosts = withoutAddresslessNewHosts(existing.hosts as Record<string, unknown>, hostsBefore);
      // A host this write adds keeps no copy of the notes unless its row says so (new-host-keep.ts).
      if (partial.hosts !== undefined) existing.hosts = newHostsKeepNoNotes(existing.hosts as Record<string, unknown>, hostsBefore, existing.experimental);
      // A marked row this write takes away leaves its mark to the other names of its machine (hosts/shared-host.ts).
      if (partial.hosts !== undefined) marks?.carry(existing, hostsBefore as Config['hosts']);
    }
    return { write: true, result: undefined };
  });
  if (own.length) await marks?.done(own);
}

/**
 * Encrypted backups (`backup.destination`) never keep the legacy mirror's
 * `backup.bucket` beside them: an older Walnut reads only `bucket`, and would
 * upload the data home to it unencrypted.
 */
function dropLegacyBucketBesideDestination(doc: Record<string, unknown>): void {
  const backup = doc.backup as Record<string, unknown> | undefined;
  if (backup && typeof backup === 'object' && backup.destination && 'bucket' in backup) {
    const { bucket: _bucket, ...rest } = backup;
    doc.backup = rest;
  }
}

/** Atomically patch one Plugin namespace without replacing sibling settings. */
export async function updatePluginConfig(
  pluginId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await patchPluginConfig(pluginId, patch)).config;
}

/**
 * updatePluginConfig, also saying whether the section changed: a patch with the values it
 * already has (a plugin re-applying its settings at every reload) writes nothing, and its
 * caller sends no config:changed to every client.
 */
export async function patchPluginConfig(
  pluginId: string,
  patch: Record<string, unknown>,
): Promise<{ config: Record<string, unknown>; changed: boolean }> {
  return editPluginConfig(pluginId, (current) => ({ ...current, ...patch }))
}

/**
 * Read-modify-write one Plugin namespace under the config write lock: `edit` gets the stored
 * section (`{}` when there is none) and returns the next one, or null to write nothing. It may
 * run again when config.yaml changed between the read and the write (modifyConfigDoc), so it
 * must be a pure function of what it is given.
 */
export async function editPluginConfig(
  pluginId: string,
  edit: (current: Record<string, unknown>) => Record<string, unknown> | null,
): Promise<{ config: Record<string, unknown>; changed: boolean }> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pluginId)) throw new Error(`Invalid plugin id: ${pluginId}`);
  return modifyConfigDoc<{ config: Record<string, unknown>; changed: boolean }>((existing) => {
    const plugins = existing.plugins && typeof existing.plugins === 'object' && !Array.isArray(existing.plugins)
      ? { ...(existing.plugins as Record<string, Record<string, unknown>>) }
      : {};
    const had = plugins[pluginId] && typeof plugins[pluginId] === 'object';
    const current = had ? plugins[pluginId] : {};
    const next = edit(structuredClone(current));
    if (next === null) return { write: false, result: { config: current, changed: false } };
    const changed = !had || !isDeepStrictEqual(current, next);
    if (!changed) return { write: false, result: { config: next, changed } };
    plugins[pluginId] = next;
    existing.plugins = plugins;
    return { write: true, result: { config: next, changed } };
  });
}

/**
 * Where one plugin's jobs run (`plugin_jobs.<id>.run_on`, src/core/plugin-jobs/):
 * a host key, or `''` for this computer (the entry is then removed).
 */
export async function setPluginJobsRunOn(pluginId: string, runOn: string): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(pluginId)) throw new Error(`Invalid plugin id: ${pluginId}`);
  await modifyConfigDoc((existing) => {
    const all = existing.plugin_jobs && typeof existing.plugin_jobs === 'object' && !Array.isArray(existing.plugin_jobs)
      ? { ...(existing.plugin_jobs as Record<string, Record<string, unknown>>) }
      : {};
    if (!runOn || runOn === '__local__') delete all[pluginId];
    else all[pluginId] = { ...(all[pluginId] ?? {}), run_on: runOn };
    if (Object.keys(all).length > 0) existing.plugin_jobs = all;
    else delete existing.plugin_jobs;
    return { write: true, result: undefined };
  });
}

/**
 * Atomically patch one host's `server` section (`hosts.<key>.server`, the server
 * this Mac keeps on that host: core/host-server/). Each patched key replaces
 * its value; `expose` is replaced whole. Throws for a host config.yaml does not
 * name. Returns the section as written.
 */
export async function updateHostServerConfig(
  hostKey: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return modifyConfigDoc((existing) => {
    const hosts = existing.hosts && typeof existing.hosts === 'object' && !Array.isArray(existing.hosts)
      ? { ...(existing.hosts as Record<string, Record<string, unknown>>) }
      : {};
    const host = hosts[hostKey];
    if (!host || typeof host !== 'object') throw new Error(`No host named ${hostKey} in config.yaml`);
    const current = host.server && typeof host.server === 'object' ? host.server as Record<string, unknown> : {};
    const next: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (v === null) delete next[k];
      else next[k] = v;
    }
    hosts[hostKey] = { ...host, server: next };
    existing.hosts = hosts;
    return { write: true, result: next };
  });
}

/**
 * Atomically delete one Plugin namespace (`plugins.<id>`), settings and all. A no-op, with
 * no write, when the key is not there. Returns whether a key was removed.
 *
 * What "remove" means for a plugin that ships in the bundled store: without the key its
 * folder is not installed, so discovery skips it again on every later boot.
 */
export async function removePluginConfig(pluginId: string): Promise<boolean> {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(pluginId)) throw new Error(`Invalid plugin id: ${pluginId}`);
  return modifyConfigDoc((existing) => {
    const plugins = existing.plugins && typeof existing.plugins === 'object' && !Array.isArray(existing.plugins)
      ? { ...(existing.plugins as Record<string, unknown>) }
      : null;
    if (!plugins || !(pluginId in plugins)) return { write: false, result: false };
    delete plugins[pluginId];
    existing.plugins = plugins;
    return { write: true, result: true };
  });
}

/**
 * Atomically read-modify-write `push_tokens` under the config write lock.
 *
 * `updateConfig` only locks the WRITE, so a caller that reads the array with
 * `getConfig()`, edits it, and passes the whole array back races every other
 * push writer: two phones registering at once, or a foreground lease renewal
 * landing beside a preference change, and one of them is silently lost. There
 * are four such writers (register, unregister, preferences, active), so the
 * read has to happen inside the same lock as the write.
 *
 * `mutate` receives the current rows and returns the next ones, or null to make
 * the whole thing a no-op (no write, no backup churn). It runs again when
 * config.yaml changed between the read and the write (modifyConfigDoc), so a
 * count it keeps starts from zero inside it.
 */
export async function updatePushTokens(
  mutate: (tokens: PushTokenEntry[]) => PushTokenEntry[] | null,
): Promise<PushTokenEntry[]> {
  return modifyConfigDoc((existing) => {
    const current = Array.isArray(existing.push_tokens)
      ? (existing.push_tokens as PushTokenEntry[])
      : [];
    const next = mutate(current);
    if (next === null) return { write: false, result: current };
    existing.push_tokens = next;
    return { write: true, result: next };
  });
}

/**
 * Read-modify-write the whole stored mapping, for a migration that must delete or
 * move keys anywhere (updateConfig writes section by section). `mutate` edits the mapping
 * in place and returns whether it changed anything; nothing is written otherwise.
 */
export async function migrateStoredConfig(mutate: (doc: Record<string, unknown>) => Promise<boolean> | boolean): Promise<boolean> {
  return modifyConfigDoc(async (doc) => {
    const changed = await mutate(doc);
    return { write: changed, result: changed };
  });
}

/**
 * One-time migration: strip the retired category fields from config.yaml on disk.
 *
 * Full-file rewrite (not `updateConfig`, which writes section by section and
 * has no way to DELETE a whole section such as `local:`). Runs before the boot seed at
 * startup; idempotent, so a second run is a cheap parse + no write.
 */
export async function migrateConfigFileToProjectOnly(): Promise<boolean> {
  // A replica migrates nothing: its config is the Mac's copy, already migrated there.
  if (isHostReplicaProgram()) return false;
  try {
    return await migrateStoredConfig((parsed) => {
      const projectOnly = migrateConfigToProjectOnly(parsed);
      const companionKeep = migrateLegacyCompanionKeep(parsed);
      if (projectOnly || companionKeep) log.session.info('config-manager: migrated config.yaml', { projectOnly, companionKeep });
      return projectOnly || companionKeep;
    });
  } catch (err) {
    log.session.warn('config-manager: skipping project-only migration, config unreadable', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Does the seed below belong in this stored config? Only when Walnut's own calls run
 * on a Claude provider: none named (the default is Claude Code, else Bedrock), or one
 * whose protocol serves the Claude catalog. Exported for the ratchet.
 */
export function seedsClaudeDefaults(doc: Record<string, unknown>): boolean {
  const agent = doc.agent as { main_provider?: unknown } | undefined;
  const name = typeof agent?.main_provider === 'string' ? agent.main_provider.trim() : '';
  if (!name) return true;
  const providers = doc.providers as Record<string, { api?: unknown }> | undefined;
  const api = providers?.[name]?.api ?? KNOWN_PROVIDERS[name]?.api;
  return CLAUDE_CATALOG_PROTOCOLS.has(String(api));
}

/** Protocols whose models are the Claude catalog the seed lists. */
export const CLAUDE_CATALOG_PROTOCOLS: ReadonlySet<string> = new Set(['bedrock', 'anthropic-messages', 'claude-cli']);

/**
 * One-time seed: write the defaults (agent.main_model, provider, ...) into a
 * config.yaml that was never seeded. Called at startup from init.ts.
 */
export async function seedConfigDefaults(): Promise<void> {
  if (isHostReplicaProgram()) return;
  await migrateConfigFileToProjectOnly();
  // A fresh install (nothing stored yet, and no one's work in the data home) asks the
  // first-run questions (core/first-run.ts). Read before the lock: the check is async.
  const mayStamp = firstRunStampAllowed(process.env, isFollower()) && !(await homeHoldsWork(WALNUT_HOME));
  try {
    await modifyConfigDoc((existing) => {
      const stamped = mayStamp && stampFirstRun(existing);
      // Seeded already by an older seed, which marked the file with the retired
      // agent-form model list (available_models).
      const agent = existing.agent as { main_model?: unknown; available_models?: unknown } | undefined;
      if (agent && typeof agent === 'object' && agent.available_models !== undefined) {
        return { write: stamped, result: undefined };
      }
      // The seed is the Claude default set (a Claude main model, `provider: claude-code`).
      // A file that picked another main provider (Ollama, OpenAI, a local server) keeps
      // only what its user wrote (2026-10-30: a Path D config grew 13 Claude ids).
      if (!seedsClaudeDefaults(existing)) return { write: stamped, result: undefined };
      // Seeded from the stored file itself, inside the lock, so a save that landed
      // after boot began is what gets the defaults, not an older read of it.
      const config = normalizeReadConfig({ ...DEFAULT_CONFIG, ...structuredClone(existing) } as Config);
      // Field by field, so a file the user wrote by hand (only a main model, say)
      // still gets the rest, and a seeded file is never written again.
      const seeded = { version: config.version, user: config.user, defaults: config.defaults, provider: config.provider };
      let changed = stamped;
      if (!(agent && typeof agent === 'object' && agent.main_model !== undefined)) { existing.agent = config.agent; changed = true; }
      for (const [key, value] of Object.entries(seeded)) {
        if (value !== undefined && existing[key] === undefined) { existing[key] = value; changed = true; }
      }
      return { write: changed, result: undefined };
    });
  } catch (err) {
    // A config.yaml that does not parse stays as the user left it; boot goes on
    // with what getConfig answers (the backup, else the defaults).
    log.session.error('config-manager: could not seed config defaults', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  // An edit made while Walnut was not running reaches the sidecar too.
  await refreshConfigBackup().catch(() => false);
}
