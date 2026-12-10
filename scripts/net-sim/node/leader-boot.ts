/**
 * The net-sim leader: this tree's real Walnut server (startServer, not ephemeral, so it links
 * to its hosts and its host-server manager sets up the follower there), in the leader machine
 * of the simulation, over its own HOME. It seeds one task with one session record on this
 * machine, the caller a host_exec measurement names (host_exec is a session's tool), then
 * prints one JSON line `{"ready":true,"port":..,"taskId":..,"sid":..}`.
 *
 * Refuses to run anywhere but a net-sim machine: its data home must be under /sim/.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../../..')
const src = (f: string) => path.join(REPO, f)

const c = await import(src('src/constants.ts')) as { WALNUT_HOME: string; CLOUD_MODE?: boolean }
if (!c.WALNUT_HOME.startsWith('/sim/') || c.CLOUD_MODE || process.env.NETSIM_MACHINE !== 'leader') {
  process.stderr.write(`REFUSING: not a net-sim leader (data home ${c.WALNUT_HOME})\n`)
  process.exit(3)
}
const port = Number(process.env.NETSIM_LEADER_PORT ?? 3456)
const { startServer, stopServer, armGracefulSignalExit } = await import(src('src/web/server.ts'))
const server = await startServer({ port, dev: true })
const tm = await import(src('src/core/task-manager.ts'))
const st = await import(src('src/core/session-tracker.ts'))
const task = (await tm.addTask({ title: 'Network drill', project: 'Drill', description: 'The caller of the net-sim measurements.' })).task
const sid = crypto.randomUUID()
await st.createSessionRecord(sid, task.id, 'Drill', process.env.HOME ?? '/sim/home', { title: 'Drill caller', initialProcessStatus: 'idle' })
await tm.linkSession(task.id, sid)
// A leader with a user's worth of work on the host (NETSIM_SEED_TASKS, default 0): tasks with
// real-sized descriptions, each with a session record there, and a Board on every tenth of
// NETSIM_SEED_BOARD_KB. They are what the leader's copies for the host carry (the host slice,
// the replica rounds), so a reconnect sends what a real Mac sends. Words drawn at random so
// gzip does about what it does on real text.
const seedTasks = Number(process.env.NETSIM_SEED_TASKS ?? 0)
const boardKb = Number(process.env.NETSIM_SEED_BOARD_KB ?? 40)
if (seedTasks > 0) {
  const bs = await import(src('src/core/boards/board-store.ts'))
  const WORDS = 'the build reads its config then walks every package and checks each lockfile against its manifest before the release notes go out to review with the failing test names and a short plan for the retry window'.split(' ')
  const text = (chars: number) => { let s = ''; while (s.length < chars) s += WORDS[Math.floor(Math.random() * WORDS.length)] + (Math.random() < 0.1 ? '. ' : ' '); return s.slice(0, chars) }
  const host = process.env.NETSIM_HOST ?? 'simdev'
  const seeded: string[] = []
  for (let i = 0; i < seedTasks; i++) {
    const t = (await tm.addTask({ title: `Seeded work ${i}: ${text(40)}`, project: `Seed ${i % 8}`, description: text(1800) })).task
    const s = crypto.randomUUID()
    await st.createSessionRecord(s, t.id, `Seed ${i % 8}`, '/sim/home', { host, title: `Seeded session ${i}`, initialProcessStatus: 'idle' })
    await tm.linkSession(t.id, s)
    seeded.push(t.id)
    if (i % 10 === 0 && boardKb > 0) await bs.setBoardHtml(t.id, `<h1>Board ${i}</h1>${Array.from({ length: Math.ceil(boardKb / 2) }, () => `<p>${text(2000)}</p>`).join('')}`, { by: 'human' })
  }
  fs.writeFileSync('/sim/run/seeded.json', JSON.stringify(seeded))
}
const addr = server.address()
process.stdout.write(JSON.stringify({ ready: true, port: typeof addr === 'object' && addr ? addr.port : port, taskId: task.id, sid, pid: process.pid }) + '\n')
// The upload drill (upload-drill.ts): `netsim.sh upload` writes its request here, and it runs in this process.
const DRILL_REQ = '/sim/run/upload-drill.req.json'
const drillPoll = setInterval(() => {
  if (!fs.existsSync(DRILL_REQ)) return
  const req = JSON.parse(fs.readFileSync(DRILL_REQ, 'utf8'))
  fs.renameSync(DRILL_REQ, `${DRILL_REQ}.taken`)
  void import(path.join(REPO, 'scripts/net-sim/node/upload-drill.ts')).then((m) => m.runUploadDrill(req)).then(
    () => fs.appendFileSync('/sim/run/upload-drill.out.jsonl', '{"drill":"done"}\n'),
    (e: unknown) => fs.appendFileSync('/sim/run/upload-drill.out.jsonl', JSON.stringify({ drill: 'failed', error: String(e) }) + '\n'),
  )
}, 1_000)
drillPoll.unref()
let closing = false
const close = async () => { if (closing) return; closing = true; try { await stopServer() } catch { /* best effort */ } process.exit(0) }
process.on('SIGTERM', close)
process.on('SIGINT', close)
armGracefulSignalExit()
