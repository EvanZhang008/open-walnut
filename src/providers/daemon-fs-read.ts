/**
 * The session daemon's file reads, run on this host: fs.read, fs.readImage (the one fs read
 * the cloud bridge may make), fs.readBounded, fs.readRange, fs.ls, fs.find, fs.stat,
 * fs.resolvePath ('path-resolve-v1') and fs.grep ('grep-v1'). The writes are daemon-fs-write.ts.
 *
 * A read of an archived session's file (transcript-archive.ts) answers its real bytes from the
 * archive and restores nothing (transcript-read-through.ts): each command asks readThrough first.
 * No lock is held between that look and the open, and a pass or a restore renames the file in
 * between (plain to set aside, set aside back to plain, set aside removed): a command whose file
 * the look saw and the open did not find looks again (movedSinceLook), up to READ_LOOKS times,
 * and never answers such a file as missing.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts), whose command table
 * takes the returned answers by name. The code is the runtime's as it was; deps carry the runtime's
 * own names, and children start through the runtime's childUse.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { createFsLs } from './fs-ls-core.js'
import { CREDENTIAL_FILE_NAMES, refusedWithCopies } from './credential-files-core.js'
import { resolvePathHostLocal } from './path-resolve-core.js'
import { READ_LOOKS, findNameMatch, isArchiveGone, movedSinceLook, plainFindResults, plainListing, readThrough, type ArchivedFile } from './task-dir-core.js'
import { findWalk } from './fs-find-core.js'
import { grepReferencesHostLocal } from './search-grep-core.js'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import { ok, fail, type Answer, type Answers } from './daemon-module-deps.js'

export interface DaemonFsReadDeps {
  HOME_DIR: string
  /** The CLI's config home (CLAUDE_CONFIG_DIR or ~/.claude). */
  CLAUDE_CONFIG_HOME: string
  /** Where the CLI keeps transcripts: a read of an archived one is answered from its archive. */
  CLAUDE_PROJECTS_DIRS: string[]
  childUse: ChildProcessUse
}

/** fs.readRange's read as bytes (createDaemonFsRead readRangeBytes): the error text is the command's. */
export type RangeBytesAnswer = { ok: true; bytes: Buffer; fileSize: number; eof: boolean } | { ok: false; error: string }

export function createDaemonFsRead<W>(deps: DaemonFsReadDeps) {
  const { HOME_DIR, CLAUDE_CONFIG_HOME, CLAUDE_PROJECTS_DIRS, childUse } = deps

  // ── File system operations ──
  // NOTE: use fs.promises.* instead of sync calls — a large file read (e.g. a
  // 50MB session JSONL) would otherwise block every queued RPC on this daemon
  // until it completes.
  // The reply is one frame built synchronously (base64 + stringify), so a whole
  // file is refused over this size: the server's own DaemonFileReader ceiling,
  // and it reads anything bigger through fs.readRange.
  const FS_READ_MAX_BYTES = 32 * 1024 * 1024
  async function cmdFsRead(cmd: Record<string, unknown>): Promise<Answer> {
    let filePath = cmd.path as string
    const encoding = cmd.encoding as string | undefined
    if (!filePath) return fail('fs.read: missing path')

    // Expand ~ to home directory (Node fs doesn't do shell expansion)
    if (filePath === '~' || filePath.startsWith('~/')) {
      filePath = HOME_DIR + filePath.slice(1)
    }
    const asked = filePath
    for (let look = 1; ; look++) {
      // An archived session's file is read from its archive, nothing restored (transcript-read-through.ts).
      const through = await readThrough(asked, CLAUDE_PROJECTS_DIRS)
      filePath = asked
      if (through.archived) {
        const f = through.archived
        if (f.size > FS_READ_MAX_BYTES) {
          return fail('fs.read failed: file is ' + f.size + ' bytes, over the '
            + FS_READ_MAX_BYTES + '-byte ceiling for one read (EFBIG)')
        }
        try {
          const data = await f.readAll()
          const enc = !encoding || encoding === 'base64' ? 'base64' : 'utf-8'
          return ok({ data: data.toString(enc), encoding: enc })
        } catch (err: unknown) {
          // Restored under this read (a start): the plain file is there now, read below.
          if (!isArchiveGone(err)) return fail('fs.read failed: ' + (err as Error).message)
        }
      } else filePath = through.at

      try {
        // Regular files ONLY, checked BEFORE open: open() on a FIFO with no writer
        // blocks a fs-pool thread FOREVER (2026-08-15: 14 wedged threads = every
        // local fs RPC timing out for hours). stat() never blocks on a FIFO.
        const st = await fs.promises.stat(filePath)
        if (!st.isFile()) {
          return fail('fs.read failed: not a regular file (ENOTFILE)')
        }
        if (st.size > FS_READ_MAX_BYTES) {
          return fail('fs.read failed: file is ' + st.size + ' bytes, over the '
            + FS_READ_MAX_BYTES + '-byte ceiling for one read (EFBIG)')
        }
        const enc = encoding || 'base64'
        const data = await fs.promises.readFile(filePath)
        if (enc === 'base64') {
          return ok({ data: data.toString('base64'), encoding: 'base64' })
        } else {
          return ok({ data: data.toString('utf-8'), encoding: 'utf-8' })
        }
      } catch (err: unknown) {
        // Renamed between the look and the open (a pass, a restore): look again.
        if (look < READ_LOOKS && movedSinceLook(err, through, asked)) continue
        const e = err as NodeJS.ErrnoException
        // Tag ENOENT so the server can distinguish "file not found" from transport failure.
        const code = e.code ?? ''
        return fail('fs.read failed: ' + e.message + (code ? ' (' + code + ')' : ''))
      }
    }
  }

  // Bridge-safe image read: extension allowlist + size cap. The ONLY fs command
  // reachable from the cloud bridge (see BRIDGE_ALLOWED_COMMANDS) — phones need
  // session-referenced pictures, but a compromised cloud box must not be able to
  // read arbitrary files (keys, configs) off exec hosts.
  const IMAGE_READ_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
  const IMAGE_READ_MAX_BYTES = 20 * 1024 * 1024

  // Magic-byte check: the extension gate alone would let a compromised cloud
  // box exfiltrate any file that merely ENDS in .png; requiring a real image
  // header means non-image bytes (keys, configs) never leave the host.
  function looksLikeImage(data: Buffer): boolean {
    if (data.length < 12) return false
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return true // PNG
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return true // JPEG
    if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return true // GIF8
    if (data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46
      && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return true // RIFF…WEBP
    return false
  }

  async function cmdFsReadImage(cmd: Record<string, unknown>): Promise<Answer> {
    let filePath = cmd.path as string
    if (!filePath) return fail('fs.readImage: missing path')
    if (filePath === '~' || filePath.startsWith('~/')) {
      filePath = HOME_DIR + filePath.slice(1)
    }
    if (filePath.includes('..')) return fail('fs.readImage: invalid path')
    const ext = filePath.slice(filePath.lastIndexOf('.') + 1).toLowerCase()
    if (!IMAGE_READ_EXTENSIONS.has(ext)) return fail('fs.readImage: not an image (ENOTIMAGE)')

    try {
      const st = await fs.promises.stat(filePath)
      if (!st.isFile()) return fail('fs.readImage: not a file (ENOENT)')
      if (st.size > IMAGE_READ_MAX_BYTES) return fail('fs.readImage: too large (EFBIG)')
      const data = await fs.promises.readFile(filePath)
      if (!looksLikeImage(data)) return fail('fs.readImage: not an image (ENOTIMAGE)')
      return ok({ data: data.toString('base64'), encoding: 'base64' })
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException
      const code = e.code ?? ''
      return fail('fs.readImage failed: ' + e.message + (code ? ' (' + code + ')' : ''))
    }
  }

  // Bridge-safe bounded file read: size cap + HOST-SIDE path sandbox. Serves
  // the cloud replica's phone file previews (HTML/text file-content relay).
  // Unlike fs.read (trusted SSH channel only), this is reachable from the
  // public cloud bridge, so THIS handler is the security authority — the
  // replica's own checks are a convenience, not the guarantee.
  const FS_READ_BOUNDED_MAX_BYTES = 2 * 1024 * 1024 // Whole-file reads only
  const FS_READ_BOUNDED_RANGE_BYTES = 1024 * 1024 // One media chunk per bridge frame

  function fsReadBoundedVersion(resolved: string, st: fs.Stats): string {
    return crypto.createHash('sha256').update(JSON.stringify([
      resolved, st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs,
    ])).digest('hex')
  }
  // Secret files/dirs never served over the bridge. Checked against the
  // REALPATH-resolved target so a symlink can't launder a denied path.
  const FS_READ_BOUNDED_DENIED_DIRS = ['.ssh', '.aws', '.gnupg', path.join('.config', 'walnut-secrets'),
    // Fleet secrets: this host's copies, and the Mac's master (secrets-core.ts, core/secrets/fleet-secrets.ts).
    path.join('open-walnut', 'secrets'), path.join('open-walnut', 'secrets-master')]
  const FS_READ_BOUNDED_DENIED_BASENAMES = new Set([
    '.netrc', '.npmrc', '.git-credentials', 'credentials', ...CREDENTIAL_FILE_NAMES,
  ])
  const FS_READ_BOUNDED_DENIED_EXTENSIONS = new Set(['pem', 'key', 'p12', 'pfx', 'ppk', 'jks', 'keystore'])

  function fsReadBoundedDenied(resolved: string): boolean {
    const segments = resolved.split(path.sep)
    for (const dir of FS_READ_BOUNDED_DENIED_DIRS) {
      const abs = path.join(HOME_DIR, dir)
      if (resolved === abs || resolved.startsWith(abs + path.sep)) return true
      // Match consecutive segments, including multi-segment secret directories
      // in backups outside HOME. Similar prefixes and separated segments are safe.
      const denied = dir.split(path.sep)
      if (segments.some((_, index) => denied.every((part, offset) => segments[index + offset] === part))) return true
    }
    // A write temp, and a backup or set-aside copy of a refused name, are refused like the name.
    return refusedWithCopies(path.basename(resolved), fsReadBoundedDeniedName)
  }

  /** The list's rules for one file name (fsReadBoundedDenied adds the temps and copies). */
  function fsReadBoundedDeniedName(base: string): boolean {
    if (FS_READ_BOUNDED_DENIED_BASENAMES.has(base)) return true
    if (base === '.env' || base.startsWith('.env.')) return true
    if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(base)) return true
    const ext = base.slice(base.lastIndexOf('.') + 1).toLowerCase()
    if (FS_READ_BOUNDED_DENIED_EXTENSIONS.has(ext)) return true
    if (/^config\.ya?ml$/.test(base)) return true
    return false
  }

  async function cmdFsReadBounded(cmd: Record<string, unknown>): Promise<Answer> {
    let filePath = cmd.path as string
    if (!filePath || typeof filePath !== 'string') return fail('fs.readBounded: missing path')
    if (filePath === '~' || filePath.startsWith('~/')) {
      filePath = HOME_DIR + filePath.slice(1)
    }
    if (filePath.includes('..')) return fail('fs.readBounded: invalid path (EDENIED)')
    if (!path.isAbsolute(filePath)) return fail('fs.readBounded: path must be absolute (EDENIED)')
    const asked = filePath
    for (let look = 1; ; look++) {
      // An archived session's file is read from its archive, nothing restored, under the same rules.
      const through = await readThrough(asked, CLAUDE_PROJECTS_DIRS)
      filePath = asked
      if (through.archived) {
        const answer = await readBoundedArchived(through.archived, cmd).catch((err: unknown) =>
          isArchiveGone(err) ? null : fail('fs.readBounded failed: ' + (err as Error).message))
        // Null: restored under this read (a start), so the plain file is there now, read below.
        if (answer) return answer
      } else filePath = through.at
      try {
        // realpath BEFORE the denylist: a symlink at an innocent path must not
        // serve ~/.ssh bytes. ENOENT here doubles as the not-found check.
        const resolved = await fs.promises.realpath(filePath)
        if (fsReadBoundedDenied(resolved)) {
          return fail('fs.readBounded: path not permitted (EDENIED)')
        }
        // Regular files ONLY, stat BEFORE open: open() on a FIFO with no writer
        // wedges an fs-pool thread forever (same guard as fs.read).
        const st = await fs.promises.stat(resolved)
        if (!st.isFile()) return fail('fs.readBounded: not a regular file (ENOTFILE)')
        if (cmd.range === true) {
          const { offset, length, expectedVersion } = cmd
          if (!Number.isSafeInteger(offset) || (offset as number) < 0
            || !Number.isSafeInteger(length) || (length as number) < 0
            || (length as number) > FS_READ_BOUNDED_RANGE_BYTES
            || (expectedVersion !== undefined && typeof expectedVersion !== 'string')) {
            return fail('fs.readBounded: invalid range (EINVAL)')
          }
          const version = fsReadBoundedVersion(resolved, st)
          if (expectedVersion !== undefined && expectedVersion !== version) {
            return fail('fs.readBounded: file changed (ESTALE)')
          }
          // Open only the guarded realpath, then verify the opened file and the
          // path again before releasing bytes. A replacement is never a new chunk.
          const fh = await fs.promises.open(resolved, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW)
          try {
            const opened = await fh.stat()
            if (!opened.isFile()) return fail('fs.readBounded: not a regular file (ENOTFILE)')
            if (fsReadBoundedVersion(resolved, opened) !== version) {
              return fail('fs.readBounded: file changed (ESTALE)')
            }
            const data = Buffer.alloc(Math.min(length as number, Math.max(0, st.size - (offset as number))))
            let read = 0
            while (read < data.length) {
              const { bytesRead } = await fh.read(data, read, data.length - read, (offset as number) + read)
              if (bytesRead === 0) break
              read += bytesRead
            }
            const after = await fh.stat()
            const current = await fs.promises.realpath(filePath)
            if (fsReadBoundedDenied(current)) return fail('fs.readBounded: path not permitted (EDENIED)')
            const currentStat = await fs.promises.stat(current)
            if (read !== data.length || fsReadBoundedVersion(resolved, after) !== version
              || fsReadBoundedVersion(current, currentStat) !== version) {
              return fail('fs.readBounded: file changed (ESTALE)')
            }
            return ok({ data: data.toString('base64'), encoding: 'base64', size: st.size,
              offset, mtimeMs: st.mtimeMs, version })
          } finally {
            await fh.close()
          }
        }
        if (st.size > FS_READ_BOUNDED_MAX_BYTES) {
          return fail('fs.readBounded: too large (EFBIG)')
        }
        const data = await fs.promises.readFile(resolved)
        return ok({ data: data.toString('base64'), encoding: 'base64', size: data.length })
      } catch (err: unknown) {
        // Renamed between the look and the open (a pass, a restore): look again.
        if (look < READ_LOOKS && movedSinceLook(err, through, asked)) continue
        const e = err as NodeJS.ErrnoException
        const code = e.code ?? ''
        return fail('fs.readBounded failed: ' + e.message + (code ? ' (' + code + ')' : ''))
      }
    }
  }

  /**
   * The realpath of `dir`, or of its nearest folder that exists with the rest joined on: a
   * sidecar folder whose files are all in remote storage is no longer on this disk.
   */
  async function realpathOfNearest(dir: string): Promise<string> {
    const rest: string[] = []
    for (let at = dir; ;) {
      try {
        return path.join(await fs.promises.realpath(at), ...rest)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
      }
      const up = path.dirname(at)
      if (up === at) return dir
      rest.unshift(path.basename(at))
      at = up
    }
  }

  /**
   * fs.readBounded of an archived file: the same refusals, ceilings and answer as for a plain
   * one. Its version is the archive's record of it (hash, size, mtime), so it holds across the
   * chunks of one read and changes if the session is restored and written.
   */
  async function readBoundedArchived(f: ArchivedFile, cmd: Record<string, unknown>): Promise<Answer> {
    // The folder's realpath BEFORE the denylist, as for a plain file: a linked folder must not launder a denied path.
    const resolved = path.join(await realpathOfNearest(path.dirname(f.path)), path.basename(f.path))
    if (fsReadBoundedDenied(resolved)) return fail('fs.readBounded: path not permitted (EDENIED)')
    if (cmd.range === true) {
      const { offset, length, expectedVersion } = cmd
      if (!Number.isSafeInteger(offset) || (offset as number) < 0
        || !Number.isSafeInteger(length) || (length as number) < 0
        || (length as number) > FS_READ_BOUNDED_RANGE_BYTES
        || (expectedVersion !== undefined && typeof expectedVersion !== 'string')) {
        return fail('fs.readBounded: invalid range (EINVAL)')
      }
      const version = crypto.createHash('sha256').update(JSON.stringify([resolved, 'archived', f.sha256, f.size, f.mtimeMs])).digest('hex')
      if (expectedVersion !== undefined && expectedVersion !== version) return fail('fs.readBounded: file changed (ESTALE)')
      const want = Math.min(length as number, Math.max(0, f.size - (offset as number)))
      const data = want > 0 ? await f.read(offset as number, want) : Buffer.alloc(0)
      if (data.length !== want) return fail('fs.readBounded: file changed (ESTALE)')
      return ok({ data: data.toString('base64'), encoding: 'base64', size: f.size, offset, mtimeMs: f.mtimeMs, version })
    }
    if (f.size > FS_READ_BOUNDED_MAX_BYTES) return fail('fs.readBounded: too large (EFBIG)')
    const data = await f.readAll()
    return ok({ data: data.toString('base64'), encoding: 'base64', size: data.length })
  }

  // The listing itself (per-entry and whole-listing budgets, symlink following,
  // detail stats) is fs-ls-core.ts.
  const fsLs = createFsLs({
    readdir: (d) => fs.promises.readdir(d, { withFileTypes: true }),
    stat: (p) => fs.promises.stat(p),
    readlink: (p) => fs.promises.readlink(p),
  })

  async function cmdFsLs(cmd: Record<string, unknown>): Promise<Answer> {
    let dirPath = cmd.path as string
    if (!dirPath) return fail('fs.ls: missing path')

    // Expand ~ to home directory (Node fs doesn't do shell expansion)
    if (dirPath === '~' || dirPath.startsWith('~/')) {
      dirPath = HOME_DIR + dirPath.slice(1)
    }
    try {
      // detail:true adds per-file size/mtimeMs (one stat per entry) — used by the
      // session-changes subagent cache to skip re-reading unchanged files. Off by
      // default so high-frequency callers (git-root walks) don't pay the stats.
      let failed: unknown
      const r = await fsLs.list(dirPath, cmd.detail === true).catch((err: unknown) => { failed = err; return null })
      // A folder with archived files in it (a project folder, a session's `<sid>/subagents`) lists
      // them under their plain names, sizes included, and leaves the archive's own files out; nothing
      // is restored (transcript-read-through.ts). A folder that is gone but that an archive names
      // files in is listed from the archive.
      const plain = await plainListing(dirPath, r ? r.entries : null, cmd.detail === true, CLAUDE_PROJECTS_DIRS)
      if (!r && !plain) throw failed
      // Entries that did not answer in time: the server says "listing incomplete".
      return ok({ entries: plain ?? r!.entries, resolvedPath: dirPath, ...(r && r.timedOut > 0 ? { partial: true, timedOut: r.timedOut } : {}) })
    } catch (err: unknown) {
      return fail('fs.ls failed: ' + (err as Error).message)
    }
  }

  async function cmdFsFind(cmd: Record<string, unknown>): Promise<Answer> {
    let basePath = (cmd.path as string) || '~/.claude/projects'
    const name = cmd.name as string
    const maxDepth = (cmd.maxDepth as number) || 3
    if (!name) return fail('fs.find: missing name')

    // The default root names the CLI's transcripts dir: walk this daemon's own
    // CLAUDE_CONFIG_DIR one too, since every CLI it spawns inherits that env and
    // writes there, while a server knows only ~/.claude. One root per real dir.
    const candidates = basePath === '~/.claude/projects' ? CLAUDE_PROJECTS_DIRS : null
    // Expand ~ to home directory
    if (basePath === '~' || basePath.startsWith('~/')) {
      basePath = HOME_DIR + basePath.slice(1)
    }
    const roots: string[] = []
    const seenRoots = new Set<string>()
    for (const root of candidates ?? [basePath]) {
      const key = await fs.promises.realpath(root).catch(() => root)
      if (!seenRoots.has(key)) { seenRoots.add(key); roots.push(root) }
    }

    // Optional (an older daemon ignores it and walks everything): first only the root folders
    // whose name starts with this, the folder of a long cwd whose name ends in a hash.
    const prefix = cmd.dirPrefix
    const dirPrefix = typeof prefix === 'string' && prefix.length > 0 && prefix.length <= 255
      && !prefix.includes('/') && !prefix.includes('\0') && maxDepth >= 1 ? prefix : undefined

    try {
      const pass = async (only?: string) => {
        const { found, dirs } = await findWalk(roots, {
          name, maxDepth, match: findNameMatch, join: path.join, ...(only !== undefined ? { dirPrefix: only } : {}),
          readdir: (dir) => fs.promises.readdir(dir, { withFileTypes: true }),
        })
        // A `<sid>.jsonl` find also matches an archived `<sid>.jsonl.gz`, or the manifest of one kept
        // only in remote storage: answer its plain path, nothing restored (the file commands read that
        // path through the archive, and a start restores it). `dirs` (the folders read)
        // is what a slow find walked (a history read's marks, history-read-marks.ts).
        return { files: await plainFindResults(found, name), dirs }
      }
      const first = await pass(dirPrefix)
      // Nothing usable in those folders (the CLI named it from another path, a symlink; only a lock):
      // the whole walk, as without a prefix.
      if (dirPrefix === undefined || first.files.length > 0) return ok(first)
      const all = await pass()
      return ok({ files: all.files, dirs: first.dirs + all.dirs })
    } catch (err: unknown) {
      return fail('fs.find failed: ' + (err as Error).message)
    }
  }

  async function cmdFsStat(cmd: Record<string, unknown>): Promise<Answer> {
    let filePath = cmd.path as string
    if (!filePath) return fail('fs.stat: missing path')

    if (filePath === '~' || filePath.startsWith('~/')) {
      filePath = HOME_DIR + filePath.slice(1)
    }
    // An archived session's file answers the plain file's size and mtime from its manifest, nothing
    // restored (and nothing fetched: one kept only in remote storage answers the same). Its identity
    // is the inode it had, which holds while it is archived; a restore makes a new file, a new epoch.
    const asked = filePath
    for (let look = 1; ; look++) {
      const through = await readThrough(asked, CLAUDE_PROJECTS_DIRS)
      if (through.archived) {
        const f = through.archived
        return ok({ exists: true, mtimeMs: f.mtimeMs, size: f.size, dev: 0, ino: f.ino, birthtimeMs: f.mtimeMs, archived: true })
      }
      filePath = through.at

      try {
        const st = await fs.promises.stat(filePath)
        // dev/ino/birthtimeMs let walnut compute the stream-file epoch
        // (dev:ino:birthtimeMs) for a file it only sees through this RPC —
        // required to durably reset a consumedOffset watermark that belongs to a
        // dead file incarnation (incident inc-1786428350008: a 37.9 MB legacy-path
        // watermark suppressed every result in the 6 MB successor file).
        return ok({
          exists: true, mtimeMs: st.mtimeMs, size: st.size,
          dev: st.dev, ino: st.ino, birthtimeMs: st.birthtimeMs,
        })
      } catch (err: unknown) {
        // Renamed between the look and the stat (a pass, a restore): look again, never "missing".
        if (look < READ_LOOKS && movedSinceLook(err, through, asked)) continue
        const e = err as NodeJS.ErrnoException
        if (e.code === 'ENOENT') {
          return ok({ exists: false })
        }
        return fail('fs.stat failed: ' + e.message)
      }
    }
  }

  /**
   * Resolve "whatever the model wrote" to a real path ON THIS HOST — capability
   * 'path-resolve-v1'.
   *
   * The design-principle path (AGENTS.md): the whole layered search (transcript
   * scan, ancestor walk, git index, pruned find) touches only files on this host,
   * so it runs HERE and one small answer crosses the tunnel. The server's old
   * version did the same search over RPC and needed ~2 round trips per ancestor
   * level (~18 on a deep path), which routinely blew its own time budget and fell
   * back to a path that did not exist.
   */
  async function cmdFsResolvePath(cmd: Record<string, unknown>): Promise<Answer> {
    const ref = cmd.ref as string
    if (!ref || typeof ref !== 'string') return fail('fs.resolvePath: missing ref')
    try {
      const result = await resolvePathHostLocal({
        ref,
        cwd: typeof cmd.cwd === 'string' && cmd.cwd ? cmd.cwd : undefined,
        sessionId: typeof cmd.sessionId === 'string' && cmd.sessionId ? cmd.sessionId : undefined,
        claudeHome: CLAUDE_CONFIG_HOME,
        homeDir: HOME_DIR,
        budgetMs: typeof cmd.budgetMs === 'number' ? cmd.budgetMs : undefined,
        childProcess: childUse,
      })
      return ok(result as unknown as Record<string, unknown>)
    } catch (err: unknown) {
      return fail('fs.resolvePath failed: ' + (err as Error).message)
    }
  }

  /**
   * Find every mention of a symbol in the tree that owns a file — capability
   * 'grep-v1'. Same host-local rule as fs.resolvePath: git/grep run next to the
   * files and only the small match list crosses the tunnel.
   */
  async function cmdFsGrep(cmd: Record<string, unknown>): Promise<Answer> {
    const file = cmd.file as string
    const symbol = cmd.symbol as string
    if (!file || typeof file !== 'string') return fail('fs.grep: missing file')
    if (!symbol || typeof symbol !== 'string') return fail('fs.grep: missing symbol')
    try {
      const result = await grepReferencesHostLocal({
        file,
        symbol,
        maxMatches: typeof cmd.maxMatches === 'number' ? cmd.maxMatches : undefined,
        budgetMs: typeof cmd.budgetMs === 'number' ? cmd.budgetMs : undefined,
        childProcess: childUse,
      })
      return ok(result as unknown as Record<string, unknown>)
    } catch (err: unknown) {
      return fail('fs.grep failed: ' + (err as Error).message)
    }
  }

  /** fs-read-range-gz-v1: a range shorter than this goes plain (gzip would save little). */
  const RANGE_GZ_MIN_BYTES = 16 * 1024
  /** The range gzipped at level 1 (fast; a JSONL packs 2 to 4 times), or null when gzip failed. */
  function gzipRange(bytes: Buffer): Promise<Buffer | null> {
    return new Promise((resolve) => zlib.gzip(bytes, { level: 1 }, (err, out) => resolve(err ? null : out)))
  }

  // Byte-range read for LARGE files. A whole-file fs.read of a multi-MB session
  // JSONL serializes into ONE giant WS frame; some corporate SSH proxies kill the
  // tunnel mid-frame, the client sees only a pong gap, and the read times out
  // forever (inc-1783532915925: 11.4MB history → 30s timeout loop). Range reads
  // keep every frame small enough to survive the proxy, and double as the
  // incremental "only the appended bytes" path for turn deltas.
  // Returns base64 (byte-exact — a range can split a UTF-8 char; the CLIENT
  // reassembles bytes then decodes). eof lets the caller stop without a stat race.
  async function cmdFsReadRange(cmd: Record<string, unknown>): Promise<Answer> {
    const got = await readRangeBytes(cmd.path as string, cmd.start, cmd.length)
    if (!got.ok) return fail(got.error)
    const { bytes, fileSize, eof } = got
    const bytesRead = bytes.length
    if (bytesRead === 0) return ok({ data: '', bytesRead: 0, fileSize, eof })
    // fs-read-range-gz-v1: gzipped off this loop (zlib's thread pool) when the caller asked.
    const gz = cmd.gz === true && bytesRead >= RANGE_GZ_MIN_BYTES ? await gzipRange(bytes) : null
    return ok({
      ...(gz && gz.length < bytesRead ? { dataGz: gz.toString('base64') } : { data: bytes.toString('base64') }),
      bytesRead,
      fileSize,
      eof,
    })
  }

  /**
   * fs.readRange's read, its bytes as read: what the command encodes for its frame, and what a
   * server running this runtime in its own process reads directly (DaemonRuntime.readRangeBytes),
   * with no frame and no base64 between it and the bytes. `start` and `length` as the command
   * takes them (a bad start reads from 0, a bad length 1 MB, at most 4 MB). `bytes` is the
   * caller's own buffer.
   */
  async function readRangeBytes(rawPath: string, rawStart: unknown, rawLength: unknown): Promise<RangeBytesAnswer> {
    let filePath = rawPath
    const start = typeof rawStart === 'number' && rawStart >= 0 ? rawStart : 0
    const length = typeof rawLength === 'number' && rawLength > 0
      ? Math.min(rawLength, 4 * 1024 * 1024) : 1024 * 1024
    if (!filePath) return { ok: false, error: 'fs.readRange: missing path' }

    if (filePath === '~' || filePath.startsWith('~/')) {
      filePath = HOME_DIR + filePath.slice(1)
    }
    const asked = filePath
    for (let look = 1; ; look++) {
      // An archived session's file: the range is decompressed out of its archive, nothing restored.
      // Ranges that go forward continue one stream, and ones that go back are answered from what
      // a stream already passed (transcript-read-through.ts).
      const through = await readThrough(asked, CLAUDE_PROJECTS_DIRS)
      filePath = asked
      if (through.archived) {
        const f = through.archived
        if (start >= f.size) return { ok: true, bytes: Buffer.alloc(0), fileSize: f.size, eof: true }
        try {
          const bytes = await f.read(start, Math.min(length, f.size - start))
          if (bytes.length === 0) return { ok: false, error: 'fs.readRange failed: the archived copy of ' + f.rel + ' is shorter than its manifest says' }
          return { ok: true, bytes, fileSize: f.size, eof: start + bytes.length >= f.size }
        } catch (err: unknown) {
          // Restored under this read (a start): the plain file is there now, read below.
          if (!isArchiveGone(err)) return { ok: false, error: 'fs.readRange failed: ' + (err as Error).message }
        }
      } else filePath = through.at

      let fh: fs.promises.FileHandle | null = null
      try {
        // Same FIFO guard as fs.read: stat BEFORE open (see cmdFsRead).
        const pre = await fs.promises.stat(filePath)
        if (!pre.isFile()) {
          return { ok: false, error: 'fs.readRange failed: not a regular file (ENOTFILE)' }
        }
        fh = await fs.promises.open(filePath, 'r')
        const st = await fh.stat()
        if (start >= st.size) {
          return { ok: true, bytes: Buffer.alloc(0), fileSize: st.size, eof: true }
        }
        const toRead = Math.min(length, st.size - start)
        const buf = Buffer.alloc(toRead)
        const { bytesRead } = await fh.read(buf, 0, toRead, start)
        return { ok: true, bytes: buf.subarray(0, bytesRead), fileSize: st.size, eof: start + bytesRead >= st.size }
      } catch (err: unknown) {
        // Renamed between the look and the open (a pass, a restore): look again.
        if (look < READ_LOOKS && movedSinceLook(err, through, asked)) continue
        const e = err as NodeJS.ErrnoException
        const code = e.code ?? ''
        return { ok: false, error: 'fs.readRange failed: ' + e.message + (code ? ' (' + code + ')' : '') }
      } finally {
        try { await fh?.close() } catch { /* already closed */ }
      }
    }
  }

  const answers: Answers<W> = {
    'fs.read': cmdFsRead, 'fs.readImage': cmdFsReadImage, 'fs.readBounded': cmdFsReadBounded, 'fs.readRange': cmdFsReadRange,
    'fs.ls': cmdFsLs, 'fs.find': cmdFsFind, 'fs.stat': cmdFsStat, 'fs.resolvePath': cmdFsResolvePath, 'fs.grep': cmdFsGrep,
  }
  return { answers, looksLikeImage, readRangeBytes }
}
