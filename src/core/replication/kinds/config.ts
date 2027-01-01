/**
 * The `config` copy kind (docs/plan/walnut-replica-servers-impl.md, section 4 and
 * WP5): the Mac's config.yaml on each host replica, through an ALLOWLIST
 * (replication/config-allowlist.ts) and the secret check, one row per top-level
 * key. The host keeps it in `cache/replica/config.json` (file-copy.ts) and its
 * getConfig() reads it (core/config-manager.ts); every config write there
 * answers 503 needs_leader.
 *
 * A row with anything secret-shaped in it is refused twice: the Mac leaves it
 * out of the manifest (one warning log naming the paths, never a value), and the
 * host skips such a row if one ever arrives. A config.yaml the Mac fails to read
 * or parse throws, so the round skips the kind instead of removing the copy.
 *
 * Unordered, no digest (a few dozen rows). Floor 0: the half rule always
 * applies, so a config that lost most of its sections (a truncated file the Mac
 * read as valid YAML) never empties the copy without the user's confirm.
 */

import fsp from 'node:fs/promises'
import yaml from 'js-yaml'
import { CONFIG_FILE } from '../../../constants.js'
import { log } from '../../../logging/index.js'
import { configCopyRows, configRowAdmissible, type ConfigCopyRow } from '../config-allowlist.js'
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { sha12 } from '../kind.js'
import type { Config } from '../../types.js'
import type { CopyKind } from './copy-kind.js'
import { taskFree } from '../host-private.js'
import { createFileCopy } from './file-copy.js'

export const CONFIG_SCHEMA_VERSION = 1
export const CONFIG_REMOVAL_FLOOR = 0

async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw err
  }
}

/**
 * The Mac's config.yaml as a mapping. Missing (and no backup): no rows, a first
 * run. Unreadable, empty, unparsable or not a mapping: throws (the round skips).
 */
export async function readLeaderConfig(): Promise<Record<string, unknown>> {
  const text = (await readText(CONFIG_FILE)) ?? (await readText(`${CONFIG_FILE}.bak`))
  if (text === null) return {}
  if (!text.trim()) throw new Error('config.yaml is empty')
  const parsed = yaml.load(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('config.yaml is not a mapping')
  return parsed as Record<string, unknown>
}

let lastWarned = ''

/**
 * The leader machine's name for the copy-only row `leader_name`: its own host row's (hosts/own-host-row.ts
 * ownMachineLabelOf, the one source), null while none is. The switch's code is reached only with its experiment on
 * (tests/core/leader/switch/flag-off-imports.test.ts).
 */
export async function leaderNameOf(config: Record<string, unknown>): Promise<string | null> {
  if (!experimentalEnabled(config.experimental as ExperimentalFlags | undefined, 'switchable_leader')) return null
  const { ownMachineLabelOf } = await import('../../hosts/own-host-row.js')
  return ownMachineLabelOf(config)
}

async function sharedAsCounted(stored: Record<string, unknown>): Promise<Config['shared_hosts']> {
  const { namesOfMachinesRead, sharedHostsShown } = await import('../../hosts/shared-host.js')
  await namesOfMachinesRead()
  return sharedHostsShown(stored as unknown as Config)
}

async function leaderRows(): Promise<ConfigCopyRow[]> {
  // A host's own engine settings reach it under each name its machine goes by (one live daemon).
  const { sameDaemonKeysNow } = await import('../../session-channel/revoked-hosts.js')
  const stored = await readLeaderConfig()
  // The marks as they count: which names are one machine is known here alone, from its links and from before a row went.
  const shared = stored.shared_hosts ? await sharedAsCounted(stored) : undefined
  const leaderConfig = shared ? { ...stored, shared_hosts: shared } : stored
  const { rows, refused, unknown } = configCopyRows(leaderConfig, { aliasesOf: sameDaemonKeysNow, leaderName: await leaderNameOf(leaderConfig) })
  const note = JSON.stringify({ refused: refused.map((r) => [r.key, r.findings.map((f) => `${f.path}:${f.reason}`)]), unknown })
  if ((refused.length > 0 || unknown.length > 0) && note !== lastWarned) {
    lastWarned = note
    log.session.warn('config copy: left keys out', {
      refused: refused.map((r) => ({ key: r.key, paths: r.findings.map((f) => f.path), reasons: [...new Set(r.findings.map((f) => f.reason))] })),
      unknown,
    })
  }
  return rows
}

const hashes = new WeakMap<object, string>()
function hashOf(row: ConfigCopyRow): string {
  let h = hashes.get(row)
  if (h === undefined) {
    h = sha12(JSON.stringify(row))
    hashes.set(row, h)
  }
  return h
}

export const CONFIG_KIND: CopyKind<ConfigCopyRow> = {
  kind: 'config',
  schemaVersion: CONFIG_SCHEMA_VERSION,
  key: (r) => r.key,
  hash: hashOf,
  ordered: false,
  digest: false,
  choice: 'config',
  owners: taskFree('the allowlisted settings: no task\'s own rows'),
  rows: leaderRows,
  watch: (soon) => {
    const offs: Array<() => void> = []
    let stopped = false
    const on = (off: () => void): void => { if (stopped) off(); else offs.push(off) }
    void import('../../config-manager.js').then(({ onConfigWritten }) => on(onConfigWritten(soon)))
    // Two names proved one machine: a mark of one counts for both, and a follower knows it only from here.
    void import('../../hosts/daemon-twins.js').then(({ onDaemonTwinsChange }) => on(onDaemonTwinsChange(soon)))
    return () => { stopped = true; for (const off of offs) off() }
  },
}

// --- Follower ---

function isRow(v: unknown): v is ConfigCopyRow {
  const r = v as Partial<ConfigCopyRow> | null
  return !!r && typeof r === 'object' && typeof r.key === 'string' && !!r.key && 'value' in r && Object.keys(r).length === 2
}

const changeListeners = new Set<() => void>()

/**
 * On the host: `fn` runs after each round that changed the config copy (a server that reads a
 * setting only at its boot, the host's session side, follows a change with it). Returns its removal.
 */
export function onConfigCopyChanged(fn: () => void): () => void {
  changeListeners.add(fn)
  return () => { changeListeners.delete(fn) }
}

const copy = createFileCopy<ConfigCopyRow>({
  kind: 'config',
  schemaVersion: CONFIG_SCHEMA_VERSION,
  label: 'config copy',
  removalFloor: CONFIG_REMOVAL_FLOOR,
  isRow,
  key: (r) => r.key,
  admit: configRowAdmissible,
  onChanged: () => { for (const fn of changeListeners) { try { fn() } catch { /* one listener never stops the others */ } } },
})

export const configFollower = copy.follower

/** The copy as a config mapping (top-level key -> value), or null when there is none. Made once per change of the copy. */
export const readConfigCopy: () => Promise<Record<string, unknown> | null> = copy.derive((rows) => {
  const out: Record<string, unknown> = {}
  for (const r of Object.values(rows)) if (configRowAdmissible(r)) out[r.key] = r.value
  return out
})

/** Moves each time the config copy changes here (file-copy.ts version). */
export function configCopyVersion(): number {
  return copy.version()
}

/** This host's clock when the last config round from the leader arrived (0: none). */
export async function configCopyHeardAt(): Promise<number> {
  return copy.heardAt()
}

/** Tests only. */
export function _resetConfigCopyForTesting(): void {
  copy.reset()
  lastWarned = ''
}
