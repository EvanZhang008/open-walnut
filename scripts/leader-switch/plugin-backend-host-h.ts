/**
 * The third machine of the plugin backend rehearsal (plugin-backend-rehearsal.ts, `withHostH`): H is a
 * host of B that never led, with a home, a daemon and a replica of its own. A person installs the relay
 * plugin on it by hand (its code into H's replica data dir), picks H on the plugin's Runs on row, and:
 *
 *   code gap      before the code is on H the pick of H is refused with the reason (H says which installed
 *                 plugins it holds), and the relay keeps running on B;
 *   automatic     H is never chosen by itself;
 *   handover      B stops the relay, H confirms nothing runs it there, and only then H starts it:
 *                 never two at once (sampled every 250 ms from B's record and H's report);
 *   own sign-in   H signs in on its own: the first send carries no credential (nothing copied from
 *                 B or A), a sign-in on H is stored in H's data dir only, and B's and A's files stay
 *                 as they were;
 *   moving back   a send asked while H hands the relay to B reaches the stand-in once; B runs it with
 *                 its own sign-in;
 *   H cut off     B answers 503 naming H and runs nothing meanwhile (an installed plugin's sends are not
 *                 counted, so B never fills in); H back, it runs there again, one runner at every moment.
 *
 * Fake data only; nothing outside the rehearsal's root.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Checks } from './rehearsal.js'
import { HOST_KEY_A, HOST_KEY_H, type ConsoleWorld } from './console-world.js'
import { RELAY_ID, recordOnB, reportOn, sleep, until, writeRelayCode, type StandIns } from './plugin-backend-world.js'

/** The pid of the replica B runs on H: its daemon's own word for it, in B's host-server view. */
async function viewOfH(cw: ConsoleWorld): Promise<Record<string, unknown> | undefined> {
  const r = await cw.api(cw.b, 'GET', '/api/host-servers')
  return ((r.json?.hosts ?? []) as Array<Record<string, unknown>>).find((x) => x.hostKey === HOST_KEY_H)
}
async function replicaPidOfH(cw: ConsoleWorld): Promise<number | null> {
  const pid = ((await viewOfH(cw))?.view as { daemon?: { pid?: unknown } } | null | undefined)?.daemon?.pid
  return typeof pid === 'number' ? pid : null
}

const read = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
const stateOf = (r: { state?: string } | null | undefined) => r?.state ?? 'none'

/** Samples B's record and H's report of the relay until stopped; `overlap` says whether they ever ran it together. */
function sampler(cw: ConsoleWorld) {
  let stopped = false
  const seen: string[] = []
  let overlap = 0
  const loop = (async () => {
    while (!stopped) {
      const [report, rec] = await Promise.all([reportOn(cw, HOST_KEY_H).catch(() => null), recordOnB(cw, RELAY_ID).catch(() => null)])
      const here = stateOf(report?.[RELAY_ID])
      const there = stateOf(rec)
      seen.push(`${there}/${here}`)
      if (there === 'active' && here === 'live') overlap++
      await sleep(250)
    }
  })()
  return { async stop() { stopped = true; await loop; return { overlap, samples: seen.length, seen: [...new Set(seen)] } } }
}

export async function rehearseHostH(cw: ConsoleWorld, c: Checks, s: StandIns, aHome: string): Promise<void> {
  const h = cw.h
  if (!h) { c.add('host H: the world has a third machine', false, 'withHostH was not set'); return }
  const relay = (method: string, p: string, body?: unknown) => cw.api(cw.b, method, `/api/plugins/${RELAY_ID}${p}`, body)
  const runOn = (host: string) => cw.api(cw.b, 'PUT', `/api/plugin-runtime/${RELAY_ID}/jobs/run-on`, { runOn: host })
  const secretOnB = path.join(cw.b.home, 'secrets', 'plugins', `${RELAY_ID}.json`)
  const secretOnA = path.join(aHome, 'secrets', 'plugins', `${RELAY_ID}.json`)
  const bBefore = read(secretOnB)
  const aBefore = read(secretOnA)

  // H becomes a host of B: its own replica, with a data dir of its own.
  await cw.api(cw.b, 'PUT', '/api/config', { hosts: {
    [HOST_KEY_A]: { hostname: `${HOST_KEY_A}.invalid`, label: HOST_KEY_A, server_program: 'replica' },
    [HOST_KEY_H]: { hostname: `${HOST_KEY_H}.invalid`, label: HOST_KEY_H, server_program: 'replica' },
  } })
  await cw.api(cw.b, 'PUT', `/api/host-servers/${HOST_KEY_H}`, { enabled: true })
  const up = await until(async () => ((await replicaPidOfH(cw)) && h.replicaDataDir() ? h.replicaDataDir() : null), 900_000)
  if (!c.add('host H: B runs its replica on H, which keeps its data in a dir of its own', !!up, `replica pid ${await replicaPidOfH(cw)}, data ${up}, view ${JSON.stringify(await viewOfH(cw)).slice(0, 400)}`)) return
  const dataH = up!

  // Before the code is on H: the experiment is on, H says which installed plugins it holds (none), and the pick
  // of H is refused with the reason: nothing stops on B and nothing was copied to H.
  const on = await cw.api(cw.b, 'PUT', '/api/config', { experimental: { plugin_backend_on_host: true } })
  // The row greys H first, with the reason (an unknown machine would be pickable, so the pick waits for this).
  const greyed = await until(async () => {
    const r = await cw.api(cw.b, 'GET', `/api/plugin-runtime/${RELAY_ID}/runs-on`)
    const row = ((r.json?.options ?? []) as Array<{ key?: string; enabled?: boolean; detail?: string }>).find((o) => o.key === HOST_KEY_H)
    return row && row.enabled === false && /Its code is not on/.test(row.detail ?? '') ? row : null
  }, 180_000, 2_000)
  const codeless = greyed ? await runOn(HOST_KEY_H) : null
  const stillOnB = stateOf(await recordOnB(cw, RELAY_ID))
  c.add('code gap: H does not hold the relay\'s code, so picking H is refused with the reason, and the relay keeps running on B',
    !!greyed && codeless?.status === 400 && /Its code is not on/.test(JSON.stringify(codeless.json)) && stillOnB === 'active' && !fs.existsSync(path.join(dataH, 'plugins', RELAY_ID)), `row ${JSON.stringify(greyed)}; put ${codeless?.status}; ${JSON.stringify(codeless?.json).slice(0, 200)}; B's record ${stillOnB}`)
  if (!greyed || codeless?.status !== 400) return

  // A person installs the relay on H by hand: its code goes into H's own plugins folder, never sent by Walnut.
  writeRelayCode(dataH)
  // H reports the code it holds (read again every 10 s): the pick is accepted once it does.
  await until(async () => {
    const r = await cw.api(cw.b, 'GET', `/api/plugin-runtime/${RELAY_ID}/runs-on`)
    const hostRow = ((r.json?.options ?? []) as Array<{ key?: string; enabled?: boolean }>).find((o) => o.key === HOST_KEY_H)
    return hostRow?.enabled ? hostRow : null
  }, 120_000, 2_000)
  await sleep(5_000)
  const stays = await relay('GET', '/whoami')
  c.add('automatic: with H up and fitting, the relay stays on B (Automatic never picks a machine that never led)',
    on.status < 300 && stays.json?.pid === cw.leaderPid() && !(await reportOn(cw, HOST_KEY_H)), `whoami pid ${stays.json?.pid} (B ${cw.leaderPid()}); H report ${JSON.stringify(await reportOn(cw, HOST_KEY_H))}`)

  // B -> H: stop first, confirm, then start.
  const samples = sampler(cw)
  const pick = await runOn(HOST_KEY_H)
  const live = await until(async () => {
    const r = await reportOn(cw, HOST_KEY_H)
    const rec = await recordOnB(cw, RELAY_ID)
    return r?.[RELAY_ID]?.state === 'live' && rec?.state === 'disabled' ? r : null
  }, 300_000, 500)
  const moved = await samples.stop()
  c.add('H picked: the relay is accepted on H, B stops it first and H starts it after, never both (sampled every 250 ms)',
    pick.status === 200 && !!live && live[RELAY_ID]?.own === true && moved.overlap === 0, `put ${pick.status}; H ${JSON.stringify(live)}; both running in ${moved.overlap} of ${moved.samples} samples; B/H states seen ${moved.seen.join(' ')}`)
  if (!live) return

  const who = await relay('GET', '/whoami')
  c.add('H: B forwards the relay\'s route to H and answers with H\'s answer', who.status === 200 && who.json?.pid === (await replicaPidOfH(cw)) && who.json?.pid !== cw.replicaPid() && who.json?.pid !== cw.leaderPid(), `${who.status} pid ${who.json?.pid}; H's replica ${await replicaPidOfH(cw)}, A's ${cw.replicaPid()}, B ${cw.leaderPid()}`)

  // H's own sign-in starts empty: nothing is sent from B or A.
  const first = await relay('POST', '/send', { id: 'relay-h-1' })
  const authFirst = s.sends().find((x) => x.id === 'relay-h-1')?.auth ?? ''
  c.add('own sign-in: the first send on H goes out once with no credential (B\'s and A\'s are not copied)',
    first.json?.ok === true && s.sent('relay-h-1') === 1 && !authFirst.includes('fake-relay-token'), `${JSON.stringify(first.json)}; stand-in saw "${authFirst}"`)

  // Signing in on H: the credential is written in H's data dir, and nowhere else.
  const secretOnH = path.join(dataH, 'secrets', 'plugins', `${RELAY_ID}.json`)
  const hBefore = read(secretOnH)
  const rotated = await relay('POST', '/rotate', {})
  const onH = await until(async () => (read(secretOnH)?.includes('rotated-relay-token') ? read(secretOnH) : null), 30_000)
  const second = await relay('POST', '/send', { id: 'relay-h-2' })
  const authSecond = s.sends().find((x) => x.id === 'relay-h-2')?.auth ?? ''
  c.add('own sign-in: a sign-in made on H is stored in H\'s data dir only; B\'s and A\'s credential files are as they were, and the next send uses it',
    rotated.json?.rotated === true && hBefore === null && !!onH && read(secretOnB) === bBefore && read(secretOnA) === aBefore && authSecond.includes('rotated-relay-token'),
    `H's file before ${hBefore === null ? 'none' : 'present'}, after ${onH ? 'rotated' : 'missing'}; B ${read(secretOnB) === bBefore ? 'unchanged' : 'CHANGED'}; A ${read(secretOnA) === aBefore ? 'unchanged' : 'CHANGED'}; stand-in saw "${authSecond}"`)

  // H -> B: a send asked while it is handed over reaches the stand-in once; B runs it with its own sign-in.
  const back = sampler(cw)
  const goBack = await runOn('')
  let tries = 0
  const sent = await until(async () => { tries++; const r = await relay('POST', '/send', { id: 'relay-h-3' }); return r.json?.ok === true ? r : null }, 300_000, 500)
  const onBNow = await until(async () => ((await recordOnB(cw, RELAY_ID))?.state === 'active' && !(await reportOn(cw, HOST_KEY_H))?.[RELAY_ID] ? true : null), 300_000, 500)
  const movedBack = await back.stop()
  const authThird = s.sends().find((x) => x.id === 'relay-h-3')?.auth ?? ''
  c.add('moving back: the relay stops on H before it starts on B, never both; the send asked meanwhile reaches the stand-in once with B\'s own sign-in',
    goBack.status === 200 && !!sent && !!onBNow && movedBack.overlap === 0 && s.sent('relay-h-3') === 1 && authThird.includes(bBefore ? (JSON.parse(bBefore) as { token?: string }).token ?? '?' : '?'),
    `put ${goBack.status}; ${tries} asks; both running in ${movedBack.overlap} of ${movedBack.samples} samples; states ${movedBack.seen.join(' ')}; stand-in ${s.sent('relay-h-3')} saw "${authThird}"; B's file ${read(secretOnB) === bBefore ? 'unchanged' : 'CHANGED'}`)

  // H cut off: B rests the relay (it never fills in for an installed plugin), H back, it runs there again.
  await runOn(HOST_KEY_H)
  const again = await until(async () => ((await reportOn(cw, HOST_KEY_H))?.[RELAY_ID]?.state === 'live' ? true : null), 300_000, 500)
  const daemon = h.hostDaemon.pid()
  if (!again || !daemon) { c.add('H cut off: the relay is on H again to be cut off', false, `live ${!!again}, daemon ${daemon}`); return }
  const cut = sampler(cw)
  process.kill(daemon, 'SIGSTOP')
  let resumed = false
  try {
    const asked = Date.now()
    const answer = await relay('GET', '/whoami').catch((err: unknown) => ({ status: 0, json: { error: String(err) } }))
    const tookMs = Date.now() - asked
    await sleep(20_000)
    const restedB = stateOf(await recordOnB(cw, RELAY_ID))
    process.kill(daemon, 'SIGCONT')
    resumed = true
    const back2 = await until(async () => { const r = await relay('GET', '/whoami'); return r.status === 200 && r.json?.pid === (await replicaPidOfH(cw)) ? r : null }, 180_000, 1_000)
    const during = await cut.stop()
    c.add('H cut off: B answers 503 naming H in time and runs the relay nowhere meanwhile; H back, it runs there again, never on two machines',
      answer.status === 503 && /machine-h/.test(JSON.stringify(answer.json)) && tookMs <= 15_000 && restedB !== 'active' && !!back2 && during.overlap === 0,
      `${answer.status} ${JSON.stringify(answer.json).slice(0, 160)} in ${tookMs} ms; B's record ${restedB}; both running in ${during.overlap} of ${during.samples} samples; back on H ${!!back2}`)
  } finally {
    if (!resumed) { try { process.kill(daemon, 'SIGCONT') } catch { /* gone */ } }
  }

  // Leave the world as it was: the relay on B again.
  await runOn('')
  await until(async () => ((await recordOnB(cw, RELAY_ID))?.state === 'active' ? true : null), 300_000, 1_000)
}
