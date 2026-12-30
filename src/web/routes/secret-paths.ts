/**
 * The paths the file routes never hand out, shared by the read side (`isSecretPath`, file-content.ts)
 * and the desktop reveal (`isRevealSecretPath`, files.ts) so the two cannot drift. The credential
 * files are named by providers/credential-files-core.ts; a write temp and a backup or set-aside copy
 * of a refused path (`<WALNUT_HOME>/auth.json.bak`, `config.yaml.corrupt-<time>`) is refused like it.
 * Guard test: tests/core/credential-copies-ratchet.test.ts.
 */
import path from 'node:path'
import os from 'node:os'
import { WALNUT_HOME } from '../../constants.js'
import { sshDirs } from '../../lib/ssh-home.js'
import { CREDENTIAL_FILES_IN_DATA_DIR, refusedWithCopies } from '../../providers/credential-files-core.js'
import { CONFIG_HISTORY_DIR_NAME } from '../../core/config-history-name.js'

/**
 * Is this absolute, resolved path a secret? The roots every caller refuses, plus the caller's own
 * `extraRoots` and `extraPattern` (the read side also refuses the fleet secrets' folders).
 */
export function refusedSecretPath(resolved: string, extra: { roots?: string[]; pattern?: RegExp } = {}): boolean {
  const home = os.homedir()
  const denied = [
    ...CREDENTIAL_FILES_IN_DATA_DIR.map((segments) => path.join(WALNUT_HOME, ...segments)),
    path.join(WALNUT_HOME, 'secrets'),
    // The tokens that open and close pods (core/pods/client.ts).
    path.join(WALNUT_HOME, 'local', 'pods'),
    // The dated full copies of config.yaml Walnut keeps (config-history.ts): the config's keys, refused like it.
    path.join(WALNUT_HOME, CONFIG_HISTORY_DIR_NAME),
    path.join(home, '.aws'),
    // Every ~/.ssh this server reads: in Walnut Demo, the account's too once it uses it (lib/ssh-home.ts).
    ...sshDirs(),
    path.join(home, '.config', 'walnut-secrets'),
    ...(extra.roots ?? []),
  ]
  const plain = (p: string): boolean =>
    denied.some((d) => p === d || p.startsWith(d + path.sep))
    || (extra.pattern?.test(p) ?? false)
    || /(^|\/)config\.ya?ml$/.test(p)
  return refusedWithCopies(resolved, plain)
}
