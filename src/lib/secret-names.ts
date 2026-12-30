/**
 * File and folder names that hold keys, tokens or sign-ins, judged by the name alone (nothing is
 * read). Shared by what never ships such a file: a diff summary's prompt (core/diff-summary.ts) and
 * a task's move to another host (providers/transfer-stays-core.ts). In both daemon hash lists.
 */
const SECRET_FILE = /^(\.env(\..*)?|\.npmrc|\.netrc|_netrc|\.pgpass|\.pypirc|\.git-credentials|\.htpasswd|credentials(\..*)?|secrets?\..*|service-account.*\.json|id_(rsa|ed25519|ecdsa|dsa)(\..*)?)$|\.(pem|key|p12|pfx|keystore|jks|kdbx)$/i
/** Templates that show which keys are needed, never a value: they are meant to be shared. */
const SECRET_TEMPLATE = /^\.env(\.[^.]+)?\.(example|sample|template|dist|defaults)$|^\.env\.(example|sample|template|dist|defaults)$/i
const SECRET_FOLDER = /^(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.?secrets?(\..*)?|credentials?(\..*)?)$/i

const lastName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? ''

/** A file (its last name) that by its name holds keys, tokens or a sign-in. */
export function isSecretFile(p: string): boolean {
  const name = lastName(p)
  return SECRET_FILE.test(name) && !SECRET_TEMPLATE.test(name)
}

/** Source code and pages named after keys (`credentials.ts`, `secrets/store.go`) are work, not keys. `secrets.py` and
 *  `secrets.h` are the two that by custom hold the values themselves. */
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|vue|svelte|md|mdx|html|css|scss)$/i
const VALUES_IN_CODE = /^secrets?\.(py|h)$/i
/** Folders where every file is a key or a sign-in; in one called `secrets` each file is judged by its own name. */
const KEY_FOLDER = /^(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.secrets?)$/i

/** A folder that by its name holds only keys and sign-ins. */
export function isSecretFolder(p: string): boolean {
  return KEY_FOLDER.test(lastName(p))
}

/** Whether a move leaves the file behind as one that holds keys. */
export function staysAsSecret(p: string): boolean {
  if (!isSecretPath(p)) return false
  const name = lastName(p)
  return !SOURCE.test(name) || VALUES_IN_CODE.test(name) || /^\.env/i.test(name) || p.split('/').slice(0, -1).some((s) => KEY_FOLDER.test(s))
}

/** The same, or any folder on the way to it is one that holds them (`.ssh/config`, `secrets/a.txt`). */
export function isSecretPath(p: string): boolean {
  const parts = p.replace(/\/+$/, '').split('/').filter((s) => s && s !== '.')
  return isSecretFile(p) || parts.some((s) => SECRET_FOLDER.test(s))
}
