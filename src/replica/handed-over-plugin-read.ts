/**
 * What a host replica reads of its machine's handed-over home to run a plugin's backend there
 * (capabilities/plugin-backends.ts). That home is the copy a leader switch would fall back to and
 * stays byte for byte as it was handed over, so it is only ever read here, and only with plain
 * file reads (fs.readFileSync): never through the config, secrets or plugin loaders, whose
 * migrations, defaults, locks and backups write. Nothing read here is written anywhere; the
 * caller keeps it in memory.
 *
 * Fail closed: a home counts only when this machine's console file for this Walnut names it
 * (core/handed-over-console.ts) and the home's own marker (lib/leader-home-gate.ts readHandOverStrict)
 * says it handed the leader over in that same switch. A torn marker, a switch still under way, a
 * cancelled or later switch, or any failure reading them means there is no home to read.
 */
import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { consoleDir, readConsoleFile } from '../core/handed-over-console.js'
import { readHandOverStrict } from '../lib/leader-home-gate.js'
import { validatePluginId } from '../core/plugins/ids.js'

export type HandedOverHome = { home: string } | { why: string }

/** This machine's handed-over home of Walnut `walnutId`, or why there is none. */
export function handedOverHomeOf(walnutId: string, dir: string = consoleDir()): HandedOverHome {
  try {
    const c = readConsoleFile(walnutId, dir)
    if (!c) return { why: 'this machine keeps no handed-over home of this Walnut' }
    const m = readHandOverStrict(c.home)
    if (m.state === 'none') return { why: `${c.home} carries no handed-over marker` }
    if (m.state === 'torn') return { why: `${c.home}'s handed-over marker does not read` }
    if (m.state !== 'handed-over') return { why: `the switch from ${c.home} has not committed` }
    if (m.switchId !== c.switchId) return { why: `${c.home} was handed over by another switch` }
    return { home: c.home }
  } catch (err) {
    return { why: `this machine's handed-over home does not read (${err instanceof Error ? err.message : String(err)})` }
  }
}

export type HandedOverPlugin =
  | { config: Record<string, unknown>; secrets: Record<string, string> }
  | { why: string }

function readIfThere(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * `pluginId`'s settings (`plugins.<id>` of the home's config.yaml, `enabled` taken out) and its
 * credentials (`secrets/plugins/<id>.json`), read as they are, or why they cannot be used.
 */
export function readHandedOverPlugin(home: string, pluginId: string): HandedOverPlugin {
  let id: string
  try { id = validatePluginId(pluginId) } catch { return { why: 'it is not a plugin id' } }
  let doc: unknown
  try {
    const text = readIfThere(path.join(home, 'config.yaml'))
    if (text === null) return { why: 'the handed-over home has no config.yaml' }
    doc = yaml.load(text)
  } catch (err) {
    return { why: `the handed-over home's config.yaml does not read (${err instanceof Error ? err.message : String(err)})` }
  }
  const plugins = doc && typeof doc === 'object' ? (doc as { plugins?: unknown }).plugins : undefined
  const entry = plugins && typeof plugins === 'object' && !Array.isArray(plugins) ? (plugins as Record<string, unknown>)[id] : undefined
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { why: 'no settings for it in the handed-over home' }
  const { enabled, ...config } = entry as Record<string, unknown>
  if (enabled === false) return { why: 'it is turned off in the handed-over home' }
  let secrets: Record<string, string> = {}
  try {
    const text = readIfThere(path.join(home, 'secrets', 'plugins', `${id}.json`))
    if (text !== null) {
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { why: 'its credentials in the handed-over home do not read' }
      secrets = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
    }
  } catch {
    return { why: 'its credentials in the handed-over home do not read' }
  }
  return { config, secrets }
}
