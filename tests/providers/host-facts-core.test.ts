/**
 * host.facts (host-facts-core.ts): the shape, the bounded probes, and what it
 * must never record. Tools are stub scripts on a temp PATH (one hangs, one
 * leaves a grandchild holding its pipes); HTTP is a fake, so the test makes no
 * network call.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHostFacts, type HostFactsDeps } from '../../src/providers/host-facts-core.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-facts-')))
// The hung tools sleep ten minutes, longer than any test may run, so only a probe window or the
// budget can answer for them. Each records its pid here; what still sleeps is stopped at the end.
const HANG = '/bin/sleep 600.25'
const hungPids = path.join(tmp, 'hung.pids')
afterAll(() => {
  const pids = fs.existsSync(hungPids) ? fs.readFileSync(hungPids, 'utf8').split('\n').map(Number).filter((n) => n > 1) : []
  for (const pid of pids) {
    // Only while that pid is still our own sleep (a pid is reused once its process ended).
    const cmd = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout.trim()
    if (cmd.includes('sleep 600.25')) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  }
  if (tmp.includes('walnut-host-facts-')) fs.rmSync(tmp, { recursive: true, force: true })
})
const bin = path.join(tmp, 'bin')
fs.mkdirSync(bin)
const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
stub('git', 'echo "git version 9.9.9"')
stub('go', '[ "$1" = version ] && echo "go version go1.99 linux/amd64"')
stub('java', 'echo \'openjdk version "99"\' >&2; echo "OpenJDK Runtime" >&2')
stub('node', `echo $$ >> '${hungPids}'; exec ${HANG}`) // hangs past its probe window
stub('npm', `${HANG} & echo $! >> '${hungPids}'; wait`) // its grandchild keeps the pipes open after the kill
stub('cargo', 'echo broken >&2; exit 3')
stub('hostname', '[ "$1" = -f ] && echo "box.example.internal"')
stub('df', 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"; echo "/dev/disk1 100 40 2048 2% /"')
fs.writeFileSync(path.join(bin, 'not-exec'), 'x')

type Handler = (opts: Record<string, unknown>) => { status: number; body: string } | 'hang' | 'error'
const calls: string[] = []
function fakeHttp(handler: Handler): HostFactsDeps['http'] {
  return {
    request: ((opts: Record<string, unknown>, cb: (res: unknown) => void) => {
      calls.push(String(opts.method) + ' ' + String(opts.host) + String(opts.path))
      const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void }
      req.destroy = () => {}
      req.end = () => {
        const out = handler(opts)
        if (out === 'hang') return
        setImmediate(() => {
          if (out === 'error') { req.emit('error', new Error('EHOSTUNREACH')); return }
          // resume(): the endpoint probe drains its answer (host-facts-core.ts reach); a stand-in without it threw unhandled.
          const res = new EventEmitter() as EventEmitter & { statusCode: number; setEncoding(): void; resume(): void }
          res.statusCode = out.status
          res.setEncoding = () => {}
          res.resume = () => {}
          cb(res)
          res.emit('data', out.body)
          res.emit('end')
        })
      }
      return req
    }) as unknown as HostFactsDeps['http']['request'],
  }
}

const imds = fakeHttp((o) => {
  const headers = (o.headers ?? {}) as Record<string, string>
  if (o.method === 'PUT' && o.path === '/latest/api/token') return { status: 200, body: 'tok-123' }
  if (headers['X-aws-ec2-metadata-token'] !== 'tok-123') return { status: 401, body: '' }
  if (o.path === '/latest/meta-data/instance-type') return { status: 200, body: 't4g.large' }
  if (o.path === '/latest/meta-data/placement/region') return { status: 200, body: 'us-west-2' }
  return { status: 404, body: 'Not Found' }
})

function make(over: Partial<HostFactsDeps> = {}) {
  return createHostFacts({
    fs, os, execFile: execFile as unknown as HostFactsDeps['execFile'],
    http: imds, https: fakeHttp(() => ({ status: 301, body: '' })),
    env: { PATH: bin, SHELL: '/bin/zsh', HTTPS_PROXY: 'http://user:s3cret-value@proxy.example:3128', no_proxy: 'localhost' },
    home: tmp, platform: 'linux', arch: 'arm64',
    now: () => Date.UTC(2026, 9, 21), timeouts: { probeMs: 400, imdsMs: 200, totalMs: 3000 },
    ...over,
  })
}

describe('host.facts', () => {
  it('answers the full shape; a hung or failing tool is null; the call stays in budget', async () => {
    // Windows wide enough for a loaded machine to run the quick stubs; the hung ones still get cut
    // (they sleep ten minutes: a call that waited for them would outlast the test).
    const r = await make({ timeouts: { probeMs: 1500, imdsMs: 500, totalMs: 5000 } }).facts({})
    expect(r).toMatchObject({
      os: { platform: 'linux', release: os.release() },
      arch: 'arm64', cpus: os.cpus().length, memBytes: os.totalmem(), home: tmp, shell: '/bin/zsh',
      diskFreeBytes: 2048 * 1024, fqdn: 'box.example.internal',
      proxyEnv: { http: false, https: true, noProxy: true },
      cloud: { imds: true, provider: 'aws', instanceType: 't4g.large', region: 'us-west-2', hasPublicIpv4: false },
      internet: { github: true },
      probedAt: '2026-10-21T00:00:00.000Z',
    })
    expect(r.tools).toMatchObject({
      git: 'git version 9.9.9', go: 'go version go1.99 linux/amd64', java: 'openjdk version "99"',
      node: null, npm: null, cargo: null, docker: null, rustc: null, uv: null,
    })
    expect(Object.keys(r.tools).sort()).toEqual(['bun', 'cargo', 'docker', 'gcc', 'gh', 'git', 'go', 'java', 'make', 'node', 'npm', 'pnpm', 'python3', 'rustc', 'uv', 'yarn'])
    expect(typeof r.uptimeSec).toBe('number')
  })

  it('never records a proxy value', async () => {
    const text = JSON.stringify(await make().facts({ network: false }))
    expect(text).not.toContain('s3cret')
    expect(text).not.toContain('proxy.example')
  })

  it('network:false skips IMDS and github', async () => {
    calls.length = 0
    const r = await make().facts({ network: false })
    expect(r.cloud).toBeNull()
    expect(r.internet).toBeNull()
    expect(calls).toEqual([])
  })

  it('no IMDS (it hangs or refuses) is imds:false; github down is false', async () => {
    const hang = await make({ http: fakeHttp(() => 'hang'), https: fakeHttp(() => 'error') }).facts({})
    expect(hang.cloud).toEqual({ imds: false })
    expect(hang.internet).toEqual({ github: false })
    const refused = await make({ http: fakeHttp(() => 'error') }).facts({})
    expect(refused.cloud).toEqual({ imds: false })
  })

  it('a probe that throws, and a whole budget that runs out, still answer', async () => {
    const r = await make({
      execFile: (() => { throw new Error('spawn EAGAIN') }) as unknown as HostFactsDeps['execFile'],
      os: { ...os, hostname: () => 'fallback-name' } as unknown as HostFactsDeps['os'],
    }).facts({ network: false })
    expect(r.fqdn).toBe('fallback-name')
    expect(r.diskFreeBytes).toBeNull()
    expect(r.tools.git).toBeNull()

    // Each probe may take ten minutes, and node hangs that long: only the 300 ms budget can answer.
    const tight = await make({ timeouts: { probeMs: 600_000, totalMs: 300 } }).facts({ network: false })
    expect(tight.tools.node).toBeNull()
    expect(tight.probedAt).toBe('2026-10-21T00:00:00.000Z')
  })
})

// 'host-caps-v1': what a host can do. The Mac probes run absolute paths
// (/usr/bin/xcode-select, xcodebuild, xcrun), so the darwin case answers them
// from a fake execFile; files come from a temp HOME.
describe('host.facts capabilities (host-caps-v1)', () => {
  const SECRET = 'tok-must-never-leave-the-host'
  // These check what the answer names, not the probe windows (the 'host.facts' tests above do
  // those): no tool on this PATH hangs, so every window may outlast the test, and a loaded machine
  // cannot cut the browser or MCP read short (it did, at 400 ms and a 3 s budget).
  const calm = path.join(tmp, 'calm-bin')
  fs.mkdirSync(calm, { recursive: true })
  const WIDE = { probeMs: 600_000, imdsMs: 600_000, totalMs: 600_000 }
  const caps = (over: Partial<HostFactsDeps> = {}) => make({ env: { PATH: calm }, timeouts: WIDE, ...over })

  function home(name: string): string {
    const h = path.join(tmp, name)
    fs.mkdirSync(path.join(h, '.claude', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(h, '.claude.json'), JSON.stringify({
      mcpServers: { 'mail-mcp': { command: 'mail', env: { TOKEN: SECRET } }, "notes-mcp": { type: 'http', headers: { Authorization: 'Bearer ' + SECRET } } },
      projects: { '/x': { mcpServers: { 'project-only': { command: 'p' } } } },
    }))
    const plugin = path.join(h, 'plugin-a')
    fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true })
    fs.writeFileSync(path.join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { 'docs-mcp': { command: 'b', env: { K: SECRET } } } }))
    fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'a', mcpServers: { 'second-mcp': { command: 's' } } }))
    const off = path.join(h, 'plugin-off')
    fs.mkdirSync(off)
    fs.writeFileSync(path.join(off, '.mcp.json'), JSON.stringify({ mcpServers: { 'disabled-mcp': { command: 'd' } } }))
    fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'PluginA@market': true, 'PluginOff@market': false } }))
    fs.writeFileSync(path.join(h, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'PluginA@market': [{ scope: 'user', installPath: plugin }], 'PluginOff@market': [{ scope: 'user', installPath: off }],
    } }))
    return h
  }

  const macExec = ((file: string, args: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    const reply = (out: string, code = 0) => setImmediate(() => cb(code ? Object.assign(new Error('exit'), { code }) : null, out, ''))
    if (file === '/usr/bin/xcode-select') return reply('/Applications/Xcode.app/Contents/Developer\n')
    if (file === '/usr/bin/xcodebuild') return reply('Xcode 26.1\nBuild version 17B55\n')
    if (file === '/usr/bin/xcrun' && args[0] === 'simctl') {
      return reply([
        '== Runtimes ==',
        'iOS 26.1 (26.1 - 23B80) - com.apple.CoreSimulator.SimRuntime.iOS-26-1',
        'watchOS 26.0 (26.0 - 23R353) - com.apple.CoreSimulator.SimRuntime.watchOS-26-0',
        'iOS 17.5 (17.5 - 21F79) - com.apple.CoreSimulator.SimRuntime.iOS-17-5 (unavailable, runtime path not found)',
      ].join('\n') + '\n')
    }
    if (file === 'sw_vers') return reply('26.1\n')
    return reply('', 1)
  }) as unknown as HostFactsDeps['execFile']

  it('a Mac with Xcode and the browser extension reports iOS, the browser and MCP names only', async () => {
    const h = home('mac')
    fs.mkdirSync(path.join(h, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'), { recursive: true })
    fs.writeFileSync(path.join(h, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', 'com.walnut.browser.json'), '{}')
    const r = await createHostFacts({
      fs, os, execFile: macExec, http: imds, https: fakeHttp(() => ({ status: 301, body: '' })),
      env: { PATH: calm }, home: h, platform: 'darwin', arch: 'arm64', timeouts: WIDE,
    }).facts({ network: false })
    expect(r.ios).toEqual({ xcode: 'Xcode 26.1', runtimes: ['iOS 26.1'] })
    expect(r.browsers).toContainEqual({ name: 'chrome', relay: true })
    expect(r.mcp).toEqual([
      { name: 'mail-mcp' }, { name: 'notes-mcp' },
      { name: 'docs-mcp', plugin: 'PluginA' }, { name: 'second-mcp', plugin: 'PluginA' },
    ])
    // Names only: no command, environment, header or token rides the answer.
    const text = JSON.stringify(r)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('disabled-mcp')
    expect(text).not.toContain('project-only')
  })

  // 2026-11-12: a smoke boot's daemon, run from the land queue with no app responsible for it,
  // probed 169.254.169.254 and macOS asked "Allow walnut-darwin-arm64 to find devices on local
  // networks?" for its stage path. A Mac never sends that request; github is still asked.
  it('a Mac never asks the link-local cloud metadata address, and reads as no cloud VM', async () => {
    calls.length = 0
    const r = await createHostFacts({
      fs, os, execFile: macExec, http: imds, https: fakeHttp(() => ({ status: 301, body: '' })),
      env: { PATH: calm }, home: home('mac-imds'), platform: 'darwin', arch: 'arm64', timeouts: WIDE,
    }).facts({})
    expect(r.cloud).toEqual({ imds: false })
    expect(r.internet).toEqual({ github: true })
    expect(calls.filter((c) => c.includes('169.254.169.254'))).toEqual([])
    expect(calls).toContain('HEAD github.com/')
  })

  it('servers offered to other hosts (local/host-mcp.json) come first, marked, with their one word; values stay home', async () => {
    const h = home('offered')
    fs.mkdirSync(path.join(h, '.open-walnut', 'local'), { recursive: true })
    fs.writeFileSync(path.join(h, '.open-walnut', 'local', 'host-mcp.json'), JSON.stringify({ mcpServers: {
      'wiki-search': { command: 'w', capability: 'wiki', env: { TOKEN: SECRET } },
      'mail-mcp': { command: 'm2', capability: 'Not A Word' },
    } }))
    const r = await caps({ home: h }).facts({ network: false })
    // mail-mcp is offered AND loaded by this host's own sessions: both stay listed.
    expect(r.mcp?.slice(0, 4)).toEqual([{ name: 'wiki-search', offered: true, capability: 'wiki' }, { name: 'mail-mcp', offered: true }, { name: 'mail-mcp' }, { name: 'notes-mcp' }])
    expect(JSON.stringify(r)).not.toContain(SECRET)
    // Only an offer file, no Claude config: still a list.
    const only = path.join(tmp, 'offer-only')
    fs.mkdirSync(path.join(only, '.open-walnut', 'local'), { recursive: true })
    fs.writeFileSync(path.join(only, '.open-walnut', 'local', 'host-mcp.json'), JSON.stringify({ mcpServers: { solo: { command: 's' } } }))
    expect((await caps({ home: only }).facts({ network: false })).mcp).toEqual([{ name: 'solo', offered: true }])
  })

  it('the command line tools alone are no iOS; Linux has none and never runs the Mac probes', async () => {
    const seen: string[] = []
    const clt = ((file: string, args: string[], o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
      seen.push(file)
      if (file === '/usr/bin/xcode-select') { setImmediate(() => cb(null, '/Library/Developer/CommandLineTools\n', '')); return }
      return (macExec as unknown as (...a: unknown[]) => void)(file, args, o, cb)
    }) as unknown as HostFactsDeps['execFile']
    const mac = await caps({ execFile: clt, platform: 'darwin', home: home('clt') }).facts({ network: false })
    expect(mac.ios).toBeNull()
    expect(seen).not.toContain('/usr/bin/xcodebuild')

    const linuxSeen: string[] = []
    const linuxExec = ((file: string, args: string[], o: Record<string, unknown>, cb: (...a: unknown[]) => void) => {
      linuxSeen.push(file)
      return (execFile as unknown as (...a: unknown[]) => void)(file, args, o, cb)
    }) as unknown as HostFactsDeps['execFile']
    const h = home('linux')
    fs.mkdirSync(path.join(h, '.config', 'google-chrome', 'NativeMessagingHosts'), { recursive: true })
    fs.writeFileSync(path.join(h, '.config', 'google-chrome', 'NativeMessagingHosts', 'com.walnut.browser.json'), '{}')
    const linux = await caps({ execFile: linuxExec, home: h }).facts({ network: false })
    expect(linux.ios).toBeNull()
    expect(linuxSeen.some((f) => f.startsWith('/usr/bin/xc'))).toBe(false)
    expect(linux.browsers).toEqual([{ name: 'chrome', relay: true }])
    expect(linux.mcp?.map((m) => m.name)).toContain('docs-mcp')
  })

  it('no Claude config is mcp:null; a broken or huge file is skipped, never thrown', async () => {
    const empty = path.join(tmp, 'no-claude')
    fs.mkdirSync(empty, { recursive: true })
    expect((await caps({ home: empty }).facts({ network: false })).mcp).toBeNull()
    const broken = path.join(tmp, 'broken-claude')
    fs.mkdirSync(path.join(broken, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(broken, '.claude.json'), '{not json')
    fs.writeFileSync(path.join(broken, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'Gone@m': true } }))
    const r = await caps({ home: broken }).facts({ network: false })
    expect(r.mcp).toEqual([])
    expect(r.browsers).toEqual([])
  })

  it('CLAUDE_CONFIG_DIR moves where the names are read', async () => {
    const h = home('cfgdir-home')
    const cfg = path.join(tmp, 'cfgdir')
    fs.mkdirSync(cfg, { recursive: true })
    fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { 'from-config-dir': {} } }))
    const r = await caps({ home: h, env: { PATH: calm, CLAUDE_CONFIG_DIR: cfg } }).facts({ network: false })
    expect(r.mcp).toEqual([{ name: 'from-config-dir' }])
  })
})

// host.load's own-thread share (2026-11-08: no session started on the Mac for an hour at a load
// near 98, mostly a music app and a security agent).
describe('host.load: our own share of the runnable threads', () => {
  // A tree with an agent CLI and its shell's child, a bun runner, a music app and an endpoint agent;
  // the second tree also has a compiler our CLI started between the samples.
  const tree1 = ['    1     0 /sbin/launchd', '  500     1 /Applications/Music.app/Contents/MacOS/music',
    '  600     1 /Users/x/.local/bin/claude', '  601   600 /bin/zsh', '  602   601 /usr/bin/python3',
    '  700     1 /Library/Application Support/Endpoint/agent', '  800     1 /Users/x/.bun/bin/bun'].join('\n')
  const tree2 = tree1 + '\n  650   601 /usr/bin/clang'
  // Runnable: 500 x3, 700 x1 (theirs); 602 x1, 800 x1 (a thread line), 650 x2 (ours).
  const axm = ['USER   PID   TT  %CPU STAT PRI STIME UTIME COMMAND',
    'x      500   ??   0.3 R    31T 0:00.10 0:00.05 /Applications/Music.app/Contents/MacOS/music',
    '       500        0.0 R    31T 0:00.01 0:00.01', '       500        0.0 R    31T 0:00.01 0:00.01',
    '       500        0.0 S    31T 0:00.01 0:00.01',
    'x      602 s001   9.0 R    31T 0:01.00 0:02.00 /usr/bin/python3',
    'root   700   ??   1.0 R    4T  0:00.00 0:00.00 /Library/Application Support/Endpoint/agent',
    'x      800   ??   0.0 S    4T  0:00.00 0:00.00 /Users/x/.bun/bin/bun', '       800        5.0 R    4T  0:00.00 0:00.00',
    'x      650   ??   9.0 R    31T 0:00.10 0:00.10 /usr/bin/clang', '       650        5.0 R    31T 0:00.00 0:00.00'].join('\n')
  // The second sample: the music app's threads asleep, so the mean is (4+4)/2 ours, (4+0)/2 theirs.
  const axmQuiet = axm.split('\n').filter((l) => !/^\S*\s+(500|700)\s/.test(l)).join('\n')
  /** `slowMs: 'never'`: ps never answers. */
  function psExec(trees: string[], samples: string[] = [axm, axm], slowMs: number | 'never' = 0) {
    return ((file: string, args: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
      const reply = (out: string, code = 0) => {
        const delay = file === '/bin/ps' ? slowMs : 0
        if (delay === 'never') return
        setTimeout(() => cb(code ? Object.assign(new Error('exit'), { code }) : null, out, ''), delay)
      }
      if (file === '/bin/ps' && args[0] === '-axM') return reply((samples.shift() ?? axm) + '\n')
      if (file === '/bin/ps') return reply((trees.shift() ?? tree2) + '\n')
      if (file === 'vm_stat') return reply('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\n')
      return reply('', 1)
    }) as unknown as HostFactsDeps['execFile']
  }
  it("counts an agent CLI's children, bun and a child started between the samples as ours", async () => {
    const r = await createHostFacts({
      fs, os, execFile: psExec([tree1, tree2]), http: {} as never, https: {} as never,
      env: {}, home: tmp, platform: 'darwin', arch: 'arm64', timeouts: { probeMs: 1500 },
    }).load()
    expect(r.ownThreads).toEqual({ ours: 4, others: 4 })
  })
  it('averages the two samples', async () => {
    const r = await createHostFacts({
      fs, os, execFile: psExec([tree1, tree2], [axm, axmQuiet]), http: {} as never, https: {} as never,
      env: {}, home: tmp, platform: 'darwin', arch: 'arm64', timeouts: { probeMs: 1500 },
    }).load()
    expect(r.ownThreads).toEqual({ ours: 4, others: 2 })
  })
  it("a ps too slow for the share's deadline leaves no share, and the rest of the answer stands", async () => {
    // ps never answers: only the share's deadline can let load() answer.
    const r = await createHostFacts({
      fs, os, execFile: psExec([tree1, tree2], [axm, axm], 'never'), http: {} as never, https: {} as never,
      env: {}, home: tmp, platform: 'darwin', arch: 'arm64', timeouts: { probeMs: 1000 },
    }).load()
    expect(r.ownThreads).toBeNull()
    expect(r.cpus).toBeGreaterThan(0)
  })
  it('Linux reports no share, and an unreadable ps none either', async () => {
    const linux = await createHostFacts({ fs, os, execFile: psExec([]), http: {} as never, https: {} as never, env: {}, home: tmp, platform: 'linux', arch: 'x64', timeouts: { probeMs: 500 } }).load()
    expect(linux.ownThreads).toBeNull()
    const broken = ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => setImmediate(() => cb(Object.assign(new Error('x'), { code: 1 }), '', ''))) as unknown as HostFactsDeps['execFile']
    const mac = await createHostFacts({ fs, os, execFile: broken, http: {} as never, https: {} as never, env: {}, home: tmp, platform: 'darwin', arch: 'arm64', timeouts: { probeMs: 500 } }).load()
    expect(mac.ownThreads).toBeNull()
  })
})

describe('host.load inodes', () => {
  const dfInodes = (out: string, code = 0) => ((file: string, args: string[], _o: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    const reply = (o: string, c = 0) => setImmediate(() => cb(c ? Object.assign(new Error('exit'), { code: c }) : null, o, ''))
    if (file === 'df' && args[0] === '-Pi') return reply(out, code)
    if (file === 'df') return reply('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/nvme0n1p1 100 40 2048 2% /\n')
    return reply('', 1)
  }) as unknown as HostFactsDeps['execFile']
  const loadOn = (platform: string, out: string, code = 0) => createHostFacts({
    fs, os, execFile: dfInodes(out, code), http: {} as never, https: {} as never,
    env: {}, home: tmp, platform, arch: 'x64', timeouts: { probeMs: 1000 },
  }).load()
  // 2026-12-07: a dev host with 275 GB free and 282 of 524,288,000 inodes free refused every new file.
  const FULL = 'Filesystem Inodes IUsed IFree IUse% Mounted on\n/dev/nvme0n1p1 524288000 524287718 282 100% /\n'

  it('a Linux host reports its free and total inodes beside its bytes', async () => {
    const r = await loadOn('linux', FULL)
    expect(r.inodesFree).toBe(282)
    expect(r.inodesTotal).toBe(524288000)
    expect(r.diskFreeBytes).toBe(2048 * 1024)
  })
  it('no count (a filesystem that reports 0 inodes, an error, macOS) is null, never zero free', async () => {
    const none = await loadOn('linux', 'Filesystem Inodes IUsed IFree IUse% Mounted on\nnfs:/vol 0 0 0 - /mnt\n')
    expect([none.inodesFree, none.inodesTotal]).toEqual([null, null])
    const bad = await loadOn('linux', '', 1)
    expect(bad.inodesFree).toBeNull()
    const mac = await loadOn('darwin', FULL)
    expect(mac.inodesFree).toBeNull()
  })
})

describe('a leader-switch rehearsal\'s B (WALNUT_REHEARSAL_OFFLINE=1) connects to nothing outside the host (run c7a0ba: its sandbox denied B\'s daemon *:443)', () => {
  const outward = (): { http: HostFactsDeps['http']; https: HostFactsDeps['https']; seen: string[] } => {
    const seen: string[] = []
    const rec = (scheme: string) => fakeHttp((o) => { seen.push(`${scheme} ${String(o.host ?? o.hostname)}`); return { status: 200, body: '' } })
    return { http: rec('http'), https: rec('https'), seen }
  }
  for (const platform of ['darwin', 'linux']) {
    it(`red: host.facts and host.endpoint make no request on ${platform}; the endpoint says it was not probed`, async () => {
      const o = outward()
      const f = make({ platform, http: o.http, https: o.https, env: { PATH: bin, WALNUT_REHEARSAL_OFFLINE: '1' } })
      const r = await f.facts({})
      expect(r.internet).toBeNull()
      const e = await f.endpoint({})
      expect(o.seen).toEqual([])
      expect(e).toMatchObject({ url: 'https://api.anthropic.com', reachable: true, notProbed: 'WALNUT_REHEARSAL_OFFLINE' })
    })
  }
  it('without it (every real user) both probe as before: github.com over HTTPS, the model endpoint', async () => {
    const o = outward()
    const f = make({ platform: 'darwin', http: o.http, https: o.https, env: { PATH: bin } })
    expect((await f.facts({})).internet).toEqual({ github: true })
    const e = await f.endpoint({})
    expect(e.notProbed).toBeUndefined()
    expect(o.seen).toEqual(expect.arrayContaining(['https github.com']))
    expect(o.seen.length).toBeGreaterThanOrEqual(2)
  })
})

// 'host-setup-v1': what the account's agent sessions are set up with, for a move to compare two hosts.
describe('host.facts {setup} (host-setup-v1)', () => {
  const SECRET = 'tok-must-never-leave-the-host'
  const WIDE = { probeMs: 600_000, imdsMs: 600_000, totalMs: 600_000 }
  const at = (h: string) => make({ env: { PATH: bin }, home: h, timeouts: WIDE, sha256: (t) => `sha-${t.length}` })

  it('names everything a session there has, and no value of any of it', async () => {
    const h = path.join(tmp, 'setup-home')
    const put = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(h, rel)), { recursive: true }); fs.writeFileSync(path.join(h, rel), text) }
    put('.claude.json', JSON.stringify({ mcpServers: { chat: { env: { TOKEN: SECRET } } }, projects: { '/w/marina': { mcpServers: { local: { command: SECRET } } } } }))
    put('.claude/settings.json', JSON.stringify({
      env: { MY_TOKEN: SECRET }, enabledPlugins: { 'a@m': true, 'b@m': false },
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `KEY=${SECRET}.py python3 ~/.claude/hooks/guard.py --token=${SECRET}.sh` }, { type: 'command', command: `curl -H ${SECRET} https://example.invalid` }] }] },
    }))
    put('.claude/CLAUDE.md', `rules ${SECRET}`)
    put('.claude/rules/tone.md', SECRET)
    put('.claude/skills/deploy/SKILL.md', SECRET)
    put('.claude/skills/not-a-skill/readme.md', '')
    put('.claude/agents/reviewer.md', SECRET)
    put('.claude/commands/ship.md', SECRET)
    put('.codex/config.toml', `[mcp_servers.jira]\ncommand = "x"\n[mcp_servers.jira.env]\nTOKEN = "${SECRET}"\n[mcp_servers."two words"]\n`)
    put('.config/gh/hosts.yml', SECRET)
    const r = await at(h).setup({ setup: true, cwd: '/w/marina/' })
    expect(r).toEqual({
      claude: {
        memory: { sha: `sha-${`rules ${SECRET}`.length}`, bytes: `rules ${SECRET}`.length }, rules: ['tone'],
        hooks: [{ event: 'PreToolUse', name: 'guard.py' }, { event: 'PreToolUse', name: 'command' }],
        plugins: ['a@m'], skills: ['deploy'], agents: ['reviewer'], commands: ['ship'], env: ['MY_TOKEN'], mcp: [{ name: 'chat' }], folderMcp: ['local'],
      },
      codex: { memory: null, mcp: ['jira', 'two words'] },
      logins: { gh: true, aws: false },
      tools: ['cargo', 'git', 'go', 'java', 'node', 'npm'],
    })
    expect(JSON.stringify(r)).not.toContain(SECRET)
  })

  it('a settings file that cannot be parsed leaves the part out: not known, never nothing', async () => {
    const h = path.join(tmp, 'broken-home')
    fs.mkdirSync(h)
    fs.writeFileSync(path.join(h, '.claude.json'), '{ half')
    const r = await at(h).setup({})
    expect(r.claude).toBeUndefined()
    expect(r.codex).toBeDefined()
  })

  it('an account with nothing set up answers empty lists, not an error', async () => {
    const h = path.join(tmp, 'bare-home')
    fs.mkdirSync(h)
    const r = await at(h).setup({})
    expect(r.claude).toMatchObject({ memory: null, hooks: [], mcp: [], skills: [], folderMcp: [] })
    expect(r.logins).toEqual({ gh: false, aws: false })
  })
})
