import { describe, it, expect } from 'vitest'
import { credentialAskOf, normalizeCredentialAsk, sameCredentialAsk, findCredentialLetter, storedCredentialAskOf, credentialFoldAddsTurn, credentialAfterFold, CREDENTIAL_KINDS } from '../../src/core/human-inbox/credential-ask.js'
import type { LetterRecord } from '../../src/core/human-inbox/types.js'

const context = { names: [], canonical: async (host: string) => host === 'legacybox' ? 'cloudbox' : host === 'local' ? '__local__' : host }
const letter = (credentialAsk: LetterRecord['credentialAsk'], over: Partial<LetterRecord> = {}) => ({
  id: 'lt-example-000001', createdAt: Date.now(), archived: false, credentialAsk, ...over,
} as LetterRecord)

describe('credential owner is not its login target', () => {
  it('a letter without the field names no machine, whatever its words', async () => {
    expect(await credentialAskOf({}, context)).toBeUndefined()
    expect(await storedCredentialAskOf(letter(undefined, { subject: 'Please run acmelogin on the Mac' }), context)).toBeUndefined()
  })
  it('explicit scope keeps its kind, and rejects malformed data', async () => {
    const cert = { host: 'legacybox', kind: 'ssh-certificate', expiresAt: 1000 } as const
    expect(await credentialAskOf({ credential_ask: cert }, context)).toEqual({ ...cert, host: 'cloudbox' })
    expect(normalizeCredentialAsk({ ...cert, folded: [{ kind: 'login-cookie', expiresAt: 5 }, { kind: 'nonsense' }, { kind: 'ssh-certificate' }, 'login'] })).toEqual({ ...cert, folded: [{ kind: 'login-cookie', expiresAt: 5 }] })
    expect(normalizeCredentialAsk({ host: '', kind: 'login' })).toBeUndefined()
    expect(normalizeCredentialAsk({ host: 'cloudbox', kind: 'login', expiresAt: NaN })).toBeUndefined()
  })
  it('legacy core expiry letters identify the local owner even though the subject only names a target alias', async () => {
    expect(await storedCredentialAskOf(letter(undefined, { subject: 'Legacybox certificate expired', createdByOp: 'ssh-cert-expiry:1000' }), context))
      .toEqual({ host: '__local__', kind: 'ssh-certificate', expiresAt: 1000 });
  })

  it('all senders share one active credential ask; after the user archived or answered it, a known new expiry is a new episode', () => {
    const ask = { host: 'cloudbox', kind: 'ssh-certificate', expiresAt: 1000 } as const
    expect(findCredentialLetter(ask, [letter(ask)])?.id).toBe('lt-example-000001')
    expect(findCredentialLetter({ ...ask, host: '__local__' }, [letter(ask)])).toBeUndefined()
    // Another part of the same machine's sign-in is the same ask while the letter is open.
    expect(findCredentialLetter({ ...ask, kind: 'login-cookie', expiresAt: 3000 }, [letter(ask)])?.id).toBe('lt-example-000001')
    expect(findCredentialLetter({ ...ask, kind: 'login-cookie' }, [letter(ask, { archived: true })])).toBeUndefined()
    // A letter still before the user takes a later expiry too (it was never acted on), from any sender.
    expect(findCredentialLetter({ ...ask, expiresAt: 2000 }, [letter(ask)])?.id).toBe('lt-example-000001')
    expect(findCredentialLetter({ ...ask, expiresAt: 2000 }, [letter(ask, { archived: true })])).toBeUndefined()
    expect(findCredentialLetter({ ...ask, expiresAt: 2000 }, [letter(ask, { answered: { actionId: 'renewed', label: 'Renewed', at: 1 } } as Partial<LetterRecord>)])).toBeUndefined()
    expect(findCredentialLetter(ask, [letter(ask, { archived: true })])?.id).toBe('lt-example-000001')
    expect(findCredentialLetter({ host: 'cloudbox', kind: 'ssh-certificate' }, [letter(ask, { archived: true })])).toBeUndefined()
  })
})

describe('one machine is signed in once: every pair of credential kinds on one machine is one ask (guard)', () => {
  // Enumerated from CREDENTIAL_KINDS, so a new kind is covered by itself.
  for (const a of CREDENTIAL_KINDS) for (const b of CREDENTIAL_KINDS) {
    it(`${a} then ${b}`, () => {
      const first = { host: 'cloudbox', kind: a, expiresAt: 1000 } as const
      const asked = { host: 'cloudbox', kind: b, expiresAt: a === b ? 1000 : 5000 } as const
      expect(sameCredentialAsk(asked, first)).toBe(true)
      expect(sameCredentialAsk({ ...asked, host: '__local__' }, first)).toBe(false)
      // Another kind adds its words once; the same kind and expiry adds nothing.
      expect(credentialFoldAddsTurn(asked, first)).toBe(a !== b)
      const after = credentialAfterFold(asked, first)
      expect(after.kind).toBe(a)
      expect(credentialFoldAddsTurn(asked, after)).toBe(false)
      // A later episode of that other kind (a new known expiry) is told again, once.
      if (a !== b) {
        const next = { ...asked, expiresAt: 9000 }
        expect(credentialFoldAddsTurn(next, after)).toBe(true)
        expect(credentialFoldAddsTurn(next, credentialAfterFold(next, after))).toBe(false)
      }
    })
  }
})
