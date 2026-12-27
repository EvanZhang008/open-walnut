/**
 * A stand-in walnut-net (native/walnut-net 0.4.0, control protocol 5) as a real process, for the
 * tests that swap a host's Walnut server: `id`, `run --config F [--lease-secs N | --exit-on-stdin-eof]`,
 * and hello, hold, reload, status and stop on its control socket. It carries no traffic.
 * It takes 2 s to exit on SIGTERM or `stop`, as the real one did (2.1 s, 2026-12-27), and ends by
 * itself once no `hold` came for its lease. Each start and end is a line in STAND_IN_NET_LOG.
 * STAND_IN_NET_BIN names the executable the supervisor hashes (the wrapper that runs this file).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const ID = 'ab'.repeat(32)
const args = process.argv.slice(2)
const say = (what: string) => fs.appendFileSync(process.env.STAND_IN_NET_LOG!, `${what} ${process.pid}\n`)
const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex')

if (args[0] !== 'run') {
  console.log(JSON.stringify({ id: ID }))
} else {
  const config = args[args.indexOf('--config') + 1]!
  const lease = args.includes('--lease-secs') ? Number(args[args.indexOf('--lease-secs') + 1]) : 0
  const bin = process.env.STAND_IN_NET_BIN!
  const binary = { path: bin, sha256: sha(fs.readFileSync(bin)) }
  const startedAt = Date.now()
  const running = path.join(path.dirname(config), 'running.json')
  let text = fs.readFileSync(config, 'utf8')
  const { control } = JSON.parse(text) as { control: string }
  let heldAt = Date.now()
  let ending = false
  const end = (why: string, afterMs: number) => {
    if (ending) return
    ending = true
    say(`end:${why}`)
    setTimeout(() => {
      fs.rmSync(control, { force: true })
      if (lease) fs.rmSync(running, { force: true })
      process.exit(0)
    }, afterMs)
  }
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8')
    sock.on('error', () => {})
    sock.on('data', (d: string) => {
      const { op } = JSON.parse(d.slice(0, d.indexOf('\n'))) as { op: string }
      const answer = (v: Record<string, unknown>) => sock.end(`${JSON.stringify(v)}\n`)
      const leaseNow = lease ? { secs: lease, leftMs: lease * 1000 - (Date.now() - heldAt) } : null
      if (op === 'hello') return answer({ ok: true, version: '0.4.0', protocol: 5, pid: process.pid, startedAt, binary, configSha256: sha(text), lease: leaseNow })
      if (op === 'hold') { heldAt = Date.now(); return answer({ ok: true, lease: leaseNow }) }
      if (op === 'reload') { text = fs.readFileSync(config, 'utf8'); return answer({ ok: true }) }
      if (op === 'stop') { answer({ ok: true }); return end('stop', 2_000) }
      answer({ ok: true, peers: [] })
    })
  })
  fs.rmSync(control, { force: true })
  server.listen(control, () => {
    if (lease) fs.writeFileSync(running, JSON.stringify({ pid: process.pid, startedAt, version: '0.4.0', protocol: 5, binary, config, control, leaseSecs: lease }))
    say(lease ? 'start:leased' : 'start:plain')
    console.log(JSON.stringify({ event: 'ready', id: ID, control, protocol: 5 }))
  })
  process.on('SIGTERM', () => end('SIGTERM', 2_000))
  if (lease) setInterval(() => { if (Date.now() - heldAt > lease * 1000) end('lease', 0) }, 250)
  else process.stdin.resume().on('end', () => end('stdin', 0))
}
