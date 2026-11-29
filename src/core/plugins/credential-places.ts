/**
 * Every place a built-in plugin keeps a credential (the experiment plugin_backend_on_host): what a
 * host replica must read from its machine's handed-over home, into memory only, to run the plugin's
 * backend there (replica/handed-over-plugin-read.ts, plugins/credential-overlay.ts), and where a
 * write of the plugin's makes the leader's copy the older one (pluginWroteSecret).
 *
 * Paths are relative to the data dir (`WALNUT_HOME`). Kinds:
 *   - `file`: one file; `dir`: the files of a folder whose names match; `writes` says whether the
 *     plugin's own code writes it (a write there counts as a credential the leader does not have).
 *     A file's `pick` keeps only what the plugin reads of it (its JSON in, the part held out).
 *     `shared`: another part of Walnut's (Drive backups), which the plugin only reads.
 *   - `config`: a key of the plugin's own settings (`plugins.<id>.<key>` in config.yaml) that holds a
 *     credential: the leader never sends it to another machine (it sends the rest of the settings).
 *   - `core-config`: a part of config.yaml outside `plugins.<id>` that the plugin reads a credential
 *     from; `pick` takes exactly what it reads.
 *   - `plugin`: a credential another plugin's code hands to it at run time; it reaches it on another
 *     machine only while that plugin runs there too.
 *
 * The source ratchet (tests/core/plugins/credential-places-ratchet.test.ts) finds from each built-in
 * plugin's code every place it reads or writes a credential and fails on one not named here. A
 * plugin not named here is not placeable: its credentials could sit where no one reads them.
 */

import { deepMerge, getByPath, patchForPath } from '../hooks/settings.js'
export type CredentialPlace =
  | { kind: 'file'; rel: string; writes: boolean; pick?: (json: unknown) => unknown; shared?: true; why: string }
  | { kind: 'dir'; rel: string; names: RegExp; writes: boolean; why: string }
  | { kind: 'config'; key: string; why: string }
  | { kind: 'core-config'; key: string; pick: (value: unknown) => unknown; shared?: true; why: string }
  | { kind: 'plugin'; plugin: string; why: string }

/** The secret store every plugin gets (`walnut.secrets`, plugin-storage.ts PluginSecretStore). */
export function secretStorePlace(pluginId: string): CredentialPlace {
  return { kind: 'file', rel: `secrets/plugins/${pluginId}.json`, writes: true, why: 'its secret store (walnut.secrets)' }
}

/** A Drive destination of the backup settings, as the calendar reads it: its kind and its Google client. */
function googleClientOf(d: unknown): Record<string, unknown> | undefined {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined
  const o = d as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of ['type', 'client_id', 'client_secret']) if (typeof o[k] === 'string') out[k] = o[k]
  return Object.keys(out).length ? out : undefined
}

/**
 * Drive backups' token as the calendar reads it (google-grants.ts grantHeldElsewhere): whose grant it
 * is, never the token itself. Its refresh token reads as a placeholder, so nothing can use it.
 */
function pickGrantHolder(json: unknown): unknown {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return undefined
  const t = json as Record<string, unknown>
  if (typeof t.client_id !== 'string') return undefined
  const out: Record<string, unknown> = { client_id: t.client_id, refresh_token: 'kept-where-drive-backups-run' }
  for (const k of ['email', 'address', 'provider']) if (typeof t[k] === 'string') out[k] = t[k]
  return out
}

/** `backup` of config.yaml as the calendar reads it (sign-in/providers.ts driveGoogle): the Drive clients only. */
function pickBackupClients(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const b = value as { destination?: unknown; other_destinations?: unknown }
  const destination = googleClientOf(b.destination)
  const others = Array.isArray(b.other_destinations) ? b.other_destinations.map(googleClientOf).filter((o) => o !== undefined) : []
  if (!destination && others.length === 0) return undefined
  return { ...(destination ? { destination } : {}), ...(others.length ? { other_destinations: others } : {}) }
}

const PLACES: Readonly<Record<string, readonly CredentialPlace[]>> = {
  calendar: [
    secretStorePlace('calendar'),
    { kind: 'dir', rel: 'local/calendar', names: /^sign-in-.+\.json$/, writes: true, why: 'the Google and Microsoft sign-ins of mail accounts\' calendars (their tokens)' },
    { kind: 'file', rel: 'local/backup/gdrive-client.json', writes: false, shared: true, why: 'this machine\'s Google client file, a client a calendar sign-in can be made with' },
    { kind: 'file', rel: 'local/backup/gdrive-token.json', writes: false, pick: pickGrantHolder, shared: true, why: 'whose Google grant Drive backups hold (never their token), read only to tell whether a grant is shared before one is revoked' },
    { kind: 'core-config', key: 'backup', pick: pickBackupClients, shared: true, why: 'Drive backups\' own Google client (client_id, client_secret), which a calendar sign-in falls back to' },
    { kind: 'plugin', plugin: 'mail-imap', why: 'an IMAP account\'s password for its calendar, handed by the IMAP plugin through core:mail-calendar-credentials' },
  ],
  jira: [
    secretStorePlace('jira'),
    { kind: 'config', key: 'auth.token', why: 'its API token or personal access token' },
  ],
  local: [secretStorePlace('local')],
  mail: [secretStorePlace('mail')],
  // Its passwords live only in its secret store (mail-imap/config.ts), never in its settings.
  'mail-imap': [secretStorePlace('mail-imap')],
  'ms-todo': [
    secretStorePlace('ms-todo'),
    { kind: 'file', rel: 'secrets/ms-todo-tokens.json', writes: true, why: 'its Microsoft sign-in cache (an access token and the refresh cache)' },
    { kind: 'file', rel: 'sync/ms-todo-tokens.json', writes: false, why: 'the same cache where an older Walnut kept it, read when it is the newer one' },
  ],
}

/** The built-in plugins whose credential places are all named here. */
export const CREDENTIAL_PLACE_PLUGINS: readonly string[] = Object.keys(PLACES).sort()

/**
 * A plugin manifest's `credentials`, when valid: `"secrets"` says every credential the plugin keeps
 * is in its secret store (`walnut.secrets`) and none in its own files. Anything else is undeclared.
 */
export function parseManifestCredentials(raw: unknown): 'secrets' | undefined {
  return raw === 'secrets' ? 'secrets' : undefined
}

/**
 * Every place `pluginId` keeps a credential, or null when nothing names them: a built-in plugin by
 * this registry, a plugin the person installed by its manifest's `credentials` (`declared`).
 */
export function credentialPlacesOf(pluginId: string, o: { declared?: unknown } = {}): readonly CredentialPlace[] | null {
  if (Object.prototype.hasOwnProperty.call(PLACES, pluginId)) return PLACES[pluginId]!
  return parseManifestCredentials(o.declared) ? [secretStorePlace(pluginId)] : null
}

/**
 * Null when every place `pluginId` keeps a credential is known, so it can run on another machine
 * with each of them read and each of its writes counted; else why not, in plain words. A plugin the
 * person installed (`builtin: false`) is known only by its manifest's `credentials: "secrets"`
 * (`declared`): it gets `walnut.secrets` and its own files alike, and nothing else tells which of
 * its files holds a credential. A built-in plugin is known by this registry alone.
 */
export function credentialPlacesKnown(pluginId: string, o: { builtin?: boolean; declared?: unknown } = {}): string | null {
  if (Object.prototype.hasOwnProperty.call(PLACES, pluginId)) return null
  if (o.builtin === false) {
    if (parseManifestCredentials(o.declared)) return null
    return `Walnut cannot tell every place ${pluginId} keeps a credential: a plugin you installed may keep one in its own files as well as in its secret store, and one there would be neither read on another machine nor noticed when it changes. A plugin that keeps every credential in walnut.secrets says so in its manifest with "credentials": "secrets"`
  }
  return `Walnut does not list every place ${pluginId} keeps a credential, so on another machine one could be missed`
}

/** The keys of `plugins.<id>` in config.yaml that hold a credential (dot paths): never sent to another machine. */
export function credentialConfigKeys(pluginId: string): string[] {
  return (credentialPlacesOf(pluginId) ?? []).flatMap((p) => (p.kind === 'config' ? [p.key] : []))
}

/**
 * `config` without the keys `keys` names (dot paths, as credentialConfigKeys gives them, `auth.token`):
 * a deep copy, so what the leader sends of a plugin's settings carries no credential.
 */
export function withoutConfigKeys(config: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out = structuredClone(config)
  for (const key of keys) {
    const parts = key.split('.')
    let at: unknown = out
    for (const part of parts.slice(0, -1)) at = at && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined
    if (at && typeof at === 'object') delete (at as Record<string, unknown>)[parts.at(-1)!]
  }
  return out
}

/** Only the keys `keys` names (dot paths) of `config`, nested as they are: a deep copy. */
export function onlyConfigKeys(config: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  let out: Record<string, unknown> = {}
  for (const key of keys) {
    const value = getByPath(config, key)
    if (value !== undefined) out = deepMerge(out, patchForPath(key, structuredClone(value))) as Record<string, unknown>
  }
  return out
}

/** The data-dir files and folders of `pluginId`'s credentials (its secret store first). */
export function credentialFilePlaces(pluginId: string): Array<Extract<CredentialPlace, { kind: 'file' | 'dir' }>> {
  const places = credentialPlacesOf(pluginId) ?? [secretStorePlace(pluginId)]
  return places.filter((p): p is Extract<CredentialPlace, { kind: 'file' | 'dir' }> => p.kind === 'file' || p.kind === 'dir')
}
