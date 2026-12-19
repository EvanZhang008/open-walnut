/**
 * Ratchet: every temporary folder Walnut's own code makes is either known to stay small, or its
 * writer reserves its room under the disk floor first (src/core/disk-reserve.ts).
 *
 * Why (2026-12-19 on the maintainer's Mac): free space fell by 4 to 12 GB in 17 stretches of about
 * 40 minutes in one day, and the stretches ended as temporary writers ended: a restore drill that
 * restored a 12.9 GB backup into a temporary folder with only its own room check, test servers on
 * copies of the data dir that knew nothing of each other or of the drill. A writer that makes a
 * folder of gigabytes without the reserve is how that comes back.
 *
 * Each `mkdtemp` / `mkdtempSync` call in src/ is judged: a file that reserves (it calls
 * reserveDisk or a writer's own reserve that does, as web-ephemeral.ts calls reserveEphemeralDisk)
 * passes; any other file must be listed in SMALL with how many calls and why its folder stays
 * small. A new call fails until it reserves or is listed with a reason; a listed file that no
 * longer makes one fails too, so the list stays true.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** Files whose temporary folders stay small: call count, and why. */
const SMALL: Record<string, { calls: number; why: string }> = {
  'src/binary/selftest.ts': { calls: 1, why: "the compiled file's self-test: a few small files" },
  'src/core/cloud-setup/providers/aws.ts': { calls: 1, why: "one outputs.json of a stack deploy" },
  'src/core/cloud-setup/providers/cli-exec.ts': { calls: 1, why: 'one secret file handed to a cloud CLI' },
  'src/core/companion-build/box-smoke.ts': { calls: 1, why: 'a smoke boot on an empty data home: its logs and a fresh, empty store' },
  'src/core/history-remote/store.ts': { calls: 1, why: 'a probe file of a remote history store' },
  'src/core/host-server/host-file.ts': { calls: 3, why: "one Walnut server file (about 150 MB) at a time, its version check and its download" },
  'src/core/store-format-probe.ts': { calls: 1, why: 'another build asked which formats it reads, in an empty home; it opens nothing' },
  'src/core/stt/mic-record.ts': { calls: 1, why: 'one dictation clip' },
  'src/core/time-tracking/screentime-reader.ts': { calls: 1, why: 'a copy of the Screen Time database (tens of MB)' },
  'src/integrations/git-bundle-client.ts': { calls: 1, why: "an incremental git bundle of the data repo's new commits, sent in chunks" },
  'src/lib/cli-private-tmp.ts': { calls: 1, why: "a CLI child's private TMPDIR; what the child writes there is the child's" },
  'src/logging/terminal-sink.ts': { calls: 1, why: "a terminal writer's socket and pid files" },
  'src/providers/acp-transcript-guard.ts': { calls: 1, why: 'a guard file of an ACP transcript' },
  'src/providers/claude-install-core.ts': { calls: 1, why: 'one CLI binary being installed (about 200 MB)' },
  'src/providers/daemon-boot-proof.ts': { calls: 1, why: "a boot proof of a Walnut server file on an empty root" },
  'src/providers/daemon-service-update.ts': { calls: 1, why: 'one Walnut server file (about 150 MB) being installed' },
  'src/providers/dtach-build-core.ts': { calls: 1, why: 'a build of the small dtach program' },
  'src/providers/git-commit-core.ts': { calls: 1, why: "a commit's temporary index" },
  'src/providers/local-daemon-service.ts': { calls: 1, why: 'one Walnut server file staged for the service' },
  'src/providers/session-shell.ts': { calls: 1, why: "a session shell's scratch files" },
  'src/providers/stream-lane.ts': { calls: 1, why: 'a stream socket' },
  'src/web/terminal/dtach-provision.ts': { calls: 1, why: 'a build of the small dtach program' },
}

/** A file that reserves before it writes: it calls the floor's reserve, directly or through its writer's own. */
const RESERVES = /\breserve(Disk|EphemeralDisk)\s*\(/
/** The files that reserve, with how many temporary folders each makes: a new folder there is judged too. */
const RESERVING: Record<string, number> = {
  'src/core/backup/restore-drill.ts': 1,
  'src/commands/web-ephemeral.ts': 1,
}

const CALL = /\bmkdtemp(Sync)?\s*\(/g

/** The code of a line, or '' for a comment line. */
function code(line: string): string {
  if (/^\s*(\/\/|\*|\/\*)/.test(line)) return ''
  return line.replace(/\/\/.*$/, '')
}

/** mkdtemp calls in a file's code (a type's method signature `mkdtemp(prefix: string)` is not a call). */
export function mkdtempCalls(text: string): number {
  let n = 0
  for (const line of text.split('\n')) {
    const c = code(line)
    for (const m of c.matchAll(CALL)) {
      const after = c.slice(m.index! + m[0].length)
      if (/^\s*[A-Za-z_$][\w$]*\s*:\s*[A-Za-z]/.test(after)) continue
      n++
    }
  }
  return n
}

const files = execFileSync('git', ['ls-files', 'src'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((f) => /\.(ts|tsx|mts|js|mjs)$/.test(f) && !/\.test\./.test(f))

describe('every temporary folder of Walnut is small or reserves its room under the disk floor', () => {
  it('the matcher counts calls, and leaves comments and a type signature alone', () => {
    expect(mkdtempCalls("const d = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'))")).toBe(1)
    expect(mkdtempCalls("const d = await fsp.mkdtemp(p); const e = await fsp.mkdtemp(q)")).toBe(2)
    expect(mkdtempCalls(' * the store at a mkdtemp dir. mkdtemp(prefix) here is prose')).toBe(0)
    expect(mkdtempCalls('// fs.mkdtemp(x)')).toBe(0)
    expect(mkdtempCalls('    mkdtemp(prefix: string): Promise<string>')).toBe(0)
  })

  it('a new temporary folder reserves, or is listed with why it stays small', () => {
    const bad: string[] = []
    const seen = new Set<string>()
    for (const f of files) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      const n = mkdtempCalls(text)
      if (n === 0) continue
      if (RESERVES.test(text)) {
        if (RESERVING[f] === undefined) bad.push(`${f}: reserves under the disk floor and makes ${n} temporary folder(s): list it in RESERVING with that count`)
        else if (n !== RESERVING[f]) bad.push(`${f}: makes ${n} temporary folders, RESERVING lists ${RESERVING[f]}: the new one reserves its own room, or the count is updated`)
        continue
      }
      seen.add(f)
      const known = SMALL[f]
      if (!known) bad.push(`${f}: makes ${n} temporary folder(s) and reserves no room under the disk floor (src/core/disk-reserve.ts reserveDisk); a writer that may write gigabytes reserves first, one that stays small is listed in SMALL with why`)
      else if (n > known.calls) bad.push(`${f}: makes ${n} temporary folders, SMALL lists ${known.calls}: reserve for the new one, or list it with why it stays small`)
    }
    for (const f of Object.keys(SMALL)) if (!seen.has(f)) bad.push(`${f}: listed in SMALL but makes no temporary folder now (or reserves): remove it from the list`)
    expect(bad).toEqual([])
  })

  it('the known heavy writers reserve: the restore drill and the test server on a copy of the data', () => {
    for (const f of Object.keys(RESERVING)) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      expect(mkdtempCalls(text), f).toBeGreaterThan(0)
      expect(RESERVES.test(text), `${f} reserves its room`).toBe(true)
    }
  })
})
