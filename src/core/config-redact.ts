/**
 * Config secret masking, shared by the client views of the config
 * (core/config-broadcast.ts) and the bug-report bundler (always). Key-name-based
 * deep masking: a field whose name is in SECRET_FIELDS, or whose name has a
 * secret's shape (config-secret-shape.ts), gets its value replaced with a stub
 * of bullets and its last 4 characters.
 */
import { BLIND_LIST_MASK, isSecretKey, maskByKey, maskSecretTail, maskSecretTailInPlace, type KeyJudge } from './config-secret-shape.js'

/** Fields that hold provider/API secrets — masked before leaving the box. */
export const SECRET_FIELDS = new Set([
  'bedrock_bearer_token', 'bearer_token', 'api_key', 'perplexity_api_key',
  'openai_api_key', 'elevenlabs_api_key', 'aws_secret_access_key', 'aws_access_key_id', 'key',
  'hotspot_password',
  // Not the APNs private key itself (config only ever stores a PATH to it), but
  // the path names a file worth protecting and rides bug-report bundles that get
  // pasted into public issues.
  'key_path',
])

/**
 * Fields masked only inside a specific parent, because the field NAME alone is
 * too generic to put in the global denylist.
 *
 * `push_tokens[].token` is the case: a push device token is a send capability
 * (with the APNs key it puts a notification on the user's lock screen), so it
 * must not ride a bug report. The shape rule masks a `token` anywhere now too;
 * that is safe only because `PUT /api/config` puts a mask read back to its
 * stored value (`restoreMaskedSecrets`), and this entry keeps the row's token
 * masked by name whatever the rule says.
 */
const SECRET_FIELDS_BY_PARENT: Record<string, Set<string>> = {
  push_tokens: new Set(['token']),
  // A row's lock-screen card token (push_tokens[].work_card.token): a send capability for that card.
  work_card: new Set(['token']),
}

/**
 * Fields dropped inside a specific parent: bookkeeping only this box reads,
 * with no place in any answer. `push_tokens[].claims` (core/push/claims.ts) is
 * a one-way hash of each pairing's bearer that registered a relayed row; only
 * the push registry reads it. Both `maskPushTokens` and `redactConfig` drop it.
 */
const DROPPED_FIELDS_BY_PARENT: Record<string, Set<string>> = {
  push_tokens: new Set(['claims']),
}

export function maskSecret(v: unknown): unknown {
  if (typeof v !== 'string' || v.length === 0) return v
  return maskSecretTail(v)
}

/**
 * Mask the device token of every `push_tokens` row, and nothing else.
 *
 * `GET /api/config` serves the whole config to the console on the Mac, because
 * Settings edits it there. A push token is different: no screen shows one and no
 * client writes one, and it is a send capability for that phone. The push
 * registry is its only reader and writer, so the token is masked in every mode,
 * and `PUT /api/config` drops `push_tokens` so a masked value that is read back
 * and saved can never replace the real one. A row's `claims` are dropped
 * (DROPPED_FIELDS_BY_PARENT); the copy on disk keeps them.
 */
export function maskPushTokens<T>(config: T): T {
  const rows = (config as { push_tokens?: unknown } | null)?.push_tokens
  if (!Array.isArray(rows)) return config
  const dropped = DROPPED_FIELDS_BY_PARENT.push_tokens
  return {
    ...(config as object),
    push_tokens: rows.map((row) => {
      if (!row || typeof row !== 'object') return row
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (dropped.has(k)) continue
        out[k] = v
      }
      out.token = maskSecret((row as { token?: unknown }).token)
      // The lock-screen card's own push token is a send capability for that card, the same.
      const card = (row as { work_card?: unknown }).work_card
      if (card && typeof card === 'object') out.work_card = { ...(card as object), token: maskSecret((card as { token?: unknown }).token) }
      return out
    }),
  } as T
}

/**
 * Maps keyed by a name someone chose (a plugin id, a provider, a host, a tag, a
 * hook id, an experiment id, a shortcut's place and command), by their path in the
 * config, `*` for any one name. The name is not a field and is never judged: a host
 * called `secret-box` keeps its record, while every field inside it is judged as
 * usual. Every map the config copy takes by any name is one of them
 * (tests/core/replication/config-allowlist.test.ts walks the allowlist).
 */
const NAME_KEYED_MAPS: readonly (readonly string[])[] = [
  'plugins', 'providers', 'engines', 'hosts', 'host_engines', 'session_limits', 'placement_weights',
  'tag_display', 'tag_links', 'link_tags', 'hooks.overrides', 'external_session_import.excluded_cwds',
  'experimental', 'experimental_on', 'stt_corrections', 'ui.shortcuts', 'ui.shortcuts.*',
].map((p) => p.split('.'))

/** Is the map at `path` keyed by names (NAME_KEYED_MAPS)? Compared segment by segment, so a name holding a '.' is one segment. */
function nameKeyedPath(path: readonly string[]): boolean {
  return NAME_KEYED_MAPS.some((p) => p.length === path.length && p.every((seg, i) => seg === '*' || seg === path[i]))
}

/** Every secret, by name or by shape, and the dropped bookkeeping. */
const redactJudge: KeyJudge = (key, path) => {
  // A name that reads like a secret's (`sync_masks_credentials`) keeps its value unless that value reads as one.
  if (nameKeyedPath(path)) return isSecretKey(key) || SECRET_FIELDS.has(key) ? 'shape' : null
  const parentKey = path.at(-1)
  if (parentKey && DROPPED_FIELDS_BY_PARENT[parentKey]?.has(key)) return 'drop'
  if (SECRET_FIELDS.has(key) || (parentKey && SECRET_FIELDS_BY_PARENT[parentKey]?.has(key)) || isSecretKey(key)) return 'secret'
  return null
}

/**
 * Deep-clone config with every secret-valued field masked. Used in CLOUD mode
 * for `GET /api/config` (reachable by ANY paired device) and unconditionally
 * for bug-report bundles (pasted into public chats/issues). A field is secret
 * by its name (SECRET_FIELDS, SECRET_FIELDS_BY_PARENT) or by its shape
 * (`isSecretKey`), wherever it stands: a plugin's `client_secret` is masked as
 * surely as a provider's `api_key`. `PUT /api/config` restores a mask read back
 * (`restoreMaskedSecrets`), so a whole round trip keeps every stored value.
 */
export function redactConfig(value: unknown): unknown {
  return maskByKey(isRecord(value) ? maskLeaderSwitchKeys(value) : value, maskSecretTailInPlace, redactJudge)
}

/**
 * The free-form maps of a config: places no field list describes, so their keys
 * are judged by shape. Each path is a map whose keys someone else chose.
 */
function maskFreeFormMaps(config: Record<string, unknown>): Record<string, unknown> {
  const out = { ...config }
  // Each entry of a map keyed by a name (a plugin id, a provider, a host); the name itself is not judged.
  const each = (map: unknown, fn: (v: Record<string, unknown>) => unknown) =>
    isRecord(map) ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, isRecord(v) ? fn(v) : v])) : map
  const at = (rec: Record<string, unknown>, key: string, fn: (v: unknown) => unknown) =>
    rec[key] === undefined ? rec : { ...rec, [key]: fn(rec[key]) }
  const shapes = (v: unknown) => maskByKey(v, maskSecretTailInPlace)
  // A plugin's own settings, written by plugins this repo has never seen.
  if (config.plugins !== undefined) out.plugins = each(config.plugins, shapes)
  // A provider's extra request headers (`Authorization`, `X-Api-Key`).
  if (config.providers !== undefined) out.providers = each(config.providers, (p) => at(p, 'headers', shapes))
  // An engine's environment (`ANTHROPIC_API_KEY`), handed to its process as it is.
  if (config.engines !== undefined) out.engines = each(config.engines, (e) => at(e, 'env', shapes))
  // A host server's build environment (`NPM_TOKEN`; no longer read, older configs carry it) and its tunnel provider's options.
  if (config.hosts !== undefined) {
    out.hosts = each(config.hosts, (h) => at(h, 'server', (server) => isRecord(server)
      ? at(at(server, 'build_env', shapes), 'expose', (e) => (isRecord(e) ? at(e, 'options', shapes) : e))
      : server))
  }
  // This server's own tunnel provider's options.
  if (isRecord(config.expose)) out.expose = at(config.expose, 'options', shapes)
  // Backup keys (a bucket's secret access key, a Google client secret): Settings, Backup
  // shows them as saved and sends the mask back; the server pairs it with the stored one.
  if (isRecord(config.backup)) out.backup = maskBackupKeys(config.backup)
  // A hook action's arguments: `{ type, [key]: unknown }`.
  if (isRecord(config.hooks) && Array.isArray(config.hooks.defs)) {
    out.hooks = { ...config.hooks, defs: config.hooks.defs.map((d) => (isRecord(d) ? at(d, 'action', shapes) : d)) }
  }
  return out
}

/**
 * The Mac's client view: push device tokens masked (`maskPushTokens`), and every
 * secret-shaped value and URL password inside the free-form maps
 * (`maskFreeFormMaps`: plugin settings, provider headers, engine environments,
 * a host server's build env, tunnel options, hook actions), and the backup
 * keys (Settings, Backup sends their masks back). Settings on
 * the Mac edits the typed fields, so they stay as they are; no screen reads a
 * plugin's secret, and any paired device can read this view.
 */
export function maskForMacClients<T>(config: T): T {
  const pushMasked = maskPushTokens(config)
  return isRecord(pushMasked) ? maskLeaderSwitchKeys(maskFreeFormMaps(pushMasked)) as T : pushMasked
}

/**
 * The switchable leader's witness keys (`leader_switch.witnesses[].key`, core/leader/switch/witness-keys.ts):
 * a key lets its holder speak for the leader to that witness, so no client view shows one. A typed field,
 * but no screen edits it (init mints it); the mask a client sends back is put back to the stored key
 * (`restoreMaskedSecrets`, by the entry's id).
 */
export function maskLeaderSwitchKeys(config: Record<string, unknown>): Record<string, unknown> {
  const ls = config.leader_switch
  if (!isRecord(ls) || !Array.isArray(ls.witnesses)) return config
  // Bullets only: not even a key's last characters leave the box.
  const witnesses = ls.witnesses.map((w) => (isRecord(w) && typeof w.key === 'string' && w.key ? { ...w, key: BLIND_LIST_MASK } : w))
  return { ...config, leader_switch: { ...ls, witnesses } }
}

/** The secrets of each backup destination; ids, buckets and endpoints stay readable (the pane shows them). */
function maskBackupKeys(backup: Record<string, unknown>): Record<string, unknown> {
  const mask = (v: unknown) => (typeof v === 'string' && v ? maskSecretTailInPlace(v) : v)
  const dest = (d: unknown): unknown => {
    if (!isRecord(d)) return d
    const out: Record<string, unknown> = { ...d }
    for (const k of ['secret_access_key', 'client_secret']) if (k in out) out[k] = mask(out[k])
    if (isRecord(out.auth) && 'aws_secret_access_key' in out.auth) out.auth = { ...out.auth, aws_secret_access_key: mask(out.auth.aws_secret_access_key) }
    return out
  }
  const out: Record<string, unknown> = { ...backup }
  if ('destination' in out) out.destination = dest(out.destination)
  if (Array.isArray(out.other_destinations)) out.other_destinations = out.other_destinations.map(dest)
  // The older S3 copy's keys stay as they were: its pane and test route take them as typed.
  return out
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
