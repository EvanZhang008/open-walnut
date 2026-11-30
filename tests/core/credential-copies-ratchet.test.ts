/**
 * Class guard: a credential's bytes can sit under another name than the credential's own, and every
 * deny list must refuse those too.
 *
 *   - an atomic write's temp file (`.open-walnut-<hex>.tmp`, in the target's folder until the rename:
 *     a crash leaves it, holding e.g. auth.json's token hashes, and its name does not say which file
 *     it is for),
 *   - a backup (`auth.json.bak`) and a damaged file set aside (`.corrupt-<time>`, `.conflicted-<time>`).
 *
 * (a) Each list refuses, for every credential name it refuses, the plain name, its copies, and a write
 *     temp beside it, and still lets an unrelated file through (a list does not widen past copies and temps).
 * (b) A scan of src/: a file that names `auth.json` or `bridge-tokens.json` as a string literal and is
 *     not on the known list is a new deny list (or a new reader) that keeps its own copy of the names.
 *     It must ask src/providers/credential-files-core.ts instead, so the copies and temps are covered.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { areaModuleText, daemonRuntimeText } from '../helpers/daemon-runtime-text.js'
import {
  CREDENTIAL_FILE_NAMES, CREDENTIAL_FILES_IN_DATA_DIR, isCredentialFileName, refusedWithCopies,
  isWriteTempName, copyOfName, copyOfPath,
} from '../../src/providers/credential-files-core.js'
import { WALNUT_HOME } from '../../src/constants.js'

const { CONFIG_HISTORY_DIR_NAME } = await import('../../src/core/config-history-name.js')
const { isSecretPath } = await import('../../src/web/routes/file-content.js')
const { isRevealSecretPath } = await import('../../src/web/routes/files.js')
const { deniedName: replicaCopyDeniedName } = await import('../../src/web/routes/file-content-replica-copy.js')
const { isSecretForMutation } = await import('../../src/web/routes/file-ops.js')
const { protectedPath } = await import('../../src/core/hosts/host-copy-paths.js')

const ROOT = path.resolve(__dirname, '../..')
const TEMP = '.open-walnut-0123456789abcdef.tmp'
/** What a plain name becomes as a copy, and one name of each kind the writers make today. */
const COPY_SUFFIXES = ['.bak', '.bak.1', '.corrupt-1764504000000', '.corrupt-2026-11-30T12-00-00-000Z', '.conflicted-2026-11-30T12-00-00-000Z']

describe('the shared credential-files module', () => {
  it('knows the write temp, and what a copy is a copy of', () => {
    expect(isWriteTempName(TEMP)).toBe(true)
    expect(isWriteTempName('.open-walnut-notes.tmp')).toBe(false)
    expect(isWriteTempName('.open-walnut-0123.tmp.bak')).toBe(false)
    for (const name of CREDENTIAL_FILE_NAMES) for (const suffix of COPY_SUFFIXES) expect(copyOfName(name + suffix)).toBe(name)
    expect(copyOfName('auth.json')).toBeNull()
    expect(copyOfName('notes.txt')).toBeNull()
    expect(copyOfPath('/h/sync/bridge-tokens.json.bak')).toBe('/h/sync/bridge-tokens.json')
    expect(copyOfPath('/h/sync/bridge-tokens.json')).toBeNull()
    expect([...CREDENTIAL_FILE_NAMES].sort()).toEqual(['auth.json', 'bridge-tokens.json'])
    expect(CREDENTIAL_FILES_IN_DATA_DIR.length).toBe(CREDENTIAL_FILE_NAMES.size)
  })

  it('writes its temp name the way the writers do (src/utils/fs.ts, tmp-sweep.ts)', () => {
    const sweep = fs.readFileSync(path.join(ROOT, 'src/core/tmp-sweep.ts'), 'utf8')
    expect(sweep).toContain('const ORPHAN_RE = /^\\.open-walnut-[0-9a-f]+\\.tmp$/')
    expect(fs.readFileSync(path.join(ROOT, 'src/utils/fs.ts'), 'utf8')).toMatch(/\.open-walnut-\$\{[^}]*randomBytes\(8\)\.toString\('hex'\)\}\.tmp/)
  })
})

// ── (a) every list ──

// The daemon's two lists are closures of createDaemonFsRead / createDaemonFsWrite: rebuilt from the
// runtime's text, as tests/providers/daemon-fs-mutate.test.ts and daemon-fs-read-bounded-range.test.ts do.
function daemonReadDenied(home: string): (p: string) => boolean {
  const source = areaModuleText('src/providers/daemon-fs-read.ts')
  const start = source.indexOf('const FS_READ_BOUNDED_DENIED_DIRS')
  const end = source.indexOf('async function cmdFsReadBounded', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const js = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function('path', 'HOME_DIR', 'CREDENTIAL_FILE_NAMES', 'refusedWithCopies', js + '\nreturn fsReadBoundedDenied;')
  return factory(path, home, CREDENTIAL_FILE_NAMES, refusedWithCopies) as (p: string) => boolean
}

function daemonMutateDenied(home: string): (p: string) => boolean {
  const src = daemonRuntimeText()
  const grabLine = (prefix: string): string => {
    const i = src.indexOf('\n' + prefix)
    expect(i, `${prefix} not found in the daemon`).toBeGreaterThan(-1)
    return src.slice(i + 1, src.indexOf('\n', i + 1) + 1)
  }
  const i = src.indexOf('\nfunction fsMutateDenied(')
  expect(i, 'fsMutateDenied not found in the daemon').toBeGreaterThan(-1)
  const fn = src.slice(i + 1, src.indexOf('\n}', i + 1) + 2)
  const js = ts.transpileModule(grabLine('const FALLBACK_DAEMON_DIR =') + fn, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function('path', 'HOME_DIR', 'daemonEnv', 'isCredentialFileName', 'refusedWithCopies', js + '\nreturn fsMutateDenied;')
  return factory(path, home, {}, isCredentialFileName, refusedWithCopies) as (p: string) => boolean
}

interface ListCase {
  list: string
  /** Does the list refuse this path (a whole path in its own folder)? */
  refuses: (p: string) => boolean
  /** Each credential name the list refuses today, with the folder it is refused in. */
  names: { name: string; dir: string }[]
}

const FAKE_HOME = '/home/someone'
const credentialNames = (dir: (name: string) => string): { name: string; dir: string }[] =>
  CREDENTIAL_FILES_IN_DATA_DIR.map((segments) => ({ name: segments[segments.length - 1]!, dir: dir(segments[segments.length - 1]!) }))
const anywhere = credentialNames(() => '/work/project')
const inDataDir = CREDENTIAL_FILES_IN_DATA_DIR.map((segments) => ({ name: segments[segments.length - 1]!, dir: path.join(WALNUT_HOME, ...segments.slice(0, -1)) }))

const LISTS: ListCase[] = [
  { list: 'daemon fs.readBounded (daemon-fs-read.ts fsReadBoundedDenied)', refuses: daemonReadDenied(FAKE_HOME),
    names: [...anywhere, { name: 'config.yaml', dir: '/work/project' }, { name: '.netrc', dir: '/work/project' }, { name: 'server.pem', dir: '/work/project' }] },
  { list: 'daemon fs mutations (daemon-fs-write.ts fsMutateDenied)', refuses: daemonMutateDenied(FAKE_HOME), names: anywhere },
  { list: 'isSecretPath (file-content.ts)', refuses: isSecretPath,
    names: [...inDataDir, { name: 'config.yaml', dir: '/work/project' }] },
  { list: 'isRevealSecretPath (files.ts)', refuses: isRevealSecretPath,
    names: [...inDataDir, { name: 'config.yaml', dir: '/work/project' }] },
  { list: 'replica copy deniedName (file-content-replica-copy.ts)', refuses: (p) => replicaCopyDeniedName(p.replace(/^\//, '')),
    names: [...anywhere, { name: 'config.yaml', dir: '/work/project' }, { name: '.git-credentials', dir: '/work/project' }] },
  { list: 'isSecretForMutation (file-ops.ts)', refuses: isSecretForMutation,
    names: [...anywhere, { name: 'config.yaml', dir: path.join(os.homedir(), '.open-walnut') }] },
  { list: 'host_copy protectedPath (host-copy-paths.ts)', refuses: (p) => protectedPath(p) !== null, names: anywhere },
]

describe('every deny list refuses a credential name, its copies and a write temp beside it', () => {
  for (const { list, refuses, names } of LISTS) {
    describe(list, () => {
      for (const { name, dir } of names) {
        it(`${name}: plain, every kind of copy, and a write temp in ${dir}`, () => {
          const refusedNot = [name, ...COPY_SUFFIXES.map((s) => name + s), TEMP]
            .filter((file) => !refuses(path.join(dir, file)))
          expect(refusedNot, `${list} lets these through in ${dir}`).toEqual([])
        })
      }
      it('does not widen: an ordinary file, its backup and a non-write temp are not refused', () => {
        const dir = '/work/project'
        for (const file of ['notes.txt', 'notes.txt.bak', 'notes.txt.corrupt-1', '.open-walnut-notes.tmp', 'auth.json.example']) {
          expect(refuses(path.join(dir, file)), `${list} must not refuse ${file}`).toBe(false)
        }
      })
    })
  }

  it('a copy is refused wherever its original is, also beside the data dir paths', () => {
    expect(isSecretPath(path.join(WALNUT_HOME, 'auth.json.bak'))).toBe(true)
    expect(isSecretPath(path.join(WALNUT_HOME, 'sync', 'bridge-tokens.json.corrupt-123'))).toBe(true)
    expect(isSecretPath(path.join(WALNUT_HOME, 'config.yaml.bak'))).toBe(true)
    expect(isRevealSecretPath(path.join(WALNUT_HOME, 'auth.json.bak'))).toBe(true)
  })

  it('the dated full copies of config.yaml Walnut keeps (config.yaml.history/) are refused like config.yaml, by every route list', () => {
    const dated = path.join(WALNUT_HOME, CONFIG_HISTORY_DIR_NAME, 'config-20261114T101112.123Z-abcdef012345.yaml')
    expect(isSecretPath(dated)).toBe(true)
    expect(isRevealSecretPath(dated)).toBe(true)
    expect(isSecretForMutation(dated)).toBe(true)
    expect(isSecretForMutation(path.join(WALNUT_HOME, CONFIG_HISTORY_DIR_NAME))).toBe(true)
    // A folder whose name only starts the same is not it.
    expect(isSecretPath(path.join(WALNUT_HOME, `${CONFIG_HISTORY_DIR_NAME}-notes`, 'a.md'))).toBe(false)
  })
})

// ── (b) no deny list keeps its own copy of the names ──

/** Files that name a credential file as a real path or as a data entry (a writer, a reader, a manifest), not as a deny list. */
const NAMES_AS_REAL_PATHS: Record<string, string> = {
  'src/providers/credential-files-core.ts': 'the shared module: the one place the names are written for the deny lists',
  'src/core/device-store.ts': 'the writer and reader of auth.json (and its .bak)',
  'src/integrations/cloud-bridge-config.ts': 'the writer and reader of sync/bridge-tokens.json',
  'src/core/home-manifest/home-entries.ts': 'the home manifest entry of auth.json (what moves with the leader; marked sensitive)',
  'src/core/home-manifest/home-nested-entries.ts': 'the home manifest entry of sync/bridge-tokens.json (marked sensitive)',
  'src/integrations/git-sync.ts': 'the data repo keeps these out of git: its ignore list names the files it never commits',
}

const NAMED_AS_LITERAL = /['"`](?:[^'"`\n]*\/)?(?:auth|bridge-tokens)\.json['"`]/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (full === path.join(ROOT, 'src/data')) continue
      sourceFiles(full, out)
    } else if (/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name)) {
      out.push(path.relative(ROOT, full))
    }
  }
  return out
}

describe('a file that names a credential file keeps no deny list of its own', () => {
  const naming = sourceFiles(path.join(ROOT, 'src'))
    .filter((rel) => NAMED_AS_LITERAL.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
    .sort()

  it('only the known files name auth.json or bridge-tokens.json as a string', () => {
    const unknown = naming.filter((rel) => !(rel in NAMES_AS_REAL_PATHS))
    expect(
      unknown,
      `${unknown.join(', ')} names a credential file (auth.json, bridge-tokens.json) as a string. A deny list must not keep its own `
      + 'copy of the names: a backup (auth.json.bak), a set-aside copy (.corrupt-<time>) or an atomic write\'s temp (.open-walnut-<hex>.tmp) '
      + 'holds the same bytes and would be let through. Ask src/providers/credential-files-core.ts instead '
      + '(refusedWithCopies, isCredentialFileName, CREDENTIAL_FILES_IN_DATA_DIR) and add the list to LISTS in this test. '
      + 'If the file only reads or writes the credential file itself, add it to NAMES_AS_REAL_PATHS with its reason.',
    ).toEqual([])
  })

  it('the known list holds no file that stopped naming them', () => {
    const stale = Object.keys(NAMES_AS_REAL_PATHS).filter((rel) => !naming.includes(rel))
    expect(stale, 'remove these from NAMES_AS_REAL_PATHS').toEqual([])
  })
})
