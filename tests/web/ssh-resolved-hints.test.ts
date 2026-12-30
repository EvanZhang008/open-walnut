/**
 * Add host's empty Port and User fields show what ssh resolves (web half of
 * src/core/hosts/ssh-resolve.ts), so the row never shows port 22 when ~/.ssh/config sets another port.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/api/hosts', () => ({ resolveSshName: async () => null }))
const { sshNameOf, sshResolvedHints } = await import('../../web/src/components/settings/sections/useSshResolved')

describe('the row shows it in the empty fields, never writes it', () => {
  const r = { name: 'box-one', hostname: '127.0.0.1', port: 2200, user: 'dev', fromConfig: true }
  it('values from the ssh config: Port placeholder 2200, User placeholder dev, one line saying where from', () => {
    expect(sshResolvedHints(r, { port: undefined, user: '' })).toEqual({
      portPlaceholder: '2200', userPlaceholder: 'dev', line: 'From ~/.ssh/config: dev@127.0.0.1, port 2200.',
    })
  })
  it('fields the person filled: no line; no answer: the plain default', () => {
    expect(sshResolvedHints(r, { port: 2222, user: 'alice' }).line).toBeUndefined()
    expect(sshResolvedHints(null, { port: undefined, user: '' })).toEqual({ portPlaceholder: '22' })
  })
  it('a found host resolves by its alias, a typed one by its hostname; a user@host:port is not a name', () => {
    expect(sshNameOf({ discovered: true, alias: 'box-one', hostname: '127.0.0.1' })).toBe('box-one')
    expect(sshNameOf({ discovered: false, alias: 'c', hostname: 'box-one' })).toBe('box-one')
    expect(sshNameOf({ discovered: false, alias: 'c', hostname: 'alice@box:2222' })).toBe('')
  })
})
