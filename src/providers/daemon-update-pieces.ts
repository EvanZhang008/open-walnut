/**
 * The host's half of a daemon update sent as content pieces (content-pieces.ts): one store dir of
 * this user's under /tmp that keeps every piece by its name (`p_<sha256 of its gzip member>`)
 * across tries AND builds, the line that lists it, and the lines that join the pieces of one
 * update in order and prune the store to them.
 *
 * A piece file appears only whole: fs.writePart stages beside it and renames it into place once its
 * size and sha256 match (transfer-core.ts), so a name in the store is its bytes, and the listing
 * reads names only (no hash per file: a delta is a few thousand pieces). The joined file is still
 * checked against the payload's sha256 before anything is built from it, and a store that proves
 * wrong there is removed whole (daemon-service-update.ts).
 *
 * Shell only, on every host the update reaches: a glob, xargs, cat, grep -F (busybox included).
 */
import { createHash } from 'node:crypto'
import { STAGING_PREFIX } from './daemon-update-staging.js'
import { PIECE_NAME, type NamedPiece } from './content-pieces.js'

/** The store: one per user, its name of the same shape as a chunk dir (24 hex), so every sweep knows it. */
export const PIECE_STORE = `${STAGING_PREFIX}r${createHash('sha256').update('walnut-update-pieces-v1').digest('hex').slice(0, 24)}`

/** The update's list of its pieces in order, written into its own try dir. */
export const PIECE_LIST = 'pieces.list'

/** How many pieces go up at once: each is a few round trips, and the link's pace (link-upload-pace.ts) holds their bytes. */
export const PIECE_WINDOW = 4

/** The piece names the store listing answered (`HAS p_...` lines). */
export function parsePieceStore(output: string): Set<string> {
  const have = new Set<string>()
  for (const line of output.split('\n')) {
    const m = /^HAS (p_[0-9a-f]{64})\s*$/.exec(line.trim())
    if (m) have.add(m[1]!)
  }
  return have
}

/** The listing's lines for dir `$d` (already made and checked as this user's): one `HAS` line per piece, no process per file. */
export const PIECE_LIST_LINES = 'for f in "$d"/p_*; do [ -f "$f" ] && echo "HAS ${f##*/}"; done'

/**
 * The line that writes `gz` from the store's pieces in the list's order, then removes every piece
 * the list does not name (an older build's that this one no longer shares). The prune never fails
 * the line: a piece it could not remove costs only disk until the store goes.
 */
export function joinPiecesLine(store: string, list: string, gz: string): string {
  return `( cd ${store} && xargs cat < ${list} ) > ${gz} && { ( cd ${store} && for f in p_*; do echo "$f"; done | grep -vxF -f ${list} | xargs rm -f ) >/dev/null 2>&1 || true; }`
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
