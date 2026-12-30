import path from 'node:path'
import { readJsonFile, updateJsonFile } from '../../utils/fs.js'
import { deepFreeze, readJsonFileKept } from '../../utils/json-kept.js'
import { ROUTER_SOURCE_KINDS, type RouterSource, type RouterSourceKind } from './types.js'
import { ensureRouterDataVersion, RouterDataVersionError } from './data-version.js'

export interface RouterAreaSource {
  kind: RouterSourceKind
  account: string
  /**
   * The arrivals of this account the router takes, by the labels its source gives each one (a chat
   * source: "dm", "mention", "channel:<name>"). An arrival is taken when it carries one of them.
   * Unset: what the source sends by default. An older Walnut drops the list, which reads as unset.
   */
  include?: string[]
  /** When `include` last changed (ms): the missed-message check never reaches back past it. */
  includeAt?: number
}

export const ROUTER_INCLUDE_MAX = 50
export const ROUTER_LABEL_MAX = 200

/** Whether an arrival with these labels is one the account's router takes (no list: all of them). */
export function sourceTakes(source: Pick<RouterAreaSource, 'include'> | undefined, labels: readonly string[]): boolean {
  if (!source?.include?.length) return true
  const wanted = new Set(source.include.map((one) => one.toLowerCase()))
  return labels.some((label) => wanted.has(label.toLowerCase()))
}

export interface RouterArea {
  id: string
  name: string
  host: string
  /** The area's routers. Since 2026-11-14 no other task joins an area: routed work stays ordinary work. */
  taskIds: string[]
  sources: RouterAreaSource[]
  /**
   * The folders or labels of its mailboxes this router watches (a role such as "inbox", or a name).
   * Unset: what the source plugin watches by default (mail: the Inbox).
   */
  folders?: string[]
}

export const ROUTER_FOLDERS_MAX = 50
export const ROUTER_FOLDER_MAX = 200

/** The folders a router watches: its own list, else the plugin's default. */
export function routerFolders(area: Pick<RouterArea, 'folders'>, fallback: readonly string[]): readonly string[] {
  return area.folders?.length ? area.folders : fallback
}

export interface RouterAssignment {
  taskId: string
  areaId: string
  paused: boolean
}

export interface RouterAreaItem {
  source: RouterSource
  areaId: string
  // Cache identity restricts copied items; only the exact source grants content access.
  canonicalKey?: string
  /** When the listed delivery was sent (RouterItem.arrivedAt): a later one on the same handle is new mail. */
  arrivedAt?: number
}

export interface RouterRuleBinding {
  ruleId: string
  // The rule's fingerprint at the person's confirmation; a changed rule no longer matches.
  revision: string
  areaId: string
  confirmedAt: number
}

/**
 * A whole account an area takes every new arrival of (the mail plugin binds each mailbox to its
 * mail router). Its arrivals enter as `openItems`: they wake and route like items, but restrict no
 * reader, so every session that could read the mail before still can.
 */
export interface RouterAccountBinding {
  kind: RouterSourceKind
  account: string
  areaId: string
  boundAt: number
}

export interface RouterAreasFile {
  version: 1
  areas: RouterArea[]
  routers: RouterAssignment[]
  /** Legacy: items a person or a rule confirmed. Nothing writes them since 2026-11-14 (router/simplify-migration.ts opens them); kept so an older build still reads the file. */
  items: RouterAreaItem[]
  ruleBindings?: RouterRuleBinding[]
  accountBindings?: RouterAccountBinding[]
  /** Arrivals of a bound account: the area's router handles them, and no reader is restricted by them. */
  openItems?: RouterAreaItem[]
}

export type RouterAreaErrorCode =
  | 'invalid_home'
  | 'invalid_areas'
  | 'unsupported_version'
  | 'area_reassignment'
  | 'source_unassigned'
  | 'task_unassigned'
  | 'cross_area'
  | 'area_unassigned'
  | 'area_forbidden'
  | 'router_data_version'

export class RouterAreaError extends Error {
  readonly code: RouterAreaErrorCode
  readonly status: number

  constructor(code: RouterAreaErrorCode, status: number, message: string) {
    super(message)
    this.name = 'RouterAreaError'
    this.code = code
    this.status = status
  }
}

export const ROUTER_AREA_ID_MAX = 80
export const ROUTER_AREA_NAME_MAX = 120
export const ROUTER_AREA_HOST_MAX = 200
const TASK_ID_MAX = 200
const ACCOUNT_MAX = 320
const MESSAGE_MAX = 1000
/** The longest account id and message id an item may name (a plugin intake checks against these). */
export const ROUTER_ACCOUNT_MAX = ACCOUNT_MAX
export const ROUTER_MESSAGE_MAX = MESSAGE_MAX
export const ROUTER_CANONICAL_KEY_MAX = 2048
const AREA_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/
export const ROUTER_RULE_ID_PATTERN = /^[A-Za-z0-9][\w.-]{0,59}$/
export const ROUTER_RULE_REVISION_PATTERN = /^[0-9a-f]{64}$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

function emptyFile(): RouterAreasFile {
  return { version: 1, areas: [], routers: [], items: [] }
}

export function routerAreasPath(home: string): string {
  if (typeof home !== 'string' || home.length === 0 || CONTROL_CHARS.test(home) || !path.isAbsolute(home)) {
    throw new RouterAreaError('invalid_home', 400, 'Router home must be an absolute path')
  }
  if (home.split(/[\\/]+/).some((segment) => segment === '..')) {
    throw new RouterAreaError('invalid_home', 400, 'Router home must not contain ".." segments')
  }
  return path.join(path.resolve(home), 'router', 'areas.json')
}

function invalid(message: string): RouterAreaError {
  return new RouterAreaError('invalid_areas', 400, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function plainString(value: unknown, field: string, max: number, options: { trimmed?: boolean } = {}): string {
  if (typeof value !== 'string') throw invalid(`${field} must be a string`)
  if (value.length === 0 || (options.trimmed && value.trim().length === 0)) throw invalid(`${field} must not be empty`)
  if (value.length > max) throw invalid(`${field} must be at most ${max} characters`)
  if (CONTROL_CHARS.test(value)) throw invalid(`${field} must not contain control characters`)
  return value
}

function sourceKind(value: unknown, field: string): RouterSourceKind {
  if (typeof value !== 'string' || !(ROUTER_SOURCE_KINDS as readonly string[]).includes(value)) {
    throw invalid(`${field} must be one of ${ROUTER_SOURCE_KINDS.join(', ')}`)
  }
  return value as RouterSourceKind
}

function accountKey(kind: string, account: string): string {
  return JSON.stringify([kind, account])
}

function itemKey(source: RouterSource): string {
  return JSON.stringify([source.kind, source.account, source.message, source.version ?? ''])
}

/** One canonical identity within one kind and account: the only scope a canonical key reaches. */
export function canonicalItemKey(kind: string, account: string, canonicalKey: string): string {
  return JSON.stringify([kind, account, canonicalKey])
}

function normalizeArea(value: unknown, index: number): RouterArea {
  const field = `areas[${index}]`
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  const id = plainString(value.id, `${field}.id`, ROUTER_AREA_ID_MAX)
  if (!AREA_ID_PATTERN.test(id)) {
    throw invalid(`${field}.id must be a lowercase slug of letters, digits, "-" or "_"`)
  }
  const name = plainString(value.name, `${field}.name`, ROUTER_AREA_NAME_MAX, { trimmed: true })
  const host = plainString(value.host, `${field}.host`, ROUTER_AREA_HOST_MAX, { trimmed: true })
  if (!Array.isArray(value.taskIds)) throw invalid(`${field}.taskIds must be an array`)
  const taskIds = value.taskIds.map((taskId, i) => plainString(taskId, `${field}.taskIds[${i}]`, TASK_ID_MAX))
  if (!Array.isArray(value.sources)) throw invalid(`${field}.sources must be an array`)
  const seen = new Set<string>()
  const sources = value.sources.map((source, i): RouterAreaSource => {
    const sourceField = `${field}.sources[${i}]`
    if (!isRecord(source)) throw invalid(`${sourceField} must be an object`)
    const kind = sourceKind(source.kind, `${sourceField}.kind`)
    const account = plainString(source.account, `${sourceField}.account`, ACCOUNT_MAX)
    const key = accountKey(kind, account)
    if (seen.has(key)) throw invalid(`${sourceField} repeats ${kind} account in area ${id}`)
    seen.add(key)
    if (source.includeAt !== undefined && (typeof source.includeAt !== 'number' || !Number.isFinite(source.includeAt) || source.includeAt < 0)) {
      throw invalid(`${sourceField}.includeAt must be a time in milliseconds`)
    }
    const at = typeof source.includeAt === 'number' ? { includeAt: source.includeAt } : {}
    if (source.include === undefined) return { kind, account, ...at }
    if (!Array.isArray(source.include) || source.include.length > ROUTER_INCLUDE_MAX) throw invalid(`${sourceField}.include must be a list of at most ${ROUTER_INCLUDE_MAX} labels`)
    const include = [...new Set(source.include.map((one, n) => plainString(one, `${sourceField}.include[${n}]`, ROUTER_LABEL_MAX, { trimmed: true }).trim()))]
    return include.length ? { kind, account, include, ...at } : { kind, account, ...at }
  })
  if (value.folders === undefined) return { id, name, host, taskIds, sources }
  if (!Array.isArray(value.folders) || value.folders.length > ROUTER_FOLDERS_MAX) throw invalid(`${field}.folders must be a list of at most ${ROUTER_FOLDERS_MAX} folders`)
  const folders = [...new Set(value.folders.map((one, i) => plainString(one, `${field}.folders[${i}]`, ROUTER_FOLDER_MAX, { trimmed: true }).trim()))]
  return folders.length ? { id, name, host, taskIds, sources, folders } : { id, name, host, taskIds, sources }
}

function normalizeRouter(value: unknown, index: number): RouterAssignment {
  const field = `routers[${index}]`
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  const taskId = plainString(value.taskId, `${field}.taskId`, TASK_ID_MAX)
  const areaId = plainString(value.areaId, `${field}.areaId`, ROUTER_AREA_ID_MAX)
  if (typeof value.paused !== 'boolean') throw invalid(`${field}.paused must be a boolean`)
  return { taskId, areaId, paused: value.paused }
}

function normalizeItem(value: unknown, index: number): RouterAreaItem {
  const field = `items[${index}]`
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  if (!isRecord(value.source)) throw invalid(`${field}.source must be an object`)
  const kind = sourceKind(value.source.kind, `${field}.source.kind`)
  const account = plainString(value.source.account, `${field}.source.account`, ACCOUNT_MAX)
  const message = plainString(value.source.message, `${field}.source.message`, MESSAGE_MAX)
  const areaId = plainString(value.areaId, `${field}.areaId`, ROUTER_AREA_ID_MAX)
  const version = value.source.version === undefined ? undefined
    : plainString(value.source.version, `${field}.source.version`, 200)
  const source = { kind, account, message, ...(version !== undefined ? { version } : {}) }
  if (value.arrivedAt !== undefined && (typeof value.arrivedAt !== 'number' || !Number.isFinite(value.arrivedAt))) throw invalid(`${field}.arrivedAt must be a time in milliseconds`)
  const arrivedAt = typeof value.arrivedAt === 'number' ? { arrivedAt: value.arrivedAt } : {}
  if (value.canonicalKey === undefined) return { source, areaId, ...arrivedAt }
  const canonicalKey = plainString(value.canonicalKey, `${field}.canonicalKey`, ROUTER_CANONICAL_KEY_MAX)
  return { source, areaId, canonicalKey, ...arrivedAt }
}

function normalizeAccountBinding(value: unknown, index: number): RouterAccountBinding {
  const field = `accountBindings[${index}]`
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  const kind = sourceKind(value.kind, `${field}.kind`)
  const account = plainString(value.account, `${field}.account`, ACCOUNT_MAX)
  const areaId = plainString(value.areaId, `${field}.areaId`, ROUTER_AREA_ID_MAX)
  if (typeof value.boundAt !== 'number' || !Number.isFinite(value.boundAt) || value.boundAt < 0) {
    throw invalid(`${field}.boundAt must be a time`)
  }
  return { kind, account, areaId, boundAt: value.boundAt }
}

function normalizeBinding(value: unknown, index: number): RouterRuleBinding {
  const field = `ruleBindings[${index}]`
  if (!isRecord(value)) throw invalid(`${field} must be an object`)
  const ruleId = plainString(value.ruleId, `${field}.ruleId`, 60)
  if (!ROUTER_RULE_ID_PATTERN.test(ruleId)) throw invalid(`${field}.ruleId is not a routing rule id`)
  const revision = plainString(value.revision, `${field}.revision`, 64)
  if (!ROUTER_RULE_REVISION_PATTERN.test(revision)) throw invalid(`${field}.revision must be a rule fingerprint`)
  const areaId = plainString(value.areaId, `${field}.areaId`, ROUTER_AREA_ID_MAX)
  if (typeof value.confirmedAt !== 'number' || !Number.isFinite(value.confirmedAt) || value.confirmedAt < 0) {
    throw invalid(`${field}.confirmedAt must be a time`)
  }
  return { ruleId, revision, areaId, confirmedAt: value.confirmedAt }
}

export function normalizeRouterAreas(value: unknown): RouterAreasFile {
  if (!isRecord(value)) throw invalid('Router areas must be an object')
  if (value.version !== 1) {
    throw new RouterAreaError('unsupported_version', 409, `Router areas version ${String(value.version)} is not supported by this Walnut`)
  }
  for (const key of ['areas', 'routers', 'items'] as const) {
    if (!Array.isArray(value[key])) throw invalid(`${key} must be an array`)
  }
  const areas = (value.areas as unknown[]).map(normalizeArea)
  const routers = (value.routers as unknown[]).map(normalizeRouter)
  const items = (value.items as unknown[]).map(normalizeItem)
  if (value.ruleBindings !== undefined && !Array.isArray(value.ruleBindings)) throw invalid('ruleBindings must be an array')
  const ruleBindings = ((value.ruleBindings ?? []) as unknown[]).map(normalizeBinding)
  if (value.accountBindings !== undefined && !Array.isArray(value.accountBindings)) throw invalid('accountBindings must be an array')
  const accountBindings = ((value.accountBindings ?? []) as unknown[]).map(normalizeAccountBinding)
  if (value.openItems !== undefined && !Array.isArray(value.openItems)) throw invalid('openItems must be an array')
  const openItems = ((value.openItems ?? []) as unknown[]).map((item, i) => {
    try { return normalizeItem(item, i) } catch (error) {
      if (error instanceof RouterAreaError) throw invalid(error.message.replace(/^items\[/, 'openItems['))
      throw error
    }
  })

  const areaById = new Map<string, RouterArea>()
  const taskOwner = new Map<string, string>()
  for (const area of areas) {
    if (areaById.has(area.id)) throw invalid(`Area id ${area.id} is used twice`)
    areaById.set(area.id, area)
    for (const taskId of area.taskIds) {
      const owner = taskOwner.get(taskId)
      if (owner !== undefined) throw invalid(`Task ${taskId} belongs to both ${owner} and ${area.id}`)
      taskOwner.set(taskId, area.id)
    }
  }

  const routerTasks = new Set<string>()
  const activeByArea = new Map<string, string>()
  for (const router of routers) {
    const area = areaById.get(router.areaId)
    if (!area) throw invalid(`Router ${router.taskId} names unknown area ${router.areaId}`)
    if (taskOwner.get(router.taskId) !== area.id) {
      throw invalid(`Router ${router.taskId} is not a task of area ${area.id}`)
    }
    if (routerTasks.has(router.taskId)) throw invalid(`Task ${router.taskId} is assigned as a router twice`)
    routerTasks.add(router.taskId)
    if (!router.paused) {
      const active = activeByArea.get(area.id)
      if (active !== undefined) {
        throw invalid(`Area ${area.id} has two active routers: ${active} and ${router.taskId}`)
      }
      activeByArea.set(area.id, router.taskId)
    }
  }

  const seenItems = new Set<string>()
  const canonicalArea = new Map<string, string>()
  // One exact source is listed once, closed or open; a canonical key never spans two areas either way.
  for (const item of [...items, ...openItems]) {
    const area = areaById.get(item.areaId)
    if (!area) throw invalid(`An item names unknown area ${item.areaId}`)
    const key = itemKey(item.source)
    if (seenItems.has(key)) throw invalid(`A ${item.source.kind} item of one account is listed twice`)
    seenItems.add(key)
    const allowed = area.sources.some((source) => source.kind === item.source.kind && source.account === item.source.account)
    if (!allowed) throw invalid(`Area ${area.id} has no ${item.source.kind} source for the item's account`)
    // Several exact items of one area may share a canonical key; two areas never do.
    if (item.canonicalKey !== undefined) {
      const ckey = canonicalItemKey(item.source.kind, item.source.account, item.canonicalKey)
      const owner = canonicalArea.get(ckey)
      if (owner !== undefined && owner !== item.areaId) {
        throw invalid(`A ${item.source.kind} item of one account is in both ${owner} and ${item.areaId} under one canonical identity`)
      }
      canonicalArea.set(ckey, item.areaId)
    }
  }

  const boundRules = new Set<string>()
  for (const binding of ruleBindings) {
    if (!areaById.has(binding.areaId)) throw invalid(`Rule ${binding.ruleId} is bound to unknown area ${binding.areaId}`)
    if (boundRules.has(binding.ruleId)) throw invalid(`Rule ${binding.ruleId} is bound twice`)
    boundRules.add(binding.ruleId)
  }

  const boundAccounts = new Set<string>()
  for (const binding of accountBindings) {
    const area = areaById.get(binding.areaId)
    if (!area) throw invalid(`Account binding names unknown area ${binding.areaId}`)
    const key = accountKey(binding.kind, binding.account)
    if (boundAccounts.has(key)) throw invalid(`A ${binding.kind} account is bound to an area twice`)
    boundAccounts.add(key)
    if (!area.sources.some((source) => source.kind === binding.kind && source.account === binding.account)) {
      throw invalid(`Area ${area.id} has no ${binding.kind} source for its bound account`)
    }
  }

  return {
    version: 1, areas, routers, items,
    ...(ruleBindings.length ? { ruleBindings } : {}),
    ...(accountBindings.length ? { accountBindings } : {}),
    ...(openItems.length ? { openItems } : {}),
  }
}

/** Every item an area's router handles: confirmed (restricted) ones, then a bound account's open arrivals. */
export function allAreaItems(file: Pick<RouterAreasFile, 'items' | 'openItems'>): RouterAreaItem[] {
  return [...file.items, ...(file.openItems ?? [])]
}

/** The area a whole account is bound to, if any. */
export function accountBinding(file: RouterAreasFile, kind: RouterSourceKind, account: string): RouterAccountBinding | undefined {
  return file.accountBindings?.find((one) => one.kind === kind && one.account === account)
}

/**
 * An item, a router or a task never moves to another area: its ledger (where it went) is that
 * area's, so a move could route it twice. Leaving the lists is fine (an open arrival whose mail
 * moved; since 2026-11-14 also a restricted item opened, and routed work leaving its area).
 */
export function assertNoReassignment(before: RouterAreasFile, after: RouterAreasFile): void {
  const nextItems = new Map(allAreaItems(after).map((item) => [itemKey(item.source), item]))
  for (const item of allAreaItems(before)) {
    const next = nextItems.get(itemKey(item.source))
    if (!next) continue
    if (next.areaId !== item.areaId) {
      throw new RouterAreaError('area_reassignment', 409, `A ${item.source.kind} item cannot move from area ${item.areaId} to ${next.areaId}`)
    }
    // A saved canonical key is the item's identity: it may be added, never changed or dropped.
    if (item.canonicalKey !== undefined && next.canonicalKey !== item.canonicalKey) {
      throw new RouterAreaError('area_reassignment', 409,
        `The canonical identity of a ${item.source.kind} item of area ${item.areaId} cannot be ${next.canonicalKey === undefined ? 'removed' : 'changed'}`)
    }
  }
  const nextTasks = new Map<string, string>()
  for (const area of after.areas) for (const taskId of area.taskIds) nextTasks.set(taskId, area.id)
  for (const area of before.areas) {
    for (const taskId of area.taskIds) {
      const next = nextTasks.get(taskId)
      if (next === undefined || next === area.id) continue
      throw new RouterAreaError('area_reassignment', 409, `Task ${taskId} cannot move from area ${area.id} to ${next}`)
    }
  }
}

/**
 * The areas as stored. The file is parsed once per version of it and shared (utils/json-kept.ts):
 * the live server read it about 560 times in 10 minutes (2026-11-22) while it changed a few
 * times a day.
 *
 * Checked once per version too, and shared: every request of a session asks for it
 * (gateway-policy.ts areaOpsForCaller, about 10,000 an hour), and checking 2,030 items again cost
 * 1.2 ms and a copy of them all each time (2026-12-30). Frozen, so a reader that changed it throws
 * instead of changing it for the others; a change goes through updateRouterAreas, which reads its own.
 */
export async function readRouterAreas(home: string): Promise<RouterAreasFile> {
  const raw = await readJsonFileKept<object>(routerAreasPath(home), emptyFile(), { readErrors: 'throw' })
  const known = checkedAreas.get(raw)
  if (known) return known
  const checked = deepFreeze(normalizeRouterAreas(raw))
  if (isRecord(raw)) checkedAreas.set(raw, checked)
  return checked
}

/** The checked areas of each parsed file still in use, by the parsed value json-kept shares. */
const checkedAreas = new WeakMap<object, RouterAreasFile>()

/** The task store stamped for isolated areas (core/router/data-version.ts), as a RouterAreaError. */
export async function ensureAreasDataVersion(home: string): Promise<void> {
  try {
    await ensureRouterDataVersion(home)
  } catch (error) {
    if (error instanceof RouterDataVersionError) throw new RouterAreaError('router_data_version', error.status, error.message)
    throw error
  }
}

export async function updateRouterAreas(
  home: string,
  change: (file: RouterAreasFile) => RouterAreasFile | Promise<RouterAreasFile>,
): Promise<RouterAreasFile> {
  const file = routerAreasPath(home)
  return updateJsonFile<RouterAreasFile>(
    file,
    emptyFile(),
    async () => {
      const before = normalizeRouterAreas(await readJsonFile<unknown>(file, emptyFile(), { readErrors: 'throw' }))
      const proposed = await change(structuredClone(before))
      const after = normalizeRouterAreas(proposed)
      assertNoReassignment(before, after)
      // The stamp lands before the file: a failed save leaves a 14 store, which only refuses old builds.
      if (after.areas.length > 0) await ensureAreasDataVersion(home)
      return after
    },
    { durable: true },
  )
}

function areaOf(file: RouterAreasFile, areaId: string): RouterArea | undefined {
  return file.areas.find((area) => area.id === areaId)
}

export function sourceArea(file: RouterAreasFile, source: RouterSource): RouterArea | undefined {
  const item = allAreaItems(file).find((entry) =>
    entry.source.kind === source.kind
    && entry.source.account === source.account
    && entry.source.message === source.message
    && (entry.source.version ?? '') === (source.version ?? ''))
  if (!item) return undefined
  const area = areaOf(file, item.areaId)
  if (!area) return undefined
  const allowed = area.sources.some((entry) => entry.kind === source.kind && entry.account === source.account)
  return allowed ? area : undefined
}

/**
 * The area a task runs isolated in: only a router's own (2026-11-14). The work a router hands items
 * to is ordinary work, whatever an older build marked on it.
 */
export function taskArea(file: RouterAreasFile, taskId: string): RouterArea | undefined {
  const router = file.routers.find((one) => one.taskId === taskId)
  return router ? file.areas.find((area) => area.id === router.areaId && area.taskIds.includes(taskId)) : undefined
}

export function activeRouter(file: RouterAreasFile, areaId: string): RouterAssignment | undefined {
  const area = areaOf(file, areaId)
  if (!area) return undefined
  return file.routers.find((router) => router.areaId === areaId && !router.paused && area.taskIds.includes(router.taskId))
}

export function assertSameArea(file: RouterAreasFile, source: RouterSource, targetTaskId: string): RouterArea {
  const from = sourceArea(file, source)
  if (!from) throw new RouterAreaError('source_unassigned', 403, `This ${source.kind} item is not assigned to any area`)
  const to = taskArea(file, targetTaskId)
  if (!to) throw new RouterAreaError('task_unassigned', 403, `Task ${targetTaskId} does not belong to any area`)
  if (to.id !== from.id) {
    throw new RouterAreaError('cross_area', 403, `This item belongs to area ${from.id}, not to area ${to.id} of task ${targetTaskId}`)
  }
  return from
}
