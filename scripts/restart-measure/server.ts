/**
 * Fixture for page-through-restarts.spec.ts: the Mac's production restart, on any machine. The
 * real service launcher (service-launcher-script.ts, rendered as `walnut __service-launcher-script`
 * renders it for the Mac's own server) keeps a real production-mode `walnut web` (the built web app)
 * on RESTART_MEASURE_PORT, from a throwaway home. POST /restart on the control port asks the launcher
 * to switch to the next version the way a deploy asks it (scripts/lib/devprod-launcher.sh svc_request):
 *   - RESTART_MEASURE_HANDOVER=1: the experiment restart_handover on, and the request says
 *     mode=handover once the running server's ready mark says it can (handover=1);
 *   - otherwise: the experiment off, and the request is today's switch: stop, then start.
 * It answers once the launcher answered the switch. Each version is the same checkout under its own
 * run script, so each switch is a real stop of one process and a start of another.
 *
 * Never :3456 and never the developer's data: one throwaway directory, removed on exit.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { removeTreeSync } from '../../src/utils/remove-tree.js'

const port = Number(process.env.RESTART_MEASURE_PORT ?? 3561)
if (port === 3456) throw new Error('Production port is forbidden')
const controlPort = Number(process.env.RESTART_MEASURE_CONTROL_PORT ?? port + 1)
const manifest = process.env.RESTART_MEASURE_MANIFEST
if (!manifest) throw new Error('RESTART_MEASURE_MANIFEST is required')
const handover = process.env.RESTART_MEASURE_HANDOVER === '1'
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
const staticDir = path.join(repoRoot, 'dist/web/static')
if (!fs.existsSync(path.join(staticDir, 'index.html'))) throw new Error(`Build the web app first (bun run build): ${staticDir} has no index.html`)
fs.rmSync(manifest, { force: true })

// A short root: the handover door is a unix socket under the home (104 bytes on macOS).
const root = fs.realpathSync(fs.mkdtempSync('/tmp/hom-'))
const home = path.join(root, 'h')
const walnutHome = path.join(home, '.open-walnut')
const state = path.join(root, 's')
const bin = path.join(root, 'bin')
const L = path.join(state, 'launcher')
for (const d of [walnutHome, state, bin, path.join(root, 'dd'), path.join(root, 'ds'), path.join(root, 'project')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(walnutHome, 'config.yaml'), [
  'version: 1',
  'provider:',
  '  type: claude-code',
  'experimental:',
  `  restart_handover: ${handover}`,
  '',
].join('\n'))
const bun = process.env.BUN_BIN ?? process.execPath
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "9.9.9 (Claude Code)"; exit 0; }\nexec ${JSON.stringify(bun)} ${JSON.stringify(path.join(repoRoot, 'tests/providers/mock-claude.mjs'))} "$@"\n`, { mode: 0o700 })
const PATH = `${bin}:${path.dirname(bun)}:/usr/local/bin:/usr/bin:/bin`
// The daemon asks `$SHELL -lc` for the user's PATH; a login shell may add a real `claude`. This one answers PATH above.
const shell = path.join(bin, 'login-sh')
fs.writeFileSync(shell, `#!/bin/sh\nPATH=${JSON.stringify(PATH)}; export PATH\nif [ "$1" = "-lc" ]; then shift; exec /bin/sh -c "$@"; fi\nexec /bin/sh "$@"\n`, { mode: 0o700 })

const versions: string[] = []
function version(n: number): string {
  const run = path.join(root, `v${n}.run`)
  fs.writeFileSync(run, [
    '#!/bin/sh',
    `export OPEN_WALNUT_HOME=${JSON.stringify(walnutHome)}`,
    `export WALNUT_DAEMON_DIR=${JSON.stringify(path.join(root, 'dd'))}`,
    `export WALNUT_STREAMS_DIR=${JSON.stringify(path.join(root, 'ds'))}`,
    `export WALNUT_WEB_STATIC_DIR=${JSON.stringify(staticDir)}`,
    `export SHELL=${JSON.stringify(shell)} MOCK_CLAUDE_TRANSCRIPT_DIR=${JSON.stringify(path.join(home, '.claude/projects'))}`,
    'export WALNUT_DISABLE_SEARCH=1 WALNUT_DISABLE_BACKGROUND_AI=1 MOCK_CLAUDE_PLAIN_ECHO=1',
    `cd ${JSON.stringify(repoRoot)}`,
    `exec ${JSON.stringify(bun)} src/cli.ts web --port ${port}`,
    '',
  ].join('\n'), { mode: 0o700 })
  versions.push(run)
  return run
}
const self = path.join(state, 'walnut-launcher.sh')
fs.writeFileSync(self, renderLauncherScript({
  platform: 'linux', home, executable: version(1), args: [], runtimeDir: state, stateDir: state,
  path: PATH,
}, { backend: 'launchd', self, clocks: { trial: 300 } }), { mode: 0o700 })
const launcher = spawn('/bin/sh', [self], { stdio: 'ignore', detached: true, env: { HOME: home, PATH: '/usr/bin:/bin' } })

const read = (f: string): string => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const kv = (f: string): Record<string, string> => Object.fromEntries(read(f).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const restarts: Array<{ n: number; mode: string; askedAt: number; answeredAt: number; outcome: string; reason: string }> = []
let busy = false

/** One deploy's switch, answered once the launcher answered it. */
async function restart(): Promise<(typeof restarts)[number]> {
  const n = versions.length + 1
  const exe = version(n)
  const ready = kv(path.join(L, 'ready'))
  const mode = handover && ready.handover === '1' ? 'handover' : 'switch'
  const id = `r${Date.now().toString(36)}`
  const askedAt = Date.now()
  fs.writeFileSync(path.join(L, 'request.tmp'), `id=${id}\nop=switch\nexe=${exe}\nprepared=1\nat=${Math.floor(askedAt / 1000)}\nbuild=v${n}\n${mode === 'handover' ? 'mode=handover\n' : ''}`)
  fs.renameSync(path.join(L, 'request.tmp'), path.join(L, 'request'))
  const until = askedAt + 600_000
  while (kv(path.join(L, 'result')).id !== id) {
    if (Date.now() > until) throw new Error(`the launcher did not answer ${id} in 10 minutes`)
    await sleep(100)
  }
  const r = kv(path.join(L, 'result'))
  // The new version serves before the next one is asked for.
  while (Date.now() < until) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/config`)).ok && kv(path.join(L, 'ready')).pid) break } catch { /* not yet */ }
    await sleep(100)
  }
  const rec = { n, mode, askedAt, answeredAt: Date.now(), outcome: r.outcome ?? '', reason: r.reason ?? '' }
  restarts.push(rec)
  return rec
}

const control = http.createServer((req, res) => {
  const reply = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.method === 'POST' && req.url === '/restart') {
    if (busy) { reply(409, { error: 'a restart is under way' }); return }
    busy = true
    restart().then((r) => reply(200, r), (err: Error) => reply(500, { error: err.message })).finally(() => { busy = false })
    return
  }
  if (req.method === 'GET' && req.url === '/state') {
    reply(200, { port, handover, root, restarts, launcherLog: read(path.join(L, 'launcher.log')).split('\n').slice(-40) })
    return
  }
  reply(404, { error: 'not found' })
})
await new Promise<void>((r) => control.listen(controlPort, '127.0.0.1', () => r()))
fs.writeFileSync(manifest, JSON.stringify({ port, controlPort, handover, root }))
console.log(`RESTART_MEASURE_READY ${port} handover=${handover}`)

let ending = false
const end = async () => {
  if (ending) return
  ending = true
  control.close()
  // The launcher stops its server, then itself (its own process group): wait for the launcher this
  // script started to exit (at most 20 s), then end whatever is left of that group.
  const exited = new Promise<void>((r) => { if (launcher.exitCode !== null || launcher.signalCode !== null) r(); else launcher.once('exit', () => r()) })
  try { process.kill(-launcher.pid!, 'SIGTERM') } catch { /* gone */ }
  await Promise.race([exited, sleep(20_000)])
  try { process.kill(-launcher.pid!, 'SIGKILL') } catch { /* gone */ }
  removeTreeSync(root)
  fs.rmSync(manifest, { force: true })
  process.exit(0)
}
process.on('SIGTERM', () => void end())
process.on('SIGINT', () => void end())
