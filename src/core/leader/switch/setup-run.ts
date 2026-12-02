/**
 * A setup of the leader switch from Settings > Remote Hosts (docs/reference/leader-switch-hosts.md, "Setup"), in the
 * order the product needs: check, save the two sections, restart (the permission loads only when Walnut starts,
 * server.ts), then set the witnesses up and read them back (`witnesses init` needs the permission loaded). The first copy
 * runs beside it from the save on (the standby runner picks `standby` up at once). The facts come through SetupDeps
 * (setup-facts.ts in production), so every rule here is tested with stand-ins.
 */
import { placesFor, judgePicks, buildSections, hereHostKey, hostPlaceKey, COMPANION_KEY, type PlaceFacts, type SetupPlace, type SetupSections, type PickJudgement } from './setup-plan.js'
import { readSetupRecord, writeSetupRecord, type SetupRecord } from './setup-record.js'
import { parseSwitchSettings } from './settings.js'
import { homeWritesStopped } from '../../../lib/leader-clocks.js'

export type SetupRowKey = 'walnut' | 'room' | 'copy-link' | 'witnesses-there' | 'first-lead'
export interface SetupRow { key: SetupRowKey; state: 'ready' | 'refused' | 'checking'; facts?: Record<string, unknown>; why?: string }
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
  /** What config.yaml holds now. */
  configState(): { flag: boolean; hasSwitch: boolean; hasStandby: boolean }
  /** Write both sections at once (config.yaml), and tell the windows. */
  writeSections(s: SetupSections): Promise<void>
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
  const places = placesFor(await d.placeFacts())
  const target = targetPlace(places, host)
  const j: PickJudgement = judgePicks(places, keys, host)
  const [walnut, room] = await Promise.all([walnutRow(host, target.label, d), roomRow(host, target.label, d)])
  const rows: SetupRow[] = [
    walnut,
    room,
    d.linkUp(host)
      ? { key: 'copy-link', state: 'ready' }
      : { key: 'copy-link', state: 'refused', why: `this computer does not reach ${target.label}'s daemon now` },
    { key: 'witnesses-there', state: j.targetReach.count >= j.targetReach.need ? 'ready' : 'refused', facts: { count: j.targetReach.count, of: keys.length, need: j.targetReach.need },
      ...(j.targetReach.count >= j.targetReach.need ? {} : { why: `${target.label} reaches a witness without this computer only on its own machine or at the Cloud companion: pick ${target.label} and the Cloud companion` }) },
    { key: 'first-lead', state: j.firstLead.count >= j.firstLead.need ? 'ready' : 'refused', facts: { count: j.firstLead.count, of: keys.length, need: j.firstLead.need },
      ...(j.firstLead.count >= j.firstLead.need ? {} : { why: j.firstLead.missing.map((m) => m.why).join('; ') }) },
  ]
  return { host, at: d.now(), rows, ready: !j.problems.length && rows.every((r) => r.state === 'ready'), problems: j.problems }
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

/** Save the setup: check again, then write `standby` and `leader_switch` and the setup's record, and start the first copy. */
export async function saveSetup(host: string, keys: readonly string[], d: SetupDeps): Promise<SetupRecord> {
  if (saving) throw new SetupRefused('setup_running', 'a setup is being saved now')
  saving = true
  try {
    const st = d.configState()
    if (!st.flag) throw new SetupRefused('flag_off', 'the experiment Switchable leader is off', 404)
    if (!d.leads()) throw new SetupRefused('not_the_leader', 'only the main Walnut sets the leader switch up')
    if (st.hasSwitch || st.hasStandby) throw new SetupRefused('already_set_up', 'a standby copy or the leader switch is set up already: a setup from here starts only from nothing')
    const check = await setupCheck(host, keys, d)
    if (!check.ready) {
      const why = [...check.problems, ...check.rows.filter((r) => r.state !== 'ready').map((r) => r.why ?? `${r.key} is still being checked`)]
      throw new SetupRefused('not_ready', `not saved: ${why.join('; ')}`, 409, check)
    }
    const me = d.me()
    if (!me) throw new SetupRefused('no_machine_id', 'this computer has no machine id to name it by')
    const home = await d.hostHome(host)
    if (!home || !home.startsWith('/')) throw new SetupRefused('host_home_unknown', `${host}'s home folder is not known yet: Walnut reads it when the host connects`)
    const facts = await d.placeFacts()
    const places = placesFor(facts)
    const target = targetPlace(places, host)
    const j = judgePicks(places, keys, host)
    const sections = buildSections({ target: { alias: host, machine: target.machine!, home }, here: { machine: me, home: d.home, standbyDir: d.hereStandbyDir(), hostKey: hereHostKey(facts) }, port: d.port(), picked: j.picked, walnut: d.launcher() })
    // The section exactly as the server will read it at its next start: a setup never writes one that would not boot.
    const parsed = parseSwitchSettings(sections.leader_switch)
    if (!parsed.settings) throw new SetupRefused('bad_settings', `the settings would not be read back: ${parsed.problem}`, 500)
    await d.writeSections(sections)
    const record: SetupRecord = {
      v: 1, host, machine: target.machine!, savedAt: d.now(),
      witnesses: j.picked.map((p, n) => ({ id: `w${n + 1}`, at: p.kind === 'companion' ? COMPANION_KEY : p.host! })),
    }
    writeSetupRecord(d.home, record)
    await d.startCopy().catch(() => {})
    return record
  } finally {
    saving = false
  }
}

// ---- the witnesses' setup after the restart -------------------------------------------------------------------

export interface InitDeps {
  home: string
  now(): number
  /** The permission runs here (not a trial): its state. */
  permitState(): string | null
  init(): Promise<{ ok: boolean; results?: Array<{ witness: string; ok: boolean; made?: boolean; joined?: boolean; error?: string }>; why?: string }>
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** Between tries while a witness is not set up yet (one joins once this server first leads). */
export const INIT_RETRY_MS = 60_000
export const INIT_TRIES = 30

let initRun: Promise<SetupRecord | null> | null = null
let follow: { timer: ReturnType<typeof setTimeout> | null; tries: number; stopped: boolean } | null = null

/** The witnesses' setup runs now. */
export function setupInitRunning(): boolean { return initRun !== null }

/** Set the witnesses up once and write the outcome to the setup's record (a run under way is shared). */
export function runSetupInit(d: InitDeps): Promise<SetupRecord | null> {
  if (initRun) return initRun
  const run = (async () => {
    const rec = readSetupRecord(d.home)
    if (!rec || !d.permitState()) return rec
    type InitAnswer = Awaited<ReturnType<InitDeps['init']>>
    const r: InitAnswer = await d.init().catch((err: unknown): InitAnswer => ({ ok: false, why: err instanceof Error ? err.message : String(err) }))
    const next: SetupRecord = { ...rec, init: { at: d.now(), ok: r.ok, results: r.results ?? [], ...(r.why ? { why: r.why } : {}) } }
    writeSetupRecord(d.home, next)
    d.log?.(r.ok ? 'info' : 'warn', 'leader setup: witnesses set up', { ok: r.ok, results: (r.results ?? []).map((x) => `${x.witness}:${x.ok ? 'ok' : x.error ?? 'no'}`), ...(r.why ? { why: r.why } : {}) })
    return next
  })()
  // Cleared once it settles, after it was kept here (a run that ends at once must not stay the shared one).
  initRun = run
  const clear = () => { if (initRun === run) initRun = null }
  run.then(clear, clear)
  return run
}

/**
 * At boot with the permission loaded: a setup saved from Settings whose witnesses are not all set up yet gets them set
 * up now, then again every minute while one is missing (a host's witness joins only after this server first leads),
 * at most INIT_TRIES times. Nothing happens with no record, or with a record whose witnesses are all set up.
 */
export function followSetupAtBoot(d: InitDeps, firstDelayMs = 3_000): void {
  stopSetupFollow()
  const rec = readSetupRecord(d.home)
  if (!rec || rec.init?.ok) return
  const f = { timer: null as ReturnType<typeof setTimeout> | null, tries: 0, stopped: false }
  follow = f
  const tick = async () => {
    f.timer = null
    // A switch stop began: the setup's record is leader data, written no more here.
    if (f.stopped || homeWritesStopped()) return
    f.tries++
    const r = await runSetupInit(d)
    if (f.stopped || !r || r.init?.ok || f.tries >= INIT_TRIES) return
    f.timer = setTimeout(() => void tick(), INIT_RETRY_MS)
    f.timer.unref?.()
  }
  f.timer = setTimeout(() => void tick(), firstDelayMs)
  f.timer.unref?.()
}

export function stopSetupFollow(): void {
  if (!follow) return
  follow.stopped = true
  if (follow.timer) clearTimeout(follow.timer)
  follow = null
}

export { readSetupRecord }
