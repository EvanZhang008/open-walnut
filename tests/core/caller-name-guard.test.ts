/**
 * Every Walnut program that calls a Walnut API names itself (src/lib/caller-name.ts), so the server's
 * request log can say who sent each request (src/web/middleware/caller-log-fields.ts).
 *
 * Why (2026-12-21): about 6,300 requests in six minutes read every task's history on the Mac, and no
 * log line could say which process sent them. The guard: every source file that makes an HTTP request
 * either names its caller (callerHeaders, the op executor, the plugin fetch) or is listed below with
 * why it needs no name. A NEW FILE THAT MAKES A REQUEST FAILS HERE until it does one or the other.
 * The apps are named by what they already send: the console by `x-walnut-client` (its fetch wrapper,
 * web/src/api/auth-fetch.ts, wraps every page call), the Mac and phone apps by their agent string.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CALLER_KINDS } from '../../src/lib/caller-name.js'

const ROOT = path.join(__dirname, '../..')

/** A file that makes requests and needs no caller name of its own, and why. */
const NEEDS_NO_NAME: Record<string, string> = {
  'packages/browser-extension/src/agent-picture.ts': 'fetches a data: URL (a picture), no server',
  'packages/browser-extension/src/agent-shot.ts': 'fetches a data: URL (a screenshot), no server',
  'packages/browser-extension/src/agent-view.ts': 'fetches a data: URL (a picture), no server',
  'packages/browser-extension/src/popup-connect.ts': 'probes whether a tab is a Walnut page; a browser request, logged as `browser`',
  'packages/browser-extension/src/self-update.ts': 'reads its own packaged file',
  'packages/plugin-api/src/server.ts': 'the type of the plugin fetch, named where it runs (core/plugins/server-api.ts)',
  'packages/plugin-api/src/testing.ts': 'a fake fetch for plugin tests',
  'packages/plugin-api/src/web.ts': "the type of a plugin page's fetch, which runs in the console (its fetch wrapper names it)",
  'src/core/backup/stores/drive-store.ts': 'a cloud drive, not Walnut',
  'src/core/cloud-setup/providers/aws-target.ts': 'a cloud provider, not Walnut',
  'src/core/cloud-setup/providers/hetzner.ts': 'a cloud provider, not Walnut',
  'src/core/cloud-setup/steps.ts': 'a cloud provider and a new box before Walnut runs on it',
  'src/core/decision/jev-client.ts': 'an outside service, not Walnut',
  'src/core/drawings/library-catalog.ts': 'a public drawing library, not Walnut',
  'src/core/expose/probe.ts': 'probes an app a session serves, not Walnut',
  'src/core/keep-awake.ts': 'an online check against a public page',
  'src/core/leader/switch/standby-page.ts': 'a page script run in a browser, logged as `browser`',
  'src/core/net/join-ps1-published.ts': 'checks a published file on the public web',
  'src/core/plugins/copy-network-guard.ts': 'names fetch in comments only',
  'src/core/push/deliver.ts': 'the push service, not Walnut',
  'src/core/stt/cleanup-mlx.ts': 'a local speech service, not Walnut',
  'src/core/stt/compare/elevenlabs.ts': 'a speech service, not Walnut',
  'src/core/stt/daemon-health.ts': 'a local speech service, not Walnut',
  'src/core/stt/engine-llama.ts': 'a local model service, not Walnut',
  'src/core/stt/engine-mlx.ts': 'a local speech service, not Walnut',
  'src/core/stt/engine-openai.ts': 'a speech service, not Walnut',
  'src/core/stt/engine-whisper-server.ts': 'a local speech service, not Walnut',
  'src/core/stt/python-daemon.ts': 'a local speech service, not Walnut',
  'src/core/stt/setup-mlx.ts': 'a package index, not Walnut',
  'src/core/stt/setup.ts': 'model downloads, not Walnut',
  'src/core/tts/engine-qwen.ts': 'a local voice service, not Walnut',
  'src/core/usage/price-book.ts': 'a public price list, not Walnut',
  'src/host-server/alone-page.ts': 'a page script run in a browser, logged as `browser`',
  'src/host-server/proxy.ts': "pipes a browser's request on as it came, its own name included; the log says `via: host-server`",
  'src/integrations/mail-imap/client.ts': 'a mail service, not Walnut',
  'src/integrations/mail/unsubscribe-http.ts': "a sender's unsubscribe link, not Walnut",
  'src/integrations/microsoft-todo.ts': 'an outside service, not Walnut',
  'src/lib/fetch-error.ts': 'names fetch in comments only',
  'src/lib/github-commit-check.ts': 'GitHub, not Walnut',
  'src/lib/link-stream.ts': 'names http.request in comments only',
  'src/model/providers/local-provider.ts': 'a local model service, not Walnut',
  'src/providers/daemon-door.ts': "a server's own fetch handler, not a request",
  'src/providers/host-call-client-core.ts': "posts a gateway line to its own host's Walnut on a private socket; the line names its client, and the file is inlined into the daemon by toString(), so it imports nothing",
  'src/providers/transfer-core.ts': 'a function named fetch, not a request',
  'src/providers/vscode-server-core.ts': "a code editor server's health, not Walnut",
  'src/web/preview-runtime/cache-script.ts': 'a page script run in a preview browser',
  'src/web/routes/config.ts': 'a local model service, not Walnut',
  'src/web/v1-forward/stream-door.ts': "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)",
  'src/web/v1-forward/stream-forward.ts': "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)",
  'src/web/v1-forward/target.ts': "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)",
}

/** A file that names its caller but holds matches that are no request to a Walnut API: how many, and why. */
const NOT_A_CALL: Record<string, { n: number; why: string }> = {
  'src/commands/demo.ts': { n: 1, why: "the demo's own control port, not a Walnut API" },
  'src/core/plugins/server-api.ts': { n: 1, why: 'the method a plugin calls, which makes the one named request' },
}

const REQUEST = /(^|[^.A-Za-z_])fetch\(|\bhttps?\.(request|get)\(|globalThis\.fetch\(/
const NAMES = /callerHeaders\(|opCallerHeaders\(|namePluginFetch\(|CALLER_HEADER\]|'x-walnut-caller'/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') out.push(...sourceFiles(rel)) }
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}

const SOURCE_DIRS = ['src', 'bin', ...fs.readdirSync(path.join(ROOT, 'packages')).map((p) => `packages/${p}/src`).filter((d) => fs.existsSync(path.join(ROOT, d)))]
const files = SOURCE_DIRS.flatMap(sourceFiles)
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('every Walnut program names itself to the request log', () => {
  const requesting = files.filter((f) => REQUEST.test(read(f)))

  it('every file that makes a request names its caller or says why it needs no name', () => {
    const bare = requesting.filter((f) => !NAMES.test(read(f)) && !Object.hasOwn(NEEDS_NO_NAME, f))
    expect(bare, 'These files make HTTP requests and name no caller. Spread callerHeaders() (src/lib/caller-name.ts) into the request\'s headers, or, if it never reaches a Walnut server, list it in NEEDS_NO_NAME with why.').toEqual([])
  })

  it('a file that names its caller names every request it makes', () => {
    const count = (src: string, re: RegExp) => [...src.matchAll(new RegExp(re.source, 'gm'))].length
    const code = (src: string) => src.replace(/^\s*(\*|\/\/).*$/gm, '')
    const short = requesting.filter((f) => NAMES.test(read(f))).flatMap((f) => {
      const requests = count(code(read(f)), REQUEST) - (NOT_A_CALL[f]?.n ?? 0)
      const names = count(code(read(f)), NAMES)
      return requests > names ? [`${f}: ${requests} requests, ${names} named`] : []
    })
    expect(short, 'Name each request (callerHeaders, src/lib/caller-name.ts)').toEqual([])
  })

  it('the console names its app on every call: the fetch wrapper, and each upload over XHR', () => {
    expect(read('web/src/api/auth-fetch.ts')).toMatch(/const next = initWithClient\(/)
    const xhr = sourceFiles('web/src').filter((f) => /new XMLHttpRequest\(/.test(read(f)))
    expect(xhr.length).toBeGreaterThan(0)
    expect(xhr.filter((f) => !/setRequestHeader\(SEND_CLIENT_HEADER/.test(read(f)))).toEqual([])
  })

  it('the list holds no file that names its caller or makes no request', () => {
    const stale = Object.keys(NEEDS_NO_NAME).filter((f) => !fs.existsSync(path.join(ROOT, f)) || !REQUEST.test(read(f)) || NAMES.test(read(f)))
    expect(stale).toEqual([])
  })

  it('the Mac and phone apps keep the agent string that names them (no app sets its own)', () => {
    const swift = ['desktop', 'ios-native'].flatMap(function walk(dir: string): string[] {
      if (!fs.existsSync(path.join(ROOT, dir))) return []
      return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = path.join(dir, e.name)
        return e.isDirectory() ? walk(rel) : e.name.endsWith('.swift') ? [rel] : []
      })
    })
    expect(swift.length).toBeGreaterThan(10)
    expect(swift.filter((f) => /forHTTPHeaderField:\s*"User-Agent"|httpAdditionalHeaders[^\n]*User-Agent/i.test(read(f)))).toEqual([])
  })

  it('every kind of caller is one some program sends or the log tells', () => {
    const apps = new Set(['web', 'mac', 'iphone'])
    const sent = files.filter((f) => f !== 'src/lib/caller-name.ts').map(read).join('\n')
    for (const kind of Object.keys(CALLER_KINDS)) {
      if (apps.has(kind)) continue
      expect(new RegExp(`['" ]${kind}['"]`).test(sent), `no program sends the caller kind ${kind}`).toBe(true)
    }
  })
})

describe('the caller name is a label, never a proof', () => {
  it('only the log reads it back', () => {
    // A read is the header looked up by name, not written (`[CALLER_HEADER]: value`, `= value`).
    const readers = files.filter((f) => {
      const src = read(f)
      return /parseCallerValue\(|\['x-walnut-caller'\](?!\s*[:=])/.test(src)
        || (/caller-name(\.js)?'/.test(src) && /\[CALLER_HEADER\](?!\s*[:=])/.test(src))
    })
    expect(readers.sort()).toEqual(['src/lib/caller-name.ts', 'src/web/middleware/caller-log-fields.ts'])
  })
})

describe('a hook names itself in its call', () => {
  it('every `walnut tools call` a Walnut hook runs passes `hook` or `hook_input`', () => {
    const hooks = files.filter((f) => /^src\/providers\/[a-z-]+-hook\.ts$/.test(f))
    expect(hooks.length).toBeGreaterThan(5)
    const missing: string[] = []
    for (const f of hooks) {
      const src = read(f)
      // A command, not words in a message: the op is followed by its arguments or stdin.
      for (const m of src.matchAll(/walnut tools call ([a-z_]+) (?=['"\\{-])/g)) {
        const around = src.slice(Math.max(0, m.index! - 400), m.index! + 160)
        if (!/\\*"hook(_input)?\\*"/.test(around)) missing.push(`${f}: ${m[0]}`)
      }
    }
    expect(missing, 'A hook\'s op call names the hook by its `hook` (event) or `hook_input` argument (src/ops/op-caller-name.ts)').toEqual([])
  })
})
