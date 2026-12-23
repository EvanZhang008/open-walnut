/**
 * A new checkout shares its files' disk blocks with a checkout of the same repository already on
 * this disk ('checkout-share').
 *
 * 2026-12-22: on the Mac every new checkout of a 270 MB tree wrote all of it again. Fifteen were
 * made in three hours, about half by Walnut (a task's workspace) and half by the tasks themselves
 * (`git clone --shared`, `git worktree add`), and the disk lost 6 GB. `--shared` shares the git
 * objects only; the working files, nearly all of them byte for byte what the source checkout
 * holds, were full copies. APFS (and btrfs, XFS with reflinks) can store two equal files once.
 *
 * How: right after git wrote the checkout, the files git says are the same in a source checkout are
 * replaced by copy-on-write clones of them, whole directories at a time. Editing either file later
 * copies only what changed, and deleting either leaves the other whole.
 *
 * When: git's own `post-checkout` hook, which git runs before `clone` or `worktree add` returns, so
 * nobody works in the checkout yet. The hook is named on that one command (`git -c hook...`) by a small
 * `git` first on the PATH of a session and of a host_exec run (checkoutShareGitShim, in launch-bin beside
 * `open` and `kill`; macOS only): no config file is written, the repository's own hooks still run, and
 * every other git command goes straight on. git 2.54 and newer know hooks named in config; an older git
 * ignores them, so workspace-core also calls the program itself for the workspaces Walnut makes.
 *
 * Never in the environment: until 2026-12-23 every child got the hook in GIT_CONFIG_PARAMETERS, and an
 * agent guard that judges a push by where it goes refused every push of those sessions, as such a
 * variable can send a push elsewhere. tests/providers/push-target-env.test.ts keeps Walnut from setting
 * any variable of that kind.
 *
 * What keeps it safe (checkout-share-run.ts has the steps):
 *  - only a new checkout, once (a record in its git dir; an old one is never touched);
 *  - a source edited meanwhile can never leak in, and anything already written in the new checkout
 *    stays where it is;
 *  - a disk that cannot clone says so on one probe and nothing more is tried. The clone call never
 *    falls back to a copy (node's own flag does on macOS, so only bun's build is used there);
 *  - it always exits 0: a hook's failure would become the exit code of the user's git command.
 *
 * This file is what a host's Walnut server loads: the hook and the `git` that names it. The program
 * is checkout-share-run.ts, always its own process.
 */

/** The `walnut` keyword that runs it, and the hook's name in git's config. */
export const CHECKOUT_SHARE_KEYWORD = 'share-checkout'
const HOOK = 'hook.walnut-share-checkout'
/** In the checkout's git dir: it ran here (never again), and what it saved. */
export const CHECKOUT_SHARE_RECORD = 'walnut-share.json'

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The hook's shell line. git appends its three arguments; the third is 1 for a checkout of a branch
 * (a clone and a new worktree too). New means made minutes ago, by the one file git writes only then:
 * a worktree's `.git`, a clone's `.git/description`. The old HEAD cannot tell: leaving an unborn
 * branch in an old checkout says all zeros as a clone does, and a clone made with --no-checkout does
 * not. An index under 16 KB (about 150 files: test fixtures) is not worth a program start.
 */
export function checkoutShareHookLine(shim: string): string {
  return [
    'walnut_share() {',
    '[ "$3" = 1 ] && [ -e .git ] && [ "$WALNUT_CHECKOUT_SHARE" != 0 ] || return 0',
    '[ -n "$(find .git .git/description -maxdepth 0 -type f -mmin -10 2>/dev/null)" ] || return 0',
    'g=$(git rev-parse --git-dir 2>/dev/null) || return 0',
    `[ ! -e "$g/${CHECKOUT_SHARE_RECORD}" ] && [ -n "$(find "$g/index" -size +31 2>/dev/null)" ] || return 0`,
    `w=${shQuote(shim)}; [ -x "$w" ] || return 0`,
    `"$w" ${CHECKOUT_SHARE_KEYWORD} "$PWD" </dev/null >/dev/null 2>&1`,
    'return 0',
    '}; walnut_share',
  ].join('\n')
}

/** The hook as options of one git command, before its subcommand. */
export function checkoutShareGitArgs(shim: string): string[] {
  return ['-c', `${HOOK}.event=post-checkout`, '-c', `${HOOK}.command=${checkoutShareHookLine(shim)}`]
}

/**
 * `git` in launch-bin, POSIX sh with nothing but builtins (it runs before every git command, about 13 ms
 * on a busy Mac): the next `git` on PATH, with the hook for the commands that can make a new checkout.
 *
 * Next means after this folder: a wrapper in front of it (a test's fake `git` that ends in the one
 * `command -v git` named) would otherwise be found again, and the two would call each other for good.
 * A folder of the same name is another Walnut server's, and is passed over like this one. A wrapper that
 * comes back here all the same is seen by WALNUT_GIT_VIA, the git this one handed over to: the
 * search goes on after it, and ends when there is no other. Only a script can come back: a real git
 * named there started something that runs git (an alias, a rebase step), and is the right one again.
 */
export function checkoutShareGitShim(shim: string, dirname: string): string {
  return [
    '#!/bin/sh',
    "# Written by Walnut (src/providers/checkout-share.ts): a new checkout shares its files' disk blocks",
    '# with the checkout it came from. Any other git command runs as it is. WALNUT_CHECKOUT_SHARE=0: off.',
    '__walnut_git= __walnut_first= __walnut_other= __walnut_next= __walnut_via=${WALNUT_GIT_VIA-} __walnut_sub= __walnut_value=',
    'if [ -n "$__walnut_via" ]; then',
    '  __walnut_l=; IFS= read -r __walnut_l < "$__walnut_via"',
    '  case $__walnut_l in "#!"*) ;; *) __walnut_via= ;; esac',
    'fi 2>/dev/null',
    '__walnut_ifs=$IFS; IFS=:; set -f',
    'for __walnut_d in $PATH; do',
    `  case $__walnut_d in '') continue ;; */${dirname}|*/${dirname}/|*/${dirname}//) __walnut_git=; continue ;; esac`,
    '  __walnut_g=$__walnut_d/git',
    '  if ! [ -f "$__walnut_g" ] || ! [ -x "$__walnut_g" ] || [ "$__walnut_g" -ef "$0" ]; then continue; fi',
    '  if [ -n "$__walnut_next" ]; then __walnut_git=$__walnut_g; __walnut_next=found; break; fi',
    '  if [ "$__walnut_g" = "$__walnut_via" ]; then __walnut_next=1; elif [ -z "$__walnut_other" ]; then __walnut_other=$__walnut_g; fi',
    '  [ -n "$__walnut_first" ] || __walnut_first=$__walnut_g',
    '  [ -n "$__walnut_git" ] || __walnut_git=$__walnut_g',
    'done',
    'IFS=$__walnut_ifs; set +f',
    'if [ "$__walnut_next" = 1 ]; then __walnut_git=$__walnut_other; __walnut_first=$__walnut_other; fi',
    '[ -n "$__walnut_git" ] || __walnut_git=$__walnut_first',
    'if [ -z "$__walnut_git" ]; then echo "git: command not found" >&2; exit 127; fi',
    'export WALNUT_GIT_VIA="$__walnut_git"',
    'for __walnut_a do',
    '  if [ -n "$__walnut_value" ]; then __walnut_value=; continue; fi',
    '  case $__walnut_a in',
    '    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source) __walnut_value=1 ;;',
    '    -*) ;;',
    '    *) __walnut_sub=$__walnut_a; break ;;',
    '  esac',
    'done',
    'case $__walnut_sub in clone|worktree|checkout|switch)',
    `  [ "\${WALNUT_CHECKOUT_SHARE-}" = 0 ] || exec "$__walnut_git" ${checkoutShareGitArgs(shim).map(shQuote).join(' ')} "$@" ;;`,
    'esac',
    'exec "$__walnut_git" "$@"',
    '',
  ].join('\n')
}

/** Our own settings in GIT_CONFIG_PARAMETERS, as a Walnut before 2026-12-23 wrote them. */
const OWN_PARAMETERS = new RegExp(` ?'${HOOK.replace(/\./g, '\\.')}\\.[^']*'(?:\\\\''[^']*')*`, 'g')

/** A server started by a process that still carries the variable hands it to no child. The person's own settings in it stay. */
export function dropCheckoutShareEnv(env: Record<string, string | undefined>): void {
  if (!env.GIT_CONFIG_PARAMETERS) return
  const others = env.GIT_CONFIG_PARAMETERS.replace(OWN_PARAMETERS, '').trim()
  if (others) env.GIT_CONFIG_PARAMETERS = others
  else delete env.GIT_CONFIG_PARAMETERS
}
