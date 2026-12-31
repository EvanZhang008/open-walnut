/**
 * A daemon update's upload as 256 KB chunks of one gzip stream (daemon-service-update.ts), in a dir
 * on the host named by the daemon version and payload kind that outlives a dropped link: the line
 * that makes and lists it (and sweeps old ones), its answer, and the send of the chunks the host
 * does not hold yet. A host network machine's delta goes as content pieces instead
 * (daemon-update-pieces.ts), which also lists its store with chunkDirCommand.
 */
import { createHash } from 'node:crypto'
import type { RemoteDaemonUpdateIo } from './daemon-service-update.js'
import { MKTEMP_STAGING, STAGING, STAGING_PREFIX } from './daemon-update-staging.js'
import { log } from '../logging/index.js'

export const CHUNK_BYTES = 262_144

export function* slices(gz: Buffer): Generator<Buffer> {
  for (let at = 0; at < gz.length; at += CHUNK_BYTES) yield gz.subarray(at, at + CHUNK_BYTES)
}

/** The prefix of a chunk dir named by the daemon version it carries (chunkDirCommand). */
const RESUMABLE = `${STAGING_PREFIX}r`

/** A try's staging dir of this user's older than this is a dead update's: the next upload removes it. */
const STALE_STAGING_MINUTES = 24 * 60
/** Another version's chunk dir: an upload in progress writes into its dir every few seconds. */
const STALE_CHUNKS_MINUTES = 60
/** The find pattern of a chunk dir's name (a mktemp dir's 10 random characters never match it). */
const CHUNK_DIR_GLOB = `open-walnut-update.r${'[0-9a-f]'.repeat(24)}`

// `/tmp/`: on a Mac /tmp is a link, which find does not enter without the slash.
const sweep = (match: string, minutes: number) => `find /tmp/ -maxdepth 1 ${match} -user "$(id -u)" -mmin +${minutes} ! -name "\${d##*/}" -exec rm -rf {} + 2>/dev/null`
/** What updates before left there, but for the dir `$d` names. */
const SWEEP_LINES = [sweep(`-name '${CHUNK_DIR_GLOB}'`, STALE_CHUNKS_MINUTES), sweep(`-name 'open-walnut-update.*' ! -name '${CHUNK_DIR_GLOB}'`, STALE_STAGING_MINUTES)]

/** One try's staging dir (MKTEMP_STAGING) for a file that needs no chunk dir, with the same sweep of what tries before left. */
export const SWEPT_STAGING = ['d=', ...SWEEP_LINES, MKTEMP_STAGING].join('; ')

/** The listing lines a dir's kind of upload reads: `"$d"` is the dir, made and checked as this user's. */
const CHUNK_LIST_LINES = 'for f in "$d"/chunk_*; do [ -f "$f" ] && echo "HAVE ${f##*/} $(wc -c < "$f") $(h "$f" | cut -c1-64)"; done'

/**
 * The upload's chunks go into a dir named by the daemon version they carry, kept when the link
 * drops mid-upload, so the next try sends only the chunks the host does not hold yet (2026-11-18:
 * home-pc's link carried about 30 KB/s; each try of a 50 MB daemon was cut, and began again from
 * the first chunk, so the update never landed). The line answers each chunk's size and sha256,
 * and only a chunk whose both match is kept: two builds of one daemon version need not hold the
 * same bytes (bun's compile stamps one, and a Walnut file carries the whole server, which every
 * commit changes), so a rebuild keeps what still matches and sends the rest again.
 * A dir someone else made, or a link in its place, is never used: a fresh mktemp dir then, as
 * before. The same line removes this user's chunk dirs of other versions an hour old, and the
 * try dirs of updates a day old (a piece store too: its name is no chunk dir's).
 * `listLines`: another listing of the dir (a piece store's, daemon-update-pieces.ts). `dir` may
 * name the user in the shell (`$(id -u)`): the answer's DIR line is the dir as made.
 */
export function chunkDirCommand(dir: string, listLines = CHUNK_LIST_LINES): string {
  return [
    `d=${dir}; umask 077`,
    ...SWEEP_LINES,
    `mkdir "$d" 2>/dev/null`,
    // A Mac has no sha256sum: shasum there, as the reassembly check does.
    'h() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi; }',
    `if [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] && chmod 700 "$d"; then echo "DIR $d"; ${listLines}; else echo "DIR $(mktemp -d ${STAGING_PREFIX}XXXXXXXXXX)"; fi`,
    // A dir with no chunks yet ends the loop on a false test: the line still answered.
    'true',
  ].join('; ')
}

/** A chunk file already on the host: its size and sha256. */
export interface HeldChunk { size: number; sha256: string }

/** The chunk dir the line answered and each chunk file already in it. */
export function parseChunkDir(output: string): { directory: string; have: Map<string, HeldChunk> } {
  const lines = output.split('\n').map((line) => line.trim())
  const directory = [...lines].reverse().find((line) => line.startsWith('DIR '))?.slice(4).trim() ?? ''
  const have = new Map<string, HeldChunk>()
  for (const line of lines) {
    const m = /^HAVE (chunk_\d{4}) +(\d+) +([0-9a-f]{64})$/.exec(line)
    if (m) have.set(m[1]!, { size: Number(m[2]), sha256: m[3]! })
  }
  return { directory, have }
}

/** Whether the host's chunk holds exactly these bytes. */
function holds(held: HeldChunk | undefined, chunk: Buffer): boolean {
  return held?.size === chunk.length && held.sha256 === createHash('sha256').update(chunk).digest('hex')
}

const chunkName = (index: number) => `chunk_${String(index).padStart(4, '0')}`

export type PayloadKind = 'binary' | 'gz' | 'delta'

/** A chunk dir's name: one per daemon version and payload kind (chunkDirCommand). */
export function chunkDirName(version: string, kind: PayloadKind): string {
  return `${RESUMABLE}${createHash('sha256').update(`${version}\0${kind}`).digest('hex').slice(0, 24)}`
}

export async function removeStaging(io: Pick<RemoteDaemonUpdateIo, 'run'>, directory: string): Promise<void> {
  if (STAGING.test(directory)) await io.run(`rm -rf ${directory}`, 15_000).catch(() => {})
}

/** The 256 KB chunks of one gzip stream, in a dir named by the version and kind: those the host holds are kept by index and sha256. */
export async function sendChunks(
  payload: { kind: PayloadKind; chunks: AsyncIterable<unknown> | Iterable<Buffer> }, expectedVersion: string, io: RemoteDaemonUpdateIo,
): Promise<{ chunkDir: string; resumable: boolean; files: string[] }> {
  // Named by the version and the payload's kind, not its checksum: one dir per version on the
  // host whatever the build, and holds() keeps only the chunks that match this one.
  const named = chunkDirName(expectedVersion, payload.kind)
  const { directory: chunkDir, have } = parseChunkDir(await io.run(chunkDirCommand(named)))
  if (!STAGING.test(chunkDir)) throw new Error('Invalid Walnut update staging directory')
  // Not this name: a mktemp dir (the name was another user's), used as one try's dir as before.
  const resumable = chunkDir === named
  const files: string[] = []
  let index = 0, kept = 0
  for await (const data of payload.chunks) {
    const chunk = data as Buffer
    const name = chunkName(index)
    files.push(`${chunkDir}/${name}`)
    if (holds(have.get(name), chunk)) { kept++; index++; continue }
    let sent = false
    // The same name on a retry: a write that lands late holds the same bytes.
    for (let attempt = 0; attempt < 3 && !sent; attempt++) sent = await io.chunk(chunk, chunkDir, index)
    if (!sent) {
      // The chunks sent so far stay on the host for the next try; a plain mktemp dir does not.
      if (!resumable) await removeStaging(io, chunkDir)
      throw new Error('The Walnut update upload failed; the installed service was not changed')
    }
    index++
  }
  if (kept) log.session.info('DaemonConnection: daemon upload resumed', { kept, of: index })
  return { chunkDir, resumable, files }
}
