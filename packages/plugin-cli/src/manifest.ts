import fs from 'node:fs/promises'
import path from 'node:path'
import { draftsOffDevice, viewStatesInMemory, type DraftHome } from './view-state-scan.js'
import { contentTaskCalls, contentTaskWarning } from './content-task-scan.js'
import { parseManifestJobs } from '../../../src/core/plugin-jobs/manifest.js'
import { parseManifestHubPorts } from '../../../src/core/hosts/hub-port-manifest.js'
import { parseManifestRequires } from '../../../src/core/plugins/plugin-requires.js'
import { findPluginAsset, PLUGIN_ICON, PLUGIN_SCREENSHOT, type PluginAssetRule } from '../../../src/core/plugins/plugin-icon.js'

export interface PluginBuildConfig {
  server?: string
  web?: string
  external?: string[]
}

/** The host's closed set (src/core/plugins/plugin-category.ts); it drops any other value. */
export const PLUGIN_CATEGORIES = ['communication', 'tasks', 'time', 'developer', 'other'] as const
export type PluginCategory = typeof PLUGIN_CATEGORIES[number]

export interface PluginManifest {
  id: string
  name: string
  version?: string
  apiVersion?: number
  engines?: { walnut?: string }
  server?: string
  web?: string
  webview?: { title: string; entry?: string; icon?: string }
  /** Relative `.svg` path inside the plugin folder: the plugin's tile in Apps. */
  icon?: string
  /** A .png, .jpg or .webp picture of the plugin at work, shown in the Apps page's Store. */
  screenshot?: string
  build?: PluginBuildConfig
  settingsIn?: 'plugins' | 'app'
  /** How the plugin's App works inside a focus space (experiment focus_workspace): `'scoped'` keeps
   *  its own state per space (the host keeps its views and drafts per space; its server reads
   *  `walnut.focus.current()` for the rest), `'shared'` is the same everywhere. Absent: the App is
   *  hidden inside a space until the person shows it there (then it reads as Main's). */
  focusSpaces?: 'scoped' | 'shared'
  /** The Apps page group the plugin is listed under; omitted = derived from what it does. */
  category?: PluginCategory
  /** What its backend needs of the machine it runs on, in capability words (`["macos"]`). */
  requires?: unknown
  /** File areas beyond plugin-data: `files` (synced text, in git) and `tmp` (scratch with a TTL). */
  storage?: { files?: boolean | { maxBytes?: number }; tmp?: boolean | { ttlHours?: number } }
  /** Where the tasks the plugin's agents run in show: `everywhere` (default) or only in its own view. */
  taskVisibility?: 'everywhere' | 'plugin'
  /** `secrets`: every credential the plugin keeps is in `walnut.secrets`, none in its own files. */
  credentials?: 'secrets'
  /** In a Plugin Store source: `auto` (default) comes with the source, `optional` waits for the user's Install. */
  install?: 'auto' | 'optional'
  /**
   * Work that keeps running on one machine: `{ "<name>": { "every": "5m" } }` or
   * `{ "<name>": { "kind": "long-running" } }`; one long-running job may say `"serves": true`
   * and answer the plugin's HTTP routes the server half does not.
   */
  jobs?: Record<string, { every?: string; kind?: 'every' | 'long-running'; serves?: boolean }>
  /**
   * Ports of the primary Walnut's own loopback this plugin may open to a host's hub forward
   * (`walnut.hosts.allowHubPort`), each with why: `[{ "port": 18403, "why": "..." }]`.
   */
  hubPorts?: Array<{ port: number; why: string }>
}

export interface ValidationResult {
  manifest?: PluginManifest
  errors: string[]
  warnings: string[]
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
/** The host clamps to these (src/core/plugins/plugin-file-area.ts). */
const SYNCED_AREA_MAX_BYTES = 20 * 1024 * 1024
const TMP_MAX_TTL_HOURS = 30 * 24

/** A manifest picture field's errors, in the CLI's words: the path, its type, its size, that it exists. */
async function assetErrors(root: string, value: string | undefined, rule: PluginAssetRule): Promise<string[]> {
  if (value === undefined) return []
  const field = `manifest.${rule.field}`
  if (!safeRelativePath(value)) return [`${field} must be a path inside the plugin folder, for example "${rule.example}"`]
  if (/["'<>?#\0]/.test(value)) return [`${field} contains characters a file name cannot use here`]
  if (!rule.extensions.some((ext) => value.trim().toLowerCase().endsWith(ext))) return [`${field} must be ${rule.kinds}`]
  // The host's own lookup (realpath, inside the folder, a regular non-empty file of the type, the cap).
  const found = await findPluginAsset(root, rule)
  if (found.ok) return []
  if (found.status === 413) {
    let size = 0
    try { size = (await fs.stat(path.join(root, value))).size } catch { /* the cap is what matters */ }
    const cap = rule.maxBytes >= 1024 * 1024 ? `${rule.maxBytes / (1024 * 1024)} MB` : `${rule.maxBytes / 1024} KB`
    return [`${field} is ${Math.ceil(size / 1024)} KB; ${rule.field === 'icon' ? 'an icon' : 'a screenshot'} must be at most ${cap}`]
  }
  if (/inside the plugin folder/.test(found.error)) return [`${field} must be a path inside the plugin folder (a link out of it is refused too)`]
  if (/is not a file/.test(found.error)) return [`${field} is empty or not a file: ${value}`]
  if (found.error.includes(`must be ${rule.kinds}`)) return [`${field} links to a file that is not ${rule.kinds}`]
  return [`${field} file does not exist: ${value}`]
}

function jobErrors(manifest: PluginManifest): string[] {
  const jobs = manifest.jobs as unknown
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) return ['manifest.jobs must be an object of job names']
  const errors: string[] = []
  if (!manifest.server) errors.push('manifest.jobs needs a "server" entry: the jobs are exported from it')
  // The host's own rules, so validate names exactly the jobs the host would drop, and why.
  errors.push(...parseManifestJobs(jobs).dropped.map((reason) => `manifest.jobs.${reason}`))
  return errors
}

export async function readManifest(root = process.cwd()): Promise<PluginManifest> {
  const file = path.join(root, 'manifest.json')
  const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
  if (!raw || typeof raw !== 'object') throw new Error('manifest.json must contain an object')
  return raw as PluginManifest
}

export function safeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized)) return false
  return !normalized.split('/').some((segment) => segment === '..')
}

export async function validatePlugin(root = process.cwd()): Promise<ValidationResult> {
  const errors: string[] = []
  const warnings: string[] = []
  let manifest: PluginManifest
  try {
    manifest = await readManifest(root)
  } catch (error) {
    return { errors: [error instanceof Error ? error.message : String(error)], warnings }
  }

  if (!ID_PATTERN.test(manifest.id ?? '')) errors.push('manifest.id must match /^[a-z0-9][a-z0-9._-]{0,63}$/')
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) errors.push('manifest.name is required')
  if (manifest.apiVersion !== 1) errors.push('manifest.apiVersion must be 1')
  if (!manifest.engines?.walnut) errors.push('manifest.engines.walnut is required')
  if (!manifest.server && !manifest.web && !manifest.webview) {
    warnings.push('plugin has no server, web, or webview entry')
  }

  for (const [field, value] of [['server', manifest.server], ['web', manifest.web]] as const) {
    if (value !== undefined && !safeRelativePath(value)) errors.push(`manifest.${field} must be a safe relative path`)
  }
  if (manifest.webview?.entry && !safeRelativePath(manifest.webview.entry)) {
    errors.push('manifest.webview.entry must be a safe relative path')
  }
  if (manifest.settingsIn !== undefined && manifest.settingsIn !== 'plugins' && manifest.settingsIn !== 'app') {
    errors.push("manifest.settingsIn must be 'plugins' or 'app'")
  }
  if (manifest.focusSpaces !== undefined && manifest.focusSpaces !== 'scoped' && manifest.focusSpaces !== 'shared') {
    errors.push("manifest.focusSpaces must be 'scoped' or 'shared'")
  }
  if (manifest.taskVisibility !== undefined && manifest.taskVisibility !== 'everywhere' && manifest.taskVisibility !== 'plugin') {
    errors.push("manifest.taskVisibility must be 'everywhere' or 'plugin'")
  }
  if (manifest.credentials !== undefined && manifest.credentials !== 'secrets') {
    errors.push("manifest.credentials must be 'secrets'")
  }
  if (manifest.install !== undefined && manifest.install !== 'auto' && manifest.install !== 'optional') {
    errors.push("manifest.install must be 'auto' or 'optional'")
  }
  if (manifest.jobs !== undefined) errors.push(...jobErrors(manifest))
  // The host's own rules: validate reports exactly the entries the host would drop.
  if (manifest.hubPorts !== undefined) errors.push(...parseManifestHubPorts(manifest.hubPorts).dropped.map((reason) => `manifest.${reason}`))
  if (manifest.requires !== undefined) errors.push(...parseManifestRequires(manifest.requires).dropped.map((reason) => `manifest.${reason}`))
  if (manifest.category !== undefined && !(PLUGIN_CATEGORIES as readonly unknown[]).includes(manifest.category)) {
    errors.push(`manifest.category must be one of ${PLUGIN_CATEGORIES.map((c) => `'${c}'`).join(', ')}`)
  }

  // The same rules the host applies when it serves the icon and the screenshot
  // (validatePluginAssetPath and the PLUGIN_ICON / PLUGIN_SCREENSHOT rules in
  // src/core/plugins/plugin-icon.ts), so a picture that passes here never goes missing after install.
  for (const rule of [PLUGIN_ICON, PLUGIN_SCREENSHOT]) errors.push(...await assetErrors(root, manifest[rule.field], rule))

  // The host drops a bad area with a warning; here it is an error, so the author fixes it before shipping.
  if (manifest.storage !== undefined) {
    const storage = manifest.storage as Record<string, unknown> | null
    if (!storage || typeof storage !== 'object' || Array.isArray(storage)) {
      errors.push('manifest.storage must be an object like { "files": true, "tmp": true }')
    } else {
      for (const key of Object.keys(storage)) {
        if (key !== 'files' && key !== 'tmp') errors.push(`manifest.storage.${key} is not an area; use "files" or "tmp"`)
      }
      const area = (key: 'files' | 'tmp', field: 'maxBytes' | 'ttlHours', max: number) => {
        const value = storage[key]
        if (value === undefined || typeof value === 'boolean') return
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          errors.push(`manifest.storage.${key} must be true or an object`)
          return
        }
        const n = (value as Record<string, unknown>)[field]
        if (n === undefined) return
        if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) errors.push(`manifest.storage.${key}.${field} must be a positive number`)
        else if (n > max) warnings.push(`manifest.storage.${key}.${field} is above ${max}; Walnut uses ${max}`)
      }
      area('files', 'maxBytes', SYNCED_AREA_MAX_BYTES)
      area('tmp', 'ttlHours', TMP_MAX_TTL_HOURS)
    }
  }

  const sourceEntries = [manifest.build?.server, manifest.build?.web].filter((entry): entry is string => !!entry)
  for (const entry of sourceEntries) {
    if (!safeRelativePath(entry)) {
      errors.push(`build entry ${JSON.stringify(entry)} must be a safe relative path`)
      continue
    }
    try { await fs.access(path.join(root, entry)) }
    catch { errors.push(`build entry does not exist: ${entry}`) }
  }

  if (manifest.web) warnings.push(...await viewStateWarnings(root, manifest.build?.web ?? 'src/web.tsx'))
  warnings.push(...await contentTaskWarnings(root))

  return { manifest, errors, warnings }
}

const VIEW_WARNINGS_MAX = 20

const DRAFT_WHY: Record<DraftHome, (name: string) => string> = {
  useState: (name) => `keeps the draft "${name}" only in useState, so it is lost on a reload`,
  useView: (name) => `keeps the draft "${name}" in useView, which writes it into the synced settings as the user types, one value per name for every device`,
  localStorage: (name) => `keeps a draft in its own localStorage key ${name}, outside what Walnut keeps`,
}

/**
 * A view choice the web code keeps only in `useState` (view-state-scan.ts) comes back reset
 * whenever the App mounts again: the plugin reloads, the page reloads, the user visits another
 * page. Walnut keeps it with `walnut.ui.useView`, so say where each one is.
 */
async function viewStateWarnings(root: string, webEntry: string): Promise<string[]> {
  if (!safeRelativePath(webEntry)) return []
  const out: string[] = []
  const visit = async (dir: string): Promise<void> => {
    let entries: Array<import('node:fs').Dirent>
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (out.length >= VIEW_WARNINGS_MAX) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'tests', 'test', '.git'].includes(entry.name)) await visit(full)
      } else if (/\.(?:tsx?|jsx?|mjs)$/.test(entry.name) && !/\.(?:test|spec|d)\.[jt]sx?$/.test(entry.name)) {
        const src = await fs.readFile(full, 'utf8').catch(() => '')
        const rel = path.relative(root, full).split(path.sep).join('/')
        for (const d of viewStatesInMemory(src)) {
          out.push(`${rel}:${d.line} keeps "${d.name}" only in useState, so it comes back reset after a reload or a visit to another page; keep it with walnut.ui.useView('${d.name}', ...) (a menu, dialog or busy flag can stay in useState)`)
        }
        for (const d of draftsOffDevice(src)) {
          out.push(`${rel}:${d.line} ${DRAFT_WHY[d.home](d.name)}; keep a draft with walnut.ui.useDraft(name, { id }), Walnut's draft store`)
        }
      }
    }
  }
  await visit(path.dirname(path.join(root, webEntry)))
  return out.slice(0, VIEW_WARNINGS_MAX)
}

const CONTENT_TASK_WARNINGS_MAX = 20

/** Every place the plugin makes a task itself (content-task-scan.ts), server and web code alike. */
async function contentTaskWarnings(root: string): Promise<string[]> {
  const out: string[] = []
  const visit = async (dir: string): Promise<void> => {
    let entries: Array<import('node:fs').Dirent>
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (out.length >= CONTENT_TASK_WARNINGS_MAX) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'tests', 'test', '.git'].includes(entry.name)) await visit(full)
      } else if (/\.(?:tsx?|jsx?|mjs)$/.test(entry.name) && !/\.(?:test|spec|d)\.[jt]sx?$/.test(entry.name)) {
        const src = await fs.readFile(full, 'utf8').catch(() => '')
        const rel = path.relative(root, full).split(path.sep).join('/')
        for (const call of contentTaskCalls(src)) out.push(contentTaskWarning(rel, call))
      }
    }
  }
  await visit(root)
  return out.slice(0, CONTENT_TASK_WARNINGS_MAX)
}

export function assertValid(result: ValidationResult): PluginManifest {
  if (!result.manifest || result.errors.length > 0) {
    throw new Error(result.errors.join('\n') || 'Plugin manifest is invalid')
  }
  return result.manifest
}
