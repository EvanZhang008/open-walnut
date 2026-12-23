import { describe, it, expect } from 'vitest'
import { SSH_CERT_EXPIRY, sshCertExpiredTurn } from '../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js'

const expiresAt = Date.UTC(2026, 10, 17, 18, 36)
describe('certificate letters distinguish credential owner from login targets', () => {
  it.each(['en', 'zh'] as const)('the %s warning, expired letter and thread state where renewal runs', lang => {
    for (const expired of [false, true]) {
      const letter = SSH_CERT_EXPIRY.render(lang, { hosts: ['Cloud workstation'], owner: 'your Mac', expiresAt,
        now: expiresAt - 3_600_000, hint: 'run acmelogin on the Mac', expired })
      const owner = lang === 'zh' ? '\u4f60\u7684 Mac' : 'your Mac'
      expect(letter.subject).toContain(owner)
      expect(letter.markdown).toContain(`**${owner}**`)
      expect(letter.markdown).toContain('`acmelogin`')
      // What it signs in to is named as that, never as the place to run the step.
      expect(letter.markdown).toContain(lang === 'zh' ? '\u7528\u6765\u767b\u5f55 **Cloud workstation**' : 'signs in to **Cloud workstation**')
      expect(letter.subject).not.toContain('Cloud workstation')
    }
    const turn = sshCertExpiredTurn(lang, { hosts: ['Cloud workstation'], owner: 'your Mac', expiresAt, hint: 'run acmelogin on the Mac' })
    expect(turn).toContain(lang === 'zh' ? '\u5728\u4f60\u7684 Mac \u4e0a\u8fd0\u884c acmelogin' : 'run acmelogin on your Mac')
  })
  it('without a configured command, it names the correct machine without inventing a command', () => {
    const letter = SSH_CERT_EXPIRY.render('en', { hosts: ['Cloud workstation'], owner: 'your Mac', expiresAt, now: expiresAt - 3_600_000 })
    expect(letter.markdown).toContain('**your Mac**: renew its SSH login credentials')
    expect(letter.markdown).not.toContain('acmelogin')
  })
})
