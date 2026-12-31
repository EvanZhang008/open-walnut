/**
 * Every listener of `session:error`, and what it does with one that says `endedByPerson: true`.
 *
 * That flag marks the exit of a process a person's Stop ended (providers/claude-code-session.ts
 * sayExitTurnEnd): their Stop, not a failure, and still that turn's end. A listener that tells a person
 * their session failed (a card, a move to Needs you, a turn-error hook, a push, an error row or frame)
 * asks core/sessions/session-error-told.ts sessionErrorTellsPerson first and skips it; one that only
 * ends the turn (or reads the row again) needs nothing. The rest still treat it as a failure and are
 * listed here as known, not done, each with its reason.
 *
 * Class guard: the listeners are found by reading the source, four ways, and every one found must be
 * in STANCES, so a new listener fails until its stance is written:
 *   1. a file under src/ or web/src/ that names the event (EventNames.SESSION_ERROR or 'session:error');
 *   2. a global bus subscriber whose interest covers the event without naming it (a 'session:' prefix);
 *   3. a global bus subscriber whose interest this scan cannot read (COMPUTED says whether it covers it);
 *   4. the named subscribers a session:error is sent to (NAMED: the destinations of its emits).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const EVENT = 'session:error'
const PREDICATE = 'src/core/sessions/session-error-told.ts'

type Stance =
  | 'skips' // asks sessionErrorTellsPerson (itself, or the file `via` names) and tells no person of a flagged one
  | 'turn end' // only ends the turn, or reads the row again: a flagged one is that turn's end too
  | 'ignores' // does nothing with a flagged one (it waits for another kind, or another session)
  | 'known, not done' // still shows or treats a flagged one as a failure: the reason says why it was left
  | 'not a listener' // names the event without listening: an emitter, a type, a table, a comment

interface Entry { stance: Stance; why: string; via?: string; through?: string }

const STANCES: Record<string, Entry> = {
  // Skips: tells no person of a flagged one.
  'src/web/server.ts': { stance: 'skips', why: 'main-ai: no error card, no task slot cleared, no phase move to Needs you; it still forwards the event to the browser (which skips it) and emits session:ended' },
  'src/integrations/git-sync.ts': { stance: 'skips', through: 'src/web/server.ts', why: 'its pull after a turn (pullAfterTurnEnd) is called from server.ts after the early return, so a flagged one pulls nothing; it names the event only in a comment' },
  'src/core/push-notification.ts': { stance: 'skips', why: 'no push for a flagged one (the push subscriber is not wired to session:error today either)' },
  'src/core/session-hooks/derive/session.ts': { stance: 'skips', why: 'no session:error hook point for a flagged one' },
  'src/core/session-hooks/dispatcher.ts': { stance: 'skips', via: 'src/core/session-hooks/derive/session.ts', why: 'hands the event to the hook derivation, which skips a flagged one' },
  'src/core/sessions/turn-end-edge.ts': { stance: 'skips', why: 'a flagged one is no session:error edge (the leader judges no failed turn on it)' },
  'web/src/cache/session-cache.ts': { stance: 'skips', why: 'no error row in a column not open yet' },
  'web/src/hooks/useSessionStream.ts': { stance: 'skips', why: 'no error row in the open chat' },
  'src/web/session-event-sse.ts': { stance: 'skips', why: 'the phone stream sends turn-end, not an error frame' },
  'src/web/routes/session-stream-v1.ts': { stance: 'skips', via: 'src/web/session-event-sse.ts', why: 'session-sse (interest session:) hands every session event to session-event-sse.ts' },
  'src/core/session-channel/companion-listener.ts': { stance: 'skips', via: 'src/web/session-event-sse.ts', why: 'the companion says a host\'s events to the phone through session-event-sse.ts; it then forgets the open turn' },

  // Turn end.
  'src/providers/claude-code-session.ts': { stance: 'turn end', why: 'session-runner: emits the flag (sayExitTurnEnd) and ends the turn; the exit write keeps the person\'s end (personEndOutlives)' },
  'src/core/sessions/machine-stop.ts': { stance: 'turn end', why: 'looks at the rows in error again a moment later: one session alone is never told, only several of one machine on one error' },
  'src/core/sessions/delivery-ledger.ts': { stance: 'turn end', why: 'how the turn that took a message ended: a flagged one is recorded as their Stop, so its own messages read as read, not as failed' },
  'src/core/sessions/tool-running.ts': { stance: 'turn end', why: 'forgets the tools of the turn that ended: after their Stop none of them runs either' },
  'src/core/sessions/ack-on-person.ts': { stance: 'turn end', why: 'ends the wait for the turn' },
  'src/core/sessions/context-full-recovery.ts': { stance: 'turn end', why: 'a turn that ended: no recovery owed (it acts only on a too-long prompt)' },
  'src/core/sessions/host-history-inflight.ts': { stance: 'turn end', why: 'the turn is no longer in flight (CHANGE_EVENTS)' },
  'src/core/sessions/history-held-before-click.ts': { stance: 'turn end', why: 'the page held for a click no longer stands and is read again' },
  'src/core/sessions/idle-compaction.ts': { stance: 'turn end', why: 'the turn ended: the idle clock starts' },
  'src/core/sessions/lane-turn-gate.ts': { stance: 'turn end', why: 'opens the lane gate for the next turn' },
  'src/core/sessions/lane-turn.ts': { stance: 'turn end', why: 'ends the lane turn as died; the lane says "The main AI stopped before it answered this turn" (lane-turn-late.ts), the line a process that went away with no error gives too' },
  'src/core/sessions/prompt-refresh-respawn.ts': { stance: 'turn end', why: 'the turn ended: a pending respawn may go' },
  'src/core/sessions/queue-after-turn.ts': { stance: 'turn end', why: 'the turn ended: the queue may send the next message' },
  'src/core/sessions/quiet-turn.ts': { stance: 'turn end', why: 'a host\'s turn end closes the quiet turn' },
  'src/core/sessions/usage-limit-wait.ts': { stance: 'turn end', why: 'acts only on a usage limit text; otherwise the turn ended' },
  'src/core/subagents/on-host.ts': { stance: 'turn end', why: 'a subagent run on a host ends with the turn (its lane turn says why)' },
  'src/core/topics/topic-replies.ts': { stance: 'turn end', why: 'the topic reply turn ended' },
  'src/core/session-channel/stand-down-held.ts': { stance: 'turn end', why: 'a held turn end is replayed after a stand-down (interest session:)' },
  'src/core/session-channel/host-resend.ts': { stance: 'turn end', why: 'resends a host\'s turn end to the leader, data and flag as they are' },
  'src/core/session-channel/host-emitter.ts': { stance: 'turn end', why: 'relays a host\'s session events to the leader (interest session:), data and flag as they are' },
  'src/core/session-channel/turn-ends.ts': { stance: 'turn end', why: 'records the turn end edge (turn-end-edge.ts gives none for a flagged one)' },
  'src/providers/host-judged-runner.ts': { stance: 'turn end', why: 'the host settles the turn it judges' },
  'src/core/search.ts': { stance: 'turn end', why: 'clears the search result cache' },
  'src/core/search/wiring.ts': { stance: 'turn end', why: 'queues a search index sync of the session' },
  'src/core/session-projection.ts': { stance: 'turn end', why: 'exports the session projection again; the row it reads keeps the person\'s end' },
  'src/web/routes/events-v1.ts': { stance: 'turn end', why: 'the phone\'s events feed reads the row again (FEED_INTEREST); the row keeps the person\'s end' },
  'web/src/api/sessions.ts': { stance: 'turn end', why: 'a wait for a turn end resolves' },
  'web/src/components/sessions/SessionChatHistory.tsx': { stance: 'turn end', why: 'reads the history again at the turn end' },
  'web/src/components/sessions/SessionPanel.tsx': { stance: 'turn end', why: 'reads the session again at the turn end' },
  'web/src/components/org/card-stream.ts': { stance: 'turn end', why: 'a thread card\'s live words end with the turn' },

  // Ignores.
  'src/core/sessions/auto-recover-env.ts': { stance: 'ignores', why: 'acts only on errorKind delivery_failed, which a flagged one never is' },
  'src/web/routes/sessions.ts': { stance: 'ignores', why: 'the plan-session start wait acts only on its own new session, which needs fromPlanSessionId; an exit never carries it' },

  // Known, not done: a flagged one is still a failure here.
  'src/web/routes/quick-main-follow.ts': { stance: 'known, not done', why: 'the quick box ends its answer as an error (session_error) once its message was delivered; a person\'s Stop of a quick main turn was out of this change' },
  'src/core/triage/runs.ts': { stance: 'known, not done', why: 'a triage run settles as error; a person stopping a triage run was out of this change' },
  'src/core/routines/run-start-deps.ts': { stance: 'known, not done', why: 'a routine start counts the error as a failed spawn; it listens only while the spawn starts, before any Stop can be pending' },
  'src/core/routines/wake-events.ts': { stance: 'known, not done', why: 'a routine whose wake names session:error counts a flagged one too (COMPUTED); whether a person\'s own Stop should count is not decided here' },
  'src/core/plugins/server-api.ts': { stance: 'known, not done', why: 'a plugin that asks for session: events gets a flagged one with its flag, and decides itself (COMPUTED)' },
  'web/src/components/sessions/PendingSessionPanel.tsx': { stance: 'known, not done', why: 'the pending panel shows the error; it is open only before the session started, when no Stop can be pending' },
  'web/src/components/notes/NotesSessionChat.tsx': { stance: 'known, not done', why: 'the notes chat shows a spawn failure; it listens only before its session id is known' },
  'web/src/stores/init-session-status-store.ts': { stance: 'known, not done', why: 'hands the event to session-status-store.ts ingestErrorEvent' },
  'web/src/stores/session-status-store.ts': { stance: 'known, not done', through: 'web/src/stores/init-session-status-store.ts', why: 'ingestErrorEvent writes process_status error over the row until the next status event; the server row keeps the person\'s end' },

  // Not a listener.
  'src/core/event-bus.ts': { stance: 'not a listener', why: 'the event name and the key-event log set' },
  'src/core/event-types.ts': { stance: 'not a listener', why: 'the event type (endedByPerson)' },
  'src/core/phase.ts': { stance: 'not a listener', why: 'the phase trigger type' },
  'src/core/session-channel/event-classes.ts': { stance: 'not a listener', why: 'the channel class of the event' },
  'src/core/session-channel/leader-retry-over.ts': { stance: 'not a listener', why: 'reads a phase trigger named session:error, not the event' },
  'src/core/session-health-monitor.ts': { stance: 'not a listener', why: 'writes a phase with the session:error trigger' },
  'src/core/session-hooks/builtins.ts': { stance: 'not a listener', why: 'a comment on a spawn that fails' },
  'src/core/sessions/endpoint-wait.ts': { stance: 'not a listener', why: 'writes a phase with the session:error trigger' },
  'src/core/sessions/folder-wait.ts': { stance: 'not a listener', why: 'writes a phase with the session:error trigger' },
  'src/core/sessions/held-error.ts': { stance: 'not a listener', why: 'writes a phase with the session:error trigger' },
  'src/core/routines/run-start.ts': { stance: 'not a listener', why: 'comments on a spawn error (run-start-deps.ts listens)' },
  'src/providers/daemon-connection.ts': { stance: 'not a listener', why: 'a comment on the old retry after an error' },
  'src/providers/host-judged-send.ts': { stance: 'not a listener', why: 'writes a phase with the session:error trigger' },
  'src/providers/acp-session.ts': { stance: 'not a listener', why: 'emits it for an ACP engine (destinations table)' },
  'src/providers/acp-stream-normalizer.ts': { stance: 'not a listener', why: 'makes it from an ACP engine\'s stream' },
  'src/providers/session-server-client.ts': { stance: 'not a listener', why: 'carries the session server\'s event to the bus' },
  'src/session-server/sdk-session.ts': { stance: 'not a listener', why: 'emits it from the SDK session' },
  'src/session-server/server.ts': { stance: 'not a listener', why: 'forwards the SDK session\'s event' },
  'src/session-server/types.ts': { stance: 'not a listener', why: 'the session server\'s event type' },
  'web/src/components/sessions/model-backfill.ts': { stance: 'not a listener', why: 'a comment on the events that read the record' },
}

/**
 * Global subscribers whose interest this scan cannot read (not literals, EventNames members or a
 * const list of the same file), keyed by file and interest text, and whether it can carry session:error.
 */
const COMPUTED: Record<string, { covers: boolean; why: string }> = {
  'src/core/org/held-threads.ts [...opts.events, EventNames.CONFIG_CHANGED]': { covers: false, why: 'its callers pass board:changed (choice-threads.ts) and the inbox events (letter-threads.ts)' },
  'src/core/plugins/plugin-mcp.ts [MCP_STATUS_EVENT]': { covers: false, why: 'mcp:status-changed (mcp-servers/types.ts)' },
  'src/core/plugins/server-api.ts [SERVICE_CHANGED_EVENT]': { covers: false, why: 'plugin:service-changed (service-registry.ts)' },
  'src/core/plugins/server-api.ts names': { covers: true, why: 'a plugin\'s events.on prefixes: any event, session:error included' },
  'src/core/replication/kinds/open-asks.ts [APPROVAL_CHANGED]': { covers: false, why: 'approval:changed (approvals/store.ts)' },
  'src/core/routines/wake-events.ts interest': { covers: true, why: 'the events routines wake on: a routine may name session:error' },
  'src/core/sessions/history-held-before-click.ts HISTORY_CHANGE_EVENTS': { covers: true, why: 'what changes a chat\'s history (host-history-inflight.ts), a failed turn included' },
  'src/core/triage/collect.ts interest': { covers: false, why: 'plugin:slack:messages-received (triage/types.ts TRIAGE_WAKE_EVENTS)' },
}

/** The named subscribers a session:error is sent to, and the file that subscribes each. */
const NAMED: Record<string, string> = {
  'main-ai': 'src/web/server.ts',
  'session-runner': 'src/providers/claude-code-session.ts',
  'web-ui': 'src/web/server.ts',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}
const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')
const SRC = new Map(walk(path.join(ROOT, 'src')).map((f) => [rel(f), fs.readFileSync(f, 'utf8')]))
const WEB = new Map(walk(path.join(ROOT, 'web/src')).map((f) => [rel(f), fs.readFileSync(f, 'utf8')]))
const read = (file: string) => SRC.get(file) ?? WEB.get(file) ?? fs.readFileSync(path.join(ROOT, file), 'utf8')
/** How a file names another it imports: its base name, with its folder when the name is short. */
const importName = (file: string) => {
  const base = path.basename(file).replace(/\.tsx?$/, '')
  return base.length < 10 ? `${path.basename(path.dirname(file))}/${base}` : base
}
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1')

/** The text between the bracket at `open` and its match. */
function inside(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return src.slice(open + 1, i) }
  }
  return src.slice(open + 1)
}

/** The arguments of a call, split at the commas outside brackets and quotes. */
function topArgs(text: string): string[] {
  const out: string[] = []
  let depth = 0; let cur = ''; let q: string | null = null
  for (const c of text) {
    if (q) { cur += c; if (c === q) q = null; continue }
    if (c === '\'' || c === '"' || c === '`') { q = c; cur += c; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const NAMES = new Map<string, string>()
for (const m of read('src/core/event-bus.ts').matchAll(/^\s+([A-Z_0-9]+):\s*'([^']+)'/gm)) NAMES.set(m[1]!, m[2]!)

/** The event names a list's text holds, or null when an item is none this scan can read. */
function listNames(text: string, file: string): string[] | null {
  const out: string[] = []
  for (const it of text.split(',').map((t) => t.trim()).filter(Boolean)) {
    let m: RegExpExecArray | null
    if ((m = /^'([^']*)'$|^"([^"]*)"$/.exec(it))) out.push((m[1] ?? m[2])!)
    else if ((m = /^EventNames\.([A-Z_0-9]+)$/.exec(it)) && NAMES.has(m[1]!)) out.push(NAMES.get(m[1]!)!)
    else if ((m = /^([A-Z_][A-Z_0-9]*)$/.exec(it)) && (m = new RegExp(`\\bconst\\s+${m[1]}\\s*(?::\\s*string\\s*)?=\\s*'([^']*)'`).exec(SRC.get(file)!))) out.push(m[1]!)
    else if ((m = /^\.\.\.([A-Za-z_]\w*)$/.exec(it))) { const r = constList(m[1]!, file); if (!r) return null; out.push(...r) }
    else return null
  }
  return out
}

/** A const list of `file` by its name (`const X = [...]` or `new Set([...])`), read once. */
function constList(ident: string, file: string): string[] | null {
  const s = noComments(SRC.get(file)!)
  const defs = [...s.matchAll(new RegExp(`\\bconst\\s+${ident}\\b[^=\\n]*=\\s*(?:new Set(?:<[^>]*>)?\\()?\\[`, 'g'))]
  if (defs.length !== 1) return null
  return listNames(inside(s, defs[0]!.index! + defs[0]![0].length - 1), file)
}

interface GlobalSub { file: string; reaches: boolean | null; key: string }

/** Every global bus subscriber: whether its interest covers session:error (null: not readable here). */
function globalSubscribers(): GlobalSub[] {
  const out: GlobalSub[] = []
  for (const [file, src] of SRC) {
    for (const m of src.matchAll(/\b(?:bus|busRef)\.subscribe\(/g)) {
      const args = noComments(inside(src, m.index! + m[0].length - 1))
      if (!/\bglobal:\s*true\b/.test(args)) continue
      const im = [...args.matchAll(/[{,]\s*interest\s*(?::\s*(\[|[A-Za-z_][\w.]*)|(?=[,}]))/g)].pop()
      if (!im) { out.push({ file, reaches: true, key: `${file} (every event)` }); continue }
      const expr = im[1] === '[' ? `[${inside(args, im.index! + im[0].length - 1)}]` : (im[1] ?? 'interest')
      const names = im[1] === '[' ? listNames(expr.slice(1, -1), file) : constList(expr, file)
      out.push({
        file,
        reaches: names === null ? null : names.some((n) => n.length > 0 && EVENT.startsWith(n)),
        key: `${file} ${expr.replace(/\s+/g, ' ').replace(/\[ /, '[').replace(/,? \]$/, ']')}`,
      })
    }
  }
  return out
}

/** The names a session:error is sent to, from each emit that names it (and the ACP table). */
function destinations(): { names: Set<string>; unread: string[] } {
  const names = new Set<string>()
  const unread: string[] = []
  for (const [file, raw] of SRC) {
    const src = noComments(raw)
    for (const m of src.matchAll(/\bemit\(\s*(?:EventNames\.SESSION_ERROR|'session:error')\s*,/g)) {
      const to = topArgs(inside(src, m.index! + m[0].indexOf('(')))[2]
      const list = to && /^\[[^\]]*\]$/.test(to) ? listNames(to.slice(1, -1), file) : null
      if (list) list.forEach((n) => names.add(n))
      else unread.push(`${file}:${src.slice(0, m.index).split('\n').length} ${to ?? '(no destinations)'}`)
    }
  }
  const acp = /'session:error':\s*\[([^\]]*)\]/.exec(read('src/providers/acp-session.ts'))
  listNames(acp![1]!, 'src/providers/acp-session.ts')!.forEach((n) => names.add(n))
  return { names, unread }
}

describe('every listener of session:error has a stance on a person\'s Stop (guard)', () => {
  it('lists each file that names session:error', () => {
    const naming = [...SRC, ...WEB].filter(([, s]) => /\bSESSION_ERROR\b|['"`]session:error['"`]/.test(s)).map(([f]) => f).sort()
    const listed = Object.entries(STANCES).filter(([, e]) => !e.through).map(([f]) => f)
    const unlisted = naming.filter((f) => !listed.includes(f))
    expect(unlisted, 'a new listener of session:error: say in STANCES what it does with endedByPerson (sessionErrorTellsPerson if it tells a person)').toEqual([])
  })

  it('lists each global subscriber whose interest covers session:error without naming it', () => {
    const subs = globalSubscribers()
    expect(subs.length, 'the scan reads the bus subscribers').toBeGreaterThan(50)
    const unreadable = subs.filter((s) => s.reaches === null).map((s) => s.key).sort()
    expect(unreadable, 'an interest this scan cannot read: list it in COMPUTED with whether it covers session:error').toEqual(Object.keys(COMPUTED).sort())
    const reaching = [...new Set([
      ...subs.filter((s) => s.reaches === true).map((s) => s.file),
      ...subs.filter((s) => s.reaches === null && COMPUTED[s.key]?.covers).map((s) => s.file),
    ])]
    expect(reaching.filter((f) => !STANCES[f]), 'a global subscriber that hears session:error: give it a stance in STANCES').toEqual([])
  })

  it('lists each named subscriber a session:error is sent to', () => {
    const { names, unread } = destinations()
    expect(unread, 'a session:error emit whose destinations this scan cannot read').toEqual([])
    expect([...names].sort(), 'a new destination of session:error: add it to NAMED').toEqual(Object.keys(NAMED).sort())
    for (const [name, file] of Object.entries(NAMED)) {
      expect(read(file), `${file} subscribes ${name}`).toMatch(new RegExp(`bus\\.subscribe\\(\\s*'${name}'`))
      expect(STANCES[file], `${file} (${name}) has a stance`).toBeDefined()
    }
  })

  it('a file that skips asks the shared predicate (itself or through the file it names)', () => {
    for (const [file, e] of Object.entries(STANCES)) {
      if (e.stance !== 'skips') continue
      const asker = e.via ?? (e.through ? null : file)
      if (e.via) {
        expect(STANCES[e.via]?.stance, `${file}: ${e.via} skips`).toBe('skips')
        expect(read(file), `${file} hands the event to ${e.via}`).toContain(importName(e.via))
      }
      if (asker) expect(read(asker), `${asker} asks sessionErrorTellsPerson`).toMatch(/\bsessionErrorTellsPerson\(/)
    }
  })

  it('every file that asks the shared predicate is listed as one that skips', () => {
    const askers = [...SRC, ...WEB].filter(([f, s]) => f !== PREDICATE && /\bsessionErrorTellsPerson\(/.test(s)).map(([f]) => f).sort()
    const skips = Object.entries(STANCES).filter(([, e]) => e.stance === 'skips' && !e.via && !e.through).map(([f]) => f).sort()
    expect(askers).toEqual(skips)
  })

  it('a file reached through another names it, and every entry is real', () => {
    for (const [file, e] of Object.entries(STANCES)) {
      expect(fs.existsSync(path.join(ROOT, file)), `${file} exists`).toBe(true)
      expect(e.why.split(' ').length, `${file} says why`).toBeGreaterThan(3)
      if (e.through) {
        expect(STANCES[e.through], `${file}: ${e.through} is listed`).toBeDefined()
        expect(read(e.through), `${e.through} reaches ${file}`).toContain(importName(file))
      }
    }
  })
})
