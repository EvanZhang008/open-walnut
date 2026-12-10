/**
 * Background work on the host while a profile is measured: N sessions on the follower host,
 * each in a turn that streams its output for a long time (the mock CLI's "please stream <n>
 * lines at <r> per second": text deltas, tool calls, and a 16 KB tool result every tenth step,
 * the shape of a real agent turn). Their lines flow host -> leader on the same link the
 * measurements use, as a busy host's sessions do.
 *
 *   bun load.ts <n> [lines per second, default 20]
 *   bun load.ts churn <seconds>    every <seconds>, a seeded task's description is rewritten on the
 *                                  leader, and every fifth time its Board: the edits a person and
 *                                  their agents make all day, which the leader copies to the host
 *
 * Each started session is printed as one JSON line; `netsim.sh load 0` is a no-op (sessions
 * end with the machines at `down`).
 */
import fs from 'node:fs'
import path from 'node:path'

if (process.argv[2] === 'churn') {
  const every = Number(process.argv[3] ?? 10) * 1000
  const boot0 = JSON.parse(fs.readFileSync('/sim/run/leader.json', 'utf8')) as { port: number }
  const ids = JSON.parse(fs.readFileSync('/sim/run/seeded.json', 'utf8')) as string[]
  const WORDS = 'the retry plan moves the release window after the failing check is fixed and the notes name each owner'.split(' ')
  const text = (chars: number) => { let s = ''; while (s.length < chars) s += WORDS[Math.floor(Math.random() * WORDS.length)] + ' '; return s.slice(0, chars) }
  for (let i = 0; ; i++) {
    const id = ids[Math.floor(Math.random() * ids.length)]
    const base = `http://127.0.0.1:${boot0.port}/api/v1/tasks/${id}`
    const req = i % 5 === 4
      ? fetch(`${base}/board`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html: `<h1>Board</h1>${Array.from({ length: 20 }, () => `<p>${text(2000)}</p>`).join('')}` }) })
      : fetch(base, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: text(1800) }) })
    await req.then((r) => r.text()).catch(() => '')
    await Bun.sleep(every)
  }
}
const n = Number(process.argv[2] ?? 0)
const rate = Number(process.argv[3] ?? 20)
const boot = JSON.parse(fs.readFileSync(path.join('/sim/run', 'leader.json'), 'utf8')) as { port: number }
const HOST = process.env.NETSIM_HOST ?? 'simdev'
for (let i = 0; i < n; i++) {
  const r = await fetch(`http://127.0.0.1:${boot.port}/api/v1/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({ cwd: '/sim/home', host: HOST, message: `please stream ${rate * 3600} lines at ${rate} per second`, taskTitle: `Busy session ${Date.now()}-${i}`, project: 'Drill' }),
  })
  console.log(JSON.stringify({ status: r.status, body: (await r.text()).slice(0, 200) }))
}
