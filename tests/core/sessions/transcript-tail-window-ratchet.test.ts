/**
 * Every reader that builds the phone's transcript from a session's stream file goes through the
 * growing tail read (src/core/sessions/transcript-tail-window.ts), never a fixed tail.
 *
 * 2026-12-11: the companion read a 355 MB session's file as one 512 KB tail, 12 rows that said
 * nothing older existed, and the phone could not scroll past them. Two more readers did the same
 * (a host replica answering alone, a host server's own page). A new reader that parses a fixed
 * tail with transcriptFromJsonl, which keeps the newest rows and says `truncated` only when it
 * dropped rows itself, would bring the bug back: this fails when one appears.
 *
 * The class, listed (the second finding of the same day: megabytes of token deltas sat after the
 * person's last message, and a tail that was cut read as whole): every place in `src/` that asks a
 * host for the tail of a stream file (`read-history` with `tailBytes`) is listed below with what
 * it does about a window that cut the file, and every reader that builds rows for a phone hands
 * its reply to the one function that judges the window (tailReadOf) and asks for the lean window.
 * A new reader fails this file until it is listed.
 *
 * How a new reader is seen (2026-12-11 review: a file with the command's name in a constant, its
 * arguments in a variable and the parser imported under another name passed every check): by the
 * command's NAME anywhere in a file, and by a parser's name anywhere outside the two files that
 * own them. Every file of `src/` that names the command is on one of two lists.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('the phone\'s transcript from a stream file', () => {
  it('no reader parses a fixed tail into the phone\'s transcript: transcriptFromJsonl is called only where it is defined', () => {
    const callers = sources(path.join(ROOT, 'src'))
      .filter((f) => !f.endsWith(path.join('core', 'sessions', 'transcript-from-jsonl.ts')))
      .filter((f) => /\btranscriptFromJsonl\s*\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f))
    expect(callers, 'build the page with readTailWindowPage (core/sessions/transcript-tail-window.ts)').toEqual([])
  })

  it('the phone\'s "needs your Mac" prefix is the one every companion sentence of it starts with', () => {
    const swift = fs.readFileSync(path.join(ROOT, 'ios-native/Walnut/Stores/SessionConversationStore.swift'), 'utf8')
    const prefix = /static let pageNeedsMacPrefix = "([^"]+)"/.exec(swift)?.[1]
    expect(prefix).toBeTruthy()
    const route = fs.readFileSync(path.join(ROOT, 'src/web/routes/api-v1.ts'), 'utf8')
    const said = [...route.matchAll(/(['"`])(Older messages(?:\\.|(?!\1).)*)\1/g)].map((m) => m[2])
    expect(said.length).toBeGreaterThanOrEqual(3)
    for (const s of said) expect(s.startsWith(prefix!), s).toBe(true)
  })
})

// ── The class: every reader of a stream file's tail ──

/** A request for the tail of a stream file: `read-history` with a `tailBytes`, on any link. */
const TAIL_ASK = /['"]read-history['"]\s*,\s*\{[^}]*\btailBytes\b/
/** The command's name anywhere in a file, comments too; not the module named after it (`bridge-read-history`). */
const NAMES_COMMAND = /(?<!bridge-)read-history/

/**
 * Every file in `src/` that asks for a stream file's tail, and what it does about a window that
 * cut the file. Add a row only with the answer: a reader that builds rows for a person builds its
 * page with readTailWindowPage from windows judged by tailReadOf (or always says it is a window).
 */
const TAIL_READERS: Record<string, string> = {
  'src/web/routes/session-stream-v1.ts': 'the companion\'s fresh transcript when the session\'s host gives no page, and every older page: lean windows that grow (readTailWindowPage), each judged by tailReadOf, the size asked over the bridge (`status`); a newest page whose windows were cut and hold no row is no answer while there is a copy (the copy, marked)',
  'src/host-server/alone-api.ts': 'a host server answering alone: lean windows; its `transcript` dependency grows them with readTailWindowPage and judges each with tailReadOf, the size asked on its link to the process manager (host-server/main.ts)',
  'src/web/server.ts': 'a host replica with an older process manager (replica/away-session-reads.ts; one new enough for a lean tail answers these reads from the CLI\'s own transcript instead): the phone\'s transcript grows its window with readTailWindowPage, each judged by tailReadOf (`hostSessionStatus`); the console\'s history always answers `windowed: true`',
  'src/core/send-direct-gate.ts': 'looks for delivery markers in the newest bytes only: it builds no rows and claims nothing about the file before its window',
}

/**
 * Every other file in `src/` that names the command, and why it is no reader of a tail. A file
 * that names the command and is on neither list fails: say here what it does with it, or, if it
 * asks for a tail, list it above with what it does about a cut window.
 */
const NAMES_THE_COMMAND_ONLY: Record<string, string> = {
  'src/core/sessions/transcript-tail-window.ts': 'the growing read and tailReadOf themselves: no link of their own, a reader hands in what its link answered',
  'src/replica/away-session-reads.ts': 'reads through its `readHostHistory` dependency, which web/server.ts gives it (listed above)',
  'src/replica/host-history.ts': 'shapes the console\'s history from what away-session-reads.ts read: always `windowed`',
  'src/web/ws/bridge-read-history.ts': 'coalesces reads its callers hand it: it sends no command',
  'src/core/session-channel/revoked-reach.ts': 'a sentence that lists the process manager\'s commands',
  'src/providers/daemon-session-state.ts': 'the process manager\'s side: it answers the command (`cut` in every tail reply)',
  'src/providers/stream-lean-tail-core.ts': 'the process manager\'s side: the lean window it answers with',
  'src/providers/daemon-capabilities.ts': 'the process manager\'s side: its command list and what each capability means',
  'src/providers/daemon-cloud-bridge.ts': 'the process manager\'s side: who may send the command over a bridge',
  'src/providers/daemon-repeatable-commands.ts': 'the process manager\'s side: the command is a read, safe to send again',
  'src/providers/daemon-standalone.ts': 'the process manager\'s side: the commands a bridge may send',
  'src/providers/daemon-version-check.ts': 'the process manager\'s source list: a comment on the lean tail\'s module',
  'src/providers/follower-reads-core.ts': 'the process manager\'s side: the owner check of a follower\'s read',
}

describe('the class: readers of a stream file\'s tail', () => {
  const files = sources(path.join(ROOT, 'src')).filter((f) => !f.endsWith('.d.ts'))
  const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
  const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

  it('every place that asks for a tail is listed with what it does about a cut window', () => {
    const asking = files.filter((f) => TAIL_ASK.test(fs.readFileSync(f, 'utf8'))).map(rel).sort()
    expect(asking).toEqual(Object.keys(TAIL_READERS).sort())
  })

  it('every file that names the command is listed, as a reader of a tail or with why it is none: the name in a constant, or its arguments in a variable, hides no reader', () => {
    const naming = files.filter((f) => NAMES_COMMAND.test(fs.readFileSync(f, 'utf8'))).map(rel).sort()
    expect(naming).toEqual([...Object.keys(TAIL_READERS), ...Object.keys(NAMES_THE_COMMAND_ONLY)].sort())
    // No file is on both lists, and a file listed as no reader sends no tail request.
    expect(Object.keys(NAMES_THE_COMMAND_ONLY).filter((f) => f in TAIL_READERS || TAIL_ASK.test(text(f)))).toEqual([])
  })

  it('only the growing read builds a transcript from a tail: no other file in src names a parser of one, so none calls it or imports it under another name', () => {
    const parser = 'src/core/sessions/transcript-from-jsonl.ts'
    const reader = 'src/core/sessions/transcript-tail-window.ts'
    const naming = (name: string, owners: string[]) => files.filter((f) => !owners.includes(rel(f)) && fs.readFileSync(f, 'utf8').includes(name)).map(rel)
    expect(naming('transcriptFromJsonl', [parser])).toEqual([])
    expect(naming('transcriptRowsFromJsonl', [parser, reader])).toEqual([])
    // A window is judged in one place: a reader that parsed its own would skip the size it must ask.
    expect(naming('parseTailRead', [reader])).toEqual([])
    // The parser's module is imported by name only: a namespace import could reach it unnamed.
    const whole = files.filter((f) => rel(f) !== parser && /import\s*\*\s*as\s+\w+\s+from\s+['"][^'"]*transcript-from-jsonl\.js['"]/.test(fs.readFileSync(f, 'utf8'))).map(rel)
    expect(whole).toEqual([])
  })

  it('each listed transcript reader asks for the lean window where its process manager may have one, and hands the reply with a way to ask the file\'s size', () => {
    // The two that read through a process manager of any age ask lean: megabytes of token deltas do not fill the window.
    expect(text('src/web/routes/session-stream-v1.ts')).toMatch(/'read-history', \{ sid: sessionId, tailBytes, lean: true \}/)
    expect(text('src/host-server/alone-api.ts')).toMatch(/'read-history', \{ sid, tailBytes, lean: true \}/)
    expect(text('src/web/routes/session-stream-v1.ts')).toMatch(/tailReadOf\(res, tailBytes, \(\) => bridgeRequest\(host, 'status'/)
    expect(text('src/host-server/main.ts')).toMatch(/tailReadOf\(await readWindow\(tailBytes\), tailBytes, \(\) => link\.request\('status'/)
    expect(text('src/replica/away-session-reads.ts')).toMatch(/tailReadOf\(r, tailBytes, deps\.hostSessionStatus/)
    expect(text('src/web/server.ts')).toMatch(/hostSessionStatus: async \(sid\) => front\.link\.request\('status'/)
  })
})
