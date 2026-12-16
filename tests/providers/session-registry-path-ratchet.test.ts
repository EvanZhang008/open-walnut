/**
 * Class guard: every reader and writer of a session daemon's registry asks
 * src/providers/session-registry-path.ts where it is.
 *
 * The class (2026-12-15): the registry is in the runtime dir for a daemon program (mode 'start') and
 * in the state dir for a host's one service (mode 'service'). The server's fold prewarm and its
 * `--prewarm-folds` child each joined `sessions.json` onto the runtime dir themselves, so on every
 * `serve` and `lead` host they read a registry that is not there and prepared nothing.
 *
 * (a) A scan of src/ and scripts/: a file that names `sessions.json` anywhere in a string or template
 *     literal (comments do not count) and is not on the known list picked the registry's place itself.
 *     Shell scripts are not scanned (scripts/lib/daemon-dir.sh names it as a marker only).
 * (b) The resolver's two fixed places are called only by the files that know which one they mean;
 *     a new caller asks sessionRegistryFile, which chooses by the runtime's mode.
 * (c) The daemon's own REGISTRY_FILE and the server's prewarm use the resolver.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { programRegistryFile, serviceRegistryFile, sessionRegistryFile } from '../../src/providers/session-registry-path.js'

const SESSION_REGISTRY_NAME = 'sessions.json'
/** The name in a literal: alone, after a dir, a quote, a space or a shell variable, with or without a suffix. */
const NAMED = /(?:^|[\/"'\s$}])sessions\.json\b/

const ROOT = path.resolve(__dirname, '../..')
const RESOLVER = 'src/providers/session-registry-path.ts'

/** Files whose `sessions.json` literal is another file of that name, or only a name, each with its reason. */
const OTHER_FILES_OF_THAT_NAME: Record<string, string> = {
  [RESOLVER]: 'the resolver: the one place the registry is named',
  'src/lib/daemon-dir.ts': 'a marker name a daemon leaves in a runtime dir it used (lstat only, never read as a registry)',
  'src/constants.ts': 'the server\'s pre-SQLite session store in its data home',
  'src/web/routes/file-ops.ts': 'the server\'s session store in its data home, listed as a protected file',
  'src/core/replication/kinds/sessions.ts': 'a replica\'s cache of the leader\'s sessions in the data home',
  'src/core/leader/switch/home-path-rules.ts': 'the server\'s session store in the data home, moved by the leader switch',
  'src/core/first-run.ts': 'the server\'s session store in the data home, a first-run marker',
  'src/core/home-manifest/home-entries.ts': 'the home manifest entry of the server\'s pre-SQLite session store',
  'src/core/home-manifest/home-nested-entries.ts': 'the vault\'s unlock sessions (vault/sessions.json)',
  'src/core/home-manifest/outside-entries.ts': 'the vault\'s unlock sessions outside the data home',
  'src/core/vault/session-store.ts': 'the vault\'s unlock sessions',
  'src/core/session-db-migration.ts': 'the server\'s pre-SQLite session store in its data home, and its migration backup',
  'src/integrations/git-sync.ts': 'the data repo\'s ignore list keeps the server\'s session store out of git',
}

/** Callers of the two fixed places, each with why it means that place and not the runtime's mode. */
const FIXED_PLACE_CALLERS: Record<string, string> = {
  [RESOLVER]: 'sessionRegistryFile is built on them',
  'src/providers/daemon-service-handover.ts': 'the handover writes a service\'s registry, by its state dir',
  'src/providers/service-set-remove.ts': 'a service set is a service: its registry is in its install root',
  'src/providers/daemon-older-release-door.ts': 'the link older releases read, in the shared runtime dir they run in',
  'src/providers/daemon-standalone.ts': 'logs that link (daemon-older-release-door.ts)',
  'src/providers/remote-fold-prewarm.ts': 'probes an unmanaged remote daemon program (mode start); a managed one returns before it',
  'scripts/leader-switch/machine-ops.ts': 'the leader-switch rehearsal runs isolated daemon programs (mode start)',
  'src/providers/local-daemon.ts': 'an upgrade replaces a daemon program (mode start); a host\'s one service starts in process and resolves by mode',
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      // Not the repo's code: generated data, dependencies, and the gitignored local-only scripts.
      if (full === path.join(ROOT, 'src/data') || full === path.join(ROOT, 'scripts/local') || entry.name === 'node_modules') continue
      sourceFiles(full, out)
    } else if (/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(path.relative(ROOT, full))
    }
  }
  return out
}

/** The text of every string and template literal in a file: comments are not literals. */
function literalTexts(rel: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  if (!text.includes(SESSION_REGISTRY_NAME)) return []
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) out.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return out
}

const FILES = [...sourceFiles(path.join(ROOT, 'src')), ...sourceFiles(path.join(ROOT, 'scripts'))].sort()

describe('(a) only the resolver names the session registry file', () => {
  const naming = FILES.filter((rel) => literalTexts(rel).some((t) => NAMED.test(t)))

  it('no other file joins sessions.json onto a dir of its choosing', () => {
    const unknown = naming.filter((rel) => !(rel in OTHER_FILES_OF_THAT_NAME))
    expect(
      unknown,
      `${unknown.join(', ')} names sessions.json in a string. If it is a session daemon's registry, ask `
      + `${RESOLVER} (sessionRegistryFile by the runtime's mode): the registry is in the runtime dir for a daemon `
      + 'program and in the state dir for a host\'s one service, and a reader that picks one itself reads the wrong one '
      + 'on the other kind of host. If it is another file of that name, add it to OTHER_FILES_OF_THAT_NAME with its reason.',
    ).toEqual([])
  })

  it('the known list holds no file that stopped naming it', () => {
    expect(Object.keys(OTHER_FILES_OF_THAT_NAME).filter((rel) => !naming.includes(rel)), 'remove these from OTHER_FILES_OF_THAT_NAME').toEqual([])
  })
})

describe('(b) the fixed places are called only where the place is known', () => {
  const calling = FILES.filter((rel) => /\b(?:programRegistryFile|serviceRegistryFile)\s*\(/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')))

  it('a new caller asks sessionRegistryFile instead', () => {
    const unknown = calling.filter((rel) => !(rel in FIXED_PLACE_CALLERS))
    expect(
      unknown,
      `${unknown.join(', ')} calls programRegistryFile or serviceRegistryFile. Unless the file only ever means that one `
      + 'kind of daemon, call sessionRegistryFile with the runtime\'s mode; otherwise add it to FIXED_PLACE_CALLERS with its reason.',
    ).toEqual([])
  })

  it('the known list holds no file that stopped calling them', () => {
    expect(Object.keys(FIXED_PLACE_CALLERS).filter((rel) => !calling.includes(rel)), 'remove these from FIXED_PLACE_CALLERS').toEqual([])
  })
})

describe('(c) the daemon and the server resolve it the same way', () => {
  it('the daemon\'s REGISTRY_FILE is the resolver\'s, by its mode, or the file the server named for a prewarm child', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(src).toMatch(/const REGISTRY_FILE = options\.registryFile \|\| sessionRegistryFile\(\{ service: SERVICE_MODE, daemonDir: DAEMON_DIR, stateDir: DAEMON_STATE_DIR \}\)/)
    // Only a --prewarm-folds child is handed a file.
    expect(src).toMatch(/action === '--prewarm-folds' && process\.env\[FOLD_PREWARM_REGISTRY_ENV\]/)
  })

  it('the server finds a runtime\'s registry through the resolver', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/providers/local-daemon.ts'), 'utf8')
    expect(src).toMatch(/sessionRegistryFile\(\{ service: !!this\.service, daemonDir: env\.WALNUT_DAEMON_DIR \|\| this\.daemonDir, stateDir: env\.WALNUT_DAEMON_STATE_DIR \}\)/)
  })

  it('the name in a literal is found however it is written', () => {
    for (const t of ['sessions.json', '/d/sessions.json', 'cat "$D/sessions.json" 2>/dev/null', '${dir}/sessions.json.tmp', "'sessions.json'"]) expect(NAMED.test(t), t).toBe(true)
    for (const t of ['my-sessions.json', 'sessions.jsonl', 'sessions']) expect(NAMED.test(t), t).toBe(false)
  })

  it('picks the state dir only for a service that has one', () => {
    expect(sessionRegistryFile({ service: true, daemonDir: '/r/rt', stateDir: '/r/daemon' })).toBe(serviceRegistryFile('/r/daemon'))
    expect(sessionRegistryFile({ service: true, daemonDir: '/r/rt', stateDir: '' })).toBe(programRegistryFile('/r/rt'))
    expect(sessionRegistryFile({ service: false, daemonDir: '/r/rt', stateDir: '/r/daemon' })).toBe(programRegistryFile('/r/rt'))
    expect(serviceRegistryFile('/r/daemon')).toBe('/r/daemon/sessions.json')
    expect(programRegistryFile('/tmp/open-walnut')).toBe('/tmp/open-walnut/sessions.json')
  })
})
