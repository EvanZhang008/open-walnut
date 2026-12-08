/**
 * The web's own stand-in titles leave a code or a password out (src/core/credential-text.ts):
 * a side thread's chip label and a question thread's title before its AI name. Invented values.
 */
import { describe, it, expect } from 'vitest'
import { deriveThreadTitle } from '@/stores/side-threads'
import { fallbackTitle } from '@/utils/thread-meta'

const CODE = '739204'
const PASSWORD = 'Qz7#vR2!mk'

describe('web stand-in titles', () => {
  it('a side thread chip never shows a code or a password', () => {
    const title = deriveThreadTitle(`${CODE}\nthe staging password is ${PASSWORD}`)
    expect(title).not.toContain(CODE)
    expect(title).not.toContain(PASSWORD)
    expect(title).toContain('staging password')
  })

  it('a question thread title skips a first line that is a code', () => {
    expect(fallbackTitle(undefined, `${CODE}\nwhy does sign-in fail`)).toBe('why does sign-in fail')
    expect(fallbackTitle(`password: ${PASSWORD}`, undefined)).not.toContain(PASSWORD)
  })
})

describe('web previews of a message', () => {
  const text = `${CODE}\nthe staging password is ${PASSWORD} for the dashboard`
  it('a card quote, an excerpt, a pin and a search window never show a value', async () => {
    const { snippetOf } = await import('@/utils/passage-comments')
    const { plainExcerpt } = await import('@/utils/review-sidebar')
    const { clipPinText } = await import('@/utils/thread-tree-rows')
    const { hitSnippet } = await import('@/utils/thread-search-window')
    const { quoteOf } = await import('@/components/org/thread-exchange')
    const outs = [
      snippetOf(text), plainExcerpt(text, 200), clipPinText(text), hitSnippet(text, 'dashboard') ?? '',
      // The card it is quoted on: his words are read against its asks (thread-card-text.tsx hisWords).
      quoteOf({ messages: [{ text }] } as never, { title: 'Garden shed', messages: [] } as never),
    ]
    for (const out of outs) {
      expect(out).not.toContain(CODE)
      expect(out).not.toContain(PASSWORD)
    }
    expect(hitSnippet(text, 'dashboard')).toContain('dashboard')
  })
})
