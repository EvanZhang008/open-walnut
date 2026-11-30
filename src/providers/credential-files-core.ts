/**
 * What every deny list of credential files asks, so none keeps its own copy of the names.
 *
 * A credential's bytes can sit under another name than the credential's own: the temp file of an
 * atomic write (`.open-walnut-<hex>.tmp`, in the target's folder until the rename; a crash leaves it
 * there, and its name does not say which file it is for), a backup (`auth.json.bak`) and a damaged
 * file set aside (`bridge-tokens.json.corrupt-<time>`, `.conflicted-<time>`). A list that refuses
 * only the plain name lets all of these through. Each list therefore passes its own rule for a name
 * through `refusedWithCopies`, which adds those cases and nothing else.
 *
 * No server-only imports: the session daemon bundles this file. The guard test is
 * tests/core/credential-copies-ratchet.test.ts (every list, and a scan for a new list that names a
 * credential file by itself).
 */

/** The credential files Walnut keeps in its data dir, where each sits in it: device token hashes, and the cloud bridge's tokens. */
export const CREDENTIAL_FILES_IN_DATA_DIR: readonly (readonly string[])[] = [['auth.json'], ['sync', 'bridge-tokens.json']]

/** Their names, wherever they are found. */
export const CREDENTIAL_FILE_NAMES: ReadonlySet<string> = new Set(CREDENTIAL_FILES_IN_DATA_DIR.map((segments) => segments[segments.length - 1]!))

/** The name of an atomic write's temp file (src/utils/fs.ts writeTextFileNow; src/core/tmp-sweep.ts removes strays). */
const WRITE_TEMP_RE = /^\.open-walnut-[0-9a-f]+\.tmp$/

/** `<name>.bak`, `.backup`, `.corrupt-<time>`, `.conflicted-<time>`, each with an optional `-x` or `.x` tail. */
const COPY_SUFFIX_RE = /^(.+?)\.(?:bak|backup|corrupt|conflicted)(?:[-.].*)?$/

/** The last path segment, for a path written with `/` or `\`. */
function lastSegment(p: string): string {
  return p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1)
}

/** Is this file name the temp of an atomic write? No person or agent needs to read or change one. */
export function isWriteTempName(name: string): boolean {
  return WRITE_TEMP_RE.test(name)
}

/** Is this file name one of the credential files by its own name? */
export function isCredentialFileName(name: string): boolean {
  return CREDENTIAL_FILE_NAMES.has(name)
}

/** The name a backup or set-aside file is a copy of (`auth.json.bak` gives `auth.json`), or null when it is none. */
export function copyOfName(name: string): string | null {
  const m = COPY_SUFFIX_RE.exec(name)
  return m ? m[1]! : null
}

/** The path a copy beside it is a copy of (`/h/sync/bridge-tokens.json.bak` gives `/h/sync/bridge-tokens.json`), or null. */
export function copyOfPath(p: string): string | null {
  const base = lastSegment(p)
  const original = copyOfName(base)
  return original === null ? null : p.slice(0, p.length - base.length) + original
}

/**
 * The list's own rule, plus the copies: true when `refusedPlain` refuses `p` as it is, when `p` is
 * a write temp, or when `p` is a backup or set-aside copy of a name `refusedPlain` refuses.
 * `p` is whatever the rule takes (a base name or a whole path).
 */
export function refusedWithCopies(p: string, refusedPlain: (p: string) => boolean): boolean {
  if (isWriteTempName(lastSegment(p))) return true
  if (refusedPlain(p)) return true
  const original = copyOfPath(p)
  return original !== null && refusedPlain(original)
}
