/**
 * "Open in VS Code" for a session recorded on the leading machine's own row (leader/switch/own-host-row.ts): this machine's
 * folder, as for a `__local__` session: no `vscode-remote` ssh address, no link to the row. With the experiment off the row
 * is an ordinary host and the address is the ssh one, as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionRecord } from '../../src/core/types.js'
import { OWN_ROW_ON, asMachine } from '../helpers/own-row-machine.js'

const state = vi.hoisted(() => ({ config: {} as Record<string, unknown> }))
vi.mock('../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/config-manager.js')>()),
  getConfig: async () => state.config,
}))

import { buildSessionVscodeUri } from '../../src/core/session-vscode-uri.js'

const PROJ = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'walnut-own-row-vscode-'))
afterAll(() => fs.rmSync(PROJ, { recursive: true, force: true }))
const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid', user: 'alice' }, devbox: { hostname: 'dev.invalid', user: 'bob' } }
const session = (host: string): SessionRecord => ({ claudeSessionId: 's1', cwd: PROJ, host }) as unknown as SessionRecord
const remote = vi.fn(async () => ({ send: async () => ({ ok: true, resolvedPath: '/remote/proj', entries: [] }) }))

beforeEach(() => { remote.mockClear(); state.config = { hosts: HOSTS, ...OWN_ROW_ON } })

describe('Open in VS Code for a session on the own row', () => {
  it('opens this machine\'s folder: a local address, no ssh authority, no link made', async () => {
    const uri = await asMachine('machine-b', () => buildSessionVscodeUri(session('cloud-box'), { connectRemote: remote }))
    expect(uri.startsWith('vscode://file/')).toBe(true)
    expect(uri).not.toContain('ssh-remote')
    expect(remote).not.toHaveBeenCalled()
  })

  it('any other row, the row on the other machine, and the row with the experiment off keep the ssh address', async () => {
    const a = await asMachine('machine-b', () => buildSessionVscodeUri(session('devbox'), { connectRemote: remote }))
    const b = await asMachine('machine-a', () => buildSessionVscodeUri(session('cloud-box'), { connectRemote: remote }))
    state.config = { hosts: HOSTS, ...OWN_ROW_ON, experimental: { switchable_leader: false } }
    const c = await asMachine('machine-b', () => buildSessionVscodeUri(session('cloud-box'), { connectRemote: remote }))
    expect(a).toBe('vscode://vscode-remote/ssh-remote+bob@dev.invalid/remote/proj')
    expect(b).toBe('vscode://vscode-remote/ssh-remote+alice@cloud-box.invalid/remote/proj')
    expect(c).toBe(b)
    expect(remote).toHaveBeenCalledTimes(3)
  })
})
