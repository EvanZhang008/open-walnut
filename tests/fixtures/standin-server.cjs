/**
 * Stands in for `walnut web --port <port>` in the Mac app's tests: a page the app takes for the
 * console, GET /api/config, and the line a server prints once it listens. STANDIN is JSON:
 *   listenAfterMs, never (never listens), exit (exits with this code first, after `say`),
 *   problems (loginSession), say (a line it prints first), deafTerm (ignores SIGTERM), lingerMs (still
 *   answers that long after SIGTERM, as a server that closes its stores first does),
 *   closesAtTerm (listens no more from then on),
 *   silentToPages (a file: while it is there, no browser gets an answer; the app's own questions do)
 */
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const how = JSON.parse(process.env.STANDIN || '{}')
const lock = process.env.OPEN_WALNUT_HOME && path.join(process.env.OPEN_WALNUT_HOME, 'server.lock.json')

if (how.say) console.log(how.say)
if (how.exit !== undefined) process.exit(how.exit)
process.on('SIGTERM', () => { if (how.closesAtTerm) server.close(); if (!how.deafTerm) setTimeout(() => process.exit(0), how.lingerMs || 0) })
const server = http.createServer((q, r) => {
  if (how.silentToPages && fs.existsSync(how.silentToPages) && /Chrome/.test(q.headers['user-agent'] || '')) return
  if (q.url === '/die') { r.end('bye'); return setTimeout(() => process.exit(7), 20) }
  if (q.url === '/api/config') return r.end(JSON.stringify({ loginSession: { problems: how.problems || [] } }))
  if (q.url === '/assets/app-1.js') {
    r.setHeader('content-type', 'text/javascript')
    r.setHeader('cache-control', 'public, max-age=31536000, immutable')
    return r.end('document.body.append(" code ran at " + location.origin)')
  }
  r.setHeader('content-type', 'text/html')
  r.setHeader('cache-control', 'no-cache')
  r.end(`<!doctype html><title>Walnut</title><body>pid ${process.pid}<textarea></textarea><script type="module" src="/assets/app-1.js"></script>`)
})
server.on('error', (err) => { console.error(`Port ${port} is in use by another program (${err.code}).`); process.exit(1) })
if (how.never) setInterval(() => {}, 1000)
else setTimeout(() => server.listen(port, 'localhost', () => {
  if (lock) fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, port }))
  console.log(`Walnut listening on http://localhost:${port}`)
}), how.listenAfterMs || 0)
