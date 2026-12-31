/**
 * A page made no AudioContext: what a spec ends on when it may run in WebKit on a person's Mac.
 *
 * In macOS WebKit an AudioContext cannot be made without an output device, so making one opens
 * the machine's speakers, which a test must never do. So under automation the page silencer
 * (src/lib/automation-silence.ts) refuses every AudioContext in WebKit, except for a user agent
 * that carries the voice-test mark (webkit-recorder.ts), which gets a real one for its synthetic
 * microphone. A spec with that mark therefore opens the audio output of the Mac it runs on, once
 * for each take it records.
 *
 * A spec that goes to a Mac therefore pins a user agent without the mark, and each of its tests
 * ends here: every AudioContext the page asked for was refused, so none was made. The count is
 * the silencer's own (`__walnutAudio`), read in every frame of the page. In Chromium the silencer
 * makes a context with no output device instead of refusing it, so there the same line says the
 * page asked for none at all.
 */
import { expect, test, type Page } from '@playwright/test'

export interface AudioTried { contexts: number; blocked: number }

/** What the page's frames asked the engine for: AudioContexts in all, and how many of them the silencer refused. */
export async function audioTried(page: Page): Promise<AudioTried | null> {
  let sum: AudioTried | null = null
  for (const frame of page.frames()) {
    const one = await frame.evaluate(() => {
      const tried = (window as unknown as { __walnutAudio?: { contexts: number; blocked: number } }).__walnutAudio
      return tried ? { contexts: tried.contexts, blocked: tried.blocked } : null
    }).catch(() => null)
    if (one) sum = { contexts: (sum?.contexts ?? 0) + one.contexts, blocked: (sum?.blocked ?? 0) + one.blocked }
  }
  return sum
}

/** The end of a test that may run on a person's Mac: no AudioContext was made on its page. Prints what was read first. */
export async function expectNoAudioContext(page: Page, what: string): Promise<void> {
  const tried = await audioTried(page)
  const line = `[audio] ${what}: AudioContexts asked for ${tried?.contexts ?? 'not read'}, refused ${tried?.blocked ?? 'not read'}`
  test.info().annotations.push({ type: 'audio-contexts', description: line })
  console.log(line)
  expect(tried, 'the page silencer is on this page, so its count can be read').not.toBeNull()
  expect(tried!.contexts - tried!.blocked, 'AudioContexts made on this page (asked for, less the ones refused)').toBe(0)
}

/**
 * The mechanism itself, in the engine the file runs in: under this user agent the silencer refuses
 * an AudioContext. It asks for one only after reading that the constructor is the silencer's and
 * that the agent carries no voice-test mark, so the try itself can never make a real one.
 */
export function registerSilencerRefusesAudioContext(): void {
  test('under this user agent the page silencer refuses an AudioContext', async ({ page }) => {
    await page.goto('/')
    const read = await page.evaluate(() => {
      const w = window as unknown as {
        __walnutAudio?: { contexts: number; blocked: number }
        AudioContext?: { __walnutSilent?: boolean; prototype?: { setSinkId?: unknown } }
        webkitAudioContext?: { __walnutSilent?: boolean }
      }
      const Ctx = w.AudioContext ?? w.webkitAudioContext
      // The silencer's own conditions (src/lib/automation-silence.ts), read the way it reads them.
      const safe =!!w.__walnutAudio && !!Ctx && Ctx.__walnutSilent === true && navigator.webdriver === true
        && !/ WalnutVoiceTest$/.test(navigator.userAgent) && typeof w.AudioContext?.prototype?.setSinkId !== 'function'
      const before = w.__walnutAudio ? { ...w.__walnutAudio } : null
      let thrown: string | null = null
      // Only where the lines above say the try will be refused before the engine is asked.
      if (safe) { try { new (Ctx as unknown as new () => unknown)() } catch (e) { thrown = (e as { name?: string }).name ?? String(e) } }
      return { safe, before, after: w.__walnutAudio ? { ...w.__walnutAudio } : null, thrown, markInAgent: / WalnutVoiceTest$/.test(navigator.userAgent) }
    })
    console.log(`[audio] the silencer under this agent: ${JSON.stringify(read)}`)
    expect(read.markInAgent, 'this file\'s user agent carries no voice-test mark').toBe(false)
    expect(read.safe, 'the silencer\'s constructor is in place and this engine has no context without a device').toBe(true)
    expect(read.thrown, 'asking for an AudioContext is refused').toBe('NotSupportedError')
    expect(read.after!.contexts - read.before!.contexts, 'one was asked for').toBe(1)
    expect(read.after!.blocked - read.before!.blocked, 'and that one was refused').toBe(1)
  })
}
