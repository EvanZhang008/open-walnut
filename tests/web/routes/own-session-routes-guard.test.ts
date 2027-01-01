/**
 * Every phone route about one session (`/sessions/:id…`) that can relay to the primary asks whose
 * session it is (relaysToPrimary, src/web/routes/v1-control-relay.ts), never "is this the companion":
 * a session the companion runs itself is not the primary's, and a relayed call about it answers 404
 * (2026-12-30: 30 routes did, so a session started on the companion could not be read on the phone).
 * The routes are read from the source, so a new one is held to it too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PRIMARY_READS } from '../../../src/web/routes/v1-control-relay.js'

const ROUTES = path.resolve(import.meta.dirname, '../../../src/web/routes')
const HANDLER = /^\w+Router\.(get|post|put|patch|delete)\(\s*'(\/sessions\/:id[^']*)'/gm
const BOX_CHECK = /\bCLOUD_MODE\b|\b(?:isCompanion|isFollower|isHostReplica|runsSessions|placement|followerKind)\(\)/

/** Routes that may ask what box this is, and why no session of the companion's own is lost by it. */
const ALLOWED: Record<string, string> = {
  'api-v1.ts get /sessions/:id/transcript': 'only to keep the export of transcripts on the primary; the read itself asks relaysToPrimary',
  'voice-v1.ts post /sessions/:id/voice/cut': 'relays nothing: a replica notes a cut for a session it has no record of',
  'voice-v1.ts post /sessions/:id/voice/aside': 'relays nothing: a session no host operates is answered on this box',
}

/** Files that relay to the primary from a shared function, where the handlers above show nothing. */
const RELAY_FILES: Record<string, string> = {
  'session-saved-v1.ts': 'saved messages live in the primary\'s store alone, whoever runs the session',
}
const RELAYS = /\b(?:relayControlAction|driveControlRelay|tryControlRelay|callPrimaryControl)\(/

function handlers(): Array<{ name: string; code: string }> {
  const out: Array<{ name: string; code: string }> = []
  for (const file of fs.readdirSync(ROUTES).filter((f) => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(ROUTES, file), 'utf8')
    for (const m of src.matchAll(HANDLER)) {
      const end = src.slice(m.index).search(/\n\}\)|\n\S.*\)\n/)
      const code = src.slice(m.index, end === -1 ? undefined : m.index + end).replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
      out.push({ name: `${file} ${m[1]} ${m[2]}`, code })
    }
  }
  return out
}

describe('a route about one session asks whose session it is', () => {
  const all = handlers()

  it('finds the routes', () => {
    expect(all.length).toBeGreaterThan(35)
    expect(all.map((h) => h.name)).toContain('session-lifecycle-v1.ts get /sessions/:id/history')
  })

  it('none asks what box this is instead', () => {
    expect(all.filter((h) => BOX_CHECK.test(h.code) && !ALLOWED[h.name]).map((h) => h.name)).toEqual([])
  })

  it('a file that relays calls about one session asks it somewhere', () => {
    const files = [...new Set(all.map((h) => h.name.split(' ')[0]!))]
      .filter((f) => { const src = fs.readFileSync(path.join(ROUTES, f), 'utf8'); return RELAYS.test(src) && !/\brelaysToPrimary\(/.test(src) })
    expect(files).toEqual(Object.keys(RELAY_FILES))
  })

  it('a handler that relays asks it itself', () => {
    expect(all.filter((h) => RELAYS.test(h.code) && !/\brelaysToPrimary\(/.test(h.code)).map((h) => h.name)).toEqual([])
  })

  // A read asked of a sleeping Mac otherwise waits out its whole deadline (leader/mac-heard.ts readUnlessMacSleeps).
  it('what a GET relays is known as a read, and what the others relay is not', () => {
    const asked = (reads: boolean) => all.filter((h) => h.name.includes(' get ') === reads).flatMap((h) =>
      [...h.code.matchAll(/\b(?:relayControlAction|driveControlRelay|tryControlRelay|callPrimaryControl)\((?:res,\s*)?'([^']+)'/g)].map((m) => m[1]!))
    expect(asked(true).length).toBeGreaterThan(10)
    expect(asked(true).filter((a) => !PRIMARY_READS.has(a as never))).toEqual([])
    expect(asked(false).length).toBeGreaterThan(10)
    expect(asked(false).filter((a) => PRIMARY_READS.has(a as never))).toEqual([])
  })

  it('each exception is still one', () => {
    expect(Object.keys(ALLOWED).filter((n) => !all.some((h) => h.name === n && BOX_CHECK.test(h.code)))).toEqual([])
  })
})
