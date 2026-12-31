/**
 * /api/v1 console reads (Wave 2) — console-v1.ts: config projection, usage
 * overview, slash-commands, skills read.
 *
 * THE test that matters most here: the config projection is an ALLOWLIST —
 * we write a config file stuffed with every known credential field and assert
 * none of them (keys OR values) appear anywhere in the response. If someone
 * "helpfully" switches the projection to a redact-passthrough, this fails.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-console'))

import express from 'express'
import request from 'supertest'
import { consoleV1Router } from '../../../src/web/routes/console-v1.js'
import { EXPERIMENTAL_FEATURES, GRADUATED_EXPERIMENTS, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { WALNUT_HOME, CONFIG_FILE, GLOBAL_SKILLS_DIR, WALNUT_INSTALL_DIR } from '../../../src/constants.js'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', consoleV1Router)
  app.use(errorHandler)
  return app
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const SECRET_VALUE_MARKERS = [
  'SECRET-BEARER-XYZ', 'SECRET-APIKEY-XYZ', 'SECRET-SLACK-XYZ',
  'SECRET-OPENAI-XYZ', 'SECRET-PERPLEXITY-XYZ', 'SECRET-DEVICEKEY-XYZ',
]

const CONFIG_WITH_EVERY_SECRET = `
version: 1
user:
  name: Alice
defaults:
  priority: P2
provider:
  type: bedrock
  model: opus-4-8
  bedrock_region: us-west-2
  bedrock_bearer_token: SECRET-BEARER-XYZ
agent:
  main_model: opus-4-8
  fast_model: haiku
hosts:
  devbox:
    hostname: internal-hostname.example.com
    user: shelluser
    port: 2222
    label: Dev Box
    shell_setup: source /secret/profile
tools:
  slack:
    bot_token: SECRET-SLACK-XYZ
  web_search:
    api_key: SECRET-APIKEY-XYZ
    perplexity_api_key: SECRET-PERPLEXITY-XYZ
stt:
  engine: openai
  openai_api_key: SECRET-OPENAI-XYZ
api_keys:
  - id: dev-1
    key_hash: SECRET-DEVICEKEY-XYZ
    label: iPhone
session:
  idle_timeout_minutes: 45
`

describe('GET /api/v1/config — allowlist projection', () => {
  it('NEVER leaks a secret value, a credential key, or host connection details', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET)
    const res = await request(createApp()).get('/api/v1/config')
    expect(res.status).toBe(200)

    const raw = JSON.stringify(res.body)
    // No secret VALUE survives.
    for (const marker of SECRET_VALUE_MARKERS) {
      expect(raw, `secret value leaked: ${marker}`).not.toContain(marker)
    }
    // No credential KEY survives either — allowlist means the fields are
    // structurally absent, not masked.
    for (const key of [
      'bedrock_bearer_token', 'bot_token', 'api_key', 'perplexity_api_key',
      'openai_api_key', 'api_keys', 'key_hash', 'push_tokens',
    ]) {
      expect(raw, `credential key leaked: ${key}`).not.toContain(`"${key}"`)
    }
    // Host CONNECTION details stay private; only label/enabled project.
    expect(raw).not.toContain('internal-hostname.example.com')
    expect(raw).not.toContain('shelluser')
    expect(raw).not.toContain('shell_setup')
  })

  it('projects the allowlisted fields', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET)
    const res = await request(createApp()).get('/api/v1/config')
    expect(res.status).toBe(200)
    expect(res.body.config.user.name).toBe('Alice')
    expect(res.body.config.provider.type).toBe('bedrock')
    expect(res.body.config.provider.bedrock_region).toBe('us-west-2')
    expect(res.body.config.agent.main_model).toBe('opus-4-8')
    expect(res.body.config.hosts.devbox).toEqual({ label: 'Dev Box', enabled: true })
    expect(res.body.config.session.idle_timeout_minutes).toBe(45)
    // Box diagnostics ride along (bug-report flow).
    expect(res.body.cloud).toBe(false)
    // What a send may carry here, as /api/config says it: the phone asks before it names a box.
    expect(res.body.sendCapabilities).toEqual(['thread-box-v1', 'decision-ack-v1'])
    expect(typeof res.body.processNice).toBe('number')
    expect(typeof res.body.memory.rssMb).toBe('number')
  })

  it('resolves the developer switch ui.show_hidden_lines for the phone (2026-11-25)', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET)
    const unset = await request(createApp()).get('/api/v1/config')
    // Unset: on where this Walnut runs from its own source checkout (a developer), off elsewhere.
    expect(unset.body.config.ui.show_hidden_lines).toBe(WALNUT_INSTALL_DIR !== null)
    for (const v of [true, false]) {
      await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET + `ui:\n  show_hidden_lines: ${v}\n`)
      const res = await request(createApp()).get('/api/v1/config')
      expect(res.body.config.ui.show_hidden_lines).toBe(v)
      expect(typeof res.body.config.ui.show_walnut_additions).toBe('boolean')
    }
  })

  it('PUT /config/ui merges the phone\'s switch into config.yaml and keeps every other ui key', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET + 'ui:\n  show_walnut_additions: false\n  shortcuts:\n    send: cmd-enter\n')
    const put = await request(createApp()).put('/api/v1/config/ui').send({ show_hidden_lines: false })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({ ok: true, ui: { show_hidden_lines: false } })
    const yaml = await fs.readFile(CONFIG_FILE, 'utf8')
    expect(yaml).toMatch(/show_hidden_lines: false/)
    expect(yaml).toMatch(/show_walnut_additions: false/)
    expect(yaml).toMatch(/send: cmd-enter/)
    const read = await request(createApp()).get('/api/v1/config')
    expect(read.body.config.ui.show_hidden_lines).toBe(false)
    for (const bad of [{}, { show_hidden_lines: 'yes' }, { show_walnut_additions: true }, { show_hidden_lines: true, shortcuts: {} }, [true]]) {
      const res = await request(createApp()).put('/api/v1/config/ui').send(bad)
      expect(res.status, JSON.stringify(bad)).toBe(400)
    }
  })

  it('a replica refuses the switch\'s write (needs_leader) and leaves the unset switch out', async () => {
    const { _resetServerRoleForTesting } = await import('../../../src/core/server-role.js')
    const saved = { WALNUT_ROLE: process.env.WALNUT_ROLE, WALNUT_PLACEMENT: process.env.WALNUT_PLACEMENT, WALNUT_HOST_SERVER: process.env.WALNUT_HOST_SERVER }
    Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
    _resetServerRoleForTesting()
    try {
      await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET)
      const put = await request(createApp()).put('/api/v1/config/ui').send({ show_hidden_lines: true })
      expect(put.status).toBe(503)
      expect(await fs.readFile(CONFIG_FILE, 'utf8')).not.toMatch(/show_hidden_lines/)
      const read = await request(createApp()).get('/api/v1/config')
      expect(read.status).toBe(200)
      expect('show_hidden_lines' in read.body.config.ui).toBe(false)
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
      _resetServerRoleForTesting()
    }
  })

  it('projects the experiment switches as booleans only (the phone reads project_first_start)', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET + 'experimental:\n  project_first_start: true\n  chat_reading_split: false\n  odd_value: yes-please\n')
    const res = await request(createApp()).get('/api/v1/config')
    expect(res.status).toBe(200)
    const flags = res.body.config.experimental
    expect(flags).toMatchObject({ project_first_start: true, chat_reading_split: false, camera_capture: true })
    expect(flags).not.toHaveProperty('odd_value')
    // Every registered experiment is resolved for a phone that reads only `flags[id] === true`.
    for (const feature of EXPERIMENTAL_FEATURES) expect(typeof flags[feature.id]).toBe('boolean')
    expect(flags.voice_conversation).toBe(false)
  })

  it('tells an older phone that a graduated experiment is on, whatever an old choice on disk says', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET + 'experimental:\n  camera_capture: false\n')
    const res = await request(createApp()).get('/api/v1/config')
    expect(res.status).toBe(200)
    for (const id of GRADUATED_EXPERIMENTS) expect(res.body.config.experimental[id]).toBe(true)
    // A graduated id is no switch any more: it is not in the registry Settings lists.
    for (const id of GRADUATED_EXPERIMENTS) expect(EXPERIMENTAL_FEATURES.some((f) => f.id === id)).toBe(false)
  })

  it('resolves "every experiment on" for the phone, keeping an experiment turned off alone', async () => {
    await fs.writeFile(CONFIG_FILE, CONFIG_WITH_EVERY_SECRET + 'experimental:\n  every_experiment: true\n  chat_reading_split: false\n')
    // As a person's install reads it: without the test runs' own Threads (vitest.config.ts WALNUT_EXPERIMENTS_ON),
    // whose mark keeps the old rule for the parts of Threads. Every experiment on turns Threads on as one set.
    const runDefault = process.env.WALNUT_EXPERIMENTS_ON
    delete process.env.WALNUT_EXPERIMENTS_ON
    const flags = await request(createApp()).get('/api/v1/config').then((res) => res.body.config.experimental).finally(() => {
      if (runDefault !== undefined) process.env.WALNUT_EXPERIMENTS_ON = runDefault
    })
    expect(flags.chat_reading_split).toBe(false)
    expect(flags.every_experiment).toBe(true)
    // The few that copy or download all of the data keep their own switch (keepsOwnSwitch): each
    // stays at its own default (host_runs_sessions is on by default, so the phone reads it on).
    for (const feature of EXPERIMENTAL_FEATURES) if (feature.id !== 'chat_reading_split') expect(flags[feature.id]).toBe(!keepsOwnSwitch(feature.id) || feature.default)
    expect(flags.host_runs_sessions).toBe(true)
  })
})

describe('GET /api/v1/usage/overview', () => {
  it('returns the aggregate shape on the primary', async () => {
    const res = await request(createApp()).get('/api/v1/usage/overview?limit=5')
    expect(res.status).toBe(200)
    // Composite shape from usageTracker.getOverview.
    expect(res.body).toHaveProperty('summary')
  })
})

describe('GET /api/v1/slash-commands', () => {
  it('returns the palette items', async () => {
    const res = await request(createApp()).get('/api/v1/slash-commands')
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body.items)).toBe(true)
  })
})

describe('skills read', () => {
  it('GET /skills strips content; GET /skills/:dirName carries it; 404 unknown', async () => {
    const skillDir = path.join(GLOBAL_SKILLS_DIR, 'demo-skill')
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: demo-skill\ndescription: A demo\n---\n# Body here\n')

    const app = createApp()
    const list = await request(app).get('/api/v1/skills')
    expect(list.status).toBe(200)
    const entry = list.body.skills.find((s: { dirName: string }) => s.dirName === 'demo-skill')
    expect(entry).toBeDefined()
    expect(entry.content).toBeUndefined()

    const detail = await request(app).get('/api/v1/skills/demo-skill')
    expect(detail.status).toBe(200)
    expect(detail.body.skill.content).toContain('Body here')

    const missing = await request(app).get('/api/v1/skills/no-such-skill')
    expect(missing.status).toBe(404)
    expect(missing.body.error.code).toBe('not_found')
  })

  it('400 for an unsafe skill name', async () => {
    const res = await request(createApp()).get('/api/v1/skills/..%2Fescape')
    expect(res.status).toBe(400)
  })
})
