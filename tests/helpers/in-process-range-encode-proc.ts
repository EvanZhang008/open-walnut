/**
 * Child process of tests/core/in-process-range-no-encode.test.ts: with this machine's process
 * manager running inside this process (WALNUT_IN_PROCESS_DAEMON=1), the server's reads of a
 * transcript's byte ranges (DaemonFileReader('__local__') readRangeBytes, and the chunked
 * readFileRangeBuffer) and counts the base64 encodes and decodes of range-sized data while they run.
 * Prints one JSON line: { inProcess, same, base64Encoded, base64Decoded, bytes }.
 *
 * The parent sets HOME, OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR to an empty temp root before this
 * process starts (src/constants.ts reads them at import) and removes it after.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = process.env.HOME!
if (!home || os.homedir() !== home || !process.env.WALNUT_DAEMON_DIR?.startsWith(home)) throw new Error('run me with HOME and WALNUT_DAEMON_DIR set to a temp root')

const { DaemonFileReader } = await import('../../src/core/daemon-file-reader.ts')
const { inProcessDaemonRunning, stopInProcessDaemon } = await import('../../src/providers/in-process-daemon.ts')
const { disconnectAllDaemons } = await import('../../src/providers/daemon-connection.ts')

// A transcript of about 4 MB, text past Latin-1 included.
const rel = path.join('.claude', 'projects', '-work', 'sess-range.jsonl')
const file = path.join(home, rel)
fs.mkdirSync(path.dirname(file), { recursive: true })
const lines: string[] = []
for (let i = 0; i < 3000; i++) lines.push(JSON.stringify({ type: 'assistant', n: i, text: `line ${i} \u4e2d\u6587 `.repeat(80) }))
fs.writeFileSync(file, lines.join('\n') + '\n')
const want = fs.readFileSync(file)

const reader = new DaemonFileReader('__local__')
const remote = `~/${rel.split(path.sep).join('/')}`
// The link starts the process manager in this process; the reads below run with it up.
await reader.stat(remote)

// The base64 encodes and decodes of range-sized data (64 KB and up) while a read under test runs:
// a runtime's own small base64 (tokens, hello, ids) is neither, so it never counts here.
const RANGE_SIZED = 64 * 1024
let counting = false
let encoded = 0
let decoded = 0
const realToString = Buffer.prototype.toString
Buffer.prototype.toString = function (this: Buffer, encoding?: BufferEncoding, ...rest: number[]) {
  if (counting && (encoding === 'base64' || encoding === 'base64url') && this.length >= RANGE_SIZED) encoded += this.length
  return (realToString as (...a: unknown[]) => string).call(this, encoding, ...rest)
} as typeof Buffer.prototype.toString
const realFrom = Buffer.from
Buffer.from = function (value: unknown, enc?: unknown, ...rest: unknown[]) {
  if (counting && typeof value === 'string' && (enc === 'base64' || enc === 'base64url') && value.length >= RANGE_SIZED) decoded += value.length
  return (realFrom as (...a: unknown[]) => Buffer).call(Buffer, value, enc, ...rest)
} as typeof Buffer.from
async function counted<T>(read: () => Promise<T>): Promise<T> {
  counting = true
  try { return await read() } finally { counting = false }
}

const parts: Buffer[] = []
for (let at = 0; ;) {
  const got = await counted(() => reader.readRangeBytes(remote, at, 1024 * 1024))
  if (!got) throw new Error('the range read found no file')
  parts.push(Buffer.from(got.buf))
  at += got.buf.length
  if (got.eof || got.buf.length === 0) break
}
const whole = await counted(() => reader.readFileRangeBuffer(remote, 0))
Buffer.prototype.toString = realToString
Buffer.from = realFrom

const same = Buffer.concat(parts).equals(want) && !!whole && whole.buf.equals(want)
const inProcess = inProcessDaemonRunning()
disconnectAllDaemons()
await stopInProcessDaemon('test done').catch(() => null)
process.stdout.write(`${JSON.stringify({ inProcess, same, base64Encoded: encoded, base64Decoded: decoded, bytes: want.length })}\n`)
process.exit(0)
