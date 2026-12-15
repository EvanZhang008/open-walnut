/**
 * The shells a hook test runs a Claude Code hook command through, started the way the CLI starts it.
 *
 * Claude Code runs a hook's `command` with spawn's `shell: true`, which off Windows is `/bin/sh -c`
 * (read in the CLI's own code, 2.1.322). That /bin/sh is dash, or bash or zsh started as `sh`
 * (some Linux distributions link /bin/sh to bash; macOS's /bin/sh runs /private/var/select/sh, bash by default,
 * zsh when set so), and a shell started as `sh` is in its POSIX mode: bash sets `posix`, zsh
 * emulates sh. Started as itself, zsh is no POSIX shell: a glob with no match is an error that ends
 * the whole script ("no matches found", 2026-12-15: every readback hook call under /bin/zsh failed on
 * a host with zsh, while no session's hook ever meets that). So each shell here runs through a link
 * named `sh` (asSh): its argv[0] is `sh` under every spawn API, execFile in Bun included, which drops
 * an `argv0` option.
 *
 * tests/providers/hook-shells.test.ts holds every hook test to this: no list of shells of its own,
 * and no hook shell started by its own path.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Every POSIX shell on this machine a /bin/sh can be. */
export const HOOK_SHELLS: readonly string[] = ['/bin/sh', '/bin/bash', '/bin/dash', '/usr/bin/dash', '/bin/zsh'].filter((s) => fs.existsSync(s))

let dir = ''
const links = new Map<string, string>()

/** A link named `sh` to `shell`, made once per process (removed when it exits): run it to start `shell` as /bin/sh would be. */
export function asSh(shell: string): string {
  const known = links.get(shell)
  if (known) return known
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-shells-'))
    const made = dir
    process.once('exit', () => { try { fs.rmSync(made, { recursive: true, force: true }) } catch { /* a temp folder */ } })
  }
  const sub = path.join(dir, String(links.size))
  fs.mkdirSync(sub)
  const link = path.join(sub, 'sh')
  fs.symlinkSync(shell, link)
  links.set(shell, link)
  return link
}
