/**
 * Every place a built-in plugin's code reads or writes a credential is named in the registry
 * (src/core/plugins/credential-places.ts), found from the source (the experiment
 * plugin_backend_on_host: H2 of the review, 2026-11-29, which found ms-todo's token file and the
 * calendar's sign-ins read and written where a placed backend neither read them nor counted a write).
 *
 * A plugin's code is its folder and what it imports (static and dynamic) among the integration
 * modules and the shared credential helpers (src/core/oauth, src/core/backup, src/core/calendar);
 * Walnut's own stores elsewhere are not a plugin's credential places. A site is, by the TypeScript
 * syntax tree (never a comment): a call handed a credential-like file name (path.join, fs, the
 * plugin's own storage) or the secrets folder, a call of a
 * token-file or OAuth-client helper, the plugin secret store (`.secrets`), the mail calendar
 * credentials service, or a credential field (`auth.token`, `client_secret`, `api_token`).
 * Each site found is classified in SITES below, under the registry place it is (or why it is
 * none); a new one fails until it is, a gone one fails until its line goes, and every registry
 * place must be the place of at least one site. `WALNUT_PRINT_CREDENTIAL_SITES=1` prints them.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { CREDENTIAL_PLACE_PLUGINS, credentialConfigKeys, credentialPlacesKnown, credentialPlacesOf, type CredentialPlace } from '../../../src/core/plugins/credential-places.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const INTEGRATIONS = path.join(ROOT, 'src', 'integrations')
const FOLLOW = ['src/integrations/', 'src/core/oauth/', 'src/core/backup/', 'src/core/calendar/']
const HELPERS = new Set([
  'calendarSignInDir', 'driveTokenPath', 'machineClientPath', 'readMachineClient', 'resolveOAuthClient',
  'readTokenFile', 'writeTokenFile', 'updateTokenFile', 'deleteTokenFile', 'grantHeldElsewhere',
])
/** A string a credential file is named or found by: the secrets folder, or a file named for what it keeps. */
const CREDENTIAL_LITERAL = /^secrets$|(?:secret|token|sign-in|credential|password|oauth|keychain|client)[\w.-]*\.(?:json|txt|pem|key|db)$|\.(?:pem|key|p12)$/i
const CREDENTIAL_FIELDS = new Set(['client_secret', 'api_token', 'apiToken', 'api_key', 'apiKey'])

/** A registry place's handle in SITES: its path, its key, or the plugin that hands it over. */
function handle(p: CredentialPlace): string {
  switch (p.kind) {
    case 'file': case 'dir': return p.rel
    case 'config': return `config:${p.key}`
    case 'core-config': return `core-config:${p.key}`
    case 'plugin': return `plugin:${p.plugin}`
  }
}

/** What each site found is: a registry place's handle, or `none: <why>`. Keyed `<file>: <site>`. */
const SITES: Record<string, Record<string, string>> = {
  calendar: {
    'src/core/backup/gdrive-oauth.ts: client_secret': 'core-config:backup',
    'src/core/backup/gdrive-oauth.ts: deleteTokenFile': 'none: Drive backups\' own sign-in removal (the calendar never calls it)',
    'src/core/backup/gdrive-oauth.ts: driveTokenPath': 'local/backup/gdrive-token.json',
    'src/core/backup/gdrive-oauth.ts: grantHeldElsewhere': 'local/backup/gdrive-token.json',
    "src/core/backup/gdrive-oauth.ts: path.join(dataDir, 'local', 'backup', 'gdrive-client.json')": 'local/backup/gdrive-client.json',
    'src/core/backup/gdrive-oauth.ts: readMachineClient': 'local/backup/gdrive-client.json',
    'src/core/backup/gdrive-oauth.ts: readTokenFile': 'local/backup/gdrive-token.json',
    'src/core/backup/gdrive-oauth.ts: machineClientPath': 'local/backup/gdrive-client.json',
    'src/core/backup/gdrive-oauth.ts: updateTokenFile': 'none: Drive backups\' own token refresh (the calendar never calls it)',
    'src/core/backup/gdrive-oauth.ts: writeTokenFile': 'none: Drive backups\' own sign-in (the calendar never calls it)',
    'src/core/oauth/desktop-oauth.ts: readTokenFile': 'none: the token-file helpers\' own code (a change reads the file before it writes it)',
    'src/core/oauth/desktop-oauth.ts: client_secret': 'none: the token request\'s form field, filled from the client the caller resolved',
    'src/core/oauth/google-grants.ts: calendarSignInDir': 'local/calendar',
    'src/core/oauth/google-grants.ts: driveTokenPath': 'local/backup/gdrive-token.json',
    "src/core/oauth/google-grants.ts: path.join(dataDir, 'local', 'backup', 'gdrive-token.json')": 'local/backup/gdrive-token.json',
    'src/core/oauth/google-grants.ts: readTokenFile': 'local/calendar',
    "src/integrations/calendar/index.ts: 'core:mail-calendar-credentials'": 'plugin:mail-imap',
    'src/integrations/calendar/index.ts: walnut.secrets': 'secrets/plugins/calendar.json',
    'src/integrations/calendar/index.ts: calendarGrantMayGo': 'local/backup/gdrive-token.json',
    'src/integrations/calendar/sign-in/providers.ts: client_secret': 'core-config:backup',
    'src/integrations/calendar/sign-in/providers.ts: grantHeldElsewhere': 'local/backup/gdrive-token.json',
    'src/integrations/calendar/sign-in/providers.ts: resolveOAuthClient': 'local/backup/gdrive-client.json',
    'src/integrations/calendar/sign-in/routes.ts: client_secret': 'secrets/plugins/calendar.json',
    'src/integrations/calendar/sign-in/store.ts: calendarSignInDir': 'local/calendar',
    'src/integrations/calendar/sign-in/store.ts: deleteTokenFile': 'local/calendar',
    "src/integrations/calendar/sign-in/store.ts: path.join(this.dir, `sign-in-${accountId.replace(':', '_')}.json`)": 'local/calendar',
    'src/integrations/calendar/sign-in/store.ts: readTokenFile': 'local/calendar',
    'src/integrations/calendar/sign-in/store.ts: updateTokenFile': 'local/calendar',
    'src/integrations/calendar/sign-in/store.ts: writeTokenFile': 'local/calendar',
  },
  jira: {
    'src/integrations/jira/jira-client.ts: auth.token': 'config:auth.token',
    'src/integrations/jira/sync.ts: auth.token': 'config:auth.token',
  },
  local: {},
  mail: {},
  'mail-imap': {
    'src/integrations/mail-imap/config.ts: walnut.secrets': 'secrets/plugins/mail-imap.json',
    "src/integrations/mail-imap/index.ts: 'core:mail-calendar-credentials'": 'none: it provides the calendar with a password from its own secret store',
  },
  'ms-todo': {
    "src/integrations/microsoft-todo.ts: path.join(WALNUT_HOME, 'secrets', 'ms-todo-tokens.json')": 'secrets/ms-todo-tokens.json',
    "src/integrations/microsoft-todo.ts: path.join(SYNC_DIR, 'ms-todo-tokens.json')": 'sync/ms-todo-tokens.json',
  },
}

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = path.resolve(path.dirname(from), spec)
  for (const c of [base.replace(/\.js$/, '.ts'), `${base}.ts`, path.join(base, 'index.ts')]) {
    if (c.endsWith('.ts') && fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

function sourceOf(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
}

/** The relative modules a file imports, statically or with `import('...')`. */
function importsOf(sf: ts.SourceFile): string[] {
  const out: string[] = []
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) out.push(n.moduleSpecifier.text)
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.push(n.arguments[0].text)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** The plugin's code: its folder, then what it imports among FOLLOW. Tests and type files left out. */
function codeOf(pluginId: string): string[] {
  const dir = path.join(INTEGRATIONS, pluginId)
  const stack: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.ts$/.test(e.name) && !/\.(d|test)\.ts$/.test(e.name)) stack.push(p)
    }
  }
  walk(dir)
  const seen = new Set<string>()
  while (stack.length) {
    const f = stack.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    for (const spec of importsOf(sourceOf(f))) {
      const r = resolveImport(f, spec)
      if (r && !seen.has(r) && FOLLOW.some((p) => rel(r).startsWith(p))) stack.push(r)
    }
  }
  return [...seen].sort()
}

/** The name a function or const is declared under (where a helper is defined is not a site: its callers are). */
function isDeclarationName(n: ts.Identifier): boolean {
  const p = n.parent
  return (ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === n
}

/** Every credential site of one file, as `<file>: <site>`. */
function sitesOf(file: string): string[] {
  const sf = sourceOf(file)
  const out = new Set<string>()
  const textOf = (n: ts.Node) => norm(n.getText(sf))
  const literalTexts = (n: ts.Node): string[] => {
    if (ts.isStringLiteralLike(n)) return [n.text]
    // A template reads as its text with each placeholder an `x`: `sign-in-${id}.json` is `sign-in-x.json`.
    if (ts.isTemplateExpression(n)) return [n.head.text + n.templateSpans.map((s) => `x${s.literal.text}`).join('')]
    return []
  }
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
      // Any call handed such a name: path.join, a read or write of fs, the plugin's own storage.
      if (name !== 'import' && n.arguments.some((a) => literalTexts(a).some((t) => CREDENTIAL_LITERAL.test(t.replace(/^\//, ''))))) out.add(textOf(n))
    }
    // A helper named anywhere (a call, a reference handed on, an import): the place it reaches.
    if (ts.isIdentifier(n) && HELPERS.has(n.text) && !ts.isImportSpecifier(n.parent) && !isDeclarationName(n)) out.add(n.text)
    if (ts.isIdentifier(n) && n.text === 'calendarGrantMayGo' && ts.isCallExpression(n.parent) && n.parent.expression === n) out.add(n.text)
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'secrets') out.add(textOf(n).replace(/^this\./, ''))
    if (ts.isStringLiteral(n) && n.text === 'core:mail-calendar-credentials') out.add(`'${n.text}'`)
    if ((ts.isPropertyAccessExpression(n) || ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && n.name && ts.isIdentifier(n.name) && CREDENTIAL_FIELDS.has(n.name.text)) out.add(n.name.text)
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'token') {
      const obj = n.expression
      const objName = ts.isPropertyAccessExpression(obj) ? obj.name.text : ts.isIdentifier(obj) ? obj.text : ''
      if (objName === 'auth') out.add('auth.token')
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...out].map((s) => `${rel(file)}: ${s}`)
}

const builtins = fs.readdirSync(INTEGRATIONS).filter((d) => fs.existsSync(path.join(INTEGRATIONS, d, 'manifest.json'))).sort()
const found: Record<string, string[]> = Object.fromEntries(builtins.map((id) => [id, [...new Set(codeOf(id).flatMap(sitesOf))].sort()]))
if (process.env.WALNUT_PRINT_CREDENTIAL_SITES === '1') console.log(JSON.stringify(found, null, 2))

describe('the credential places of every built-in plugin, from the source', () => {
  it('names every built-in plugin, and only those', () => {
    expect([...CREDENTIAL_PLACE_PLUGINS]).toEqual(builtins)
    expect(Object.keys(SITES).sort()).toEqual(builtins)
  })

  it('finds the sites it knows (the scan still reads the code)', () => {
    expect(found['ms-todo']).toContain("src/integrations/microsoft-todo.ts: path.join(WALNUT_HOME, 'secrets', 'ms-todo-tokens.json')")
    expect(found.calendar).toContain('src/integrations/calendar/sign-in/store.ts: writeTokenFile')
    expect(found.jira).toContain('src/integrations/jira/jira-client.ts: auth.token')
  })

  for (const id of builtins) {
    it(`${id}: every site is classified, and each names a place of its registry or why it is none`, () => {
      const table = SITES[id] ?? {}
      expect(found[id]!.filter((s) => !(s in table)), 'a new credential site: name its place in credential-places.ts and classify it here').toEqual([])
      expect(Object.keys(table).filter((s) => !found[id]!.includes(s)), 'a site that is gone: drop its line').toEqual([])
      const handles = new Set((credentialPlacesOf(id) ?? []).map(handle))
      for (const [site, place] of Object.entries(table)) {
        if (place.startsWith('none: ')) continue
        expect(handles, `${site} names ${place}, which is not a place of ${id}`).toContain(place)
      }
    })

    it(`${id}: every place of its registry is a site's place (no place is invented)`, () => {
      const used = new Set(Object.values(SITES[id] ?? {}))
      for (const p of credentialPlacesOf(id) ?? []) {
        // Every plugin gets the secret store, whether its code uses it yet or not.
        if (p.kind === 'file' && p.rel === `secrets/plugins/${id}.json`) continue
        expect(used, `${id}'s ${handle(p)} is the place of no site`).toContain(handle(p))
      }
    })
  }
})

describe('the registry\'s answers', () => {
  it('a listed plugin is known; a built-in not listed and a plugin the person installed are not, with why', () => {
    expect(credentialPlacesKnown('jira')).toBeNull()
    expect(credentialPlacesKnown('acme-notes', { builtin: false })).toMatch(/a plugin you installed may keep one in its own files/)
    expect(credentialPlacesKnown('acme-future')).toMatch(/does not list every place acme-future keeps a credential/)
  })

  it('names the settings keys that hold a credential, so the leader never sends them', () => {
    expect(credentialConfigKeys('jira')).toEqual(['auth.token'])
    expect(credentialConfigKeys('ms-todo')).toEqual([])
    expect(credentialConfigKeys('acme-notes')).toEqual([])
  })
})
