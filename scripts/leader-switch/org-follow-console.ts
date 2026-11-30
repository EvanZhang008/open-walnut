/**
 * Acceptance item 9 of the org nodes' move (design: leader switch, section 11): the person opens Walnut on the old
 * machine, talks to Main and replies in the VP's thread, and all of it lands on the new leader. Nothing runs on a real
 * Mac: after the switch the old machine keeps its console at the address its leader served, served by the new leader's
 * follower there (its host replica, leader-switch-console.md), and this drives that console's own API as the Mac app's
 * page does (a browser's fetch metadata, the routes its page and the phone use): it reads the VP there, sends to it,
 * replies in one of its Threads, and talks to Main. Each must land on the new leader, once, and be answered there by
 * the session that runs there now.
 *
 * The follower: a leader runs one on each host by default, from the build it sends there. Here the new leader runs
 * from source with no build to send, so the world gives it this tree instead (remote-world.ts followerApp). The old
 * machine's row is on by default, as a carried config holds it, and the new leader takes over the host service the
 * switch left there as its follower (host-server/switch-held.ts). A row turned off is turned on for this check
 * (PUT /api/host-servers/<old>, Settings' switch) and off again at its end, so the switch back finds what it found before.
 */
import path from 'node:path'
import { machineIdFile } from '../../src/core/machine-id.js'
import { consoleHeaders } from './org-follow-records.js'
import type { OrgKit } from './org-follow-rehearsal.js'
import type { Machine } from './world.js'

export interface ConsoleTargets {
  vp: { taskId: string; sid: string; thread: string }
  main: { taskId: string; sid: string } | null
  walnutId: string
  tag: string
}

/**
 * Main, started as the org starts it (POST /api/v1/org/nodes/:id/start: in the data home, where every ask runs,
 * org-autostart.ts), answering `words` on `m`. Null when there is no Main.
 */
export async function startMain(k: OrgKit, m: Machine, words: string): Promise<{ taskId: string; sid: string; cwd: string; answered: boolean; why: string } | null> {
  const { w } = k
  const taskId = (await w.api(m, 'POST', '/api/v1/org/main', {})).json?.task?.id as string | undefined
  if (!taskId) return null
  const sidOf = async () => (await w.api(m, 'GET', `/api/tasks/${taskId}`)).json?.task?.session_id as string | undefined
  let sid = await sidOf()
  const start = sid ? null : await w.api(m, 'POST', `/api/v1/org/nodes/${taskId}/start`, {})
  if (!sid) sid = await k.waitFor('Main\'s session', async () => (await sidOf()) ?? null, 120_000, 1_000).catch(() => undefined)
  if (!sid) return { taskId, sid: '', cwd: '', answered: false, why: `start ${start?.status} ${JSON.stringify(start?.json)?.slice(0, 200)}` }
  await w.api(m, 'POST', `/api/v1/sessions/${sid}/messages`, { message: words, text: words })
  const answered = await k.waitFor('Main to answer', async () => (await k.echoes(m, sid!, words)).length > 0 || null, 120_000).then(() => true).catch(() => false)
  return { taskId, sid, cwd: String((await k.sessionOn(m, sid))?.cwd ?? ''), answered, why: '' }
}

/** The checks of item 9; `old` is the machine that handed the leader over, `leader` the one that leads now. */
export async function consoleLandsOnLeader(k: OrgKit, old: Machine, leader: Machine, t: ConsoleTargets): Promise<void> {
  const { c, w } = k
  const label = 'org nodes (the old machine\'s console)'
  const h = consoleHeaders(old)
  if (!w.followerApp) {
    k.times[`${label}: not run`] = `this world cannot run ${leader.id}'s follower on ${old.id} (shape ${w.shape}, ${w.kind}: no tree for its manager to run there)`
    return
  }
  // A row on already (by default, as a carried config holds the old machine): the host service the switch left there is
  // its follower (host-server/switch-held.ts), and the check leaves the row as it is. Off: turned on, then off again.
  const row = ((await w.api(leader, 'GET', '/api/host-servers').catch(() => null))?.json?.hosts ?? []).find((x: { hostKey?: string }) => x.hostKey === old.id) as { settings?: { enabled?: boolean } } | undefined
  if (row?.settings?.enabled === true) {
    c.add(`${label}: ${leader.id} runs its follower on ${old.id} (its host replica: the host service the switch left there)`, true, 'the row is on')
    await throughConsole(k, old, leader, t, h, label)
    return
  }
  const on = await w.api(leader, 'PUT', `/api/host-servers/${old.id}`, { enabled: true }).catch((err: Error) => ({ status: 0, json: { error: err.message } }))
  c.add(`${label}: ${leader.id} runs its follower on ${old.id} (its host replica, as by default where it has a build to send)`, on.status < 300, `${on.status} ${JSON.stringify(on.json)?.slice(0, 200)}`)
  try {
    await throughConsole(k, old, leader, t, h, label)
  } finally {
    // Off again, as the row was: the standby there takes its port back, as before this check.
    const off = await w.api(leader, 'PUT', `/api/host-servers/${old.id}`, { enabled: false }).catch((err: Error) => ({ status: 0, json: { error: err.message } }))
    const back = await k.waitFor(`${old.id}'s standby to take its port back`, async () => {
      const r = await w.api(old, 'GET', '/api/leader/status', undefined, undefined, h).catch(() => null)
      return r?.json?.standby === true ? r : null
    }, 180_000, 1_000).catch(() => null)
    c.add(`${label}: with the follower off again, ${old.id}'s standby answers at its address`, off.status < 300 && !!back, `off ${off.status}; ${back ? 'standby' : 'no standby answer'}`)
  }
}

async function throughConsole(k: OrgKit, old: Machine, leader: Machine, t: ConsoleTargets, h: Record<string, string>, label: string): Promise<void> {
  const { c, w } = k
  // The console stands once the replica took the port (the standby gives it up): it answers as this Walnut.
  const inst = await k.waitFor(`${old.id}'s console`, async () => {
    const r = await w.api(old, 'GET', '/api/v1/instance', undefined, undefined, h).catch(() => null)
    return r?.json?.instance === t.walnutId ? r : null
  }, 300_000, 1_000).catch(() => null)
  if (!inst) {
    // Why not: the console file the handover wrote on that machine, the replica's holder file, and whether the
    // console's device reached the leader (its replica learns the token from there).
    const dir = path.join(path.dirname(machineIdFile(old.dir)), 'console')
    const files = (await k.ls(dir)) ?? []
    const texts = await Promise.all(files.map(async (f) => `${f}: ${((await k.text(path.join(dir, f))) ?? '').replace(/"token":"[^"]*"/, '"token":"(hidden)"').slice(0, 300)}`))
    const devices = ((await w.api(leader, 'GET', '/api/devices').catch(() => null))?.json?.devices ?? []) as Array<{ name?: string }>
    const role = await w.api(old, 'GET', '/api/leader/status', undefined, undefined, h).catch(() => null)
    c.add(`${label}: ${old.id}'s address answers as this Walnut (its host replica of ${leader.id} serves the console)`, false,
      `${dir}: ${texts.join(' | ') || 'no file'}; console devices on ${leader.id}: ${devices.map((d) => d.name).filter((n) => n?.startsWith('console-')).join(', ') || 'none'}; the address answers ${role?.status} ${JSON.stringify(role?.json ?? null)?.slice(0, 160)}`)
    return
  }
  c.add(`${label}: ${old.id}'s address answers as this Walnut (its host replica of ${leader.id} serves the console)`, true, `instance ${inst.json?.instance}`)
  // It reads the leader's data: the VP's session is the one on the leader now.
  const task = (await w.api(old, 'GET', `/api/tasks/${t.vp.taskId}`, undefined, undefined, h).catch(() => null))?.json?.task
  c.add(`${label}: it reads the VP as ${leader.id} has it (its session is the moved one)`, task?.session_id === t.vp.sid, `session ${task?.session_id ?? 'none'}, ${leader.id}'s ${t.vp.sid}`)

  // One message through the console: accepted there, answered once on the leader by `sid`, nothing on the old machine.
  const through = async (name: string, sid: string, body: Record<string, unknown>, words: string) => {
    const r = await w.api(old, 'POST', `/api/v1/sessions/${sid}/messages`, { ...body, text: words }, undefined, h).catch((err: Error) => ({ status: 0, json: { error: err.message } }))
    await k.waitFor(`the answer to "${words}" on ${leader.id}`, async () => (await k.echoes(leader, sid, words)).length > 0 || null, 120_000).catch(() => null)
    const n = (await k.echoes(leader, sid, words)).length
    const onLeader = await k.transcriptHas(leader, sid, words)
    const onOld = await k.transcriptHas(old, sid, words)
    c.add(`${label}: ${name} through ${old.id}'s console lands on ${leader.id} and is answered once there`, r.status < 300 && n === 1 && onLeader && !onOld,
      `send ${r.status} ${r.status < 300 ? '' : JSON.stringify(r.json)?.slice(0, 200)}; answered ${n} time(s) on ${leader.id}; in its transcript there ${onLeader}, on ${old.id} ${onOld}`)
    return r.status < 300
  }
  await through('a message to the VP', t.vp.sid, {}, `ROUND console vp ${t.tag}`)
  const words = `ROUND console thread ${t.tag}`
  if (await through('a reply in one of the VP\'s Threads', t.vp.sid, { threadId: t.vp.thread }, words)) {
    const th = (await w.api(leader, 'GET', `/api/v1/tasks/${t.vp.taskId}/threads/${t.vp.thread}`).catch(() => null))?.json?.thread
    const filed = JSON.stringify(th?.messages ?? th ?? null).includes(words)
    c.add(`${label}: and the reply is filed in that thread on ${leader.id}`, filed, `${t.vp.thread}: ${(th?.messages ?? []).length} message(s)`)
  }
  if (t.main) await through('a message to Main', t.main.sid, {}, `ROUND console main ${t.tag}`)
  else c.add(`${label}: Main has a session to talk to`, false, 'no Main session before the switch')
}
