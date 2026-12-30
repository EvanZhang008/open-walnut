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
 *   - the old machine gets a host row when the config has none for it (under its key, or by its
 *     network id under any name): a `transport: net` row when the old leader said its host-network id
 *     (`oldEndpoint`), so the new leader dials it as it dials every machine on the network (net-mac.ts
 *     lets the new holder in at the handover); else a `transport: door` row (hosts/link.ts
 *     DOOR_TRANSPORT): behind a router the new leader reaches it only through the door its host service
 *     dials, and the door lets in only a host with a row (session-channel/leader-issue.ts
 *     configuredHostKeys), which the person sees on Remote Hosts and can remove. A row of the person's
 *     own (turned off too) is kept as it is, and a row the step wrote that the person removes is not
 *     written again: the step runs once per switch (below), and its record says which row it added. A
 *     door row an earlier switch wrote becomes a network row once a switch knows the network id.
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
import { normalizeTag } from '../../hosts/capabilities.js'
import { addressOf } from '../../hosts/new-host-keep.js'
import { netHostname } from '../../net/net-rows.js'
import { oldMachineRow } from './old-machine-rows.js'
import { DOOR_TRANSPORT, doorHostname, reachedOnlyThroughDoor } from '../../hosts/link.js'
import { machineFactsFile } from '../former-leader.js'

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
  /** The old machine's row in the promoted config (its network row under any name, else its key). */
  oldHost: string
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
  /** When the step first ran (former-leader.ts formerLeader picks the newest by it). */
  at?: string
  /** With `done`: the files it wrote. */
  files?: string[]
  /** With `done`: the host row it added for the old machine, if any (never written again for this switch). */
  addedRow?: string
  /** With `done`: the old machine's row in the promoted config. */
  oldHost?: string
  done?: true
}

/** The step's record (former-leader.ts reads the newest finished one: the machine that led before). */
export { machineFactsFile }

/**
 * The host profiles this switch's step rewrote in `home` (relative), for the trial's self-check: there
 * to be checked, not their size. Read from the step's record, so a trial resumed in another process knows.
 */
export function machineFactsFiles(home: string, switchId: string): string[] {
  const kept = parsed(readText(machineFactsFile(home, switchId))) as Partial<Kept> | null
  if (!kept?.done || typeof kept.oldMachine !== 'string') return []
  if (Array.isArray(kept.files)) return kept.files.filter((f): f is string => typeof f === 'string' && f.startsWith('hosts/'))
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

/** Capability words as capabilities.ts reads them (lower-cased, once each). */
const tags = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).map(normalizeTag).filter((t): t is string => !!t))]

/** The capabilities a machine's profile keeps when no host row holds them (the old machine had none). */
const declaredOf = (profile: Record<string, unknown> | null): string[] => tags(profile?.declaredCapabilities)

interface ConfigMove {
  changed: boolean
  addedRow?: string
  /** The old machine's declared capabilities that no host row took: its profile keeps them. */
  homeless: string[]
  /** The old machine's row (found by its network id under any name, or its key), or null: none. */
  oldKey: string | null
}

/** Delete a top-level key, keeping the comment above it (it may be the file's own first comment). */
function deleteKeepingComment(doc: YAML.Document, key: string): void {
  const map = doc.contents
  if (YAML.isMap(map)) {
    const i = map.items.findIndex((item) => YAML.isScalar(item.key) && item.key.value === key)
    const pair = i >= 0 ? map.items[i] : undefined
    const comment = pair && YAML.isScalar(pair.key) ? pair.key.commentBefore : undefined
    if (comment) {
      const next = map.items[i + 1]
      if (next && YAML.isScalar(next.key)) next.key.commentBefore = next.key.commentBefore ? `${comment}\n${next.key.commentBefore}` : comment
      else doc.comment = doc.comment ? `${comment}\n${doc.comment}` : comment
    }
  }
  doc.delete(key)
}

/**
 * The key of the old machine's row in `home`'s config as the promotion's machine-facts step will hold it: a row already
 * there for its network id (under any name) or under its host key, else its host key (the step writes the row). The
 * checks and the sessions that move to the old machine name this row (promote.ts), the same one its description is under.
 */
export function oldMachineRowKey(home: string, o: { oldMachine: string; oldEndpoint?: string }): string {
  const hosts = (YAML.parse(readText(path.join(home, 'config.yaml')) ?? '') as { hosts?: unknown } | null)?.hosts
  const rows = hosts && typeof hosts === 'object' && !Array.isArray(hosts) ? hosts as Record<string, unknown> : {}
  return oldMachineRow(rows, o.oldMachine, o.oldEndpoint?.toLowerCase())?.key ?? o.oldMachine
}

/** config.yaml: the declared capabilities follow their machine, and the old machine gets its row. */
function moveConfig(home: string, o: MachineFactsInput, kept: { localCaps: string[]; newCaps: string[] | null }): ConfigMove {
  const file = path.join(home, 'config.yaml')
  const doc = YAML.parseDocument(readText(file) ?? '')
  const hostsNode = doc.get('hosts', true)
  // `hosts:` with no value reads as none; a list or a word there is not ours to rewrite.
  const hostsUsable = hostsNode === undefined || YAML.isMap(hostsNode) || (YAML.isScalar(hostsNode) && hostsNode.value === null)
  const hostsJs = (): Record<string, Record<string, unknown>> => {
    const h = (doc.toJS() as { hosts?: unknown } | null)?.hosts
    return h && typeof h === 'object' && !Array.isArray(h) ? h as Record<string, Record<string, unknown>> : {}
  }
  let addedRow: string | undefined
  let changed = false
  // It led until now, so it holds everything already: no new machine that keeps no copy (hosts/new-host-keep.ts).
  const keptAsBefore = (): void => {
    const kept = doc.getIn(['hosts_found', 'kept_as_before'], true)
    if (YAML.isSeq(kept)) kept.add(doc.createNode(addressOf(hostsJs()[o.oldMachine])))
  }
  // The old machine's row: one already there for its network id (under any name), else its key.
  const endpoint = o.oldEndpoint?.toLowerCase()
  let oldKey: string | null = null
  if (hostsUsable) {
    const found = oldMachineRow(hostsJs(), o.oldMachine, endpoint)
    const own = hostsJs()[o.oldMachine]
    oldKey = found?.key ?? null
    // A door row an earlier switch wrote for it (only a switch writes one), now that this switch knows its
    // network id: the network row it would write, the row's other words kept, so the new leader dials it.
    if (oldKey === o.oldMachine && !found?.byEndpoint && endpoint && reachedOnlyThroughDoor(own)) {
      doc.setIn(['hosts', o.oldMachine, 'hostname'], netHostname(o.oldMachine))
      doc.setIn(['hosts', o.oldMachine, 'transport'], 'net')
      doc.setIn(['hosts', o.oldMachine, 'endpoint'], endpoint)
      keptAsBefore()
      changed = true
    }
    if (!oldKey) {
      if (!YAML.isMap(doc.get('hosts', true))) doc.set('hosts', doc.createNode({}))
      // By its network id when it is on one; else only through the door it dials (nothing else reaches it behind a router).
      doc.setIn(['hosts', o.oldMachine], doc.createNode(endpoint
        ? { hostname: netHostname(o.oldMachine), label: o.oldMachine, transport: 'net', endpoint, enabled: true }
        : { hostname: doorHostname(o.oldMachine), label: o.oldMachine, transport: DOOR_TRANSPORT, enabled: true }))
      oldKey = addedRow = o.oldMachine
      keptAsBefore()
      changed = true
    }
  }
  let homeless: string[] = []
  if (kept.localCaps.length) {
    if (oldKey) {
      // The row's own words stay as written; only the ones it lacks are added.
      const raw = hostsJs()[oldKey]?.capabilities
      const had = Array.isArray(raw) ? raw : []
      const add = kept.localCaps.filter((t) => !tags(had).includes(t))
      if (add.length) { doc.setIn(['hosts', oldKey, 'capabilities'], doc.createNode([...had, ...add])); changed = true }
    } else homeless = kept.localCaps
  }
  // The new machine's row gives up the words it hands to `local_capabilities` (one place for them:
  // a word the person removes from this machine while it leads must not come back from its row).
  if (kept.newCaps?.length && o.newMachine && hostsUsable && YAML.isMap(doc.get('hosts', true)) && doc.hasIn(['hosts', o.newMachine, 'capabilities'])) {
    doc.deleteIn(['hosts', o.newMachine, 'capabilities'])
    changed = true
  }
  const localNow = tags((doc.toJS() as { local_capabilities?: unknown } | null)?.local_capabilities)
  if (kept.newCaps?.length) {
    if (JSON.stringify(localNow) !== JSON.stringify(kept.newCaps)) { doc.set('local_capabilities', doc.createNode(kept.newCaps)); changed = true }
  } else if (doc.has('local_capabilities')) { deleteKeepingComment(doc, 'local_capabilities'); changed = true }
  if (changed) writeAtomic(file, String(doc))
  return { changed, homeless, oldKey, ...(addedRow ? { addedRow } : {}) }
}

/**
 * The capabilities the copy's config declared: this machine's (`local_capabilities`) and the new
 * machine's, from its row, else from its profile (kept there by an earlier switch away from it).
 */
function readCaps(home: string, newMachine: string | null, newProfile: string | null): { localCaps: string[]; newCaps: string[] | null } {
  const raw = YAML.parse(readText(path.join(home, 'config.yaml')) ?? '') as Record<string, unknown> | null
  const hosts = raw?.hosts && typeof raw.hosts === 'object' && !Array.isArray(raw.hosts) ? raw.hosts as Record<string, { capabilities?: unknown } | undefined> : {}
  const row = newMachine && Object.hasOwn(hosts, newMachine) ? hosts[newMachine] : undefined
  const fromProfile = declaredOf(parsed(newProfile))
  return { localCaps: tags(raw?.local_capabilities), newCaps: row?.capabilities !== undefined ? tags(row.capabilities) : fromProfile.length ? fromProfile : null }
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
  if (kept?.done) return { alreadyDone: true, files: kept.files ?? [], oldHost: typeof kept.oldHost === 'string' ? kept.oldHost : o.oldMachine, ...(typeof kept.addedRow === 'string' ? { addedRow: kept.addedRow } : {}) }
  if (!kept) {
    kept = {
      v: 1, oldMachine: o.oldMachine, newMachine: o.newMachine ?? null,
      localProfile: readText(at(LOCAL)), newProfile: o.newMachine ? readText(at(o.newMachine)) : null, oldProfile: readText(at(o.oldMachine)),
      caps: readCaps(home, o.newMachine ?? null, o.newMachine ? readText(at(o.newMachine)) : null), at: new Date().toISOString(),
    }
    // A profile the copy holds but cannot read is copy damage (its size is not checked: it is rewritten here).
    for (const [name, text] of [[LOCAL, kept.localProfile], [o.newMachine, kept.newProfile]] as const) {
      if (text !== null && !parsed(text)) throw new Error(`machine facts: hosts/${name}.json in the copy is not a profile (cut short or damaged): the switch stops here`)
    }
    fs.mkdirSync(path.dirname(record), { recursive: true })
    writeAtomic(record, `${JSON.stringify(kept, null, 2)}\n`)
  }
  const files: string[] = []
  const cfg = moveConfig(home, o, kept.caps ?? { localCaps: [], newCaps: null })
  if (cfg.changed) files.push('config.yaml')
  fs.mkdirSync(dir, { recursive: true })
  // The old machine's own description, under the key its row has (the one the fleet card reads);
  // the capabilities declared for it that no row took stay with it there (only these: a word the
  // person removed since must not come back), and are `local_capabilities` again when it leads again.
  const oldHost = cfg.oldKey ?? o.oldMachine
  const oldThere = oldHost === o.oldMachine ? kept.oldProfile : readText(at(oldHost))
  if (kept.localProfile !== null || cfg.homeless.length) {
    // With no description of its own in the copy, what the fleet knew of it stays.
    const { declaredCapabilities: _stale, ...profile } = kept.localProfile !== null
      ? asProfileOf(oldHost, parsed(kept.localProfile), parsed(oldThere)) : { ...(parsed(oldThere) ?? { host: oldHost, kind: 'unknown', kindReasons: [] }), host: oldHost }
    writeAtomic(at(oldHost), `${JSON.stringify({ ...profile, ...(cfg.homeless.length ? { declaredCapabilities: cfg.homeless } : {}) }, null, 2)}\n`)
    files.push(`hosts/${oldHost}.json`)
  }
  // This machine's, as the old leader knew it, is `__local__` now (or an empty one: the first probe
  // fills it); what it kept as declared capabilities is `local_capabilities` now (moveConfig), so
  // its old alias's profile no longer holds them.
  if (kept.localProfile !== null || kept.newProfile !== null) {
    const { declaredCapabilities: _moved, ...mine } = asProfileOf(LOCAL, parsed(kept.newProfile), null)
    writeAtomic(at(LOCAL), `${JSON.stringify(mine, null, 2)}\n`)
    files.push(`hosts/${LOCAL}.json`)
  }
  const newOld = parsed(kept.newProfile)
  if (o.newMachine && newOld && 'declaredCapabilities' in newOld) {
    const { declaredCapabilities: _taken, ...rest } = newOld
    writeAtomic(at(o.newMachine), `${JSON.stringify(rest, null, 2)}\n`)
    files.push(`hosts/${o.newMachine}.json`)
  }
  // The row it added, if any: a done step never writes it again, so a row the person removes stays removed.
  writeAtomic(record, `${JSON.stringify({ ...kept, files, oldHost, ...(cfg.addedRow ? { addedRow: cfg.addedRow } : {}), done: true }, null, 2)}\n`)
  return { alreadyDone: false, files, oldHost, ...(cfg.addedRow ? { addedRow: cfg.addedRow } : {}) }
}
