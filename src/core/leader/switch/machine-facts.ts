/**
 * What describes a machine follows the machine, after a switch between machines (promote.ts, the
 * step after the session hosts).
 *
 * A Walnut keeps its own machine's description under `__local__`, and every other machine under its
 * host key: the profile (`hosts/<alias>.json`: the probe, the kind, the person's note, the learned
 * summary) and the capabilities the person declared (`local_capabilities` in config.yaml, and
 * `hosts.<key>.capabilities`). The standby copies `hosts/` and config.yaml whole, so without this the
 * new leader's `__local__` would read as the old machine (a Linux box with the Mac's macOS, iOS and
 * home: `@ios` would pick the leader itself), and the old machine, now one of its hosts, would read as
 * a stranger. So in the promoted home:
 *
 *   - the old leader's `__local__` profile becomes the old machine's (its host key, `oldMachine`), its
 *     declared `local_capabilities` join that host's `capabilities`;
 *   - the new machine's profile under its host key (`newMachine`, when the old leader had it as a host)
 *     becomes `__local__`, its declared capabilities `local_capabilities`; with none, `__local__` starts
 *     empty and this machine's first probe fills it;
 *   - the old machine gets a host row when the config has none for its key and the old leader said
 *     its host-network id (`oldEndpoint`): a `transport: net` row, so the new leader dials it as it
 *     dials every machine on the network (net-mac.ts lets the new holder in at the handover).
 *
 * Run once per switch: the swap is not its own inverse. What the step reads is kept first
 * (`local/leader-switch/machine-facts-<switch>.json`), and a promotion resumed after a kill derives
 * the same result from it; its `done` says it finished. The profiles keep their size-checked place in
 * the batch (self-check.ts compares sizes): the promotion names the files it changed (`files`), and
 * the trial checks only that they are there.
 */
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { writeAtomic } from './home-paths.js'

const LOCAL = '__local__'
/** A host key as config.yaml's hosts take it (settings.ts host_key, host-profile.ts SAFE_ALIAS). */
const KEY_RE = /^[A-Za-z0-9_.@-]{1,128}$/

export interface MachineFactsInput {
  /** The old leader machine's host key in the promoted config (promote.ts reverseStandbyHost). */
  oldMachine: string
  /** This machine's host key there, when the old leader had it as a host (promote.ts ownHostKey). */
  newMachine?: string
  /** The old leader machine's host-network id, when it is on one (the ticket's sourceNetEndpoint). */
  oldEndpoint?: string
}

export interface MachineFactsResult {
  alreadyDone: boolean
  /** Files under the home the step wrote (relative): the trial checks they are there, not their size. */
  files: string[]
  /** The host row it added for the old machine, if any. */
  addedRow?: string
}

interface Kept {
  v: 1
  oldMachine: string
  newMachine: string | null
  /** The files as the copy held them (null: none). */
  localProfile: string | null
  newProfile: string | null
  oldProfile: string | null
  done?: true
}

export function machineFactsFile(home: string, switchId: string): string {
  return path.join(home, 'local', 'leader-switch', `machine-facts-${switchId}.json`)
}

/**
 * The host profiles this switch's step rewrote in `home` (relative), for the trial's self-check: there
 * to be checked, not their size. Read from the step's record, so a trial resumed in another process knows.
 */
export function machineFactsFiles(home: string, switchId: string): string[] {
  const kept = parsed(readText(machineFactsFile(home, switchId))) as Partial<Kept> | null
  if (!kept?.done || typeof kept.oldMachine !== 'string') return []
  return [
    ...(kept.localProfile != null ? [`hosts/${kept.oldMachine}.json`] : []),
    ...(kept.localProfile != null || kept.newProfile != null ? [`hosts/${LOCAL}.json`] : []),
  ]
}

const readText = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8') } catch { return null } }

function parsed(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch { return null }
}

/** A profile as another alias's: link facts of its old alias dropped (a hello, a twin pair), its observed maps joined with what the target had. */
function asProfileOf(alias: string, from: Record<string, unknown> | null, into: Record<string, unknown> | null): Record<string, unknown> {
  const { machine: _m, sameDaemon: _s, connectedAt: _c, ...rest } = from ?? {}
  const obs = (p: Record<string, unknown> | null) => (p?.observed && typeof p.observed === 'object' ? p.observed as { repoPaths?: object; reaches?: object } : {})
  const base = from ? rest : { kind: 'unknown', kindReasons: [] }
  return {
    ...base, host: alias,
    observed: { repoPaths: { ...obs(into).repoPaths, ...obs(from).repoPaths }, reaches: { ...obs(into).reaches, ...obs(from).reaches } },
    updatedAt: new Date().toISOString(),
  }
}

const tags = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])

/** config.yaml: the declared capabilities follow their machine, and the old machine gets its row. */
function moveConfig(home: string, o: MachineFactsInput, kept: { localCaps: string[]; newCaps: string[] | null }): { changed: boolean; addedRow?: string } {
  const file = path.join(home, 'config.yaml')
  const doc = YAML.parseDocument(readText(file) ?? '')
  const rowOf = (key: string): Record<string, unknown> | null => {
    const hosts = (doc.toJS() as { hosts?: unknown } | null)?.hosts
    const row = hosts && typeof hosts === 'object' && Object.hasOwn(hosts, key) ? (hosts as Record<string, unknown>)[key] : undefined
    return row && typeof row === 'object' ? row as Record<string, unknown> : null
  }
  let addedRow: string | undefined
  let changed = false
  if (!rowOf(o.oldMachine) && o.oldEndpoint) {
    doc.setIn(['hosts', o.oldMachine], doc.createNode({ hostname: `${o.oldMachine}.walnut-net.invalid`, label: o.oldMachine, transport: 'net', endpoint: o.oldEndpoint.toLowerCase(), enabled: true }))
    addedRow = o.oldMachine
    changed = true
  }
  const oldRow = rowOf(o.oldMachine)
  if (kept.localCaps.length && oldRow) {
    const had = tags(oldRow.capabilities)
    const next = [...new Set([...had, ...kept.localCaps])]
    if (next.length !== had.length) { doc.setIn(['hosts', o.oldMachine, 'capabilities'], doc.createNode(next)); changed = true }
  }
  const localNow = tags((doc.toJS() as { local_capabilities?: unknown } | null)?.local_capabilities)
  if (kept.newCaps?.length) {
    if (JSON.stringify(localNow) !== JSON.stringify(kept.newCaps)) { doc.set('local_capabilities', doc.createNode(kept.newCaps)); changed = true }
  } else if (doc.has('local_capabilities')) { doc.delete('local_capabilities'); changed = true }
  if (changed) writeAtomic(file, String(doc))
  return { changed, ...(addedRow ? { addedRow } : {}) }
}

/** The capabilities the copy's config declared: this machine's (`local_capabilities`) and the new machine's row. */
function readCaps(home: string, newMachine: string | null): { localCaps: string[]; newCaps: string[] | null } {
  const raw = YAML.parse(readText(path.join(home, 'config.yaml')) ?? '') as Record<string, unknown> | null
  const hosts = raw?.hosts && typeof raw.hosts === 'object' ? raw.hosts as Record<string, { capabilities?: unknown } | undefined> : {}
  const row = newMachine && Object.hasOwn(hosts, newMachine) ? hosts[newMachine] : undefined
  return { localCaps: tags(raw?.local_capabilities), newCaps: row ? tags(row.capabilities) : null }
}

/**
 * Move the machines' descriptions in the promoted home `home` (above). `switchId` keys the step's
 * record. Throws on a key config.yaml's hosts cannot hold.
 */
export function moveMachineFacts(home: string, switchId: string, o: MachineFactsInput): MachineFactsResult {
  for (const key of [o.oldMachine, ...(o.newMachine ? [o.newMachine] : [])]) {
    if (!KEY_RE.test(key) || key === LOCAL) throw new Error(`machine facts: ${JSON.stringify(key)} is not a host key`)
  }
  if (o.newMachine === o.oldMachine) throw new Error('machine facts: the old and the new machine have one host key')
  const record = machineFactsFile(home, switchId)
  const dir = path.join(home, 'hosts')
  const at = (alias: string) => path.join(dir, `${alias}.json`)
  let kept = parsed(readText(record)) as (Kept & { caps?: { localCaps: string[]; newCaps: string[] | null } }) | null
  if (kept?.done) return { alreadyDone: true, files: [] }
  if (!kept) {
    kept = {
      v: 1, oldMachine: o.oldMachine, newMachine: o.newMachine ?? null,
      localProfile: readText(at(LOCAL)), newProfile: o.newMachine ? readText(at(o.newMachine)) : null, oldProfile: readText(at(o.oldMachine)),
      caps: readCaps(home, o.newMachine ?? null),
    }
    fs.mkdirSync(path.dirname(record), { recursive: true })
    writeAtomic(record, `${JSON.stringify(kept, null, 2)}\n`)
  }
  const files: string[] = []
  fs.mkdirSync(dir, { recursive: true })
  // The old machine's own description, under its key now.
  if (kept.localProfile !== null) {
    writeAtomic(at(o.oldMachine), `${JSON.stringify(asProfileOf(o.oldMachine, parsed(kept.localProfile), parsed(kept.oldProfile)), null, 2)}\n`)
    files.push(`hosts/${o.oldMachine}.json`)
  }
  // This machine's, as the old leader knew it, is `__local__` now (or an empty one: the first probe fills it).
  if (kept.localProfile !== null || kept.newProfile !== null) {
    writeAtomic(at(LOCAL), `${JSON.stringify(asProfileOf(LOCAL, parsed(kept.newProfile), null), null, 2)}\n`)
    files.push(`hosts/${LOCAL}.json`)
  }
  const cfg = moveConfig(home, o, kept.caps ?? { localCaps: [], newCaps: null })
  if (cfg.changed) files.push('config.yaml')
  writeAtomic(record, `${JSON.stringify({ ...kept, done: true }, null, 2)}\n`)
  return { alreadyDone: false, files, ...(cfg.addedRow ? { addedRow: cfg.addedRow } : {}) }
}
