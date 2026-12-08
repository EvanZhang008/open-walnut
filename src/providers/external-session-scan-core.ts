/**
 * Host-local scan for coding-agent sessions that were started OUTSIDE Walnut.
 *
 * Runs IN THE DAEMON on each exec host (design principle: host-local work
 * belongs to the daemon). The host has thousands of transcript files; parsing
 * them server-side would mean shipping gigabytes over the tunnel. Instead the
 * daemon walks its own dirs, reads only the head/tail of each candidate, and
 * returns a small list of descriptors that the server turns into Walnut
 * sessions.
 *
 * Two engines:
 *   - claude: ~/.claude/projects/<encoded-cwd>/<sid>.jsonl. "External" means
 *     the CLI recorded that a PERSON started it (isHumanStartedClaude): the
 *     terminal UI, the desktop app or the VS Code extension. A session a
 *     program started (`claude -p`, an Agent SDK app, Walnut's own spawns) is
 *     that program's work and is left out; a plugin that owns such a program
 *     claims its runs by id instead (sessionImports.include). Title: the CLI's
 *     own rule, ported verbatim (a `/rename` `custom-title` line wins, then the
 *     AI-generated `ai-title` line, then the first user message that is neither
 *     a meta line nor a compaction summary).
 *   - codex: ~/.codex/sessions/<y>/<m>/<d>/rollout-<ts>-<id>.jsonl. The first
 *     line is a `session_meta` whose `originator` names the surface:
 *     'codex-tui' / 'Codex Desktop' are human, 'open-walnut' is ours. Codex
 *     writes no title at all, so we derive one from the first real user
 *     message (skipping the AGENTS.md instruction preamble it prepends).
 *
 * Codex resume writes a NEW rollout file for the SAME session id, so results
 * are deduped by id keeping the newest file.
 *
 * ⚠️ This module is compiled into the bun daemon binary. Keep it free of
 * imports beyond node builtins.
 */

import { withoutCredentials, writtenTitleWithoutCredentials } from '../core/credential-text.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import {
  _forgetLoadedVerdictFilesForTesting, loadKeptVerdicts, sameStamp, saveKeptVerdicts, stampOf,
  type ClaudeVerdict, type ClaudeVerdicts, type CodexHeads, type FileStamp,
} from './external-scan-verdicts.js'

export interface ExternalSessionCandidate {
  /** Provider session id (claude session UUID / codex session id). */
  sessionId: string
  engine: 'claude' | 'codex'
  /** Working directory the session ran in, when the transcript records one. */
  cwd?: string
  /** Best available human title, masked by the credential rule (core/credential-text.ts). */
  title?: string
  /**
   * The words `title` was cut from, unmasked, sent only when the rule masked something in it. The
   * leader cuts the title again from them itself (titleFromSource), so its stores keep the title's
   * original and a better rule redoes it (core/credential-originals.ts); a title masked here, in the
   * daemon's process, reaches them with no original. `title` stays as it was for a leader that
   * predates this field.
   */
  titleSource?: TitleSource
  /** Which surface started it ('cli', 'claude-desktop', 'codex-tui', …). */
  origin: string
  /** ISO timestamp of the transcript's first entry (session start). */
  startedAt?: string
  /** ISO timestamp of last write (transcript mtime). */
  lastActiveAt: string
  /** Rough user+assistant message count (from the scanned head only). */
  messageCount: number
  /** Absolute transcript path on this host. */
  transcriptPath: string
  /**
   * Set only by describe: why this known transcript should never have been
   * imported (the scan simply skips such files), or null when it is a real
   * outside session. The server removes an import that carries a reason; an
   * answer without the key comes from a scanner that predates the rule.
   */
  notExternal?: NotExternalReason | null
  /** Set by describe with 'walnut-spawned': the spawn journal's line for it. */
  spawnedBy?: SpawnJournalEntry
}

/** The words a title is cut from, and whether they are a message (the whole rule) or a written title. */
export interface TitleSource { text: string; message?: true }

/** What the reader keeps of one spawn-journal line (daemon appendSpawnJournal). */
export interface SpawnJournalEntry {
  /** new | fork | resume | backfill (an id folded in from an older record). */
  kind?: string
  at?: string
  /** A fork's source session. */
  parent?: string
  /** The asking Walnut's data dir: prod, a dev server, an ephemeral test server. */
  home?: string
  task?: string
}

/**
 * 'walnut-spawned': the id is in this host's spawn journal — a daemon on this
 * host started that CLI for some Walnut instance (prod, dev, or a test server
 * whose own DB is gone), so no transcript reading is needed at all.
 * 'fork': a programmatic fork (btw side thread, standby prewarm, chat-lane or
 * task fork): its history is a copy of another session. 'walnut-driven': a
 * Walnut envelope sits in a user turn, so some Walnut drove the session.
 * 'no-reply': the whole transcript holds no real model reply (a probe, or a
 * first turn that only ever errored), so there is nothing to adopt.
 * 'programmatic': a program started it, not a person (isHumanStartedClaude).
 * Checked last, so this reason alone means "a real session a program ran": the
 * one kind a plugin may claim and have imported anyway.
 */
export type NotExternalReason = 'walnut-spawned' | 'fork' | 'walnut-driven' | 'no-reply' | 'programmatic'

export interface ScanExternalSessionsOptions {
  /** Only consider transcripts written within this window. */
  sinceMs: number
  /** Session ids the server already tracks — skipped without being parsed. */
  knownSessionIds?: string[]
  /** Cap on returned candidates (newest first). Guards a pathological host. */
  limit?: number
  excludedCwds?: string[]
  /** Test seam: override ~. */
  homeDir?: string
  /** Test seam: override the spawn journal path. */
  spawnJournal?: string
  /**
   * Where the verdicts outlive a restart (the daemon's own dir). Without it a restart read every
   * transcript head in the window again: on the Mac, whose daemon runs in the server and restarts
   * with every land, that was most of the scan's 14 s of 395 s of loop CPU in the stall profiles
   * of 2026-11-25.
   */
  verdictFile?: string
}

export interface ScanExternalSessionsResult {
  candidates: ExternalSessionCandidate[]
  /** Transcript files considered (post-window, pre-classification). */
  scanned: number
  /** Of those, the files whose head was read this scan; the rest were
   *  unchanged since the last scan and kept its verdict. */
  parsed: number
  /** True when `limit` clipped the result — the server logs what it dropped. */
  truncated: boolean
}

/**
 * Claude entrypoints of the surfaces a person types into: the terminal UI, the
 * desktop app, the VS Code extension. Every other one is a program driving the
 * CLI: 'sdk-cli' (`claude -p`, Walnut's own spawns among them), 'sdk-ts' and
 * 'sdk-py' (the Agent SDKs), 'mcp', a CI action. The CLI writes the value on
 * every user line (CLAUDE_CODE_ENTRYPOINT).
 */
const HUMAN_CLAUDE_ENTRYPOINTS = new Set(['cli', 'claude-desktop', 'claude-vscode'])

/**
 * Who started a claude session, by the CLI's own record. The entrypoint names
 * the surface, but a child process inherits it: `claude -p` run from a shell
 * inside an interactive session records 'cli' as well. Its prompt comes in over
 * the SDK, though, and the CLI stamps every submitted prompt with where it came
 * from (promptSource: 'typed', 'queued', 'sdk', ...), so 'cli' whose first
 * prompt is 'sdk' is a program's run. The apps drive the CLI over the SDK
 * themselves (their prompts read 'sdk' too), so for them the entrypoint alone
 * answers. A transcript older than promptSource keeps the entrypoint's answer.
 */
export function isHumanStartedClaude(entrypoint: string | undefined, promptSource: string | undefined): boolean {
  if (!entrypoint || !HUMAN_CLAUDE_ENTRYPOINTS.has(entrypoint)) return false
  return !(entrypoint === 'cli' && promptSource === 'sdk')
}
/** Codex originators that mean "a human started this". */
const HUMAN_CODEX_ORIGINATORS = new Set(['codex-tui', 'Codex Desktop', 'codex_desktop'])

/**
 * Envelopes only Walnut writes into a user turn. Mirrors CACHE_WARMUP_TAG
 * (core/sessions/side-thread-warmup.ts), the message-hint block
 * (core/hints/hint-format.ts) and the pre-registry output-mode and reply-language
 * markers (core/sessions/output-mode.ts); this file can import none of them, so a
 * test pins the equality. knownSessionIds only covers THIS server's records, and a Walnut
 * session can reach the disk without one: a side-thread fork minted by another
 * Walnut instance sharing the host (a dev or test server), or a fork whose
 * record was lost. Its copied history carries these envelopes, which is how the
 * scan still recognises it. Line-anchored like stripLegacyHintLines, so a
 * sentence that merely mentions the mode is not mistaken for one.
 */
export const WALNUT_ENVELOPE_MARKERS = {
  cacheWarmup: '<walnut-cache-warmup>',
  outputModeInstruction: '[Rich output mode: ',
  outputModeReminder: '[Rich output mode is still on',
  replyLanguage: '[Reply language: ',
  /** A message hint block (core/hints/hint-format.ts): its first line. */
  hintBlock: '<system-reminder>\nWalnut (',
}

export function isWalnutEnvelopeText(text: string): boolean {
  const m = WALNUT_ENVELOPE_MARKERS
  if (text.trimStart().startsWith(m.cacheWarmup)) return true
  if (text.includes(m.hintBlock)) return true
  if (!text.includes(m.outputModeInstruction) && !text.includes(m.outputModeReminder) && !text.includes(m.replyLanguage)) return false
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t.startsWith(m.outputModeInstruction)) return true
    if (t.startsWith(m.outputModeReminder) && t.endsWith(']')) return true
    if (t.startsWith(m.replyLanguage) && t.endsWith(']')) return true
  }
  return false
}

/**
 * Where this host's daemons journal every session they start: under the HOME
 * whose ~/.claude the CLI writes into. WALNUT_SPAWN_JOURNAL relocates it (the
 * test harness does). Keep in sync with SPAWN_JOURNAL in both daemon twins.
 */
export function spawnJournalPath(homeDir: string, env: Record<string, string | undefined> = process.env): string {
  return env.WALNUT_SPAWN_JOURNAL || path.join(homeDir, '.open-walnut', 'local', 'spawn-journal.jsonl')
}

const JOURNAL_SID = /^[A-Za-z0-9_-]{1,128}$/

/** Read and parse a spawn journal; a missing file is an empty map. */
export function readSpawnJournal(file: string): Map<string, SpawnJournalEntry> {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { /* no journal yet */ }
  return parseSpawnJournal(text)
}

/**
 * One JSON line per session. The first line for an id wins (the original
 * spawn); a torn or foreign line is skipped.
 */
export function parseSpawnJournal(text: string): Map<string, SpawnJournalEntry> {
  const out = new Map<string, SpawnJournalEntry>()
  const pick = (x: unknown) => (typeof x === 'string' && x ? x : undefined)
  for (const line of text.split('\n')) {
    if (!line) continue
    let rec: Record<string, unknown>
    try { rec = JSON.parse(line) } catch { continue }
    const sid = rec && rec.sid
    if (typeof sid !== 'string' || !JOURNAL_SID.test(sid) || out.has(sid)) continue
    const entry: SpawnJournalEntry = {}
    for (const key of ['kind', 'at', 'parent', 'home', 'task'] as const) {
      const value = pick(rec[key])
      if (value) entry[key] = value
    }
    out.set(sid, entry)
  }
  return out
}

/**
 * Session ids some Walnut instance on this host STARTED, keyed to what the
 * spawn journal says about each. This is the authoritative "is it ours"
 * answer: knownSessionIds only covers the ASKING server's DB, while the
 * journal covers every instance that shares the host. Two older records are
 * read as a fallback, for a daemon that has not folded them in yet: the
 * per-id marker files the journal replaced, and the streams dir, whose
 * <sid>.jsonl captures predate both. The text heuristics below stay as the
 * fallback for transcripts spawned before any of these existed.
 */
export function walnutSpawnedIds(homeDir: string, journalFile = spawnJournalPath(homeDir)): Map<string, SpawnJournalEntry> {
  const out = readSpawnJournal(journalFile)
  const dirs = [
    path.join(homeDir, '.open-walnut', 'tmp', 'spawned-sessions'),
    path.join(homeDir, '.open-walnut', 'tmp', 'streams'),
  ]
  for (const dir of dirs) {
    let names: string[] = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      // Markers are bare ids; streams hold <sid>.jsonl plus .pipe/.pgid/
      // .jsonl.err siblings, which the dot filter drops.
      const sid = name.endsWith('.jsonl') ? name.slice(0, -6) : name.includes('.') ? '' : name
      if (sid && !out.has(sid)) out.set(sid, { kind: 'backfill' })
    }
  }
  return out
}

export function isExcludedExternalCwd(cwd: string | undefined, excludedCwds: string[]): boolean {
  if (!cwd) return false
  const normalized = path.posix.normalize(cwd)
  return excludedCwds.some(excluded => {
    const root = path.posix.normalize(excluded).replace(/\/+$/, '')
    return root !== '' && (normalized === root || normalized.startsWith(root + '/'))
  })
}

/** One read step when walking a transcript head. */
const CHUNK_BYTES = 131072
/**
 * Hard ceiling on head bytes read per transcript. Sized by measurement, not
 * guess: codex writes its whole system prompt into the `session_meta` line
 * (~22KB) and then replays the project's AGENTS.md plus a `world_state` and
 * `turn_context` block BEFORE the human's first words, which on real files put
 * the first user message anywhere from byte 86K to 155K. A 64KB window found
 * the metadata but never the message, so every codex session imported with no
 * title. The budget is per file and we stop as soon as the fields are found, so
 * the common case still reads one chunk.
 */
const MAX_HEAD_BYTES = 2 * 1024 * 1024
/** Bytes read from the tail when hunting for the newest title lines. */
const TAIL_BYTES = 131072
const MAX_TITLE_LEN = 120

async function readChunk(filePath: string, size: number, bytes: number, fromEnd: boolean): Promise<string> {
  const length = Math.min(bytes, size)
  if (length <= 0) return ''
  const position = fromEnd ? Math.max(0, size - length) : 0
  let fh: fsp.FileHandle | null = null
  try {
    fh = await fsp.open(filePath, 'r')
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, position)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    await fh?.close().catch(() => { /* ignore */ })
  }
}

/**
 * Walk a transcript's head line by line, reading only as far as needed.
 * `onEntry` returns true to stop. Partial trailing lines are never parsed —
 * they are carried into the next chunk — so a value can't be lost at a chunk
 * boundary. False when the file could not be opened or read.
 */
async function walkHeadLines(
  filePath: string,
  size: number,
  onEntry: (entry: Record<string, unknown>) => boolean,
): Promise<boolean> {
  let fh: fsp.FileHandle | null = null
  try {
    fh = await fsp.open(filePath, 'r')
    const buf = Buffer.alloc(Math.min(CHUNK_BYTES, size))
    let position = 0
    let carry = ''
    const budget = Math.min(size, MAX_HEAD_BYTES)
    while (position < budget) {
      const want = Math.min(buf.length, budget - position)
      const { bytesRead: read } = await fh.read(buf, 0, want, position)
      if (read <= 0) break
      position += read
      const text = carry + buf.subarray(0, read).toString('utf8')
      const lines = text.split('\n')
      // Last element is either a partial line or '' — carry it either way.
      carry = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let entry: Record<string, unknown>
        try { entry = JSON.parse(line) as Record<string, unknown> } catch { continue }
        if (onEntry(entry)) return true
      }
    }
    // Final carry is a complete line only when the file has no trailing newline
    // AND we consumed it all; a budget-truncated carry would be a partial line.
    if (carry.trim() && position >= size) {
      try { onEntry(JSON.parse(carry) as Record<string, unknown>) } catch { /* partial */ }
    }
    return true
  } catch {
    // Unreadable file: the caller treats it as unclassifiable, this time.
    return false
  } finally {
    await fh?.close().catch(() => { /* ignore */ })
  }
}

/** Squash a raw message into a single-line title. */
function toTitle(raw: unknown, fromMessage = false): string | undefined {
  if (typeof raw !== 'string') return undefined
  // A code or a password never names the session: a first message by the whole rule, a title the
  // CLI or its user wrote by the rule for written titles (core/credential-text.ts).
  return squashTitle(fromMessage ? withoutCredentials(raw) : writtenTitleWithoutCredentials(raw))
}

function squashTitle(text: string): string | undefined {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return undefined
  return cleaned.length > MAX_TITLE_LEN ? cleaned.slice(0, MAX_TITLE_LEN - 1) + '…' : cleaned
}

/** The most of a title's source sent to the leader: whole lines, far past what a title reads. */
export const TITLE_SOURCE_MAX = 600

/**
 * The title `raw` gives and, when the rule masked something in it, its source for the leader
 * (ExternalSessionCandidate.titleSource): the leading whole lines of `raw` up to TITLE_SOURCE_MAX,
 * sent only when they give the very title `raw` gives, so the leader's cut is this one.
 */
function titleWithSource(raw: unknown, fromMessage = false): { title: string; source?: TitleSource } | undefined {
  const title = toTitle(raw, fromMessage)
  if (title === undefined || typeof raw !== 'string' || title === squashTitle(raw)) return title === undefined ? undefined : { title }
  let text = raw
  if (raw.length > TITLE_SOURCE_MAX) {
    const cut = raw.lastIndexOf('\n', TITLE_SOURCE_MAX)
    text = cut > 0 ? raw.slice(0, cut) : raw.slice(0, TITLE_SOURCE_MAX)
    if (toTitle(text, fromMessage) !== title) return { title }
  }
  return { title, source: fromMessage ? { text, message: true } : { text } }
}

/**
 * The title the leader cuts from a candidate's source, by the rule of this release; undefined for
 * a source that is not one (a newer or broken sender), so the caller keeps the candidate's title.
 */
export function titleFromSource(source: unknown): string | undefined {
  if (!source || typeof source !== 'object') return undefined
  const { text, message } = source as Partial<TitleSource>
  if (typeof text !== 'string' || text.length > TITLE_SOURCE_MAX) return undefined
  return toTitle(text, message === true)
}

/** A candidate's title and its source, as the candidate carries them. */
function titleFields(picked: { title: string; source?: TitleSource } | undefined): Pick<ExternalSessionCandidate, 'title' | 'titleSource'> {
  if (!picked) return { title: undefined }
  return picked.source ? { title: picked.title, titleSource: picked.source } : { title: picked.title }
}

/** Every text block of a message payload, in order (string content = one). */
function messageTexts(message: unknown): string[] {
  if (typeof message === 'string') return [message]
  if (!message || typeof message !== 'object') return []
  const m = message as Record<string, unknown>
  if (typeof m.content === 'string') return [m.content]
  const out: string[] = []
  if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (part && typeof part === 'object') {
        const p = part as Record<string, unknown>
        if (p.type !== undefined && p.type !== 'text' && p.type !== 'input_text') continue
        if (typeof p.text === 'string' && p.text) out.push(p.text)
      }
    }
  }
  if (out.length === 0 && typeof m.text === 'string') out.push(m.text)
  return out
}

/**
 * The CLI's skip rule for a first prompt, verbatim (sessionStorage
 * SKIP_FIRST_PROMPT_PATTERN): any text that opens with a markup tag (hook
 * output, system reminders, IDE metadata, task notifications, and every
 * envelope Walnut injects) or an interrupt marker is never a title.
 */
const SKIP_FIRST_PROMPT_PATTERN = /^(?:\s*<[a-z][\w-]*[\s>]|\[Request interrupted by user[^\]]*\])/

/** Beyond the CLI's rule: codex's AGENTS.md replay, the old CLI resume caveat,
 *  and a compaction summary in a transcript written before the CLI flagged it
 *  (isCompactSummary). None of these is ever a human's first words. */
function isLegacyPreamble(text: string): boolean {
  const t = text.trimStart()
  return t.startsWith('# AGENTS.md') || t.startsWith('# CLAUDE.md') || t.startsWith('Caveat:')
    || t.startsWith(COMPACT_SUMMARY_PREFIX)
}

/**
 * The CLI's own commands and aliases (commands.ts builtInCommandNames, CLI
 * 2.1.280). A built-in like "/model sonnet" says nothing about the session, so
 * the CLI skips it; a custom command or skill with arguments is a fair title.
 * Refresh when the CLI adds commands; a miss only means one title reads as the
 * command instead of the next message.
 */
const BUILTIN_CLI_COMMANDS = new Set([
  'add-dir', 'advisor', 'agents', 'branch', 'bridge-kick', 'brief', 'btw', 'chrome', 'clear',
  'color', 'commit', 'commit-push-pr', 'compact', 'config', 'context', 'copy', 'cost',
  'desktop', 'diff', 'doctor', 'effort', 'exit', 'export', 'extra-usage', 'fast', 'feedback',
  'files', 'heapdump', 'help', 'hooks', 'ide', 'init', 'init-verifiers', 'insights', 'install',
  'install-github-app', 'install-slack-app', 'keybindings', 'login', 'logout', 'mcp', 'memory',
  'mobile', 'model', 'output-style', 'passes', 'permissions', 'plan', 'plugin', 'pr-comments',
  'privacy-settings', 'rate-limit-options', 'release-notes', 'reload-plugins',
  'remote-control', 'remote-env', 'rename', 'resume', 'review', 'rewind', 'sandbox',
  'security-review', 'session', 'skills', 'stats', 'status', 'statusline', 'stickers',
  'suggestions', 'tag', 'tasks', 'terminal-setup', 'theme', 'think-back', 'thinkback-play',
  'ultraplan', 'ultrareview', 'upgrade', 'usage', 'version', 'vim', 'voice', 'web-setup',
  'fork', 'workflows', 'allowed-tools', 'android', 'app', 'bashes', 'bug', 'checkpoint',
  'continue', 'ios', 'marketplace', 'new', 'plugins', 'quit', 'rc', 'remote', 'reset',
  'settings',
])

/** The body of a text that opens with the walnut-message envelope Walnut writes. */
function walnutEnvelopeBody(text: string): string | undefined {
  const match = /^\s*<walnut-message(?:\s[^>]*)?>([\s\S]*?)<\/walnut-message>/.exec(text)
  // The envelope escapes only the tag's own leading bracket in its body (envelope-kit.ts escapeBody): undo that.
  return match ? match[1].replace(/&lt;(\/?walnut-message)/gi, '<$1').replace(/&amp;lt;(\/?walnut-message)/gi, '&lt;$1') : undefined
}

function extractTag(text: string, tag: string): string | undefined {
  const match = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(text)
  return match ? match[1] : undefined
}

/**
 * One text block through the CLI's first-prompt rule: a slash command becomes
 * "/name args" (none when it has no args), bash-mode input becomes "! cmd", and
 * anything the skip rule matches yields null (keep looking).
 */
function titleFromText(text: string): string | null {
  // Walnut's own message envelope (send-frame.ts) is Walnut's format, not the
  // CLI's: its body is what the sender asked, so it is read through the same
  // rule. A program's run Walnut files (a plugin's claimed import) often opens
  // with one, and the CLI's tag rule alone left it titled "<Engine> session <id>"
  // forever (2026-11-16). Never a recursion past one level: a body that opens
  // with a tag is skipped like any other.
  const envelope = walnutEnvelopeBody(text)
  if (envelope !== undefined) {
    const body = envelope.trim()
    return body && !SKIP_FIRST_PROMPT_PATTERN.test(body) && !isLegacyPreamble(body) ? body : null
  }
  const commandName = extractTag(text, 'command-name')
  if (commandName !== undefined) {
    if (BUILTIN_CLI_COMMANDS.has(commandName.trim().replace(/^\//, ''))) return null
    const args = (extractTag(text, 'command-args') ?? '').trim()
    return args ? commandName.trim() + ' ' + args : null
  }
  const bashInput = extractTag(text, 'bash-input')
  if (bashInput) return '! ' + bashInput
  if (SKIP_FIRST_PROMPT_PATTERN.test(text) || isLegacyPreamble(text)) return null
  return text
}

/** The first title-bearing text of a message, if any. */
function titleFromMessage(message: unknown): string | undefined {
  for (const text of messageTexts(message)) {
    const title = titleFromText(text)
    if (title) return title
  }
  return undefined
}

/**
 * True for text the title rule skips (see titleFromText). Exported so the
 * server can recognise a title an older scanner took from such a line and
 * replace it (one rule, both sides).
 */
export function isSyntheticUserText(text: string): boolean {
  if (titleFromText(text) === null) return true
  // A title an older scanner formatted from a built-in command ("/model x").
  const command = /^\/([a-z][\w-]*)(?:\s|$)/.exec(text.trimStart())
  return command !== null && BUILTIN_CLI_COMMANDS.has(command[1])
}

/** First words of every compaction summary the CLI has ever written. */
const COMPACT_SUMMARY_PREFIX = 'This session is being continued from a previous conversation'

/**
 * The CLI's own first-prompt rule (sessionStorage getFirstMeaningfulUserMessage
 * TextContent): a user line is skipped when it is meta (an injected instruction)
 * or a compaction summary. Titling a session with either produced hundreds of
 * identical "This session is being continued..." rows.
 */
function isTitleBearingUserLine(entry: Record<string, unknown>): boolean {
  return entry.isMeta !== true && entry.isCompactSummary !== true
}

/** The two title lines the CLI appends: user rename beats AI title. */
interface TitleLines {
  customTitle?: string
  aiTitle?: string
}

/**
 * Newest `custom-title` / `ai-title` in a chunk of transcript text. The CLI
 * prefers customTitle over aiTitle regardless of append order, and an empty
 * customTitle is an explicit "cleared" (so the newest value wins, even '').
 */
function findTitleLines(text: string): TitleLines {
  const out: TitleLines = {}
  for (const line of text.split('\n')) {
    if (!line.includes('"custom-title"') && !line.includes('"ai-title"')) continue
    try {
      const entry = JSON.parse(line) as Record<string, unknown>
      if (entry.type === 'custom-title' && typeof entry.customTitle === 'string') {
        out.customTitle = entry.customTitle
      } else if (entry.type === 'ai-title' && typeof entry.aiTitle === 'string' && entry.aiTitle.trim()) {
        out.aiTitle = entry.aiTitle
      }
    } catch { /* partial first line of the chunk — skip */ }
  }
  return out
}

/** CLI display priority: custom-title, then ai-title, then the first prompt.
 *  Tail lines are newer than head lines (custom-title is re-appended on resume). */
function pickClaudeTitle(head: ClaudeHead, tail: TitleLines): { title: string; source?: TitleSource } | undefined {
  const custom = tail.customTitle !== undefined ? tail.customTitle : head.customTitle
  return titleWithSource(custom) ?? titleWithSource(tail.aiTitle ?? head.aiTitle) ?? titleWithSource(head.firstUserText, true)
}

interface ClaudeHead extends TitleLines {
  entrypoint?: string
  /** promptSource of the first user line that has one: the first submitted
   *  prompt (a slash command's expansion lines come before it without one). */
  promptSource?: string
  cwd?: string
  startedAt?: string
  firstUserText?: string
  messageCount: number
  isSidechain: boolean
  /** A Walnut envelope was seen in a user turn or a queued input. */
  walnutDriven: boolean
  /** The history was copied from another session (see FORK_COPY_GAP_MS). */
  forked: boolean
  /** A real model reply was seen (not an API error, not a synthetic stub). */
  replied: boolean
  /** The whole file fit the head budget, so a missing reply is a fact. */
  readWhole: boolean
  /** Opening or reading the file failed: no verdict to remember. */
  readFailed?: boolean
}

/** Why a claude transcript is not an outside session, if it isn't. The fork and
 *  envelope rules apply to program-started sessions only: a person who forks a
 *  Walnut session in a terminal started real outside work, even though the
 *  history they copied carries Walnut's envelopes. 'programmatic' comes last,
 *  so it is never said of a fork, a Walnut-driven run or a probe. */
function claudeNotExternal(head: ClaudeHead): NotExternalReason | undefined {
  const human = isHumanStartedClaude(head.entrypoint, head.promptSource)
  if (head.forked && !human) return 'fork'
  if (head.walnutDriven && !human) return 'walnut-driven'
  if (head.readWhole && !head.replied) return 'no-reply'
  if (!human) return 'programmatic'
  return undefined
}

/**
 * How a fork looks on disk: the CLI logs the queued first input (stamped at
 * fork time) and only then writes the copied chain, whose lines keep the
 * parent's older timestamps. So a first message line that predates a line
 * before it by more than this is copied history, not a session's own start.
 * Measured on one host's 30 days: every recorded Walnut fork (37) matched, and
 * the only other match was a chat-lane fork with no fork link; no plain, cli or
 * desktop session did. Fails open: a CLI that stops writing that order only
 * lets a fork through to the envelope rule.
 */
const FORK_COPY_GAP_MS = 60000

function isRealReply(entry: Record<string, unknown>): boolean {
  if (entry.isApiErrorMessage === true) return false
  const message = entry.message as Record<string, unknown> | undefined
  return !(message && message.model === '<synthetic>')
}

/** humanOnly (the scan): stop as soon as the file shows a program started it,
 *  since nothing else on it matters then. Describe reads on, to say why. */
async function parseClaudeHead(filePath: string, size: number, humanOnly: boolean): Promise<ClaudeHead> {
  const out: ClaudeHead = {
    messageCount: 0, isSidechain: false, walnutDriven: false, forked: false, replied: false,
    readWhole: size <= MAX_HEAD_BYTES,
  }
  let latestBeforeFirstMessage = 0
  let sawMessage = false
  const readable = await walkHeadLines(filePath, size, (entry) => {
    const type = entry.type
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
    if (!sawMessage && Number.isFinite(at)) {
      if (type === 'user' || type === 'assistant' || type === 'system') {
        sawMessage = true
        if (latestBeforeFirstMessage - at > FORK_COPY_GAP_MS) out.forked = true
      } else if (at > latestBeforeFirstMessage) {
        latestBeforeFirstMessage = at
      }
    }
    if (!out.startedAt && typeof entry.timestamp === 'string') out.startedAt = entry.timestamp
    if (!out.cwd && typeof entry.cwd === 'string') out.cwd = entry.cwd
    if (type === 'user' || type === 'assistant') out.messageCount++
    if (type === 'assistant' && !out.replied && isRealReply(entry)) out.replied = true
    // A queued input (a warm-up is enqueued before the fork's first turn) or a
    // user turn carrying a Walnut envelope.
    if (!out.walnutDriven) {
      const texts = type === 'queue-operation' && typeof entry.content === 'string' ? [entry.content]
        : type === 'user' ? messageTexts(entry.message) : []
      if (texts.some(isWalnutEnvelopeText)) out.walnutDriven = true
    }
    if (type === 'user' && !out.entrypoint) {
      out.entrypoint = typeof entry.entrypoint === 'string' ? entry.entrypoint : 'unknown'
      if (entry.isSidechain === true) out.isSidechain = true
    }
    if (type === 'user' && out.promptSource === undefined && typeof entry.promptSource === 'string') {
      out.promptSource = entry.promptSource
    }
    // Stop early only when the file can never be imported. A session a person
    // started MUST keep walking: its title is the first user message further
    // down, and exiting here is what once left imports named "Claude session <id>".
    const human = out.entrypoint !== undefined && isHumanStartedClaude(out.entrypoint, out.promptSource)
    if (humanOnly && out.entrypoint && !human) return true
    // Settled: a program-started fork or Walnut-driven session is never imported.
    if ((out.walnutDriven || out.forked) && out.entrypoint && !human) return true
    if (type === 'user' && !out.firstUserText && isTitleBearingUserLine(entry)) {
      out.firstUserText = titleFromMessage(entry.message)
    }
    // Title lines can sit in the head too: an ai-title written early scrolls
    // out of the tail window on a long session, and the CLI's own readers fall
    // back to the head buffer for exactly that case.
    if (type === 'custom-title' && typeof entry.customTitle === 'string') out.customTitle = entry.customTitle
    if (type === 'ai-title' && typeof entry.aiTitle === 'string' && entry.aiTitle.trim()) out.aiTitle = entry.aiTitle
    // No "all fields found" early exit: a claude user line carries entrypoint +
    // cwd + message all at once, so exiting there would report messageCount=1
    // for a 200-message session. Accepted files read to the head budget, which
    // makes the count exact for normal transcripts and a lower bound for huge
    // ones (it is display-only either way).
    return false
  })
  if (!readable) out.readFailed = true
  return out
}

/**
 * The scan shares the daemon's one event loop with every live session's I/O.
 * Done in one synchronous pass over ~16,000 transcripts (1.6 GB of heads on one
 * host) it held that loop for 17 to 75 s every ten minutes (2026-09-29): a send
 * timed out, the server fell back to a resume and the daemon stopped the live
 * CLI to make room for it. The walk now hands the loop back every SLICE_MS, and
 * reads, stats and lists with async I/O: the Mac's daemon runs inside the server,
 * and its sync stat, readdir and read calls (about 6,000 a scan) were the loop
 * thread's own time (2026-11-25 stall profiles: 6 s of 395 s of loop CPU).
 */
const SLICE_MS = 8

/** A yield point: free inside a slice, otherwise lets timers and sockets run. */
function createPause(): () => Promise<void> {
  let sliceStart = Date.now()
  return async () => {
    if (Date.now() - sliceStart < SLICE_MS) return
    await new Promise<void>((resolve) => setImmediate(resolve))
    sliceStart = Date.now()
  }
}

/**
 * Last scan's verdict per transcript path. A verdict depends only on the
 * file's own bytes (the window, known ids and excluded cwds are applied around
 * it), so an unchanged file keeps it and a steady-state scan is one stat per
 * file: on the host above every one of the 16,000 files was rejected, head
 * read and all, every ten minutes. Each scan rebuilds the map from the files it
 * visits, so it never outgrows the directory, and a restart starts from the kept
 * file (external-scan-verdicts.ts).
 *
 * `final`: a program's transcript or a subagent's (its first user line says so), which no later
 * line can make a person's session: a later scan takes the verdict without a stat while the
 * file is still listed, and stats it again only on a full pass (FULL_STAT_EVERY), which also
 * sees a file replaced under the same name. On the Mac about half of the 13,000 transcripts
 * are such runs, each a stat on every scan.
 */
/** Every this many scans (about an hour) the final verdicts are stat'ed again too. */
const FULL_STAT_EVERY = 6
let scansSinceFullStat = 0
const claudeVerdicts: ClaudeVerdicts = new Map()
const codexHeads: CodexHeads = new Map()

interface ScanTally { scanned: number; parsed: number }

/**
 * A function's source as the rules see it: without the numbers a bundler adds to a name another
 * module also uses (`fs189`, `CHUNK_BYTES3`, `readChunk2`). Those numbers move whenever any module
 * of the build adds or drops such a name, so every land made a new key, dropped every kept verdict
 * and read all 10k transcript heads again after each restart (2026-11-25 on the Mac: each first
 * scan parsed 10,166 of 10,166, one of the server's largest bursts after a restart).
 */
export function withoutBundlerSuffixes(source: string): string {
  return source.replace(/\b([A-Za-z_$][\w$]*?[A-Za-z_$])\d+\b/g, '$1')
}

/**
 * The rules a kept verdict was made by: the source of every function and constant a verdict
 * depends on, so a Walnut that reads a transcript another way never trusts a verdict an older
 * one wrote (the file is dropped whole and every head read again).
 */
let rulesKey: string | null = null
function verdictRules(): string {
  return rulesKey ??= createHash('sha256').update([
    parseClaudeHead, classifyClaude, claudeNotExternal, claudeCandidate, pickClaudeTitle, findTitleLines,
    isTitleBearingUserLine, titleFromMessage, titleFromText, isHumanStartedClaude, isWalnutEnvelopeText,
    isSyntheticUserText, isRealReply, messageTexts, walnutEnvelopeBody, extractTag, isLegacyPreamble, toTitle, squashTitle, titleWithSource, titleFields,
    parseCodexHead, walkHeadLines, readChunk,
  ].map((fn) => withoutBundlerSuffixes(String(fn))).join('\n') + JSON.stringify([
    [...HUMAN_CLAUDE_ENTRYPOINTS], [...HUMAN_CODEX_ORIGINATORS], [...BUILTIN_CLI_COMMANDS], String(SKIP_FIRST_PROMPT_PATTERN),
    WALNUT_ENVELOPE_MARKERS, COMPACT_SUMMARY_PREFIX, FORK_COPY_GAP_MS, CHUNK_BYTES, MAX_HEAD_BYTES, TAIL_BYTES, MAX_TITLE_LEN,
  ])).digest('hex').slice(0, 16)
}

/** For tests: forget the verdicts in memory, as a restart does. */
export function _forgetScanVerdictsForTesting(): void {
  claudeVerdicts.clear()
  codexHeads.clear()
  _forgetLoadedVerdictFilesForTesting()
  scansSinceFullStat = 0
}

/** One claude transcript's verdict from its bytes: its descriptor or null, and
 *  whether the bytes could be read at all (a failed read is not a verdict). */
async function classifyClaude(
  sessionId: string,
  filePath: string,
  stat: fs.Stats,
): Promise<ClaudeVerdict & { readable: boolean }> {
  const head = await parseClaudeHead(filePath, stat.size, true)
  // The first user line decides these for good: appended lines never change them.
  const final = head.isSidechain || (!!head.entrypoint && !isHumanStartedClaude(head.entrypoint, head.promptSource))
  const reject = { candidate: null, readable: !head.readFailed, ...(final ? { final: true as const } : {}) }
  // A sidechain file is a subagent transcript, not a session someone opened.
  if (!head.entrypoint || head.isSidechain) return reject
  if (claudeNotExternal(head)) return reject
  return { candidate: await claudeCandidate(sessionId, filePath, stat, head), readable: true }
}

async function scanClaude(
  homeDir: string,
  cutoff: number,
  known: Set<string>,
  excludedCwds: string[],
  out: ExternalSessionCandidate[],
  tally: ScanTally,
  pause: () => Promise<void>,
): Promise<void> {
  const root = path.join(homeDir, '.claude', 'projects')
  let dirs: string[]
  try { dirs = await fsp.readdir(root) } catch { return }
  const verdicts = new Map<string, FileStamp & ClaudeVerdict>()
  const fullStat = ++scansSinceFullStat >= FULL_STAT_EVERY
  if (fullStat) scansSinceFullStat = 0

  for (const dirName of dirs) {
    await pause()
    const dir = path.join(root, dirName)
    let files: string[]
    try {
      if (!(await fsp.stat(dir)).isDirectory()) continue
      files = await fsp.readdir(dir)
    } catch { continue }

    for (const fileName of files) {
      if (!fileName.endsWith('.jsonl')) continue
      const sessionId = fileName.slice(0, -'.jsonl'.length)
      if (known.has(sessionId)) continue
      await pause()
      const filePath = path.join(dir, fileName)
      const kept = claudeVerdicts.get(filePath)
      if (kept?.final && !fullStat) {
        // Its mtime only grows: one older than the window then may be in it now, never the reverse.
        verdicts.set(filePath, kept)
        if (kept.mtimeMs >= cutoff) tally.scanned++
        continue
      }
      let stat: fs.Stats
      try { stat = await fsp.stat(filePath) } catch { continue }
      if (!stat.isFile() || stat.mtimeMs < cutoff || stat.size === 0) continue
      tally.scanned++

      const stamp = stampOf(stat)
      const prev = claudeVerdicts.get(filePath)
      let candidate: ExternalSessionCandidate | null
      if (prev && sameStamp(prev, stamp)) {
        candidate = prev.candidate
        verdicts.set(filePath, prev)
      } else {
        tally.parsed++
        const fresh = await classifyClaude(sessionId, filePath, stat)
        candidate = fresh.candidate
        if (fresh.readable) verdicts.set(filePath, { ...stamp, candidate, ...(fresh.final ? { final: true as const } : {}) })
      }
      if (candidate && !isExcludedExternalCwd(candidate.cwd, excludedCwds)) out.push({ ...candidate })
    }
  }
  claudeVerdicts.clear()
  for (const [filePath, verdict] of verdicts) claudeVerdicts.set(filePath, verdict)
}

/** The descriptor for one claude transcript whose head is already parsed. */
async function claudeCandidate(sessionId: string, filePath: string, stat: fs.Stats, head: ClaudeHead): Promise<ExternalSessionCandidate> {
  const tail = findTitleLines(await readChunk(filePath, stat.size, TAIL_BYTES, true))
  return {
    sessionId,
    engine: 'claude',
    cwd: head.cwd,
    ...titleFields(pickClaudeTitle(head, tail)),
    origin: head.entrypoint ?? 'unknown',
    startedAt: head.startedAt,
    lastActiveAt: new Date(stat.mtimeMs).toISOString(),
    messageCount: head.messageCount,
    transcriptPath: filePath,
  }
}

export interface CodexHead {
  sessionId?: string
  originator?: string
  cwd?: string
  startedAt?: string
  firstUserText?: string
  messageCount: number
  /** Opening or reading the file failed: no verdict to remember. */
  readFailed?: boolean
}

/** humanOnly (the scan): stop at session_meta when another surface started it. */
async function parseCodexHead(filePath: string, size: number, humanOnly: boolean): Promise<CodexHead> {
  const out: CodexHead = { messageCount: 0 }
  const readable = await walkHeadLines(filePath, size, (entry) => {
    const payload = (entry.payload ?? {}) as Record<string, unknown>
    if (entry.type === 'session_meta') {
      const id = payload.session_id ?? payload.id
      if (typeof id === 'string') out.sessionId = id
      if (typeof payload.originator === 'string') out.originator = payload.originator
      if (typeof payload.cwd === 'string') out.cwd = payload.cwd
      const ts = payload.timestamp ?? entry.timestamp
      if (typeof ts === 'string') out.startedAt = ts
      // session_meta is line 1 and holds everything needed to reject a
      // program's rollout (Walnut's own included): stop before reading its ~22KB
      // of prompt plus the AGENTS.md replay that follows.
      if (humanOnly && out.originator && !HUMAN_CODEX_ORIGINATORS.has(out.originator)) return true
      return false
    }
    if (entry.type === 'event_msg') {
      if (payload.type === 'user_message' || payload.type === 'agent_message') out.messageCount++
      if (payload.type === 'user_message' && !out.firstUserText) {
        const text = typeof payload.message === 'string' ? payload.message : undefined
        if (text) out.firstUserText = titleFromText(text) ?? undefined
      }
      return false
    }
    if (entry.type === 'response_item' && payload.role === 'user' && !out.firstUserText) {
      out.firstUserText = titleFromMessage(payload)
    }
    return false
  })
  if (!readable) out.readFailed = true
  return out
}

function codexCandidate(
  sessionId: string,
  file: { filePath: string; mtimeMs: number },
  head: CodexHead,
): ExternalSessionCandidate {
  return {
    sessionId,
    engine: 'codex',
    cwd: head.cwd,
    ...titleFields(titleWithSource(head.firstUserText, true)),
    origin: head.originator ?? 'unknown',
    startedAt: head.startedAt,
    lastActiveAt: new Date(file.mtimeMs).toISOString(),
    messageCount: head.messageCount,
    transcriptPath: file.filePath,
  }
}

type RolloutFile = FileStamp & { filePath: string }

/** Every codex rollout file under ~/.codex/sessions (a bounded 3-level walk). */
async function listCodexRollouts(homeDir: string, pause: () => Promise<void>): Promise<RolloutFile[]> {
  const root = path.join(homeDir, '.codex', 'sessions')
  const files: RolloutFile[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[]
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      await pause()
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 4) await walk(full, depth + 1)
        continue
      }
      if (!entry.name.endsWith('.jsonl')) continue
      let stat: fs.Stats
      try { stat = await fsp.stat(full) } catch { continue }
      if (!stat.isFile() || stat.size === 0) continue
      files.push({ filePath: full, ...stampOf(stat) })
    }
  }
  await walk(root, 0)
  return files
}

async function scanCodex(
  homeDir: string,
  cutoff: number,
  known: Set<string>,
  excludedCwds: string[],
  out: ExternalSessionCandidate[],
  tally: ScanTally,
  pause: () => Promise<void>,
): Promise<void> {
  // Layout is <year>/<month>/<day>/rollout-*.jsonl — a bounded 3-level walk.
  const files = (await listCodexRollouts(homeDir, pause)).filter((f) => f.mtimeMs >= cutoff)
  tally.scanned += files.length

  // Resume writes a fresh rollout file per session id — newest file wins.
  const byId = new Map<string, ExternalSessionCandidate>()
  const heads = new Map<string, FileStamp & { head: CodexHead }>()
  for (const file of files) {
    await pause()
    const remembered = codexHeads.get(file.filePath)
    let head: CodexHead
    if (remembered && sameStamp(remembered, file)) {
      head = remembered.head
      heads.set(file.filePath, remembered)
    } else {
      tally.parsed++
      head = await parseCodexHead(file.filePath, file.size, true)
      if (!head.readFailed) heads.set(file.filePath, { ...stampOf(file), head })
    }
    if (!head.sessionId || !head.originator) continue
    if (!HUMAN_CODEX_ORIGINATORS.has(head.originator)) continue
    if (known.has(head.sessionId) || isExcludedExternalCwd(head.cwd, excludedCwds)) continue
    const candidate = codexCandidate(head.sessionId, file, head)
    const prev = byId.get(head.sessionId)
    if (!prev || Date.parse(prev.lastActiveAt) < file.mtimeMs) {
      // Keep the earliest start + a title from whichever rollout has one.
      byId.set(head.sessionId, {
        ...candidate,
        startedAt: prev?.startedAt ?? candidate.startedAt,
        title: candidate.title ?? prev?.title,
      })
    } else if (!prev.title && candidate.title) {
      prev.title = candidate.title
    }
  }
  for (const candidate of byId.values()) out.push(candidate)
  codexHeads.clear()
  for (const [filePath, entry] of heads) codexHeads.set(filePath, entry)
}

export interface DescribeExternalSessionsOptions {
  /** Provider session ids to look up (claude UUIDs and/or codex ids). */
  sessionIds: string[]
  /** Stat only: answer each id's last activity (transcript mtime) without
   *  parsing it. The idle sweep asks this before completing anything. */
  activityOnly?: boolean
  /** Test seam: override ~. */
  homeDir?: string
  /** Test seam: override the spawn journal path. */
  spawnJournal?: string
}

/** One located transcript's last activity (activityOnly answers). */
export interface ExternalSessionActivity {
  sessionId: string
  lastActiveAt: string
}

/** Ids looked up per call (the server's per-run caps are at or below this). */
const DESCRIBE_LIMIT = 300

type LocatedFile = { filePath: string; size: number; mtimeMs: number }

/** Find each wanted id's transcript: claude by one readdir per project dir,
 *  codex by rollout suffix (newest rollout wins, resume writes a new one). */
async function locateTranscripts(
  homeDir: string,
  ids: string[],
  pause: () => Promise<void>,
): Promise<Map<string, { engine: 'claude' | 'codex'; file: LocatedFile }>> {
  const wanted = new Set(ids)
  const found = new Map<string, { engine: 'claude' | 'codex'; file: LocatedFile }>()
  const root = path.join(homeDir, '.claude', 'projects')
  let dirs: string[] = []
  // Sorted: the first dir holding an id wins, and bun lists in file system order.
  try { dirs = (await fsp.readdir(root)).sort() } catch { dirs = [] }
  for (const dirName of dirs) {
    if (wanted.size === 0) break
    await pause()
    let names: string[]
    try { names = await fsp.readdir(path.join(root, dirName)) } catch { continue }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const sessionId = name.slice(0, -'.jsonl'.length)
      if (!wanted.has(sessionId)) continue
      const filePath = path.join(root, dirName, name)
      let stat: fs.Stats
      try { stat = await fsp.stat(filePath) } catch { continue }
      if (!stat.isFile() || stat.size === 0) continue
      found.set(sessionId, { engine: 'claude', file: { filePath, size: stat.size, mtimeMs: stat.mtimeMs } })
      wanted.delete(sessionId)
    }
  }
  if (wanted.size > 0) {
    for (const file of await listCodexRollouts(homeDir, pause)) {
      const base = path.basename(file.filePath, '.jsonl')
      for (const sessionId of wanted) {
        if (!base.endsWith('-' + sessionId)) continue
        const prev = found.get(sessionId)
        if (!prev || prev.file.mtimeMs < file.mtimeMs) found.set(sessionId, { engine: 'codex', file })
      }
    }
  }
  return found
}

/**
 * Re-read specific transcripts by session id, regardless of age. The scan is
 * windowed by mtime, so a session imported with a placeholder title whose file
 * has since aged out of the window would otherwise keep that title forever;
 * the server asks for exactly those ids and retitles from the answer. With
 * activityOnly it answers each id's current transcript mtime instead: an
 * imported session someone keeps using in a terminal is never re-scanned (it
 * is known), so this is the only way the server learns it is still alive.
 * Nothing is filtered out: the ids are ones the server asked about (its
 * imports, or sessions a plugin claimed). An id with no transcript is simply
 * absent from the answer. A transcript the scan would have skipped says why in
 * notExternal.
 */
export async function describeExternalSessions(
  options: DescribeExternalSessionsOptions,
): Promise<{ candidates: ExternalSessionCandidate[]; activity: ExternalSessionActivity[] }> {
  const homeDir = options.homeDir ?? os.homedir()
  const ids = [...new Set(options.sessionIds.filter((id) => typeof id === 'string' && id.length > 0))].slice(0, DESCRIBE_LIMIT)
  const candidates: ExternalSessionCandidate[] = []
  const activity: ExternalSessionActivity[] = []
  if (ids.length === 0) return { candidates, activity }
  const spawned = walnutSpawnedIds(homeDir, options.spawnJournal)
  const pause = createPause()
  for (const [sessionId, hit] of await locateTranscripts(homeDir, ids, pause)) {
    await pause()
    if (options.activityOnly) {
      activity.push({ sessionId, lastActiveAt: new Date(hit.file.mtimeMs).toISOString() })
      continue
    }
    if (hit.engine === 'claude') {
      const head = await parseClaudeHead(hit.file.filePath, hit.file.size, false)
      if (head.isSidechain) continue
      let stat: fs.Stats
      try { stat = await fsp.stat(hit.file.filePath) } catch { continue }
      const candidate = await claudeCandidate(sessionId, hit.file.filePath, stat, head)
      candidate.notExternal = spawned.has(sessionId) ? 'walnut-spawned' : (claudeNotExternal(head) ?? null)
      if (spawned.has(sessionId)) candidate.spawnedBy = spawned.get(sessionId)
      candidates.push(candidate)
    } else {
      const head = await parseCodexHead(hit.file.filePath, hit.file.size, false)
      const candidate = codexCandidate(sessionId, hit.file, head)
      candidate.notExternal = spawned.has(sessionId) ? 'walnut-spawned'
        : head.originator && HUMAN_CODEX_ORIGINATORS.has(head.originator) ? null : 'programmatic'
      if (spawned.has(sessionId)) candidate.spawnedBy = spawned.get(sessionId)
      candidates.push(candidate)
    }
  }
  return { candidates, activity }
}

/**
 * Scan this host for sessions started outside Walnut. Pure host-local I/O —
 * safe to call from either daemon twin. It yields to the event loop as it
 * goes (see SLICE_MS), so a caller that must not overlap two scans serializes
 * them itself, as both daemon twins do.
 */
export async function scanExternalSessions(
  options: ScanExternalSessionsOptions,
): Promise<ScanExternalSessionsResult> {
  const homeDir = options.homeDir ?? os.homedir()
  const cutoff = Date.now() - Math.max(0, options.sinceMs)
  const known = new Set(options.knownSessionIds ?? [])
  for (const sid of walnutSpawnedIds(homeDir, options.spawnJournal).keys()) known.add(sid)
  const candidates: ExternalSessionCandidate[] = []

  const tally: ScanTally = { scanned: 0, parsed: 0 }
  const pause = createPause()
  await loadKeptVerdicts(options.verdictFile, verdictRules(), claudeVerdicts, codexHeads)
  const heldBefore = claudeVerdicts.size + codexHeads.size
  await scanClaude(homeDir, cutoff, known, options.excludedCwds ?? [], candidates, tally, pause)
  await scanCodex(homeDir, cutoff, known, options.excludedCwds ?? [], candidates, tally, pause)
  // Written only when a head was read or a file left: a quiet scan writes nothing.
  if (tally.parsed > 0 || claudeVerdicts.size + codexHeads.size !== heldBefore) await saveKeptVerdicts(options.verdictFile, verdictRules(), claudeVerdicts, codexHeads)

  candidates.sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
  const limit = options.limit ?? 200
  const truncated = candidates.length > limit
  return {
    candidates: truncated ? candidates.slice(0, limit) : candidates,
    scanned: tally.scanned,
    parsed: tally.parsed,
    truncated,
  }
}
