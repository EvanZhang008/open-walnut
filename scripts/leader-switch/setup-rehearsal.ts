/**
 * Rehearsal (a)'s setup from nothing (`--remote --only setup-from-nothing`; docs/reference/leader-switch-hosts.md,
 * "Setup"), a world of its own (remote-world.ts WorldOptions.fromNothing): A is a Walnut with no `standby` and no
 * `leader_switch` in its config, its manager runs B's and H's followers, and B and H are door hosts. A standby copy on
 * B is then set up as a person does it in Settings > Remote Hosts, through the routes the page calls (and, with
 * LEADER_HOSTS_BROWSER=<dir>, by clicks in a browser, setup-browser.ts):
 *
 *   1. the places: B, H and the companion, none disabled. A first setup reads every witness before A first leads
 *      (witness-wire.ts setupAllowed), and before it leads A reaches a host's witness only over a door that host
 *      dialed: with no host dialed in (1 of 3) and with H alone (2 of 3) the check refuses and the save with it (the
 *      first-lead brake), and the config is untouched;
 *   2. B dials A's door as well: the check says ready, the save writes both sections (witnesses w1..w3 on B, the
 *      companion and H; B's standby folder and home under B's HOME; B's Walnut run by the launcher of the newest
 *      install there), and the first copy starts;
 *   3. the restart (A's own restart handler, as a supervised server's): A loads the permission, sets the three
 *      witnesses up over the companion's door and the two dialed doors (again each minute while one is missing), leads,
 *      and the page reads all three back; the first copy lands in B's standby folder, sent by B's install found by the
 *      launcher.
 *
 * B's and H's installs are a stand-in each, an app folder with `.ready` and a `walnut` that runs this tree's CLI (the
 * world's manager installs from source, which leaves no `walnut` file). Nothing reads outside the rehearsal folder.
 */
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { waitFor, waitForBatch, type Checks } from './rehearsal.js'
import { makeRemoteWorld, type InProcessDaemonSetting, type RemoteWorld } from './remote-world.js'
import { doorFacts, hostView } from './door-host-rehearsal.js'
import { REPO, type Machine } from './world.js'
import { ioAt } from './machine-io.js'
import { hexMachineId } from './rehearsal-machine-id.js'

/** A caller off this machine, as a phone through the tunnel reaches the leader (request-origin.ts). */
const ELSEWHERE = { 'x-walnut-origin': 'remote-http' }
const STAND_IN = 'rehearsal'

/** What the browser walk needs from the scenario (setup-browser.ts). */
export interface SetupWalkKit {
  c: Checks
  url: string
  out: string
  label: string
  /** The standby host's row: its key in A's `hosts`. */
  host: string
  log(s: string): void
  /** After Restart Walnut was clicked: A's server ended (exit 75) and started again, as its supervisor would. */
  restarted(): Promise<boolean>
}

/** An install of Walnut on a host as the setup's launcher finds it: `<HOME>/host-root/app/<id>/{walnut,.ready}`. */
function writeStandInInstall(m: Machine): string {
  const app = path.join(m.dir, 'host-root', 'app', STAND_IN)
  fs.mkdirSync(app, { recursive: true })
  const bin = path.join(app, 'walnut')
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    `printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> ${JSON.stringify(path.join(m.dir, 'stand-in-walnut.log'))}`,
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(REPO, 'src', 'cli.ts'))} "$@"`,
    '',
  ].join('\n'), { mode: 0o755 })
  fs.writeFileSync(path.join(app, '.ready'), '')
  return bin
}

async function call(m: Machine, method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  try {
    const res = await fetch(`http://127.0.0.1:${m.port}${urlPath}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(90_000),
    })
    return { status: res.status, json: await res.json().catch(() => null) }
  } catch (err) {
    return { status: 0, json: { error: err instanceof Error ? err.message : String(err) } }
  }
}

/** Every witness record kept under `dir` (a machine's folder): its witness id and who holds it. */
function recordsUnder(dir: string): Array<{ file: string; holder: string | null }> {
  const out: Array<{ file: string; holder: string | null }> = []
  const walk = (d: string, depth: number) => {
    if (depth > 9) return
    let names: fs.Dirent[] = []
    try { names = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of names) {
      const p = path.join(d, e.name)
      if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') walk(p, depth + 1)
      else if (e.name === 'permit-record.json') {
        try { out.push({ file: p, holder: (JSON.parse(fs.readFileSync(p, 'utf8')) as { held?: { holder?: string } }).held?.holder ?? null }) } catch { out.push({ file: p, holder: null }) }
      }
    }
  }
  walk(dir, 0)
  return out
}

const rowsOf = (check: any): Record<string, string> => Object.fromEntries(((check?.rows ?? []) as Array<{ key: string; state: string }>).map((r) => [r.key, r.state]))

export async function rehearseSetup(root: string, c: Checks, opts: { portA: number; portB: number; inProcessDaemon: InProcessDaemonSetting }, log: (s: string) => void, shortEnough: (w: RemoteWorld) => boolean): Promise<void> {
  const label = 'setup-from-nothing'
  let w: RemoteWorld
  try {
    w = await makeRemoteWorld(path.join(root, 'setup'), { portA: opts.portA + 60, portB: opts.portB + 60, log, inProcessDaemon: opts.inProcessDaemon, doorHost: true, fromNothing: true })
  } catch (err) {
    c.add(`${label}: the world starts (no standby, no leader switch; H a door host)`, false, err instanceof Error ? err.message : String(err))
    return
  }
  const door = w.doorHost!
  const doorB = w.doorHostB!
  const A = w.a
  const B = w.b
  const H = w.h
  try {
    log(`--- ${label}: a world of its own`)
    if (!shortEnough(w)) return
    const launcherB = writeStandInInstall(B)
    writeStandInInstall(H)
    const cfgOf = () => YAML.parse(fs.readFileSync(path.join(A.home, 'config.yaml'), 'utf8')) as Record<string, any>
    const started = await w.side(A).startServer('leader', 300_000)
    const cfg0 = cfgOf()
    if (!c.add(`${label}: A starts with no standby and no leader switch in its config`, started.ok && cfg0.standby == null && cfg0.leader_switch == null, started.why ?? '')) return
    w.walnutId = (await ioAt(A.home).op('instanceIdAt', A.home))!
    const running = async (m: Machine) => waitFor(`A's manager to run ${m.id}'s follower`, async () => (await hostView(w, A, m.id))?.phase === 'running', 300_000, 2_000).then(() => true).catch(() => false)
    const [runB, runH] = [await running(B), await running(H)]
    if (!c.add(`${label}: A's host-server manager runs B's and H's followers (their Walnut services, which keep a witness each)`, runB && runH,
      JSON.stringify({ b: await hostView(w, A, B.id), h: await hostView(w, A, H.id) }))) return
    const picks = [`host:${B.id}`, 'companion', `host:${H.id}`]
    const page = await waitFor('A\'s page to list the places a witness may be kept', async () => {
      const g = await call(A, 'GET', '/api/leader-hosts')
      const places = (g.json?.setup?.places ?? []) as Array<{ key: string; why: string | null; beforeLead: boolean }>
      return picks.every((k) => places.find((p) => p.key === k && !p.why)) ? g.json : null
    }, 180_000, 2_000).catch(async () => (await call(A, 'GET', '/api/leader-hosts')).json)
    const places = (page?.setup?.places ?? []) as Array<{ key: string; why: string | null; beforeLead: boolean }>
    const placeOf = (k: string) => places.find((p) => p.key === k)
    c.add(`${label}: before any setup the page offers B, H and the companion as witness places, none disabled; only the companion is reached before A's first lead`,
      page?.canAct === true && page?.standby == null && picks.every((k) => placeOf(k) && !placeOf(k)!.why) && placeOf('companion')?.beforeLead === true && placeOf(`host:${H.id}`)?.beforeLead === false && placeOf(`host:${B.id}`)?.beforeLead === false,
      JSON.stringify(places).slice(0, 900))
    const settled = async (what: string) => waitFor(what, async () => {
      const r = await call(A, 'POST', '/api/leader-hosts/setup/check', { host: B.id, witnesses: picks })
      return Object.values(rowsOf(r.json?.check)).includes('checking') ? null : r
    }, 120_000, 3_000).catch(() => null)
    const firstLeadOf = (r: { json: any } | null) => (r?.json?.check?.rows ?? []).find((x: { key: string }) => x.key === 'first-lead')
    // A host to its one Walnut service, which dials A's door for hosts: a registered reach before A's first lead.
    const dialIn = async (m: Machine, d: typeof door) => {
      const served = await d.serve(300_000)
      const service = { dataDir: served.dataDir ?? '', runDir: served.runDir ?? '' }
      const dialed = served.ok && await waitFor(`${m.id}'s service to dial A's door`, async () => (await doorFacts(w, A, m, service)).dials > 0, 180_000, 2_000).then(() => true).catch(() => false)
      return c.add(`${label}: ${m.id}'s Walnut service dialed A's door (its witness is read and set up before A's first lead)`, dialed, served.ok ? (await doorFacts(w, A, m, service)).detail : served.why ?? 'not served')
    }
    // The red control, twice: no host dialed in (1 of 3), then H alone (2 of 3, a majority, still refused).
    for (const [n, before] of [[1, null], [2, H]] as const) {
      if (before && !await dialIn(before, door)) return
      const red = await settled(`the check with ${n} of 3 reached before the first lead to finish measuring`)
      const redSave = await call(A, 'POST', '/api/leader-hosts/setup', { host: B.id, witnesses: picks })
      const fl = firstLeadOf(red)
      c.add(`${label}: red control: with ${n} of 3 witnesses reached before A's first lead the check refuses ("Witnesses this Mac reaches before it leads", 3 needed), the save is refused with it, and the config is untouched`,
        red?.json?.check?.ready === false && fl?.state === 'refused' && fl?.facts?.count === n && fl?.facts?.need === 3 && redSave.status === 409 && redSave.json?.code === 'not_ready'
          && cfgOf().standby == null && cfgOf().leader_switch == null,
        JSON.stringify({ firstLead: fl, save: redSave }).slice(0, 1200))
    }
    if (!await dialIn(B, doorB)) return
    const ready = await waitFor('the setup check of B to say ready', async () => {
      const r = await call(A, 'POST', '/api/leader-hosts/setup/check', { host: B.id, witnesses: picks })
      return r.json?.check?.ready === true ? r.json.check : null
    }, 240_000, 5_000).catch(async () => (await call(A, 'POST', '/api/leader-hosts/setup/check', { host: B.id, witnesses: picks })).json?.check)
    const rowsReady = rowsOf(ready)
    if (!c.add(`${label}: with B and H dialed in, the setup check of B says ready on each row (Walnut there, room, copy link, B's own majority, every witness reached before A's first lead and holding nothing, the way back through A's own host row)`,
      ready?.ready === true && rowsReady['first-lead'] === 'ready' && rowsReady['way-back'] === 'ready' && Object.keys(rowsReady).length === 6,
      JSON.stringify(ready?.rows ?? ready).slice(0, 1500))) return
    const far = await call(A, 'POST', '/api/leader-hosts/setup', { host: B.id, witnesses: picks }, ELSEWHERE)
    c.add(`${label}: a caller off A (a phone) may not save a setup (403)`, far.status === 403, `${far.status} ${JSON.stringify(far.json).slice(0, 200)}`)

    const restarted = async (): Promise<boolean> => {
      const gone = await waitFor('A\'s server to end for its restart', async () => !(await w.side(A).runningPid()), 60_000, 500).then(() => true).catch(() => false)
      const again = gone ? await w.side(A).startServer('leader', 300_000) : { ok: false, why: 'A did not end for its restart' }
      log(`${label}: A restarted: ${JSON.stringify(again).slice(0, 300)}`)
      return again.ok
    }
    const t0 = Date.now()
    const browserOut = process.env.LEADER_HOSTS_BROWSER
    if (browserOut) {
      const { setupBrowser } = await import('./setup-browser.js')
      const videos = await setupBrowser({ c, url: `http://127.0.0.1:${A.port}/`, out: browserOut, label, host: B.id, log, restarted })
      log(`${label}: browser recordings ${videos.join(' ')}`)
    } else {
      const first = await call(A, 'POST', '/api/leader-hosts/setup', { host: B.id, witnesses: picks })
      const undone = first.status === 200 ? await call(A, 'POST', '/api/leader-hosts/setup/undo') : first
      c.add(`${label}: Undo setup before the restart takes both sections and the record out again`, undone.status === 200 && undone.json?.restart === 'none' && cfgOf().standby == null && cfgOf().leader_switch == null,
        `save ${first.status}; undo ${undone.status} ${JSON.stringify(undone.json).slice(0, 300)}`)
      // The undo took the sections out, so A's host-server manager restarts B's and H's Walnut services: until B's is up
      // again the save says so (host_not_ready, as the page shows it, and the person saves again). The rehearsal waits
      // the same way, up to 3 minutes, and logs each refusal.
      let saved = await call(A, 'POST', '/api/leader-hosts/setup', { host: B.id, witnesses: picks })
      for (const until = Date.now() + 180_000; saved.status === 409 && saved.json?.code === 'host_not_ready' && Date.now() < until;) {
        log(`${label}: the save after the undo: ${saved.json?.error}; again in 5 s`)
        await new Promise((r) => setTimeout(r, 5_000))
        saved = await call(A, 'POST', '/api/leader-hosts/setup', { host: B.id, witnesses: picks })
      }
      const asked = saved.status === 200 ? await call(A, 'POST', '/api/leader-hosts/setup/restart') : saved
      c.add(`${label}: the save is taken and Restart Walnut restarts A (202)`, saved.status === 200 && asked.status === 202 && await restarted(), `save ${saved.status} ${JSON.stringify(saved.json).slice(0, 300)}; restart ${asked.status}`)
    }

    const cfg = cfgOf()
    const ls = cfg.leader_switch ?? {}
    const sb = cfg.standby ?? {}
    const witnesses = (ls.witnesses ?? []) as Array<{ id: string; machine?: string; host?: string; url?: string }>
    // A's own host row is found by its machine id (the world lines the ids up: rehearsal-machine-id.ts): it is A's
    // host_key, the way a switch's new leader sends the copy back.
    c.add(`${label}: the save wrote standby (B, B's own standby folder, B's newest install by the launcher) and leader_switch (w1..w3 on B, the companion and H; A, with its own host row as its host_key, and B as machines)`,
      sb.host === B.id && sb.dir === path.join(B.dir, '.open-walnut-standby') && Array.isArray(sb.walnut) && sb.walnut[0] === 'sh' && /host-root/.test(String(sb.walnut[2]))
        && witnesses.map((x) => x.id).join() === 'w1,w2,w3' && witnesses[0]?.host === B.id && !!witnesses[1]?.url && witnesses[2]?.host === H.id
        && (ls.machines ?? []).length === 2 && ls.machines?.[0]?.id === hexMachineId(A) && ls.machines?.[0]?.host_key === A.id
        && ls.machines?.[1]?.id === hexMachineId(B) && ls.machines?.[1]?.home === path.join(B.dir, '.open-walnut-main'),
      JSON.stringify({ standby: sb, leader_switch: ls }).slice(0, 1500))
    const leads = await waitFor('A to lead on its new witnesses', async () => (await call(A, 'GET', '/api/leader/status')).json?.permit?.mayAct === true, 300_000, 2_000).then(() => true).catch(() => false)
    const all = await waitFor('the setup to set all three witnesses up and the page to read them back', async () => {
      const g = (await call(A, 'GET', '/api/leader-hosts')).json
      return g?.setup?.record?.init?.ok === true && g?.witnesses?.naming === 3 ? g : null
    }, 420_000, 5_000).catch(async () => (await call(A, 'GET', '/api/leader-hosts')).json)
    times(label, 'from Save to all three witnesses read back', t0)
    // The witnesses' keys are minted at the setup's init, after the restart: B's copy carries them from the batch after it.
    const initAt = Date.now()
    c.add(`${label}: after the restart A leads, and the setup set up all three witnesses and reads them back`,
      leads && all?.setup?.record?.init?.ok === true && all?.witnesses?.naming === 3 && all?.here?.permit?.state === 'leading',
      JSON.stringify({ init: all?.setup?.record?.init, witnesses: all?.witnesses, here: all?.here }).slice(0, 1500))
    const held = { b: recordsUnder(B.dir), h: recordsUnder(H.dir) }
    c.add(`${label}: B's and H's Walnut services keep their witness records, each holding A`,
      held.b.some((r) => r.holder === hexMachineId(A)) && held.h.some((r) => r.holder === hexMachineId(A)), JSON.stringify(held).slice(0, 900))
    const batch = await waitForBatch(path.join(B.dir, '.open-walnut-standby'), t0, 300_000).catch(() => 0)
    const ran = fs.existsSync(path.join(B.dir, 'stand-in-walnut.log')) ? fs.readFileSync(path.join(B.dir, 'stand-in-walnut.log'), 'utf8') : ''
    times(label, 'from Save to the first standby batch on B', t0)
    c.add(`${label}: the first copy lands in B's standby folder, received by B's install the launcher found (${launcherB})`, batch > 0 && /standby receive/.test(ran),
      `batch ${batch}; the stand-in ran: ${ran.split('\n').filter(Boolean).slice(-3).join(' | ') || 'never'}`)
    // The readiness check of B (the walk's own, or one asked here): every row a setup reaches passes, and only the way
    // back to A is not yet (one-way: A's majority needs the relay a way back takes only with relay_commit).
    if (!(await call(A, 'GET', '/api/leader-hosts')).json?.check?.finishedAt) {
      // Asked here (no walk): once B's copy carries the keys, as a person reads the check after the next batch.
      await waitForBatch(path.join(B.dir, '.open-walnut-standby'), initAt, 300_000).catch(() => 0)
      await call(A, 'POST', '/api/leader-hosts/check', { host: B.id })
    }
    const checked = await waitFor('the readiness check of B to finish', async () => { const g = (await call(A, 'GET', '/api/leader-hosts')).json; return g?.check?.finishedAt ? g : null }, 600_000, 2_000).catch(async () => (await call(A, 'GET', '/api/leader-hosts')).json)
    const rr = rowsOf(checked?.check)
    c.add(`${label}: Check readiness after Standby ready: every row passes but the way back (one-way), B reaching a majority on its own with the keys its copy carries`,
      checked?.check?.verdict === 'one-way' && rr['witnesses-there'] === 'ready' && rr.copy === 'ready' && rr['way-back'] === 'not-yet',
      JSON.stringify(checked?.check?.rows?.map((r: { key: string; state: string; why?: string }) => `${r.key}=${r.state}${r.why ? `: ${r.why}` : ''}`) ?? checked).slice(0, 1500))
    // Undo once the witnesses are set up: refused (each one keeps a record of this Walnut), and nothing changes.
    const late = await call(A, 'POST', '/api/leader-hosts/setup/undo')
    c.add(`${label}: Undo setup after the witnesses were set up is refused, and the settings stay`,
      late.status === 409 && late.json?.code === 'witnesses_set_up' && cfgOf().leader_switch != null && cfgOf().standby != null,
      `${late.status} ${JSON.stringify(late.json).slice(0, 400)}`)
    const after = (await call(A, 'GET', '/api/leader-hosts')).json
    log(`${label}: readiness after the setup: ${JSON.stringify(after?.check ?? null).slice(0, 6000)}`)
    // Which config.yaml files B's standby folder holds, and whether each one's witnesses carry their keys (never the keys).
    const keyedIn = (file: string) => {
      try {
        const c = YAML.parse(fs.readFileSync(file, 'utf8')) as { leader_switch?: { witnesses?: Array<{ id: string; key?: string }> } }
        return { file: path.relative(B.dir, file), mtime: new Date(fs.statSync(file).mtimeMs).toISOString(), keyed: (c?.leader_switch?.witnesses ?? []).map((x) => `${x.id}:${x.key ? 'key' : 'none'}`).join(' ') }
      } catch (err) { return { file, error: err instanceof Error ? err.message : String(err) } }
    }
    const configs: string[] = []
    const walkFor = (d: string, depth: number) => {
      if (depth > 6) return
      let es: fs.Dirent[] = []
      try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walkFor(p, depth + 1); else if (e.name === 'config.yaml') configs.push(p) }
    }
    walkFor(path.join(B.dir, '.open-walnut-standby'), 0)
    log(`${label}: A's config.yaml ${JSON.stringify(keyedIn(path.join(A.home, 'config.yaml')))}; B's standby copies: ${JSON.stringify(configs.map(keyedIn))}`)
    // No window turns the automatic takeover on while a main Walnut it moved could not move back (takeover-window.ts):
    // the person's own write is refused, config.yaml keeps none, and the page is told why; the companion's witness is named.
    const takeover = await call(A, 'PUT', '/api/config', { leader_switch: { takeover: { enabled: true } } })
    c.add(`${label}: turning the automatic takeover on from a window is refused while the way back is one-way, and config.yaml keeps it off`,
      takeover.status === 409 && takeover.json?.code === 'takeover_one_way' && cfgOf().leader_switch?.takeover == null && after?.section?.takeoverRefusal === 'one-way'
        && (after?.witnessPlaces ?? []).some((x: { companion?: boolean }) => x.companion === true),
      `${takeover.status} ${JSON.stringify(takeover.json).slice(0, 300)}; places ${JSON.stringify(after?.witnessPlaces)}`)
    const phone = (await call(A, 'GET', '/api/leader-hosts', undefined, ELSEWHERE)).json
    c.add(`${label}: the page then says the standby copy is on B and held; a phone reads it with no setup offered`,
      after?.standby?.host === B.id && !!after?.standby?.held && phone?.canAct === false && phone?.setup?.places == null,
      JSON.stringify({ standby: after?.standby, phone: { canAct: phone?.canAct, setup: phone?.setup } }).slice(0, 900))
  } finally {
    await door.stop().catch(() => {})
    await doorB.stop().catch(() => {})
    await w.stop().catch(() => {})
  }

  function times(l: string, what: string, t0: number) { log(`${l}: ${what}: ${((Date.now() - t0) / 1000).toFixed(1)} s`) }
}
