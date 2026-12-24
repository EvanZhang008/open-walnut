/**
 * GET /api/config, PUT /api/config and the connection tests on the Mac (not a replica), with every
 * secret the config can hold: the answer carries none, saving back what was read keeps each one,
 * and a test run from the form uses the stored value, never the mask.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-config-secrets'))

const bedrock = vi.hoisted(() => ({ clients: [] as Array<Record<string, unknown>> }))
vi.mock('@anthropic-ai/bedrock-sdk', () => ({
  default: class {
    constructor(opts: Record<string, unknown>) { bedrock.clients.push(opts) }
    messages = { create: async () => ({ content: [] }) }
  },
}))
const s3 = vi.hoisted(() => ({ seen: [] as unknown[] }))
vi.mock('../../../src/core/backup/s3-backup.js', async (original) => ({
  ...(await original<object>()),
  testBackupConnection: async (cfg: unknown) => { s3.seen.push(cfg); return { ok: true } },
}))

import express from 'express'
import request from 'supertest'
import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { configRouter } from '../../../src/web/routes/config.js'
import { backupRouter } from '../../../src/web/routes/backup.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { _resetWriteLockForTest } from '../../../src/core/config-manager.js'
import { redactConfig } from '../../../src/core/config-redact.js'
import { configStringFields, putAt } from '../../helpers/config-string-fields.js'

const MASK = '\u2022'.repeat(8)

function app() {
  const a = express()
  a.use(express.json())
  a.use('/api/config', configRouter)
  a.use('/api/backup', backupRouter)
  a.use(errorHandler)
  return a
}
const write = (config: unknown) => fs.writeFile(CONFIG_FILE, yaml.dump(config), 'utf-8')
const stored = async () => yaml.load(await fs.readFile(CONFIG_FILE, 'utf-8')) as any

/** Every field of the Config type the redactor hides, each holding its own made-up secret. */
function configWithEverySecret(): { config: Record<string, unknown>; secrets: string[] } {
  const config: Record<string, unknown> = { version: 1 }
  const secrets: string[] = []
  for (const f of configStringFields()) {
    const probe = {}
    putAt(probe, f.path, 'made-up-value')
    if (JSON.stringify(redactConfig(probe)).includes('made-up-value')) continue
    const secret = `made-up-${secrets.length}-of-${f.path.at(-2) ?? 'top'}-${1000 + secrets.length}`
    putAt(config, f.path, secret)
    secrets.push(secret)
  }
  putAt(config, ['plugins', 'acme', 'client_secret'], 'made-up-plugin-secret-7001')
  putAt(config, ['a_later_section', 'new_vendor_api_key'], 'made-up-later-secret-7002')
  return { config, secrets: [...secrets, 'made-up-plugin-secret-7001', 'made-up-later-secret-7002'] }
}

beforeEach(async () => {
  bedrock.clients.length = 0
  s3.seen.length = 0
  _resetWriteLockForTest()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('GET /api/config on the Mac', () => {
  it('carries no secret, whatever field holds it, and says each one is set', async () => {
    const { config, secrets } = configWithEverySecret()
    expect(secrets.length).toBeGreaterThan(20)
    await write(config)
    const res = await request(app()).get('/api/config')
    expect(res.status).toBe(200)
    expect(secrets.filter((s) => res.text.includes(s))).toEqual([])
    expect(res.body.config.tts.elevenlabs_api_key).toMatch(/^\u2022{8}\d{4}$/)
  })

  it('shows a short password as set and none of its characters, keeps it on a save, and takes a new one', async () => {
    await write({ version: 1, hotspot_password: 'plum-jam', providers: { acme: { api: 'openai-chat', api_key: 'pear-orchid' } } })
    const read = (await request(app()).get('/api/config')).body.config
    expect([read.hotspot_password, read.providers.acme.api_key]).toEqual([MASK, MASK])
    const list = await request(app()).get('/api/config/providers')
    expect([list.status, list.text.includes('chid'), list.text.includes('orch')]).toEqual([200, false, false])
    await request(app()).put('/api/config').send({ hotspot_password: read.hotspot_password, providers: read.providers, ui: { theme: 'dark' } }).expect(200)
    expect([(await stored()).hotspot_password, (await stored()).providers.acme.api_key]).toEqual(['plum-jam', 'pear-orchid'])
    await request(app()).put('/api/config').send({ hotspot_password: 'cherry' }).expect(200)
    expect((await stored()).hotspot_password).toBe('cherry')
  })

  it('shows the environment\'s Bedrock token as a mask too', async () => {
    await write({ version: 1 })
    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'made-up-environment-token-9911')
    try {
      expect((await request(app()).get('/api/config')).body.envTokenHint).toBe(`${MASK}9911`)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('PUT /api/config with what was read', () => {
  it('keeps every stored secret while another setting changes', async () => {
    const { config } = configWithEverySecret()
    // Where backups go is the person's own step, and push tokens are the registry's: neither is this test's subject.
    delete config.backup
    delete config.push_tokens
    await write(config)
    const read = (await request(app()).get('/api/config')).body.config
    for (const section of ['tts', 'stt', 'providers', 'provider', 'jev', 'plugins', 'a_later_section']) {
      const res = await request(app()).put('/api/config').send({ [section]: read[section], ui: { theme: `after-${section}` } })
      expect([section, res.status, res.body.error]).toEqual([section, 200, undefined])
      expect((await stored())[section], section).toEqual(config[section])
    }
    expect(await fs.readFile(CONFIG_FILE, 'utf-8')).not.toContain('\u2022')
  })

  it('writes a typed key, removes one sent as null, and refuses a mask with text added to it', async () => {
    await write({ version: 1, tts: { engine: 'elevenlabs', elevenlabs_api_key: 'made-up-voice-key-1111' } })
    await request(app()).put('/api/config').send({ tts: { elevenlabs_api_key: 'made-up-voice-key-2222' } }).expect(200)
    expect((await stored()).tts.elevenlabs_api_key).toBe('made-up-voice-key-2222')
    const mixed = await request(app()).put('/api/config').send({ tts: { elevenlabs_api_key: `${MASK}2222made-up` } })
    expect([mixed.status, mixed.body.reason]).toEqual([400, 'edited_mask'])
    expect((await stored()).tts.elevenlabs_api_key).toBe('made-up-voice-key-2222')
    await request(app()).put('/api/config').send({ tts: { elevenlabs_api_key: null } }).expect(200)
    expect((await stored()).tts).toEqual({ engine: 'elevenlabs' })
  })

  it('moves a Bedrock token kept in the older section into the new one', async () => {
    await write({ version: 1, provider: { type: 'bedrock', bedrock_bearer_token: 'made-up-older-token-3333' } })
    await request(app()).put('/api/config').send({ providers: { bedrock: { api: 'bedrock', bearer_token: `${MASK}3333` } } }).expect(200)
    expect((await stored()).providers.bedrock.bearer_token).toBe('made-up-older-token-3333')
  })

  it('moves the older S3 copy\'s keys into the encrypted destination', async () => {
    const auth = { method: 'access_keys', aws_access_key_id: 'made-up-id-4444', aws_secret_access_key: 'made-up-s3-secret-5555' }
    const { storedBackupLike } = await import('../../../src/core/backup/destination.js')
    const { restoreMaskedSecrets } = await import('../../../src/core/config-secret-shape.js')
    const before = { enabled: true, bucket: 'acme-bucket', auth } as any
    const shown = (redactConfig({ backup: before }) as any).backup.auth
    const sent = { enabled: true, destination: { type: 's3', bucket: 'acme-bucket', auth: shown } }
    expect(restoreMaskedSecrets(sent, storedBackupLike(sent, before)).destination.auth).toEqual(auth)
  })
})

describe('a connection test from a form that shows masks', () => {
  it('Bedrock is called with the stored token and keys', async () => {
    await write({ version: 1, providers: { bedrock: { api: 'bedrock', bearer_token: 'made-up-token-6666', aws_access_key_id: 'made-up-id-7777', aws_secret_access_key: 'made-up-aws-secret-8888' } } })
    expect((await request(app()).post('/api/config/test-connection').send({ bedrock_bearer_token: `${MASK}6666` })).body.ok).toBe(true)
    expect(bedrock.clients.at(-1)).toMatchObject({ authToken: 'made-up-token-6666' })
    expect((await request(app()).post('/api/config/test-connection').send({ bedrock_access_key: `${MASK}7777`, bedrock_secret_key: `${MASK}8888` })).body.ok).toBe(true)
    expect(bedrock.clients.at(-1)).toMatchObject({ awsAccessKey: 'made-up-id-7777', awsSecretKey: 'made-up-aws-secret-8888' })
  })

  it('a key this server holds is never sent to another address, however the caller names it', async () => {
    await write({ version: 1, providers: { acme: { api: 'openai-chat', base_url: 'https://acme.invalid/v1', api_key: 'made-up-provider-key-9999' } } })
    vi.stubEnv('MADE_UP_KEY', 'made-up-environment-key-1212')
    vi.stubEnv('OPENAI_API_KEY', 'made-up-openai-key-3434')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'made-up-anthropic-token-5656')
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no call may leave'))
    try {
      const elsewhere = 'https://elsewhere.invalid/v1'
      for (const [provider_name, provider_config] of [
        ['acme', { api: 'openai-chat', base_url: elsewhere, api_key: `${MASK}9999` }],
        ['acme', { api: 'openai-chat', api_key: `${MASK}9999` }],
        ['acme', { api: 'openai-chat', base_url: elsewhere, api_key: '${env:MADE_UP_KEY}' }],
        ['acme', { api: 'openai-chat', base_url: elsewhere, api_key: 'MADE_UP_KEY' }],
        ['openai', { api: 'openai-chat', base_url: elsewhere }],
        // The Anthropic SDK reads its variables by itself, under any provider name.
        ['another', { api: 'anthropic-messages', base_url: elsewhere, api_key: 'typed' }],
      ] as const) {
        const res = await request(app()).post('/api/config/test-provider').send({ provider_name, provider_config })
        expect([provider_name, res.body]).toEqual([provider_name, { ok: false, error: 'The saved key belongs to another address. Type the key for this one.' }])
      }
      expect(fetched).not.toHaveBeenCalled()
    } finally {
      fetched.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('a Bedrock region that would name another host is refused before any key is used', async () => {
    await write({ version: 1, providers: { bedrock: { api: 'bedrock', bearer_token: 'made-up-token-6666' } } })
    const region = 'elsewhere.invalid/x?'
    const refused = { ok: false, error: 'That is not an AWS region. It looks like us-west-2.' }
    expect((await request(app()).post('/api/config/test-connection').send({ bedrock_region: region })).body).toEqual(refused)
    expect((await request(app()).post('/api/config/test-provider').send({ provider_name: 'bedrock', provider_config: { api: 'bedrock', region, bearer_token: `${MASK}6666` } })).body).toEqual(refused)
    expect(bedrock.clients).toEqual([])
  })

  it('the older S3 copy is tried with its stored keys, for its own bucket only', async () => {
    const auth = { method: 'access_keys', aws_access_key_id: 'made-up-id-4444', aws_secret_access_key: 'made-up-s3-secret-5555' }
    await write({ version: 1, backup: { enabled: true, bucket: 'acme-bucket', auth } })
    const shown = { method: 'access_keys', aws_access_key_id: `${MASK}4444`, aws_secret_access_key: `${MASK}5555` }
    await request(app()).post('/api/backup/test').send({ bucket: 'acme-bucket', auth: shown }).expect(200)
    expect(s3.seen).toEqual([expect.objectContaining({ bucket: 'acme-bucket', auth })])
    await request(app()).post('/api/backup/test').send({ bucket: 'another-bucket', auth: shown }).expect(400)
    expect(s3.seen).toHaveLength(1)
    // A mask that stands for nothing stored is a refusal in words, not a server error.
    await write({ version: 1, backup: { enabled: true, bucket: 'acme-bucket', auth: { method: 'aws_chain' } } })
    await request(app()).post('/api/backup/test').send({ bucket: 'acme-bucket', auth: shown }).expect(400)
  })
})
