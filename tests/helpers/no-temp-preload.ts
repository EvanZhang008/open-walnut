/**
 * The source of a `bun --preload` file under which a real process finds a temp dir that takes no
 * write: every write under /tmp fails with EACCES (what a read-only /tmp, or another user's, answers)
 * and is listed in $NO_TEMP_DENIED; only $NO_TEMP_KEEP, the test's own root, stays writable. Reads of
 * /tmp/open-walnut* answer ENOENT, so a real Walnut on this machine is neither seen nor touched.
 *
 * CommonJS, so the wrapped functions are in place before any ES import of node:fs binds them
 * (tests/e2e/replica-boot-e2e.test.ts says why). Only file calls and unix sockets of the process
 * itself are covered: a child that is not bun, and a write inside sqlite, are not.
 *
 * /etc/passwd reads as one account whose home is $HOME, or $NO_TEMP_HOME for a start without one (Linux): Walnut refuses to run its process
 * manager for a HOME that is not the account's own (src/lib/account.ts), and here the test's is.
 */
export const NO_TEMP_PRELOAD = `
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const KEEP = process.env.NO_TEMP_KEEP, DENIED = process.env.NO_TEMP_DENIED
const append = fs.appendFileSync.bind(fs)
const text = (p) => typeof p === 'string' ? p : p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : ''
const at = (p) => { const t = text(p); return t ? path.resolve(t).replace(/^\\/private(?=\\/tmp(\\/|$))/, '') : '' }
const inTemp = (p) => { const t = at(p); return (t === '/tmp' || t.startsWith('/tmp/')) && t !== KEEP && !t.startsWith(KEEP + '/') }
const shared = (p) => /^\\/tmp\\/open-walnut/.test(at(p)) && inTemp(p)
const fail = (code, call, p) => Object.assign(new Error(code + ': refused by the test, ' + call + " '" + text(p) + "'"), { code, errno: code === 'EACCES' ? -13 : -2, syscall: call, path: text(p) })
const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT
const opensToWrite = (f) => typeof f === 'number' ? (f & WRITE_FLAGS) !== 0 : typeof f === 'string' && /[wa+]/.test(f)
const WRITERS = ['mkdir', 'mkdtemp', 'writeFile', 'appendFile', 'createWriteStream', 'unlink', 'rm', 'rmdir', 'truncate', 'chmod', 'utimes']
const READERS = ['open', 'access', 'stat', 'lstat', 'readFile', 'readdir', 'opendir', 'readlink', 'realpath', 'createReadStream']
const PAIRS = ['rename', 'copyFile', 'symlink', 'link', 'cp']
/** The error this call gets, or null. */
const verdict = (name, a) => {
  const call = name.replace(/Sync$/, '')
  const targets = call === 'rename' ? [a[0], a[1]] : PAIRS.includes(call) ? [a[1]] : [a[0]]
  const write = PAIRS.includes(call) || WRITERS.includes(call) || (call === 'open' && opensToWrite(a[1]))
    || (call === 'access' && typeof a[1] === 'number' && (a[1] & fs.constants.W_OK) !== 0)
  const bad = write ? targets.find(inTemp) : undefined
  if (bad !== undefined) { append(DENIED, call + ' ' + text(bad) + '\\n'); return fail('EACCES', call, bad) }
  return shared(a[0]) ? fail('ENOENT', call, a[0]) : null
}
// Every own property of the original (util.promisify.custom included) rides along.
const keep = (w, orig) => {
  for (const k of Reflect.ownKeys(orig)) {
    if (['length', 'name', 'prototype', 'arguments', 'caller'].includes(k)) continue
    try { Object.defineProperty(w, k, Object.getOwnPropertyDescriptor(orig, k)) } catch {}
  }
  return w
}
const wrap = (obj, name, how) => {
  const orig = obj[name]
  if (typeof orig !== 'function') return
  obj[name] = keep(function (...a) {
    const err = verdict(name, a)
    if (!err) return orig.apply(this, a)
    if (how === 'promise') return Promise.reject(err)
    const cb = how === 'callback' && a[a.length - 1]
    if (typeof cb === 'function') { process.nextTick(cb, err); return }
    // statSync(p, { throwIfNoEntry: false }) answers undefined for a path that is not there.
    if (err.code === 'ENOENT' && a[1] && a[1].throwIfNoEntry === false) return undefined
    throw err
  }, orig)
}
const existsSync = fs.existsSync
fs.existsSync = (p) => !shared(p) && existsSync(p)
for (const n of [...WRITERS, ...READERS, ...PAIRS]) {
  wrap(fs, n, 'callback'); wrap(fs, n + 'Sync', 'sync'); wrap(fs.promises, n, 'promise')
  if (fsp !== fs.promises) wrap(fsp, n, 'promise')
}
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...a) {
  const p = typeof a[0] === 'string' ? a[0] : a[0] && typeof a[0] === 'object' ? a[0].path : undefined
  if (!p || !inTemp(p)) return listen.apply(this, a)
  append(DENIED, 'listen ' + p + '\\n')
  process.nextTick(() => this.emit('error', fail('EACCES', 'listen', p)))
  return this
}
const PASSWD = ['me', 'x', process.getuid(), process.getgid(), '', process.env.NO_TEMP_HOME || process.env.HOME, '/bin/sh'].join(':') + '\\n'
const readFileSync = fs.readFileSync, readFile = fs.promises.readFile
fs.readFileSync = keep((p, ...a) => p === '/etc/passwd' ? PASSWD : readFileSync(p, ...a), readFileSync)
fs.promises.readFile = keep((p, ...a) => p === '/etc/passwd' ? Promise.resolve(PASSWD) : readFile(p, ...a), readFile)
append(DENIED, 'loaded\\n')
`
