/**
 * What voice mode reads aloud is the session's own, its first sentence too.
 *
 * Until 2026-12-28 a small model that saw one message and none of the conversation wrote a sentence to say while the
 * session started. It was fast and often wrong, since only the session can tell what its next step is. That model call is
 * gone: the voice-reply hint asks the session for its first words at once, and a message that comes in the middle of a
 * step is answered by the session's own side question (voice-aside.ts: the same model over the same conversation), which
 * is what this file lets through.
 *
 * The class this guards: any other model that writes words for voice mode to say. It fails when a server file of voice
 * mode, or a file one of them loads, calls a model itself, and when the page's voice code gets words from a new place.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveImport, ROOT, stripComments, valueImports } from '../../helpers/daemon-import-graph'

/** The modules through which Walnut asks a model for text: the model layer, the small and fast calls, a CLI started for one answer. */
const ASKS_A_MODEL = /^src\/(?:model\/(?:model|micro-agent|refusal-fallback|providers\/(?!secret|defaults|model-catalog)[^/]+)|core\/(?:cheap-model|fast-model-call|ai\/[^/]+)|providers\/micro-claude[^/]*)\.ts$/

/** What a voice file loads that reaches a model for its own work, and why no word voice mode says comes from that. */
const NOT_WORDS: Record<string, string> = {
  'src/providers/claude-code-session.ts': 'the session itself: the side question of voice-aside.ts goes to the conversation he is talking to',
}

const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')
const filesIn = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && /\.tsx?$/.test(e.name)).map((e) => relative(ROOT, join(e.parentPath, e.name)))
const loads = (file: string): string[] => valueImports(stripComments(read(file)), file)
  .filter((spec) => spec.startsWith('.')).flatMap((spec) => resolveImport(file, spec) ?? [])

/** The server side of voice mode (not of what the person said, src/core/stt): found by name and by the addresses a file answers, so a new one is in it by itself. */
const voiceFiles = filesIn('src').filter((file) => !file.startsWith('src/core/stt/') && (file.startsWith('src/core/tts/') || /\/voice[^/]*\.ts$/.test(file)
  || (file.startsWith('src/web/') && /[Rr]outer\.(?:get|post|put)\(\s*['"`][^'"`]*\/voice\//.test(read(file)))))

describe('the first words voice mode says are the session\'s own', () => {
  it('knows the server files of voice mode', () => {
    expect(voiceFiles).toEqual(expect.arrayContaining(['src/web/routes/voice-v1.ts', 'src/core/sessions/voice-aside.ts', 'src/core/sessions/voice-reply.ts', 'src/core/tts/index.ts']))
  })

  it('no server file of voice mode, nor a file it loads, asks a model for words', () => {
    const asks = voiceFiles.flatMap((file) => [
      ...loads(file).filter((dep) => ASKS_A_MODEL.test(dep)).map((dep) => `${file} -> ${dep}`),
      ...loads(file).filter((dep) => !NOT_WORDS[dep] && !ASKS_A_MODEL.test(dep)).flatMap((dep) => loads(dep).filter((next) => ASKS_A_MODEL.test(next)).map((next) => `${file} -> ${dep} -> ${next}`)),
    ])
    expect([...new Set(asks)], 'only the session knows what it is about to do: have it say these words itself (voice-reply.ts, voice-aside.ts)').toEqual([])
  })

  it('the answer beside a running step is asked of the session itself', () => {
    expect(loads('src/core/sessions/voice-aside.ts')).toContain('src/providers/claude-code-session.ts')
  })

  it('the page\'s voice code hears of words from these places only', () => {
    /** Where each comes from. A new one says so here, and is never a model that did not have the conversation. */
    const from: Record<string, string> = {
      'web/src/api/voice.ts': 'the server files above, and the reading of the session\'s own reply',
      'web/src/api/stt.ts': 'what the person said, as text',
      'web/src/api/sessions.ts': 'the session\'s own history',
      'web/src/api/ws.ts': 'the session\'s own stream',
      'web/src/api/media-hold.ts': 'no words: who holds the microphone',
      'web/src/api/upload-retry.ts': 'no words: whether a kept recording may be sent again',
      'web/src/api/reply-language.ts': 'no words: the script a reply is held for',
    }
    const page = [...filesIn('web/src/voice'), 'web/src/hooks/useVoiceConversation.ts']
    const places = page.flatMap((file) => valueImports(stripComments(read(file)), file)
      .flatMap((spec) => resolveImport(spec.startsWith('@/') ? 'web/src/x.ts' : file, spec.replace(/^@\//, './')) ?? [])
      .filter((dep) => dep.startsWith('web/src/api/')))
    expect([...new Set(places)].filter((file) => !from[file]), 'say where its words come from: a model that did not have the conversation is no such place').toEqual([])
    expect(places).toContain('web/src/api/voice.ts')
    const asked = [...read('web/src/api/voice.ts').matchAll(/['"`](\/api\/[^'"`?]*)/g)].map((m) => m[1]!)
    expect(asked.length).toBeGreaterThan(3)
    expect(asked.filter((url) => !/^\/api\/v1\/(?:voice|sessions\/\$\{[^}]*\}+\)?\}?\/voice)\//.test(url)), 'a new address: its words are the session\'s own, or voice mode does not say them').toEqual([])
  })
})
