/**
 * Config secret masking: the one view of the config that leaves this server, on
 * every machine (`GET /api/config` and every `config:changed`, through
 * core/config-broadcast.ts) and in every bug report. A field whose name is in
 * SECRET_FIELDS or has a secret's shape (config-secret-shape.ts), wherever it
 * stands, and a plugin setting its manifest marks secret
 * (plugins/plugin-secret-fields.ts), gets its value replaced with a stub of
 * bullets, and its last 4 characters when it has 12 or more.
 *
 * There is no second, looser view. Until 2026-12-24 the Mac answered its typed
 * fields (every provider, voice and pairing key) as they are stored, because
 * Settings edits them there, so any agent that read the route put the keys in
 * its transcript. Settings needs no value: it shows the mask, and the mask it
 * saves back becomes the stored value again (`restoreMaskedSecrets`).
 */
import { BLIND_LIST_MASK, isSecretKey, maskByKey, maskSecretTail, maskSecretTailInPlace, type KeyJudge } from './config-secret-shape.js'
import { maskDeclaredSecrets } from './plugins/plugin-secret-fields.js'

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
 * the push registry reads it, and `redactConfig` drops it.
 */
const DROPPED_FIELDS_BY_PARENT: Record<string, Set<string>> = {
  push_tokens: new Set(['claims']),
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
  'plugins', 'providers', 'engines', 'hosts', 'host_engines', 'session_limits', 'shared_hosts', 'placement_weights',
  'tag_display', 'tag_links', 'link_tags', 'hooks.overrides', 'external_session_import.excluded_cwds',
  'experimental', 'experimental_on', 'stt_corrections', 'ui.shortcuts', 'ui.shortcuts.*',
].map((p) => p.split('.'))

/** Is the map at `path` keyed by names (NAME_KEYED_MAPS)? Compared segment by segment, so a name holding a '.' is one segment. */
function nameKeyedPath(path: readonly string[]): boolean {
  return NAME_KEYED_MAPS.some((p) => p.length === path.length && p.every((seg, i) => seg === '*' || seg === path[i]))
}

/**
 * Top-level sections whose name reads like a secret's and that hold settings: only what is inside
 * is judged. `passwords` says how long the vault stays unlocked, and holds no password.
 */
const SETTINGS_SECTIONS = new Set(['passwords'])

/** Every secret, by name or by shape, and the dropped bookkeeping. */
const redactJudge: KeyJudge = (key, path) => {
  if (path.length === 0 && SETTINGS_SECTIONS.has(key)) return null
  // A name that reads like a secret's (`sync_masks_credentials`) keeps its value unless that value reads as one.
  if (nameKeyedPath(path)) return isSecretKey(key) || SECRET_FIELDS.has(key) ? 'shape' : null
  const parentKey = path.at(-1)
  if (parentKey && DROPPED_FIELDS_BY_PARENT[parentKey]?.has(key)) return 'drop'
  if (SECRET_FIELDS.has(key) || (parentKey && SECRET_FIELDS_BY_PARENT[parentKey]?.has(key)) || isSecretKey(key)) return 'secret'
  return null
}

/**
 * Deep-clone config with every secret-valued field masked: by its name
 * (SECRET_FIELDS, SECRET_FIELDS_BY_PARENT), by its shape (`isSecretKey`), or by
 * the plugin manifest that declares it, wherever it stands. `PUT /api/config`
 * restores a mask read back (`restoreMaskedSecrets`), so a whole round trip
 * keeps every stored value. Masking a view twice changes nothing.
 */
export function redactConfig(value: unknown): unknown {
  return maskByKey(isRecord(value) ? maskPluginDeclared(maskLeaderSwitchKeys(value)) : value, maskSecretTailInPlace, redactJudge)
}

/** The plugin settings a manifest marks secret under a key that does not read like one. */
function maskPluginDeclared(config: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(config.plugins)) return config
  return { ...config, plugins: Object.fromEntries(Object.entries(config.plugins).map(([id, v]) => [id, maskDeclaredSecrets(id, v, maskSecretTailInPlace)])) }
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

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
