/**
 * A picture a person sent is never put in a temp dir that a reboot empties (2026-12-17: every
 * picture sent before the Mac's reboot was gone while the messages that carry them were kept).
 *
 * The class: the bytes of the picture store are in the kept dir (src/lib/kept-image-dir.ts) and
 * IMAGES_DIR is the path a message names them by, a link to it. This holds while
 *  - every file of src/ that names the picture dirs of constants.ts is classified here, so a new
 *    reader, writer or cache has to be looked at: it uses IMAGES_DIR (never a path of its own),
 *    and a cache folder is one the upkeep ages (kept-pictures.ts IMAGE_CACHE_FOLDERS);
 *  - no file builds a picture path from a temp dir or the literal `open-walnut/images` itself;
 *  - the server keeps the store before it listens.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { IMAGE_CACHE_FOLDERS } from '../../src/core/kept-pictures.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** How a file of src/ uses the picture dirs of constants.ts. Every such file is here, with why. */
const USES: Record<string, string> = {
  'src/constants.ts': 'defines them: IMAGES_DIR is `<log dir>/images`, KEPT_IMAGES_DIR where its bytes are',
  'src/core/kept-pictures.ts': 'the store\'s own upkeep: moves, links, ages the cache folders',
  'src/core/init.ts': 'makes the dirs at start (the link\'s target is made by keepPictureStore)',
  'src/web/routes/images.ts': 'person: THE writer of a person\'s picture (saveImageToDisk), under IMAGES_DIR; the staged phone pictures are read from MOBILE_STAGED_IMAGES_DIR',
  'src/core/offline-merge/apply-inbox-reply.ts': 'person: places a picture the companion took for a letter reply, by its bare name, under IMAGES_DIR',
  'src/core/answer-pictures.ts': 'person: reads and names the pictures of a stored turn by bare name under IMAGES_DIR',
  'src/web/routes/human-inbox-turn-pictures.ts': 'person: reads and removes the pictures of one refused turn, by bare name under IMAGES_DIR',
  'src/web/routes/org-threads-v1.ts': 'person: the paths of the pictures a reply carries, under IMAGES_DIR',
  'src/core/org/reflection/pain-record.ts': 'person: copies a picture out into a complaint; reads through realpath, so the link and the kept dir are one root',
  'src/core/remote-image-mirror.ts': 'name: tells a picture of this machine\'s store by its path and its name; REMOTE_IMAGES_DIR is the mirror cache, aged 7 days',
  'src/web/routes/local-image.ts': 'name: serves a path; the mirror cache is REMOTE_IMAGES_DIR',
  'src/web/routes/media-v1.ts': 'name: the phone\'s media route; the host cache is under REMOTE_IMAGES_DIR',
  'src/core/drawings/render-file.ts': 'cache: rendered drawings in `IMAGES_DIR/drawings`, with their own sweep',
  'src/providers/local-daemon.ts': 'name: tells the process manager the images dir it must read (the path a message names)',
}

const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const NAMES = /(?<![A-Za-z_])(?:IMAGES_DIR|REMOTE_IMAGES_DIR|MOBILE_STAGED_IMAGES_DIR|KEPT_IMAGES_DIR)\b/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.(?:ts|tsx|mts|cts)$/.test(name)) out.push(full)
  }
  return out
}

const code = new Map(sourceFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f), stripComments(readFileSync(f, 'utf8'))]))

describe('every use of the picture dirs is looked at', () => {
  const users = [...code].filter(([file, text]) => NAMES.test(text) && !/\bconst IMAGES_DIR\b/.test(text) || file === 'src/constants.ts').map(([file]) => file).sort()

  it('names exactly the files that use them: a new reader, writer or cache is classified here, on purpose', () => {
    expect(users).toEqual(Object.keys(USES).sort())
  })

  it('no file builds a picture dir of its own: from a temp dir, or the literal open-walnut/images', () => {
    const offenders: string[] = []
    for (const [file, text] of code) {
      // The manifest only describes the places.
      if (file === 'src/lib/kept-image-dir.ts' || file === 'src/core/home-manifest/outside-entries.ts') continue
      if (/open-walnut[/\\]images/.test(text)) offenders.push(`${file}: names open-walnut/images`)
      for (const line of text.split('\n')) {
        if (!/path\.join\(/.test(line) || !/['"`]images['"`]/.test(line)) continue
        if (/\b(?:tmpdir|LOG_DIR|SHARED_DAEMON_DIR)\b|['"`]\/tmp/.test(line) && file !== 'src/constants.ts') offenders.push(`${file}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('a cache folder that follows the store into the kept dir is one the upkeep ages (or has its own sweep)', () => {
    expect([...IMAGE_CACHE_FOLDERS]).toEqual(['remote', 'mobile'])
    expect(code.get('src/constants.ts')).toContain("path.join(IMAGES_DIR, 'remote')")
    expect(code.get('src/constants.ts')).toContain("path.join(IMAGES_DIR, 'mobile')")
    expect(code.get('src/core/drawings/render-file.ts')).toContain('MAX_IDLE_MS')
  })
})

describe('the server keeps the picture store before it listens', () => {
  const server = readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
  const body = server.indexOf('export async function startServer(')

  it('is awaited in startServer, after the directories are made and before anything listens or saves a picture', () => {
    const init = server.indexOf('await initDirectories()', body)
    const keep = server.indexOf('await kept.keepPictureStore()', body)
    const listen = server.indexOf('listenAfterHold(() => listenAttempt(', body)
    expect(body).toBeGreaterThan(0)
    expect(init).toBeGreaterThan(body)
    expect(keep).toBeGreaterThan(init)
    expect(listen).toBeGreaterThan(keep)
    // and before the first route table is mounted
    const firstRouter = server.indexOf("imagesRouter", body)
    if (firstRouter > 0) expect(firstRouter).toBeGreaterThan(keep)
  })

  it('does no synchronous filesystem call of its own', () => {
    const own = readFileSync(path.join(ROOT, 'src/core/kept-pictures.ts'), 'utf8')
    expect(stripComments(own)).not.toMatch(/\b(?:fs|fsp)\.\w+Sync\(|execSync|spawnSync/)
  })
})
