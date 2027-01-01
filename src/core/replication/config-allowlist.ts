/**
 * What of the Mac's config.yaml a host replica may hold (docs/plan/walnut-replica-servers-impl.md,
 * section 4 and WP5, the `config` copy kind). An ALLOWLIST, never a denylist:
 *
 *   CONFIG_COPY_ALLOWLIST  every top-level key that is copied, with the sub-keys
 *                          that are copied (`true` = the whole value). A sub-key
 *                          not named is dropped, so a field added to an allowed
 *                          section later is not copied until someone names it.
 *   CONFIG_COPY_DROPPED    every top-level key that is NOT copied, with why. A
 *                          ratchet (tests/core/replication/config-allowlist.test.ts)
 *                          fails when the Config interface gains a key that is in
 *                          neither list, and a key in neither list is dropped.
 *
 * Then the secret check: a row (one top-level key) holding anything secret-shaped
 * after the allowlist (a field named like a secret, a value shaped like one, a
 * masked string a client view showed) is refused whole, on the Mac before it is
 * sent and again on the host before it is written. A masked string is never
 * written: it would stand in for a secret the copy does not have.
 */

import { TOKEN_SHAPES, isMaskedSecret, holdsEditedMask, isSecretKey } from '../config-secret-shape.js'
import { SECRET_FIELDS } from '../config-redact.js'
import { redactSensitiveText } from '../../logging/redact.js'
import { isPodRow } from '../pods/rows.js'
import { hostRunsSessionsAny, hostsTurnedOn } from '../session-channel/switch.js'
import { LEADER_CHANNEL_CAP, LEADER_HOST_RECOVERY_CAP } from '../session-channel/old-leader-watch.js'
import type { Config } from '../types.js'
import { dropCopyOnlyConfigKeys } from './copy-only-keys.js'
import { ownPlatform } from '../own-machine.js'

/**
 * `true`: the whole value, only for a value that cannot grow a field (a scalar,
 * a list or a map of scalars). A record: only these sub-keys. `{'*': spec}`:
 * every entry of a map keyed by a name. `{'[]': spec}`: every record of a list
 * (a scalar in it is kept as it is). The ratchet walks each section's fields in
 * src/core/types.ts: a field is named here or in CONFIG_COPY_DROPPED_FIELDS.
 */
export type AllowSpec = true | { readonly [key: string]: AllowSpec }

/** An engine's provider (`engines.<id>.provider`, `hosts.<name>.engines.<id>.provider`). */
const ENGINE_PROVIDER_SPEC: AllowSpec = { base_url: true, name: true, wire_api: true, env_key: true, model_prefix: true, withheld: true }

const ALLOW: Record<string, AllowSpec> = {
  version: true,
  experimental: { '*': true },
  // When an experiment came on for this install (holding-ack-switch.ts): a replica reads old words as the leader does.
  experimental_on: { '*': true },
  user: { name: true },
  // The org's name and the user's role on the chart: a replica's Org page shows the same names.
  org: { name: true, founder_title: true },
  // The fallback engine: a new task the companion starts while the default engine is out of
  // usage falls back by the same rule as on the Mac (core/agents/fallback-engine.ts).
  defaults: { priority: true, platform: true, project: true, engine: true, fallback_engine: { engine: true, model: true, model_label: true } },
  // The default Claude Code model and effort: a task a replica starts while the Mac is away
  // spawns on them as the Mac's would (sessions/claude-launch-defaults.ts).
  launch_defaults: { model: true, effort: true },
  provider: { type: true, model: true, bedrock_region: true },
  // Where each engine sends its requests, and its default model: a Codex session the
  // companion starts must use the Mac's provider (providers/codex-engine-source.ts).
  // `withheld` is the copy's own mark for a provider that held a credential (engineRows).
  engines: { '*': { provider: ENGINE_PROVIDER_SPEC, model: true, effort: true, transport: true } },
  agent: {
    // region, maxTokens and available_models are retired (CONFIG_COPY_RETIRED_FIELDS), but an
    // older leader still sends them in this row, and a row with a field outside the spec is
    // refused whole (configRowAdmissible).
    region: true, maxTokens: true, session_effort: true, main_model: true, fast_model: true, quick_parse: true,
    available_models: { '[]': { id: true, provider: true, model_id: true, label: true, context_window: true, max_tokens: true } },
    triage: { debounce_minutes: true, notify_mode: true },
  },
  ordering: {
    projects: true,
    separators: { '[]': { id: true, tier: true, mode: true, label: true, after: true, before: true, afterProject: true, beforeProject: true, project: true } },
  },
  // The host list the Routines executors and the Remote Hosts view name: no server settings, no build env.
  hosts: { '*': { label: true, hostname: true, user: true, port: true, enabled: true, discovered: true } },
  // Copy-only (derived from hosts.*.runs_sessions in configCopyRows, never read from config.yaml):
  // a host's service reads "on for any host" from it (session-channel/switch.ts). A row of its own,
  // so an older replica refuses only this row, never the hosts row.
  hosts_run_sessions: true,
  // Copy-only too: what this leader's build speaks (session-channel/old-leader-watch.ts LEADER_CHANNEL_CAP).
  leader_capabilities: true,
  // Copy-only too: the leader's machine when it is not a Mac (replication/leader-words.ts), so a
  // replica and its console say "Walnut's leader" where they said "your Mac".
  leader_machine: { platform: true },
  // Copy-only too: the leader machine's name after a leader switch (hosts/own-host-row.ts), a row of its own so
  // an older replica refuses only it, never leader_machine; absent while no switch left the leader a row of its own.
  leader_name: true,
  // Copy-only (derived from hosts.*.engines): each host's own engine provider, so a host's service
  // starts Codex on the provider the leader set for it (providers/codex-engine-config.ts
  // codexProviderForPlace). A row of its own: an older replica refuses only it, never the hosts row.
  host_engines: { '*': { codex: { provider: ENGINE_PROVIDER_SPEC } } },
  // Copy-only (derived from session.reply_language and session.outward_language): the user's own
  // languages, so a host replica's sessions are told a change of them (sessions/reply-language-context.ts).
  // A row of its own: an older replica refuses only it, never the session row.
  user_languages: { reply_language: true, outward_language: { language: true, tools: true, commands: true } },
  // Copy-only (derived from session.codex_provider_guard, only while it is on): a host that starts its own
  // sessions gives them the hook too. A row of its own: an older replica refuses only it.
  codex_provider_guard: true,
  // Copy-only (derived from session.codex_default_mode, only where it is set), a row of its own for the same reason.
  codex_default_mode: true,
  session_limits: { '*': true },
  shared_hosts: { '*': true },
  session: {
    cron_policy: true, output_mode: true, acp_walnut_mcp: true, acp_walnut_tools: true, idle_timeout_minutes: true, max_idle: true,
    permission_prompt: true, auto_approve_bypass: true, enabled_modes: true, stream_partial_messages: true, premount_walnut_mcp: true,
    // A replica's own sessions tag their model requests the way the Mac's do (6311af1f6).
    tag_requests: true,
    turn_snapshots: { enabled: true, keep: true },
    turn_retry: { enabled: true, budget_hours: true, max_attempts: true, backoff_seconds: true, backoff_max_seconds: true },
  },
  external_session_import: { excluded_cwds: { '*': true }, auto_complete_after_days: true },
  tag_display: { '*': true },
  tag_links: { '*': true },
  link_tags: { '*': true },
  pull_requests: { watch: true, auto_complete_on_merge: true, wake_agent: true },
  ui: { session_panels: true, show_priority: true, show_walnut_additions: true, show_hidden_lines: true, hidden_parts_engine: true, hidden_parts_unseen: true, next_after_complete: true, taskbar_hide_recent_only: true, taskbar_leaving: true, shortcuts: { '*': { '*': true } } },
  time: {
    outside: { enabled: true },
    screentime: { enabled: true, include_this_mac: true },
    work_hours: { start: true, end: true, days: true },
    calls: { enabled: true, apps: true, sites: true },
    meetings: { ignore: true },
  },
  audio: { exclude_apps: true, refresh_interval_sec: true, delete_after_transcription: true, retention_days: true },
  stt: { engine: true, secondary_engine: true, language: true },
  // Terms are the user's words ("token" is one), so the names are not read as field names.
  stt_corrections: { '*': true },
  keep_awake: { enabled: true, battery_floor_pct: true, offline_grace_minutes: true, linger_minutes: true },
  updates: { auto: true },
  approvals: { ask_me: true },
  // The partner of the switch above: a replica that sends holds the same personal-matter texts.
  outbound: { sensitive_check: true, sensitive_phrases: true },
  // A companion pushing triggers while the Mac is away sends the same sign-ins with each def (trigger-sign-ins.ts).
  trigger_sign_ins: { '[]': { name: true, check: true, uses: true, hosts: true, except: true } },
}
export const CONFIG_COPY_ALLOWLIST: Readonly<Record<string, AllowSpec>> = Object.freeze(ALLOW)

export const CONFIG_COPY_DROPPED: Readonly<Record<string, string>> = Object.freeze({
  providers: 'provider credentials and request headers',
  usage: 'proxy log paths on the Mac',
  standby: 'the standby copy is the leader\'s own job, to a directory on the leader or on the host it names',
  leader_switch: 'the switchable leader\'s machines and witnesses: only a leader server asks for the write permission',
  tts: 'the voice engine and its key: each server speaks with its own',
  plugins: 'plugin settings and credentials never leave the Mac',
  plugin_sources: 'plugin install sources',
  plugin_ai: 'plugin AI switches and budgets apply where the plugin runs, on the Mac',
  plugin_jobs: 'where plugin jobs run is chosen on the Mac, which sends each machine its own jobs',
  calendar: 'calendar accounts and credentials',
  passwords: 'the password vault opens only on the Mac, so its settings stay there',
  favorites: 'copied by the prefs kind',
  session_server: 'the Mac server process settings',
  hosts_warmup: 'ssh warmup on the Mac',
  hosts_found: 'when the Mac started asking about found hosts; only the Mac dials them',
  first_run: 'the Mac\'s own first-run questions and answers; the companion asks none',
  net: 'the Mac\'s own host network switch; the companion keeps the member list itself',
  local_capabilities: 'the Mac\'s own capability tags, read where its fleet card is built, on the Mac',
  ssh_login_files: 'ssh files on the Mac',
  host_service_offer: 'the leader decides which hosts it offers their one Walnut service to',
  ssh_login_hint: 'the ssh sign-in letter is sent on the Mac',
  sign_in_together: 'the sign-in letters and their card are written on the Mac',
  ssh_cert_letter: 'the ssh certificate letter is sent on the Mac',
  health_monitor: 'the health monitor runs on the Mac, which files its fix tasks',
  triage: 'inbox triage runs on the Mac',
  placement_weights: 'placement by load decides on the Mac',
  placement_min_disk_gb: 'placement by load decides on the Mac',
  backup: 'backup targets of the Mac',
  search: 'embedding endpoints and keys; the search copy carries its own',
  session_hooks: 'hook actions run on the Mac',
  hooks: 'hook actions run on the Mac and may carry credentials',
  self_repair: 'the repair loop of the Mac',
  jev: 'an API key',
  api_keys: 'pairing credentials',
  push_tokens: 'push device tokens',
  push: 'push signing key settings',
  cloud_bridge: 'bridge credentials',
  pods: 'pods are opened, put to sleep and closed by the leader only',
  workspaces: 'task workspaces are made, re-checked and removed by the Mac only',
  expose: 'the tunnel settings of the Mac',
  cloud: 'companion credentials',
  sync: 'git sync remote and credentials',
  private_tasks: 'the user\'s private words; the gate that reads them runs on the Mac, beside the sync plugins, and a replica\'s new tasks pass it there',
})

/**
 * Every field of an allowlisted section that is NOT copied, with why, by the
 * section's path (`*` a map entry, `[]` a list record). The ratchet fails on a
 * field of a section in neither the section's spec nor this list.
 */
export const CONFIG_COPY_DROPPED_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  provider: { bedrock_bearer_token: 'a credential' },
  'engines.*': {
    env: 'engine environments hold API keys',
    adapter_cmd: 'an argv of the Mac (the custom engine runs on the Mac only)',
  },
  // The engine split is applied where tasks start on the Mac (agents/engine-split.ts). Named in the
  // copy, an older replica would refuse the whole defaults row (configRowAdmissible).
  defaults: {
    engine_split: 'the engine split, applied by the Mac\'s task starts (agents/engine-split.ts)',
    engine_split_off: 'the split\'s off switch, read with it on the Mac',
    engine_split_projects: 'the projects the split shares, read with it on the Mac',
  },
  // The org runs on the primary only. Named in the copy, an older replica would refuse the whole org row.
  org: {
    enabled: 'the org switch, read where the org runs, on the Mac (org/org-enabled.ts)',
    // Named in the copy, an older replica would refuse the whole org row (and lose the org's name).
    directors_layout: 'how the Org page lists the Directors (org/org-settings.ts); a replica shows the default',
    directors_projects: 'whether the Directors fold names their projects (org/org-settings.ts); a replica shows the default',
    organize_prompts: 'his own prompts of the Organize actions, which run where the threads are kept, on the Mac (org/organize/prompts.ts)',
  },
  agent: {
    agents: 'agent definitions (prompts, tools) run on the Mac',
    session_organize: 'a background job of the Mac',
    language: 'the agent reply language of turns on the Mac',
    main_provider: 'names a provider entry, which is not copied',
  },
  // Read only by the leader's send path. Named in the copy, an older replica would refuse the whole session row.
  session: {
    // Copied in the copy-only row user_languages instead (named here, an older replica would refuse
    // the whole session row); a replica's config read folds it back in (config-manager.ts replicaConfig).
    reply_language: 'the reply language every session\'s prompt carries, copied as its own row user_languages',
    outward_language: 'the language of words for other people, a line and a hook every session gets, copied as its own row user_languages',
    codex_provider_guard: 'a hook of every session, copied as its own row codex_provider_guard',
    host_guards: 'sent by the leader to each host with the turn snapshot settings (turn-snapshots/settings-push.ts)',
    codex_default_mode: 'the preset a Codex start with no mode takes, copied as its own row codex_default_mode',
    idle_compaction: 'the idle compaction runs on the Mac only (sessions/idle-compaction.ts)',
    local_idle_exit_minutes: 'the idle exit of the Mac\'s own sessions, sized for that machine (sessions/live-sessions.ts)',
    local_live_limit: 'the live session limit of the Mac\'s own machine (sessions/live-sessions.ts)',
    host_door_urls: 'the leader\'s door addresses, read only by the leader, which hands them to each host with its door credential (session-channel/leader-issue.ts)',
    history_compress_days: 'the history archive runs on the primary only (transcript-archive-sweep.ts)',
    history_remote: 'the remote history tier runs on the primary only, with its own credentials (core/history-remote/)',
    hints: 'the message hints the Mac composes into each message it delivers (core/hints/)',
    skill_listing_desc_chars: 'the skill listing cap of the Claude Code sessions the Mac starts (providers/claude-scope-settings.ts)',
    picker_engines: 'which engines the model picker shows on the Mac; a replica shows the default ones',
  },
  'hosts.*': {
    shell_setup: 'a shell command line that may carry tokens',
    capabilities: 'capability tags read by the fleet cards and host selectors, built on the Mac',
    autofix: 'repair runs from the Mac',
    cloud_box: 'the companion link of the Mac',
    keep: 'what the Mac pushes to that host',
    server: 'that host server settings and build env',
    server_program: 'which program the Mac starts there',
    place: 'placement by load decides on the Mac',
    transport: 'how the Mac reaches that host: only the Mac dials the host network',
    endpoint: 'the host network id the Mac dials; the companion keeps its own member list',
    connect: 'the person\'s answer about a found host, read where hosts are dialled, on the Mac (a found host without the yes is stored off, so the copy reads it off; named in the copy, an older replica would refuse the whole hosts row)',
    connect_by: 'who gave that answer, read only where the Mac warms its hosts',
    not_offered: 'why the Mac no longer offers a found host (it is stored off, so the copy reads it off; named in the copy, an older replica would refuse the whole hosts row)',
    runs_sessions: 'the leader decides where a start goes; the copy says the hosts turned on as its own row hosts_run_sessions (named in the hosts row, an older replica would refuse the whole row)',
    service_offer: 'the leader decides which hosts it offers their one Walnut service to (named in the hosts row, an older replica would refuse the whole row)',
    pod: 'a pod of a task is no machine to pick or watch: its whole row is left out of the copy (configCopyRows), and its name alone says what it is',
    engines: 'copied as its own row host_engines (named in the hosts row, an older replica would refuse the whole row)',
  },
  stt: {
    sherpa_model_dir: 'a model path on the Mac', sherpa_model_type: 'a model of the Mac',
    openai_api_key: 'a credential', openai_base_url: 'a speech endpoint of the Mac', openai_model: 'a speech model of the Mac',
    whisper_cpp_path: 'a binary path on the Mac', whisper_cpp_model: 'a model path on the Mac',
    whisper_cpp_vad_model: 'a model path on the Mac', whisper_cpp_prompt: 'a prompt for speech on the Mac',
    whisper_server_path: 'a binary path on the Mac', whisper_server_model: 'a model path on the Mac',
    whisper_server_vad_model: 'a model path on the Mac', whisper_server_prompt: 'a prompt for speech on the Mac',
    whisper_server_port: 'a port on the Mac', whisper_server_idle_ttl_minutes: 'a speech server of the Mac',
    mlx_python_path: 'a binary path on the Mac', mlx_model: 'a model of the Mac', mlx_port: 'a port on the Mac',
    mlx_idle_ttl_minutes: 'a speech server of the Mac', cleanup_model: 'a model of the Mac', cleanup_port: 'a port on the Mac',
    prewarm_on_start: 'a speech server of the Mac', qwen_size: 'a speech model of the Mac',
    keep_recordings: 'each server sizes its own recordings to its own disk',
    auto_context: 'each server reads its own task titles (and an older replica would refuse an stt row naming it)',
    pause_media: 'each server pauses the music of its own machine (and an older replica would refuse an stt row naming it)',
    compare: 'the voice comparison of this machine: its own consents, nightly switch and a credential reference (and an older replica would refuse an stt row naming it)',
  },
})

/**
 * Fields a section's spec still names that the Config type no longer has: read by
 * nothing, kept in the spec only so an older leader's row that carries them is
 * still admitted (a row with a field outside the spec is refused whole). The
 * ratchet allows exactly these to be in a spec and not in the type.
 */
export const CONFIG_COPY_RETIRED_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  agent: {
    region: 'the removed in-process agent loop',
    maxTokens: 'the removed in-process agent loop',
    available_models: 'the agent form model list (agents pick no model; their sessions do)',
  },
})

/** Field names that hold a credential and that the shape rule does not name. */
const EXTRA_SECRET_KEYS = new Set(['credential_process', 'credentials', 'authorization', 'cookie', 'cookies'])

/** A long opaque run of mixed-case letters and digits: a key or a token, not a word, a path or a hash. */
function opaqueToken(v: string): boolean {
  const s = v.trim()
  return /^[A-Za-z0-9+/_=-]{40,}$/.test(s) && /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)
}

export type SecretReason = 'secret_key' | 'secret_value' | 'masked'

/** Why a string may not be copied, or null. A mask stands in for a secret this copy does not have. */
export function secretShapedValue(v: string): SecretReason | null {
  if (isMaskedSecret(v) || holdsEditedMask(v)) return 'masked'
  if (redactSensitiveText(v) !== v || TOKEN_SHAPES.test(v) || opaqueToken(v)) return 'secret_value'
  return null
}

export function secretKeyName(key: string): boolean {
  return SECRET_FIELDS.has(key) || EXTRA_SECRET_KEYS.has(key.toLowerCase()) || isSecretKey(key)
}

export interface SecretFinding { path: string; reason: SecretReason }

/** The spec under `key` of a record spec; `true` (judge everything) where the spec names nothing. */
function specUnder(spec: AllowSpec, key: string): AllowSpec {
  if (spec === true) return true
  if (Object.prototype.hasOwnProperty.call(spec, '*')) return spec['*']
  return Object.prototype.hasOwnProperty.call(spec, key) ? spec[key] : true
}

/**
 * Every secret-shaped place in `value` (a row of `topKey`). Paths only, never a value.
 * The walk follows `spec` (by default the allowlist's own for `topKey`): the keys of a map the
 * allowlist copies by any key (`'*'`, a host alias, a tag, an experiment id, a shortcut's command)
 * are names someone chose, so the name is never judged, only what is inside it; every other key
 * is judged as a field. 2026-12-08: the experiment id `sync_masks_credentials` read as a credential
 * field, the leader refused the whole `experimental` row, and every host read every experiment
 * switch at its default for a day.
 */
export function findSecrets(value: unknown, topKey: string, spec?: AllowSpec): SecretFinding[] {
  const out: SecretFinding[] = []
  const walk = (v: unknown, path: string[], at: AllowSpec): void => {
    if (typeof v === 'string') {
      const reason = secretShapedValue(v)
      if (reason) out.push({ path: path.join('.'), reason })
      return
    }
    if (Array.isArray(v)) {
      const elem = at !== true && Object.prototype.hasOwnProperty.call(at, '[]') ? at['[]'] : true
      v.forEach((x, i) => walk(x, [...path, String(i)], elem))
      return
    }
    if (!v || typeof v !== 'object') return
    const named = at !== true && Object.prototype.hasOwnProperty.call(at, '*')
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!named && secretKeyName(k) && x !== null && x !== undefined && x !== '') out.push({ path: [...path, k].join('.'), reason: 'secret_key' })
      walk(x, [...path, k], specUnder(at, k))
    }
  }
  const top = spec ?? (Object.prototype.hasOwnProperty.call(CONFIG_COPY_ALLOWLIST, topKey) ? CONFIG_COPY_ALLOWLIST[topKey] : true)
  walk(value, [topKey], top)
  return out
}

/** `value` through `spec`: what the copy may hold of it, or undefined (nothing). */
export function allowThrough(value: unknown, spec: AllowSpec): unknown {
  if (value === undefined || typeof value === 'function') return undefined
  if (spec === true) return JSON.parse(JSON.stringify(value)) as unknown
  const elem = Object.prototype.hasOwnProperty.call(spec, '[]') ? spec['[]'] : undefined
  if (elem !== undefined) {
    if (!Array.isArray(value)) return undefined
    // A scalar cannot grow a field: kept as it is. A record goes through the element's spec.
    return value.map((x) => (x && typeof x === 'object' ? allowThrough(x, elem) ?? null : allowThrough(x, true) ?? null))
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const src = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  const each = spec['*']
  for (const [k, v] of Object.entries(src)) {
    const sub = each ?? (Object.prototype.hasOwnProperty.call(spec, k) ? spec[k] : undefined)
    if (sub === undefined) continue
    const kept = allowThrough(v, sub)
    if (kept !== undefined) out[k] = kept
  }
  return out
}

/**
 * Top-level keys of features Walnut no longer has. An older config.yaml may
 * still carry them; they are dropped quietly, never named as unknown.
 * Removed 2026-10-27: heartbeat (the check-in feature), developer (chat
 * notification switches nothing read any more) and tools (settings of the
 * removed in-process agent's tools; older files may still hold search and
 * chat keys there, which is one more reason never to copy it).
 * Removed 2026-10-31: git_versioning (settings of an auto-commit service that
 * nothing started; data backups are git sync's job).
 */
export const RETIRED_CONFIG_KEYS: ReadonlySet<string> = new Set(['heartbeat', 'developer', 'tools', 'git_versioning'])

export interface ConfigCopyRow { key: string; value: unknown }

export interface ConfigCopyRows {
  rows: ConfigCopyRow[]
  /** Allowlisted keys left out: something in them is secret-shaped (paths only). */
  refused: Array<{ key: string; findings: SecretFinding[] }>
  /** Keys of this config in neither list: dropped, as a key the allowlist does not name always is. */
  unknown: string[]
}

/**
 * The config copy's rows: allowlisted top-level keys, each through its spec, each with no secret in it.
 * `aliasesOf`: a host key's other names of one machine (the leader's revoked-hosts.ts
 * sameDaemonKeysNow), so a host's own engine settings written under one name reach the service
 * that goes by another.
 */
export function configCopyRows(leaderConfig: Readonly<Record<string, unknown>>, options: { aliasesOf?: (hostKey: string) => readonly string[]; platform?: string; leaderName?: string | null } = {}): ConfigCopyRows {
  const config = withHostsRunSessions(leaderConfig, options.aliasesOf, options.platform, options.leaderName)
  const rows: ConfigCopyRow[] = []
  const refused: ConfigCopyRows['refused'] = []
  const unknown: string[] = []
  for (const key of Object.keys(config).sort()) {
    const spec = Object.prototype.hasOwnProperty.call(CONFIG_COPY_ALLOWLIST, key) ? CONFIG_COPY_ALLOWLIST[key] : undefined
    if (spec === undefined) {
      if (!Object.prototype.hasOwnProperty.call(CONFIG_COPY_DROPPED, key) && !RETIRED_CONFIG_KEYS.has(key)) unknown.push(key)
      continue
    }
    const value = allowThrough(key === 'hosts' ? withoutPodRows(config[key]) : config[key], spec)
    if (value === undefined) continue
    const findings = findSecrets(value, key, spec)
    if (findings.length > 0) {
      refused.push({ key, findings })
      if (key === 'engines' || key === 'host_engines') rows.push({ key, value: withheldEngines(value, key === 'host_engines') })
      continue
    }
    rows.push({ key, value })
  }
  // Always an engines row, `{}` for none: a server reading the copy then knows the Mac
  // set no provider, rather than guessing from a missing row (codex-engine-source.ts).
  if (!rows.some((r) => r.key === 'engines')) rows.push({ key: 'engines', value: {} })
  return { rows: rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)), refused, unknown }
}

/** The host rows without the pods tasks run in, which the leader alone opens, wakes and links to (core/pods/). */
function withoutPodRows(hosts: unknown): unknown {
  if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) return hosts
  return Object.fromEntries(Object.entries(hosts).filter(([, row]) => !isPodRow(row as { pod?: unknown } | null)))
}

/**
 * The copy-only `host_engines` row's value: each host's own `engines`, only the hosts that set one.
 * A host key that sets none takes the one written under another name of its machine (`aliasesOf`).
 */
function hostEnginesOf(hosts: unknown, aliasesOf?: (hostKey: string) => readonly string[]): Record<string, unknown> | undefined {
  if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) return undefined
  const own: Record<string, unknown> = {}
  for (const [key, def] of Object.entries(hosts as Record<string, unknown>)) {
    const engines = def && typeof def === 'object' ? (def as { engines?: unknown }).engines : undefined
    if (engines && typeof engines === 'object' && !Array.isArray(engines) && Object.keys(engines).length > 0) own[key] = engines
  }
  const out: Record<string, unknown> = { ...own }
  if (aliasesOf) {
    for (const key of Object.keys(hosts as Record<string, unknown>)) {
      if (Object.hasOwn(own, key)) continue
      let names: readonly string[] = []
      try { names = aliasesOf(key) } catch { names = [] }
      const from = names.find((n) => Object.hasOwn(own, n))
      if (from) out[key] = own[from]
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Whether the user turned the Codex provider guard on (`session.codex_provider_guard`). */
function codexGuardOn(session: unknown): boolean {
  return !!session && typeof session === 'object' && (session as Record<string, unknown>).codex_provider_guard === true
}

/** The copy-only `user_languages` row: the user's two language settings, `{}` when he set neither. */
function userLanguagesOf(session: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!session || typeof session !== 'object' || Array.isArray(session)) return out
  const s = session as Record<string, unknown>
  if (typeof s.reply_language === 'string' && s.reply_language.trim()) out.reply_language = s.reply_language
  const outward = s.outward_language as { language?: unknown } | undefined
  if (outward && typeof outward === 'object' && typeof outward.language === 'string' && outward.language.trim()) out.outward_language = outward
  return out
}

/**
 * The copy-only rows: `hosts_run_sessions`, the hosts the leader's config turns on by themselves
 * (`hosts.<name>.runs_sessions: true`), none when no host is; `host_engines`, each host's own
 * engine settings (`hosts.<name>.engines`); `leader_capabilities`; `leader_machine`, the leader's
 * platform where it is not a Mac (so a Mac that leads, and an older replica, see no new row); `leader_name`, the
 * leader machine's name (`name`, kinds/config.ts leaderNameOf: hosts/own-host-row.ts ownMachineLabelOf), only
 * while a row of the leader's config is its own machine.
 * Whatever config.yaml says under those keys is never copied: only the hosts map and this process
 * decide them.
 */
function withHostsRunSessions(config: Readonly<Record<string, unknown>>, aliasesOf?: (hostKey: string) => readonly string[], platform: string = ownPlatform(), name?: string | null): Readonly<Record<string, unknown>> {
  const rest = dropCopyOnlyConfigKeys({ ...config })
  const on = hostsTurnedOn(Array.isArray(config.hosts) ? null : config.hosts as Config['hosts'])
  const hostEngines = hostEnginesOf(config.hosts, aliasesOf)
  const machine = platform === 'darwin' ? null : { platform }
  const withOn = { ...rest, ...(on.length > 0 ? { hosts_run_sessions: on } : {}), ...(hostEngines ? { host_engines: hostEngines } : {}), ...(machine ? { leader_machine: machine } : {}), ...(name ? { leader_name: name } : {}) }
  // While the switch is on for any host (so an older replica, which refuses this row, sees nothing
  // new while it is off), and only from a leader that runs the session channel.
  const speaks = process.env.WALNUT_LEADER_SESSION_CHANNELS !== '0' && hostRunsSessionsAny(config as Partial<Config>)
  const codexDefaultMode = (config.session as Config['session'] | undefined)?.codex_default_mode
  // user_languages goes with them, and always ({} for none): a replica then tells a cleared
  // setting from a leader that sends no row (sessions/block-sources.ts).
  return speaks ? { ...withOn, leader_capabilities: [LEADER_CHANNEL_CAP, LEADER_HOST_RECOVERY_CAP], user_languages: userLanguagesOf(config.session), ...(codexGuardOn(config.session) ? { codex_provider_guard: true } : {}), ...(codexDefaultMode ? { codex_default_mode: codexDefaultMode } : {}) } : withOn
}

/**
 * The engines row when something in it is secret-shaped (a password in a provider's
 * base_url): each engine with a finding keeps only `provider: { withheld: true }`, so
 * a server reading the copy refuses that engine's start instead of using the host's
 * provider; the other engines are copied as they are.
 */
function withheldEngines(value: unknown, perHost: boolean): Record<string, unknown> {
  const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  // Each engine entry is checked by itself, never by splitting a finding's path: a host key or an
  // engine id may hold a '.' ("dev.box"), and a split path then matched no entry and withheld nothing.
  // An entry is judged by its own spec (its fields are the allowlist's), never as a top-level row.
  const engineSpec = perHost ? specUnder(ALLOW.host_engines, '*') : ALLOW.engines
  const withhold = (engines: unknown): Record<string, unknown> => Object.fromEntries(Object.entries(isMap(engines) ? engines : {})
    .map(([id, entry]) => [id, findSecrets(entry, id, specUnder(engineSpec, id)).length > 0 ? { provider: { withheld: true } } : entry]))
  const all = (engines: unknown): Record<string, unknown> => Object.fromEntries(Object.keys(isMap(engines) ? engines : {}).map((id) => [id, { provider: { withheld: true } }]))
  const src = isMap(value) ? value : {}
  const out = perHost ? Object.fromEntries(Object.entries(src).map(([host, engines]) => [host, withhold(engines)])) : withhold(src)
  // Anything still secret-shaped (outside an entry: a name): every entry is withheld, never sent.
  if (findSecrets(out, perHost ? 'host_engines' : 'engines').length === 0) return out
  return perHost ? Object.fromEntries(Object.entries(src).map(([host, engines]) => [host, all(engines)])) : all(src)
}

/** A row the host may write: an allowlisted key, its value already through the spec, nothing secret in it. */
export function configRowAdmissible(row: ConfigCopyRow): boolean {
  const spec = Object.prototype.hasOwnProperty.call(CONFIG_COPY_ALLOWLIST, row.key) ? CONFIG_COPY_ALLOWLIST[row.key] : undefined
  if (spec === undefined) return false
  const through = allowThrough(row.value, spec)
  return JSON.stringify(through) === JSON.stringify(row.value) && findSecrets(row.value, row.key, spec).length === 0
}
