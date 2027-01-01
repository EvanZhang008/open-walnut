/** The cached-history line is one clean sentence (N2-22). */
import { describe, it, expect } from 'vitest'
import { staleBannerText } from '../../web/src/components/sessions/stale-banner-text'
import { POD_GONE_UNREAD, podAsleepUnread } from '../../src/core/pods/asleep-words'
import { HISTORY_STORAGE_SIGNED_OUT } from '../../src/core/history-remote/stored-history-words'

describe('staleBannerText', () => {
  it('does not say Reconnecting twice', () => {
    expect(staleBannerText('Reconnecting to Garden box')).toBe('Showing cached history. Reconnecting to Garden box…')
  })
  it('keeps one period after a reason that ends a sentence', () => {
    expect(staleBannerText("Can't reach Garden box right now.")).toBe("Showing cached history. Can't reach Garden box right now. Reconnecting…")
    expect(staleBannerText('Daemon unreachable\u2026 ')).toBe('Showing cached history. Daemon unreachable. Reconnecting…')
  })
  it('never says Reconnecting for a host whose link is up (it did not answer in time)', () => {
    expect(staleBannerText('Garden box did not answer in time')).toBe('Showing cached history. Garden box did not answer in time. Trying again…')
    expect(staleBannerText('Garden box is not answering')).toBe('Showing cached history. Garden box is not answering. Trying again…')
  })
  it('says the history storage is signed out, with nothing reconnecting', () => {
    expect(staleBannerText(HISTORY_STORAGE_SIGNED_OUT)).toBe(`Showing the last copy Walnut kept. ${HISTORY_STORAGE_SIGNED_OUT}`)
  })
  it('says of a pod that is asleep when its messages were read, with nothing reconnecting', () => {
    for (const reason of [podAsleepUnread(), podAsleepUnread('2030-05-01T08:00:00.000Z'), POD_GONE_UNREAD]) {
      expect(staleBannerText(reason)).toBe(reason)
      expect(reason).not.toMatch(/reconnect/i)
    }
    expect(podAsleepUnread('2030-05-01T08:00:00.000Z')).toMatch(/Shown as last read on \w+ \d+/)
    expect(podAsleepUnread('unknown')).not.toMatch(/Shown|Invalid/)
  })
  it('has no brackets and no doubled punctuation', () => {
    for (const r of ['Reconnecting to X.', 'Timed out.', '', 'X did not answer in time.']) {
      const t = staleBannerText(r)
      expect(t).not.toMatch(/[()]/)
      expect(t).not.toMatch(/\.\s+\./)
      expect(t.replace(/\.\.\./g, '')).not.toMatch(/\.\./)
    }
  })
})
