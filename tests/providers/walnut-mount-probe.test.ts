/**
 * The Walnut MCP server is started once beside the session before the session is asked to restart it
 * (walnut-mount-probe.ts): Claude Code reads nothing while a server that hangs starts.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { answersInitialize, mountProbeScript } from '../../src/providers/walnut-mount-probe.js'
import { hostWalnutMcpServer } from '../../src/core/sessions/walnut-mcp-mount.js'

let dir: string
/** A host server at the daemon dir's `bin/walnut`, which answers with what it was given. */
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mount probe's "))
  fs.mkdirSync(path.join(dir, 'bin'))
  fs.writeFileSync(path.join(dir, 'agent-gateway.sock'), '')
  fs.writeFileSync(path.join(dir, 'bin', 'walnut'), `#!/bin/sh
read -r line
echo starting >&2
[ -n "$MUTE" ] && exit 1
case "$line" in *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":1,"result":{"args":"%s","sid":"%s","socket":"%s","role":"%s"}}\\nmore\\n' "$*" "$WALNUT_SESSION_ID" "$WALNUT_AGENT_SOCKET" "$ROLE";; esac
`, { mode: 0o755 })
})
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const run = (env?: Record<string, string>) => spawnSync('sh', ['-s'], { input: mountProbeScript({ ...hostWalnutMcpServer(), ...(env ? { env } : {}) }, dir, 's-rake'), encoding: 'utf-8', env: { PATH: process.env.PATH } }).stdout

describe('the Walnut server started beside a session', () => {
  it('is the session\'s own command with its socket, id and environment, and its first line is the answer', () => {
    const out = run({ ROLE: 'a "b" $c' })
    expect(out.split('\n').filter(Boolean)).toHaveLength(2)
    expect(out).toContain(`"args":"mcp-server","sid":"s-rake","socket":"${dir}/agent-gateway.sock","role":"a "b" $c"`)
    expect(answersInitialize(run())).toBe(true)
  })

  it('one that ends without an answer, prints something else or answers an error does not start', () => {
    expect(answersInitialize(run({ MUTE: '1' }))).toBe(false)
    for (const out of ['', 'walnut: no such command\n', '{"jsonrpc":"2.0","id":1,"error":{"code":-32603}}\n', '{"id":2,"result":{}}\n', 'null\n']) expect(answersInitialize(`walnut-start-check\n${out}`), out).toBe(false)
  })

  it('a dir without the daemon\'s socket (a demo keeps it elsewhere) says nothing of the server', () => {
    const out = spawnSync('sh', ['-s'], { input: mountProbeScript(hostWalnutMcpServer(), path.join(dir, 'elsewhere'), 's-rake'), encoding: 'utf-8' }).stdout
    expect(answersInitialize(out)).toBe(null)
  })

  it('a shell that printed or ended before the server was started says nothing of the server', () => {
    for (const out of ['', 'welcome\n']) expect(answersInitialize(out), out).toBe(null)
    expect(answersInitialize('welcome\nwalnut-start-check\n{"jsonrpc":"2.0","id":1,"result":{}}\n')).toBe(true)
  })
})
