/**
 * The config copy's allowlist (docs/plan/walnut-replica-servers-impl.md, WP5,
 * src/core/replication/config-allowlist.ts): every key of the Config interface is
 * either allowlisted or dropped (a ratchet on src/core/types.ts), a key in neither
 * list is not copied, a secret-shaped value in an allowlisted key refuses that row,
 * and a masked string is never a row. Real functions, no mocks.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  CONFIG_COPY_ALLOWLIST, CONFIG_COPY_DROPPED, CONFIG_COPY_DROPPED_FIELDS, CONFIG_COPY_RETIRED_FIELDS, allowThrough, configCopyRows, configRowAdmissible, findSecrets,
  secretKeyName, secretShapedValue, RETIRED_CONFIG_KEYS, type AllowSpec,
} from '../../../src/core/replication/config-allowlist.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { redactConfig } from '../../../src/core/config-redact.js'
import { COPY_ONLY_CONFIG_KEYS } from '../../../src/core/replication/copy-only-keys.js'
import { maskSecretTail, PLUGIN_FORM_MASK } from '../../../src/core/config-secret-shape.js'
import { fullConfigFixture, PLANTED_SECRETS } from '../../helpers/full-config-fixture.js'
import { configTypeTree, type TypeNode } from '../../helpers/config-type-fields.js'

// Rows the leader adds of its own (what it speaks, which hosts run sessions), whatever config.yaml says:
// they follow the leader's build and switches, not the keys under test here.
const configKeys = (r: { rows: Array<{ key: string }> }) => r.rows.map((x) => x.key).filter((k) => !COPY_ONLY_CONFIG_KEYS.includes(k))
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** What is wrong with `spec` against the type at `at`: a field in neither list, a whole copy of a record, a stale name. */
function specProblems(node: TypeNode, spec: AllowSpec, at: string, out: string[], seen: Set<string>): void {
  if (spec === true) {
    const grows = (n: TypeNode | undefined): boolean => !!n && (!!n.fields || !!n.unresolved || grows(n.each) || grows(n.elem))
    if (grows(node)) out.push(`${at}: copied whole, but a field added to it later would be copied too`)
    return
  }
  if (own(spec, '*')) {
    if (!node.each) out.push(`${at}: '*' on a value that is not a map`)
    else specProblems(node.each, spec['*']!, `${at}.*`, out, seen)
    return
  }
  if (own(spec, '[]')) {
    if (!node.elem) out.push(`${at}: '[]' on a value that is not a list`)
    else specProblems(node.elem, spec['[]']!, `${at}.[]`, out, seen)
    return
  }
  if (!node.fields) { out.push(`${at}: a record spec on a value with no fields`); return }
  seen.add(at)
  const dropped = CONFIG_COPY_DROPPED_FIELDS[at] ?? {}
  for (const f of Object.keys(node.fields)) {
    const copied = own(spec, f), gone = own(dropped, f)
    if (copied && gone) out.push(`${at}.${f}: both copied and dropped`)
    else if (!copied && !gone) out.push(`${at}.${f}: in neither the section's spec nor CONFIG_COPY_DROPPED_FIELDS`)
    else if (copied) specProblems(node.fields[f]!, spec[f]!, `${at}.${f}`, out, seen)
  }
  const retired = CONFIG_COPY_RETIRED_FIELDS[at] ?? {}
  for (const f of Object.keys(spec)) {
    if (own(retired, f)) { if (own(node.fields, f)) out.push(`${at}.${f}: retired, but still a field of the type`) }
    else if (!own(node.fields, f)) out.push(`${at}.${f}: named in the spec, not a field of the type`)
  }
  for (const f of Object.keys(retired)) if (!own(spec, f)) out.push(`${at}.${f}: retired, but not in the spec (an older leader's row would be refused)`)
  for (const f of Object.keys(dropped)) if (!own(node.fields, f)) out.push(`${at}.${f}: dropped, not a field of the type`)
}

function allProblems(tree: Record<string, TypeNode>): { problems: string[]; seen: Set<string> } {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [k, spec] of Object.entries(CONFIG_COPY_ALLOWLIST)) {
    if (!tree[k]) continue // the top-level ratchet names it
    specProblems(tree[k]!, spec, k, problems, seen)
  }
  return { problems, seen }
}

/** The top-level keys of `export interface Config {` (two-space indent), read from the source. */
function configInterfaceKeys(): string[] {
  const src = fs.readFileSync(path.join(__dirname, '../../../src/core/types.ts'), 'utf8')
  const start = src.indexOf('export interface Config {')
  expect(start).toBeGreaterThan(0)
  const keys: string[] = []
  for (const line of src.slice(start).split('\n').slice(1)) {
    if (line.startsWith('}')) break
    const m = /^ {2}([a-z_][a-z0-9_]*)\??:/.exec(line)
    if (m) keys.push(m[1]!)
  }
  return keys.sort()
}

describe('the ratchet: every config key is allowlisted or dropped', () => {
  it('each key of the Config interface is in exactly one list, and each list names only real keys', () => {
    const keys = configInterfaceKeys()
    expect(keys.length).toBeGreaterThan(40)
    const allowed = Object.keys(CONFIG_COPY_ALLOWLIST)
    const dropped = Object.keys(CONFIG_COPY_DROPPED)
    // A new key in neither list fails here: decide whether a replica may hold it.
    expect(keys.filter((k) => !allowed.includes(k) && !dropped.includes(k))).toEqual([])
    expect(allowed.filter((k) => dropped.includes(k))).toEqual([])
    expect([...allowed, ...dropped].filter((k) => !keys.includes(k))).toEqual([])
    for (const why of Object.values(CONFIG_COPY_DROPPED)) expect(why.length).toBeGreaterThan(5)
  })

  it('a key in neither list is not copied (it defaults to dropped) and is named as unknown', () => {
    const r = configCopyRows({ version: 1, brand_new_section: { mode: 'fast' }, ui: { theme: 'dark' } })
    // `engines` is always a row (`{}` for none): a reader then knows the Mac set no provider.
    expect(configKeys(r)).toEqual(['engines', 'ui', 'version'])
    expect(r.unknown).toEqual(['brand_new_section'])
  })

  it('an older leader\'s agent row (still carrying region, maxTokens and available_models) is admitted', () => {
    expect(configRowAdmissible({ key: 'agent', value: { main_model: 'acme-model-large', region: 'us-west-2', maxTokens: 8192 } })).toBe(true)
    expect(configRowAdmissible({ key: 'agent', value: { main_model: 'acme-model-large', available_models: ['acme-model-large', 'acme-model-small'] } })).toBe(true)
  })

  it('a retired key an older config.yaml still holds is dropped quietly, never named as unknown', () => {
    const r = configCopyRows({
      version: 1, heartbeat: { enabled: true, every: '30m' }, developer: { show_ui_only_triage: true },
      git_versioning: { auto_commit: true, remote: 'https://marina:planted@git.example.com/data.git' },
    })
    expect(configKeys(r)).toEqual(['engines', 'version'])
    expect(r.unknown).toEqual([])
    for (const k of RETIRED_CONFIG_KEYS) expect([k, own(CONFIG_COPY_ALLOWLIST, k) || own(CONFIG_COPY_DROPPED, k)]).toEqual([k, false])
  })

  it('a sub-key an allowed section does not name is dropped too', () => {
    expect(allowThrough({ name: 'Marina', email: 'marina@example.com' }, CONFIG_COPY_ALLOWLIST.user!)).toEqual({ name: 'Marina' })
    expect(allowThrough({ devbox: { label: 'Dev box', server: { build_env: { A: 'b' } } } }, CONFIG_COPY_ALLOWLIST.hosts!)).toEqual({ devbox: { label: 'Dev box' } })
    expect(allowThrough('not a record', CONFIG_COPY_ALLOWLIST.user!)).toBeUndefined()
  })
})

describe('the ratchet goes into every copied section', () => {
  it('each field of an allowlisted section is named in its spec or dropped with why, and nothing is copied whole that can grow', () => {
    const tree = configTypeTree()
    expect(Object.keys(tree).sort()).toEqual(configInterfaceKeys())
    expect(Object.keys(tree.session!.fields ?? {})).toContain('turn_retry')
    const { problems, seen } = allProblems(tree)
    expect(problems).toEqual([])
    // Every dropped list names a section the walk reached (no stale path).
    expect(Object.keys(CONFIG_COPY_DROPPED_FIELDS).filter((p) => !seen.has(p))).toEqual([])
    expect(Object.keys(CONFIG_COPY_RETIRED_FIELDS).filter((p) => !seen.has(p))).toEqual([])
    for (const fields of Object.values(CONFIG_COPY_DROPPED_FIELDS)) for (const why of Object.values(fields)) expect(why.length).toBeGreaterThan(5)
  })

  it('a field added to a copied section fails the walk until someone names it', () => {
    const tree = configTypeTree()
    const grown = { ...tree, session: { fields: { ...tree.session!.fields, relay_pin: {} } }, time: { fields: { ...tree.time!.fields, feeds: { fields: { private_url: {} } } } } }
    expect(allProblems(grown).problems.sort()).toEqual([
      "session.relay_pin: in neither the section's spec nor CONFIG_COPY_DROPPED_FIELDS",
      "time.feeds: in neither the section's spec nor CONFIG_COPY_DROPPED_FIELDS",
    ])
  })

  it('a sub-key the section does not name is not copied (it defaults to dropped)', () => {
    const feed = 'https://calendar.example.com/private-9f8e7d6c5b4a39281706/basic.ics'
    const r = configCopyRows({ version: 1, time: { private_feed_url: feed, work_hours: { start: '09:00', secret_room: '4411' } }, session: { relay_pin: '483920', max_idle: 3 } })
    expect(r.refused).toEqual([])
    const byKey = Object.fromEntries(r.rows.map((x) => [x.key, x.value])) as Record<string, unknown>
    expect(byKey.time).toEqual({ work_hours: { start: '09:00' } })
    expect(byKey.session).toEqual({ max_idle: 3 })
    expect(JSON.stringify(r.rows)).not.toContain('9f8e7d6c')
    expect(JSON.stringify(r.rows)).not.toContain('483920')
  })

  it('a list of records keeps only the named fields of each, and its scalars', () => {
    const v = allowThrough({ available_models: ['acme-small', { id: 'm1', provider: 'p1', label: 'M1', compat: { header: 'x' }, cost: { input: 1, output: 2 } }] }, CONFIG_COPY_ALLOWLIST.agent!)
    expect(v).toEqual({ available_models: ['acme-small', { id: 'm1', provider: 'p1', label: 'M1' }] })
    expect(allowThrough({ separators: 'not a list' }, CONFIG_COPY_ALLOWLIST.ordering!)).toEqual({})
  })
})

describe('the pods tasks run in', () => {
  it('have no row in the copy, a controller\'s included: the leader alone opens and links to them', () => {
    const r = configCopyRows({ version: 1, hosts: {
      devbox: { label: 'Dev box' },
      'pod-t-1': { label: 'pod-t-1', enabled: true, pod: { backend: 'one', task: 't-1' } },
      'k8s-pods': { label: 'k8s-pods', enabled: true, pod: { backend: 'one', controller: true } },
    } })
    expect(r.rows.find((x) => x.key === 'hosts')?.value).toEqual({ devbox: { label: 'Dev box' } })
  })
})

describe('the full fixture config', () => {
  it('covers every key of the Config interface', () => {
    expect(Object.keys(fullConfigFixture()).sort()).toEqual(configInterfaceKeys())
  })

  it('every key is copied or dropped, and none of the planted secrets is in what is copied', () => {
    const fixture = fullConfigFixture()
    // A leader that is not a Mac, so the copy-only leader_machine row is made too, and one a switch named (leader_name).
    const r = configCopyRows(fixture, { platform: 'linux', leaderName: 'Alpha box' })
    expect(r.unknown).toEqual([])
    expect(r.refused).toEqual([])
    const copied = r.rows.map((x) => x.key)
    for (const k of Object.keys(fixture)) expect([k, copied.includes(k) || k in CONFIG_COPY_DROPPED]).toEqual([k, true])
    expect(copied.sort()).toEqual(Object.keys(CONFIG_COPY_ALLOWLIST).sort())
    const text = JSON.stringify(r.rows)
    for (const s of PLANTED_SECRETS) expect([s, text.includes(s)]).toEqual([s, false])
    // What the views need is there.
    const byKey = Object.fromEntries(r.rows.map((x) => [x.key, x.value])) as Record<string, any>
    expect(byKey.provider).toEqual({ type: 'bedrock', model: 'acme-model-large', bedrock_region: 'us-west-2' })
    expect(byKey.hosts.devbox).toEqual({ hostname: 'devbox.example.com', user: 'marina', port: 22, label: 'Dev box', enabled: true })
    expect(byKey.stt).toEqual({ engine: 'openai', language: 'en' })
    expect(byKey.agent.agents).toBeUndefined()
    for (const r2 of r.rows) expect(configRowAdmissible(r2)).toBe(true)
  })
})

describe('a secret-shaped value in an allowlisted key refuses the row', () => {
  const planted: Array<[string, Record<string, unknown>, string]> = [
    ['ui', { session_panels: 'Bearer acmeUiPlanted0123456789XYZ' }, 'secret_value'],
    ['session', { cron_policy: 'sk-acmeSessionPlanted0123456789abcdefgh' }, 'secret_value'],
    // A record where the type says a scalar (a hand-edited yaml): a field named like a secret in it.
    ['tag_links', { 'ticket:*': { password: 'hunter2-planted' } }, 'secret_key'],
    ['session_limits', { devbox: { api_key: 'whatever-it-holds' } }, 'secret_key'],
    ['time', { work_hours: { start: 'sk-acmeTimePlanted0123456789abcdefgh' } }, 'secret_value'],
    ['tag_links', { 'ticket:*': 'https://marina:hunter2pass@tickets.example.com/{value}' }, 'secret_value'],
    ['ordering', { projects: ['Acme', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'] }, 'secret_value'],
    ['ui', { session_panels: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtYXJpbmEifQ.c2lnbmF0dXJlLXBsYW50ZWQ' }, 'secret_value'],
    ['audio', { exclude_apps: ['Q2xpZW50U2VjcmV0UGxhbnRlZDAxMjM0NTY3ODlBYmNkZWZn'] }, 'secret_value'],
    ['user', { name: maskSecretTail('a-real-secret-value') }, 'masked'],
    ['ui', { session_panels: PLUGIN_FORM_MASK }, 'masked'],
    ['ui', { session_panels: `${maskSecretTail('another-secret')}, plus` }, 'masked'],
  ]
  for (const [key, value, reason] of planted) {
    it(`${key}: ${reason}`, () => {
      const r = configCopyRows({ version: 1, [key]: value })
      expect(configKeys(r)).toEqual(['engines', 'version'])
      expect(r.refused.map((x) => x.key)).toEqual([key])
      expect(r.refused[0]!.findings.map((f) => f.reason)).toContain(reason)
      // The refusal names paths, never a value.
      expect(JSON.stringify(r.refused)).not.toContain(JSON.stringify(value).slice(2, 20))
      // The host refuses the same row if it ever arrives.
      expect(configRowAdmissible({ key, value: allowThrough(value, CONFIG_COPY_ALLOWLIST[key]!) })).toBe(false)
    })
  }

  it('a field named like a secret that the section does not name is dropped, not refused', () => {
    const r = configCopyRows({ version: 1, session: { cron_policy: 'session-only', api_key: 'whatever-it-holds' } })
    expect(r.refused).toEqual([])
    expect(r.rows.find((x) => x.key === 'session')?.value).toEqual({ cron_policy: 'session-only' })
  })

  it('the host refuses a row with a key the allowlist does not name, or a value that is not through the spec', () => {
    expect(configRowAdmissible({ key: 'providers', value: { acme: { type: 'openai' } } })).toBe(false)
    expect(configRowAdmissible({ key: 'user', value: { name: 'Marina', email: 'marina@example.com' } })).toBe(false)
    expect(configRowAdmissible({ key: 'user', value: { name: 'Marina' } })).toBe(true)
  })
})

describe('ordinary values are not secrets', () => {
  it('model ids, paths, uuids, hashes, plain URLs, dates, words and \\u text pass', () => {
    for (const v of [
      'global.acme.model-large-20261001-v1:0', '/Users/marina/workplace/acme/src', '550e8400-e29b-41d4-a716-446655440000',
      'a3f5c9e1b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a2', 'https://tickets.example.com/{value}', '2026-10-16T08:00:00.000Z',
      'session-only', 'America/Los_Angeles', 'Bearer of good news', '\u4f60\u597d marina', 'open-walnut-sidebar-width',
    ]) expect([v, secretShapedValue(v)]).toEqual([v, null])
  })

  it('no sub-key an allowed section names is itself judged a secret', () => {
    const names: string[] = []
    const walk = (spec: AllowSpec): void => {
      if (spec === true) return
      for (const [k, sub] of Object.entries(spec)) { if (k !== '*' && k !== '[]') names.push(k); walk(sub) }
    }
    for (const [k, spec] of Object.entries(CONFIG_COPY_ALLOWLIST)) { names.push(k); walk(spec) }
    expect(names.filter(secretKeyName)).toEqual([])
    expect(findSecrets({ maxTokens: 8192, main_model: 'acme' }, 'agent')).toEqual([])
  })

  it('a name-keyed map keeps an entry named like a secret; what is inside it is still judged', () => {
    expect(findSecrets({ 'secret-box': { label: 'Secret box' } }, 'hosts')).toEqual([])
    expect(findSecrets({ 'secret-box': { password: 'p' } }, 'hosts').map((f) => f.path)).toEqual(['hosts.secret-box.password'])
  })
})

describe('a map keyed by names never refuses its row for a name', () => {
  // 2026-12-08: the experiment id `sync_masks_credentials` read as a credential field, so the leader
  // refused the whole `experimental` row and every host read every experiment switch at its default.
  const NAME = 'sync_masks_credentials'
  const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
  /** A value of `spec` with every field it names, the name NAME at every any-key (`'*'`) level, and `leaf` at the leaves. */
  const sample = (spec: AllowSpec, leaf: string): unknown => {
    if (spec === true) return leaf
    if ('[]' in spec) return [sample(spec['[]'], leaf)]
    if ('*' in spec) return { [NAME]: sample(spec['*'], leaf) }
    return Object.fromEntries(Object.entries(spec).map(([k, sub]) => [k, sample(sub, leaf)]))
  }
  const keysWithNames = Object.entries(CONFIG_COPY_ALLOWLIST).filter(([, spec]) => JSON.stringify(spec).includes('"*"'))

  it('the name reads as a secret field, and the allowlist has name-keyed maps nested and at the top', () => {
    expect(secretKeyName(NAME)).toBe(true)
    expect(keysWithNames.map(([k]) => k)).toEqual(expect.arrayContaining(['experimental', 'experimental_on', 'hosts', 'engines', 'ui', 'external_session_import']))
  })

  it('every row with a map keyed by names passes the leader and the host with a secret-looking name at every level', () => {
    for (const [key, spec] of keysWithNames) {
      const value = allowThrough(sample(spec, 'on'), spec)
      expect([key, findSecrets(value, key)]).toEqual([key, []])
      expect([key, configRowAdmissible({ key, value })]).toEqual([key, true])
    }
  })

  it('a secret-shaped value under such a name is still found in every such row', () => {
    for (const [key, spec] of keysWithNames) {
      expect([key, findSecrets(allowThrough(sample(spec, TOKEN), spec), key).length > 0]).toEqual([key, true])
    }
  })

  it('the redactor never masks what such a name holds (GET /api/config in cloud mode, bug reports)', () => {
    for (const [key, spec] of keysWithNames) {
      const value = allowThrough(sample(spec, '2026-12-08T00:00:00.000Z'), spec)
      expect([key, (redactConfig({ [key]: value }) as Record<string, unknown>)[key]]).toEqual([key, value])
    }
  })

  it('the redactor still masks a credential-shaped value under a name that reads like a secret', () => {
    const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ'
    const out = redactConfig({ experimental_on: { api_key: key, [NAME]: '2026-12-08T00:00:00.000Z' }, stt_corrections: { token: [key] } }) as Record<string, Record<string, unknown>>
    expect(out.experimental_on.api_key).not.toBe(key)
    expect(String(out.experimental_on.api_key)).toMatch(/^\u2022+/)
    expect(out.experimental_on[NAME]).toBe('2026-12-08T00:00:00.000Z')
    expect(out.stt_corrections.token).not.toEqual([key])
  })

  it('every experiment id reaches the copy whole, its switch and its date', () => {
    const ids = [...EXPERIMENTAL_FEATURES.map((f) => f.id), NAME]
    const experimental = Object.fromEntries(ids.map((id) => [id, true]))
    const experimental_on = Object.fromEntries(ids.map((id) => [id, '2026-12-08T00:00:00.000Z']))
    const r = configCopyRows({ version: 1, experimental, experimental_on })
    expect(r.refused).toEqual([])
    expect(r.rows.find((x) => x.key === 'experimental')?.value).toEqual(experimental)
    expect(r.rows.find((x) => x.key === 'experimental_on')?.value).toEqual(experimental_on)
    expect(configRowAdmissible({ key: 'experimental_on', value: experimental_on })).toBe(true)
  })

  it('a field of an engine entry is still judged as a field', () => {
    const r = configCopyRows({ version: 1, engines: { codex: { provider: { base_url: `https://u:${TOKEN}@example.org` } } } })
    expect(r.refused.map((x) => x.key)).toEqual(['engines'])
    expect(r.rows.find((x) => x.key === 'engines')?.value).toEqual({ codex: { provider: { withheld: true } } })
  })
})
