/**
 * Guard for the credential rule on the phone (ios-native/Walnut/Core/CredentialText.swift, the port of
 * src/core/credential-text.ts): no title, quote, preview or receipt the iOS app cuts from a message
 * itself carries a code or a password. The server and web half is
 * tests/core/credential-text-writers-ratchet.test.ts; the port's behaviour against the shared cases
 * is ios-native/WalnutTests/CredentialTextTests.swift.
 *
 *   choke points   each phone writer applies the rule in its own body
 *   new members    a Swift function or computed String property named like a preview, snippet,
 *                  excerpt, head, quote, clip, line, title, summary, short or row text that cuts text
 *                  (a prefix, a suffix, a fold of its lines) applies the rule, calls a choke point of
 *                  its file, or is listed below with why its text is no derived copy of a message;
 *                  comments and string literals are set aside before any of it is judged
 *   parity         the port and the server rule read the same case file
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SWIFT_ROOTS = ['ios-native/Walnut', 'ios-native/Shared', 'ios-native/WalnutWidgets', 'ios-native/WalnutShare']
const RULE = /\bCredentialText\.(?:credentialFreeText|credentialFreeHead|withoutCredentials|maskCredentials|writtenTitleWithoutCredentials)\(/

/** Each phone writer, and the function there that applies the rule. */
const CHOKE_POINTS: Array<[file: string, fn: string]> = [
  ['ios-native/Walnut/Views/Org/OrgThreadModel.swift', 'quote'],
  ['ios-native/Walnut/Views/Org/OrgKeysBelow.swift', 'firstWords'],
  ['ios-native/Walnut/Views/Sessions/SavedMessagesStrip.swift', 'oneLine'],
  ['ios-native/Walnut/Views/Shared/ReplyBox.swift', 'clip'],
  ['ios-native/Walnut/Talk/TalkSession.swift', 'preview'],
  ['ios-native/Walnut/API/ModelsWave2.swift', 'rowText'],
  ['ios-native/Walnut/Demo/DemoServerRoutes.swift', 'titleFrom'],
]

/** Functions that cut text under a preview-like name but whose text is no copy of a message the rule protects, and why. */
const NOT_A_MESSAGE_COPY: Record<string, string> = {
  'ios-native/Walnut/API/ModelsInbox.swift#oneLine': 'a letter preview and session or task titles as the server sent them, masked there (human-inbox/preview.ts, putSessionRow, addTask)',
  'ios-native/Walnut/Views/Org/OrgKeysBelow.swift#sentLine': "swaps the last line of fieldLine's text for \"Sent\"; the words of a message in it come from firstWords, which has cleaned them",
  'ios-native/Walnut/Markdown/MarkdownParser.swift#preview': 'a note list preview: a note the user keeps, not a chat message (the rule covers text derived from messages)',
  'ios-native/Walnut/Timeline/TimelineIslandResult.swift#previewText': 'the message an island page drafted, shown under the page until the user reviews and sends it: the message itself',
  'ios-native/Walnut/Views/Chat/MessageRow.swift#clipBubbleText': 'the bubble of the message itself, cut only for layout; Copy copies it whole',
  'ios-native/Walnut/Views/Org/OrgThreadModel.swift#oneLine': 'flattens a text its only caller, quote, has already cleaned',
  'ios-native/Walnut/Views/Org/OrgThreadModel.swift#preview': 'a folded answer drawn in its own card, Expand shows the same text whole; a short answer shows whole unfolded (the web folds by height)',
  'ios-native/Walnut/Views/Settings/RoutineGroups.swift#oneLine': "a routine's run error or delivery summary, not a chat message",
  'ios-native/Walnut/Views/Tasks/GlobalSearchSection.swift#normalizedSnippetText': "only compares the server's search snippet (search.ts extractSnippet masks it) with the title",
  'ios-native/Walnut/Stores/SessionSentRuns.swift#thinkingLine': "a thinking step's first line, in its own turn (the web exempts the same)",
  'ios-native/Walnut/Views/Org/OrgThreadRequestTitle.swift#head': "finds the \"You asked:\" that opens an answer: the line is drawn as that answer's title in its own box, the rest whole under it",
  'ios-native/Walnut/Views/Org/OrgCardTurnFeed.swift#head': 'a comparison key for a live turn, never drawn',
  'ios-native/Walnut/Stores/SessionConversationStore.swift#clipProvisional': 'the live reply itself in its own bubble, cut where the server cuts it',
  'ios-native/Walnut/Core/PeerMessagePresentation.swift#shortLine': "an envelope's sender and the title its sender wrote, not cut from the message",
  'ios-native/Walnut/Core/PeerMessagePresentation.swift#outcomeTitle': "a notice's outcome word",
  'ios-native/Walnut/Core/AttachmentHeaders.swift#dashLines': 'attachment header lines Walnut writes',
  'ios-native/Walnut/API/ModelsWave1.swift#inputSummary': "a tool call's input on its own tool card (the web's tool headers pass logging/redact.ts)",
  'ios-native/Walnut/API/Models.swift#shortModelName': 'a model name',
  'ios-native/Walnut/API/ProjectStartModels.swift#title': 'a project setting name',
  'ios-native/Walnut/Health/HealthSampleEncoder.swift#short': 'health sample names',
  'ios-native/Walnut/Markdown/MarkdownAttributed.swift#appendTaskLine': 'Markdown rendering of the text itself',
  'ios-native/Walnut/Markdown/MarkdownParser.swift#headingParts': 'Markdown rendering of the text itself',
  'ios-native/Walnut/Markdown/MarkdownParser.swift#resolveLineBreakMarks': 'Markdown rendering of the text itself',
  'ios-native/Walnut/Markdown/WysiwygEditor.swift#reindentLine': 'the note editor',
  'ios-native/Walnut/Views/Inbox/LetterBodyDownload.swift#assembledHead': "a letter's HTML document head",
  'ios-native/Walnut/Views/Sessions/Changes/DiffRender.swift#cutLine': 'a file diff line',
  'ios-native/Walnut/Views/Tasks/TaskDetailSheet.swift#commitTitle': 'a task title the user typed, sent to the server, which masks it (task-manager.ts updateTask)',
  'ios-native/Walnut/Views/Chat/MessageRow.swift#firstMeaningfulLine': 'the folded row of a notice in its own chat, Expand shows it whole (the web exempts its collapsed row)',
  'ios-native/Walnut/Views/Settings/RoutineGroups.swift#errorHead': "a routine run's error, not a chat message",
  'ios-native/Walnut/Views/Tasks/TeamStatusModel.swift#waitingLine': "a task's waiting line as the server wrote it",
}

const WORD = '(?:[Pp]review|[Ss]nippet|[Ee]xcerpt|[Hh]ead(?:line)?|[Qq]uote|[Cc]lip|[Oo]neLine|[Ff]irstLine|[Tt]itle|[Ss]ummary|[Ss]hort|[Tt]runcat|[Rr]ow[Tt]ext|Line)'
/** A function, or a computed String property, named like a derived text. */
const NAME = new RegExp(`\\b(?:func\\s+([A-Za-z0-9_]*${WORD}[A-Za-z0-9_]*)\\s*[(<]|var\\s+([A-Za-z0-9_]*${WORD}[A-Za-z0-9_]*)\\s*:\\s*String\\??\\s*\\{)`, 'g')
/** A cut of text: a prefix or suffix, an index moved by a count, a split into lines, words folded onto one line. */
const CUT = /\.prefix\(|\.suffix\(|\.dropFirst\(|offsetBy:|split\(whereSeparator|\.newlines|components\(separatedBy: "\\n"\)|split\(separator: "\\n"|replacingOccurrences\(of: "\\n"/

/**
 * Swift source with its comments and string literals emptied, so neither counts as a call or a brace.
 * A newline literal stays: splitting on it is a cut.
 */
function code(src: string): string {
  return src
    // A raw string opens with `#"` after anything but a quote (`"#"` is a plain string of one `#`).
    .replace(/(?<!["\w])#"[\s\S]*?"#/g, '""')
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"(?:[^"\\\n]|\\.)*"/g, (lit) => (lit === '"\\n"' ? lit : '""'))
    .replace(/\/\/[^\n]*/g, '')
}

function swiftFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swiftFiles(p) : p.endsWith('.swift') ? [p] : []
  })
}

/** The body of the `func` or computed `var` declared at `at` in code(), braces matched. */
function bodyAt(src: string, at: number): string {
  // The body opens at the first brace outside the signature's parentheses (a `= {}` default stays out).
  let open = -1
  let paren = 0
  for (let i = at; i < src.length && open < 0; i++) {
    if (src[i] === '(') paren++
    else if (src[i] === ')') paren--
    else if (src[i] === '{' && paren === 0) open = i
  }
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

/** Every declaration in a file named like a derived text, with its body. */
function declarations(src: string): Array<{ fn: string; body: string }> {
  return [...src.matchAll(NAME)].map((m) => ({ fn: m[1] ?? m[2], body: bodyAt(src, m.index!) }))
}

describe('credential rule on the phone', () => {
  it('every choke point applies the rule in its own body', () => {
    for (const [file, fn] of CHOKE_POINTS) {
      const src = code(fs.readFileSync(path.join(ROOT, file), 'utf8'))
      const at = src.search(new RegExp(`\\b(?:func\\s+${fn}\\s*[(<]|var\\s+${fn}\\s*:)`))
      expect(at, `${file} has no func or var ${fn}`).toBeGreaterThanOrEqual(0)
      expect(RULE.test(bodyAt(src, at)), `${file} ${fn} does not apply CredentialText`).toBe(true)
    }
  })

  it('a new Swift function that cuts a preview from text applies the rule or says why not', () => {
    const files = SWIFT_ROOTS.flatMap((d) => swiftFiles(path.join(ROOT, d)))
    expect(files.length).toBeGreaterThan(100)
    const found = new Set<string>()
    const missing: string[] = []
    for (const f of files) {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      const chokes = CHOKE_POINTS.filter(([file]) => file === rel).map(([, fn]) => fn)
      for (const { fn, body } of declarations(code(fs.readFileSync(f, 'utf8')))) {
        if (!CUT.test(body)) continue
        const key = `${rel}#${fn}`
        found.add(key)
        const applies = RULE.test(body) || chokes.some((c) => c !== fn && new RegExp(`\\b${c}\\b`).test(body))
        if (!applies && !NOT_A_MESSAGE_COPY[key]) missing.push(key)
      }
    }
    // The scan still sees the writers it guards (a renamed function would hide from it).
    for (const known of [
      'ios-native/Walnut/Views/Sessions/SavedMessagesStrip.swift#snippet',
      'ios-native/Walnut/Talk/TalkSession.swift#preview',
      'ios-native/Walnut/Views/Shared/ReplyBox.swift#clip',
      'ios-native/Walnut/Demo/DemoServerRoutes.swift#titleFrom',
    ]) expect([...found]).toContain(known)
    expect(missing, 'apply CredentialText.credentialFreeHead, or list it in NOT_A_MESSAGE_COPY with why').toEqual([])
    // An exemption whose function is gone or no longer cuts text goes too.
    expect(Object.keys(NOT_A_MESSAGE_COPY).filter((k) => !found.has(k))).toEqual([])
  })

  it('the scan sees a computed property, an overload, a default closure and a brace in a string', () => {
    const src = code([
      'var rowPreview: String { text.prefix(20) }',
      'func clip(_ a: Int) -> String { "" }',
      'func clip(_ s: String, done: () -> Void = {}) -> String { let x = "}"; return String(s.prefix(9)) }',
    ].join('\n'))
    const cut = declarations(src).filter((d) => CUT.test(d.body)).map((d) => d.fn)
    expect(cut).toEqual(['rowPreview', 'clip'])
  })

  it('the port reads the case file the server rule answers', () => {
    const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/credential-text-cases.json'), 'utf8'))
    expect(cases.maskCredentials.length).toBeGreaterThan(10)
    const swiftTest = fs.readFileSync(path.join(ROOT, 'ios-native/WalnutTests/CredentialTextTests.swift'), 'utf8')
    expect(swiftTest).toContain('tests/fixtures/credential-text-cases.json')
    const port = fs.readFileSync(path.join(ROOT, 'ios-native/Walnut/Core/CredentialText.swift'), 'utf8')
    expect(port).toContain('src/core/credential-text.ts')
  })
})
