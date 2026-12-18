/**
 * A slow disk under one database's WAL, for a child process (tests/fixtures/walslow/walslow.c): the
 * shim built once per call into a temp dir with the system C compiler, and the env that preloads it.
 * Linux only (LD_PRELOAD of a shared object; the macOS loader ignores it for a hardened binary).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/walslow/walslow.c')

/** The C compilers tried, in order: the first one found builds the shim. */
const COMPILERS = ['cc', 'gcc', 'clang']

/** The shim built into `dir`; throws, naming each compiler tried, when none builds it. */
export function buildWalslow(dir: string): string {
  const out = path.join(dir, 'walslow.so')
  const tried: string[] = []
  for (const cc of COMPILERS) {
    try {
      execFileSync(cc, ['-shared', '-fPIC', '-O2', '-o', out, SOURCE, '-ldl'], { stdio: 'pipe' })
      return out
    } catch (err) {
      tried.push(`${cc}: ${String((err as { stderr?: Buffer }).stderr ?? (err as Error).message).trim().split('\n')[0]}`)
    }
  }
  throw new Error(`walslow: no C compiler built ${SOURCE} (${tried.join('; ')})`)
}

export interface Walslow {
  /** The env to add to the child's: the preload, the file it slows, the switch and the log. */
  env: Record<string, string>
  /** The switch's file: while it exists, each write to the WAL sleeps. */
  flag: string
  /** One byte per slowed write the child's main thread made. */
  log: string
}

/** The env that slows `walFile` (a full path) by `ms` per write while `flag` exists. */
export function walslowEnv(so: string, walFile: string, dir: string, ms: number): Walslow {
  const flag = path.join(dir, 'walslow-on')
  const log = path.join(dir, 'walslow-main.log')
  fs.rmSync(flag, { force: true })
  return { flag, log, env: { LD_PRELOAD: so, WALSLOW_FILE: walFile, WALSLOW_FLAG: flag, WALSLOW_LOG: log, WALSLOW_MS: String(ms) } }
}
