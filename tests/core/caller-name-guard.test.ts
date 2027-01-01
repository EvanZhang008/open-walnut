/**
 * Every Walnut program that calls a Walnut API names itself (src/lib/caller-name.ts), so the server's
 * request log can say who sent each request (src/web/middleware/caller-log-fields.ts).
 *
 * Why (2026-12-21): about 6,300 requests in six minutes read every task's history on the Mac, and no
 * log line could say which process sent them. The guard: every source file that makes an HTTP request
 * names its caller on each (callerHeaders, the op executor, the plugin fetch) or is listed below with how
 * many it does not name and why. A NEW UNNAMED REQUEST FAILS HERE, in a new file or an old one.
 * Not covered: a script a person or an agent writes, this repo's test and one-off scripts. One that says
 * its task is logged `task-script`, any other `unnamed` with its agent string; the skills' own examples,
 * which agents copy, say it (tests/docs/skill-api-examples-name-their-task.test.ts).
 * The apps are named by what they already send: the console by `x-walnut-client` (its fetch wrapper,
 * web/src/api/auth-fetch.ts, wraps every page call), the Mac and phone apps by their agent string.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CALLER_KINDS } from '../../src/lib/caller-name.js'

const ROOT = path.join(__dirname, '../..')

/**
 * Requests that carry no caller name: how many the file holds (a match that is no request counts too), and
 * why. Below zero: more names than requests, listed so the surplus hides no new request.
 */
const UNNAMED: Record<string, [number, string]> = {
  'src/ops/executor.ts': [-2, "an op's name is made beside the one request that sends it"],
  'desktop/launchers/raycast/walnut/src/walnut.ts': [-1, "the name's own definition"],
  'packages/browser-extension/src/agent-picture.ts': [1, 'fetches a data: URL (a picture), no server'],
  'packages/browser-extension/src/agent-shot.ts': [1, 'fetches a data: URL (a screenshot), no server'],
  'packages/browser-extension/src/agent-view.ts': [1, 'fetches a data: URL (a picture), no server'],
  'packages/browser-extension/src/popup-connect.ts': [2, 'probes whether a tab is a Walnut page; a browser request, logged as `browser`'],
  'packages/browser-extension/src/self-update.ts': [1, 'reads its own packaged file'],
  'packages/plugin-api/src/server.ts': [1, 'the type of the plugin fetch, named where it runs (core/plugins/server-api.ts)'],
  'packages/plugin-api/src/testing.ts': [1, 'a fake fetch for plugin tests'],
  'packages/plugin-api/src/web.ts': [1, "the type of a plugin page's fetch, which runs in the console (its fetch wrapper names it)"],
  'src/commands/demo.ts': [1, "the demo's own control port, not a Walnut API"],
  'src/providers/search-web.ts': [1, 'asks public web search services, not Walnut; they are told nothing about the caller'],
  'src/core/backup/gdrive-oauth.ts': [1, "a provider's sign-in, not Walnut"],
  'src/core/backup/stores/drive-store.ts': [4, 'a cloud drive, not Walnut'],
  'src/core/pods/asleep-copy.ts': [1, "a bucket's signed address (any header it did not sign is none of its), not Walnut"],
  'src/core/cloud-ingest.ts': [6, "the companion's /bridge doors, which write no request line"],
  'src/core/cloud-setup/providers/aws-target.ts': [2, 'a cloud provider, not Walnut'],
  'src/core/cloud-setup/providers/hetzner.ts': [1, 'a cloud provider, not Walnut'],
  'src/core/cloud-setup/steps.ts': [1, 'a cloud provider and a new box before Walnut runs on it'],
  'src/core/companion-build/mac-door.ts': [1, "the companion's /bridge/build door, which writes no request line"],
  'src/core/components/download.ts': [1, 'component downloads, not Walnut'],
  'src/core/decision/jev-client.ts': [1, 'an outside service, not Walnut'],
  'src/core/drawings/library-catalog.ts': [2, 'a public drawing library, not Walnut'],
  'src/core/expose/probe.ts': [1, 'probes an app a session serves, not Walnut'],
  'src/core/host-server/host-file.ts': [1, 'release downloads, not Walnut'],
  'src/core/host-server/request-over.ts': [1, "a host's /bridge and /host-api doors, which write no request line, or a plugin request passed on with the name it came with"],
  'src/core/keep-awake.ts': [1, 'an online check against a public page'],
  'src/core/leader/switch/standby-page.ts': [3, 'a page script run in a browser, logged as `browser`'],
  'src/core/leader/switch/witness-direct.ts': [2, 'the witness doors (/bridge), which write no request line'],
  'src/core/net/join-ps1-published.ts': [1, 'checks a published file on the public web'],
  'src/core/oauth/desktop-oauth.ts': [2, "a provider's sign-in, not Walnut"],
  'src/core/plugins/copy-network-guard.ts': [2, 'wraps the global fetch to guard it; sends nothing of its own'],
  'src/core/plugins/server-api.ts': [1, 'the method a plugin calls, which makes the one named request'],
  'src/core/pods/shared-file.ts': [1, 'uploads a file to the bucket under an address signed for it, not Walnut'],
  'src/core/push/deliver.ts': [1, 'the push service, not Walnut'],
  'src/core/router/github-run-owner.ts': [1, 'GitHub, not Walnut'],
  'src/core/self-update/binary-install.ts': [1, 'release downloads, not Walnut'],
  'src/core/self-update/update-check.ts': [1, 'the release list, not Walnut'],
  'src/core/session-service-preview.ts': [1, 'an app a session serves, not Walnut'],
  'src/core/stt/setup-mlx.ts': [1, 'a package index, not Walnut'],
  'src/core/usage/price-book.ts': [1, 'a public price list, not Walnut'],
  'src/host-server/alone-page.ts': [2, 'a page script run in a browser, logged as `browser`'],
  'src/host-server/proxy.ts': [1, "pipes a browser's request on as it came, its own name included; the log says `via: host-server`"],
  'src/integrations/calendar/caldav/dav.ts': [1, 'a calendar service, not Walnut'],
  'src/integrations/git-bundle-client.ts': [1, "the companion's git bundle door, which writes no request line"],
  'src/integrations/jira/jira-client.ts': [1, 'an outside service, not Walnut'],
  'src/integrations/mail-imap/client.ts': [1, 'a mail service, not Walnut'],
  'src/integrations/mail/unsubscribe-http.ts': [1, "a sender's unsubscribe link, not Walnut"],
  'src/integrations/microsoft-todo.ts': [1, 'an outside service, not Walnut'],
  'src/lib/github-commit-check.ts': [1, 'GitHub, not Walnut'],
  'src/model/providers/local-provider.ts': [2, 'a local model service, not Walnut'],
  'src/pods/kube.ts': [1, "the cluster's API, not Walnut"],
  'src/pods/save-sign.ts': [1, "the pod controller's own cloud credentials from the cluster's endpoint, not Walnut"],
  'src/pods/substrate-actor.ts': [2, "a pod's own two ports inside the cluster (it takes its invite, it says how long it is idle), no Walnut API"],
  'src/providers/codex-endpoint-models.ts': [1, 'a model service, not Walnut'],
  'src/providers/daemon-door.ts': [2, "a server's own fetch handler, not a request"],
  'src/providers/host-call-client-core.ts': [1, "posts a gateway line to its own host's Walnut on a private socket; the line names its client, and the file is inlined into the daemon by toString(), so it imports nothing"],
  'src/providers/host-facts-core.ts': [2, "a machine's metadata and network checks, not Walnut"],
  'src/providers/host-http-core.ts': [1, "sends an agent's host_http request, named where it is made (core/hosts/host-http.ts)"],
  'src/providers/host-mcp-core.ts': [1, 'MCP servers, not Walnut'],
  'src/providers/net-binary.ts': [1, 'a binary download, not Walnut'],
  'src/providers/transfer-core.ts': [1, 'a function named fetch, not a request'],
  'src/providers/vscode-server-core.ts': [1, "a code editor server's health, not Walnut"],
  'src/web/preview-runtime/cache-script.ts': [1, 'a page script run in a preview browser'],
  'src/web/routes/config.ts': [1, 'a local model service, not Walnut'],
  'src/web/serve-launcher-beat.ts': [1, 'the type of the fetch it takes; its one request is named'],
  'src/web/v1-forward/stream-door.ts': [1, "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)"],
  'src/web/v1-forward/stream-forward.ts': [1, "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)"],
  'src/web/v1-forward/target.ts': [1, "the companion's forward: the caller's own names cross (policy.ts REQUEST_HEADERS)"],
}

/**
 * Directories whose requests go to speech services (a local one, a vendor's), so a new one there needs no
 * line above (2026-12-23: a third call to the local voice service turned main red). A file there that names
 * Walnut's port or an API path is counted like any other.
 */
const SPEECH_DIRS = ['src/core/stt/', 'src/core/tts/']
const NAMES_WALNUT = /3456|\/api\/|callerHeaders/

// `fetch` used as a value (`deps.fetch ?? globalThis.fetch`) is a request too: its call names no `fetch(`.
const REQUEST = /(?:^|[^.A-Za-z_])fetch\(|\bhttps?\.(?:request|get)\(|globalThis\.fetch\b|(?:\?\?|=) fetch\b(?!\()|\b(?:mod|lib|transport)\.request\(/gm
const NAMES = /callerHeaders\(|opCallerHeaders\(|namePluginFetch\(|CALLER_HEADER\]|x-walnut-caller['"]|headers: CALLER\b|\.\.\.CALLER\b/g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') out.push(...sourceFiles(rel)) }
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}

const SOURCE_DIRS = ['src', 'bin', 'desktop/launchers', 'desktop-windows/src', ...fs.readdirSync(path.join(ROOT, 'packages')).map((p) => `packages/${p}/src`).filter((d) => fs.existsSync(path.join(ROOT, d)))]
const files = SOURCE_DIRS.flatMap(sourceFiles)
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('every Walnut program names itself to the request log', () => {
  const code = (f: string) => read(f).replace(/^\s*(\*|\/\*|\/\/).*$/gm, '')
  const count = (src: string, re: RegExp) => [...src.matchAll(re)].length

  it('each file names every request it makes, or is listed with how many it does not and why', () => {
    const unnamed: Record<string, number> = {}
    for (const f of files) {
      const src = code(f)
      if (SPEECH_DIRS.some((d) => f.startsWith(d)) && !NAMES_WALNUT.test(src)) continue
      const requests = count(src, REQUEST)
      const n = requests - count(src, NAMES)
      if (requests > 0 && n !== 0) unnamed[f] = n
    }
    const listed = Object.fromEntries(Object.entries(UNNAMED).map(([f, [n]]) => [f, n]))
    expect(unnamed, 'A request names no caller. Spread callerHeaders() (src/lib/caller-name.ts) into its headers, or, if it never reaches a Walnut request log, list it in UNNAMED with how many and why.').toEqual(listed)
  })

  it('a request over an aliased fetch or a launcher is seen', () => {
    for (const line of ['const f = deps.fetch ?? globalThis.fetch', 'const f = deps.fetchImpl ?? fetch', '  await fetch(url)', 'http.request({', 'mod.request(opts)']) expect(count(line, REQUEST), line).toBe(1)
  })

  it('the scripts that run, deploy or set up the server name themselves on each curl to it', () => {
    for (const f of ['scripts/deploy-committed.sh', 'scripts/dev-prod.sh', 'scripts/lib/devprod-launcher.sh', 'scripts/lib/deploy-queue.sh', 'desktop-windows/resources/walnut-setup.ps1']) {
      const curls = read(f).replace(/\\\n\s*/g, ' ').split('\n').filter((l) => !/^\s*#/.test(l) && /\bcurl .*(?:\/api\/|dq_config_url)/.test(l))
      expect(curls.length, f).toBeGreaterThan(0)
      expect(curls.filter((l) => !/x-walnut-caller/.test(l)), f).toEqual([])
    }
  })

  it('the launchers that call with curl name themselves on each call', () => {
    const curls = sourceFiles('desktop/launchers').filter((f) => /\/usr\/bin\/curl/.test(read(f)))
    expect(curls.length).toBeGreaterThan(0)
    for (const f of curls) expect(count(read(f), /\/usr\/bin\/curl/g), f).toBe(count(read(f), /(?:'-H', |shellQuote\()CALLER_LINE/g))
  })

  it('the console names its app on every call: the fetch wrapper, and each upload over XHR', () => {
    expect(read('web/src/api/auth-fetch.ts')).toMatch(/const next = initWithClient\(/)
    const xhr = sourceFiles('web/src').filter((f) => /new XMLHttpRequest\(/.test(read(f)))
    expect(xhr.length).toBeGreaterThan(0)
    expect(xhr.filter((f) => !/setRequestHeader\(SEND_CLIENT_HEADER/.test(read(f)))).toEqual([])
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
    const apps = new Set(['web', 'mac', 'iphone', 'browser', 'script'])
    const sent = files.filter((f) => f !== 'src/lib/caller-name.ts').map(read).join('\n')
    for (const kind of Object.keys(CALLER_KINDS)) {
      if (apps.has(kind)) continue
      expect(new RegExp(`['" ]${kind}['":]`).test(sent), `no program sends the caller kind ${kind}`).toBe(true)
    }
  })
})

describe('the caller name is a label, never a proof', () => {
  it('only the log reads it back, and the companion\'s forward, which passes the label on', () => {
    // A read is the header looked up by name, not written (`[CALLER_HEADER]: value`, `= value`).
    const readers = files.filter((f) => {
      const src = read(f)
      return /parseCallerValue\(|\['x-walnut-caller'\](?!\s*[:=])|\((?:[A-Za-z]+, )?(?:'x-walnut-caller'|CALLER_HEADER)\)/.test(src)
        || (/caller-name(\.js)?'/.test(src) && /\[CALLER_HEADER\](?!\s*[:=])/.test(src))
    })
    expect(readers.sort()).toEqual(['src/lib/caller-name.ts', 'src/web/middleware/caller-log-fields.ts', 'src/web/v1-forward/policy.ts'])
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
