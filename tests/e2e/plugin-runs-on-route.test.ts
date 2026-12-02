/**
 * The plugin page's one "Runs on" row through a REAL server (src/web/routes/plugin-runs-on-route.ts,
 * experiment plugin_backend_on_host). Fake machines only, as on the design page: this machine where
 * Walnut runs, "Home Mac" (macOS, where Walnut ran before it moved) and home-pc (Windows); no host is
 * dialled and no credential exists.
 *
 * The guard that matters: the menu never offers a pick the server refuses. Every row the view
 * offers is taken by PUT /jobs/run-on, and every row it greys is refused (2026-11-29, the lead).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { never } from '../helpers/wall-clock-cures.js'
import type { Server as HttpServer } from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import type { RunsOnView } from '../../src/core/plugins/runs-on-view.js'
import { _setLeaderSendPermitForTest } from '../../src/core/plugins/backend-leader-sends.js'

/** A write permission that counts every send: a placement needs one (review round 3, N2). */
const COUNTING = { trial: false, runtime: { beginSend: async () => {}, reportSend: () => {}, sendStatus: () => 'free' as const } }

let server: HttpServer
let port: number

async function api(method: string, route: string, body?: unknown) {
  const r = await fetch(`http://localhost:${port}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  return { status: r.status, data: text ? JSON.parse(text) : null }
}

const HOSTS = 'hosts:\n  home-mac:\n    hostname: home-mac.example.test\n    label: Home Mac\n    capabilities: [macos]\n  home-pc:\n    hostname: home-pc.example.test\n    capabilities: [windows]\n'
const FACTS = () => path.join(WALNUT_HOME, 'local', 'leader-switch', 'machine-facts-sw-1.json')

async function writeConfig(opts: { on: boolean; extra?: string }) {
  const flag = opts.on ? 'experimental:\n  plugin_backend_on_host: true\n' : ''
  await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), `version: 1\nuser:\n  name: Tester\n${flag}${HOSTS}${opts.extra ?? ''}`)
}

async function view(pluginId: string): Promise<RunsOnView> {
  const res = await api('GET', `/api/plugin-runtime/${pluginId}/runs-on`)
  expect(res.status).toBe(200)
  return res.data as RunsOnView
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  _setLeaderSendPermitForTest(async () => COUNTING)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  await fs.mkdir(path.dirname(FACTS()), { recursive: true })
  await fs.writeFile(FACTS(), JSON.stringify({ done: true, oldMachine: 'old-machine-id', oldHost: 'home-mac', at: '2026-11-29T00:00:00Z' }))
}, 90_000)

afterAll(async () => {
  _setLeaderSendPermitForTest(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('GET /api/plugin-runtime/:id/runs-on', () => {
  it('Calendar: Home Mac, where Walnut ran before, is offered; home-pc is greyed for lacking macOS', async () => {
    await writeConfig({ on: true })
    const v = await view('calendar')
    expect(v.applies).toBe(true)
    expect(v.options.map((o) => [o.key, o.enabled])).toEqual([['', true], ['home-mac', true], ['home-pc', false]])
    expect(v.options.find((o) => o.key === 'home-pc')?.detail).toBe('Windows: needs macOS')
    // This machine (Linux in the test container) lacks macOS, so Automatic places it on Home Mac, the
    // machine that led before (backend-places.ts whereBackendRuns), which does not answer here. No
    // runner holds it in this test server, so it still runs here, but a Linux machine reads no macOS
    // calendar: it is away, and every view says so (2026-11-30 review, blocker 1). Its own settings
    // (hiding) still save, as this server runs it.
    if (process.platform !== 'darwin') {
      expect(v.state).toBe('automatic')
      expect(v.button.label).toBe('Home Mac (automatic)')
      expect(v.options[0]?.detail).toBe('Uses Home Mac once it answers, because this computer lacks macOS')
      expect(v.placedElsewhere).toBe(true)
      expect(v.away).toEqual({ host: 'home-mac', label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering', settingsSave: true })
      expect(v.help.text).toBe('Home Mac is not answering. Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.')
      expect(v.facts).toEqual({ picked: 'home-mac', runsNow: '__local__', readable: false, there: 'away' })
      expect(v.menuNote).toBe('This computer is not listed: it lacks macOS. To keep Calendar off Home Mac, turn it off.')
    }
  })

  it('Calendar placed on another machine than IMAP Mail: both rows say IMAP-account calendars cannot be read; together they say nothing (review round 4, M3)', async () => {
    const sentence = 'Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.'
    await writeConfig({ on: true, extra: 'plugin_jobs:\n  calendar:\n    run_on: home-mac\n' })
    expect((await view('calendar')).help.text).toContain(sentence)
    expect((await view('mail-imap')).help.text).toContain(sentence)
    // Both on Home Mac: nothing apart. The pick is allowed either way.
    await writeConfig({ on: true, extra: 'plugin_jobs:\n  calendar:\n    run_on: home-mac\n  mail-imap:\n    run_on: home-mac\n' })
    expect((await view('calendar')).help.text).not.toContain(sentence)
    expect((await view('mail-imap')).help.text).not.toContain(sentence)
    await writeConfig({ on: true })
  })

  it('every row the menu offers is one the server takes, and every greyed row one it refuses', async () => {
    for (const pluginId of ['calendar', 'jira', 'mail', 'mail-imap']) {
      await writeConfig({ on: true })
      const v = await view(pluginId)
      expect(v.applies, pluginId).toBe(true)
      for (const option of v.options) {
        const put = await api('PUT', `/api/plugin-runtime/${pluginId}/jobs/run-on`, { runOn: option.key })
        expect(put.status, `${pluginId} -> ${option.key || 'Automatic'}: ${JSON.stringify(put.data)}`).toBe(option.enabled ? 200 : 400)
        await writeConfig({ on: true })
      }
    }
  })

  it('with the send gate shut the menu greys every machine for a plugin that sends, and the server refuses each of them the same way', async () => {
    _setLeaderSendPermitForTest(async () => null)
    try {
      for (const pluginId of ['mail', 'mail-imap', 'calendar']) {
        await writeConfig({ on: true })
        const v = await view(pluginId)
        for (const option of v.options.filter((o) => o.key)) {
          expect(option.enabled, `${pluginId} -> ${option.key}`).toBe(false)
          const put = await api('PUT', `/api/plugin-runtime/${pluginId}/jobs/run-on`, { runOn: option.key })
          expect(put.status, `${pluginId} -> ${option.key}: ${JSON.stringify(put.data)}`).toBe(400)
        }
      }
    } finally {
      _setLeaderSendPermitForTest(async () => COUNTING)
      await writeConfig({ on: true })
    }
  })

  it('IMAP Mail, which needs nothing, can be picked on either machine; a pick of a machine that never led asks for no sign-in before that machine runs it', async () => {
    await writeConfig({ on: true })
    const v = await view('mail-imap')
    for (const key of ['home-mac', 'home-pc']) expect(v.options.find((x) => x.key === key)?.enabled, key).toBe(true)
    expect(v.state).toBe('automatic')
    expect(v.signIn).toBeUndefined()
    // home-pc never led: its own sign-in starts empty, and nothing is copied to it.
    expect((await api('PUT', '/api/plugin-runtime/mail-imap/jobs/run-on', { runOn: 'home-pc' })).status).toBe(200)
    const own = await view('mail-imap')
    expect(own.state).toBe('chosen')
    // Nothing to sign in to until home-pc runs it (no replica answers here): the row does not ask for a sign-in yet.
    expect(own.signIn).toBeUndefined()
    expect(JSON.stringify(own)).not.toContain('Sign in on')
    // The group moves together: mail follows the pick, so the two never run on different machines.
    expect((await view('mail')).state).toBe('chosen')
    // home-mac led before: its own handed-over sign-in is read there, so it says nothing to sign in.
    await writeConfig({ on: true })
    expect((await api('PUT', '/api/plugin-runtime/mail-imap/jobs/run-on', { runOn: 'home-mac' })).status).toBe(200)
    expect((await view('mail-imap')).signIn).toBeUndefined()
  })

  it('the experiment off: no row carries a sign-in word', async () => {
    await writeConfig({ on: false })
    const v = await view('mail-imap')
    expect(v.signIn).toBeUndefined()
    expect(JSON.stringify(v)).not.toContain('Sign in on')
  })

  it('chosen: Home Mac, which is not answering (no host here answers): the row says what this server does meanwhile', async () => {
    await writeConfig({ on: true, extra: 'plugin_jobs:\n  calendar:\n    run_on: home-mac\n' })
    const v = await view('calendar')
    expect(v.state).toBe('chosen')
    expect(v.button.label).toBe('Home Mac')
    // Not held here (no runner in this test server), it runs here meanwhile: on a Mac that does its
    // work, so nothing rests; on Linux it reads no calendar, so it is away.
    if (process.platform === 'darwin') {
      expect(v.away).toBeNull()
      expect(v.help.text).toBe('Home Mac is not answering, so Calendar runs here for now.')
    } else {
      expect(v.away?.words).toBe('Home Mac is not answering.')
      expect(v.help.text).toBe('Home Mac is not answering. Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.')
    }
  })

  it('the hold: its sign-in changed on Home Mac, the row offers Sign in here, and that route clears it', async () => {
    await writeConfig({ on: true, extra: 'plugin_jobs:\n  jira:\n    run_on: home-mac\n' })
    const record = await import('../../src/core/plugins/backend-record.js')
    record.noteBackendWroteSecret('jira', 'home-mac')
    try {
      const v = await view('jira')
      expect(v.hold?.action).toBe('Use this machine\'s sign-in')
      expect(v.help).toEqual({ text: v.hold!.words, tone: 'warning' })
      expect(v.options.find((o) => o.key === '')?.enabled).toBe(false)
      // The greyed Automatic is one the server refuses too.
      expect((await api('PUT', '/api/plugin-runtime/jira/jobs/run-on', { runOn: '' })).status).toBe(400)
      expect((await api('POST', '/api/plugin-runtime/jira/backend/sign-in-here')).status).toBe(200)
      expect((await view('jira')).hold).toBeNull()
      // Calendar needs macOS, which this machine lacks: held on Home Mac, Automatic keeps it there,
      // so the menu offers Automatic and the write takes it.
      await writeConfig({ on: true, extra: 'plugin_jobs:\n  calendar:\n    run_on: home-mac\n' })
      record.noteBackendWroteSecret('calendar', 'home-mac')
      const held = await view('calendar')
      // It stays on Home Mac either way: the line says why, and there is no key (it would change nothing).
      if (process.platform !== 'darwin') {
        expect(held.hold?.words).toBe('Its sign-in changed on Home Mac, and Calendar stays there: this computer lacks macOS.')
        expect(held.hold?.action).toBeNull()
      }
      const automatic = held.options.find((o) => o.key === '')!
      expect((await api('PUT', '/api/plugin-runtime/calendar/jobs/run-on', { runOn: '' })).status).toBe(automatic.enabled ? 200 : 400)
      if (process.platform !== 'darwin') expect(automatic.enabled).toBe(true)
    } finally {
      await fs.rm(path.join(WALNUT_HOME, 'cache', 'plugin-backend-record.json'), { force: true })
      record._forgetBackendRecordForTesting()
    }
  })

  it('the experiment off: the row places no backend, so nothing is said to run on another machine', async () => {
    await writeConfig({ on: false })
    const v = await view('calendar')
    expect(v.elsewhere).toBe(false)
    expect(v.away).toBeNull()
  })

  it('a replica (a host\'s own server, the companion) says nothing about where a plugin runs (review, M3)', async () => {
    await writeConfig({ on: true })
    const was = process.env.WALNUT_ROLE
    process.env.WALNUT_ROLE = 'replica'
    try {
      expect(await view('calendar')).toMatchObject({ applies: false, reason: 'only the leader says where a plugin runs' })
    } finally {
      if (was === undefined) delete process.env.WALNUT_ROLE
      else process.env.WALNUT_ROLE = was
    }
    expect((await view('calendar')).applies).toBe(true)
  })

  it('a read past its 4 s deadline answers 503 and pins nothing; the next read answers again (L7)', async () => {
    await writeConfig({ on: true })
    const hosts = await import('../../src/core/plugins/plugins-on-hosts.js')
    // The read never answers: only the route's 4 s deadline can end the request, and its error names it.
    const slow = vi.spyOn(hosts, 'readFormerLeaderHosts').mockImplementation(() => never())
    try {
      const res = await api('GET', '/api/plugin-runtime/calendar/runs-on')
      expect(res.status).toBe(503)
      expect(res.data.error).toBe('Walnut could not read where this plugin runs in time; it tries again')
    } finally {
      slow.mockRestore()
    }
    expect((await view('calendar')).applies).toBe(true)
  }, 20_000)

  it('a plugin this server did not find has no row; an id that is no plugin id is refused', async () => {
    expect(await view('acme-none')).toMatchObject({ applies: false })
    expect((await api('GET', '/api/plugin-runtime/..%2Fx/runs-on')).status).toBe(400)
  })
})
