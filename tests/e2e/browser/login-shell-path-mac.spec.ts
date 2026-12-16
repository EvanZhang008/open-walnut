/**
 * On a Mac, with the account's real login shell: a runtime inside a server gets the PATH a process
 * manager of its own gets.
 *
 * The server asks the login shell off its thread while its process manager's runtime loads
 * (in-process-daemon.ts askBootPath, host-runtime-core.ts computeDaemonPathAsync); a program of its
 * own asks with a synchronous child. The unit tests compare the two with stand-in shells on Linux.
 * What only a Mac shows is checked here: its /bin/sh (bash 3.2) in front of the shell, zsh's
 * path_helper in /etc/zprofile, and a spawn pool busy with other starts, where an ask may give up
 * (null: the runtime asks the synchronous way) but must never answer another PATH.
 *
 * No page and no browser: the test runs login-shell-path-compare.ts with bun and reads its one
 * line. Nothing of the PATH's text is printed or kept, only counts and sources.
 *
 * Run it on the user's Mac from clouddev:
 *   walnut-dev mac-test --engine chromium tests/e2e/browser/login-shell-path-mac.spec.ts
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test, expect } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime'

const SCRIPT = fileURLToPath(new URL('./login-shell-path-compare.ts', import.meta.url))

interface Round { queued: number; answered: boolean; equal?: boolean; source?: string; entries?: number; firstDifferentEntry?: number | null; firstShellBeganMs: number | null; ms: number }
interface Seen { direct: string | null; wrapped: string | null }
interface Compared { platform: string; shell: string | null; sync: { source: string; entries: number; ms: number }; rounds: Round[]; shlvl: Seen | null; umask: Seen | null }

test.skip(process.platform !== 'darwin', 'the Mac\'s own /bin/sh and login shell start files')

test('a runtime inside a server gets the login shell PATH a process manager of its own gets', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const { stdout } = await promisify(execFile)(bunRuntime(), [SCRIPT], { timeout: 150_000, maxBuffer: 1024 * 1024 })
  const line = stdout.split('\n').find((l) => l.startsWith('LOGIN_SHELL_PATH '))
  expect(line, 'the compare script printed its line').toBeTruthy()
  const seen = JSON.parse(line!.slice('LOGIN_SHELL_PATH '.length)) as Compared
  fs.writeFileSync(testInfo.outputPath('login-shell-path.json'), `${JSON.stringify(seen, null, 2)}\n`)
  console.log(`LOGIN_SHELL_PATH ${JSON.stringify(seen)}`)

  // The account's login shell answered the synchronous ask: the comparison is of that answer.
  expect(seen.shell, 'a login shell this asks (zsh or bash)').toMatch(/^(zsh|bash)$/)
  expect(seen.sync.source).toBe('login-shell')
  // With the pool idle the ask is answered, and with the same PATH.
  const [idle, busy] = seen.rounds
  expect(idle).toMatchObject({ queued: 0, answered: true, equal: true, source: 'login-shell', entries: seen.sync.entries })
  // Behind a line of other starts: the same PATH, or no answer at all.
  expect(busy!.queued).toBe(40)
  if (busy!.answered) expect(busy).toMatchObject({ equal: true, source: 'login-shell', entries: seen.sync.entries })
  // The shell in front of the one asked changes neither what a start file reads of SHLVL nor the umask.
  expect(seen.shlvl!.direct).toMatch(/^\d+$/)
  expect(seen.shlvl!.wrapped).toBe(seen.shlvl!.direct)
  expect(seen.umask!.direct).toMatch(/^0?077$/)
  expect(seen.umask!.wrapped).toBe(seen.umask!.direct)
})
