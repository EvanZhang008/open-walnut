/**
 * How a write of one top-level config.yaml section lands (updateConfig, and so
 * PUT /api/config and every in-process writer).
 *
 * - `merge`: a section with fixed field names. The keys sent replace the stored
 *   keys, keys left out are kept, and a key sent as `null` (or, in process,
 *   `undefined`) is removed. Objects below the first level are replaced whole.
 *   So a write of `{ session: { skill_listing_desc_chars: 200 } }` must not
 *   replace the whole `session` section, which would silently drop every other
 *   stored session setting.
 * - `replace`: a map of entries the user or a plugin names (hosts, providers,
 *   plugins, ...). The map sent is the new map: an editor removes an entry by
 *   leaving it out (Settings, Remote Hosts; a Settings tab still on an older
 *   build; the install-plugin skill's read, merge, write of `plugins`), so a merge
 *   would bring a deleted host or provider back. Entries sent as `null` are
 *   removed too, so a writer may use either way.
 *
 * A value that is not a plain object (an array, a scalar, a top-level `null`)
 * is stored as sent, whatever the mode. A section this table does not know (a
 * key a newer Walnut wrote) merges.
 *
 * Older web clients: a Settings page from before this rule (a tab still open on
 * an older build, an older companion's page forwarded to the Mac) sends each
 * section whole and removes a key by leaving it out. PUT /api/config therefore
 * keeps writing an unmarked write from a browser page section by section whole
 * (`wholeSections`, exactly as before), and merges every other write: an agent's,
 * the CLI's, and a web client's that says so with CONFIG_MERGE_HEADER.
 *
 * Writes that are not from a page (`mergeEntries`: an agent's script, the CLI) merge
 * a `replace` map too, entry by entry and key by key inside each entry, and remove
 * only what is sent as `null`. Only an editor that holds the whole map (a Settings
 * page, an in-process read-modify-write) removes an entry by leaving it out.
 * Reason: a script that sends only `{ plugins: { one: { enabled } } }` does not know the
 * other entries, so a replace would drop every other plugin's settings and stop those
 * plugins from working.
 *
 * A list whose entries have a name of their own (LIST_ENTRIES) is such a map too: the same writers
 * change or add the entries they send, and remove one by its name with `remove: true`. Replaced
 * whole, a list written from an older copy dropped what another writer had added meanwhile.
 */
import type { Config } from './types.js';

/** A web client's write that wants the merge (PUT /api/config); value `merge`. */
export const CONFIG_MERGE_HEADER = 'x-walnut-config-write';

export type ConfigSectionWrite = 'merge' | 'replace';

export interface ConfigWriteOptions {
  /** An older web client's write: each section is stored as sent. */
  wholeSections?: boolean;
  /** A write from a writer that does not hold whole maps (not a page): maps merge too. */
  mergeEntries?: boolean;
}

/** Every top-level key of Config, classified (a new key is a type error until it is). */
export const CONFIG_SECTION_WRITE: { readonly [K in keyof Required<Config>]: ConfigSectionWrite } = {
  // Maps of named entries: removing an entry is leaving it out.
  providers: 'replace',
  engines: 'replace',
  plugins: 'replace',
  plugin_ai: 'replace',
  plugin_jobs: 'replace',
  hosts: 'replace',
  session_limits: 'replace',
  // One switch per host, written alone: a write names only the host it flips.
  shared_hosts: 'merge',
  placement_weights: 'replace',
  tag_display: 'replace',
  tag_links: 'replace',
  link_tags: 'replace',
  stt_corrections: 'replace',

  // Not objects: always stored as sent.
  version: 'replace',
  plugin_sources: 'replace',
  local_capabilities: 'replace',
  placement_min_disk_gb: 'replace',
  ssh_login_files: 'replace',
  ssh_login_hint: 'replace',
  sign_in_together: 'replace',
  ssh_cert_letter: 'replace',
  trigger_sign_ins: 'replace',
  host_service_offer: 'replace',
  // Copy-only (a host replica's config copy): updateConfig never writes it (replication/copy-only-keys.ts).
  hosts_run_sessions: 'replace',
  leader_capabilities: 'replace',
  leader_machine: 'merge',
  leader_name: 'replace',
  host_engines: 'replace',
  user_languages: 'merge',
  codex_provider_guard: 'replace',
  codex_default_mode: 'replace',
  api_keys: 'replace',
  push_tokens: 'replace',

  // Switches by id: an absent one means its default, so nothing removes one by
  // leaving it out, and a write of one switch keeps the others.
  experimental: 'merge',
  experimental_on: 'merge',

  // Sections of fixed fields.
  user: 'merge',
  org: 'merge',
  approvals: 'merge',
  outbound: 'merge',
  passwords: 'merge',
  defaults: 'merge',
  launch_defaults: 'merge',
  provider: 'merge',
  usage: 'merge',
  agent: 'merge',
  private_tasks: 'merge',
  calendar: 'merge',
  favorites: 'merge',
  ordering: 'merge',
  session_server: 'merge',
  net: 'merge',
  hosts_warmup: 'merge',
  hosts_found: 'merge',
  first_run: 'merge',
  health_monitor: 'merge',
  external_session_import: 'merge',
  session: 'merge',
  triage: 'merge',
  backup: 'merge',
  standby: 'merge',
  leader_switch: 'merge',
  keep_awake: 'merge',
  time: 'merge',
  search: 'merge',
  session_hooks: 'merge',
  hooks: 'merge',
  self_repair: 'merge',
  updates: 'merge',
  ui: 'merge',
  pull_requests: 'merge',
  workspaces: 'merge',
  pods: 'merge',
  audio: 'merge',
  stt: 'merge',
  tts: 'merge',
  jev: 'merge',
  push: 'merge',
  cloud_bridge: 'merge',
  expose: 'merge',
  cloud: 'merge',
  sync: 'merge',
};

/** Lists of named entries inside a section, and the field that names an entry. */
const LIST_ENTRIES: Partial<Record<keyof Config, Record<string, string>>> = {
  pods: { backends: 'id', repos: 'name' },
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** An own property even for `__proto__` (a JSON body can carry that key). */
function setOwn(out: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
}

export function configSectionWrite(key: string): ConfigSectionWrite {
  return Object.hasOwn(CONFIG_SECTION_WRITE, key)
    ? CONFIG_SECTION_WRITE[key as keyof typeof CONFIG_SECTION_WRITE]
    : 'merge';
}

/**
 * The value section `key` holds after a write that sends `sent` over `stored`.
 * The caller skips a top-level `undefined` (the section is not part of the write).
 * `wholeSections`: an older client's write, where the section sent is the new
 * section, exactly as it was stored before this rule.
 */
export function writeConfigSection(key: string, stored: unknown, sent: unknown, opts: ConfigWriteOptions = {}): unknown {
  if (opts.wholeSections || !isPlainObject(sent)) return sent;
  const mode = configSectionWrite(key);
  if (mode === 'replace' && opts.mergeEntries && isPlainObject(stored)) {
    // A map from a writer that does not hold it whole: each entry sent merges into its stored one.
    const out = mergeKeys(stored, {});
    for (const [name, entry] of Object.entries(sent)) {
      const was = out[name];
      if (entry === null || entry === undefined) delete out[name];
      else setOwn(out, name, isPlainObject(entry) && isPlainObject(was) ? mergeKeys(was, entry) : entry);
    }
    return out;
  }
  if (mode === 'merge' && opts.mergeEntries) {
    const held = isPlainObject(stored) ? stored : {};
    const lists = Object.hasOwn(LIST_ENTRIES, key) ? LIST_ENTRIES[key as keyof Config]! : {};
    const whole = { ...sent };
    for (const [field, name] of Object.entries(lists)) {
      if (Array.isArray(sent[field])) whole[field] = mergeList(Array.isArray(held[field]) ? held[field] : [], sent[field], name);
    }
    return mergeKeys(held, whole);
  }
  return mergeKeys(mode === 'merge' && isPlainObject(stored) ? stored : {}, sent);
}

/** Each entry sent goes into the stored one of its name, or to the end; `remove: true` takes it out. */
function mergeList(stored: unknown[], sent: unknown[], name: string): unknown[] {
  const out = [...stored];
  for (const entry of sent) {
    const at = isPlainObject(entry) ? out.findIndex((e) => isPlainObject(e) && e[name] !== undefined && e[name] === entry[name]) : -1;
    if (isPlainObject(entry) && entry.remove === true) {
      if (at >= 0) out.splice(at, 1);
    } else if (at < 0) out.push(entry);
    else out[at] = mergeKeys(out[at] as Record<string, unknown>, entry as Record<string, unknown>);
  }
  return out;
}

/** `base` with `sent` on top: a key sent as `null`/`undefined` is removed, objects below are replaced whole. */
function mergeKeys(base: Record<string, unknown>, sent: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) setOwn(out, k, v);
  for (const [k, v] of Object.entries(sent)) {
    if (v === null || v === undefined) delete out[k];
    else setOwn(out, k, v);
  }
  return out;
}
