/**
 * What the solo send ledger says to the person about a send with no known outcome (local-sends-notices.ts): the plugin, the
 * machine and where to check, never an op id.
 */
import { describe, expect, it } from 'vitest'
import { unknownSendWords, isMailPlugin } from '../../../../src/core/leader/switch/local-sends-notices.js'

describe('unknownSendWords', () => {
  it('Mail: the machine it sent from and the Sent folder of the account, with no op id', async () => {
    const w = await unknownSendWords({ id: 'mail:draft-77:3', host: 'home-pc' })
    expect(w.title).toBe('Mail may not have sent a message from home-pc')
    expect(w.body).toMatch(/Mail on home-pc was sending a message/)
    expect(w.body).toMatch(/Sent folder of the mail account/)
    expect(`${w.title} ${w.body}`).not.toMatch(/draft-77|mail:|plugin-backend/)
  })

  it('another plugin: its name, the machine, and the service to check, with no op id', async () => {
    const w = await unknownSendWords({ id: 'plugin-backend:acme-tracker:create:t9', plugin: 'acme-tracker', host: 'home-pc' })
    expect(w.title).toBe('acme-tracker may not have finished a change from home-pc')
    expect(w.body).toMatch(/Check the service itself/)
    expect(`${w.title} ${w.body}`).not.toMatch(/create:t9|plugin-backend/)
  })

  it('no machine known says another machine; Mail and its IMAP plugin tell the person themselves', async () => {
    expect((await unknownSendWords({ id: 'mail:x:1' })).title).toBe('Mail may not have sent a message from another machine')
    expect(isMailPlugin('mail')).toBe(true)
    expect(isMailPlugin('mail-imap')).toBe(true)
    expect(isMailPlugin('calendar')).toBe(false)
  })

  it('a send this Walnut made itself names this machine', async () => {
    expect((await unknownSendWords({ id: 'plugin-backend:acme:k', plugin: 'acme', host: '__local__' })).title).toBe('acme may not have finished a change from this machine')
  })
})
