import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import type { DaemonServiceScope } from './daemon-service-manager.js'
import { OVER_BUSY_FLAG } from './daemon-over-busy.js'
import type { UpdateTail } from './daemon-update-tail.js'
import { runDetachedUpdate, shq, type NetUpdateIoOptions } from './daemon-net-update-io.js'
import { judgeServiceUpdate, sshUpdateHost } from './daemon-update-readback.js'
import { log } from '../logging/index.js'
import { DaemonUpdateStageError, MKTEMP_STAGING, STAGING } from './daemon-update-staging.js'
import { DELTA_BLOCK_BYTES, deltaAssemblyLines, planDeltaAgainst } from './walnut-file-delta.js'
import { remoteSha256Command } from './upload-resume.js'
import { hostUpdateHandoverWanted, serviceLauncherWanted } from './service-launcher-flag.js'
import { serviceSetWords, type SetAsk } from './service-set-leader.js'
import { parseServiceSetLine } from './service-set.js'
import { clearPiecesLine, joinPiecesLine, PIECE_LIST, pieceListBytes, sendPieces } from './daemon-update-pieces.js'
import { CHUNK_BYTES, chunkDirName, removeStaging, sendChunks, slices, SWEPT_STAGING, type PayloadKind } from './daemon-update-chunks.js'
import type { NamedPiece } from './content-pieces.js'
import { removeTree } from '../utils/remove-tree.js'

// Judged and read in daemon-update-readback.ts, which tests do not replace with a double.
export { judgeServiceUpdate, sshUpdateHost }
export { chunkDirCommand, parseChunkDir, type HeldChunk } from './daemon-update-chunks.js'

/** One service update: the line to run, its dir, the executable, the scope, and the build it installs. */
export interface ServiceUpdateSpec {
  command: string; directory: string | null; executable: string; scope: 'user' | 'cron'; build?: string
  /** The service set the update is for, when the leader knows it (service-set-leader.ts): the tail watches that set's service. */
  set?: string
}

/** Bytes this process can put together when they are read, and how many they are. */
export interface HeldBytes { size: number; read(): Buffer }

export interface RemoteDaemonUpdateIo {
  run(command: string, timeoutMs?: number): Promise<string>
  chunk(data: Buffer, directory: string, index: number): Promise<boolean>
  /**
   * Write one file `name` into `directory`, whole (a content piece, daemon-update-pieces.ts). Only an
   * io whose writes are cheap and paced has it (the host network's, each a few fs.writePart frames):
   * a delta then goes up as pieces the host keeps across builds. Absent (SSH: one connection per
   * chunk): the 256 KB chunks of one gzip stream, as before.
   */
  piece?(data: Buffer, directory: string, name: string): Promise<boolean>
  /**
   * The host's way to big files that does not go over this machine's uplink (a task pod's:
   * core/pods/pod-delivery.ts). `build`: the unpacked executable of that sha256, from another machine
   * that runs it. `bytes`: these bytes, uploaded once for every host that asks for the same; only that
   * upload reads them, so a hundred hosts waiting for it hold no copy each. Each puts the file at
   * `to`, checked, or answers false and it goes up the usual way.
   */
  cloud?: { build(to: string, sha256: string): Promise<boolean>; bytes(to: string, sha256: string, bytes: HeldBytes): Promise<boolean> }
  /** How many pieces go up at once (PIECE_WINDOW by default). */
  pieceWindow?: number
  /** The host's piece store (PIECE_STORE by default; a test file keeps one of its own). */
  pieceStore?: string
  /**
   * Run the final `walnut daemon update` line and answer what it printed (its JSON) and
   * what the tail found after it (daemon-update-tail.ts). Absent (SSH): the same detached
   * runner on the host (runDetachedUpdate), its script written and its record read with
   * `run`. The host network's io (daemon-net-update-io.ts) writes and reads with the
   * daemon's own file commands.
   */
  serviceUpdate?(update: ServiceUpdateSpec): Promise<{ output: string; tail: UpdateTail | null; head?: string }>
  /** The detached runner's clocks for the SSH path; tests shorten them. */
  detached?: NetUpdateIoOptions
}

const VERSION = /^walnut-daemon-[a-zA-Z0-9]+$/
const REMOTE_PATH = /^\/[A-Za-z0-9._/-]+$/

/**
 * How a host executable names the daemon build it carries. The daemon binary
 * ignores the `__daemon` word; the compiled walnut file routes it to the
 * daemon (its plain `--version` is the CLI's), so one command reads both.
 */
export const DAEMON_VERSION_ARGS = '__daemon --version'

/**
 * What a service install or update runs on the host: an executable already
 * there (the daemon slot) when it is this build, else this build's daemon
 * binary, uploaded. A compiled Mac has no separate daemon binary: its source is
 * the host's walnut file, which the daemon deploy put in the slot.
 */
export interface ServiceDaemonSource {
  binary: string | null
  existing?: string
  /**
   * This build's daemon already gzipped, sent as it is (no copy here, no unpacking on
   * this side): a compiled Mac's walnut file for the host's target (host-file.ts), for a
   * host it has no SSH to (daemon-net-update.ts). The host checks it like an upload of
   * `binary`: its sha256, then its `__daemon --version`.
   */
  gz?: Buffer
  /** sha256 of the file `gz` unpacks to: a host with a way of its own to that file (RemoteDaemonUpdateIo.cloud) asks for it by this. */
  sha256?: string
  /**
   * The file the host's service runs now (hello `serviceExecutable`): an upload sends only
   * the blocks of this build that differ from it (planHostDelta).
   */
  base?: string | null
}

/** Printed by the reassembly line when the chunks do not add up to the payload. */
const CHUNKS_WRONG = 'WALNUT_STAGE_MISMATCH'
/** Printed by a delta's build when its base proved to differ from the file that was hashed. */
const BASE_WRONG = 'WALNUT_STAGE_BASE_DIFFERS'
/** The line that prints `marker` on both streams and fails the build. */
const failWith = (marker: string) => `{ echo ${marker}; echo ${marker} >&2; exit 1; }`

/** A chunk at a time, with a turn between, so a 30 MB payload never holds the event loop. */
async function sha256Of(payload: { file: string } | { gz: Buffer }): Promise<string> {
  const hash = createHash('sha256')
  const parts: AsyncIterable<unknown> | Iterable<Buffer> = 'gz' in payload ? slices(payload.gz) : fs.createReadStream(payload.file, { highWaterMark: CHUNK_BYTES })
  for await (const data of parts) {
    hash.update(data as Buffer)
    await new Promise((resolve) => setImmediate(resolve))
  }
  return hash.digest('hex')
}

/** What a failed reassembly proved wrong: the chunks, a delta's base, or nothing (the link failed, and they stay). */
function provedWrong(error: unknown): 'chunks' | 'base' | null {
  const e = error as { message?: unknown; stdout?: unknown; stderr?: unknown } | null
  const said = [e?.message, e?.stdout, e?.stderr].filter((x): x is string => typeof x === 'string').join('\n')
  return said.includes(BASE_WRONG) ? 'base' : said.includes(CHUNKS_WRONG) ? 'chunks' : null
}

/** The chunk dirs a version's uploads use, one per payload kind. */
const versionDirs = (version: string): string[] => (['binary', 'gz', 'delta'] as const).map((kind) => chunkDirName(version, kind))

/**
 * After an update is applied: every chunk dir of its version goes (a whole file's a cut fallback
 * left, too), and when its upload was pieces (`chunks` is their store), the pieces its list in
 * `directory` names, before that dir goes (daemon-update-pieces.ts clearPiecesLine).
 */
async function removeVersionChunks(io: RemoteDaemonUpdateIo, version: string, chunks: string | null, directory: string | null): Promise<void> {
  const dirs = versionDirs(version)
  const pieces = chunks && directory && STAGING.test(chunks) && !dirs.includes(chunks) ? `; ${clearPiecesLine(chunks, `${directory}/${PIECE_LIST}`)}` : ''
  await io.run(`rm -rf ${dirs.join(' ')}${pieces}`, 15_000).catch(() => {})
}

/** One payload the host turns into the executable: its gz chunks, their sha256, and how it is built. */
interface StagePayload {
  /** Names the chunk dir with the version: one dir per kind, so a delta never feeds a whole file. */
  kind: PayloadKind
  chunks: AsyncIterable<unknown> | Iterable<Buffer>
  /** Instead of `chunks`: content pieces, kept in the host's piece store by name (daemon-update-pieces.ts). */
  pieces?: readonly NamedPiece[]
  checksum: string
  /** The payload's bytes in one, where they are in memory already (RemoteDaemonUpdateIo.cloud). */
  held?: HeldBytes
  /** The sh that turns the checked gz (`gz`) into `executable`; a base that proves to differ prints BASE_WRONG. */
  build(gz: string, executable: string, directory: string): string
  timeoutMs: number
}

/** The upload did not add up to this build: its chunks, a delta's base, or the version it prints. */
class StagedWrongError extends Error {
  constructor(message: string, readonly why: 'chunks' | 'base' | 'version') { super(message) }
}

/** Bases a delta built wrong from, with the version: the next try sends the whole file (a few at most). */
const deltaBuiltWrong = new Set<string>()

/** The whole gz, unpacked as it is. */
const unpackWhole = (gz: string, executable: string): string => `gzip -dc ${gz} > ${executable} && rm -f ${gz}`

/**
 * Put this build's daemon binary (or its gz) on the host in a private temp dir,
 * checked byte for byte and by its own `--version`. The service command then copies
 * it into the install root's versions, so the dir is removed afterwards. The chunks
 * travel through their own dir (chunkDirCommand), which outlives a dropped link.
 * With `base` (the file the host's service runs now) only the blocks that differ from
 * it go up (planHostDelta), and the host builds the new file from both; a delta that
 * does not fit sends the whole file, and one that builds wrong sends it at once after.
 */
async function stageRemoteDaemonBinary(
  payload: { binary: string } | { gz: Buffer; sha256?: string }, expectedVersion: string, io: RemoteDaemonUpdateIo, base?: string | null,
): Promise<{ executable: string; directory: string; chunks: string | null }> {
  const ready = io.cloud ? await takeFromCloud('binary' in payload ? await sha256Of({ file: payload.binary }) : payload.sha256, expectedVersion, io) : null
  if (ready) return ready
  const temporary = 'binary' in payload ? await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-service-update-')) : null
  try {
    let whole: StagePayload
    let gz: () => Buffer | Promise<Buffer>
    if ('binary' in payload) {
      const compressed = path.join(temporary!, 'daemon.gz')
      await pipeline(fs.createReadStream(payload.binary), createGzip(), fs.createWriteStream(compressed, { mode: 0o600, flags: 'wx' }))
      // Opened when the upload reads it: a staging dir refused first removes `temporary`,
      // and a stream opened already would then fail with no one listening.
      whole = {
        kind: 'binary', checksum: await sha256Of({ file: compressed }), build: unpackWhole, timeoutMs: 30_000,
        chunks: { [Symbol.asyncIterator]: () => fs.createReadStream(compressed, { highWaterMark: CHUNK_BYTES })[Symbol.asyncIterator]() },
      }
      // Read only once the host answered its blocks' hashes, and dropped after the plan.
      gz = () => fsp.readFile(compressed)
    } else {
      const bytes = payload.gz
      gz = () => bytes
      whole = { kind: 'gz', checksum: await sha256Of({ gz: bytes }), chunks: slices(bytes), held: { size: bytes.length, read: () => bytes }, build: unpackWhole, timeoutMs: 30_000 }
    }
    const tried = `${base}\0${expectedVersion}`
    // The gz's sum keys the plan every host with the same base shares (delta-plan-share.ts).
    const delta = base && !deltaBuiltWrong.has(tried) ? await planHostDelta(io, base, gz, whole.checksum) : null
    if (delta) {
      try {
        return await sendAndBuild(delta, expectedVersion, io)
      } catch (error) {
        if (!(error instanceof StagedWrongError) || error.why !== 'base') throw error
        if (deltaBuiltWrong.size > 32) deltaBuiltWrong.clear()
        deltaBuiltWrong.add(tried)
        log.session.warn('DaemonConnection: daemon update delta built wrong on the host; sending the whole file', { base })
      }
    }
    return await sendAndBuild(whole, expectedVersion, io)
  } finally {
    if (temporary) await removeTree(temporary)
  }
}

/**
 * The blocks of `gz`'s file that differ from `base` on the host (walnut-file-delta.ts),
 * as a payload whose build reads the rest from `base`; null when it does not fit (no
 * such file, no sha256 tool, an answer cut short, most blocks changed, a JS daemon's
 * runtime). Two builds of one Walnut share most blocks at the same offsets, so a delta
 * sends far less gz than the whole file, which matters most over a slow link.
 */
async function planHostDelta(io: RemoteDaemonUpdateIo, base: string, gz: () => Buffer | Promise<Buffer>, gzSha256: string): Promise<StagePayload | null> {
  // A JS daemon's service runs node or bun: nothing of a walnut file to share.
  // Quoted wherever it goes: a Mac's install root has spaces (Application Support/Open Walnut).
  if (!base.startsWith('/') || base.length > 1024 || /[\u0000-\u001f]/.test(base) || /(^|\/)(node|bun)$/.test(base)) return null
  // Pieces where the io writes cheap paced files (the host network's); WALNUT_DAEMON_PIECES=0: one gzip stream.
  const pieces = !!io.piece && process.env.WALNUT_DAEMON_PIECES !== '0'
  const planned = await planDeltaAgainst((command, timeoutMs) => io.run(command, timeoutMs), base, gz, { pieces, gzSha256 })
  if (!planned) return null
  const { plan, baseSize } = planned
  const payloadBytes = plan.pieces ? plan.pieces.reduce((n, p) => n + p.gz.length, 0) : plan.payload?.length ?? 0
  log.session.info('DaemonConnection: daemon update goes up as a delta', {
    blocks: plan.blocks, changed: plan.changed.length, payloadBytes, ...(plan.pieces ? { pieces: plan.pieces.length } : {}),
  })
  const baseWrong = failWith(BASE_WRONG)
  return {
    kind: 'delta', checksum: plan.payloadSha256, timeoutMs: 180_000,
    ...(plan.pieces ? { pieces: plan.pieces, chunks: [], held: { size: payloadBytes, read: () => Buffer.concat(plan.pieces!.map((p) => p.gz)) } } : { chunks: slices(plan.payload!), held: { size: payloadBytes, read: () => plan.payload! } }),
    build: (deltaGz, executable, directory) => {
      const raw = `${directory}/delta.raw`
      const lines = [
        // A base that changed or went since it was hashed builds wrong: the whole file then.
        `[ "$(wc -c < ${shq(base)} 2>/dev/null | tr -d ' ')" = '${baseSize}' ] || ${baseWrong}`,
        `gzip -dc ${deltaGz} > ${raw} || exit 1`,
        `rm -f ${deltaGz}`,
        // A write that fails (a full disk) keeps the chunks for the next try.
        ...deltaAssemblyLines({ base, raw, out: executable, blocks: plan.blocks, changed: plan.changed, blockBytes: DELTA_BLOCK_BYTES }, () => 'exit 1'),
        `rm -f ${raw}`,
        // `$( (` with a space: dash reads `$((` as arithmetic (2026-11-19, CI's /bin/sh).
        `[ "$( ${remoteSha256Command(executable)} )" = '${plan.sha256}' ] || ${baseWrong}`,
      ]
      return `{\n${lines.join('\n')}\n}`
    },
  }
}

/** This build's executable from another machine that runs it, in a staging dir of its own; null: it is sent from here. */
async function takeFromCloud(sha256: string | undefined, expectedVersion: string, io: RemoteDaemonUpdateIo): Promise<{ executable: string; directory: string; chunks: null } | null> {
  if (!sha256) return null
  const directory = (await io.run(SWEPT_STAGING)).trim()
  if (!STAGING.test(directory)) throw new Error('Invalid Walnut update staging directory')
  const executable = `${directory}/daemon`
  try {
    if (await io.cloud!.build(executable, sha256)) {
      const said = await io.run(`chmod 700 ${executable} && ${executable} ${DAEMON_VERSION_ARGS}`, 30_000)
      if (said.trim().split('\n').pop()?.trim() === expectedVersion) return { executable, directory, chunks: null }
    }
  } catch (error) {
    await removeStaging(io, directory)
    throw error
  }
  await removeStaging(io, directory)
  return null
}

/** `payload` as `daemon.gz` in a staging dir of its own, by the host's own way to big files; null: it is sent the usual way. */
async function sendThroughCloud(payload: StagePayload, io: RemoteDaemonUpdateIo): Promise<string | null> {
  if (!io.cloud || !payload.held) return null
  const directory = (await io.run(SWEPT_STAGING)).trim()
  if (!STAGING.test(directory)) throw new Error('Invalid Walnut update staging directory')
  const there = await io.cloud.bytes(`${directory}/daemon.gz`, payload.checksum, payload.held).catch(() => false)
  if (there) return directory
  await removeStaging(io, directory)
  return null
}

/** Send `payload`'s chunks (those the host does not hold yet) and build the executable from them. */
async function sendAndBuild(payload: StagePayload, expectedVersion: string, io: RemoteDaemonUpdateIo): Promise<{ executable: string; directory: string; chunks: string | null }> {
  const direct = await sendThroughCloud(payload, io)
  const sent = direct ? { chunkDir: direct, resumable: false, files: [] as string[] } : payload.pieces && io.piece ? await sendPieces(payload.pieces, io) : await sendChunks(payload, expectedVersion, io)
  const { chunkDir, resumable } = sent
  const directory = resumable ? (await io.run(MKTEMP_STAGING)).trim() : chunkDir
  if (!STAGING.test(directory)) throw new Error('Invalid Walnut update staging directory')
  const gz = `${directory}/daemon.gz`
  const executable = `${directory}/daemon`
  // A Mac has no sha256sum (a host that joined over the host network may be one): shasum then.
  const line = `printf '%s  %s\\n' '${payload.checksum}' '${gz}'`
  const check = `{ if command -v sha256sum >/dev/null 2>&1; then ${line} | sha256sum -c - >/dev/null; else ${line} | shasum -a 256 -c - >/dev/null; fi; }`
  const verify = `{ ${check} || ${failWith(CHUNKS_WRONG)}; }`
  // What the build proved wrong, set inside the run's callback too (an object, so no narrowing hides it).
  const proof: { wrong: StagedWrongError['why'] | null } = { wrong: null }
  try {
    // Pieces: their list goes into this try's dir, and the join reads them from the store in its order.
    if ('pieces' in sent && !(await io.piece!(pieceListBytes(sent.pieces), directory, PIECE_LIST))) {
      throw new Error('The Walnut update upload failed; the installed service was not changed')
    }
    const join = 'pieces' in sent ? joinPiecesLine(chunkDir, `${directory}/${PIECE_LIST}`, gz) : direct ? 'true' : `cat ${sent.files.join(' ')} > ${gz}`
    const version = await io.run(
      `${join} && ${verify} && ${payload.build(gz, executable, directory)} && chmod 700 ${executable} && ${executable} ${DAEMON_VERSION_ARGS}`,
      payload.timeoutMs,
    ).catch((error: unknown) => {
      const proved = provedWrong(error)
      if (!proved) throw error
      proof.wrong = proved
      throw new StagedWrongError(error instanceof Error ? error.message : String(error), proved)
    })
    if (version.trim().split('\n').pop()?.trim() !== expectedVersion) {
      proof.wrong = 'version'
      throw new StagedWrongError('The uploaded Walnut build differs; the installed service was not changed', 'version')
    }
  } catch (error) {
    await removeStaging(io, directory)
    // Chunks that do not add up to this build are of no use to the next try; a link that
    // dropped during the check leaves them for it (2026-11-18 review). Pieces are kept by their
    // content when only the build's version differed; a join that did not hash right, or a delta
    // whose base changed (the whole file goes now, and replaces that base), drops them.
    if (resumable && proof.wrong && (!('pieces' in sent) || proof.wrong !== 'version')) await removeStaging(io, chunkDir)
    throw error
  }
  // The chunks stay until the update is applied: a refused or held update sends nothing again.
  return { executable, directory, chunks: resumable ? chunkDir : null }
}

/** The executable to hand the service command: the one on the host when it is this build, else an upload. */
async function serviceExecutable(
  source: ServiceDaemonSource, expectedVersion: string, io: RemoteDaemonUpdateIo,
): Promise<{ executable: string; directory: string | null; chunks?: string | null }> {
  if (source.existing && REMOTE_PATH.test(source.existing)) {
    const said = await io.run(`${source.existing} ${DAEMON_VERSION_ARGS} 2>/dev/null || true`, 30_000).catch(() => '')
    if (said.trim().split('\n').pop()?.trim() === expectedVersion) return { executable: source.existing, directory: null }
  }
  if (source.binary) return stageRemoteDaemonBinary({ binary: source.binary }, expectedVersion, io, source.base)
  if (source.gz?.length) return stageRemoteDaemonBinary({ gz: source.gz, sha256: source.sha256 }, expectedVersion, io, source.base)
  throw new Error(`the walnut file on the host is not this build (${expectedVersion}), and this Walnut has no other copy to send`)
}

/**
 * Run `fn` with this build's executable on the host (the one there when it is this build, else an
 * upload), its staging removed afterwards: a `walnut daemon` line that is no update (the service set
 * check and install, service-set-provision.ts).
 */
export async function withServiceExecutable<T>(
  source: ServiceDaemonSource, expectedVersion: string, io: RemoteDaemonUpdateIo, fn: (executable: string) => Promise<T>,
): Promise<T> {
  if (!VERSION.test(expectedVersion)) throw new Error('Invalid Walnut build version')
  const { executable, directory, chunks } = await serviceExecutable(source, expectedVersion, io)
  try {
    const out = await fn(executable)
    if (chunks) await removeVersionChunks(io, expectedVersion, chunks, directory)
    return out
  } finally {
    if (directory) await removeStaging(io, directory)
  }
}

/** The new daemon did not get onto the host: the installed service and the running daemon are untouched. */
export { DaemonUpdateStageError }

/**
 * Update the host's daemon service to `expectedVersion`: the executable onto
 * the host first (an upload while the old daemon still serves), then the
 * service swap. `onStaged` is asked between the two: false keeps the old daemon
 * (work started during the upload) and answers 'held'. `onBuildFailed`: the build stopped the
 * daemon and did not stay serving; it runs before the staging dir is removed.
 */
export async function updateRemoteDaemonService(
  source: ServiceDaemonSource, expectedVersion: string, io: RemoteDaemonUpdateIo, scope: DaemonServiceScope = 'user',
  opts: {
    onStaged?: () => boolean | Promise<boolean>; overBusy?: boolean; onBuildFailed?: (error: Error) => void | Promise<void>
    /**
     * What `--service` runs for this Walnut after the update (one-service-mode.ts serviceModeAsk): the
     * host's one Walnut service (`--serve <home>`, under the launcher only, and only when the file
     * staged is the walnut file) or the session daemon again (`--no-serve <home>`). Unset: no word,
     * the host keeps its mode.
     */
    serve?: { home: string; on: boolean }
    /**
     * The Walnut the service is for (the experiment host_service_sets): `--walnut <id> --walnut-home <home>`,
     * so the host's CLI picks its set. Unset: no word, as before.
     */
    walnut?: SetAsk | null
    /** The set this leader knows the host runs this Walnut's service on (its tail watches that one). */
    set?: string
    /** The set the CLI named (`service set: …`), '' the default, null when it named none; told before the verdict. */
    onServiceSet?: (set: string | null) => void | Promise<void>
  } = {},
): Promise<'applied' | 'held'> {
  if (!VERSION.test(expectedVersion)) throw new Error('Invalid Walnut build version')
  if (scope !== 'user' && scope !== 'cron') throw new Error(`Walnut does not update a ${scope} service from the server`)
  const { executable, directory, chunks } = await serviceExecutable(source, expectedVersion, io).catch((error: unknown) => {
    throw new DaemonUpdateStageError(error instanceof Error ? error.message : String(error))
  })
  // The host network's runner keeps its record in the staging dir until the server read it.
  let keep = false, applied = false
  try {
    if (opts.onStaged && !(await opts.onStaged())) return 'held'
    // An overdue update goes over the daemon's own work (daemon-update-behind.ts); the launcher when its experiment is on.
    const launcher = await serviceLauncherWanted()
    const command = `${executable} walnut daemon update --yes --scope ${scope} --executable ${executable}${opts.overBusy ? ` ${OVER_BUSY_FLAG}` : ''}${launcher ? ' --launcher' : ''}${serveWords(opts.serve, launcher, await hostUpdateHandoverWanted())}${serviceSetWords(opts.walnut)}`
    const update = io.serviceUpdate ? io.serviceUpdate.bind(io) : (u: ServiceUpdateSpec) => updateOverSsh(io, u)
    const answer = await update({ command, directory, executable, scope, build: expectedVersion, ...(opts.set ? { set: opts.set } : {}) }).catch((error: unknown) => {
      keep = (error as { keepStaging?: unknown } | null)?.keepStaging === true
      throw error
    })
    if (opts.onServiceSet) await opts.onServiceSet(parseServiceSetLine(answer.head ?? answer.output))
    const verdict = judgeServiceUpdate(answer.output, answer.tail)
    applied = true
    return verdict
  } catch (error) {
    // The build's hold is written before its record (the staging dir) goes: a server killed in
    // between keeps one of them, never neither (2026-11-04 review 5).
    if ((error as { buildFailed?: unknown } | null)?.buildFailed === true && opts.onBuildFailed) await opts.onBuildFailed(error as Error)
    throw error
  } finally {
    // An applied piece upload's list is in the staging dir: its pieces go first.
    const piecesFirst = !!chunks && applied && !versionDirs(expectedVersion).includes(chunks)
    if (piecesFirst) await removeVersionChunks(io, expectedVersion, chunks, directory)
    if (directory && !keep) await removeStaging(io, directory)
    if (chunks && applied && !piecesFirst) await removeVersionChunks(io, expectedVersion, chunks, directory)
  }
}

/**
 * The mode's words on the update line (service-entry.ts): the service only under the launcher, which starts it.
 * `--handover` goes with no mode named too: a leader that just restarted knows none yet (updateHandsOver).
 */
function serveWords(serve: { home: string; on: boolean } | undefined, launcher: boolean, handover: boolean): string {
  if (!serve || !serve.home.startsWith('/') || /[\u0000-\u001f]/.test(serve.home)) return launcher && handover ? ' --handover' : ''
  if (serve.on && !launcher) return ''
  return ` ${serve.on ? '--serve' : '--no-serve'} ${shq(serve.home)}${serve.on && handover ? ' --handover' : ''}`
}

/**
 * Over SSH: the detached runner on the host, in the update's own dir (the staging dir, or
 * one made for it when nothing was uploaded), its record read every few seconds. 2026-11-04:
 * the tail ran as a second SSH command, so a dropped link or a server restart during the
 * update meant no tail; and an SSH command that timed out left the CLI running on the host
 * while the tail started or restored the service beside its bootout wait.
 */
async function updateOverSsh(
  io: RemoteDaemonUpdateIo, update: ServiceUpdateSpec,
): Promise<{ output: string; tail: UpdateTail | null; head?: string }> {
  const own = !update.directory
  const directory = update.directory ?? (await io.run(MKTEMP_STAGING).catch(() => '')).trim()
  if (!STAGING.test(directory)) throw new DaemonUpdateStageError('the update could not make a dir of its own on the host, so nothing was changed')
  let keep = false
  try {
    // One try: a busy daemon is asked again from here, on the server's clock.
    return await runDetachedUpdate(sshUpdateHost(io), { ...update, directory }, { tries: 1, pollMs: 5_000, ...io.detached })
  } catch (error) {
    keep = (error as { keepStaging?: unknown } | null)?.keepStaging === true
    throw error
  } finally {
    if (own && !keep) await removeStaging(io, directory)
  }
}

interface ServiceReply { ok?: boolean; status?: { scope?: string; startup?: string }; failure?: { code?: string; message?: string; rollback?: string } }
interface DaemonStatusReply { installed?: boolean; scope?: string }

export interface RemoteInstallResult {
  ok: boolean
  /** The failure's own words, then its rollback, for the log and Settings. */
  message?: string
  code?: string
  scope?: string
  startup?: string
  uploaded: boolean
  /** The set the host's CLI named (`service set: …`, only with `walnut`): '' the default; null or absent: none. */
  serviceSet?: string | null
}

/**
 * Install the daemon as a service on the host (`walnut daemon install --yes`,
 * no scope: the host picks a boot start it can have without root). The
 * executable already there is used when it is this build (a binary host, or
 * the walnut file a compiled Mac put in the daemon slot); otherwise this build's
 * daemon binary is uploaded. Never throws for a refusal the host answered: the
 * result says it, so the caller can record and show it.
 */
export async function installRemoteDaemonService(
  source: ServiceDaemonSource, expectedVersion: string, io: RemoteDaemonUpdateIo,
  opts: { walnut?: SetAsk | null } = {},
): Promise<RemoteInstallResult> {
  if (!VERSION.test(expectedVersion)) throw new Error('Invalid Walnut build version')
  const { executable, directory, chunks } = await serviceExecutable(source, expectedVersion, io)
  try {
    const result = await runServiceInstall(executable, io, opts.walnut)
    if (result.ok && chunks) await removeVersionChunks(io, expectedVersion, chunks, directory)
    return { ...result, uploaded: directory !== null }
  } finally {
    if (directory) await removeStaging(io, directory)
  }
}

/**
 * `walnut daemon install` with an executable already on the host (installRemoteDaemonService, and
 * a service set's first install, service-set-provision.ts); a half-made service is removed again.
 * With `walnut` (the experiment host_service_sets) every line names the Walnut, and the set the
 * host's CLI named comes back.
 */
export async function runServiceInstall(
  executable: string, io: Pick<RemoteDaemonUpdateIo, 'run'>, walnut?: SetAsk | null,
  /** A service set's install straight into the host's one Walnut service (service-set-provision.ts): `--serve <home>`, under the launcher only. */
  serve?: { home: string; on: boolean },
): Promise<Omit<RemoteInstallResult, 'uploaded'>> {
  const words = serviceSetWords(walnut)
  let serviceSet: string | null = null
  // `|| true`: a refusal exits 1 with its JSON on stdout, which is the answer to keep.
  const cli = async (args: string, timeoutMs: number): Promise<ServiceReply | null> => {
    const output = (await io.run(`${executable} walnut daemon ${args}${words} 2>/dev/null || true`, timeoutMs)).trim()
    if (words) serviceSet = parseServiceSetLine(output) ?? serviceSet
    try { return JSON.parse(output.slice(output.indexOf('{'))) as ServiceReply } catch { return null }
  }
  const named = (): { serviceSet?: string | null } => (words ? { serviceSet } : {})
  const launcher = await serviceLauncherWanted()
  const install = `install --yes --executable ${executable}${launcher ? ' --launcher' : ''}${serveWords(serve, launcher, await hostUpdateHandoverWanted())}`
  let reply = await cli(install, 600_000)
  // The old daemon may have exited after handing over: a second install finishes that handover.
  if (reply && reply.ok !== true && (reply.failure?.code === 'handoverPending' || /retry install/i.test(reply.failure?.rollback ?? ''))) {
    reply = await cli(install, 600_000)
  }
  if (reply?.ok === true) return { ok: true, scope: reply.status?.scope, startup: reply.status?.startup, ...named() }
  // Never leave a config with no daemon behind it: the server will not start one beside a service.
  const left = await cli('status', 60_000).catch(() => null)
  let removed = ''
  if (left && (left as DaemonStatusReply).installed === true) {
    const scope = (left as DaemonStatusReply).scope
    const gone = await cli(`uninstall --yes${scope === 'user' || scope === 'cron' ? ` --scope ${scope}` : ''}`, 120_000).catch(() => null)
    removed = gone?.ok === true ? 'the half-made service was removed, so Walnut there runs the usual way' : 'the half-made service could not be removed'
  }
  if (!reply) return { ok: false, message: ['the install gave no answer Walnut could read', removed].filter(Boolean).join('; '), ...named() }
  const f = reply.failure ?? {}
  return { ok: false, code: f.code, message: [f.message, f.rollback, removed].filter(Boolean).join('; ') || 'the install failed', ...named() }
}
