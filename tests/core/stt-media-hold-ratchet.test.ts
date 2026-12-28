/**
 * Every voice input that opens a microphone holds the music off (src/core/stt/media-hold.ts).
 *
 * The class: a place that starts dictation recording. The members are found in the
 * source, so a NEW way to dictate that forgets the hold fails here:
 *   - the web: every file under web/src that opens a capture for audio (openCapture({ audio ... }),
 *     web/src/utils/capture-open.ts, the one caller of getUserMedia; found by tests/web/capture-open-scan.ts);
 *   - the Mac app: every desktop/*.swift file that makes an AVAudioRecorder;
 *   - the server: every route file that calls startMicRecording().
 * Each must reach the media hold (acquireMediaHold / /api/stt/media-hold / mediaHold()).
 * A recorder that is NOT voice input (none today) goes in NOT_VOICE_INPUT with its reason.
 *
 * The hold's source also says what the microphone is for (src/core/stt/open-mics.ts): a voice
 * conversation in a window stands aside for every source but a voice conversation's own. So each
 * source a hold is asked under is named in SOURCES below, and a new one fails here until someone
 * says which of the two it is.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { captureCalls } from '../web/capture-open-scan'
import { VOICE_CONVERSATION_SOURCE } from '../../src/core/stt/open-mics.js'

const ROOT = path.resolve(__dirname, '../..')

/** Files that open a mic for something other than dictation, with why. */
const NOT_VOICE_INPUT: Record<string, string> = {}

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, ext, out)
    else if (ext.test(entry.name)) out.push(full)
  }
  return out
}

function members(dir: string, ext: RegExp, opens: RegExp): string[] {
  return walk(path.join(ROOT, dir), ext)
    .filter((file) => opens.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(ROOT, file))
}

const HOLDS = /acquireMediaHold\(|\/api\/stt\/media-hold|mediaHold\(\)\.hold\(/

describe('every voice input holds the music off', () => {
  const found = [
    ...new Set(captureCalls().filter((c) => c.fn === 'openCapture' && /^\{\s*audio\b/.test(c.firstArg)).map((c) => c.file)),
    ...members('desktop', /\.swift$/, /AVAudioRecorder\(/),
    ...members('src/web/routes', /\.ts$/, /startMicRecording\(\)/),
  ]

  it('finds the known members (the scan itself works)', () => {
    expect(found).toEqual(expect.arrayContaining([
      'web/src/hooks/useSpeechToText.ts',
      'desktop/GlobalDictation.swift',
      'src/web/routes/stt.ts',
    ]))
  })

  it.each(found)('%s holds the music while its mic is open', (file) => {
    if (NOT_VOICE_INPUT[file]) return
    expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).toMatch(HOLDS)
  })

  // A released id stays ended (late renews start nothing), so an id that is a constant
  // would hold the music only for the first recording (review of 2026-11-20).
  it.each(found)('%s never holds under a fixed id', (file) => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    expect(text).not.toMatch(/mediaHold\(\)\.hold\(\s*['"`][^'"`$]*['"`]/)
    expect(text).not.toMatch(/acquireMediaHold\([^)]*\bid\s*:/)
  })
})

/**
 * What each source's microphone is for. `dictation`: words for a box, which a voice conversation
 * open in a window must not also hear as said to it. `conversation`: the voice conversation's own.
 */
const SOURCES: Record<string, 'dictation' | 'conversation'> = {
  mic: 'dictation',
  camera: 'dictation',
  'mac-dictation': 'dictation',
  'server-mic': 'dictation',
  'voice-conversation': 'conversation',
}

/** Every source a media hold is asked under, by the three ways the code asks for one. */
function sourcesAsked(): Array<{ file: string; source: string }> {
  const asks: Array<[dir: string, ext: RegExp, ask: RegExp]> = [
    ['web/src', /\.tsx?$/, /acquireMediaHold\(\s*(['"`])([^'"`]*)\1/g],
    ['plugin-store', /\.tsx?$/, /acquireMediaHold\(\s*(['"`])([^'"`]*)\1/g],
    ['src', /\.ts$/, /mediaHold\(\)\.hold\([^,]+,\s*(['"`])([^'"`]*)\1/g],
    ['desktop', /\.swift$/, /"source":\s*(")([^"]*)"/g],
  ]
  const out: Array<{ file: string; source: string }> = []
  for (const [dir, ext, ask] of asks) {
    for (const file of walk(path.join(ROOT, dir), ext)) {
      const text = fs.readFileSync(file, 'utf8')
      if (dir === 'desktop' && !text.includes('/api/stt/media-hold')) continue
      for (const m of text.matchAll(ask)) out.push({ file: path.relative(ROOT, file), source: m[2] })
    }
  }
  return out
}

describe('every media hold says what its microphone is for', () => {
  const asked = sourcesAsked()

  it('finds the known sources (the scan itself works)', () => {
    expect([...new Set(asked.map((a) => a.source))].sort()).toEqual(Object.keys(SOURCES).sort())
  })

  it.each(asked)('$file asks under a source that is named: $source', ({ source }) => {
    expect(Object.keys(SOURCES)).toContain(source)
  })

  it('no hold is asked under a source made up at run time', () => {
    const made: string[] = []
    for (const dir of ['web/src', 'plugin-store']) {
      for (const file of walk(path.join(ROOT, dir), /\.tsx?$/)) {
        if (file.endsWith(path.join('api', 'media-hold.ts'))) continue
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/acquireMediaHold\(\s*([^'"`\s)][^)]*)\)/g)) made.push(`${path.relative(ROOT, file)}: ${m[1]}`)
      }
    }
    expect(made).toEqual([])
  })

  it("only a voice conversation's own microphone is left out of the dictations", () => {
    const left = Object.entries(SOURCES).filter(([, use]) => use === 'conversation').map(([source]) => source)
    expect(left).toEqual([VOICE_CONVERSATION_SOURCE])
    // The page's side of it: the conversation's microphone is the one opener that asks under that source.
    expect(asked.filter((a) => a.source === VOICE_CONVERSATION_SOURCE).map((a) => a.file)).toEqual(['web/src/voice/voice-mic.ts'])
  })
})
