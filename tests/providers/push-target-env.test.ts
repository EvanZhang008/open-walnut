/**
 * Walnut puts no variable in a session's environment that can send a push elsewhere.
 *
 * An agent guard that judges a push by the repository it reaches cannot judge it when one of these
 * is set: git takes its repository, its settings or its transport from them, not from the command.
 * So it refuses the push, and nothing the session types gets it through. 2026-12-23: Walnut gave
 * every child a git hook in GIT_CONFIG_PARAMETERS (checkout-share.ts), and every push of every
 * session that carried it was refused. The hook now rides the one command that needs it.
 *
 * Here: every line of the source that names one is listed with its reason, however it is written, so a
 * new one fails until someone says why no session gets it. A real host's Walnut server, started with
 * such a leftover of ours, is asked too: a session (daemon-session-walnut-twins-e2e.test.ts) and a
 * host_exec run (host-exec-twins-e2e.test.ts) see none.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PUSH_TARGET_VARS } from '../helpers/push-target-vars.js'

const ROOT = path.resolve(__dirname, '../..')

const TAKES_OUT = 'names of what a git child must not inherit: they are taken out'
/** Lines that name one, by file, and why no session gets the variable from there. */
const NAMED: Record<string, [number, string]> = {
  'src/core/plugins/update-status.ts': [1, 'ssh in batch mode for the plugin update check\'s own git'],
  'src/core/org/threads-history.ts': [1, 'the env of the one git child that reads old versions of the threads: no signature program runs'],
  'src/lib/git-env.ts': [4, TAKES_OUT],
  'src/core/pods/bucket-scripts.ts': [2, 'ssh in batch mode for the git of the two scripts that save and put back a pod\'s work, each a shell that ends with the script'],
  'src/core/pods/closing-scripts.ts': [2, `${TAKES_OUT}; and ssh in batch mode for the look's own git, in a script that ends with it`],
  'src/lib/leader-home-gate.ts': [4, 'a read of the data home under a leader switch: the env of that one git child'],
  'src/providers/checkout-share.ts': [4, 'takes Walnut\'s own old setting out of the variable; what stays there is the person\'s'],
  'src/providers/clone-identity-hook.ts': [1, 'the hook unsets them for its own git'],
  'src/providers/daemon-git.ts': [2, TAKES_OUT],
  'src/providers/git-commit-core.ts': [2, TAKES_OUT],
  'src/providers/transfer-pack-core.ts': [3, `${TAKES_OUT}; and ssh in batch mode for the one git child that asks the remote for its branches`],
  'src/providers/turn-snapshot-core.ts': [2, TAKES_OUT],
  'src/providers/workspace-core.ts': [4, `${TAKES_OUT}; and ssh in batch mode for its own background fetch`],
}

const NAME = new RegExp(`\\b(?:(?:${PUSH_TARGET_VARS.join('|')})\\b|GIT_CONFIG_(?:KEY|VALUE))`)
/** Lines of code that name one: a line that is a comment from its start does not count. */
const naming = (text: string): string[] => text.split('\n').filter((l) => NAME.test(l) && !/^\s*(?:\/\/|\/\*|\*|#)/.test(l))

describe('no variable that can move a push', () => {
  it('sees a name however it is set, and leaves comments and other variables alone', () => {
    for (const s of [
      'env.GIT_CONFIG_PARAMETERS = x', 'return { GIT_CONFIG_PARAMETERS: [a].join(" ") }', "const K = 'GIT_CONFIG_PARAMETERS'; env[K] = v", "{ ['GIT_DIR']: v }",
      '{ GIT_SSH_COMMAND }', 'env.GIT_SSH_COMMAND += v', "[['GIT_SSH', v]]", 'env[`GIT_CONFIG_KEY_${n}`] = k', "'export GIT_CONFIG_GLOBAL=/x',", 'x = 1 // GIT_DIR',
    ]) expect(naming(s), s).toHaveLength(1)
    for (const s of [' * GIT_CONFIG_COUNT: a list', '// env.GIT_DIR = x', "env.GIT_TERMINAL_PROMPT = '0'", "env.GIT_OPTIONAL_LOCKS = '0'", 'GIT_DIRTY', 'GIT_AUTHOR_NAME: n'])
      expect(naming(s), s).toEqual([])
  })

  it('every line of the source that names one is listed, with why no session gets it', () => {
    const files = execFileSync('git', ['ls-files', '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f)))
    expect(files.length).toBeGreaterThan(500)
    const found = new Map(files.map((f) => [f, naming(fs.readFileSync(path.join(ROOT, f), 'utf8'))] as const).filter(([, l]) => l.length))
    const more = [...found].filter(([f, l]) => l.length > (NAMED[f]?.[0] ?? 0)).map(([f, l]) => `${f}: ${l.map((x) => x.trim().slice(0, 120)).join(' | ')}`)
    expect(more, 'a session that gets this variable cannot push: pass `git -c ...` or a flag on the one command that needs it. '
      + 'A line that gives it to no session: raise the count here, with the reason').toEqual([])
    expect(Object.entries(NAMED).filter(([f, [n]]) => (found.get(f)?.length ?? 0) < n).map(([f]) => f), 'fewer lines than listed: lower the count').toEqual([])
  })
})
