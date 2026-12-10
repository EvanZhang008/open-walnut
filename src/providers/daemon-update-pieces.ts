/**
 * The host's half of a daemon update sent as content pieces (content-pieces.ts): one store dir per
 * user under /tmp that keeps every piece by its name (`p_<sha256 of its gzip member>`) across tries
 * AND builds, the line that lists it, the send of the pieces it lacks, and the lines that join the
 * pieces of one update in order, prune the store, and clear it once the update is applied.
 *
 * A piece file appears only whole: fs.writePart stages beside it (`<name>.walnut-part`) and renames
 * it into place once its size and sha256 match (transfer-core.ts), so a name in the store is its
 * bytes, and the listing reads names only (no hash per file: a delta is a few thousand pieces). The
 * joined file is still checked against the payload's sha256 before anything is built from it, and a
 * store that proves wrong there is removed whole (daemon-service-update.ts).
 *
 * Two uploads may share a store (two Walnut servers updating one machine, a drill beside a real
 * one): the prune removes only pieces no list names that are PIECE_PRUNE_MINUTES old, never a
 * staging file, so a piece another upload just sent stays; clearing an applied update removes only
 * the pieces its own list names and the old unlisted ones. A piece another upload counted as held
 * and then lost that way fails that upload's join (its sha256 check), and its next try sends it again.
 *
 * Shell only, on every host the update reaches: a glob, find -mmin, xargs, cat, grep -F (busybox
 * included).
 */
import { createHash } from 'node:crypto'
import type { RemoteDaemonUpdateIo } from './daemon-service-update.js'
import { STAGING, STAGING_PREFIX } from './daemon-update-staging.js'
import { PIECE_NAME, type NamedPiece } from './content-pieces.js'
import { chunkDirCommand, parseChunkDir, removeStaging } from './daemon-update-chunks.js'
import { log } from '../logging/index.js'

/** The store's name before the user's id: no chunk dir's (24 hex), so the chunk dirs' hourly sweep leaves it alone. */
const PIECE_STORE_STEM = `${STAGING_PREFIX}r${createHash('sha256').update('walnut-update-pieces-v1').digest('hex').slice(0, 24)}u`
/** The store of the user the line runs as, named on the host (another user's would never pass the owner check). */
export const PIECE_STORE = `${PIECE_STORE_STEM}$(id -u)`
const STORE_AS_MADE = new RegExp(`^${PIECE_STORE_STEM.replace(/\./g, '\\.')}\\d+$`)

/** The update's list of its pieces in order, written into its own try dir. */
export const PIECE_LIST = 'pieces.list'

/** How many pieces go up at once: each is a few round trips, and the link's pace (link-upload-pace.ts) holds their bytes. */
export const PIECE_WINDOW = 4

/** A piece no list names is pruned only this old: another upload may have just sent it. */
export const PIECE_PRUNE_MINUTES = 30

/** The piece names the store listing answered (`HAS p_...` lines). */
export function parsePieceStore(output: string): Set<string> {
  const have = new Set<string>()
  for (const line of output.split('\n')) {
    const m = /^HAS (p_[0-9a-f]{64})\s*$/.exec(line.trim())
    if (m) have.add(m[1]!)
  }
  return have
}

/** The listing's lines for dir `$d` (made and checked as this user's): one `HAS` line per whole piece, no process per file. */
const PIECE_LIST_LINES = 'for f in "$d"/p_*; do case "${f##*/}" in *.*) ;; *) [ -f "$f" ] && echo "HAS ${f##*/}";; esac; done'

/** The pieces a store dir holds, as `find` prints them there: whole pieces only (a staging file has a dot). */
const wholePieces = (more = '') => `find . -maxdepth 1 -type f -name 'p_*' ! -name '*.*'${more} | sed 's|^\\./||'`

/**
 * The line that writes `gz` from the store's pieces in the list's order, then removes the pieces no
 * list names that are PIECE_PRUNE_MINUTES old (an older build's this one no longer shares). The
 * prune never fails the line: a piece it could not remove costs only disk until the store goes.
 */
export function joinPiecesLine(store: string, list: string, gz: string): string {
  return `( cd ${store} && xargs cat < ${list} ) > ${gz} && { ( cd ${store} && ${wholePieces(` -mmin +${PIECE_PRUNE_MINUTES}`)} | grep -vxF -f ${list} | xargs rm -f ) >/dev/null 2>&1 || true; }`
}

/**
 * The line that clears an applied update's pieces: its list's, and the others PIECE_PRUNE_MINUTES
 * old; the store goes once nothing is left in it (a piece another upload just sent keeps it).
 */
export function clearPiecesLine(store: string, list: string): string {
  return `{ [ -f ${list} ] && ( cd ${store} && xargs rm -f < ${list} ); ( cd ${store} && ${wholePieces(` -mmin +${PIECE_PRUNE_MINUTES}`)} | xargs rm -f ); rmdir ${store}; } >/dev/null 2>&1; true`
}

/** The list file's bytes: each piece's name on its own line, duplicates kept (the same bytes twice in the file). */
export function pieceListBytes(pieces: readonly NamedPiece[]): Buffer {
  for (const p of pieces) if (!PIECE_NAME.test(p.name)) throw new Error('a piece name of another shape')
  return Buffer.from(pieces.map((p) => p.name).join('\n') + '\n')
}

/**
 * Send every piece the store does not hold, `window` at a time, each tried up to `tries` times.
 * Answers how many were kept and sent; throws when one would not go (the store keeps the rest).
 */
export async function sendMissingPieces(
  pieces: readonly NamedPiece[], have: ReadonlySet<string>, write: (piece: NamedPiece) => Promise<boolean>,
  o: { window?: number; tries?: number } = {},
): Promise<{ kept: number; sent: number; sentBytes: number }> {
  const seen = new Set<string>()
  const missing: NamedPiece[] = []
  let kept = 0
  for (const p of pieces) {
    if (seen.has(p.name)) continue
    seen.add(p.name)
    if (have.has(p.name)) kept++
    else missing.push(p)
  }
  let next = 0, sent = 0, sentBytes = 0
  let failed = false
  const worker = async (): Promise<void> => {
    while (!failed && next < missing.length) {
      const piece = missing[next++]!
      let ok = false
      for (let attempt = 0; attempt < (o.tries ?? 3) && !ok && !failed; attempt++) ok = await write(piece)
      if (!ok) { failed = true; return }
      sent++
      sentBytes += piece.gz.length
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.window ?? PIECE_WINDOW, missing.length)) }, worker))
  if (failed) throw new Error('The Walnut update upload failed; the installed service was not changed')
  return { kept, sent, sentBytes }
}

/**
 * Content pieces into the host's piece store: only those it does not hold yet go up, whichever
 * build or try left the others. `resumable`: the store is this user's (else a mktemp dir of one try,
 * removed on a failure). An io's own `pieceStore` (a test file's) is used as it is.
 */
export async function sendPieces(pieces: readonly NamedPiece[], io: RemoteDaemonUpdateIo): Promise<{ chunkDir: string; resumable: boolean; pieces: readonly NamedPiece[] }> {
  const own = io.pieceStore && STAGING.test(io.pieceStore) ? io.pieceStore : null
  const listed = await io.run(chunkDirCommand(own ?? PIECE_STORE, PIECE_LIST_LINES))
  const chunkDir = parseChunkDir(listed).directory
  if (!STAGING.test(chunkDir)) throw new Error('Invalid Walnut update staging directory')
  const resumable = own ? chunkDir === own : STORE_AS_MADE.test(chunkDir)
  const have = resumable ? parsePieceStore(listed) : new Set<string>()
  try {
    const done = await sendMissingPieces(pieces, have, (p) => io.piece!(p.gz, chunkDir, p.name), { window: io.pieceWindow })
    log.session.info('DaemonConnection: daemon upload pieces', {
      pieces: pieces.length, kept: done.kept, sent: done.sent, sentBytes: done.sentBytes,
      totalBytes: pieces.reduce((n, p) => n + p.gz.length, 0),
    })
  } catch (error) {
    if (!resumable) await removeStaging(io, chunkDir)
    throw error
  }
  return { chunkDir, resumable, pieces }
}
