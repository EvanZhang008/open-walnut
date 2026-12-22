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
 * How: right after git wrote the checkout, each tracked file whose bytes equal the same path in a
 * source checkout is replaced by a copy-on-write clone of it. Editing either file later copies
 * only what changed, and deleting either leaves the other whole.
 *
 * When: git's own `post-checkout` hook, named in the environment every Walnut child gets
 * (checkoutShareEnv; no config file is written, and the repository's own hooks still run). git
 * runs it before `clone` or `worktree add` returns, so nobody works in the checkout yet. git 2.54
 * and newer know hooks named in config; an older git ignores them, so workspace-core also calls
 * the program itself for the workspaces Walnut makes.
 *
 * What keeps it safe:
 *  - only a new checkout, once (a record in its git dir; an old one is never touched);
 *  - the clone is made under a private name first and compared with the file it would replace, so a
 *    source edited meanwhile can never leak in; the swap is one rename;
 *  - a file that changed since it was read, a symlink, a hard link or an odd type is left alone;
 *  - a disk that cannot clone says so on the first file and nothing more is tried. The clone call
 *    never falls back to a copy (node's own flag does on macOS, so only bun's build is used there);
 *  - it always exits 0: a hook's failure would become the exit code of the user's git command.
 *
 * This file is what a host's Walnut server loads: the hook and the environment that names it. The program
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

/** Our own settings in GIT_CONFIG_PARAMETERS, as checkoutShareEnv writes them. */
const OWN_PARAMETERS = new RegExp(` ?'${HOOK.replace(/\./g, '\\.')}\\.[^']*'(?:\\\\''[^']*')*`, 'g')

/**
 * The variable that gives a child's git the hook, beside any setting it already carries (its own
 * earlier ones are replaced: a Walnut started inside a session). It is the variable `git -c` itself
 * passes on. GIT_CONFIG_COUNT with its KEY_n and VALUE_n would do the same, but an engine that drops
 * variables named *KEY* (a Codex setting) leaves the count without its keys, and then every git
 * command stops; one variable is there whole or not at all. WALNUT_CHECKOUT_SHARE=0 turns it off.
 */
export function checkoutShareEnv(env: Record<string, string | undefined>, shim: string): Record<string, string> {
  if (env.WALNUT_CHECKOUT_SHARE === '0') return {}
  const others = (env.GIT_CONFIG_PARAMETERS ?? '').replace(OWN_PARAMETERS, '').trim()
  const own = [`${HOOK}.event=post-checkout`, `${HOOK}.command=${checkoutShareHookLine(shim)}`].map(shQuote)
  return { GIT_CONFIG_PARAMETERS: [...(others ? [others] : []), ...own].join(' ') }
}
