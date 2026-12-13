/**
 * The Claude CLI a daemon runs for a session whose agent also runs commands, as its Bash tool does
 * (tests/helpers/live-step-session.ts): the live mock CLI (live-daemon.ts LIVE_MOCK_CLI: stream-json
 * in and out, a user line answered "The message reached the CLI." as one turn that opens with its
 * init, the same inbox, control and exit files), and beside it a folder of steps.
 *
 * A step is a file `<sid>.steps/<name>.json` holding `{ argv }`, written by the test. This process
 * starts it as its own child, with the environment and the folder its daemon gave it (the session's
 * PATH, WALNUT_SESSION_ID, WALNUT_AGENT_SOCKET), so the daemon sees the command inside the session.
 * It leaves `<name>.started` (the child's pid and the session variables it runs with), `<name>.out`
 * (stdout and stderr, as they come) and `<name>.exit` (`{ code, signal }`, or `{ error }` when it
 * could not start).
 *
 * argv: <sid> <inbox file>.
 */
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const sid = process.argv[2]
const inbox = process.argv[3]
const stepsDir = inbox.replace('.inbox.jsonl', '.steps')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')

// Nothing at boot: as the real CLI, it prints its init with each line it takes (the guard
// tests/replica/stand-in-cli-init.test.ts starts it idle and gives it two lines).

let buf = ''
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8')
  let nl
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'control_request') {
      fs.appendFileSync(inbox.replace('.inbox.jsonl', '.ctrl.jsonl'), JSON.stringify(msg) + '\n')
      const echo = msg.request && msg.request.subtype === 'set_permission_mode' ? { response: { mode: msg.request.mode } } : {}
      out({ type: 'control_response', response: Object.assign({ subtype: 'success', request_id: msg.request_id }, echo) })
      continue
    }
    if (msg.type !== 'user') continue
    fs.appendFileSync(inbox, JSON.stringify({ content: msg.message && msg.message.content }) + '\n')
    const text = 'The message reached the CLI.'
    // One turn in the real CLI's order: running, its init, the answer, the result, idle.
    out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
    out({ type: 'system', subtype: 'init', session_id: sid })
    out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid })
    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  }
})

/** The steps this process started: its own children, still running. */
const running = new Map()
const seen = new Set()

function startStep(name) {
  const file = (ext) => path.join(stepsDir, name + ext)
  let argv
  try { argv = JSON.parse(fs.readFileSync(file('.json'), 'utf8')).argv } catch (err) {
    fs.writeFileSync(file('.exit'), JSON.stringify({ error: 'unreadable step: ' + String(err) }) + '\n')
    return
  }
  const log = fs.openSync(file('.out'), 'a')
  let child
  try {
    child = spawn(argv[0], argv.slice(1), { env: process.env, cwd: process.cwd(), stdio: ['ignore', log, log] })
  } finally { fs.closeSync(log) }
  const env = {}
  for (const k of ['PATH', 'WALNUT_SESSION_ID', 'WALNUT_AGENT_SOCKET', 'OPEN_WALNUT_API_URL', 'XDG_STATE_HOME']) if (process.env[k] !== undefined) env[k] = process.env[k]
  fs.writeFileSync(file('.started'), JSON.stringify({ pid: child.pid ?? null, at: Date.now(), env }) + '\n')
  running.set(name, child)
  const end = (rec) => {
    if (!running.delete(name)) return
    fs.writeFileSync(file('.exit.tmp'), JSON.stringify(Object.assign({ at: Date.now() }, rec)) + '\n')
    fs.renameSync(file('.exit.tmp'), file('.exit'))
  }
  child.once('error', (err) => end({ error: String(err) }))
  child.once('exit', (code, signal) => end({ code, signal }))
}

setInterval(() => {
  let names = []
  try { names = fs.readdirSync(stepsDir) } catch { return }
  for (const n of names.sort()) {
    if (!n.endsWith('.json')) continue
    const name = n.slice(0, -'.json'.length)
    if (seen.has(name)) continue
    seen.add(name)
    startStep(name)
  }
}, 200)

// Every way it ends leaves a line with its pid, as the live mock does (the cleanup fails on one
// that ended without it). A step still running is this process's own child: it is asked to stop.
const done = (why) => {
  for (const child of running.values()) { try { child.kill('SIGTERM') } catch { /* gone */ } }
  try { fs.appendFileSync(inbox.replace('.inbox.jsonl', '.exit'), process.pid + ' ' + why + '\n') } catch { /* the folder went */ }
  process.exit(0)
}
process.on('SIGINT', () => done('SIGINT'))
process.on('SIGTERM', () => done('SIGTERM'))
process.stdin.on('end', () => done('stdin-end'))
const parent = process.ppid
setInterval(() => { if (process.ppid !== parent) done('parent-gone') }, 2_000)
