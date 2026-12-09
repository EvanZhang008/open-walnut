/**
 * A setup of the leader switch from Settings > Remote Hosts (docs/reference/leader-switch-hosts.md, "Setup"), in the
 * order the product needs: check, save the two sections, restart (the permission loads only when Walnut starts,
 * server.ts), then set the witnesses up and read them back (setup-follow.ts: `witnesses init` needs the permission
 * loaded). The first copy runs beside it from the save on (the standby runner picks `standby` up at once). The facts
 * come through SetupDeps (setup-facts.ts in production), so every rule here is tested with stand-ins.
 */
import { placesFor, judgePicks, buildSections, hereHostKey, hostPlaceKey, witnessEntries, COMPANION_KEY, type PlaceFacts, type SetupPlace, type SetupSections, type SetupWitness, type PickJudgement } from './setup-plan.js'
import { removeSetupRecord, writeSetupRecord, type SetupRecord } from './setup-record.js'
import { parseSwitchSettings } from './settings.js'
import type { WitnessSeen } from './witness-wire.js'

export type SetupRowKey = 'walnut' | 'room' | 'copy-link' | 'witnesses-there' | 'first-lead' | 'way-back'
/** `note`: said, and the save goes ahead anyway (what a later switch still needs). */
export interface SetupRow { key: SetupRowKey; state: 'ready' | 'refused' | 'checking' | 'note'; facts?: Record<string, unknown>; why?: string }
export interface SetupCheck { host: string; at: number; rows: SetupRow[]; ready: boolean; problems: string[] }

export interface SetupDeps {
  home: string
  now(): number
  /** This machine's id. */
  me(): string | null
  /** The port this server listens on. */
  port(): number
  /** Where a copy from the other machine lands on this one (outside the home). */
  hereStandbyDir(): string
  placeFacts(): Promise<PlaceFacts>
  /** The standby host's HOME, absolute; null: not known. */
  hostHome(alias: string): Promise<string | null>
  /** Free bytes on the disk holding the host's HOME, as last read, and when. */
  hostFree(alias: string): { freeBytes: number; at: number } | null
  /** The size of what a batch takes from this home: measured once a while (null while measuring). */
  homeBytes(): Promise<number | null>
  /** The version `argv --version` answers on the host (its first word), or why it did not. */
  hostWalnut(alias: string, argv: string[]): Promise<{ version: string } | { why: string }>
  ourVersion(): string
  /** `standby.walnut` for the host. */
  launcher(): string[]
  /** This server's daemon link to the host is up. */
  linkUp(alias: string): boolean
  /**
   * What each picked witness holds, read the ways this server's first lead will take (the companion's door, a door the
   * host dialed), with no key kept: `absent` or `blank` is a witness a first setup may make.
   */
  readWitnesses(witnesses: readonly SetupWitness[]): Promise<Array<{ id: string; seen: WitnessSeen; why?: string }>>
  /** What config.yaml holds now, and whether this server runs a permission (one loaded before an undo, until a restart). */
  configState(): { flag: boolean; hasSwitch: boolean; hasStandby: boolean; permitLoaded?: boolean }
  /** Write both sections at once (config.yaml, under its lock), and tell the windows. False: either is there already. */
  writeSections(s: SetupSections): Promise<boolean>
  /** Start the first copy now (the standby runner's reconcile). */
  startCopy(): Promise<void>
  /** This server leads (not a follower). */
  leads(): boolean
}

/** Twice the home: the copy's chunks and the applied files are on that disk together during the first batch. */
export const FIRST_COPY_FACTOR = 2

export class SetupRefused extends Error {
  constructor(readonly code: string, message: string, readonly status = 409, readonly check?: SetupCheck) { super(message); this.name = 'SetupRefused' }
}

function targetPlace(places: readonly SetupPlace[], host: string): SetupPlace {
  const p = places.find((pl) => pl.key === hostPlaceKey(host))
  if (!p) throw new SetupRefused('not_a_host', `${host} is not a host Walnut can keep a standby copy on (it is not in Remote Hosts, or it is this computer)`, 404)
  if (p.why) throw new SetupRefused('host_not_ready', `${p.label} cannot keep a standby copy now: ${p.why}`)
  return p
}

/** The setup's check of host `host` with witnesses `keys` (place keys, in slot order). Changes nothing. */
export async function setupCheck(host: string, keys: readonly string[], d: SetupDeps): Promise<SetupCheck> {
  return (await checkWith(host, keys, d, await d.placeFacts())).check
}

/** The check on one read of the facts; the save builds its sections from the same read. */
async function checkWith(host: string, keys: readonly string[], d: SetupDeps, facts: PlaceFacts): Promise<{ check: SetupCheck; j: PickJudgement; target: SetupPlace }> {
  const places = placesFor(facts)
  const target = targetPlace(places, host)
  const j: PickJudgement = judgePicks(places, keys, host)
  // Read only once every pick is reached before the first lead: an unreached one refuses on its own.
  const readable = !j.problems.length && j.firstLead.count >= j.firstLead.need
  const [walnut, room, seen] = await Promise.all([
    walnutRow(host, target.label, d), roomRow(host, target.label, d),
    readable ? d.readWitnesses(witnessEntries(j.picked)).catch((err: unknown) => (err instanceof Error ? err.message : String(err))) : Promise.resolve(null),
  ])
  const rows: SetupRow[] = [
    walnut,
    room,
    d.linkUp(host)
      ? { key: 'copy-link', state: 'ready' }
      : { key: 'copy-link', state: 'refused', why: `this computer does not reach ${target.label}'s Walnut server now` },
    { key: 'witnesses-there', state: j.targetReach.count >= j.targetReach.need ? 'ready' : 'refused', facts: { count: j.targetReach.count, of: keys.length, need: j.targetReach.need },
      ...(j.targetReach.count >= j.targetReach.need ? {} : { why: `${target.label} reaches a witness without this computer only on its own machine or at the Cloud companion: pick ${target.label} and the Cloud companion` }) },
    firstLeadRow(j, keys.length, seen),
    wayBackRow(facts),
  ]
  const check = { host, at: d.now(), rows, ready: !j.problems.length && rows.every((r) => r.state === 'ready' || r.state === 'note'), problems: j.problems }
  return { check, j, target }
}

/**
 * Every witness reached before the first lead, and each holding nothing at all: a first setup makes a witness only when
 * every other one of the list was read and holds nothing (witness-wire.ts setupAllowed), and a witness that keeps a key
 * refuses another one (key_differs). So one left by an earlier setup (a record, even a blank one, or a key alone) or one
 * that does not answer would leave this server waiting for its first lead after the restart: only `absent` passes.
 */
function firstLeadRow(j: PickJudgement, of: number, seen: Array<{ id: string; seen: WitnessSeen; why?: string }> | string | null): SetupRow {
  const facts = { count: j.firstLead.count, of, need: j.firstLead.need }
  if (j.firstLead.count < j.firstLead.need) return { key: 'first-lead', state: 'refused', facts, why: j.firstLead.missing.map((m) => m.why).join('; ') }
  // Not read: the picks have a problem of their own (said above the rows).
  if (seen === null) return { key: 'first-lead', state: 'refused', facts, why: 'the witnesses are read once the picks are put right' }
  if (typeof seen === 'string') return { key: 'first-lead', state: 'refused', facts, why: `the witnesses could not be read: ${seen}` }
  const held = j.picked.map((pick, n) => { const r = seen.find((x) => x.id === `w${n + 1}`); return { pick, s: r?.seen ?? 'unreached', why: r?.why } }).filter((x) => x.s !== 'absent')
  if (!held.length) return { key: 'first-lead', state: 'ready', facts: { ...facts, empty: of } }
  return {
    key: 'first-lead', state: 'refused', facts: { ...facts, empty: of - held.length, kept: held.map(({ pick }) => pick.key) },
    why: held.map(({ pick, s, why }) => (s === 'unreached'
      ? (why ? `${pick.label}: ${why}` : `${pick.label} did not answer the read, or keeps a witness of this Walnut from an earlier setup`)
      : `${pick.label} keeps a witness of this Walnut from an earlier setup, and a setup starts only where none is kept`)).join('; '),
  }
}

/** The copy back to this computer after a switch goes through this computer's own host row (final-stop.ts). Said, never refused. */
function wayBackRow(facts: PlaceFacts): SetupRow {
  const key = hereHostKey(facts)
  return key ? { key: 'way-back', state: 'ready', facts: { hostKey: key } }
    : { key: 'way-back', state: 'note', why: 'Remote Hosts has no row that is this computer, so a switch could not send the copy back here yet' }
}

async function walnutRow(host: string, label: string, d: SetupDeps): Promise<SetupRow> {
  const ours = d.ourVersion()
  const r = await d.hostWalnut(host, [...d.launcher(), '--version'])
  if ('why' in r) return { key: 'walnut', state: 'refused', facts: { ourVersion: ours }, why: `Walnut on ${label} did not answer: ${r.why}` }
  return r.version === ours
    ? { key: 'walnut', state: 'ready', facts: { version: r.version, ourVersion: ours } }
    : { key: 'walnut', state: 'refused', facts: { version: r.version, ourVersion: ours }, why: `${label} has Walnut ${r.version} and this computer ${ours}: update ${label} first (Walnut on this host, Update to this build)` }
}

async function roomRow(host: string, label: string, d: SetupDeps): Promise<SetupRow> {
  const bytes = await d.homeBytes()
  if (bytes === null) return { key: 'room', state: 'checking' }
  const need = bytes * FIRST_COPY_FACTOR
  const free = d.hostFree(host)
  if (!free) return { key: 'room', state: 'refused', facts: { homeBytes: bytes, needBytes: need }, why: `the free space on ${label} is not known yet: it is read when the host reports its readings` }
  const facts = { homeBytes: bytes, needBytes: need, freeBytes: free.freeBytes, readAt: free.at }
  return free.freeBytes >= need ? { key: 'room', state: 'ready', facts } : { key: 'room', state: 'refused', facts, why: `${label} has too little free space for the first copy` }
}

let saving = false

/**
 * Save the setup: check again, then write the setup's record and `standby` and `leader_switch`, and start the first
 * copy. The sections are built from the very facts the check judged. The record goes first: a crash after it leaves a
 * record with no sections, which the page ignores and the next save replaces; a crash after both is a saved setup.
 */
export async function saveSetup(host: string, keys: readonly string[], d: SetupDeps): Promise<SetupRecord> {
  if (saving) throw new SetupRefused('setup_running', 'a setup is being saved now')
  saving = true
  try {
    const st = d.configState()
    if (!st.flag) throw new SetupRefused('flag_off', 'the experiment Switchable leader is off', 404)
    if (!d.leads()) throw new SetupRefused('not_the_leader', 'only the main Walnut sets the leader switch up')
    if (st.hasSwitch || st.hasStandby) throw new SetupRefused('already_set_up', ALREADY)
    if (st.permitLoaded) throw new SetupRefused('restart_first', 'Walnut still runs the permission of the setup that was undone: restart it first')
    const facts = await d.placeFacts()
    const { check, j, target } = await checkWith(host, keys, d, facts)
    if (!check.ready) {
      const why = [...check.problems, ...check.rows.filter((r) => r.state !== 'ready' && r.state !== 'note').map((r) => r.why ?? `${r.key} is still being checked`)]
      throw new SetupRefused('not_ready', `not saved: ${why.join('; ')}`, 409, check)
    }
    const me = d.me()
    if (!me) throw new SetupRefused('no_machine_id', 'this computer has no machine id to name it by')
    const home = await d.hostHome(host)
    if (!home || !home.startsWith('/')) throw new SetupRefused('host_home_unknown', `${host}'s home folder is not known yet: Walnut reads it when the host connects`)
    const sections = buildSections({ target: { alias: host, machine: target.machine!, home }, here: { machine: me, home: d.home, standbyDir: d.hereStandbyDir(), hostKey: hereHostKey(facts) }, port: d.port(), picked: j.picked, walnut: d.launcher() })
    // The section exactly as the server will read it at its next start: a setup never writes one that would not boot.
    const parsed = parseSwitchSettings(sections.leader_switch)
    if (!parsed.settings) throw new SetupRefused('bad_settings', `the settings would not be read back: ${parsed.problem}`, 500)
    const record: SetupRecord = {
      v: 1, host, machine: target.machine!, savedAt: d.now(),
      witnesses: j.picked.map((p, n) => ({ id: `w${n + 1}`, at: p.kind === 'companion' ? COMPANION_KEY : p.host! })),
    }
    writeSetupRecord(d.home, record)
    let wrote = false
    try {
      // "Only from nothing" again, under the config's own lock (a PUT /api/config meanwhile is never merged into).
      wrote = await d.writeSections(sections)
    } finally {
      if (!wrote) removeSetupRecord(d.home)
    }
    if (!wrote) throw new SetupRefused('already_set_up', ALREADY)
    await d.startCopy().catch(() => {})
    return record
  } finally {
    saving = false
  }
}

const ALREADY = 'a standby copy or the leader switch is set up already: a setup from here starts only from nothing'
