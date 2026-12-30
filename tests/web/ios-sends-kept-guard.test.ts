/**
 * Guard: every place the phone sends a person's words to an agent keeps them until a server has
 * them, or gives them back to the person to send again.
 *
 * 2026-11-25: with the Mac unreachable, a note sent from the Action Button failed and was lost,
 * with no saved copy and no way to send it again. The Action Button's note met a 501 on
 * `/org/main` and then a 503 for the CEO's session, and read as a refusal nothing sent again; a
 * words-only send on a session page lived only in memory, so an app that ended lost it. The rule
 * now: either the server holds the words (the companion's queue), or the phone keeps them (on disk,
 * in the box they were typed in, or as the button tapped) with a way to send them again.
 *
 * Each call below is one way out of the phone for words, listed with how its words are kept. A new
 * call (a new file, or another call in a listed file) fails here until it is listed with how it
 * keeps its words; a call that went lowers its count. The server half is
 * tests/web/routes/cloud-send-503-ratchet.test.ts.
 *
 * Words the server HOLDS (a 202 `queued`) are the server's only until it lets them go after a
 * day unsent (`send_expired`); the phone follows each up and puts it back where it was typed
 * (`HeldSessionSends`), and every session send's receipt is built in one place that notes it. A
 * sender with a box of its own names it before it sends (`HeldSessionSends.expect`).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const APP = path.join(ROOT, 'ios-native')
/** Where the calls are defined, or a demo server answers them: no person's send there. */
const SKIP = [/\/Walnut\/API\//, /\/Walnut\/Demo\//, /\/WalnutTests\//, /\/WalnutUITests\//]

/** The API calls that carry a person's words to an agent. */
const SENDS = [
  'sendSessionMessage', 'sendMessage', 'joinMessage', 'launchSession', 'launchAsk', 'startTask',
  'replyToLetter', 'answerLetter', 'answerBoardChoice', 'sendThreadFollowUp', 'askSideQuestion', 'answerConversationQuestion',
  'contentCeo', 'talkSend', 'talkLaunch', 'respondSessionPermission',
]

type Kept = { count: number; how: string }
/** `<call> <file>` → how many calls there are, and how their words are kept. */
const KEPT: Record<string, Kept> = {
  'sendSessionMessage Walnut/Stores/SessionConversationStore.swift': {
    count: 1, how: 'every send on disk until accepted (PendingFileSends, words alone too), put back when the page opens, retried on the ladder, then "Not sent - tap to retry"',
  },
  'sendSessionMessage Walnut/Stores/VoiceCentralFollow.swift': {
    count: 1, how: 'voice mode, to the session Main moved to: on disk until accepted (PendingFileSends of that session), then the voice panel keeps them on disk with Send again, same message id',
  },
  'talkSend Walnut/Talk/TalkMainSender.swift': {
    count: 1, how: 'the Action Button take is on disk first (TalkOutbox); the Mac away waits and goes out by itself with no try limit (TalkReason.waitsForTheMac); one the server held comes back to the list if it is never delivered (HeldSessionSends, origin .talk)',
  },
  'talkLaunch Walnut/Talk/TalkMainSender.swift': { count: 1, how: 'the same take on disk (TalkOutbox); a start whose answer was lost says it may have arrived' },
  'sendMessage Walnut/Stores/ChatStore.swift': {
    count: 1, how: 'a direct send on disk until accepted (PendingFileSends under its chat key), back as "tap to retry"; banked sends in the durable queue',
  },
  'joinMessage Walnut/Stores/ChatStore.swift': { count: 1, how: 'a send into the running turn goes back in the durable queue when the turn cannot take it, else a failed bubble' },
  'answerConversationQuestion Walnut/Stores/ChatStore.swift': { count: 1, how: 'the answer stays in the composer when it is not taken' },
  'launchSession Walnut/Views/Sessions/NewSessionChatView.swift': { count: 1, how: 'the first message is kept (NewSessionLaunchWords) and given back to the composer on a refusal' },
  'launchSession Walnut/Views/Sessions/NewSessionSheet.swift': { count: 1, how: 'the sheet stays open with its first message on a failure' },
  'launchAsk Walnut/Views/Chat/ChatView.swift': { count: 2, how: 'a node\'s first words are kept per node (orgFirstMessageKey) until its chat starts' },
  'startTask Walnut/Views/Chat/ChatView.swift': { count: 1, how: 'the same per-node first words (orgFirstMessageKey)' },
  'replyToLetter Walnut/Stores/LetterReplyStore.swift': { count: 2, how: 'pending replies on disk with Retry under the same clientId; the companion holds them for the Mac' },
  'replyToLetter Walnut/Views/Tasks/ActionNeededView.swift': { count: 1, how: 'the reply box keeps its words on a failure (failureNote), same clientId on the next try' },
  'replyToLetter Walnut/Views/Org/OrgDecisionAck.swift': { count: 1, how: 'Acknowledge on a letter\'s decision, a fixed sentence and no words of his: on a failure the decision waits again and says "Not sent", same client id on the next try from any screen' },
  'answerLetter Walnut/Stores/InboxStore.swift': { count: 1, how: 'an option tapped: on a failure the buttons stay armed to tap again' },
  'answerLetter Walnut/Views/Tasks/ActionNeededView.swift': { count: 1, how: 'an option tapped: the item reopens with "Not sent. Try again."' },
  'sendSessionMessage Walnut/Views/Tasks/ActionNeededView.swift': { count: 1, how: 'one helper (sendToSession) for words and options: the reply box keeps the words (failureNote); an option: the item reopens with "Not sent. Try again."; the same message id on the next try (SendAttemptIds)' },
  'respondSessionPermission Walnut/Views/Tasks/ActionNeededView.swift': { count: 3, how: 'the reply box keeps its words, or the item reopens' },
  'respondSessionPermission Walnut/Stores/SessionLifecycleController.swift': { count: 1, how: 'the prompt card comes back (pendingPermissions restored, the answer returns false) to answer again' },
  'answerLetter Walnut/Views/Org/OrgThreadHeld.swift': { count: 1, how: "an option of a thread's letter: the card takes the press back and says why; words written with it stay in its box" },
  'replyToLetter Walnut/Views/Org/OrgThreadHeld.swift': { count: 1, how: "his own words on a thread's letter: the card's box keeps its draft on a failure, same clientId on the next try; the companion holds them for the Mac" },
  'answerBoardChoice Walnut/Views/Org/OrgThreadHeld.swift': { count: 1, how: "a thread's Board choice: the card takes the press back and says why; words stay in its box" },
  'sendThreadFollowUp Walnut/Views/Org/OrgThreadsStore.swift': { count: 1, how: 'the follow-up box keeps its draft on a failure ("Not sent. Your words and pictures are still here."); a choice stays on its card; one the server held comes back to the box if it is never delivered (HeldSessionSends, origin .thread)' },
  'askSideQuestion Walnut/Views/Sessions/SessionExtrasSheets.swift': { count: 1, how: 'the question stays in its field until answered' },
  'contentCeo Walnut/Views/Inbox/ContentActionButtons.swift': { count: 1, how: 'the note and pictures stay in their draft (ComposerDrafts) until they reached the CEO' },
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!['DerivedData', 'build', '.build'].includes(e.name)) walk(p, out) } else if (e.name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** Swift without its comments: a call named in a doc comment is not a send. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"])\/\/.*$/gm, '$1')
}

function calls(): Map<string, number> {
  const found = new Map<string, number>()
  for (const file of walk(APP)) {
    const rel = path.relative(APP, file)
    if (SKIP.some((re) => re.test('/' + rel))) continue
    const src = code(fs.readFileSync(file, 'utf8'))
    for (const fn of SENDS) {
      const n = src.split(new RegExp(`\\.${fn}\\(`)).length - 1
      if (n > 0) found.set(`${fn} ${rel}`, (found.get(`${fn} ${rel}`) ?? 0) + n)
    }
  }
  return found
}

describe('every phone send keeps the words until a server has them', () => {
  it('reads the sends from the app source (the scan finds the known ones)', () => {
    const found = calls()
    expect(found.get('sendSessionMessage Walnut/Stores/SessionConversationStore.swift')).toBe(1)
    expect(found.get('talkSend Walnut/Talk/TalkMainSender.swift')).toBe(1)
  })

  it('every send is listed with how its words are kept, and none was added', () => {
    const unlisted = [...calls()].filter(([key, n]) => n > (KEPT[key]?.count ?? 0)).map(([key, n]) => `${key} (${n})`)
    expect(unlisted, 'a new way out for the person\'s words: keep them until a server has them, then list it here').toEqual([])
  })

  it('the list holds no send that is gone (it only shrinks)', () => {
    const found = calls()
    const stale = Object.entries(KEPT).filter(([key, { count }]) => (found.get(key) ?? 0) < count).map(([key]) => key)
    expect(stale, 'a send left the app: lower or remove its entry').toEqual([])
  })

  it('the session page keeps a words-only send on disk, not only one with files', () => {
    const src = fs.readFileSync(path.join(APP, 'Walnut/Stores/SessionConversationStore.swift'), 'utf8')
    const send = src.slice(src.indexOf('func send(_ text: String, images:'), src.indexOf('private func closeRun('))
    expect(send).toContain('PendingFileSends.save(')
    expect(send, 'the save must not hang on the send having files').not.toMatch(/if !files\.isEmpty \{[^}]*PendingFileSends\.save/)
  })

  it('every session send receipt is built where a held one is noted (HeldSessionSends)', () => {
    const builders: string[] = []
    for (const file of walk(path.join(APP, 'Walnut'))) {
      const n = code(fs.readFileSync(file, 'utf8')).split('SessionSendReceipt(messageId').length - 1
      if (n > 0) builders.push(`${path.relative(APP, file)} (${n})`)
    }
    expect(builders, 'build it with WalnutAPI.sessionSendReceipt, so a held send is followed up').toEqual(['Walnut/Stores/HeldSessionSends.swift (1)'])
    const held = fs.readFileSync(path.join(APP, 'Walnut/Stores/HeldSessionSends.swift'), 'utf8')
    expect(held).toMatch(/if receipt\.queued \{ HeldSessionSends\.note\(/)
    // The boxes of their own: named before the send, so an app ended right after still knows.
    const talk = code(fs.readFileSync(path.join(APP, 'Walnut/Talk/TalkSession.swift'), 'utf8'))
    expect(talk).toMatch(/HeldSessionSends\.expect\(messageId: entry\.messageId, origin: \.talk\)[\s\S]{0,200}sender\.send\(/)
    const threads = code(fs.readFileSync(path.join(APP, 'Walnut/Views/Org/OrgThreadsStore.swift'), 'utf8'))
    expect(threads).toMatch(/HeldSessionSends\.expect\(messageId: messageId, origin: \.thread\([\s\S]{0,200}sendThreadFollowUp\(/)
  })

  it('the Action Button reads a Mac that is away as waiting, never as a refusal', () => {
    const src = fs.readFileSync(path.join(APP, 'Walnut/Talk/TalkMainSender.swift'), 'utf8')
    expect(src).toMatch(/isLeaderUnreachable[\s\S]{0,80}TalkReason\.macAway/)
  })
})
