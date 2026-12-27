/**
 * `walnut leader`: the switchable leader from the CLI (docs/reference/leader-switch.md).
 *
 *   leader switch --to <machine>   hand the lead to another machine of leader_switch.machines; run on
 *                                  that machine (--to itself, or --standby-dir), it checks there and asks
 *                                  the leader over its host link to begin
 *   leader switch --back           the same, back to the machine this Walnut came from
 *   leader switch --resume         finish (or roll back) a switch a kill left half done
 *   leader switch --cancel         cancel a switch that has not committed
 *   leader switch --status         this machine's switch jobs, the witnesses, each machine's newest note
 *   leader switch --job source|target   one machine's job (the command starts it, detached)
 *   leader status                  the switch under way, the marker, the witnesses' record, and
 *                                  the outward ops an earlier holder left with no known outcome
 *   leader witnesses init          set up the witness directories of leader_switch.witnesses
 *   leader takeover [--accept-behind [--gone-for-good]]  take the lead with this machine's standby copy now, the leader gone
 *                                  (its permission ran out at a majority of the witnesses); the standby's
 *                                  watch does the same by itself with leader_switch.takeover on
 *   leader watch [--standby-dir <dir>]  that watch in the foreground, for a machine that holds the leader's
 *                                  standby copy and no home of this Walnut (it never led); the machine's daemon
 *                                  runs it by itself (providers/daemon-standby-watch.ts)
 *
 * Run it with the leader's home (OPEN_WALNUT_HOME, default this Walnut's). Experiment
 * switchable_leader; off, every subcommand refuses and changes nothing.
 */
import path from 'node:path'
import { clause } from '../utils/format.js'
import { WALNUT_HOME } from '../constants.js'
import { callerHeaders } from '../lib/caller-name.js'
import { ownTestRunHeader } from '../core/test-run.js'

const fail = (err: unknown) => {
  console.error(`leader: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
}

export async function runLeaderSwitchCommand(options: Record<string, unknown>): Promise<void> {
  const t0 = Date.now()
  const out = (line: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`)
  const home = typeof options.home === 'string' ? options.home : WALNUT_HOME
  try {
    // A job stops only the servers its homes' own lock files name, as a Walnut server stops what it owns: the kill check of
    // the agent session that started the command (kill-guard-core.ts) would refuse a server no session started.
    if (options.job !== undefined) {
      const { dropGuardVars, dropKillGuard } = await import('../providers/kill-guard-core.js')
      dropGuardVars(process.env)
      dropKillGuard()
    }
    // The jobs themselves (the command below starts them, detached): exit 0 done, 3 rolled back, 1 refused.
    if (options.job === 'source') {
      const { runSourceJob } = await import('../core/leader/switch/source-job.js')
      const st = await runSourceJob({ home, ...(typeof options.to === 'string' ? { to: options.to } : {}), ...(typeof options.switch === 'string' ? { switchId: options.switch } : {}), back: !!options.back, resume: !!options.resume, out })
      process.exitCode = st.step === 'done' ? 0 : 3
      return
    }
    if (options.job === 'target') {
      const { runTargetJob } = await import('../core/leader/switch/target-job.js')
      if (typeof options.switch !== 'string' || typeof options.standbyDir !== 'string') return fail('--job target needs --switch <id> and --standby-dir <dir>')
      const r = await runTargetJob({ standbyDir: options.standbyDir, switchId: options.switch, check: !!options.check, out })
      process.exitCode = 'step' in r ? (r.step === 'done' ? 0 : 3) : (r.ok ? 0 : 1)
      return
    }
    if (options.job !== undefined) return fail(`--job is source or target, not ${String(options.job)}`)
    // A home named twice (--home, and OPEN_WALNUT_HOME as the standby page's command and a person's shell may set it)
    // is one home, or the command refuses: it would read one home's switch and start its jobs on the other's config.
    const envHome = process.env.OPEN_WALNUT_HOME
    if (typeof options.home === 'string' && envHome && path.resolve(options.home) !== path.resolve(envHome)) {
      return fail(`--home ${options.home} and OPEN_WALNUT_HOME ${envHome} name two homes: give one`)
    }
    if (options.status) {
      const { switchStatus } = await import('../core/leader/switch/switch-command.js')
      console.log(JSON.stringify(await switchStatus({ home }), null, 2))
      return
    }
    const { runLeaderSwitch } = await import('../core/leader/switch/switch-command.js')
    const r = await runLeaderSwitch({
      home,
      ...(typeof options.to === 'string' ? { to: options.to } : {}),
      back: !!options.back, resume: !!options.resume, cancel: !!options.cancel,
      ...(typeof options.standbyDir === 'string' ? { standbyDir: options.standbyDir } : {}),
      out: (line) => console.log(line),
    })
    const st = r.source
    if (r.code === 0 && st) {
      const dt = r.target?.downtimeMs
      console.log(`Switched: ${st.to} leads (permit record ${st.commit}). Downtime ${dt !== undefined ? `${(dt / 1000).toFixed(1)} s` : 'unknown on this machine'}.`)
      // A cancel asked after the old leader's final mark did not roll it back (source-job.ts): said first, in its own line.
      if (st.cancelTooLate) { const { lateCancelWords } = await import('../core/leader/switch/flow.js'); console.log(`Not cancelled: ${lateCancelWords(st)}.`) }
      console.log(`The old home ${st.sourceHome} is kept as it was and marked handed over; it never leads again.`)
      console.log('Not undone by a switch back: anything already sent outward (mail, pushes, posts).')
      if (r.target?.outcomeUnknown?.length) console.log(`Outcome unknown, check by hand (never sent again): ${r.target.outcomeUnknown.join(', ')}`)
      const { leaderOpsView } = await import('../core/leader/switch/records.js')
      const view = leaderOpsView(st.targetHome)
      if (view.unresolvedOps.length) console.log(`Outward ops ${st.from} registered and never reported (never sent again, check by hand): ${view.unresolvedOps.map((o) => o.id).join(', ')}`)
      if (view.triggerFiresToGoAgain.length) console.log(`Trigger fires ${st.from} began and left no result for (delivered again here by their message id when they come back, never twice where that id reached): ${view.triggerFiresToGoAgain.map((o) => o.id).join(', ')}`)
      const { redeliveredWords } = await import('../core/leader/switch/records.js')
      for (const line of redeliveredWords(view.redeliveredOps)) console.log(line)
    } else if (r.code === 0) {
      // Begun on this machine (candidate-command.ts): no source state here; its message ends with the hand-off line.
      console.log(r.message)
    } else if (r.code === 3) {
      console.log(`Rolled back: ${r.message.replace(/^rolled back: /, '')}. ${st?.from ?? 'The old leader'} leads as before.`)
    } else {
      console.error(`leader: ${r.message}`)
    }
    process.exitCode = r.code
  } catch (err) {
    fail(err)
  }
}

export async function runLeaderStatus(options: Record<string, unknown>): Promise<void> {
  try {
    const home = typeof options.home === 'string' ? options.home : WALNUT_HOME
    const m = await import('../core/leader/switch/index.js')
    const cfg = m.readHomeSwitchConfig(home)
    if (!cfg.flag) return fail('the experiment switchable_leader is off')
    const { leaderOpsView } = await import('../core/leader/switch/records.js')
    // An op delivered again here (a trigger fire by its message id) is listed as such, never as never sent again.
    const ops = leaderOpsView(home)
    const out: Record<string, unknown> = {
      home, marker: m.readMarker(home), switch: m.readSwitchState(home), history: m.readHistory(home),
      unresolvedOps: ops.unresolvedOps, triggerFiresToGoAgain: ops.triggerFiresToGoAgain, redeliveredOps: ops.redeliveredOps,
    }
    if (cfg.settings) {
      const { makeWitnessReader, NoLeaderServerToRead } = await import('../core/leader/switch/witness-reader.js')
      const { summarize } = await import('../core/leader/switch/records.js')
      // Remote witnesses are read by this machine's running leader server, never by this command.
      const me = m.machineById(cfg.settings, m.permitHolderId() ?? '')
      const server = { api: async (method: string, urlPath: string) => {
        if (!me) throw new Error('this machine is not one of leader_switch.machines')
        const res = await fetch(`http://127.0.0.1:${me.port}${urlPath}`, { method, headers: callerHeaders(), signal: AbortSignal.timeout(20_000) })
        return { status: res.status, json: await res.json().catch(() => null) as unknown }
      } }
      try {
        const r = await makeWitnessReader(m.permitHolderId() ?? 'status-reader', cfg.settings, () => [server])()
        out.witnesses = { answered: r.answered, of: cfg.settings.witnesses.length, standing: r.standing === undefined ? 'no majority' : summarize(r.standing) }
      } catch (err) {
        if (!(err instanceof NoLeaderServerToRead)) throw err
        out.witnesses = { unavailable: err.message }
      }
    } else out.problem = cfg.problem
    console.log(JSON.stringify(out, null, 2))
  } catch (err) {
    fail(err)
  }
}

/** How often a watch whose standby folder does not name this machine yet looks again. */
const PLACE_LOOK_MS = 60_000
/** Set by the daemon's clock for the watch it runs: wait for the place instead of ending (providers/daemon-standby-watch.ts). */
const LEADER_WATCH_WAITS_ENV = 'WALNUT_LEADER_WATCH_WAITS'

/**
 * This machine's place in the switch for a takeover or its watch: by `--standby-dir` (a machine with no home of this
 * Walnut: the leader's config is read from the copy there), else by the home's config. The copy's config decides.
 */
async function takeoverPlace(options: Record<string, unknown>): Promise<{ me: string; self: import('../core/leader/switch/settings.js').MachinePlace; standbyDir: string; copyConfig: import('../core/leader/switch/settings.js').HomeSwitchConfig & { settings: import('../core/leader/switch/settings.js').LeaderSwitchSettings } } | string> {
  const m = await import('../core/leader/switch/index.js')
  const t = await import('../core/leader/switch/takeover.js')
  const me = m.permitHolderId()
  if (!me) return 'this machine has no machine id'
  let standbyDir = typeof options.standbyDir === 'string' ? path.resolve(options.standbyDir) : undefined
  if (!standbyDir) {
    const home = typeof options.home === 'string' ? options.home : WALNUT_HOME
    const cfg = m.readHomeSwitchConfig(home)
    if (!cfg.flag) return 'the experiment switchable_leader is off (on a machine with no home of this Walnut, name its standby folder: --standby-dir)'
    if (!cfg.settings) return cfg.problem ?? 'no leader_switch section'
    const here = m.machineById(cfg.settings, me)
    if (!here) return `this machine (${me}) is not one of leader_switch.machines`
    standbyDir = here.standbyDir
  }
  const copy = t.copyHomeOf(standbyDir)
  const copyConfig = await m.readCopySwitchConfig(copy)
  if (!copyConfig.flag || !copyConfig.settings) return `the standby copy ${copy} has no leader_switch section the new leader would read`
  const self = m.machineById(copyConfig.settings, me)
  if (!self) return `this machine (${me}) is not one of leader_switch.machines in the leader's config`
  if (path.resolve(self.standbyDir) !== standbyDir) return `the leader's config names ${self.standbyDir} as this machine's standby_dir, not ${standbyDir}`
  return { me, self, standbyDir, copyConfig: copyConfig as typeof copyConfig & { settings: NonNullable<typeof copyConfig.settings> } }
}

/** `walnut leader takeover`: a person's takeover, on the same rule as the standby's watch less its wait (takeover.ts). */
export async function runLeaderTakeover(options: Record<string, unknown>): Promise<void> {
  try {
    const place = await takeoverPlace(options)
    if (typeof place === 'string') return fail(place)
    const { me, self, standbyDir, copyConfig } = place
    const [t, w, { copyProgress }] = await Promise.all([import('../core/leader/switch/takeover.js'), import('../core/leader/switch/takeover-watch.js'), import('../core/leader/switch/progress.js')])
    const acceptBehind = options.acceptBehind === true
    const acceptNoStamp = options.goneForGood === true
    if (acceptNoStamp && !acceptBehind) return fail('--gone-for-good goes with --accept-behind')
    // A first read here may see the gone record live for one witness hold: read again until it says (judgeTakeoverWaiting).
    const v = await t.judgeTakeoverWaiting({ me, settings: copyConfig.settings, maxBehindMs: copyConfig.settings.takeover?.maxBehindMs ?? 300_000, copy: copyProgress(standbyDir), acceptBehind, acceptNoStamp, walnutId: await t.copyWalnutId(standbyDir) })
    if (!v.ok) return fail(`no takeover: ${v.why}${v.gone ? ' (--accept-behind takes over anyway; what the old leader wrote after the copy is kept on that machine)' : ''}`)
    const began = await w.beginTakeover({
      me: self, settings: copyConfig.settings, copyConfig, standbyDir, env: process.env,
      info: { record: v.record.number, from: v.from, ...(v.behindAtMostMs !== undefined ? { behindAtMostMs: v.behindAtMostMs } : {}), goneForMs: 0, by: 'cli', ...(acceptBehind ? { acceptedBehind: true as const } : {}), ...(acceptNoStamp ? { acceptedNoStamp: true as const } : {}) },
    })
    if (!began.ok) return fail(began.why)
    console.log(`Taking over from ${v.from} (its record ${v.record.number}): ${clause(v.why)}. Takeover ${began.switchId} runs on this machine; \`walnut leader switch --status\` follows it.`)
    // The witnesses keep a settled op an hour (permit opRetainMs): past the proof, a slot the old leader ran before that is unknown to them.
    if (acceptBehind) console.log('Past the copy\'s proof: a routine slot the old leader ran more than an hour before it stopped, and after this copy, may run once more here. Its sends of unknown outcome are never sent again.')
    if (acceptNoStamp) console.log(`From a leader without the takeover's machinery: ${v.from} will not learn it was taken over. Never start Walnut on its home again; replace that home (a switch back copies this one there).`)
  } catch (err) {
    fail(err)
  }
}

/**
 * The standby's watch in the foreground (takeover-watch.ts), for a machine that holds the leader's standby copy and no
 * home of this Walnut. Prints each change of its state; ends once a takeover it began made this machine the leader.
 * After a takeover that rolled back the watch goes on: one that failed on the copy or the trial is not tried again on
 * that record (a person decides), one whose re-check said "not now" is, up to three times.
 */
export async function runLeaderWatch(options: Record<string, unknown>): Promise<void> {
  try {
    const say = (line: string) => console.log(`${new Date().toISOString()}  ${line}`)
    let place = await takeoverPlace(options)
    // Started by the daemon's clock (daemon-standby-watch.ts, which sets WALNUT_LEADER_WATCH_WAITS), what the place
    // lacks may come with the leader's next batch (a leader_switch section naming this machine): the watch waits for
    // it, never an exit the clock would start again every few minutes. A person's run says why and ends.
    for (let told = ''; typeof place === 'string' && process.env[LEADER_WATCH_WAITS_ENV] === '1';) {
      if (place !== told) { say(`waiting: ${place}`); told = place }
      await new Promise((r) => setTimeout(r, PLACE_LOOK_MS))
      place = await takeoverPlace(options)
    }
    if (typeof place === 'string') return fail(place)
    const [{ startTakeoverWatch }, { readTargetState }] = await Promise.all([import('../core/leader/switch/takeover-watch.js'), import('../core/leader/switch/flow.js')])
    say(`watching for ${place.me} over ${place.standbyDir}`)
    for (;;) {
      const watch = startTakeoverWatch({ standbyDir: place.standbyDir, log: (level, msg, data) => say(`${level}: ${msg}${data ? ` ${JSON.stringify(data)}` : ''}`) })
      if (!watch) return fail('this machine has no machine id')
      let last = ''
      let id = ''
      for (;;) {
        await new Promise((r) => setTimeout(r, 1_000))
        const st = watch.status()
        const line = `${st.state}${st.why ? `: ${st.why}` : ''}`
        if (line !== last) { say(line); last = line }
        if (st.state !== 'started' || !st.switchId) continue
        id = st.switchId
        const job = readTargetState(place.standbyDir, id)
        if (job?.step === 'done') { await watch.stop(); say(`takeover ${id} is done: this machine leads`); return }
        if (job?.step === 'rolled-back') break
      }
      await watch.stop()
      say(`takeover ${id} rolled back: watching again`)
    }
  } catch (err) {
    fail(err)
  }
}

export async function runLeaderWitnessesInit(options: Record<string, unknown>): Promise<void> {
  try {
    const home = typeof options.home === 'string' ? options.home : WALNUT_HOME
    const m = await import('../core/leader/switch/index.js')
    let cfg = m.readHomeSwitchConfig(home)
    if (!cfg.flag) return fail('the experiment switchable_leader is off')
    if (!cfg.settings) return fail(cfg.problem ?? 'no leader_switch section')
    const me = m.permitHolderId()
    const elsewhere = cfg.settings.witnesses.filter(m.isRemoteWitness)
    const self = m.machineById(cfg.settings, me ?? '') ?? m.machineByHome(cfg.settings, home)
    const api = (method: string, urlPath: string) => (self
      ? fetch(`http://127.0.0.1:${self.port}${urlPath}`, { method, headers: { 'content-type': 'application/json', ...callerHeaders(), ...ownTestRunHeader() }, ...(method === 'POST' ? { body: '{}' } : {}), signal: AbortSignal.timeout(180_000) })
        .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null })).catch(() => null)
      : Promise.resolve(null))
    if (elsewhere.length) {
      // Keys are minted only on the leader: its server runs the permission here (waiting for its first lead, or leading).
      // A home that is a copy (a standby, a handed-over home) never mints: a key minted there would differ from the
      // leader's, and a witness never takes another key.
      const st = await api('GET', '/api/leader/status')
      const permit = st?.json?.permit as { state?: string } | null | undefined
      if (!permit || st?.json?.trial || (permit.state !== 'leading' && permit.state !== 'waiting')) {
        return fail(`run this on the leader, with its server running the permission (here: ${!st ? 'no server answers' : !permit ? 'the server runs no permission' : st.json?.trial ? 'a trial start' : `the permission is ${permit.state}`})`)
      }
    }
    // Each witness kept by a machine gets its own key, once: in the leader data (config.yaml, sensitive)
    // and, by its setup below, beside its record on its machine. Never printed.
    const { mintWitnessKeys } = await import('../core/leader/switch/witness-keys.js')
    const minted = await mintWitnessKeys(home)
    if (minted.length) {
      console.log(`Minted a key for ${minted.join(', ')} (kept in config.yaml leader_switch, which only travels with the standby copy)`)
      cfg = m.readHomeSwitchConfig(home)
      if (!cfg.settings) return fail(cfg.problem ?? 'no leader_switch section')
    }
    const list = cfg.settings.witnesses.map((w) => w.id)
    const r = m.setUpLocalWitnesses(cfg.settings.witnesses.filter(m.isLocalWitness), list)
    console.log(`Witnesses set up: ${r.made.join(', ') || 'none'}; already set up: ${r.kept.join(', ') || 'none'}`)
    // A witness kept by a machine is set up by this machine's leader server: one this machine keeps in its own
    // state dir, one on a host over the server's link (or registered reach before it leads), one with only a door on
    // the companion's lane; once the server leads, a missing one joins through a list change. The server reads them
    // all first: the setup's evidence.
    if (elsewhere.length) {
      const res = await api('POST', '/api/leader/witnesses/init')
      const body = res?.json as { results?: Array<{ witness: string; at: string; ok: boolean; made?: boolean; joined?: boolean; error?: string }>; why?: string } | null | undefined
      if (!body?.results) {
        console.log(`Witnesses ${elsewhere.map((w) => w.id).join(', ')} not set up: ${body?.why ?? 'this machine\'s leader server did not answer'}. Start the leader server and run this again.`)
        process.exitCode = 1
      } else {
        for (const x of body.results) console.log(`Witness ${x.witness} on ${x.at}: ${x.ok ? (x.joined ? 'joined (set up as joining, added by a list change)' : x.made ? 'set up' : 'already set up') : `not set up (${x.error})`}`)
        if (body.results.some((x) => !x.ok)) process.exitCode = 1
      }
    }
  } catch (err) {
    fail(err)
  }
}
