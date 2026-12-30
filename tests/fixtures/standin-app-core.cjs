/**
 * Stands in for `Walnut --app-core` (desktop/electron/native/launcher/AppCore.swift) where there is
 * no Swift: the same lines, answers a test sets in the JSON file CORE_WORLD names, read at every
 * question. It installs a file, starts nothing and stops nothing. `asked` gets each question's name.
 *   dir (where Walnut is installed), carried, gate (an install waits for this file), installFails,
 *   found (the other edition a check finds), editionFails (why its download fails),
 *   server (STANDIN of the server that is started), update (the app update's state), asked (a file)
 */
const fs = require('node:fs')
const path = require('node:path')

const world = () => JSON.parse(fs.readFileSync(process.env.CORE_WORLD, 'utf8'))
const say = (line) => process.stdout.write(JSON.stringify(line) + '\n')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let update = world().update

const answers = {
  saved: ({ setup }, w) => (setup.runtimeDir === w.dir && fs.existsSync(path.join(w.dir, 'walnut')) ? 'runs' : 'none'),
  runtime: (_b, w) => {
    const installed = fs.existsSync(path.join(w.dir, 'walnut'))
    return { dir: w.dir, link: path.join(w.dir, 'walnut'), installed, version: installed ? w.carried : null, carried: w.carried, upgrade: !installed, keepsFound: installed, serving: 'none' }
  },
  install: async (_b, w) => {
    say({ event: 'install', status: 'Downloading Walnut...', fraction: 0.42 })
    while (w.gate && !fs.existsSync(w.gate)) await wait(50)
    if (world().installFails) return { ok: false, output: 'no space left on device', installed: false, version: null }
    fs.mkdirSync(w.dir, { recursive: true })
    fs.writeFileSync(path.join(w.dir, 'walnut'), '')
    return { ok: true, output: 'installed', installed: true, version: w.carried }
  },
  launch: ({ setup, port }, w) => ({
    executable: process.execPath, arguments: [path.join(__dirname, 'standin-server.cjs'), 'web', '--port', String(port)], directory: w.dir,
    env: { STANDIN: JSON.stringify(w.server || {}), OPEN_WALNUT_HOME: setup.walnutHome },
  }),
  holder: ({ home, not }) => {
    try {
      const { pid, port } = JSON.parse(fs.readFileSync(path.join(home, 'server.lock.json'), 'utf8'))
      return alive(pid) && !not.includes(pid) ? { pid, port } : null
    } catch { return null }
  },
  'is-server': ({ pid }) => alive(pid),
  reclaim: () => ({ state: 'none' }),
  replace: () => ({ state: 'none' }),
  'walnut-command': ({ asked }) => (asked ? 'Installed the walnut command in ~/.local/bin.' : null),
  update: ({ op }, w) => {
    const change = (more) => { update = { ...update, ...more }; say({ event: 'update', state: update }) }
    if (op === 'download') change({ status: 'downloaded', downloadedVersion: update.availableVersion, downloadPercent: 100 })
    if (op === 'check' && w.found) change({ otherEdition: w.found })
    if (op === 'downloadEdition' && w.editionFails) { change({ message: w.editionFails, errorContext: 'change' }); return { state: update, installable: false, accepted: true, completed: false } }
    if (op === 'downloadEdition') change({ otherEdition: { ...update.otherEdition, step: 'downloaded' } })
    if (op === 'install' || op === 'changeEdition') setTimeout(() => say({ event: 'quit-for-update', seconds: 5 }), 50)
    if (op === 'release') return null
    return { state: update, installable: update.status === 'downloaded', ...(op === 'install' || op === 'changeEdition' ? { accepted: true, completed: false, failed: false } : {}), ...(op === 'download' || op === 'downloadEdition' ? { accepted: true, completed: true } : {}) }
  },
}

require('node:readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, op, body } = JSON.parse(line)
  const w = world()
  if (w.asked) fs.appendFileSync(w.asked, op + (op === 'update' ? ` ${body.op}` : '') + '\n')
  try { say({ id, value: answers[op] ? await answers[op](body ?? {}, w) : null }) } catch (err) { say({ id, error: err.message }) }
}).on('close', () => process.exit(0))
