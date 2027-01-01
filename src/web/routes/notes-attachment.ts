/**
 * Notes attachment path resolution — turns an Obsidian `![[...]]` inner path
 * into an absolute file under the vault root for the `/api/notes-v2/attachment`
 * route (defined in notes-v2.ts) to stream.
 *
 * Why a notes-owned endpoint (not /api/local-image): local-image.ts is a
 * separate contract and only allows png/jpg/jpeg/gif/webp (no PDF). The notes
 * attachment route serves ONE contract for all attachment types so the editor's
 * embed node never has to branch on file type or know where files physically
 * live — it just sends the raw `![[...]]` inner text.
 *
 * Resolution, in order (each step only runs if the previous found nothing; each
 * runs on the reference as written, then percent-decoded, `Untitled%201.jpeg`):
 *   0. Relative to the embedding note's folder, as a markdown image means it
 *      `![](img.png)`, `![](../shared/img.png)` (never out of the vault). For an
 *      embed this step comes right after step 1: an embed naming a vault path
 *      means that path first.
 *   1. Exact vault-relative path       `![[Shelf/x/_attachment/Foo.png]]`
 *   2. Same, after stripping a legacy `Notion/` vault root that no longer exists
 *   3. LONGEST MATCHING PATH SUFFIX    `![[Notion/Shelf/Seed list/_attachment/Untitled 5.png]]`
 *      → the file whose vault path ends with `Seed list/_attachment/Untitled 5.png`,
 *      else `_attachment/Untitled 5.png`, else the bare `Untitled 5.png`.
 *   4. Ambiguity tiebreak: prefer the candidate physically NEAREST the embedding
 *      note (longest shared directory prefix with `noteDir`), then a hit inside
 *      an `_attachment/` folder, then the shallowest path, then lexicographic
 *      (so the answer is deterministic run to run).
 *
 * Why suffix matching and not basename matching: a vault can
 * hold many image basenames that exist in more than one folder (`Untitled 5.png`
 * lives in SEVEN different `_attachment/` dirs, all different pictures). The old
 * code threw away every path segment and matched the basename alone, so an embed
 * naming its folder explicitly still got whichever copy the directory walk
 * happened to reach first — 67 embeds resolved to a picture from an unrelated
 * note. Keeping the segments means the folder in the embed actually counts.
 *
 * Security: a resolved file MUST stay strictly inside the vault root (no `..`
 * escape); only an existing regular file is returned. The route applies the
 * extension allowlist + size cap on top.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { normalizeNotePath, resolveNotePath } from '../../core/notes/note-paths.js'
import { notePathBefore } from '../../core/notes/note-path-moves.js'
import { NOTE_ATTACHMENT_DIR } from '../../core/notes/attachment-dir.js'
import { linkedFileMime } from '../../core/notes/linked-files.js'

// The attachment-type allowlist lives in notes-v2.ts (ATTACHMENT_MIME) —
// single source of truth; this module only resolves paths.

/**
 * Cached vault file index (vault-relative POSIX paths). Resolving used to walk
 * the whole vault PER REQUEST, and one image-heavy note fires 20-40 requests at
 * once — measured 167-217ms each under that fan-out, all of it re-listing the
 * same 200 directories. The index is rebuilt on a short TTL, and any miss forces
 * one immediate rebuild before answering 404, so a just-uploaded attachment is
 * never reported missing because of staleness.
 */
const INDEX_TTL_MS = 5_000
let cachedIndex: string[] | null = null
let cachedAt = 0
let buildInFlight: Promise<string[]> | null = null

/**
 * Every vault file the tree lists (notes + attachments), vault-relative POSIX
 * paths. Read off the notes tree snapshot (core/notes-tree.ts): the walk it
 * replaced was sequential, one `readdir` round trip per directory, which under a
 * busy event loop turned the first image of a note into a multi-second wait
 * (measured 3.3 s for one embed on a 300-directory vault). The snapshot is
 * validated against directory mtimes on every read, so a just-uploaded file is
 * in it without any TTL games here.
 */
async function buildIndex(): Promise<string[]> {
  const { getNotesTree } = await import('../../core/notes-tree.js')
  const { tree } = await getNotesTree()
  const files: string[] = []
  const walk = (nodes: typeof tree) => {
    for (const node of nodes) {
      if (node.type === 'folder') walk(node.children ?? [])
      else files.push(node.path)
    }
  }
  walk(tree)
  return files
}

/**
 * The vault's linked files (core/notes/linked-files.ts), which the tree does not list: read from
 * the tree's folders. Only for a note that names one by its name alone.
 */
let linkedIndex: { at: number; files: Promise<string[]> } | null = null
function linkedFileIndex(): Promise<string[]> {
  if (!linkedIndex || Date.now() - linkedIndex.at >= INDEX_TTL_MS) {
    const files = listLinkedFiles()
    linkedIndex = { at: Date.now(), files }
    files.catch(() => { linkedIndex = null })
  }
  return linkedIndex.files
}

async function listLinkedFiles(): Promise<string[]> {
  const { getNotesTree } = await import('../../core/notes-tree.js')
  const { tree } = await getNotesTree()
  const dirs = ['']
  const walk = (nodes: typeof tree): void => {
    for (const node of nodes) if (node.type === 'folder') { dirs.push(node.path); walk(node.children ?? []) }
  }
  walk(tree)
  const lists = await Promise.all(dirs.map(async (dir) => {
    const abs = resolveNotePath(dir || '.', { allowRoot: true, verbatim: true })
    const names = abs ? await fsp.readdir(abs).catch(() => [] as string[]) : []
    return names.filter((n) => !n.startsWith('.') && linkedFileMime(n)).map((n) => (dir ? `${dir}/${n}` : n))
  }))
  return lists.flat()
}

async function vaultIndex(forceRebuild = false): Promise<string[]> {
  if (!forceRebuild && cachedIndex && Date.now() - cachedAt < INDEX_TTL_MS) return cachedIndex
  // Coalesce concurrent rebuilds: an image-heavy note opens 20+ requests in the
  // same tick, and each one racing its own full walk is exactly the fan-out this
  // cache exists to remove.
  if (!buildInFlight) {
    buildInFlight = buildIndex()
      .then((files) => {
        cachedIndex = files
        cachedAt = Date.now()
        return files
      })
      .finally(() => { buildInFlight = null })
  }
  return buildInFlight
}

/** Drop the cached index — call after writing/deleting a vault attachment. */
export function invalidateAttachmentIndex(): void {
  cachedIndex = null
  cachedAt = 0
  linkedIndex = null
}

/**
 * Normalize a raw `![[...]]` inner path: unify slashes, drop a leading `/`,
 * strip an Obsidian size suffix (`|300`), and strip the legacy `Notion/` vault
 * root. Returns null for anything containing a `..` traversal segment.
 */
function cleanRawPath(raw: string, { legacyRoot = true, size = true } = {}): string | null {
  // `size`: an embed carries a display size after a `|`; a markdown image
  // (exact) names a file, and a `|` in it is part of the name.
  // An embed may carry a display size (`![[x.png|300]]`); callers usually strip
  // it, but a raw `![[...]]` inner string reaching here must not be treated as
  // part of the filename.
  const cleaned = normalizeNotePath(size ? raw.split('|')[0] : raw, { trim: true, refuseDotDot: true })
  if (!cleaned || cleaned === '.') return null
  // The legacy `Notion/` root is an embed's old spelling only: a markdown image
  // (exact) naming `Notion/x.png` means that folder (2026-11-05 review).
  return (legacyRoot ? cleaned.replace(/^Notion\//, '') : cleaned) || null
}

/** An existing regular file at `relative` in the vault, or null. */
async function statFile(relative: string): Promise<string | null> {
  // Containment guard: `path.resolve` collapses any traversal, so this catches
  // an escape even if the segment check above were bypassed.
  // Verbatim: the candidates are the tree's real names, and the raw ones were cleaned already.
  const resolved = resolveNotePath(relative, { allowRoot: true, verbatim: true })
  if (!resolved) return null
  try {
    const stat = await fsp.stat(resolved)
    return stat.isFile() ? resolved : null
  } catch {
    return null
  }
}

/**
 * Rank ambiguous candidates: nearest the note first, then `_attachment/` hits,
 * then shallowest, then lexicographic. Higher tuple sorts first.
 */
function candidateRank(candidate: string, noteDirSegments: string[], before: boolean): [number, number, number, string] {
  // A note from before the one tree ranks in the folders before, as its own folder is: the same picture wins as before.
  if (before) candidate = notePathBefore(candidate)
  const dir = path.posix.dirname(candidate)
  const dirSegments = dir === '.' ? [] : dir.split('/')
  let shared = 0
  for (let i = 0; i < Math.min(noteDirSegments.length, dirSegments.length); i++) {
    if (noteDirSegments[i] !== dirSegments[i]) break
    shared++
  }
  const inAttachmentDir = dirSegments[dirSegments.length - 1]?.toLowerCase() === NOTE_ATTACHMENT_DIR ? 1 : 0
  // Negative depth so a shallower path ranks higher under a plain descending sort.
  return [shared, inAttachmentDir, -dirSegments.length, candidate]
}

function pickBest(candidates: string[], noteDir: string | undefined, before = false): string {
  if (candidates.length === 1) return candidates[0]
  const noteDirSegments = noteDir ? noteDir.split('/').filter(Boolean) : []
  let best = candidates[0]
  let bestRank = candidateRank(best, noteDirSegments, before)
  for (const candidate of candidates.slice(1)) {
    const rank = candidateRank(candidate, noteDirSegments, before)
    for (let i = 0; i < 4; i++) {
      const a = rank[i]
      const b = bestRank[i]
      if (a === b) continue
      // Lexicographic tiebreak (index 3) sorts ASCENDING; the numeric ranks
      // sort descending.
      const better = i === 3 ? String(a) < String(b) : (a as number) > (b as number)
      if (better) { best = candidate; bestRank = rank }
      break
    }
  }
  return best
}

/**
 * Every file in the index whose vault path equals `suffix` or ends with
 * `/${suffix}` (case-insensitive — macOS vaults are case-preserving but not
 * case-sensitive, and hand-typed embeds don't match case).
 */
function matchSuffix(index: string[], suffix: string): string[] {
  const want = suffix.toLowerCase()
  const wantWithSep = '/' + want
  const hits: string[] = []
  for (const candidate of index) {
    const lower = candidate.toLowerCase()
    if (lower === want || lower.endsWith(wantWithSep)) hits.push(candidate)
  }
  return hits
}

/**
 * The spellings one reference may stand for: as written, then percent-decoded.
 * A standard markdown image cannot hold a space, so Notion exports (and most
 * editors) write `![](Untitled%201.jpeg)` for the file `Untitled 1.jpeg`; the
 * literal form is tried first because `%` is also a legal filename character.
 */
function spellingsOf(raw: string, asWritten = false): string[] {
  const out = [raw]
  if (asWritten) return out
  if (raw.includes('%')) {
    try {
      const decoded = decodeURIComponent(raw)
      if (decoded !== raw) out.push(decoded)
    } catch { /* a lone `%` is a literal character, not an escape */ }
  }
  return out
}

/**
 * A markdown image path is relative to the NOTE's folder (`![](img.png)`,
 * `![](./a/img.png)`, `![](../shared/img.png)`), which the vault-wide steps
 * below only reach by guessing. Joined segment-wise; null when there is no note,
 * the reference is vault-rooted (`/...`), or the join climbs out of the vault.
 */
function noteRelativePath(raw: string, notePath: string | undefined, exact = false): string | null {
  if (!notePath) return null
  // A markdown image (exact) names a file, `|` included; an embed's `|` starts its size.
  const ref = (exact ? raw : raw.split('|')[0]).trim().replace(/\\/g, '/')
  if (!ref || ref.startsWith('/')) return null
  const noteDir = path.posix.dirname(notePath.replace(/\\/g, '/').replace(/^\/+/, ''))
  const segments: string[] = []
  for (const part of `${noteDir === '.' ? '' : noteDir}/${ref}`.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!segments.length) return null
      segments.pop()
      continue
    }
    segments.push(part)
  }
  return segments.length ? segments.join('/') : null
}

/** `./x` and `../x` say where: the note's own folder comes before a vault path of that name. */
const saysBesideTheNote = (raw: string): boolean => /^\s*\.{1,2}\//.test(raw)

export interface ResolveOptions {
  /**
   * Only the paths the reference names: beside the note, or that exact vault
   * path. A markdown image (`![](x.png)`) names one file; the vault-wide name
   * match below is for `![[embeds]]`, whose Obsidian meaning IS "that name
   * anywhere". Without this a moved `image.png` drew some other note's
   * `image.png` instead of its missing card (2026-11-05 review).
   */
  exact?: boolean
  /**
   * With `exact`, only one of its two places: `note` beside the note, `vault`
   * that vault path. The editor asks them one at a time, so it knows which file
   * it drew and a copy pasted into another note names that same file.
   */
  only?: 'note' | 'vault'
  /**
   * Only the path as given, never its percent-decoded spelling: the editor
   * asks each spelling itself, so it knows which file drew (`decode=0`).
   */
  asWritten?: boolean
}

/**
 * The same resolution over a list of vault-relative paths instead of the disk:
 * the cloud companion's copy of the Mac's pictures (core/companion-attachment-copy.ts).
 * Returns the chosen path from `index`, or null.
 */
export function resolveAttachmentInIndex(
  raw: string, notePath: string | undefined, index: readonly string[], opts: ResolveOptions = {},
): string | null {
  const relativeHit = (): string | null => {
    for (const spelling of spellingsOf(raw, opts.asWritten)) {
      const relative = noteRelativePath(spelling, notePath, opts.exact)
      if (relative && index.includes(relative)) return relative
    }
    return null
  }
  // A markdown image means "beside the note" first; an embed that names a vault
  // path means that path first (Obsidian), then beside the note.
  const beside = !opts.exact && saysBesideTheNote(raw) ? relativeHit() : null
  if (beside) return beside
  if (opts.exact) {
    const hit = opts.only === 'vault' ? null : relativeHit()
    if (hit || opts.only === 'note') return hit
  } else {
    for (const spelling of spellingsOf(raw, opts.asWritten)) {
      // The path as named, then without a legacy `Notion/` root.
      for (const cleaned of [cleanRawPath(spelling, { legacyRoot: false }), cleanRawPath(spelling)]) {
        if (cleaned && index.includes(cleaned)) return cleaned
      }
    }
    const hit = relativeHit()
    if (hit) return hit
  }
  for (const spelling of spellingsOf(raw, opts.asWritten)) {
    const cleaned = cleanRawPath(spelling, { legacyRoot: !opts.exact, size: !opts.exact })
    if (!cleaned) continue
    if (index.includes(cleaned)) return cleaned
    if (opts.exact) continue
    // A note the move made ranks in the folders before; one made since, in the tree's.
    const before = !!notePath && notePathBefore(notePath) !== notePath
    const noteDir = notePath ? path.posix.dirname(cleanRawPath(before ? notePathBefore(notePath) : notePath) || '') : undefined
    const segments = cleaned.split('/')
    for (let start = 0; start < segments.length; start++) {
      const hits = matchSuffix(index as string[], segments.slice(start).join('/'))
      if (hits.length) return pickBest(hits, noteDir === '.' ? undefined : noteDir, before)
    }
  }
  return null
}

/**
 * Resolve a raw `![[...]]` inner path to an absolute file in the vault, or
 * null if it can't be resolved safely to an existing regular file.
 *
 * `notePath` is the vault-relative path of the note doing the embedding, when
 * the caller knows it. It only breaks TIES: with 51 duplicated image basenames
 * in a real vault, "the copy sitting nearest this note" is the only signal that
 * distinguishes them, and without it an embed can render a stranger's picture.
 */
export async function resolveAttachmentPath(
  raw: string,
  notePath?: string,
  opts: ResolveOptions = {},
): Promise<string | null> {
  const relativeHit = async (): Promise<string | null> => {
    for (const spelling of spellingsOf(raw, opts.asWritten)) {
      const relative = noteRelativePath(spelling, notePath, opts.exact)
      const hit = relative ? await statFile(relative) : null
      if (hit) return hit
    }
    return null
  }
  // 0) A markdown image (`exact`) is relative to the note's folder first. An
  //    embed naming a vault path means that path first (Obsidian), so a same-named
  //    file beside the note never takes its place (2026-11-05 review), then the
  //    note's folder, then the vault-wide match.
  const beside = !opts.exact && saysBesideTheNote(raw) ? await relativeHit() : null
  if (beside) return beside
  if (opts.exact) {
    const hit = opts.only === 'vault' ? null : await relativeHit()
    if (hit || opts.only === 'note') return hit
  } else {
    for (const spelling of spellingsOf(raw, opts.asWritten)) {
      // The path as named, then without a legacy `Notion/` root.
      for (const cleaned of new Set([cleanRawPath(spelling, { legacyRoot: false }), cleanRawPath(spelling)])) {
        const hit = cleaned ? await statFile(cleaned) : null
        if (hit) return hit
      }
    }
    const hit = await relativeHit()
    if (hit) return hit
  }
  for (const spelling of spellingsOf(raw, opts.asWritten)) {
    const hit = opts.exact
      ? await (async () => { const c = cleanRawPath(spelling, { legacyRoot: false, size: false }); return c ? statFile(c) : null })()
      : await resolveVaultPath(spelling, notePath)
    if (hit) return hit
  }
  return null
}

async function resolveVaultPath(raw: string, notePath?: string): Promise<string | null> {
  const cleaned = cleanRawPath(raw)
  if (!cleaned) return null

  // 1) Exact vault-relative path — the cheap, unambiguous case (no vault walk).
  const direct = await statFile(cleaned)
  if (direct) return direct

  // A note the move made ranks in the folders before; one made since, in the tree's.
    const before = !!notePath && notePathBefore(notePath) !== notePath
    const noteDir = notePath ? path.posix.dirname(cleanRawPath(before ? notePathBefore(notePath) : notePath) || '') : undefined
  const segments = cleaned.split('/')

  // 2) Longest matching path suffix. A miss retries ONCE against a force-rebuilt
  //    index, so a just-written attachment is never 404ed by a stale cache — but
  //    only when the first pass could actually have been stale (a cold/expired
  //    cache already walked the vault, and repeating that walk finds nothing new).
  const firstPassWasFresh = !cachedIndex || Date.now() - cachedAt >= INDEX_TTL_MS
  const linked = !!linkedFileMime(cleaned)
  const passes: boolean[] = linked || firstPassWasFresh ? [false] : [false, true]
  for (const forceRebuild of passes) {
    const index = linked ? await linkedFileIndex() : await vaultIndex(forceRebuild)
    for (let start = 0; start < segments.length; start++) {
      const hits = matchSuffix(index, segments.slice(start).join('/'))
      if (!hits.length) continue
      const chosen = pickBest(hits, noteDir === '.' ? undefined : noteDir, before)
      const resolved = await statFile(chosen)
      if (resolved) return resolved
    }
  }
  return null
}
