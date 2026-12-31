/**
 * The places on a machine that hold the user's conversations: an engine's own transcripts and
 * Walnut's session, stream, thread, search and voice stores. One list, read by the hook that
 * refuses an agent's bulk read of them (transcript-read-guard-hook.ts). A ratchet
 * (tests/providers/conversation-stores-ratchet.test.ts) checks every entry of Walnut's home
 * manifest (src/core/home-manifest/) that may hold conversation text against this list.
 *
 * Each `re` is a POSIX ERE (awk) for the store's path inside a word of text. It uses no
 * backslash (`[.]` for a dot, `[$]` for a dollar) so it can ride an awk string literal as it is.
 * A match that starts with a letter or a dot counts only after `/`, `:` (scp host:path) or a quote
 * (a path built in code), or at the start of a word in the home directory; one that starts with
 * `$` (a variable) or a quote counts anywhere.
 */
import path from 'node:path'
import { serviceSet } from './service-set.js'

export interface ConversationStore {
  id: string
  /** POSIX ERE for the store's path inside a word, see above. */
  re: string
  /** One file that holds many conversations (a prompt history, a database): any read of it is bulk. */
  whole?: boolean
  /** The pattern ends inside a file name (`chat-history` for `chat-history-main.json`). */
  namePrefix?: boolean
  /** Claude Code's projects tree, where `<project>/memory/` holds agent memory notes, not transcripts. */
  claudeProjects?: boolean
  /**
   * An engine's own store, which lives under a home: `/tmp/probe/.claude/projects` is not one (a
   * test's made-up data, which the refusal asks for). Walnut's stores have no such mark: a data
   * copy under /tmp (an ephemeral server's) holds real conversations.
   */
  underHome?: boolean
  /** A path built in code from parts: counts only when the part before is a home (join(home, ...)), never a temp base. */
  joined?: boolean
}

/** The name of a service set's install root (`walnuts/<id>/<name>`), where its Walnut server keeps its session streams. */
export const SET_SERVER_DIR = path.basename(serviceSet('linux', '/h', '0123456789abcdef', { runtimeDir: '/h/rt', uid: 0 }).installRoot)

/**
 * A Walnut home or log dir: ~/.open-walnut, /tmp/open-walnut, ~/.cache/open-walnut, a test or
 * ephemeral copy (/tmp/open-walnut-eph-1), $OPEN_WALNUT_HOME, and a host server's data and run dirs
 * (~/.open-walnut-host/data, run, and walnuts/<id>/data, run: core/host-server/install.ts), and a
 * service set's Walnut server dir (walnuts/<id>/ plus its install root's name, with its streams:
 * service-set.ts). The rest
 * of ~/.open-walnut-host is the host server's own program, config, logs and uploads: never a store.
 */
const W = String.raw`([.]?open-walnut[^/ ]*|[$][{]?OPEN_WALNUT_HOME[}]?|[.]open-walnut-host/(walnuts/[^/ ]+/(data|run|${SET_SERVER_DIR})|data|run))`

export const CONVERSATION_STORES: readonly ConversationStore[] = [
  // Claude Code.
  // ~/.claude, and a second config folder beside it (~/.claude-work).
  { id: 'claude-transcripts', re: String.raw`[.]claude[^/ '\"]*/projects`, claudeProjects: true, underHome: true },
  { id: 'claude-transcripts-config-dir', re: String.raw`[$][{]?CLAUDE_CONFIG_DIR[}]?/projects`, claudeProjects: true },
  // A path built in code from parts: os.path.join(home, '.claude', 'projects'), Path.home() / '.claude' / 'projects'.
  { id: 'claude-transcripts-joined', re: String.raw`['\"][.]claude['\"][ \t]*[,/+][ \t]*['\"]/?projects`, claudeProjects: true, joined: true },
  { id: 'claude-prompt-history', re: String.raw`[.]claude/history[.]jsonl`, whole: true, underHome: true },
  // Other engines Walnut runs (their CLIs' default stores).
  { id: 'codex-sessions', re: String.raw`[.]codex/(archived_)?sessions`, underHome: true },
  { id: 'codex-history', re: String.raw`[.]codex/(history[.]jsonl|session_index[.]jsonl|thread_history[^/ ]*)`, whole: true, underHome: true },
  { id: 'gemini-chats', re: String.raw`[.]gemini/tmp`, underHome: true },
  { id: 'goose-sessions', re: String.raw`goose/sessions`, underHome: true },
  { id: 'opencode-storage', re: String.raw`opencode/(storage|project)`, underHome: true },
  { id: 'pi-sessions', re: String.raw`[.]pi/agent/sessions`, underHome: true },
  // Walnut: session streams (the log dir's, the Walnut server's in tmp/, archived ones, the old place).
  { id: 'walnut-streams', re: `${W}(/tmp|/tasks/archive)?/streams` },
  { id: 'walnut-streams-legacy', re: String.raw`open-walnut-streams` },
  { id: 'walnut-turn-snapshots', re: `${W}/turn-snapshots` },
  // Sessions: sessions.sqlite (whole), sessions/ (projections, transcript tails), memory/sessions; sessions.json (metadata) is one file.
  { id: 'walnut-sessions', re: `${W}(/memory)?/sessions`, namePrefix: true },
  { id: 'walnut-threads', re: `${W}/org/threads`, namePrefix: true },
  { id: 'walnut-thread-search', re: `${W}/cache/thread-search`, namePrefix: true, whole: true },
  { id: 'walnut-search-index', re: `${W}/(cache/)?search(-replica)?[.]sqlite`, whole: true },
  { id: 'walnut-conversations', re: `${W}/(conversation|local/ai|local/pod-messages)`, namePrefix: true },
  { id: 'walnut-chat-history', re: `${W}/chat-history`, namePrefix: true, whole: true },
  { id: 'walnut-user-asks', re: `${W}/(user-asks|side-questions)` },
  // Voice: the user's spoken words, as audio and text (stt-debug and recordings: older places).
  { id: 'walnut-voice', re: `${W}/(voice-archive|tmp/stt-recordings|tmp/stt-takes|tmp/recordings|recordings|stt-debug)` },
  { id: 'walnut-history-caches', re: `${W}/cache/(transcripts|history|projections|host-answers|threads-before-wip-here)`, namePrefix: true },
  { id: 'walnut-host-journals', re: `${W}(/tmp)?/offline-host` },
  // What is kept of the pods tasks ran in: their transcripts, and the files they delivered.
  { id: 'walnut-pods-saved', re: `${W}/pods-saved` },
  // Copies of a whole Walnut's stores: a follower's, a host's, another machine's.
  { id: 'walnut-replicas', re: `${W}/(cache/replica|tmp/host-replica)` },
]

/**
 * The first path component of each store as it reads from inside its parent (`cd ~/.claude`, then
 * `grep -r x projects`): a word starting with one of these, inside a parent, names a store.
 */
export const STORE_TAILS = String.raw`^([.]/)?(projects|history[.]jsonl|sessions|archived_sessions|streams|tmp/streams|turn-snapshots|org/threads|conversation|chat-history|memory/sessions|cache/(transcripts|history|projections|host-answers|threads-before-wip-here|thread-search|replica|search)|search[.]sqlite|user-asks|side-questions|voice-archive|local/ai|local/pod-messages|offline-host|tmp/(streams|stt-recordings|recordings|offline-host|host-replica)|walnuts)`
