/**
 * Loaded first by every bun process of a leader-switch rehearsal's machine B, on the Mac and on the fake Mac (BUN_OPTIONS=--preload,
 * mac-dial.ts agentEnvFor). It records each try at what the Mac's sandbox refuses (mac-sandbox.ts: the account's own data folders, the
 * programs that ask, change or play something, every connection off this computer) with the code's own stack, one JSON line each in
 * $WALNUT_REHEARSAL_TRAP. The sandbox's log names a pid and no line of code (run 3c7e5e: 20 denials, no origin), and on the fake Mac
 * nothing refused these at all. It changes no answer and refuses nothing. The run is judged on the file: run-trap.ts trapVerdict.
 *
 * Plain CommonJS and node's own modules only: it runs before anything else, in the compiled daemon too.
 */
'use strict'
const out = process.env.WALNUT_REHEARSAL_TRAP
if (out && !globalThis.__walnutRunTrap) {
  globalThis.__walnutRunTrap = true
  const fs = require('node:fs')
  const path = require('node:path')
  const root = path.dirname(path.dirname(out))
  const { folders, programs } = JSON.parse(process.env.WALNUT_REHEARSAL_TRAP_RULES || '{"folders":[],"programs":[]}')
  const append = fs.appendFileSync.bind(fs)
  const note = (op, target) => {
    try {
      const at = new Error().stack.split('\n').slice(1).map((l) => l.trim()).filter((l) => !l.includes('run-trap.cjs')).slice(0, 12)
      append(out, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, op, target: String(target).slice(0, 300), argv: process.argv.slice(0, 6).map((a) => a.slice(0, 160)), stack: at })}\n`, { mode: 0o600 })
    } catch { /* a trap that cannot write never breaks the run; the run's judge wants the file */ }
  }
  // One line a process (and one a thread): the judge knows from it that the trap was there.
  note(require('node:worker_threads').isMainThread ? 'start' : 'thread', process.execPath)
  const inside = (p, d) => p === d || p.startsWith(`${d}/`)
  const plain = (p) => path.resolve(p).replace(/^\/private\/tmp(?=\/|$)/, '/tmp')
  const own = plain(root)
  const pathOf = (p) => (p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : typeof p === 'string' ? p : null)
  const file = (op, p) => {
    const v = pathOf(p)
    if (v === null) return
    const abs = plain(v)
    if (!inside(abs, own) && folders.some((d) => inside(abs, d))) note(op, abs)
  }
  // A write anywhere outside the root (the sandbox lets a process write there only in the system's own temp folder and /dev).
  const write = (p) => {
    const v = pathOf(p)
    if (v === null) return
    const abs = plain(v)
    if (!inside(abs, own) && !/^\/(dev|proc|var\/folders)\//.test(abs)) note('write', abs)
  }
  const wrap = (o, name, see) => {
    const real = o && o[name]
    if (typeof real !== 'function') return
    const w = function (...a) { try { see(a) } catch { /* the call goes on */ } return Reflect.apply(real, this, a) }
    Object.defineProperties(w, Object.getOwnPropertyDescriptors(real))
    if (real.prototype) w.prototype = real.prototype
    try { o[name] = w } catch { /* read only: not seen here */ }
  }
  const both = (names, see) => { for (const n of names) { wrap(fs, `${n}Sync`, see); wrap(fs, n, see); wrap(fs.promises, n, see) } }
  both(['readFile', 'readdir', 'opendir'], (a) => file('read', a[0]))
  both(['open'], (a) => { const w = typeof a[1] === 'number' ? (a[1] & 3) !== 0 : /[wa+]/.test(String(a[1] || 'r')); if (w) write(a[0]); else file('read', a[0]) })
  both(['cp', 'copyFile'], (a) => { file('read', a[0]); write(a[1]) })
  // Only looks at a path: the sandbox refuses a file's metadata there too (file-read*), and a resolve opens it.
  both(['access', 'stat', 'lstat', 'realpath', 'readlink', 'exists', 'statfs'], (a) => file('look', a[0]))
  for (const n of ['realpathSync', 'realpath']) wrap(fs[n], 'native', (a) => file('look', a[0]))
  both(['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'truncate', 'chmod', 'utimes'], (a) => write(a[0]))
  both(['rename'], (a) => { write(a[0]); write(a[1]) })
  both(['symlink', 'link'], (a) => write(a[1]))
  for (const n of ['createReadStream', 'watch', 'watchFile']) wrap(fs, n, (a) => file('read', a[0]))
  wrap(fs, 'createWriteStream', (a) => write(a[0]))
  if (globalThis.Bun) {
    wrap(globalThis.Bun, 'file', (a) => file('look', a[0]))
    wrap(globalThis.Bun, 'write', (a) => write(typeof a[0] === 'string' || a[0] instanceof URL ? a[0] : a[0] && a[0].name))
  }
  // A thread of bun starts without BUN_OPTIONS' preload (src/providers/pw-silence-core.ts): each one made here gets this file first. The
  // server starts most of its programs on one (src/lib/spawn-off-thread.ts).
  const threads = require('node:worker_threads')
  const trapped = (Native) => (typeof Native !== 'function' ? Native : class extends Native {
    constructor(u, o) { const p = (o && o.preload) || []; super(u, { ...o, preload: [__filename, ...[].concat(p)] }) }
  })
  try { if (typeof globalThis.Worker === 'function') globalThis.Worker = trapped(globalThis.Worker); threads.Worker = trapped(threads.Worker) } catch { /* its threads are not seen */ }

  // A program started with an environment made afresh, without this trap: nothing below it is seen.
  const unwatched = (c, args) => { const o = [...args].reverse().find((x) => x && typeof x === 'object' && !Array.isArray(x) && x.env); if (o && !o.env.WALNUT_REHEARSAL_TRAP) note('unwatched', `${String(c).slice(0, 120)} HOME=${o.env.HOME || '(none)'}`) }
  const program = (c) => { const b = path.basename(String(c).trim().split(/\s+/)[0] || ''); if (programs.includes(b)) note('run', c) }
  // A shell's text: a refused program where a command starts.
  const inShell = new RegExp(`(?:^|[\\n;&|({]|\\b(?:exec|then|do|else)\\s)\\s*(?:/usr/s?bin/|/bin/)?(?:${programs.join('|')})(?=\\s|$)`)
  const shell = (c, args) => { const t = /^(ba|z|da)?sh$/.test(path.basename(String(c))) && Array.isArray(args) ? args[args.findIndex((x) => /^-[a-z]*c$/.test(x)) + 1] : null; if (typeof t === 'string' && inShell.test(t)) note('run', `sh -c ${t}`) }
  const cp = require('node:child_process')
  for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) wrap(cp, n, (a) => { program(a[0]); shell(a[0], a[1]); unwatched(`${a[0]} ${Array.isArray(a[1]) ? a[1].slice(0, 3).join(' ') : ''}`, a.slice(1)) })
  for (const n of ['exec', 'execSync']) wrap(cp, n, (a) => { shell('sh', ['-c', String(a[0])]); unwatched(a[0], a.slice(1)) })
  for (const n of ['spawn', 'spawnSync']) wrap(globalThis.Bun, n, (a) => { const cmd = Array.isArray(a[0]) ? a[0] : a[0] && a[0].cmd || []; program(cmd[0] || ''); shell(cmd[0] || '', cmd.slice(1)); unwatched(cmd.slice(0, 4).join(' '), a) })

  const local = (h) => !h || /^(localhost|127(\.\d+){3}|\[?::1\]?|\[?::ffff:127(\.\d+){3}\]?|0\.0\.0\.0)$/i.test(h)
  const url = (op, u) => { const x = new URL(typeof u === 'string' || u instanceof URL ? String(u) : u.url); if (/^(https?|wss?):$/.test(x.protocol) && !local(x.hostname)) note(op, x.origin) }
  wrap(globalThis, 'fetch', (a) => url('connect', a[0]))
  const net = require('node:net')
  wrap(net.Socket.prototype, 'connect', (a) => {
    let o = Array.isArray(a[0]) ? a[0][0] : a[0]
    if (typeof o === 'number') o = { port: o, host: a[1] }
    if (o && typeof o === 'object' && !o.path && !local(o.host || o.hostname)) note('connect', `${o.host || o.hostname}:${o.port}`)
  })
  wrap(globalThis.Bun, 'connect', (a) => { const o = a[0] || {}; if (!o.unix && !local(o.hostname)) note('connect', `${o.hostname}:${o.port}`) })
  const WS = globalThis.WebSocket
  if (typeof WS === 'function') globalThis.WebSocket = class WebSocket extends WS { constructor(u, ...r) { try { url('connect', u) } catch { /* the call goes on */ } super(u, ...r) } }
}
