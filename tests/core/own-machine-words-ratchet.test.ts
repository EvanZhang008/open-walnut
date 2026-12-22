/**
 * The server's own machine is named by its platform (src/core/own-machine.ts): "this Mac" on macOS,
 * "this computer" anywhere else. The leader was always a Mac until a leader switch could move it to
 * a Linux box (docs/reference/leader-switch.md), and words that named the server's machine (host
 * `__local__`, `local`, no host) "this Mac" were then false there (2026-11-29: 38 such places, 12
 * on the task move's path).
 *
 * The class: a literal "this Mac" (any case) in a string or JSX text of src/** or web/src/**,
 * read by the TypeScript parser (comments never count). Each file that still has one is listed
 * below with why it stays and each literal it keeps (a snippet around the words); a new one fails
 * until it uses the helper (server: thisMachine / thisMachineLabel / hostWords; web console:
 * localHostWords / localHostLabel in web/src/utils/host-display-label.ts) or is listed with a
 * reason. The literals are compared, not only counted: one that goes for another (the same count)
 * fails too. A row may only shrink: a literal that goes leaves its row. Never add one to pass.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SCANNED = ['src', 'web/src']
/** The helper itself, which holds the words. */
const HELPER = 'src/core/own-machine.ts'
const WORDS = /\bthis mac\b/i

const MAC_ONLY = 'a feature only macOS has (Keychain, Screen Time, Full Disk Access, call detection, TCC prompts, the Command Line Tools, Local Network privacy, Homebrew, a Mac shared by two Walnuts): the server is a Mac whenever it shows'
const TIMELINE = 'the day timeline and time report: built from macOS Screen Time and call detection, so they exist only on a Mac'
const LOG = 'a log line, read in Walnut\'s own logs by whoever debugs it, not a sentence a person reads in Walnut'
const STATIC = 'static text (a tool description, CLI help, a registry row, a policy description) read by agents and generated into docs: it must read the same on every machine that builds it'
const CALLER_SIDE = 'written by the caller\'s own process (the CLI or MCP server, often on another machine) before the server answers, so the server\'s platform is not known there (src/ops/answer-platform.ts covers answers only)'
const MAC_TOOLS = 'work that stays because it needs macOS tools (Xcode, simulators): it stays only where the server is a Mac (hosts/mac-tools-place.ts macToolsMustLeave), elsewhere it goes to a Mac host or does not start, so the words are true wherever they show'
const STORED = 'a stored project name (where imported sessions land): naming it by platform would split one project in two after a leader switch'
const INPUT = 'words a person may type to name this machine, matched as input; "this computer" is accepted beside it'
const THE_MAC = 'a letter or conflict reason that names the leader "the Mac" throughout; one phrase changed alone would read half-changed'
const GITIGNORE = 'comment lines of the data folder\'s .gitignore, written the same on every machine so the file never flips between them'
const EXPERIMENTS = 'the experiments registry\'s text (Settings lists it; summaries capped at 120 characters): static, and the experiments it names are Mac features (screen sharing detection, Apple Silicon voice, the extension browser) or what they do on the Mac that leads'
const WEB_MAC_ONLY = 'a console pane about a macOS-only feature (Keychain unlock, macOS Calendar accounts, audio capture, the macOS Access pane, Now Playing media control, Apple Silicon voice models, Rosetta, macOS notifications)'

/** Each file that keeps such a literal, why, and each literal it keeps (snippet() of its text, in order). */
const ROWS: Array<[string, string, string[]]> = [
  ['src/core/companion-build/mac.ts', LOG, ['companion build: this Mac\'s build is held; an earlier o']],
  ['src/core/experimental.ts', EXPERIMENTS, ['While this Mac shares or records its screen', 'While this Mac shares or records its screen,', 'Your paired phone reaches this Mac from anywhere, end to end enc', 'answers in one local voice on this Mac (Apple Silicon, about 2.5 GB', 'ish answers with Qwen3-TTS on this Mac, in one male voice of standar', 'y itself in the background on this Mac, in the profile the extension']],
  ['src/core/hooks/daemon-policies.ts', STATIC, ['t, so it keeps retrying while this Mac is asleep or the SSH tunnel i']],
  ['src/core/host-server/manager.ts', LOG, ['pushed; a new ask there needs this Mac']],
  ['src/core/hosts/placement.ts', MAC_TOOLS, ['it needs this Mac\'s tools']],
  ['src/core/human-inbox/credential-ask.ts', INPUT, ['this Mac']],
  ['src/core/human-inbox/walnut-letters/local-network-blocked.ts', MAC_ONLY, ['lnut cannot reach machines on this Mac\'s local network. SSH hosts at']],
  ['src/core/human-inbox/walnut-letters/offline-conflict.ts', THE_MAC, ['vice is kept as plain text in this Mac\'s conflict log, `']],
  ['src/core/net/net-invites.ts', LOG, ['net: a machine joined this Mac']],
  ['src/core/offline-handover.ts', LOG, ['handover: a record of a kind this Mac does not know is left on the', 'e handover: a stop made while this Mac was away is recorded']],
  ['src/core/offline-merge/apply-agent-memory.ts', THE_MAC, ['ORY.md was replaced away from this Mac over a version it no longer h']],
  ['src/core/offline-merge/apply-session.ts', LOG, ['an ask the host started while this Mac was away', 'offline handover: a session this Mac did not adopt was asked to en', 'offline handover: a session this Mac did not adopt could not be as', 'ne run the host started while this Mac was away', 'sk a plugin job created while this Mac was away']],
  ['src/core/offline-merge/journal-fill.ts', LOG, ['full or refused writes while this Mac was away']],
  ['src/core/peers/capability-router.ts', CALLER_SIDE, ['only available to sessions on this Mac']],
  ['src/core/permissions/darwin-fda.ts', MAC_ONLY, ['numbers your iPhone syncs to this Mac, and keep']],
  ['src/core/permissions/fda-rows.ts', MAC_ONLY, ['Devices, so its numbers reach this Mac.']],
  ['src/core/routines/run-placement.ts', MAC_TOOLS, ['it needs this Mac\'s tools']],
  ['src/core/session-channel/revoked-reach.ts', STATIC, ['frames for this Mac\'s own Walnut server link or a', 'ols, not a hostile process on this Mac']],
  ['src/core/sessions/external-session-import.ts', STORED, ['Imported from this Mac']],
  ['src/core/sessions/start-placement.ts', MAC_TOOLS, ['it needs this Mac\'s tools']],
  ['src/core/tailscale-install.ts', MAC_ONLY, ['Homebrew is not installed on this Mac; get Tailscale from the App S', 'scale is already installed on this Mac.']],
  ['src/core/time-tracking/timeline/core-sources.ts', TIMELINE, ['calls are recorded on this Mac while outside activity is on;', 'Places is off: no visits on this Mac (Walnut on the iPhone records', 'Calls (call apps on this Mac)']],
  ['src/core/vault/background.ts', MAC_ONLY, ['This Mac (keychain, at start)', 'passwords unlocked from this Mac\'s keychain at start']],
  ['src/core/vault/keychain-secret.ts', MAC_ONLY, ['d the person chose to keep in this Mac\'s keychain']],
  ['src/core/vault/keychain-unlock.ts', MAC_ONLY, ['This Mac\'s keychain holds no "']],
  ['src/core/vault/sources/bitwarden/run.ts', MAC_ONLY, ['This Mac (Bitwarden sync)']],
  ['src/integrations/cloud-bridge-config.ts', LOG, ['ridge: the companion recorded this Mac as its owner', 'e: the companion did not take this Mac as its owner', 'n refused a machine token for this Mac']],
  ['src/integrations/git-sync.ts', GITIGNORE, ['personal health data stays on this Mac. # ROOT-ANCHORED: a note fold']],
  ['src/lib/caller-origin.ts', CALLER_SIDE, ['only available to sessions on this Mac', 'only available to sessions on this Mac']],
  ['src/ops/engine-switch.ts', STATIC, ['a host alias, or "local" for this Mac', 'Every host work can run on (this Mac and each enabled host): load']],
  ['src/ops/executor.ts', CALLER_SIDE, ['only available to sessions on this Mac']],
  ['src/ops/health.ts', STATIC, ['serves it only to sessions on this Mac and never syncs or relays the', '\'s zone could not be read and this Mac\'s was used; a health section']],
  ['src/ops/host-bridge-token.ts', STATIC, ['host_list (404 unknown_host), this Mac\'s own or the cloud box\'s toke']],
  ['src/ops/mcp.ts', STATIC, ['read; all: also mcp_call from this Mac;', 's: all` in mcp_servers). From this Mac only. If the answer times out']],
  ['src/ops/origin-policy.ts', CALLER_SIDE, ['runs only for callers on this Mac.']],
  ['src/ops/places.ts', STATIC, ['serves it only to sessions on this Mac and never syncs or relays it;', 'ported state, how many visits this Mac holds, the first and last, an', 'Labels stay on this Mac; places_status lists them.']],
  ['src/ops/time.ts', TIMELINE, ['call on this Mac (overlaps screen time, never', 'attendance` from the calls on this Mac:', 'rt. Places and health stay on this Mac: summarise ("gym 1h05"), neve', 'only available to sessions on this Mac', 'answer; never guess. Kept on this Mac.', 'Meeting answers are kept on this Mac, so they can only be set by s']],
  ['src/ops/transfer.ts', STATIC, ['t runs work on, one row each (this Mac first): alias, label, whether']],
  ['src/providers/daemon-busy-retry.ts', STATIC, ['this Mac: startManagedUpdate notes a b']],
  ['src/providers/daemon-connection.ts', LOG, ['ne runs on this host wait for this Mac', 'DaemonConnection: what this Mac sends no longer reaches the d', 'box daemon lacks capabilities this Mac expects; using it as is', 'rk machine lacks capabilities this Mac expects; using it as is']],
  ['src/providers/daemon-update-behind.ts', STATIC, ['P turns and host_exec runs on this Mac no longer hold the upgrade', 'open ACP turns on this Mac', 'k and did not stay serving on this Mac: the running build keeps serv', 'P turns and host_exec runs on this Mac no longer hold the upgrade', 'host_exec runs on this Mac']],
  ['src/providers/daemon-update-paths.ts', STATIC, ['in `cloud-tunnel-daemon.ts`); this Mac runs a different build, and r']],
  ['src/providers/host-exec-core.ts', MAC_ONLY, ['this Mac', 'this Mac']],
  ['src/providers/host-exec-script.ts', MAC_ONLY, ['this Mac']],
  ['src/providers/mac-shared-slot.ts', MAC_ONLY, ['the Walnut server dir on this Mac (', 'the Walnut server dir on this Mac (']],
  ['src/providers/mcp-cli-args.ts', STATIC, ['d all of them (sessions: all, this Mac only). Writes a plugin keeps']],
  ['src/web/middleware/health-access.ts', LOG, ['request refused: not this Mac']],
  ['src/web/routes/devices.ts', LOG, ['devices: this Mac unpaired itself from the clou']],
  ['src/web/routes/time-report.ts', TIMELINE, [', FaceTime) holding a call on this Mac, from macOS power assertions:']],
  ['src/web/routes/time-timeline.ts', TIMELINE, ['only available to sessions on this Mac']],
  ['web/src/components/approvals/ApprovalPrompts.tsx', WEB_MAC_ONLY, ['so approvals do not pop up on this Mac.']],
  ['web/src/components/apps-page/builtin-apps.ts', WEB_MAC_ONLY, ['Every calendar on this Mac']],
  ['web/src/components/layout/app-update-logic.ts', WEB_MAC_ONLY, ['This Mac has Apple silicon, but Walnut']],
  ['web/src/components/settings/core-settings-registry.tsx', WEB_MAC_ONLY, ['Recording audio on this Mac for transcripts.', 'macOS allows Walnut to do on this Mac.']],
  ['web/src/components/settings/sections/AudioCaptureSection.tsx', WEB_MAC_ONLY, ['Checking whether this Mac can record...']],
  ['web/src/components/settings/sections/CalendarMailAccounts.tsx', WEB_MAC_ONLY, ['t\'s calendar comes in through this Mac when the Mac has that account', 'alnut reads calendars through this Mac, so a mail account\'s calendar']],
  ['web/src/components/settings/sections/CalendarSection.tsx', WEB_MAC_ONLY, ['No calendars on this Mac yet']],
  ['web/src/components/settings/sections/PasswordSourcesGroup.tsx', WEB_MAC_ONLY, ['SSION from its environment or this Mac\'s keychain; the export never', 'hile Passwords is unlocked or this Mac\'s keychain can unlock it.']],
  ['web/src/components/settings/sections/PasswordsSection.tsx', WEB_MAC_ONLY, ['Unlock with this Mac\'s keychain']],
  ['web/src/components/settings/sections/SttSection.tsx', WEB_MAC_ONLY, ['Pauses music and video on this Mac while you dictate, then plays']],
  ['web/src/components/settings/sections/calendar-mail-accounts.ts', WEB_MAC_ONLY, ['This Mac has a']],
  ['web/src/components/settings/sections/stt-setup-plan.ts', WEB_MAC_ONLY, ['Runs on this Mac (Apple Silicon), with a Pytho']],
]

/** A literal as its row names it: its text, white space folded, 30 characters each side of the words. */
function snippet(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  const i = t.search(WORDS)
  return t.slice(Math.max(0, i - 30), i + 8 + 30).trim()
}

/** The literal nodes of `text` that say "this Mac": a string, a template's piece, JSX text. */
function macLiterals(file: string, text: string): Array<{ line: number; text: string }> {
  if (!WORDS.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Array<{ line: number; text: string }> = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      if (WORDS.test(node.text)) out.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, text: snippet(node.text) })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.d\.ts$|\.test\.tsx?$/.test(entry.name)) out.push(p)
  }
  return out
}

/** What is in `have` and not in `listed`, each listed text taking one (a multiset difference). */
function notIn<T>(have: T[], listed: string[], text: (x: T) => string): T[] {
  const left = [...listed]
  return have.filter((x) => { const i = left.indexOf(text(x)); if (i < 0) return true; left.splice(i, 1); return false })
}

/** Every file with such a literal, and where. */
function scan(): Map<string, Array<{ line: number; text: string }>> {
  const found = new Map<string, Array<{ line: number; text: string }>>()
  for (const dir of SCANNED) {
    for (const file of sourceFiles(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      if (rel === HELPER) continue
      const hits = macLiterals(rel, fs.readFileSync(file, 'utf8'))
      if (hits.length > 0) found.set(rel, hits)
    }
  }
  return found
}

describe('a literal "this Mac" names the server\'s machine only through core/own-machine.ts', () => {
  const found = scan()
  const rows = new Map(ROWS.map(([file, why, literals]) => [file, { why, literals }]))

  it('finds what it looks for: a string, a template piece and JSX text count; a comment does not', () => {
    const src = [
      "const a = 'stays on this Mac'",
      'const b = `moved to ${x}, then this Mac`',
      'const c = <p>This Mac is away</p>',
      '// this Mac in a comment',
      "const d = 'this machine'",
    ].join('\n')
    expect(macLiterals('probe.tsx', src).map((h) => h.line)).toEqual([1, 2, 3])
  })

  it('a literal swapped for another fails though the count is the same, and a repeated one needs its own entry', () => {
    const hits = macLiterals('probe.ts', "const a = 'stays on this Mac'\nconst b = 'moved off this Mac'")
    expect(notIn(hits, ['stays on this Mac', 'stays on this Mac'], (h) => h.text).map((h) => h.text)).toEqual(['moved off this Mac'])
    const twice = macLiterals('probe.ts', "const a = 'stays on this Mac'\nconst b = 'stays on this Mac'")
    expect(notIn(twice, ['stays on this Mac'], (h) => h.text).map((h) => h.line)).toEqual([2])
  })

  it('no file has a literal its row does not list (a new or changed one uses the helper, or is listed with why)', () => {
    const extra = [...found].flatMap(([file, hits]) => notIn(hits, rows.get(file)?.literals ?? [], (h) => h.text).map((h) => `${file}:${h.line} "${h.text}"`))
    expect(extra, 'use thisMachine() / localHostWords() (core/own-machine.ts), or list the literal with why').toEqual([])
  })

  it('every listed literal is still there (one that goes leaves its row)', () => {
    const stale = ROWS.flatMap(([file, , literals]) => notIn(literals, (found.get(file) ?? []).map((h) => h.text), (l) => l).map((l) => `${file}: "${l}"`))
    expect(stale, 'remove the literal from its row (or the row)').toEqual([])
  })

  it('every row says why it stays and lists what it keeps', () => {
    expect(ROWS.filter(([, why, literals]) => why.trim().length < 40 || literals.length === 0).map(([file]) => file)).toEqual([])
    expect(new Set(ROWS.map(([file]) => file)).size).toBe(ROWS.length)
  })
})
