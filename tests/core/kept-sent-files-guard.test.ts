/**
 * What a person sent is never put in a temp dir that a reboot empties (2026-12-17: every picture
 * sent before the Mac's reboot was gone while the messages that carry them were kept).
 *
 * The class: the bytes are in the kept dir (src/lib/kept-sent-dirs.ts) and IMAGES_DIR / PASTES_DIR
 * are the paths a message names them by, links to it. This holds while
 *  - every file of src/ that names those dirs of constants.ts is classified here, so a new reader,
 *    writer or cache has to be looked at: it uses the constant (never a path of its own), and a
 *    writer saves through withRepairedFolder (core/kept-sent-files.ts);
 *  - no file builds such a dir from a temp dir or the literal `open-walnut/images`;
 *  - nothing ages or removes what is kept;
 *  - the server keeps the folders before it listens.
 * The behaviour is walked through the real server in tests/e2e/kept-sent-files-class.test.ts, and
 * every other place under a temp dir is stated in tests/core/temp-dir-content-ratchet.test.ts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PICTURE_CACHE_FOLDERS } from '../../src/core/kept-sent-files.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** How a file of src/ uses the dirs of what a person sent. Every such file is here, with why. */
const USES: Record<string, string> = {
  'src/constants.ts': 'defines them: IMAGES_DIR and PASTES_DIR are `<log dir>/<kind>`, KEPT_IMAGES_DIR and KEPT_PASTES_DIR where the bytes are',
  'src/core/kept-sent-files.ts': 'the one upkeep: moves, links, repairs; never removes',
  'src/web/routes/images.ts': 'person: THE writer of a person\'s picture (saveImageToDisk, through withRepairedFolder), under IMAGES_DIR; the staged phone pictures are read from MOBILE_STAGED_IMAGES_DIR',
  'src/web/routes/pastes.ts': 'person: THE writer of a person\'s paste, through withRepairedFolder, under PASTES_DIR',
  'src/core/sessions/quick-start-spill.ts': 'person: THE writer of a Quick Start message past the inline limit on this machine (the only copy of the full text), through withRepairedFolder, under PASTES_DIR; another host\'s staging copy stays in /tmp',
  'src/core/answer-pictures.ts': 'person: reads and names the pictures of a stored turn by bare name under IMAGES_DIR; placePictureNamed writes through withRepairedFolder',
  'src/web/routes/human-inbox-turn-pictures.ts': 'person: reads and removes the pictures of one refused turn, by bare name under IMAGES_DIR',
  'src/web/routes/org-threads-v1.ts': 'person: the paths of the pictures a reply carries, under IMAGES_DIR',
  'src/core/boards/choice-threads.ts': 'person: the paths of the pictures his answer to a Board choice carries, under IMAGES_DIR',
  'src/core/human-inbox/letter-threads.ts': 'person: the paths of the pictures his answer to a letter carries, under IMAGES_DIR',
  'src/core/org/reflection/pain-record.ts': 'person: copies a picture out into a complaint; reads through realpath, so the link and the kept dir are one root',
  'src/core/remote-image-mirror.ts': 'name: tells a picture of this machine\'s store by its path and its name; REMOTE_IMAGES_DIR is the mirror cache, never aged',
  'src/web/routes/local-image.ts': 'name: serves a path, repairing the link through repairSentFolderWithin; the mirror cache is REMOTE_IMAGES_DIR',
  'src/web/routes/media-v1.ts': 'name: the phone\'s media route; the host cache is under REMOTE_IMAGES_DIR',
  'src/core/drawings/render-file.ts': 'cache: rendered drawings in `IMAGES_DIR/drawings`, with their own sweep',
  'src/providers/local-daemon.ts': 'name: tells the process manager the images dir it must read (the path a message names)',
  'src/providers/outbound-uploads.ts': 'name: ships a paste to a session\'s host; reads it through realpath, so the link and the kept dir are one root',
}

/** The files that save what a person sent, and so must go through withRepairedFolder. */
const WRITERS = ['src/web/routes/images.ts', 'src/web/routes/pastes.ts', 'src/core/answer-pictures.ts', 'src/core/sessions/quick-start-spill.ts']

const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const NAMES = /(?<![A-Za-z_])(?:IMAGES_DIR|REMOTE_IMAGES_DIR|MOBILE_STAGED_IMAGES_DIR|KEPT_IMAGES_DIR|PASTES_DIR|KEPT_PASTES_DIR)\b/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.(?:ts|tsx|mts|cts)$/.test(name)) out.push(full)
  }
  return out
}

const code = new Map(sourceFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f), stripComments(readFileSync(f, 'utf8'))]))

describe('every use of the dirs of what a person sent is looked at', () => {
  const users = [...code].filter(([file, text]) => NAMES.test(text) && !/\bconst IMAGES_DIR\b/.test(text) || file === 'src/constants.ts').map(([file]) => file).sort()

  it('names exactly the files that use them: a new reader, writer or cache is classified here, on purpose', () => {
    expect(users).toEqual(Object.keys(USES).sort())
  })

  it('every writer saves through withRepairedFolder, so a link that is gone or points at nothing never loses a save', () => {
    for (const file of WRITERS) expect(code.get(file), file).toContain('withRepairedFolder(')
  })

  it('no file builds such a dir of its own: from a temp dir, or the literal open-walnut/images or open-walnut/pastes', () => {
    const offenders: string[] = []
    for (const [file, text] of code) {
      // The manifest only describes the places.
      if (file === 'src/lib/kept-sent-dirs.ts' || file === 'src/core/home-manifest/outside-entries.ts') continue
      if (/open-walnut[/\\](?:images|pastes)/.test(text)) offenders.push(`${file}: names open-walnut/images or pastes`)
      for (const line of text.split('\n')) {
        if (!/path\.join\(/.test(line) || !/['"`](?:images|pastes)['"`]/.test(line)) continue
        if (/\b(?:tmpdir|LOG_DIR|SHARED_DAEMON_DIR)\b|['"`]\/tmp/.test(line) && file !== 'src/constants.ts') offenders.push(`${file}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('a cache folder that follows the store into the kept dir is kept out of Time Machine, never aged or removed', () => {
    expect([...PICTURE_CACHE_FOLDERS]).toEqual(['remote', 'mobile', 'drawings'])
    expect(code.get('src/constants.ts')).toContain("path.join(IMAGES_DIR, 'remote')")
    expect(code.get('src/constants.ts')).toContain("path.join(IMAGES_DIR, 'mobile')")
    expect(code.get('src/core/drawings/render-file.ts')).toContain('MAX_IDLE_MS')
  })
})

describe('nothing ages or removes what is kept', () => {
  it('src/ has no sweep of the picture store: no pruneImageCaches, no age constant', () => {
    const found = [...code].filter(([, text]) => /pruneImageCaches|IMAGE_CACHE_MAX_AGE|IMAGE_CACHE_FOLDERS|EMPTY_FOLDER_GRACE/.test(text)).map(([f]) => f)
    expect(found).toEqual([])
  })

  it('the one narrow removal: partial copies of a crashed move, by their exact name, and old ones only', () => {
    const move = code.get('src/core/observability/kept-move.ts')!
    const sweep = move.slice(move.indexOf('export async function sweepPartFiles'))
    expect(sweep.match(/\.unlink\(/g)).toHaveLength(1)
    expect(sweep).toContain('PART_FILE_RE.test(e.name)')
    expect(sweep).toContain('PART_FILE_STALE_MS')
    expect(move).toContain('PART_FILE_RE = /^\\..+\\.part-\\d+$/')
    // no other file of src/ calls it but the upkeep
    const users = [...code].filter(([f, t]) => /\bsweepPartFiles\(/.test(t) && f !== 'src/core/observability/kept-move.ts').map(([f]) => f)
    expect(users).toEqual(['src/core/kept-sent-files.ts'])
  })

  it('the upkeep module removes no file itself: its only unlink is the link to a kept dir that is gone', () => {
    const own = code.get('src/core/kept-sent-files.ts')!
    expect(own).not.toMatch(/\.(?:rm|rmdir|rmSync|truncate)\(|\bremoveTree/)
    expect(own.match(/\.unlink\(/g)).toHaveLength(1)
    expect(own).toContain('.unlink(scratch)')
  })
})

describe('the server keeps the folders before it listens', () => {
  const server = readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
  const body = server.indexOf('export async function startServer(')

  it('is awaited in startServer, after the directories are made and before anything listens or saves', () => {
    const init = server.indexOf('await initDirectories()', body)
    const keep = server.indexOf('await kept.keepSentFolders()', body)
    const listen = server.indexOf('listenAfterHold(() => listenAttempt(', body)
    expect(body).toBeGreaterThan(0)
    expect(init).toBeGreaterThan(body)
    expect(keep).toBeGreaterThan(init)
    expect(listen).toBeGreaterThan(keep)
    // and before the first route table is mounted
    const firstRouter = server.indexOf('imagesRouter', body)
    if (firstRouter > 0) expect(firstRouter).toBeGreaterThan(keep)
  })

  it('does no synchronous filesystem call of its own', () => {
    for (const file of ['src/core/kept-sent-files.ts', 'src/core/observability/kept-move.ts']) {
      const own = readFileSync(path.join(ROOT, file), 'utf8')
      expect(stripComments(own), file).not.toMatch(/\b(?:fs|fsp)\.\w+Sync\(|execSync|spawnSync/)
    }
  })
})
