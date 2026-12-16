/**
 * Send a new walnut file to a host as the blocks that differ from the file its
 * daemon slot already holds (the previous build), instead of the whole file.
 *
 * Two consecutive builds share most of their bytes at the same offsets: the
 * bun runtime at the front never moves, and only the bundle behind it changes.
 * Measured on clouddev 2026-11-03, two builds 74 minutes apart: 417 of 514
 * blocks of 256 KB identical, so 12 MB of gz to send instead of 65 MB (that
 * deploy's upload took 260 s through a relay that cuts every SSH connection
 * after about 5 MB, one 256 KB chunk per connection).
 *
 * The host hashes its file block by block (blockHashScript), this side reads
 * the new file's blocks from its gz, and the blocks that differ go up as ONE gz
 * of their bytes in order (DaemonConnection.uploadFile: resumable, lanes, sha
 * checked). The host then builds the new file from its old blocks and the sent
 * ones (slotDeltaInstallScript, daemon-file-slot.ts), checks it by sha256
 * against the whole file's, and moves it in. Anything that does not fit (no
 * file in the slot, no sha256 tool, most blocks changed) answers null here and
 * the whole file is sent as before.
 */
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { shq } from './remote-sh.js'
import { sha256Hex } from './upload-resume.js'
import { log } from '../logging/index.js'
import { createPieceCutter, createPieceNamer, namePiece, piecesSha256, type NamedPiece } from './content-pieces.js'
import { sharedDeltaPlans, type DeltaPlanShare } from './delta-plan-share.js'

/** One block, the unit compared and sent. */
export const DELTA_BLOCK_BYTES = 262_144
/** Raw bytes cut into pieces and waiting for their gzip past which the unpacking pauses. */
const PIECE_BACKLOG_BYTES = 8 * 1024 * 1024
/** More than this share of blocks changed: the whole file is sent (a delta saves too little). */
export const DELTA_MAX_CHANGED_SHARE = 0.6

/**
 * The host's side, first step: the size of `base` and the sha256 of each of
 * its blocks, as `size=<n>` then `b <index> <hex>` lines, then `delta=hashed`.
 * `delta=nobase`, `delta=nosha` or `delta=nogzip` when it cannot help. POSIX
 * sh (busybox included); one dd and one hash per block.
 */
export function blockHashScript(base: string): string {
  const q = shq(base)
  return [
    `[ -f ${q} ] || { echo delta=nobase; exit 0; }`,
    'command -v gzip >/dev/null 2>&1 || { echo delta=nogzip; exit 0; }',
    'if command -v sha256sum >/dev/null 2>&1; then W_H="sha256sum"; elif command -v shasum >/dev/null 2>&1; then W_H="shasum -a 256"; else echo delta=nosha; exit 0; fi',
    `W_SIZE=$(wc -c < ${q} | tr -d ' ')`,
    'echo "size=$W_SIZE"',
    `W_N=$(( (W_SIZE + ${DELTA_BLOCK_BYTES} - 1) / ${DELTA_BLOCK_BYTES} ))`,
    'W_I=0',
    'while [ "$W_I" -lt "$W_N" ]; do',
    `  W_SUM=$(dd if=${q} bs=${DELTA_BLOCK_BYTES} skip=$W_I count=1 2>/dev/null | $W_H | awk '{print $1}')`,
    '  [ -n "$W_SUM" ] || { echo delta=nosha; exit 0; }',
    '  echo "b $W_I $W_SUM"',
    '  W_I=$((W_I + 1))',
    'done',
    'echo delta=hashed',
  ].join('\n')
}

/** blockHashScript's answer: the base's block hashes in order, or null when it cannot help. */
export function parseBlockHashes(out: string): { size: number; hashes: string[] } | null {
  if (!/^delta=hashed\s*$/m.test(out)) return null
  const size = /^size=(\d+)\s*$/m.exec(out)
  if (!size) return null
  const hashes: string[] = []
  for (const line of out.split('\n')) {
    const m = /^b (\d+) ([0-9a-f]{64})\s*$/.exec(line)
    if (!m) continue
    if (Number(m[1]) !== hashes.length) return null
    hashes.push(m[2])
  }
  const expected = Math.ceil(Number(size[1]) / DELTA_BLOCK_BYTES)
  return hashes.length === expected ? { size: Number(size[1]), hashes } : null
}

export interface WalnutFileDelta {
  /** Blocks of the new file. */
  blocks: number
  /** Indexes of the blocks that differ from the base, ascending (their bytes are `payload`, in this order). */
  changed: number[]
  /** gz of the changed blocks' bytes, one after another (null when cut into `pieces`). */
  payload: Buffer | null
  /**
   * With `pieces`: the changed blocks' bytes cut by content (content-pieces.ts), each its own gzip
   * member, in order; their members one after another unpack to what `payload` would.
   */
  pieces: NamedPiece[] | null
  /** The sha256 of `payload`, or of the pieces' members one after another. */
  payloadSha256: string
  /** The new file's raw size. */
  size: number
  /** The new file's sha256: what the host checks the file it builds against. */
  sha256: string
}

/** Where a plan reports what it holds and copies (both optional). */
export interface DeltaPlanMeters {
  /** pieces: cut by content (content-pieces.ts), else one gzip stream. */
  pieces?: boolean
  /** The heavy buffer job it runs as (heavy-buffers.ts): its bytes follow what the plan holds. */
  job?: { bytes: number }
  /** Called with the bytes of each copy the plan makes of the file's bytes (a guard test counts them). */
  copied?: (bytes: number) => void
}

/**
 * The delta from a base with `baseHashes` to the file in `gz`: null when more
 * than DELTA_MAX_CHANGED_SHARE of its blocks changed (decided as soon as that
 * many differ, from the size the gz trailer records). Off the event loop where
 * it matters (gunzip and gzip on the thread pool, hashing a chunk per step),
 * and the changed blocks go straight into the payload's gzip, so only the
 * compressed payload is held.
 *
 * No copy of a block: the unpacked chunks are hashed where they lie (a block that spans chunks
 * hashes its parts in turn), an unchanged block's parts are dropped, and a changed block's parts go
 * on as views of those chunks (a stream never reuses a chunk it emitted). 2026-12-16: each block
 * was copied twice (a concat of the chunks, then a copy of the block), 345 MB of copies for a
 * 172.5 MB file, three plans at once.
 */
export async function planWalnutFileDelta(gz: Buffer, baseHashes: readonly string[], opts: DeltaPlanMeters = {}): Promise<WalnutFileDelta | null> {
  // ISIZE: the raw size mod 2^32 (a walnut file is far below 4 GB).
  const rawSize = gz.length >= 18 ? gz.readUInt32LE(gz.length - 4) : 0
  const limit = Math.ceil(rawSize / DELTA_BLOCK_BYTES) * DELTA_MAX_CHANGED_SHARE
  const changed: number[] = []
  const out: Buffer[] = []
  // Pieces: gzipped on the thread pool a few at a time as they are cut, kept in order; the unpacking
  // pauses while PIECE_BACKLOG_BYTES wait for it. Else one gzip stream.
  const cutter = opts.pieces ? createPieceCutter(undefined, opts.copied) : null
  let gunzip: zlib.Gunzip | null = null
  const namer = cutter ? createPieceNamer({ lowBytes: PIECE_BACKLOG_BYTES / 4, onLow: () => { if (gunzip?.isPaused()) gunzip.resume() } }) : null
  const zip = cutter ? null : zlib.createGzip()
  let held = 0
  const hold = (bytes: number): void => { held += bytes; if (opts.job) opts.job.bytes = gz.length + held }
  zip?.on('data', (c: Buffer) => { out.push(c); hold(c.length) })
  const zipped = zip ? new Promise<void>((resolve, reject) => { zip.on('end', resolve); zip.on('error', reject) }) : Promise.resolve()
  let blocks = 0
  let size = 0
  let tooMany = false
  const whole = crypto.createHash('sha256')
  /** The block being read: its parts (views of the unpacked chunks), their bytes, and its hash so far. */
  let parts: Buffer[] = []
  let partBytes = 0
  let blockHash = crypto.createHash('sha256')
  const endBlock = (): void => {
    const i = blocks++
    size += partBytes
    const sum = blockHash.digest('hex')
    const mine = parts
    parts = []
    partBytes = 0
    blockHash = crypto.createHash('sha256')
    if (baseHashes[i] === sum) return
    changed.push(i)
    if (changed.length > limit) { tooMany = true; return }
    for (const part of mine) {
      if (cutter) for (const piece of cutter.push(part)) namer!.add(piece)
      else zip!.write(part)
    }
  }
  const take = (chunk: Buffer): void => {
    let at = 0
    while (at < chunk.length && !tooMany) {
      const part = chunk.subarray(at, at + DELTA_BLOCK_BYTES - partBytes)
      at += part.length
      whole.update(part)
      blockHash.update(part)
      parts.push(part)
      partBytes += part.length
      if (partBytes === DELTA_BLOCK_BYTES) endBlock()
    }
  }
  await new Promise<void>((resolve, reject) => {
    const unpack = zlib.createGunzip()
    gunzip = unpack
    unpack.on('data', (chunk: Buffer) => {
      if (tooMany) return
      take(chunk)
      if (tooMany) { unpack.destroy(); resolve(); return }
      if (namer && namer.backlogBytes > PIECE_BACKLOG_BYTES) unpack.pause()
    })
    unpack.on('end', () => {
      if (partBytes > 0 && !tooMany) endBlock()
      resolve()
    })
    unpack.on('error', reject)
    unpack.end(gz)
  })
  zip?.end()
  await zipped
  if (cutter && !tooMany) for (const piece of cutter.end()) namer!.add(piece)
  if (tooMany || blocks === 0 || changed.length > blocks * DELTA_MAX_CHANGED_SHARE) {
    // Pieces not gzipped yet when the count ran over are dropped; those gzipping settle, never read.
    namer?.cancel()
    await namer?.done().catch(() => {})
    return null
  }
  const pieces = namer ? await namer.done() : null
  // No block changed: one empty member, so the host still unpacks a gzip (an empty file is none).
  if (pieces && pieces.length === 0) pieces.push(await namePiece(Buffer.alloc(0)))
  if (pieces) {
    hold(pieces.reduce((n, p) => n + p.gz.length, 0))
    return { blocks, changed, payload: null, pieces, payloadSha256: await piecesSha256(pieces), size, sha256: whole.digest('hex') }
  }
  const payload = out.length === 1 ? out[0]! : Buffer.concat(out)
  const payloadSha256 = await sha256Hex(payload)
  return { blocks, changed, payload, pieces: null, payloadSha256, size, sha256: whole.digest('hex') }
}

/** The process's plans, one per new file and old file however many hosts ask (delta-plan-share.ts). */
const plans = (): DeltaPlanShare => sharedDeltaPlans((gz, hashes, o) => planWalnutFileDelta(gz, hashes, o))

/**
 * Hash `base` on the host (`run` runs a line there) and plan the delta of `gz`'s file from it;
 * null when a delta does not fit or anything on the way fails: the whole file goes then.
 * `gz` is asked for only once the host answered, so a host with no base costs no read.
 * Hosts with the same base asking for the same file share one plan (`gzSha256`: the gz's sum when
 * the caller has it, else it is taken here). WALNUT_DAEMON_DELTA=0 turns deltas off.
 */
export async function planDeltaAgainst(
  run: (command: string, timeoutMs: number) => Promise<string>, base: string, gz: () => Buffer | Promise<Buffer>,
  opts: { pieces?: boolean; gzSha256?: string; share?: DeltaPlanShare } = {},
): Promise<{ plan: WalnutFileDelta; baseSize: number } | null> {
  if (process.env.WALNUT_DAEMON_DELTA === '0') return null
  try {
    const hashed = parseBlockHashes(await run(blockHashScript(base), 120_000))
    if (!hashed) return null
    const plan = await (opts.share ?? plans()).plan(await gz(), hashed.hashes, { pieces: opts.pieces, gzSha256: opts.gzSha256 })
    return plan ? { plan, baseSize: hashed.size } : null
  } catch (error) {
    log.session.warn('walnut file delta: could not plan; the whole file goes', { base, error: (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 200) })
    return null
  }
}

/** Where the new file is built from: the old one's blocks and the sent ones. */
export interface DeltaAssembly {
  /** The file the host holds (its blocks were hashed). */
  base: string
  /** The sent blocks, unpacked, one after another. */
  raw: string
  /** The new file, written here. */
  out: string
  blocks: number
  changed: readonly number[]
  blockBytes: number
}

/**
 * The sh lines that write `out` from `base` and `raw`: block i is the next of
 * `raw` when `changed` lists it, else block i of `base`. `fail(why)` is the
 * line a failed write runs (it must exit). One dd per block; POSIX sh.
 */
export function deltaAssemblyLines(a: DeltaAssembly, fail: (why: string) => string): string[] {
  const { blocks, changed, blockBytes } = a
  if (!Number.isSafeInteger(blocks) || blocks <= 0 || !Number.isSafeInteger(blockBytes) || blockBytes <= 0) throw new Error('bad delta shape')
  if (changed.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= blocks)) throw new Error('bad delta block index')
  const out = shq(a.out)
  return [
    `: > ${out} || ${fail('cannot write the file built from its delta')}`,
    `W_D=' ${changed.join(' ')} '`,
    'W_I=0; W_K=0',
    `while [ "$W_I" -lt ${blocks} ]; do`,
    '  case "$W_D" in',
    `    *" $W_I "*) dd if=${shq(a.raw)} bs=${blockBytes} skip=$W_K count=1 2>/dev/null >> ${out} || ${fail('cannot build the walnut file from its delta')}; W_K=$((W_K + 1)) ;;`,
    `    *) dd if=${shq(a.base)} bs=${blockBytes} skip=$W_I count=1 2>/dev/null >> ${out} || ${fail('cannot build the walnut file from its delta')} ;;`,
    '  esac',
    '  W_I=$((W_I + 1))',
    'done',
  ]
}
