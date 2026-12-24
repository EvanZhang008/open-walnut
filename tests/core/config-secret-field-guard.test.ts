/**
 * A secret field added to config.yaml and forgotten by the redactor fails here.
 *
 * 2026-12-24: GET /api/config answered the voice provider's API key as it is stored, on the Mac,
 * and every agent that read the route kept it in its transcript. The redactor (core/config-redact.ts)
 * judges a field by its name, so what can go wrong is a name it does not know. Three reads of the
 * source, none of which trusts the redactor's own word list:
 *  - every string field of the Config type whose name or doc comment speaks of a credential is
 *    masked, or is in NOT_A_SECRET with the reason;
 *  - every config field the code resolves as a secret (`resolveSecret(config.x.y)`) is masked;
 *  - the credential fields known today are all found by the walk, so it cannot pass by seeing nothing.
 * The other way round, a setting that is no secret stays readable: the Settings page shows it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { redactConfig } from '../../src/core/config-redact.js'
import { restoreMaskedSecrets } from '../../src/core/config-secret-shape.js'
import { rememberPluginSchema } from '../../src/core/plugins/plugin-secret-fields.js'
import { configStringFields, putAt, type ConfigStringField } from '../helpers/config-string-fields.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const VALUE = 'made-up-value-for-this-field'

/** A name or a doc comment that speaks of a credential. Wider than the redactor's rule on purpose. */
const CREDENTIAL_WORDS = /api.?key|access.?key|private.?key|signing.?key|secret|passw|passphrase|passcode|credential|bearer|token|cookie|oauth|webhook|login|sign.?in|\b(?:jwt|pin|auth|sid|psk|signature|dsn|seed|recovery|otp|totp|cert|certificate|license|licence)\b/i
/** A name is read word by word: `deepgram_auth` and `doorPin` speak of one as `auth` and `pin` do. */
const speaksOfACredential = (text: string): boolean => CREDENTIAL_WORDS.test(text) || CREDENTIAL_WORDS.test(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' '))

/** Fields that speak of a credential and hold none. A new secret never goes here: give it a name the redactor knows (`..._api_key`, `..._token`). */
const NOT_A_SECRET: Record<string, string> = {
  'providers.*.aws_credential_export': 'a command that prints credentials',
  'engines.*.provider.env_key': 'the name of an environment variable',
  'hosts.*.engines.codex.provider.env_key': 'the name of an environment variable',
  'host_engines.*.codex.provider.env_key': 'the name of an environment variable',
  'ssh_login_files.[]': 'file paths',
  ssh_login_hint: 'a sentence for the person',
  'session.host_door_urls.[]': 'addresses',
  'backup.destination.folder_name': 'a folder name',
  'backup.destination.client_id': 'the public half of an OAuth client',
  'backup.recovery_key_saved_at': 'a date',
  'backup.other_destinations.[].folder_name': 'a folder name',
  'backup.other_destinations.[].client_id': 'the public half of an OAuth client',
  'api_keys.[].device_id': 'a device id',
  'push_tokens.[].key_name': 'the name of a pairing',
  'push.apns.key_id': 'the id of a key, printed beside it in the developer account',
}

/** Masked fields the walk must find. */
const KNOWN = [
  'provider.bedrock_bearer_token', 'providers.*.api_key', 'providers.*.bearer_token', 'providers.*.aws_secret_access_key',
  'providers.*.aws_session_token', 'tts.elevenlabs_api_key', 'stt.openai_api_key', 'stt.compare.elevenlabs_api_key', 'jev.api_key',
  'backup.auth.aws_secret_access_key', 'backup.destination.secret_access_key', 'backup.destination.client_secret',
  'leader_switch.witnesses.[].key', 'api_keys.[].key', 'push_tokens.[].token',
]

function shownAs(at: readonly string[]): string {
  const config: Record<string, unknown> = {}
  putAt(config, at, VALUE)
  return JSON.stringify(redactConfig(config))
}
const masked = (at: readonly string[]): boolean => !shownAs(at).includes(VALUE)

const unmaskedCredentials = (fields: ConfigStringField[]): string[] => fields
  .filter((f) => f.free && (speaksOfACredential(f.path.at(-1)!) || speaksOfACredential(f.doc)))
  .map((f) => f.path)
  .filter((p) => !masked(p))
  .map((p) => p.join('.'))

/** `resolveSecret(a?.b.c)` in one source text: the last name of what it is given. */
function resolvedFields(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'resolveSecret') {
      const arg = n.arguments[0]
      if (arg && ts.isPropertyAccessExpression(arg)) out.push(arg.name.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? (e.name === 'node_modules' ? [] : sourceFiles(p)) : p.endsWith('.ts') ? [p] : []
  })
}

describe('every secret field of the config is masked', () => {
  const fields = configStringFields()

  it('the walk finds every credential field known today, and each is masked', () => {
    const found = new Set(fields.map((f) => f.path.join('.')))
    expect(KNOWN.filter((k) => !found.has(k))).toEqual([])
    expect(KNOWN.filter((k) => !masked(k.split('.')))).toEqual([])
  })

  it('a field that speaks of a credential is masked or explained', () => {
    // Failed? A new secret: rename it so the redactor knows it, or add its name to SECRET_FIELDS
    // (src/core/config-redact.ts). Not a secret: add it to NOT_A_SECRET with the reason.
    expect(unmaskedCredentials(fields).filter((p) => !Object.hasOwn(NOT_A_SECRET, p))).toEqual([])
    // An entry that went, or that is masked now, leaves the list.
    expect(Object.keys(NOT_A_SECRET).filter((p) => !unmaskedCredentials(fields).includes(p))).toEqual([])
  })

  it('the check fails on a new secret under a name the redactor does not know', () => {
    const forgotten: ConfigStringField[] = [
      { path: ['acme', 'account_login'], doc: '', free: true },
      { path: ['acme', 'line'], doc: 'The API key of the acme voice service.', free: true },
      ...['deepgram_auth', 'door_pin', 'doorPin', 'account_sid', 'wifi_psk', 'request_signature', 'error_dsn', 'recovery_phrase']
        .map((name) => ({ path: ['acme', name], doc: '', free: true })),
      { path: ['acme', 'voice'], doc: 'The voice that reads a reply.', free: true },
    ]
    expect(unmaskedCredentials(forgotten)).toEqual([
      'acme.account_login', 'acme.line', 'acme.deepgram_auth', 'acme.door_pin', 'acme.doorPin', 'acme.account_sid', 'acme.wifi_psk',
      'acme.request_signature', 'acme.error_dsn', 'acme.recovery_phrase',
    ])
  })

  it('a field the code resolves as a secret is masked', () => {
    const read = sourceFiles(path.join(ROOT, 'src')).flatMap((f) => {
      const text = fs.readFileSync(f, 'utf8')
      return text.includes('resolveSecret(') ? resolvedFields(f, text) : []
    })
    expect(read).toContain('elevenlabs_api_key')
    expect([...new Set(read)].filter((name) => !masked(['acme', name]))).toEqual([])
  })

  it('a setting that is no secret stays readable', () => {
    const hidden = fields.filter((f) => f.free && masked(f.path)).map((f) => f.path.join('.'))
    expect(hidden.filter((p) => !speaksOfACredential(p) && !/(^|\.)key$/.test(p))).toEqual(['push.apns.key_path'])
    // A section named like a secret that holds settings.
    expect(redactConfig({ passwords: { unlock_for: '12h', sources: ['vault'] } })).toEqual({ passwords: { unlock_for: '12h', sources: ['vault'] } })
  })
})

describe('a plugin setting its manifest marks secret is masked, whatever its key is called', () => {
  it('format password and writeOnly, at any depth, also for a plugin that is off', () => {
    rememberPluginSchema('acme-door', {
      type: 'object',
      properties: {
        entry: { type: 'string', format: 'password' },
        room: { type: 'string' },
        doors: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, code: { type: 'string', writeOnly: true } } } },
      },
    })
    const stored = { plugins: { 'acme-door': { enabled: false, entry: 'made-up-entry-1234', room: 'hall', doors: [{ name: 'front', code: 'made-up-code-5678' }] } } }
    expect(redactConfig(stored)).toEqual({
      plugins: { 'acme-door': { enabled: false, entry: '\u2022'.repeat(8) + '1234', room: 'hall', doors: [{ name: 'front', code: '\u2022'.repeat(8) + '5678' }] } },
    })
  })

  it('a list it marks secret keeps a tail per entry, so one removed in the form pairs the rest', () => {
    rememberPluginSchema('acme-list', { type: 'object', properties: { doors: { type: 'array', items: { type: 'string', format: 'password' } } } })
    const stored = { plugins: { 'acme-list': { doors: ['made-up-1111', 'made-up-2222', 'made-up-3333'] } } }
    const view = redactConfig(stored) as typeof stored
    expect(JSON.stringify(view)).not.toContain('made-up')
    const [first, , third] = view.plugins['acme-list'].doors
    expect(restoreMaskedSecrets({ plugins: { 'acme-list': { doors: [first!, third!] } } }, stored)).toEqual({ plugins: { 'acme-list': { doors: ['made-up-1111', 'made-up-3333'] } } })
  })
})
