/**
 * Class guard: every reader and writer of a session daemon's registry asks
 * src/providers/session-registry-path.ts where it is.
 *
 * The class (2026-12-15): the registry is in the runtime dir for a daemon program (mode 'start') and
 * in the state dir for a host's one service (mode 'service'). The server's fold prewarm and its
 * `--prewarm-folds` child each joined `sessions.json` onto the runtime dir themselves, so on every
 * `serve` and `lead` host they read a registry that is not there and prepared nothing.
 *
 * (a) A scan of the repo's code (every tracked or new file but tests/, docs/, vendor/, patches/ and
 *     .github/): a file that names `sessions.json` and is not on the known list picked the registry's
 *     place itself. In TS and JS, every string and template literal counts, and a `+` or template
 *     built only from literals counts by its whole text (comments do not count); in a shell or Python
 *     file, every line that is not a comment.
 *     Not scanned: .github/workflows/fresh-mac-join.yml removes /tmp/open-walnut/sessions.json on
 *     purpose (the older published release it joins from runs a daemon program there); a workflow
 *     change needs the owner's approval, so it is not on a list here.
 * (b) The resolver's two fixed places are named (called, imported under another name, or read off a
 *     namespace import) only by the files that know which one they mean; a new caller asks
 *     sessionRegistryFile, which chooses by the runtime's mode.
 * (c) The daemon's own REGISTRY_FILE and the server's prewarm use the resolver, imported under its own
 *     name. What they read is pinned by behaviour: local-daemon-service-fold-prewarm.test.ts and
 *     fold-prewarm-service-registry-twins-e2e.test.ts.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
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
  'src/core/hosts/user-data-copy.ts': "a data home's pre-SQLite session store, a name host_copy refuses to carry off the machine (never read)",
  'scripts/lib/daemon-dir.sh': 'the shell copy of that marker list (src/lib/daemon-dir.ts)',
  'scripts/run-live-daemon-tests.sh': 'clears the registry of the daemon programs (mode start) the live tests run in the two default runtime dirs',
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
  'src/providers/remote-fold-prewarm.ts': 'probes an unmanaged remote daemon program (mode start) and hands its child that file; a managed host and a host\'s one service return before it',
  'scripts/leader-switch/machine-ops.ts': 'the leader-switch rehearsal runs isolated daemon programs (mode start)',
  'src/providers/local-daemon.ts': 'an upgrade replaces a daemon program (mode start); a host\'s one service starts in process and resolves by mode',
}

const CODE = /\.(?:[cm]?[jt]s|tsx)$/
const SCRIPT = /\.(?:sh|bash|zsh|py)$/

/** The repo's code: tracked and new files, but not tests, docs, others' code, generated data or the local-only scripts. */
function repoFiles(): string[] {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const skip = ['tests/', 'docs/', 'vendor/', 'patches/', '.github/', 'src/data/', 'scripts/local/']
  return listed.split('\n')
    .filter((rel) => rel && !skip.some((dir) => rel.startsWith(dir)) && !rel.split('/').includes('node_modules'))
    .filter((rel) => (CODE.test(rel) && !rel.endsWith('.d.ts')) || SCRIPT.test(rel))
    .filter((rel) => fs.existsSync(path.join(ROOT, rel)))
    .sort()
}

function parse(rel: string, text: string): ts.SourceFile {
  return ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/** The whole text of an expression built only from literals (`'a' + 'b'`, a template of literals), or null. */
function folded(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return folded(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = folded(node.left)
    const right = left === null ? null : folded(node.right)
    return left === null || right === null ? null : left + right
  }
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text
    for (const span of node.templateSpans) {
      const part = folded(span.expression)
      if (part === null) return null
      out += part + span.literal.text
    }
    return out
  }
  return null
}

/** The texts a file says: in code every literal and every literal-only `+` or template; in a script every line that is not a comment. */
function literalTexts(rel: string): string[] {
  const text = fs.readFileSync(path.resolve(ROOT, rel), 'utf8')
  // The name whole, or its first part ending a literal or meeting a template slot: a name built from pieces is still read.
  if (!/sessions(?:\.json|['"`$])/.test(text)) return []
  if (SCRIPT.test(rel)) return text.split('\n').filter((line) => !line.trimStart().startsWith('#'))
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) out.push(node.text)
    else if (ts.isBinaryExpression(node) || ts.isTemplateExpression(node)) { const whole = folded(node); if (whole !== null) out.push(whole) }
    ts.forEachChild(node, visit)
  }
  visit(parse(rel, text))
  return out
}

const FIXED_PLACES = new Set(['programRegistryFile', 'serviceRegistryFile'])

/** The file names a fixed place in its code: as an identifier anywhere (a call, an import under another name, a namespace member) or a member string. */
function namesFixedPlace(rel: string): boolean {
  if (!CODE.test(rel)) return false
  const text = fs.readFileSync(path.resolve(ROOT, rel), 'utf8')
  if (!text.includes('RegistryFile')) return false
  let found = false
  const visit = (node: ts.Node): void => {
    if (found) return
    if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && FIXED_PLACES.has(node.text)) { found = true; return }
    ts.forEachChild(node, visit)
  }
  visit(parse(rel, text))
  return found
}

/** How `rel` imports `name` from the resolver: its own name, another name, or not at all. */
function resolverImport(rel: string, name: string): 'own' | 'renamed' | 'none' {
  const file = parse(rel, fs.readFileSync(path.resolve(ROOT, rel), 'utf8'))
  for (const st of file.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !/\/session-registry-path(?:\.[jt]s)?$/.test(st.moduleSpecifier.text)) continue
    const bindings = st.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const el of bindings.elements) {
      if ((el.propertyName ?? el.name).text === name) return el.propertyName && el.propertyName.text !== el.name.text ? 'renamed' : 'own'
    }
  }
  return 'none'
}

const FILES = repoFiles()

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
  const calling = FILES.filter(namesFixedPlace)

  it('a new caller asks sessionRegistryFile instead', () => {
    const unknown = calling.filter((rel) => !(rel in FIXED_PLACE_CALLERS))
    expect(
      unknown,
      `${unknown.join(', ')} calls programRegistryFile or serviceRegistryFile. Unless the file only ever means that one `
      + 'kind of daemon (a call, an import under another name and a namespace member all count), call sessionRegistryFile with the runtime\'s mode; otherwise add it to FIXED_PLACE_CALLERS with its reason.',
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
    // The resolver's own function, not a local one of that name or another imported under it.
    expect(resolverImport('src/providers/daemon-standalone.ts', 'sessionRegistryFile')).toBe('own')
    expect(resolverImport('src/providers/daemon-standalone.ts', 'FOLD_PREWARM_REGISTRY_ENV')).toBe('own')
  })

  it('the server finds a runtime\'s registry through the resolver', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/providers/local-daemon.ts'), 'utf8')
    expect(src).toMatch(/sessionRegistryFile\(\{ service: !!this\.service, daemonDir: env\.WALNUT_DAEMON_DIR \|\| this\.daemonDir, stateDir: env\.WALNUT_DAEMON_STATE_DIR \}\)/)
    expect(resolverImport('src/providers/local-daemon.ts', 'sessionRegistryFile')).toBe('own')
  })

  it('a name built from pieces, a renamed import and a script line are all seen', () => {
    // Absolute paths outside the repo (path.resolve keeps them): nothing another scan of the repo lists.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-ratchet-probe-'))
    const tmp = (name: string, body: string): string => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, body)
      return file
    }
    try {
      const built = tmp('built.ts', "const f = dir + '/' + ('sessions' + '.json')\nconst g = `${'sessions'}.json`\n")
      const comment = tmp('comment.ts', '// sessions.json in a comment\nconst x = 1\n')
      const renamed = tmp('renamed.ts', "import { programRegistryFile as reg } from '../../src/providers/session-registry-path.js'\nreg('/d')\n")
      const ns = tmp('ns.ts', "import * as where from '../../src/providers/session-registry-path.js'\nwhere.serviceRegistryFile('/d')\n")
      const script = tmp('script.sh', '# sessions.json in a comment\nrm -f "$D/sessions.json"\n')
      const scriptComment = tmp('comment.sh', '# sessions.json in a comment only\n')
      expect(literalTexts(built).filter((t) => NAMED.test(t))).toEqual(['sessions.json', 'sessions.json'])
      expect(literalTexts(comment).some((t) => NAMED.test(t))).toBe(false)
      expect(namesFixedPlace(renamed)).toBe(true)
      expect(namesFixedPlace(ns)).toBe(true)
      expect(literalTexts(script).some((t) => NAMED.test(t))).toBe(true)
      expect(literalTexts(scriptComment).some((t) => NAMED.test(t))).toBe(false)
      expect(resolverImport(renamed, 'programRegistryFile')).toBe('renamed')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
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
