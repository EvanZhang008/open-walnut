/**
 * A placed plugin's credentials on the machine that led before (the experiment
 * plugin_backend_on_host): every place of credential-places.ts is read from the handed-over home
 * into memory (replica/handed-over-plugin-read.ts), the plugin's own code finds each where it always
 * looks (credential-overlay.ts), nothing is written to either home by reading, and a write of the
 * plugin's own at any place counts (pluginWroteSecret). With nothing seeded each reader is the plain
 * read. Fake tokens and neutral account names only; this test's WALNUT_HOME is the replica's own dir.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('credential-overlay-test'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { readHandedOverPlugin } from '../../../src/replica/handed-over-plugin-read.js'
import { _forgetCredentialSeedsForTesting, readCredentialFileSync, credentialFileNames, seedPluginCredentials } from '../../../src/core/plugins/credential-overlay.js'
import { PluginSecretStore, pluginWroteSecret } from '../../../src/core/plugins/plugin-storage.js'
import { CalendarSignInStore } from '../../../src/integrations/calendar/sign-in/store.js'
import { readTokenFile } from '../../../src/core/oauth/desktop-oauth.js'
import { driveTokenPath, grantHeldElsewhere } from '../../../src/core/oauth/google-grants.js'
import { readMachineClient } from '../../../src/core/backup/gdrive-oauth.js'
import { readMsTodoTokenCacheForTest } from '../../../src/integrations/microsoft-todo.js'

const ACCOUNT = 'imap:work-mail'
const SIGN_IN = { provider: 'Google', account_id: ACCOUNT, address: 'pat@example.test', refresh_token: 'fake-refresh-a', access_token: 'fake-access-a', client_id: 'fake-client.example.test', connected_at: '2026-11-01T00:00:00Z' }
const DRIVE_TOKEN = { refresh_token: 'fake-drive-refresh', client_id: 'fake-client.example.test', email: 'pat@example.test', connected_at: '2026-11-01T00:00:00Z' }
/** A fake MSAL cache: one account, its refresh token for one client (MSAL's own serialized shape). */
function msalCacheOf(account: string, refresh: string, client = 'fake-ms-client'): string {
  return JSON.stringify({
    Account: { [`${account}-login.example.test-consumers`]: { home_account_id: account, environment: 'login.example.test', realm: 'consumers', username: `${account}@example.test` } },
    RefreshToken: { [`${account}-login.example.test-refreshtoken-${client}`]: { home_account_id: account, environment: 'login.example.test', credential_type: 'RefreshToken', client_id: client, secret: refresh } },
  })
}
const MS_CACHE = { accessToken: 'fake-ms-access', expiresAt: '2026-11-29T00:00:00Z', msalCache: msalCacheOf('fake-uid-pat', 'fake-ms-refresh-1') }

let handed: string

/** Every file under `dir` with its bytes and mode: what "nothing written" is checked against. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[path.relative(dir, p)] = `${fs.statSync(p).mode}:${fs.readFileSync(p, 'base64')}`
    }
  }
  walk(dir)
  return out
}

function put(home: string, rel: string, value: unknown): void {
  const file = path.join(home, ...rel.split('/'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

beforeEach(() => {
  handed = fs.mkdtempSync(path.join(os.tmpdir(), 'credential-overlay-handed-'))
  put(handed, 'config.yaml', 'plugins:\n  calendar:\n    source_enabled: true\n  jira:\n    base_url: https://tracker.example.test\n    auth:\n      type: pat\n      token: fake-pat\nbackup:\n  destination:\n    type: gdrive\n    folder: Walnut\n    client_id: fake-client.example.test\n    client_secret: fake-client-secret\n')
  put(handed, 'secrets/plugins/calendar.json', { google_client: '{"client_id":"fake-client.example.test"}' })
  put(handed, 'local/calendar/sign-in-imap_work-mail.json', SIGN_IN)
  put(handed, 'local/calendar/notes.txt', 'not a sign-in')
  put(handed, 'local/backup/gdrive-token.json', DRIVE_TOKEN)
  put(handed, 'local/backup/gdrive-client.json', { installed: { client_id: 'fake-machine-client.example.test', client_secret: 'fake-machine-secret' } })
})

afterEach(() => {
  _forgetCredentialSeedsForTesting()
  fs.rmSync(handed, { recursive: true, force: true })
  for (const d of ['secrets', 'local', 'sync']) fs.rmSync(path.join(WALNUT_HOME, d), { recursive: true, force: true })
})

async function seed(pluginId: string) {
  const r = await readHandedOverPlugin(handed, pluginId)
  if ('why' in r) throw new Error(r.why)
  seedPluginCredentials(pluginId, r)
  return r
}

describe('the calendar placed on the machine that led before', () => {
  it('reads every place from the handed-over home, Drive\'s token as whose grant it is only, and writes nothing', async () => {
    const handedBefore = snapshot(handed)
    const r = await seed('calendar')
    expect(r.files.map((f) => f.rel).sort()).toEqual(['local/backup/gdrive-client.json', 'local/backup/gdrive-token.json', 'local/calendar/sign-in-imap_work-mail.json'])
    expect(JSON.parse(r.files.find((f) => f.rel === 'local/backup/gdrive-token.json')!.bytes.toString())).toEqual({ client_id: DRIVE_TOKEN.client_id, email: DRIVE_TOKEN.email, refresh_token: 'kept-where-drive-backups-run' })
    expect(r.coreConfig).toEqual({ backup: { destination: { type: 'gdrive', client_id: 'fake-client.example.test', client_secret: 'fake-client-secret' } } })

    const store = new CalendarSignInStore(WALNUT_HOME, async () => null)
    await store.load()
    expect(store.providerOf(ACCOUNT)).toBe('Google')
    expect(await store.read(ACCOUNT)).toMatchObject({ refresh_token: 'fake-refresh-a', address: 'pat@example.test' })
    expect(await new PluginSecretStore('calendar').get('google_client')).toContain('fake-client.example.test')
    expect(readMachineClient(WALNUT_HOME)).toMatchObject({ clientId: 'fake-machine-client.example.test' })
    // The grant is shared with Drive backups, so removing the calendar's sign-in would not revoke it.
    expect(await grantHeldElsewhere(WALNUT_HOME, path.join(WALNUT_HOME, 'local', 'calendar', 'sign-in-imap_work-mail.json'), { client_id: 'fake-client.example.test', email: 'pat@example.test' })).toBe(true)
    expect((await readTokenFile(driveTokenPath(WALNUT_HOME)))?.refresh_token).toBe('kept-where-drive-backups-run')

    expect(snapshot(handed)).toEqual(handedBefore)
    expect(snapshot(WALNUT_HOME)).toEqual({})
    expect(await pluginWroteSecret('calendar')).toBe(false)
  })

  it('its own write wins; a renewal is no new credential, another sign-in is; a handed-over sign-in it removes stays gone across a new seed, and counts', async () => {
    await seed('calendar')
    const store = new CalendarSignInStore(WALNUT_HOME, async () => null)
    await store.load()
    // A renewal rewrites the tokens (a rotated refresh token too) and keeps the sign-in: nothing new.
    await store.save({ ...SIGN_IN, refresh_token: 'fake-refresh-b', access_token: 'fake-access-b', expires_at: Date.parse('2026-11-29T01:00:00Z') } as never)
    expect((await store.read(ACCOUNT))?.refresh_token).toBe('fake-refresh-b')
    expect(await pluginWroteSecret('calendar')).toBe(false)
    // The same secret store value written again is no new credential either; another value is.
    await new PluginSecretStore('calendar').set('google_client', '{"client_id":"fake-client.example.test"}')
    expect(await pluginWroteSecret('calendar')).toBe(false)
    // Signed in again as someone else: the leader's copy is the older one.
    await store.save({ ...SIGN_IN, address: 'sam@example.test', refresh_token: 'fake-refresh-c', connected_at: '2026-11-29T02:00:00Z' } as never)
    expect(await pluginWroteSecret('calendar')).toBe(true)
    fs.rmSync(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
    expect(await pluginWroteSecret('calendar')).toBe(false)
    await new PluginSecretStore('calendar').set('google_client', '{"client_id":"fake-other-client.example.test"}')
    expect(await pluginWroteSecret('calendar')).toBe(true)
    fs.rmSync(path.join(WALNUT_HOME, 'secrets'), { recursive: true, force: true })

    fs.rmSync(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
    _forgetCredentialSeedsForTesting()
    await seed('calendar')
    expect(await pluginWroteSecret('calendar')).toBe(false)
    expect(await store.forget(ACCOUNT)).toBe(true)
    expect(await store.read(ACCOUNT)).toBeNull()
    expect(await pluginWroteSecret('calendar')).toBe(true)
    // A replica restart reads the home again: the removed one is not seeded back.
    _forgetCredentialSeedsForTesting()
    await seed('calendar')
    const again = new CalendarSignInStore(WALNUT_HOME, async () => null)
    await again.load()
    expect(again.providerOf(ACCOUNT)).toBeUndefined()
    expect(await credentialFileNames(path.join(WALNUT_HOME, 'local', 'calendar'))).toEqual([])
  })
})

describe('ms-todo placed on the machine that led before', () => {
  it('its sign-in cache is read from the handed-over home, an older one too, and never written here by reading', async () => {
    put(handed, 'secrets/ms-todo-tokens.json', MS_CACHE)
    await seed('ms-todo')
    expect(await readMsTodoTokenCacheForTest()).toEqual(MS_CACHE)
    expect(snapshot(WALNUT_HOME)).toEqual({})
    expect(await pluginWroteSecret('ms-todo')).toBe(false)

    // Only the cache where an older Walnut kept it: used from memory, not copied into secrets/ here.
    fs.rmSync(path.join(handed, 'secrets', 'ms-todo-tokens.json'))
    put(handed, 'sync/ms-todo-tokens.json', { ...MS_CACHE, accessToken: 'fake-ms-older' })
    _forgetCredentialSeedsForTesting()
    await seed('ms-todo')
    expect(await readMsTodoTokenCacheForTest()).toMatchObject({ accessToken: 'fake-ms-older' })
    expect(snapshot(WALNUT_HOME)).toEqual({})

    // A renewal writes its own cache here (every sync does: a new access token, a rotated refresh
    // token): it is read from then on, and it is no new credential, against the older copy too.
    put(WALNUT_HOME, 'secrets/ms-todo-tokens.json', { accessToken: 'fake-ms-refreshed', expiresAt: '2026-11-29T01:00:00Z', msalCache: msalCacheOf('fake-uid-pat', 'fake-ms-refresh-2') })
    expect(await readMsTodoTokenCacheForTest()).toMatchObject({ accessToken: 'fake-ms-refreshed' })
    expect(await pluginWroteSecret('ms-todo')).toBe(false)
    // Signed in as another account, or with another client: it counts.
    put(WALNUT_HOME, 'secrets/ms-todo-tokens.json', { ...MS_CACHE, msalCache: msalCacheOf('fake-uid-sam', 'fake-ms-refresh-3') })
    expect(await pluginWroteSecret('ms-todo')).toBe(true)
    put(WALNUT_HOME, 'secrets/ms-todo-tokens.json', { ...MS_CACHE, msalCache: msalCacheOf('fake-uid-pat', 'fake-ms-refresh-4', 'fake-other-client') })
    expect(await pluginWroteSecret('ms-todo')).toBe(true)
    // Signed out (an empty cache): it counts.
    put(WALNUT_HOME, 'secrets/ms-todo-tokens.json', { ...MS_CACHE, msalCache: '{}' })
    expect(await pluginWroteSecret('ms-todo')).toBe(true)
  })

  it('a sign-in where the handed-over home had none counts; with nothing seeded there is nothing to compare with', async () => {
    seedPluginCredentials('ms-todo', { secrets: {} })
    put(WALNUT_HOME, 'secrets/ms-todo-tokens.json', MS_CACHE)
    expect(await pluginWroteSecret('ms-todo')).toBe(true)
    _forgetCredentialSeedsForTesting()
    expect(await pluginWroteSecret('ms-todo')).toBe(false)
  })
})

describe('jira\'s token in its settings', () => {
  it('is in the settings the home gives (the leader never sends that key); jira keeps no other credential file', async () => {
    const r = await seed('jira')
    expect(r.config).toMatchObject({ auth: { type: 'pat', token: 'fake-pat' } })
    expect(r.files).toEqual([])
    expect(await pluginWroteSecret('jira')).toBe(false)
  })
})

describe('with nothing seeded (every server but such a replica)', () => {
  it('each reader is the plain read', async () => {
    expect(readCredentialFileSync(path.join(WALNUT_HOME, 'local', 'backup', 'gdrive-client.json'))).toBeNull()
    expect(readMachineClient(WALNUT_HOME)).toBeNull()
    expect(await credentialFileNames(path.join(WALNUT_HOME, 'local', 'calendar'))).toEqual([])
    expect(await readTokenFile(driveTokenPath(WALNUT_HOME))).toBeNull()
    put(WALNUT_HOME, 'local/backup/gdrive-token.json', '{torn')
    expect(await readTokenFile(driveTokenPath(WALNUT_HOME))).toBeNull()
    put(WALNUT_HOME, 'local/backup/gdrive-token.json', DRIVE_TOKEN)
    expect(await readTokenFile(driveTokenPath(WALNUT_HOME))).toMatchObject({ refresh_token: 'fake-drive-refresh' })
    expect(await readMsTodoTokenCacheForTest()).toBeNull()
  })
})
