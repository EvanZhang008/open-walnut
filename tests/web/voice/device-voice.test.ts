/**
 * The device's own voice (web/src/voice/device-voice.ts) is one made on this device. A browser also
 * lists voices a service makes (`localService` false), and speaks an utterance with no voice set by
 * its default, which may be one: either would send the words of an answer out of the machine.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deviceUtterance, pickVoice } from '../../../web/src/voice/device-voice'

const v = (name: string, lang: string, localService: boolean) => ({ name, lang, localService }) as SpeechSynthesisVoice

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function speech(voices: () => SpeechSynthesisVoice[]) {
  const heard: Record<string, () => void> = {}
  vi.stubGlobal('speechSynthesis', { getVoices: voices, addEventListener: (k: string, f: () => void) => { heard[k] = f }, removeEventListener: () => {} })
  vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; voice = null; constructor(readonly text: string) {} })
  return heard
}

describe('the device voice', () => {
  it('is never a networked one, however well it fits', () => {
    const online = [v('Google Premium', 'zh-CN', false), v('Online (Natural) Enhanced', 'en-US', false)]
    expect(pickVoice(online, 'zh-CN')).toBeNull()
    expect(pickVoice([...online, v('Plain', 'zh_TW', true)], 'zh-CN')?.name).toBe('Plain')
    // A browser that does not say is not taken at its word.
    expect(pickVoice([{ name: 'x', lang: 'en-US' } as SpeechSynthesisVoice], 'en-US')).toBeNull()
    expect(pickVoice([v('A', 'en-GB', true), v('B', 'en-US', true), v('C (Premium)', 'en-AU', true)], 'en-US')?.name).toBe('C (Premium)')
  })

  it('no local voice for the language: no utterance at all, so the browser cannot pick one', async () => {
    speech(() => [v('Google', 'fr-FR', false), v('Local', 'en-US', true)])
    expect(await deviceUtterance('Bonjour.', 'fr-FR')).toBeNull()
    expect((await deviceUtterance('Hello.', 'en-US'))?.voice?.name).toBe('Local')
  })

  it('voices listed a moment later are waited for, and none in time is none', async () => {
    vi.useFakeTimers()
    let listed: SpeechSynthesisVoice[] = []
    const heard = speech(() => listed)
    const soon = deviceUtterance('Hello.', 'en-US')
    listed = [v('Local', 'en-US', true)]
    heard.voiceschanged!()
    expect((await soon)?.voice?.name).toBe('Local')
    listed = []
    const never = deviceUtterance('Hello.', 'en-US')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await never).toBeNull()
  })

  it('one door: no other file of the web app makes an utterance', () => {
    const root = path.resolve(__dirname, '../../..')
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist') continue
        const file = path.join(dir, e.name)
        if (e.isDirectory()) walk(file)
        else if (/\.(tsx?|jsx?|html)$/.test(e.name) && /new\s+(window\.|globalThis\.)?SpeechSynthesisUtterance|speechSynthesis\.getVoices/.test(fs.readFileSync(file, 'utf8'))) found.push(path.relative(root, file))
      }
    }
    for (const dir of ['web/src', 'desktop', 'plugin-store']) if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir))
    expect(found).toEqual(['web/src/voice/device-voice.ts'])
  })
})
