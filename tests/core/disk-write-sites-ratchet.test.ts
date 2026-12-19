/**
 * Ratchet: a write to disk in server-reachable code is one the disk-write ledger names.
 *
 * Why (2026-12-19): the Mac's server wrote 47.3 GiB in a day by the kernel's count, and about a
 * third of a working hour's bytes were in no kind of file the ledger knew (`diskTop`'s kernel= well
 * above its all=, src/core/observability/disk-writes.ts). The ledger hears only the writes made
 * through its counted helpers (utils/fs.ts writeTextFile and the JSON writers on it, the append
 * helper beside it, the WAL checkpointer) and the few writers that call noteDiskWrite themselves;
 * every direct fs write elsewhere is a byte nobody can name when the day's alarm rings.
 *
 * The class, found from the source: a call that writes a file's bytes or forces them to the disk
 * (writeFile, appendFile, writeSync, writev, createWriteStream, copyFile, cp, fsync, fdatasync,
 * Bun.write, a FileHandle's or an fd's write; sync or async). A call is named when the ledger hears it: a `noteDiskWrite(` or `noteDiskAppend(`
 * (or a daemon factory's injected `noteWrite(` / `noteAppend(`) within NAMED_WITHIN lines after it.
 *
 * The count of unnamed calls per file only falls: it must equal disk-write-sites-baseline.json, so a
 * new one fails here (write through utils/fs.ts, or note the bytes with noteDiskWrite), and one
 * removed or named lowers the baseline in the same change.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = path.join(repoRoot, 'tests/core/disk-write-sites-baseline.json')
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, number>

/** Server-reachable code, a plugin's server code included (it runs in the server's process). */
const SCANNED = ['src/', ':(glob)plugin-store/*/src/**']
/** Lines after a write in which its noteDiskWrite counts as naming it. */
const NAMED_WITHIN = 12

const WRITE_CALL = /(?:^|[^\w.])(?:[\w$]+\.)*(?:appendFile|appendFileSync|writeFile|writeFileSync|writeSync|writev|writevSync|createWriteStream|copyFile|copyFileSync|cpSync|fsync|fsyncSync|fdatasync|fdatasyncSync)\s?\(|\bBun\.write\s?\(|\b(?:fs|fsp|fsPromises)\.(?:promises\.)?(?:cp|write)\s?\(|\b(?:fh|handle|fileHandle)\.write\s?\(/
const NOTED = /\bnote(?:DiskWrite|DiskAppend|Write|Append)\??\.?\(/
const COMMENT = /^\s*(?:\/\/|\*|\/\*)/

/** The unnamed write calls of one file's text: their line numbers (1-based). */
function unnamedWrites(text: string): number[] {
  const lines = text.split('\n')
  const out: number[] = []
  lines.forEach((line, i) => {
    if (COMMENT.test(line) || !WRITE_CALL.test(line)) return
    const after = lines.slice(i, i + 1 + NAMED_WITHIN).join('\n')
    if (!NOTED.test(after)) out.push(i + 1)
  })
  return out
}

function scannedFiles(): string[] {
  return execFileSync('git', ['ls-files', '--', ...SCANNED], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(?:ts|mts|js|mjs)$/.test(f) && !f.endsWith('.d.ts'))
}

/** The scanned files that name a write call at all (git grep, so only those are read whole). */
function candidateFiles(): string[] {
  let out = ''
  try {
    out = execFileSync('git', ['grep', '-lE', '(appendFile|writeFile|writeSync|writev|createWriteStream|copyFile|cpSync|fsync|fdatasync|Bun\\.write|\\.cp ?\\(|\\.write ?\\()', '--', ...SCANNED], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  } catch { /* git grep exits 1 on no matches */ }
  const scanned = new Set(scannedFiles())
  return out.split('\n').filter((f) => scanned.has(f))
}

function countsNow(): Record<string, number> {
  const now: Record<string, number> = {}
  for (const file of candidateFiles()) {
    let text: string
    try { text = fs.readFileSync(path.join(repoRoot, file), 'utf8') } catch { continue }
    const n = unnamedWrites(text).length
    if (n) now[file] = n
  }
  return now
}

describe('disk write sites ratchet', () => {
  it('finds the write calls of the class, and a noteDiskWrite after one names it', () => {
    expect(unnamedWrites("await fsp.appendFile(file, line)\n")).toEqual([1])
    expect(unnamedWrites("fs.writeFileSync(tmp, payload, { mode: 0o600 })\n")).toEqual([1])
    expect(unnamedWrites("await deps.fs.promises.appendFile(pathOf(name), line)\n")).toEqual([1])
    expect(unnamedWrites("const n = fs.writeSync(fd, data, at, len)\n")).toEqual([1])
    expect(unnamedWrites("try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }\n")).toEqual([1])
    expect(unnamedWrites("await Bun.write(file, bytes)\n")).toEqual([1])
    expect(unnamedWrites("await fs.promises.cp(a, b, { recursive: true })\n")).toEqual([1])
    expect(unnamedWrites("await file.writeFile(text, 'utf-8')\n")).toEqual([1])
    // A held file's own writes: a FileHandle, an fd.
    expect(unnamedWrites("const { bytesWritten } = await handle.write(bytes, at, n)\n")).toEqual([1])
    expect(unnamedWrites("await fh.write(buf)\nfs.write(fd, buf, cb)\nawait fsp.cp(a, b)\nfs.writevSync(fd, bufs)\n")).toEqual([1, 2, 3, 4])
    // Named: the ledger hears it.
    expect(unnamedWrites("await fsp.writeFile(tmp, payload)\nawait fsp.rename(tmp, file)\nnoteDiskWrite(file, payload.length)\n")).toEqual([])
    expect(unnamedWrites("fs.appendFileSync(file, text)\ndeps.noteWrite?.(file, text.length)\n")).toEqual([])
    // Not the class: comments, reads, a socket or stream's own write, a name that only ends like one.
    expect(unnamedWrites("// fs.writeFileSync(file) would block\n * await fsp.appendFile(x)\n")).toEqual([])
    expect(unnamedWrites("await fsp.readFile(file)\nres.write(chunk)\nsocket.write(line)\nprocess.stderr.write(line)\n")).toEqual([])
    expect(unnamedWrites("rewriteFile(x)\nmyWriteFileLike(x)\n")).toEqual([])
  })

  it('every scanned place reaches files (a pathspec that matches nothing would pass everything)', () => {
    const files = scannedFiles()
    expect(files.some((f) => f.startsWith('src/'))).toBe(true)
    expect(files.some((f) => f.startsWith('plugin-store/'))).toBe(true)
  })

  it('the count of unnamed write calls per file only falls: it equals the baseline', () => {
    const now = countsNow()
    if (process.env.UPDATE_DISK_WRITE_BASELINE === '1') {
      fs.writeFileSync(BASELINE, `${JSON.stringify(Object.fromEntries(Object.entries(now).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`)
      return
    }
    const grew = Object.entries(now).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}: ${n} (baseline ${baseline[f] ?? 0})`)
    expect(grew, 'a new disk write the ledger cannot name: write through src/utils/fs.ts (writeTextFile, writeJsonFile) or note its bytes with noteDiskWrite / noteDiskAppend (src/core/observability/disk-writes.ts)').toEqual([])
    const fell = Object.entries(baseline).filter(([f, n]) => (now[f] ?? 0) < n).map(([f, n]) => `${f}: ${now[f] ?? 0} (baseline ${n})`)
    expect(fell, `fewer unnamed writes than the baseline: lower ${path.relative(repoRoot, BASELINE)} to these (UPDATE_DISK_WRITE_BASELINE=1 rewrites it)`).toEqual([])
  })
})
