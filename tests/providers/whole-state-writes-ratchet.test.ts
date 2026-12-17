/**
 * Ratchet: a file the next process manager reads back is never written where it stands.
 *
 * 2026-12-16: a detached plugin script's meta.json (host-script-detached.ts) was rewritten with
 * writeFile twice after the spawn, once with the wrapper's pid and once with its start time. A
 * writeFile truncates the file and then writes it. A process manager killed between the two left
 * meta.json empty; the next one, asked for the same script again, found the run's folder, could
 * read neither a result nor the meta, and answered EEXIST instead of the run
 * (tests/providers/host-exec-detach.test.ts "answers the same run when asked again after the
 * restart" was red now and then, and is red on that code once 3 s are put between the truncate and
 * the write).
 *
 * The class: the state of work that outlives a process manager (a host_exec run, a plugin script,
 * an ACP worker started to survive), which the next process manager reads back whenever this one
 * goes, a kill included. A member is a module of that work by its name (CLASS: a new one is a
 * member at once) or one read as the same kind (ALSO). In a member every write of a whole file
 * goes through detached-registry.ts writeWhole (a temp file beside it, then a rename): a reader
 * finds the last whole content or the new one. A write where the file stands fails here, unless
 * the member is listed in IN_PLACE with why what it leaves cut is read right. Appends are no
 * member of the class (the audit, a run's log: a reader of lines skips a cut last one).
 *
 * The scan (tests/helpers/whole-file-writes.ts) reads calls by name; what it cannot see is pinned
 * below: the one open whose flag is an argument (host-exec-line.ts openFd), and the two files a
 * shell writes (the wrapper's exit status, the rollback script's lines).
 *
 * What is NOT judged here: the other modules of the process manager (its session registry, hooks,
 * triggers, usage and the rest). They write state too; each needs its own reading before it joins.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { wholeFileWrites } from '../helpers/whole-file-writes.js'
import { STOP_SCRIPT } from '../../src/providers/detached-registry.js'
import { wrapperArgv } from '../../src/providers/detached-run.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8')

const CLASS = [/^src\/providers\/(?:host-exec-[\w-]+|host-script-[\w-]+|detached-[\w-]+)\.ts$/]
/** The same kind by its reading, not its name: the channel state of an ACP worker that outlives its process manager. */
const ALSO = ['src/providers/acp-survive.ts']
/** The one function that may write a temp file and rename it: every member's whole-file write is a call of it. */
const WRITER = { file: 'src/providers/detached-registry.ts', fn: 'writeWhole' }

/** Writes where the file stands that stay, with why a cut one is read right. The count only falls. */
const IN_PLACE: Record<string, { max: number; why: string }> = {
  'src/providers/acp-survive.ts': {
    max: 3,
    why: 'prepareSurviveFiles opens a new worker\'s out and err files with O_TRUNC (2): a fresh worker starts with empty files, the last worker\'s are not read back. '
      + 'The out file\'s read position, <sid>.acp-out.pos (1), is rewritten about once a second: a cut or empty one reads as 0 (readSavedPos), the out file is then read again from its start, '
      + 'and every line read twice is a no-op or a log line (acp-daemon.ts onWorkerLine: a journal notice at or below the journal\'s size at adoption, an answer nobody waits for). Left for its own change',
  },
}

function members(): string[] {
  const tracked = execFileSync('git', ['ls-files', '--', 'src/providers/'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f)))
  return tracked.filter((f) => CLASS.some((re) => re.test(f)) || ALSO.includes(f))
}

describe('ratchet: state the next process manager reads back is written whole', () => {
  it('the scan finds a whole-file write in every shape, and tells one renamed into place from one in place', () => {
    const src = [
      "import fs from 'node:fs'",
      "import fsp from 'node:fs/promises'",
      "import { writeFileSync as wf } from 'node:fs'",
      'export async function a(f: string) { await fs.promises.writeFile(f, "x", { mode: 0o600 }) }', // 4: in place
      'export function b(f: string) { fs.writeFileSync(f, "x") }', // 5
      'export function c(f: string) { wf(f, "x") }', // 6: a named import
      'export async function d(f: string) { await fsp.copyFile("src", f) }', // 7: the copy\'s target
      'export async function e(f: string) { await fsp.truncate(f, 0) }', // 8
      'export function g(f: string) { return fs.createWriteStream(f) }', // 9
      'export async function h(f: string) { return fs.promises.open(f, "w", 0o600) }', // 10
      'export function i(f: string) { return fs.openSync(f, fs.constants.O_WRONLY | fs.constants.O_TRUNC) }', // 11
      'export async function j(io: { fs: { writeFile(p: string, d: string): Promise<void> } }, f: string) { await io.fs.writeFile(f, "x") }', // 12: fs handed in
      'export async function k(f: string) { const tmp = `${f}.t`; await fs.promises.writeFile(tmp, "x"); await fs.promises.rename(tmp, f) }', // 13: temp, renamed
      'export function l(f: string) { const tmp = f + ".t"; fs.writeFileSync(tmp, "x"); fs.renameSync(tmp, f) }', // 14: temp, renamed
      // Not one: an append, an open to read or to append, a rename alone, a write of another file than the one renamed.
      'export async function m(f: string) { await fs.promises.appendFile(f, "x") }',
      'export async function n(f: string) { await fs.promises.writeFile(f, "x", { flag: "a" }) }',
      'export function o(f: string) { return fs.createWriteStream(f, { flags: "a" }) }',
      'export async function p(f: string) { return [await fs.promises.open(f, "r"), await fs.promises.open(f, "a", 0o600), fs.openSync(f, "ax")] }',
      'export async function q(f: string) { await fs.promises.rename(`${f}.t`, f) }',
      'export async function r(f: string, g2: string) { await fs.promises.writeFile(f, "x"); await fs.promises.rename(g2, f) }', // 20: in place (the rename is of another file)
      'export async function s(f: string) { await fs.promises.rename(f, `${f}.old`); await fs.promises.writeFile(f, "x") }', // 21: in place (renamed before, not after)
    ].join('\n')
    const hits = wholeFileWrites(src)
    expect(hits.map((h) => `${h.line}:${h.how}`)).toEqual([
      '4:in-place', '5:in-place', '6:in-place', '7:in-place', '8:in-place', '9:in-place', '10:in-place', '11:in-place', '12:in-place',
      '13:temp-renamed', '14:temp-renamed', '20:in-place', '21:in-place',
    ])
    expect(hits[0]).toMatchObject({ call: 'fs.promises.writeFile', target: 'f' })
    expect(hits[3]).toMatchObject({ call: 'fsp.copyFile', target: 'f' })
  })

  it('the class holds the modules it must', () => {
    const m = members()
    for (const f of ['src/providers/host-script-detached.ts', 'src/providers/host-exec-core.ts', 'src/providers/host-exec-adopt.ts', 'src/providers/host-exec-recall.ts', 'src/providers/detached-registry.ts', 'src/providers/detached-run.ts', ...ALSO]) expect(m).toContain(f)
  })

  it('no member writes a file where it stands, but the listed ones, and a count above what it holds is lowered', () => {
    const problems: string[] = []
    const seen = new Set<string>()
    for (const f of members()) {
      seen.add(f)
      const hits = wholeFileWrites(read(f), f).filter((h) => h.how === 'in-place').map((h) => `${h.line}: ${h.call}(${h.target})`)
      const max = IN_PLACE[f]?.max ?? 0
      if (hits.length > max) problems.push(`${f}: ${hits.length} write(s) of a file where it stands > ${max} (${hits.join('; ')}): the next process manager may read it empty or cut; write it with writeWhole (src/providers/detached-registry.ts)`)
      if (hits.length < max) problems.push(`${f}: ${hits.length} < ${max}: lower its count (the ratchet only tightens)`)
    }
    for (const [f, e] of Object.entries(IN_PLACE)) {
      if (!seen.has(f)) problems.push(`${f}: listed but gone or no longer a member: remove its entry`)
      if (e.why.trim().length < 40) problems.push(`${f}: a write in place needs its reason (what a cut file reads as)`)
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('one function writes the temp file and renames it: every member\'s whole-file write is a call of it', () => {
    const renamed = members().flatMap((f) => wholeFileWrites(read(f), f).filter((h) => h.how === 'temp-renamed').map((h) => `${f}: ${h.call}(${h.target})`))
    expect(renamed).toEqual([`${WRITER.file}: fs.promises.writeFile(tmp)`])
    const src = read(WRITER.file)
    const from = src.indexOf(`export function ${WRITER.fn}(`)
    expect(from).toBeGreaterThan(0)
    const body = src.slice(from, src.indexOf('\n}\n', from))
    // In its own turn per file, the temp beside the file, removed when the write failed.
    expect(body).toMatch(/return inTurn\(file, async \(\) => \{/)
    expect(body).toMatch(/const tmp = tempBeside\(file\)[\s\S]*await fs\.promises\.writeFile\(tmp, text[\s\S]*await fs\.promises\.rename\(tmp, file\)[\s\S]*catch[\s\S]*fs\.promises\.unlink\(tmp\)/)
  })

  it('what the scan cannot see is as it was read: the open whose flag is an argument, and the files a shell writes', () => {
    // host-exec-line.ts openFd takes its flag from its caller: every caller in the class gives a literal one that never truncates.
    const calls = members().flatMap((f) => [...read(f).matchAll(/\bopenFd\(([^)]*)\)/g)].filter((m) => !/^file: string/.test(m[1])).map((m) => `${f}: openFd(${m[1]})`))
    expect(calls).toEqual(['src/providers/host-exec-line.ts: openFd(logFile, \'ax\', 0o600)'])
    // The wrapper writes a run's exit status to a temp file and moves it into place (detached-run.ts).
    expect(wrapperArgv('/bin/true', [], '/x/run.exit').args[1]).toContain('printf \'%s\\n\' "$s" > "$x.t" && mv -f "$x.t" "$x"')
    // The rollback's stop script only appends (a note to a run's log, a line to the audit) and removes entries.
    // A `>` that would write a file anew: before a variable or a path (`>>` appends, `2>/dev/null` and `>&2` write none).
    const truncating = STOP_SCRIPT.split('\n').filter((l) => /(^|[^>&\d])>\s*(?:"?\$|\/)/.test(l))
    expect(truncating).toEqual([])
    expect('printf x > "$f"\nprintf x >"$f"\nprintf x > /tmp/f'.split('\n').filter((l) => /(^|[^>&\d])>\s*(?:"?\$|\/)/.test(l))).toHaveLength(3)
  })
})
