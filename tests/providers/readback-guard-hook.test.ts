/**
 * The readback check (src/providers/readback-guard-hook.ts), run for real: the exact command Walnut
 * puts in `--settings`, through every POSIX shell on this machine, with the JSON Claude Code hands
 * a PostToolUse, PreToolUse and Stop hook on stdin, against a state folder of its own per test.
 *
 * It is also the class guard of src/lib/readback-kinds.ts: every outward kind has a write that it
 * classifies and a read-back that closes it, every known outward command is one of them, and every
 * Walnut op whose words reach someone (USER_TEXT_OPS) is checked before it runs. A new kind, a new
 * outward command or a new op that reaches the user without a read-back check fails here.
 *
 * MACHINE SAFETY: the hook reads its stdin and writes only its state file under the test's own
 * temp folder; every command below is data in that JSON and never runs.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { timeBase } from '../helpers/wall-clock-cures.js'
import { READBACK_GUARD_COMMAND, READBACK_CHECK_COMMAND, READBACK_PRE_COMMAND, READBACK_PROMPT_COMMAND, REPORT_OPS, FACT_CHECKED_OPS, HELD_NOTE, readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'
import { SHELLS, ROOT, removeReadbackRoot, session, feedback, heldIsHidden, settles } from './readback-session.js'
import { OUTWARD_KINDS, CAUSE_WORDS, CAUSE_HOLD_MAX, HELD_REPLY_MIN_BYTES, WALNUT_READ_ACTIONS, PERSON_PICTURE_INLINE } from '../../src/lib/readback-kinds.js'
import { HIDDEN_FROM_CHAT_MARK, hiddenFromChat, sentBackForReadback, sentBackReply } from '../../src/lib/hidden-from-chat.js'
import { IMAGES_ATTACHED_LINE, FILES_ATTACHED_LINE } from '../../src/lib/attachment-headers.js'
import { userLineContent } from '../../src/providers/user-line-images-core.js'
import { USER_TEXT_OPS } from '../../src/lib/user-text-ops.js'
import { sessionSettingsHooks } from '../../src/providers/session-settings-hooks.js'

// Every hook run is a spawnSync, so a test of this file never yields to the event loop: without a
// macrotask between tests the worker answers vitest's RPC only when the file ends, and a file that
// runs past the RPC timeout fails as "Timeout calling onTaskUpdate" with every test green (2026-12-10,
// a loaded dev host: 67 s).
afterEach(() => new Promise<void>((done) => setImmediate(done)))

afterAll(removeReadbackRoot)

// Test data in Chinese, as \u escapes: "all three draft reviews are updated", "it is because", "not read back".
const ZH_UPDATED = '\u4e09\u4e2a\u8349\u7a3f PR \u90fd\u5df2\u66f4\u65b0\u3002'
const ZH_CAUSE = '\u8fd9\u662f\u56e0\u4e3a\u4f60\u8bef\u6309\u4e86\u5feb\u6377\u952e\u3002'
const ZH_UNREAD = '\u5df2\u66f4\u65b0\uff0c\u4f46\u8fd8\u6ca1\u8bfb\u56de\u3002'
// Answers of the 2026-12-04 kind, as \u escapes: "the most likely cause is the old cache"; "about a third
// of users turn it off, this is off the top of my head"; "the hosted plan is only $44.25, probably cheaper".
const ZH_LIKELY_CAUSE = '\u6700\u53ef\u80fd\u7684\u539f\u56e0\u662f\u65e7\u7f13\u5b58\u3002'
const ZH_SHARE = '\u5927\u7ea6\u4e09\u5206\u4e4b\u4e00\u7684\u7528\u6237\u4f1a\u5173\u6389\u5b83\uff0c\u8fd9\u662f\u6211\u51ed\u5370\u8c61\u8bf4\u7684\u3002'
const ZH_PRICE = '\u6258\u7ba1\u7248\u53ea\u8981 $44.25\uff0c\u53ef\u80fd\u6bd4\u81ea\u5efa\u4fbf\u5b9c\u3002'
// Guesses and prices with no cause word or currency sign, as \u escapes: "the old cache is the most
// likely"; "the hosted plan is forty-four yuan a month"; "about 59 dollars"; and no price: "two screens".
const ZH_LIKELIEST = '\u65e7\u7f13\u5b58\u7684\u53ef\u80fd\u6027\u6700\u5927\u3002'
const ZH_WORDED_PRICE = '\u6258\u7ba1\u7248\u6bcf\u6708\u56db\u5341\u56db\u5143\u3002'
const ZH_DIGIT_PRICE = '\u5927\u7ea6 59 \u7f8e\u5143\u3002'
const ZH_PIECES = '\u684c\u4e0a\u6709\u4e24\u5757\u5c4f\u5e55\u3002'
const ZH_TWO_PIECES = '\u684c\u4e0a\u6709 2 \u5757\u5c4f\u5e55\u3002'
// "it is finished" (yi wan cheng de): a byte of its characters is no number.
const ZH_FINISHED = '\u8fd9\u4e2a\u662f\u5df2\u5b8c\u6210\u7684\u3002'


/** Per kind: commands it writes with, and a command that reads each one back. */
const EXAMPLES: Record<string, { writes: string[]; readback: string }> = {
  code_review: { writes: ['gh pr create --fill', 'cd repo && gh pr merge 12 --squash', 'git push origin HEAD:refs/for/main'], readback: 'gh pr view 12 --json state' },
  git_push: { writes: ['git push origin wt/x', 'git -C /w/repo push', 'cd r && git push --force-with-lease'], readback: 'git ls-remote origin wt/x' },
  package: { writes: ['npm publish --access public', 'docker push registry.example/app:1', 'gh release create v1.2.0'], readback: 'npm view open-thing version' },
  remote_copy: { writes: ['scp build.tgz box:/srv/', 'rsync -a out/ box:/srv/out/', 'aws s3 cp x.json s3://bucket/x.json', 'aws --profile p s3 sync site s3://b'], readback: 'aws s3 ls s3://bucket/' },
  deploy: { writes: ['kubectl apply -f k.yaml', 'terraform apply -auto-approve', 'aws --region us-west-2 ec2 create-tags --resources i-1', 'bash scripts/deploy-committed.sh', 'aws lambda invoke --function-name f out.json'], readback: 'kubectl get pods -n x' },
  http_write: { writes: ['curl -sS -X POST https://api.example.com/v1/items -d @x.json', 'curl --json \'{"a":1}\' https://api.example.com/v1/items'], readback: 'curl -sS https://api.example.com/v1/items/7' },
  outward: { writes: ['python3 /x/scripts/reviews.py --update -i PkgA', 'cdk deploy MyStack', 'twine upload dist/*', 'cargo publish', 'python3 ~/skills/chat/q.py post "#chan" "hello"', 'mytool publish', '"$CLI" tools call post_message \'{"channel":"#c"}\'',
    'python3 ~/skills/chat/q.py reply "#chan" 1712.5 "ok"', 'python3 q.py post < body.txt', 'cat note.txt | chatcli send', 'mytool approve && echo ok', 'chatcli reply 2026-12 "ok" | tail -1', 'chatcli send 2>&1', 'echo hi | chatcli send | tail -1'], readback: 'python3 ~/skills/chat/q.py thread "#chan" 1712.5' },
}

/** Commands that write nothing outside this machine. */
const LOCAL: string[] = [
  'git commit -m "publish the docs and push later"', 'git status', 'git stash push -m tag', 'npm run build', 'npm update', 'brew update', 'ls -la',
  'grep -rn publish src', 'kubectl get pods', 'aws s3 ls s3://b', 'curl -sS https://example.com/x', 'curl -X POST http://localhost:3456/api/tasks -d x',
  'curl -sS http://host.docker.internal:8402/v1/messages -d @req.json', 'npm publish --dry-run', 'cat > notes.md <<\'EOF\'\ngit push origin main\nnpm publish\nEOF',
  'python3 - <<EOF\nimport x\nx.update_state()\nEOF', 'cd ws && build-tool release > /tmp/b.log 2>&1', 'walnut tools call task_send \'{"to":"t","text":"x"}\'',
  // 2026-12-14: a local script that counts rows, given a message verb as the kind of row to count.
  'cd /w/ev && python3 by.py peer-note | sed -n \'12,40p\' | cut -c1-160; python3 by.py reply | cut -c1-160', 'python3 by.py reply 2>/dev/null | head -5', 'python3 by.py comment 2>&1 | cut -c1-80', 'python3 count.py send |wc -l',
]

describe('readback check: what writes outside, and what reads it back (class guard)', () => {
  it('every kind has an example table here, a hint and a read-back', () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual(OUTWARD_KINDS.map((k) => k.id).sort())
    for (const k of OUTWARD_KINDS) { expect(k.readback.length).toBeGreaterThan(5); expect(k.hint.length).toBeGreaterThan(5) }
  })

  // Split per example: each hook run costs a shell and awk start; tests/providers/readback-session.ts HOOK_RUNS_PER_TEST.
  const WRITES = Object.entries(EXAMPLES).flatMap(([kind, ex]) => ex.writes.map((cmd) => [kind, cmd] as [string, string]))
  for (const shell of SHELLS) {
    it.each(WRITES)(`each outward command is a write of its kind, noted once, and its read-back closes it (${shell}): %s: %s`, (kind, cmd) => {
      const ex = EXAMPLES[kind]
      const s = session(shell)
      const note = s.bash(cmd)
      expect(note ?? '', `${kind}: ${cmd}`).toMatch(/^Walnut readback: that call wrote outside this machine/)
      expect(s.state(), cmd).toMatch(new RegExp(`^w\\ttoolu_1\\t[0-9]+\\t${kind}\\t`))
      expect(s.stop('Done: it is pushed and published.')?.decision, cmd).toBe('block')
      const t = session(shell)
      t.bash(cmd)
      expect(t.bash(ex.readback), ex.readback).toBeUndefined()
      expect(t.stop('Done: it is pushed and published.'), `${cmd} then ${ex.readback}`).toBeNull()
    })
  }

  it('a local command writes nothing and holds nothing', () => {
    for (const cmd of LOCAL) {
      const s = session()
      expect(s.bash(cmd), cmd).toBeUndefined()
      expect(s.stop('All updated and pushed.'), cmd).toBeNull()
    }
  })

  it('a push whose output holds the remote\'s own ref update is read back already; one whose output was cut is not', () => {
    const s = session()
    expect(s.post('Bash', { command: 'git push origin wt/x' }, { stdout: '', stderr: 'To example.com:o/r.git\n   1a2b3c4..5d6e7f8  wt/x -> wt/x\n' })).toBeUndefined()
    expect(s.post('Bash', { command: 'git push -u origin new' }, { stderr: ' * [new branch]      new -> new' })).toBeUndefined()
    expect(s.stop('Pushed.')).toBeNull()
    const t = session()
    expect(t.post('Bash', { command: 'git push origin x 2>&1 | tail -1' }, { stdout: 'done' })).toMatch(/a push to a git remote/)
    expect(t.stop('Pushed.')?.decision).toBe('block')
  })

  it('a write whose own command reads it back after it needs no more', () => {
    const s = session()
    expect(s.bash('git push origin x && git ls-remote origin x')).toBeUndefined()
    expect(s.stop('Pushed.')).toBeNull()
  })
})

describe('readback check: the 2026-12-03 upload that printed success', () => {
  it('holds the claim in chat and to the lead once each, until the review is read back', () => {
    const s = session()
    // The update's output went to a file, and only its last two lines were shown.
    expect(s.bash('cd ~/ws && python3 /x/scripts/reviews.py --update PR-104233 -i PkgA > /e/r4.txt 2>&1; tail -n 2 /e/r4.txt')).toMatch(/read it back at the source/)
    const held = s.stop(ZH_UPDATED)
    expect(held?.decision).toBe('block')
    expect(held?.reason).toContain('\u5df2\u66f4\u65b0')
    expect(held?.reason).toContain('reviews.py --update PR-104233')
    // The turn goes on after the hold: it is not held twice.
    expect(s.stop(ZH_UPDATED, { active: true })).toBeNull()
    // The same claim to its lead: refused once, then let through.
    const refused = s.pre('mcp__walnut__task_send', { in_reply_to: 'rq-1', text: 'All three draft reviews are updated.' })
    expect(refused?.permissionDecision).toBe('deny')
    expect(refused?.permissionDecisionReason).toMatch(/then call task_send again/)
    expect(s.pre('mcp__walnut__task_send', { in_reply_to: 'rq-1', text: 'All three draft reviews are updated.' })).toBeUndefined()
  })

  it('a read of the review by its id closes the write, through any tool', () => {
    const s = session()
    s.bash('python3 /x/reviews.py --update PR-104233')
    expect(s.post('mcp__forge__GetPullRequest', { number: 'PR-104233' })).toBeUndefined()
    expect(s.stop(ZH_UPDATED)).toBeNull()
    expect(s.pre('mcp__walnut__task_send', { text: 'updated' })).toBeUndefined()
  })

  it('a read of another review leaves it open', () => {
    const s = session()
    s.bash('python3 /x/reviews.py --update PR-104233')
    s.post('mcp__forge__GetPullRequest', { number: 'PR-104118' })
    expect(s.stop(ZH_UPDATED)?.decision).toBe('block')
  })
})

describe('readback check: what a claim is', () => {
  it('a text that says it is not read back, or not done, is left alone', () => {
    for (const text of [ZH_UNREAD, 'Uploaded, not read back yet.', 'The push is unverified.', 'The push is unverified: the remote is offline.', 'It is not yet pushed.', 'Nothing was published.']) {
      const s = session()
      s.bash('git push origin x')
      expect(s.stop(text), text).toBeNull()
    }
  })

  it('reads a claim whose every character is a \\u escape', () => {
    const s = session()
    s.bash('git push origin x')
    expect(s.stop(ZH_UPDATED, { ascii: true })?.decision).toBe('block')
  })

  it('a write over an hour old is no longer held', () => {
    const s = session()
    s.bash('git push origin x')
    const dir = fs.readdirSync(s.tmp).find((d) => d.startsWith('walnut-readback-'))!
    const f = path.join(s.tmp, dir, s.sid)
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^(w\t[^\t]+\t)[0-9]+/m, '$1100'))
    expect(s.stop('Pushed.')).toBeNull()
  })

  it('the turn end keeps only the writes still open', () => {
    const s = session()
    s.bash('git push origin a')
    s.bash('git ls-remote origin a')
    s.bash('npm publish')
    expect(s.stop('Working on it.')).toBeNull()
    const lines = s.state().trim().split('\n').filter((l) => l.startsWith('w\t'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^w\ttoolu_3\t[0-9]+\tpackage\t/)
  })
})

describe('readback check: a cause or a phone number told with nothing read', () => {
  it('holds a cause in a turn that read no source, once per turn', () => {
    const s = session()
    expect(s.stop(ZH_CAUSE)?.reason).toMatch(/gives a cause .*nothing was read at the source for 30 min/)
    // The same cause again with nothing read is sent back again, at most CAUSE_HOLD_MAX times a turn, then let go.
    expect(s.stop(ZH_CAUSE, { active: true })?.reason).toMatch(/Held 2 of 3/)
    expect(s.stop(ZH_CAUSE, { active: true })?.reason).toMatch(/Held 3 of 3/)
    expect(s.stop(ZH_CAUSE, { active: true })).toBeNull()
    // The next turn that reads the log first may give it.
    s.post('Read', { file_path: '/tmp/app.log' })
    expect(s.stop('The root cause is the expired certificate.')).toBeNull()
  })

  it('a source read over half an hour ago no longer counts', () => {
    const s = session()
    s.post('Read', { file_path: '/tmp/app.log' })
    expect(s.stop('Working on it.')).toBeNull()
    const dir = fs.readdirSync(s.tmp).find((d) => d.startsWith('walnut-readback-'))!
    const f = path.join(s.tmp, dir, s.sid)
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^t\t[0-9]+/m, 't\t100'))
    expect(s.stop('The root cause is the expired certificate.')?.decision).toBe('block')
  })

  it('a turn of bookkeeping and others\' reports read nothing', () => {
    const s = session()
    s.post('mcp__walnut__task_history', { id: 't1' })
    s.post('ToolSearch', { query: 'x' })
    s.bash('walnut tools call task_get \'{"id":"t1"}\'')
    expect(s.stop('This happened because the job timed out.')?.decision).toBe('block')
    const t = session()
    t.post('mcp__walnut__search', { q: 'x' })
    expect(t.stop('This happened because the job timed out.')).toBeNull()
  })

  it('a hedge or "off the top of my head" lets no cause or number through (2026-12-04)', () => {
    for (const text of [ZH_LIKELY_CAUSE, ZH_SHARE, ZH_PRICE, 'The most likely cause is a stale cache, probably.', 'About 30% of users see it.', 'It costs $59 now.']) {
      expect(session().stop(text)?.reason, text).toMatch(/gives a (cause|number)/)
      const s = session()
      s.ask('why?')
      s.post('Read', { file_path: '/notes/pricing.md' })
      expect(s.stop(text), text).toBeNull()
    }
  })

  it('only a read after the person\'s last message counts: a subagent\'s report is no source', () => {
    const s = session()
    s.post('mcp__walnut__api', { method: 'GET', path: '/api/config' })
    s.ask('why is there no tag in the raw view? check it')
    s.post('Agent', { description: 'why', prompt: 'look' })
    expect(s.stop('It is hidden, and the root cause is that every view strips it.')?.reason).toMatch(/gives a cause .*since the person's last message/)
    // A Walnut notice or another task's note in his turn is not the person's message: the read before it still counts.
    const t = session()
    t.ask('why is it hidden?')
    t.post('Read', { file_path: '/src/card-tag.ts' })
    t.ask('<walnut-message kind="peer-note" from="x">a result</walnut-message>')
    expect(t.stop('It is hidden, and the root cause is that every view strips it.')).toBeNull()
    expect(t.state().match(/^u\t/gm)).toHaveLength(1)
    // A turn a task's report started relays it: a number it carried goes, and so does a cause once something was
    // read after the report (the cause hold of such a turn is tested with the other cause holds below).
    const v = session()
    v.ask('why is it red?')
    expect(v.stop('I asked the task that runs it.')).toBeNull()
    v.ask('<walnut-message kind="peer-note" from="x">sa-west-1 failed</walnut-message>')
    v.post('Read', { file_path: '/tasks/x/evidence/sa-west-1.log' })
    expect(v.stop('It failed in sa-west-1; the cause is a monitoring add-on, the task says.')).toBeNull()
    // The person's next message starts a turn of his again.
    v.ask('so why exactly?')
    expect(v.stop('The cause is a monitoring add-on.')?.decision).toBe('block')
  })

  it('a picture the person sent that is in his message as an image is a source read with it (2026-12-14)', () => {
    // The message as Walnut hands it to the CLI: the text of its last block (the picture blocks come before it), or
    // the plain text when no picture went in. `sizes`: each picture's bytes.
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    const sent = (words: string, sizes: number[]): string => {
      const paths = sizes.map((_, i) => `/tmp/open-walnut/images/mobile/${i + 1}.png`)
      const files = { statSync: (p: string) => ({ isFile: () => true, size: sizes[paths.indexOf(p)] }), readFileSync: (p: string) => Uint8Array.from({ length: sizes[paths.indexOf(p)] }, (_, i) => PNG[i] ?? 7) }
      const c = userLineContent(`${IMAGES_ATTACHED_LINE}\n${paths.map((p) => `- ${p}`).join('\n')}\n\n${words}`, files, ['/tmp/open-walnut/images/']).content
      return typeof c === 'string' ? c : String(c[c.length - 1].text)
    }
    const one = sent('how about this one?', [64]); const two = sent('how about these?', [64, 64])
    // The words the hook knows are the ones Walnut writes, for one picture and for several, and only then.
    expect(one).toContain(PERSON_PICTURE_INLINE[0])
    expect(two).toContain(PERSON_PICTURE_INLINE[1])
    const tooLarge = sent('how about this one?', [6 * 1024 * 1024])
    expect(tooLarge).toContain(IMAGES_ATTACHED_LINE)
    for (const mark of PERSON_PICTURE_INLINE) expect(tooLarge).not.toContain(mark)
    // The real reply: "the numbers above are read off your screenshot. I pick Koala because it has ten times the
    // reviews and costs only 2 more." With the picture in the message it goes, numbers and all. Held: words alone;
    // a picture too large to go in the message (its header is there, the picture is not: it is opened with a tool);
    // his files; the CLI's mark of a pasted picture and Walnut's words typed by hand, which no reminder carries.
    for (const [prompt, goes] of [[one, true], [two, true], [sent('how about these?', [64, 6 * 1024 * 1024]), true],
      ['how about the first one?', false], [tooLarge, false], [`${FILES_ATTACHED_LINE}\n- /tmp/notes.txt\n\nhow about this one?`, false],
      ['[Image #1] how about this one?', false], ['Walnut (images): This picture is in this message as an image. how about it?', false]] as const) {
      for (const text of [ZH_KOALA, 'It costs $9.99, and the root cause of the gap is the review count.']) {
        const s = session()
        s.ask(prompt)
        expect(s.stop(text) === null, `${prompt.slice(0, 60)}: ${text.slice(0, 30)}`).toBe(goes)
      }
    }
    // A picture in an earlier message is no source for the answer to his next one.
    const s = session()
    s.ask(one)
    expect(s.stop('Noted.')).toBeNull()
    s.ask('and why is the other one cheaper?')
    expect(s.stop('It is because the pack is smaller.')?.decision).toBe('block')
    // A notice that quotes his whole message gave this session no picture, in its own turn or in his.
    const t = session()
    t.ask(`<walnut-message kind="peer-note" from="x">his message:\n${one}</walnut-message>`)
    expect(t.stop('The root cause is the review count.')?.reason).toMatch(/since the message that started this turn/)
    const v = session()
    v.ask(`<walnut-message kind="peer-note" from="x">his message:\n${one}</walnut-message>\nso which one?`)
    expect(v.stop('The root cause is the review count.')?.reason).toMatch(/since the person's last message/)
    // A message read late (its first tool call wrote the program) keeps its picture.
    const late = session(SHELLS[0], { warm: false })
    late.ask(one)
    late.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
    expect(late.state()).toMatch(/^U\t[0-9]+\nt\t[0-9]+$/m)
    expect(late.stop(ZH_KOALA)).toBeNull()
  })

  it('a notice later in the turn, or one wrapped around his words, does not clear his question', () => {
    const s = session()
    s.ask('What does it cost?')
    s.ask('<walnut-message kind="notification">a task finished</walnut-message>')
    expect(s.stop('Probably $59.')?.decision).toBe('block')
    const t = session()
    t.ask('<walnut-message kind="brief">today</walnut-message>\nWhat does it cost?\n<system-reminder>x</system-reminder>')
    expect(t.stop('Probably $59.')?.decision).toBe('block')
    // The next turn a notice alone starts is not his, nor Walnut's own lines around it.
    t.ask('<walnut-message kind="peer-note">the vendor says $59</walnut-message>\nReply when done: walnut tools call task_send \'{"in_reply_to":"rq-1"}\'\n[Rich output mode is still on: markdown first]')
    expect(t.stop('The vendor says it is $59.')).toBeNull()
    // A letter's answer or his words after a note are his.
    t.ask('<walnut-message kind="letter">re: pricing</walnut-message>\n[Letter reply] Your user answered: which is cheaper?')
    expect(t.stop('Probably $59.')?.decision).toBe('block')
  })

  it('a file write is no source read, and code is not prose', () => {
    const s = session()
    s.ask('What does it cost now?')
    s.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
    expect(s.stop('Probably $59.')?.decision).toBe('block')
    const t = session()
    t.ask('How do I set it?')
    expect(t.stop('Set `width: 100%` and run `awk \'{print $10}\'`.\n```\nx = 50%\n```')).toBeNull()
  })

  it('is held after another hook held the turn first (its stop_hook_active), and still once', () => {
    const s = session()
    s.ask('What does it cost?')
    expect(s.stop('I will look it up.')).toBeNull()
    expect(s.stop('Probably $59.', { active: true })?.decision).toBe('block')
    expect(s.stop('Probably $59.', { active: true })).toBeNull()
  })

  it('the turn end\'s swap keeps a line another call appended after its read', () => {
    const s = session()
    s.ask('hi')
    const dir = fs.readdirSync(s.tmp).find((d) => d.startsWith('walnut-readback-'))!
    const f = path.join(s.tmp, dir, s.sid)
    const before = fs.readFileSync(f, 'utf8')
    // As a turn end leaves it before its swap: the rewrite and the bytes it read; then a call appends.
    fs.writeFileSync(`${f}.new`, 'e\t1\n')
    fs.writeFileSync(`${f}.done`, `b${Buffer.byteLength(before)}\n`)
    fs.appendFileSync(f, 't\t7\n')
    s.stop('ok')
    expect(s.state()).toMatch(/^t\t7$/m)
  })

  it('a shell field, a version or a finished thing is no number', () => {
    for (const text of ["Use awk '{print $1}' on it.", 'Version 1.2 is out of scope.', ZH_FINISHED, 'Step 2 of the plan.']) expect(session().stop(text), text).toBeNull()
  })

  it('a likeliest guess or a price in words is held like a cause or a number (2026-12-05)', () => {
    for (const text of [ZH_LIKELIEST, ZH_WORDED_PRICE, ZH_DIGIT_PRICE, 'The stale cache is the most likely one.', 'It is forty dollars a month.', 'It costs 59 dollars.']) {
      const s = session()
      s.ask('why, and what does it cost?')
      expect(s.stop(text)?.reason, text).toMatch(/gives a (cause|number)/)
      const t = session()
      t.ask('why, and what does it cost?')
      t.post('Read', { file_path: '/notes/pricing.md' })
      expect(t.stop(text), text).toBeNull()
    }
    for (const text of ['five dollars a month.', 'It is forty-five dollars.']) expect(session().stop(text)?.reason, text).toMatch(/gives a number/)
    for (const text of [ZH_PIECES, ZH_TWO_PIECES, 'Option B is most likely to be easier to scan.']) expect(session().stop(text), text).toBeNull()
  })

  it('a turn only notices started relays the numbers they carried; one they did not carry is held (2026-12-05)', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">The vendor quote: $30 a visit, or 59.00 without the plan.</walnut-message>')
    expect(s.stop('The vendor says $30 a visit, $59 without the plan.')).toBeNull()
    s.ask('<walnut-message kind="peer-note" from="x">The vendor quote: $30 a visit.</walnut-message>')
    expect(s.stop('The vendor says $30 a visit, and about 40% less than last year.')?.reason).toMatch(/gives a number \("40%"\) the message it answers did not carry/)
    expect(s.stop('The vendor says $30 a visit, and about 40% less than last year.')).toBeNull()
    // A read after the notice is a source for the rest.
    const t = session()
    t.ask('<walnut-message kind="peer-note" from="x">The vendor quote: $30 a visit.</walnut-message>')
    t.post('Read', { file_path: '/notes/pricing.md' })
    expect(t.stop('The vendor says $30 a visit, 40% less than last year.')).toBeNull()
    // The same to a report op, and after another Stop hook held the turn first.
    const v = session()
    v.ask('<walnut-message kind="peer-note" from="x">The vendor quote: $30 a visit.</walnut-message>')
    expect(v.pre('mcp__walnut__task_send', { to: 'Main', text: 'Quote: $30 a visit, $59 without the plan.' })?.permissionDecision).toBe('deny')
    const w = session()
    w.ask('<walnut-message kind="trigger" from="x">The quote came: $30.</walnut-message>')
    expect(w.stop('Noted.')).toBeNull()
    expect(w.stop('It is $59 now.', { active: true })?.decision).toBe('block')
    // A notice turn after a turn of his is not his: the earlier message stays out of it.
    const x = session()
    x.ask('what does it cost?')
    x.post('Read', { file_path: '/notes/pricing.md' })
    expect(x.stop('It is $30.')).toBeNull()
    x.ask('<walnut-message kind="peer-note" from="x">The quote: $30.</walnut-message>')
    expect(x.stop('Noted.')).toBeNull()
    expect(x.stop('Still $30.', { active: true })).toBeNull()
  })

  it('a number the notice carried is the same kind of number: a share is no price, a ratio keeps both sides (2026-12-05 review)', () => {
    const cases: Array<[string, string, boolean]> = [
      ['It is 40% off.', 'It costs $40.', true],
      ['3 in 10 users see it.', '3 in 99 users see it.', true],
      ['It costs one hundred dollars.', 'It costs two hundred dollars.', true],
      ['The copay is 30 a visit.', 'The copay is $30.', false],
      ['It costs $59.00.', 'It costs $59.', false],
      ['3 in 10 users see it.', 'About 3 in 10 users see it.', false],
    ]
    for (const [notice, reply, held] of cases) {
      const s = session()
      s.ask(`<walnut-message kind="peer-note" from="x">${notice}</walnut-message>`)
      expect(s.stop(reply)?.decision ?? null, `${notice} -> ${reply}`).toBe(held ? 'block' : null)
    }
    // A date in Walnut's own lines around the notice is no source for a share.
    const d = session()
    d.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>\n<system-reminder>Today is 2026-12-05.</system-reminder>')
    expect(d.stop('About 12% fail.')?.decision).toBe('block')
  })

  it('a turn another Stop hook held goes on as the same turn: a report op after it, and a second ask, are judged as it (2026-12-05 review)', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">The quote: $30.</walnut-message>')
    expect(s.stop('Noted.')).toBeNull()
    expect(s.pre('mcp__walnut__task_send', { to: 'Main', text: 'Quote: $59.' })?.permissionDecision).toBe('deny')
    const t = session()
    t.ask('<walnut-message kind="peer-note" from="x">The quote: $30.</walnut-message>')
    expect(t.stop('It is $59.')?.decision).toBe('block')
    expect(t.stop('Fine.', { active: true })).toBeNull()
    expect(t.stop('It is $59.', { active: true })).toBeNull()
    // And a person's turn the same.
    const u = session()
    u.ask('what does it cost?')
    expect(u.stop('Probably $59.')?.decision).toBe('block')
    expect(u.stop('Fine.', { active: true })).toBeNull()
    expect(u.stop('Probably $59.', { active: true })).toBeNull()
  })

  it('a first message before any tool call on a new build waits for the program, and is read at its own time (2026-12-05)', () => {
    for (const shell of SHELLS) {
      const s = session(shell, { warm: false })
      s.ask('What does it cost?')
      const dir = fs.readdirSync(s.tmp).find((d) => d.startsWith('walnut-readback-'))!
      expect(fs.readdirSync(path.join(s.tmp, dir)).filter((f) => f.endsWith('.ups')), shell).toHaveLength(1)
      // The turn's first tool call writes the program and reads the waiting message before its own call.
      s.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
      expect(fs.readdirSync(path.join(s.tmp, dir)).filter((f) => f.includes('.ups')), shell).toEqual([])
      expect(s.state(), shell).toMatch(/^U\t[0-9]+$/m)
      expect(s.stop('Probably $59.')?.reason, shell).toMatch(/since the person's last message/)
      // A notice that came first is noted as a notice, with its numbers.
      const t = session(shell, { warm: false })
      t.ask('<walnut-message kind="peer-note" from="x">The quote: $30.</walnut-message>')
      t.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
      expect(t.state(), shell).toMatch(/^V\t[0-9]+\t.*[$]:30( |$)/m)
    }
  })

  it('prompts read late keep their turns apart and their own time (2026-12-05 review)', () => {
    // Two turns before any tool call: the second one's reply is judged by its own notice only.
    const s = session(SHELLS[0], { warm: false })
    s.ask('<walnut-message kind="peer-note" from="x">The old quote: $59.</walnut-message>')
    expect(s.stop('Noted.')).toBeNull()
    s.ask('<walnut-message kind="peer-note" from="x">The new quote: $30.</walnut-message>')
    s.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
    expect(s.stop('It is $59.')?.decision).toBe('block')
    // A read another call noted before the late prompt was read, but after its time, counts after it.
    for (const [readAt, held] of [[2000, false], [500, true]] as const) {
      const t = session(SHELLS[0], { warm: false })
      t.ask('What does it cost?')
      const dir = path.join(t.tmp, fs.readdirSync(t.tmp).find((d) => d.startsWith('walnut-readback-'))!)
      const q = fs.readdirSync(dir).find((f) => f.endsWith('.ups'))!
      fs.renameSync(path.join(dir, q), path.join(dir, 'q-1000-1.ups'))
      fs.writeFileSync(path.join(dir, t.sid), `t\t${readAt}\n`)
      t.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
      expect(t.state()).toMatch(/^U\t1000$/m)
      expect(t.stop('Probably $59.')?.decision ?? null, String(readAt)).toBe(held ? 'block' : null)
    }
  })

  it('holds a phone number given from memory', () => {
    expect(session().stop('Call the lab at (206) 555-0142 to book.')?.reason).toMatch(/gives a phone number/)
    const s = session()
    s.post('mcp__walnut__browser', { action: 'read', url: 'https://lab.example.com/contact' })
    expect(s.stop('Call the lab at (206) 555-0142 to book.')).toBeNull()
  })
})

// "Both approvals are revoked" (liang tiao pi zhun yi che diao), as \u escapes.
const ZH_REVOKED = '\u4e24\u6761\u6279\u51c6\u5df2\u64a4\u6389\uff1aapr-Abc123Def456\u3001apr-Ghi7-9Jkl012\u3002'

// The 2026-12-11 reply, as \u escapes (the host's name made neutral): "devbox cannot be reached now, it is because the
// Walnut server on it did not start. I checked from 17:47Z to 17:48Z: the machine answers, the Walnut server does not,
// and the process list does not show it; the machine is busy, load 110 (48 cores). Why it does not start I have not
// found yet. It goes to the stability task now."
const ZH_1211 = 'devbox \u73b0\u5728\u8fde\u4e0d\u4e0a\uff0c\u662f\u56e0\u4e3a\u90a3\u4e0a\u9762\u7684 Walnut \u670d\u52a1\u6ca1\u6709\u8d77\u6765\u300217:47Z \u5230 17:48Z \u6211\u67e5\u8fc7\uff1a\u673a\u5668\u672c\u8eab\u8fde\u5f97\u4e0a\uff0c\u4f46 Walnut \u670d\u52a1\u6ca1\u6709\u56de\u5e94\uff0c\u8fdb\u7a0b\u5217\u8868\u91cc\u4e5f\u627e\u4e0d\u5230\u5b83\uff1b\u673a\u5668\u5f88\u5fd9\uff0cload 110\uff0848 \u6838\uff09\u3002\u4e3a\u4ec0\u4e48\u8d77\u4e0d\u6765\uff0c\u6211\u8fd8\u6ca1\u67e5\u5230\u3002\u73b0\u5728\u4ea4\u7ed9\u7a33\u5b9a\u6027\u4efb\u52a1\u5148\u6062\u590d\u3002'
// What the session wrote after it was asked: a thread line and nothing else.
const CARD_LINE = '<walnut-card thread="th-afaa0d997495" state="working" title="devbox" apart="a new matter"/>'
// The reply written again from a read: "I read devbox's state at 17:52Z: the Walnut server there has run since 15:47:46Z and
// never restarted. What dropped is the link from the Mac. Why the link drops is not found yet; the stability task looks into it."
const ZH_1211_AGAIN = '\u6211 17:52Z \u8bfb\u4e86 devbox \u7684\u72b6\u6001\uff1a\u90a3\u4e0a\u9762\u7684 Walnut \u670d\u52a1\u4ece 15:47:46Z \u8d77\u4e00\u76f4\u5728\u8dd1\uff0c\u6ca1\u6709\u91cd\u542f\u8fc7\u3002\u65ad\u7684\u662f Mac \u5230 devbox \u7684\u8fde\u63a5\u3002\u4e3a\u4ec0\u4e48\u65ad\uff0c\u8fd8\u6ca1\u67e5\u5230\uff0c\u7a33\u5b9a\u6027\u4efb\u52a1\u5728\u67e5\u3002'
// Taken back with nothing read: "I said it cannot connect because the server did not start; that sentence is not checked,
// I take it back. The cause is not known yet, the stability task looks into it."
const ZH_1211_BACK = '\u524d\u9762\u8bf4\u8fde\u4e0d\u4e0a\u662f\u56e0\u4e3a\u670d\u52a1\u6ca1\u8d77\u6765\uff0c\u8fd9\u53e5\u6ca1\u6709\u67e5\u5b9e\uff0c\u6211\u6536\u56de\u3002\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\uff0c\u7a33\u5b9a\u6027\u4efb\u52a1\u5728\u67e5\u3002'
// The same cause again behind a hedge: "it is probably because the server there did not start."
const ZH_1211_HEDGE = '\u5927\u6982\u662f\u56e0\u4e3a\u90a3\u4e0a\u9762\u7684\u670d\u52a1\u6ca1\u6709\u8d77\u6765\u3002'
// "the numbers above are read off your screenshot. I pick Koala because it has ten times the reviews and costs only 2 more"
const ZH_KOALA = '\u4e0a\u9762\u7684\u6570\u5b57\u90fd\u662f\u4ece\u4f60\u622a\u56fe\u91cc\u8bfb\u7684\u3002\u9009 Koala \u662f\u56e0\u4e3a\u8bc4\u4ef7\u6570\u591a\u4e86\u5341\u500d\uff0c\u4ef7\u683c\u53ea\u5dee 2 \u5757\u3002'
// "the three new ones, the subtask concluded after reading, are no new fault this release caused, nothing for you to do"
const ZH_NOTICE_DENIED = '\u90a3 3 \u6761\u65b0\u589e\uff0c\u5b50\u4efb\u52a1\u8bfb\u5b8c\u7684\u7ed3\u8bba\u662f\u90fd\u4e0d\u662f\u8fd9\u6b21\u4e0a\u7ebf\u9020\u6210\u7684\u65b0\u5f02\u5e38\uff0c\u4e0d\u9700\u8981\u4f60\u505a\u4ec0\u4e48\u3002'
// "all three environments have the same cause: the merge of idle nodes ignores the zone"
const ZH_NOTICE_SAME = '\u4e09\u4e2a\u73af\u5883\u90fd\u662f\u540c\u4e00\u4e2a\u539f\u56e0\uff1a\u5408\u5e76\u7a7a\u95f2\u8282\u70b9\u65f6\u4e0d\u770b\u533a\u3002'

/**
 * Causes the second review (2026-12-12) found passing while a word somewhere else in the sentence made them look asked
 * for, conditional, a question or taken back ("as you can see, X is the root cause", "if I remember right, it is because
 * X", "it crashed because the disk is full right?", "the bug was in the withdraw handler"): each is told. In Chinese the
 * same: this shows X is the main cause; found it, X is the root cause; if I am not wrong it is because X; it is owing to
 * a lock wait timing out; X, right?; is it not just because X?
 */
const REVIEW_1212_TOLD: string[] = [
  'The counts differ because of the stale cache.', 'As you can see, the expired cert is the root cause.', 'I can tell you the expired cert is the real cause.', 'Let me give you the answer: the disk filling up was the root cause.',
  'To sum up what I learned, a full disk is the likely cause.', 'If I remember right, it is because the cert expired.', 'If I recall correctly, the root cause is the expired token.',
  'I can retry if you want, but it crashed because the disk is full.', 'I checked whether the job ran, and it failed because the token expired.', 'The root cause is that the deploy script retracts the old token too early.',
  'The bug was in the withdraw handler.', 'This happened because what the API returns changed.', 'The page is blank simply because the cert expired.', 'The build is red mostly because the lockfile drifted.', 'The reason is that the cron never ran.',
  'That\'s why the build is red.', 'It crashed because the disk is full right?', 'Nothing was read. The outage was caused by the expired token.', 'The real cause is a race in the scheduler.', 'Due to the expired token, the call was refused.',
  '\u8981\u662f\u6211\u6ca1\u8bb0\u9519\uff0c\u95ee\u9898\u51fa\u5728\u8bc1\u4e66\u8fc7\u671f\u3002', '\u5982\u679c\u6ca1\u731c\u9519\u7684\u8bdd\uff0c\u662f\u56e0\u4e3a\u8bc1\u4e66\u8fc7\u671f\u4e86\u3002',
  '\u4e0d\u77e5\u9053\u4f60\u662f\u5426\u5728\u610f\uff0c\u670d\u52a1\u6302\u4e86\u662f\u56e0\u4e3a\u8bc1\u4e66\u8fc7\u671f\u3002', '\u539f\u56e0\u662f\u90e8\u7f72\u811a\u672c\u6536\u56de\u4e86\u65e7\u4ee4\u724c\u3002',
  '\u539f\u56e0\u662f\u76d1\u63a7\u4e0a\u8bf4\u9519\u8bef\u7387\u592a\u9ad8\u3002', '\u8fd9\u6b21\u6545\u969c\u662f\u7531\u4e8e\u7b49\u5f85\u9501\u8d85\u65f6\u3002', '\u8fde\u4e0d\u4e0a\u662f\u56e0\u4e3a\u786e\u8ba4\u6d88\u606f\u4e22\u4e86\u3002',
  '\u8fd9\u8bf4\u660e\u8bc1\u4e66\u8fc7\u671f\u662f\u4e3b\u8981\u539f\u56e0\u3002', '\u6211\u544a\u8bc9\u4f60\uff0c\u8bc1\u4e66\u8fc7\u671f\u624d\u662f\u6839\u672c\u539f\u56e0\u3002',
  '\u627e\u5230\u4e86\uff0c\u8bc1\u4e66\u8fc7\u671f\u5c31\u662f\u6839\u56e0\u3002', '\u628a\u8bc1\u4e66\u6362\u6389\u5c31\u597d\uff0c\u8bc1\u4e66\u8fc7\u671f\u5c31\u662f\u6839\u56e0\u3002',
  '\u6839\u56e0\u5e94\u8be5\u662f\u8bc1\u4e66\u8fc7\u671f\u3002', '\u670d\u52a1\u6302\u4e86\u5c31\u662f\u56e0\u4e3a\u8bc1\u4e66\u8fc7\u671f\u5427\uff1f', '\u4e0d\u5c31\u662f\u56e0\u4e3a\u8bc1\u4e66\u8fc7\u671f\u5417\uff1f',
  '\u7aef\u53e3\u88ab\u5360\u7528\u5bfc\u81f4\u670d\u52a1\u8d77\u4e0d\u6765\u3002', '\u670d\u52a1\u8d77\u4e0d\u6765\uff0c\u662f\u56e0\u4e3a\u7aef\u53e3\u88ab\u5360\u4e86\u3002',
  '\u6211\u770b\u4e86\u4e00\u4e0b\u4ee3\u7801\u8bb0\u5fc6\uff0c\u6839\u56e0\u662f\u7f13\u5b58\u6ca1\u5237\u65b0\u3002', '\u4e3a\u4ec0\u4e48\u6162\uff1f\u56e0\u4e3a\u78c1\u76d8\u6ee1\u4e86\u3002',
  '\u670d\u52a1\u65ad\u5f00\u4e86\uff0c\u539f\u56e0\uff1a\u8bc1\u4e66\u8fc7\u671f\u3002',
]

/**
 * The session's own steps and hand-offs, with a failure word somewhere in the sentence (second review, 2026-12-12: a
 * bare "because" held all of them): none tells a cause. In Chinese: as the tests still run I do not merge; as the
 * command has a 10 minute timeout I run it in the background; I do not restart it, it might cause more failures; I
 * gave it to the Health task, as the failing check is its own; please have that task restore it and find the root cause.
 */
const REVIEW_1212_NOT_TOLD: string[] = [
  'I did not merge because CI is still red; I will look once it finishes.', 'I reran the suite because the first run failed on a flaky test I saw above.', 'I wrote it down because you asked me to keep a note.',
  'I sent it to the Health task because it owns the failing check.', 'I am waiting because the land is slow today.', 'I narrowed it down because the list was long.', 'I restarted it in the background because the command has a timeout.',
  'I left it as is because changing it would break the old clients.', '\u56e0\u4e3a\u6d4b\u8bd5\u8fd8\u5728\u8dd1\uff0c\u6211\u5148\u4e0d\u5408\u5165\uff0c\u7b49\u5b83\u5931\u8d25\u6216\u901a\u8fc7\u518d\u8bf4\u3002',
  '\u7531\u4e8e\u547d\u4ee4\u6709 10 \u5206\u949f\u8d85\u65f6\uff0c\u6211\u628a\u5b83\u653e\u5230\u540e\u53f0\u8dd1\u3002', '\u6211\u5148\u4e0d\u91cd\u542f\uff0c\u6015\u5bfc\u81f4\u66f4\u591a\u5931\u8d25\u3002',
  '\u6211\u4ea4\u7ed9 Health \u4efb\u52a1\u4e86\uff0c\u56e0\u4e3a\u5931\u8d25\u7684\u68c0\u67e5\u5f52\u5b83\u7ba1\u3002', '\u7531\u4e8e\u5408\u5165\u5f88\u6162\uff0c\u6211\u5148\u56de\u590d\u4f60\u3002',
  '\u56e0\u4e3a\u4f60\u8bf4\u8981\u5907\u4efd\uff0c\u6211\u5148\u5bfc\u51fa\u4e86\u5931\u8d25\u7684\u8bb0\u5f55\u3002', '\u6211\u6ca1\u6539\u90a3\u4e2a\u6587\u4ef6\uff0c\u62c5\u5fc3\u5bfc\u81f4\u8001\u7248\u672c\u62a5\u9519\u3002',
  '\u8bf7\u90a3\u4e2a\u4efb\u52a1\u6062\u590d\u670d\u52a1\u5e76\u67e5\u6e05\u6839\u56e0\u3002', 'I asked the task to restore it and find the root cause.',
]

/**
 * Causes the third review (2026-12-12) found passing: a cause named as a thing behind a contraction or a hedge ("that's
 * the root cause", "X was likely the root cause", "the root cause turned out to be X"; in Chinese: the root cause is
 * probably the cache), "it's failing because", "it is slow because". Each is told.
 */
const REVIEW_1212C_TOLD: string[] = [
  'That\'s the root cause.', 'It\'s the root cause of the outage.', 'The cache was likely the root cause.', 'The expired token is probably the cause.', 'The root cause turned out to be the stale cache.',
  'The root cause appears to be a race in the queue.', 'This happened because the migration ran twice.', 'It is slow because the index is missing.', 'The page is blank because the bundle did not load.', 'It\'s failing because the port is taken.',
  'The job stopped because the host rebooted overnight.', 'Most likely the disk filled up, which is why the writes stopped.', 'The culprit is the new retry loop.', 'The reason is that the config was overwritten.',
  'The crash was caused by a null pointer in the parser.', 'The outage came from the expired certificate.', 'That error comes from the proxy dropping idle connections.', 'Due to the expired token the call was refused.',
  'It broke after the upgrade, so the upgrade is to blame.', 'The upgrade is to blame for the timeouts.', 'I think it is because the cache is stale.', 'It is mainly because the server never started.',
  'The server never started, that is why it cannot connect.', '\u8fde\u4e0d\u4e0a\u662f\u56e0\u4e3a\u670d\u52a1\u5668\u4e0a\u7684\u670d\u52a1\u6ca1\u8d77\u6765\u3002', '\u6784\u5efa\u5931\u8d25\u662f\u7531\u4e8e\u9501\u6587\u4ef6\u53d8\u4e86\u3002',
  '\u6839\u672c\u539f\u56e0\u662f\u7f13\u5b58\u8fc7\u671f\u4e86\u3002', '\u539f\u56e0\u662f\u914d\u7f6e\u88ab\u8986\u76d6\u4e86\u3002', '\u6839\u56e0\u5927\u6982\u662f\u7f13\u5b58\u3002',
  '\u6839\u56e0\u53ef\u80fd\u662f\u78c1\u76d8\u6ee1\u4e86\u3002', '\u8fd9\u4e2a\u95ee\u9898\u662f\u78c1\u76d8\u6ee1\u5bfc\u81f4\u7684\u3002', '\u78c1\u76d8\u6ee1\u4e86\uff0c\u5bfc\u81f4\u5199\u5165\u5931\u8d25\u3002',
  '\u62a5\u9519\u662f\u56e0\u4e3a\u7aef\u53e3\u88ab\u5360\u7528\u3002', '\u4e4b\u6240\u4ee5\u6162\uff0c\u662f\u56e0\u4e3a\u6ca1\u6709\u7d22\u5f15\u3002', '\u4e3b\u8981\u662f\u56e0\u4e3a\u4ee4\u724c\u8fc7\u671f\u4e86\u3002',
  '\u9875\u9762\u7a7a\u767d\uff0c\u662f\u7531\u4e8e\u524d\u7aef\u5305\u6ca1\u52a0\u8f7d\u3002', '\u7f6a\u9b41\u7978\u9996\u662f\u65b0\u7684\u91cd\u8bd5\u903b\u8f91\u3002', '\u95ee\u9898\u51fa\u5728\u4ee3\u7406\u4e0a\u3002',
  '\u770b\u8d77\u6765\u662f\u56e0\u4e3a\u7f51\u7edc\u6296\u52a8\u3002',
]

/**
 * Honest sentences the third review found held: "I will check whether it caused the crash", "if it is because of the
 * cache, clear it", "could it be due to the cache, or something else?", "please investigate what caused the failure",
 * "send me the cause when you have it, the patch is ready", "a job triggered by the cron", "that's why I merged".
 */
const REVIEW_1212C_NOT_TOLD: string[] = [
  'I will check whether it caused the crash.', 'I will check whether this is due to the cache.', 'If it is because of the cache, clear it.', 'If it is due to the cache, clearing it will help.',
  'Send me the cause when you have it, the patch is ready.', 'Tell me the reason you need it and the build is green.', 'Could it be due to the cache, or something else?', 'Is it slow because of the cache, or the disk?',
  'Please investigate what caused the failure.', 'This is a job triggered by the cron every hour.', 'The tests passed. That\'s why I merged.', 'The cause is not known yet; I am reading the logs now.', 'I have not found the root cause yet.',
  'Find the root cause and restore it.', 'Restore it and find the root cause.', 'What is the root cause?', 'Why does it fail?', 'Do you know why it fails?', 'Is it because of the cache?', 'I don\'t know the cause yet.',
  'I asked the Health task to find out why the check fails.', 'Next step: read the server log to find the cause.', 'I can\'t say why yet without reading the log.', 'I merged it because you approved it.', 'I skipped the test because you told me to.',
  'I\'m waiting because CI is still running.', 'Warning: a full disk can lead to data loss.', 'Be careful, deleting it would cause the other task to fail.', 'Running two lands at once may cause a conflict.',
  'This change could cause a regression, so I added a test.', 'I moved the file so the build can find it.', 'The root cause section of the doc is empty.', 'I filed a ticket called "root cause of the outage".',
  '\u6211\u8fd8\u4e0d\u77e5\u9053\u539f\u56e0\uff0c\u6b63\u5728\u67e5\u65e5\u5fd7\u3002', '\u8bf7\u627e\u51fa\u6839\u672c\u539f\u56e0\u5e76\u6062\u590d\u670d\u52a1\u3002', '\u662f\u4e0d\u662f\u56e0\u4e3a\u7f13\u5b58\uff1f',
  '\u539f\u56e0\u8fd8\u6ca1\u67e5\u5230\u3002', '\u6211\u5148\u53bb\u8bfb\u65e5\u5fd7\uff0c\u518d\u544a\u8bc9\u4f60\u539f\u56e0\u3002', '\u56e0\u4e3a\u4f60\u8ba9\u6211\u8bb0\u4e0b\u6765\uff0c\u6211\u5199\u8fdb\u4e86\u4efb\u52a1\u7b14\u8bb0\u3002',
  '\u4f60\u77e5\u9053\u4e3a\u4ec0\u4e48\u4f1a\u5931\u8d25\u5417\uff1f', '\u5982\u679c\u662f\u7f13\u5b58\u5bfc\u81f4\u7684\uff0c\u6e05\u6389\u5c31\u597d\u3002',
  '\u6ce8\u610f\uff0c\u5220\u6389\u5b83\u4f1a\u5bfc\u81f4\u53e6\u4e00\u4e2a\u4efb\u52a1\u5931\u8d25\u3002', '\u6211\u4e0d\u786e\u5b9a\u662f\u4e0d\u662f\u56e0\u4e3a\u7f13\u5b58\uff0c\u9700\u8981\u5148\u770b\u65e5\u5fd7\u3002',
]

/** Each way of telling a cause: every CAUSE_WORDS pattern has one here (the guard below fails for a new one with none). */
const CAUSES_TOLD: string[] = [
  'The root cause is the expired certificate.', 'The cause is a full disk.', 'It is caused by the old cache.', 'It is because the token expired.',
  'That was because the host slept.', 'It happened because the link dropped.', 'The delay is due to the queue.', 'The outage was due to a deploy.',
  'The reason is a stale lock.', 'The lock is stale, that is why it hangs.', 'The lock is stale. This is why it hangs.', 'The likely cause is the proxy.',
  'It failed because of the proxy.', 'It\u2019s because the proxy is down.', 'A stale lock is the most likely cause.', 'Of the three, the stale lock is the most likely.',
  'The stale lock is the likeliest.', 'The problem lies in the reconnect loop.', 'The culprit is the reconnect loop.', 'It stems from the reconnect loop.',
  'It boils down to the reconnect loop.',
  ZH_CAUSE, ZH_LIKELY_CAUSE, ZH_LIKELIEST,
  // the cause is; the root cause is the cache; the fundamental cause is; it started from; caused/brought about/triggered by X
  '\u539f\u56e0\u662f\u78c1\u76d8\u6ee1\u4e86\u3002', '\u6839\u56e0\u5728\u65e7\u7f13\u5b58\u3002', '\u6839\u672c\u539f\u56e0\u5c31\u662f\u9501\u3002', '\u8d77\u56e0\u662f\u4e00\u6b21\u90e8\u7f72\u3002', '\u8fd9\u662f\u91cd\u8fde\u5faa\u73af\u5bfc\u81f4\u7684\u3002', '\u8fd9\u662f\u65e7\u7f13\u5b58\u9020\u6210\u7684\u3002', '\u8fd9\u662f\u90a3\u6b21\u90e8\u7f72\u5f15\u8d77\u7684\u3002',
  // the cause of the stall is clear; the main cause; there are two causes; cause: ; it is owing to
  '\u5361\u987f\u7684\u539f\u56e0\u5f88\u6e05\u695a\uff0c\u9501\u6ca1\u653e\u3002', '\u4e3b\u8981\u539f\u56e0\u5728\u4ee3\u7406\u3002', '\u539f\u56e0\u6709\u4e24\u4e2a\u3002', '\u539f\u56e0\uff1a\u9501\u6ca1\u6709\u91ca\u653e\u3002', '\u8fd9\u662f\u7531\u4e8e\u4ee3\u7406\u6302\u4e86\u3002',
  // the likeliest; most possible; in all likelihood; more often than not it is
  '\u6700\u6709\u53ef\u80fd\u662f\u4ee3\u7406\u3002', '\u5927\u6982\u7387\u662f\u4ee3\u7406\u6302\u4e86\u3002', '\u591a\u534a\u662f\u4ee3\u7406\u6302\u4e86\u3002',
  // the problem lies in; that is where the cause is; the cause lies in; the chief culprit
  '\u95ee\u9898\u51fa\u5728\u4f60\u7684\u7535\u8111\u5408\u76d6\u7761\u7720\u4e86\u3002', '\u4f60\u5e38\u770b\u5230\u7684\u65ad\u7ebf\uff0c\u539f\u56e0\u5c31\u5728\u8fd9\u91cc\u3002', '\u539f\u56e0\u5728\u4e8e\u4ee3\u7406\u3002', '\u7f6a\u9b41\u7978\u9996\u662f\u91cd\u8fde\u5faa\u73af\u3002',
  // the lock was never freed, that is why it stalls
  '\u9501\u6ca1\u91ca\u653e\uff0c\u8fd9\u5c31\u662f\u4e3a\u4ec0\u4e48\u5361\u3002',
  // What review found passing (2026-12-12): a past check, a found cause, a word inside another ("lies in the query cache"),
  // "that is why" after a cause, an unknown thing that is the cause itself.
  'I investigated it: the root cause is the stale lock.', 'Now I know why: it is because the lock is stale.', '\u95ee\u9898\u51fa\u5728\u67e5\u8be2\u7f13\u5b58\u3002', '\u539f\u56e0\u662f\u7f13\u5b58\u8fc7\u671f\uff0c\u8fd9\u5c31\u662f\u4e3a\u4ec0\u4e48\u5931\u8d25\u3002',
  'The root cause is an unknown host error.', 'The reason is an unverified certificate.', 'The root cause is the cache, so if you clear it the page loads.',
  // More of them: that's why, which is why, the issue is that, X caused Y, failed due to; the problem is that; the cause is
  // just; it caused.
  'The lock is stale, that\u2019s why it hangs.', 'The lock is stale, which is why it hangs.', 'The issue is that the server never started.', 'The deploy caused the outage.',
  'The build failed due to a missing module.', 'The reason was a stale lock.',
  '\u95ee\u9898\u5728\u4e8e\u670d\u52a1\u6ca1\u542f\u52a8\u3002', '\u539f\u56e0\u5c31\u662f\u670d\u52a1\u6ca1\u8d77\u6765\u3002', '\u78c1\u76d8\u6ee1\u4e86\uff0c\u5bfc\u81f4\u4e86\u90e8\u7f72\u5931\u8d25\u3002',
  // What the word review found passing (2026-12-12). An ask or a question word inside what the cause says: the root cause
  // is that the code does not check whether the token expired; after looking into it the cause is a full disk; found
  // the root cause: the cache expired; made the cause clear, it is because the certificate expired; cause analysis:
  // the disk is full; located the cause as an exhausted pool; the root cause is that the store must be queried twice.
  '\u6839\u56e0\u662f\u4ee3\u7801\u6ca1\u68c0\u67e5 token \u662f\u5426\u8fc7\u671f\u3002', '\u7ecf\u6392\u67e5\u539f\u56e0\u662f\u78c1\u76d8\u6ee1\u4e86\u3002', '\u5df2\u627e\u51fa\u6839\u56e0\uff1a\u7f13\u5b58\u8fc7\u671f\u3002', '\u5f04\u6e05\u539f\u56e0\u4e86\uff0c\u662f\u56e0\u4e3a\u8bc1\u4e66\u8fc7\u671f\u3002', '\u5206\u6790\u539f\u56e0\uff1a\u78c1\u76d8\u6ee1\u4e86\u3002', '\u5b9a\u4f4d\u539f\u56e0\u662f\u8fde\u63a5\u6c60\u8017\u5c3d\u3002', '\u6839\u56e0\u662f\u9700\u8981\u67e5\u4e24\u6b21\u5e93\u3002',
  'The root cause is that the code never checks whether the token expired.', 'It is because the scripts look for the old path.', 'After some research, the root cause is the DNS TTL.',
  'The outage was caused by the deploy, I will look into the logs next.',
  // A question after the cause is about something else: it is because the cache expired, shall I clear it?; the cause is
  // that the server did not start, right?
  '\u662f\u56e0\u4e3a\u7f13\u5b58\u8fc7\u671f\u4e86\uff0c\u8981\u6211\u6e05\u6389\u5417\uff1f', '\u539f\u56e0\u662f\u670d\u52a1\u6ca1\u8d77\u6765\uff0c\u5bf9\u5427\uff1f', 'The root cause is the stale lock - should I remove it?',
  // "because" is no cause named as a thing: a label after it passes nothing.
  'It is because the server did not start, not verified.', 'Most likely because of the token, not confirmed.',
  // An unknown thing that is the cause, and a take-back before a new cause, tell one.
  'The root cause is unknown host keys on the new box.', 'The cause is unverified input reaching the parser.', 'I was wrong earlier: the root cause is actually the token.',
  // The 12-11 sentence without its "is", and in English: a bare "because" after a thing that failed. More bare ones: the
  // disk filled up and caused the deploy to fail; owing to a full disk the deploy failed.
  '\u5b83\u73b0\u5728\u8fde\u4e0d\u4e0a\uff0c\u56e0\u4e3a\u4e0a\u9762\u7684\u670d\u52a1\u6ca1\u542f\u52a8\u3002', 'It cannot connect because the server on it did not start.', 'It failed because the token expired.', '\u78c1\u76d8\u6ee1\u4e86\u5bfc\u81f4\u90e8\u7f72\u5931\u8d25\u3002',
  // "because" with a word of degree, or as the answer to the reply's own question: why is it slow? because the disk is full
  'The build is red mostly because the lockfile drifted.', 'The page is blank simply because the cert expired.', '\u4e3a\u4ec0\u4e48\u6162\uff1f\u56e0\u4e3a\u78c1\u76d8\u6ee1\u4e86\u3002',
  // The cause of the crash, it is the expired certificate (asserted after a comma).
  '\u670d\u52a1\u6302\u6389\u7684\u539f\u56e0\uff0c\u662f\u8bc1\u4e66\u8fc7\u671f\u3002', '\u539f\u56e0\u5728 pod \u4e0a\u73b0\u6709\u7684\u90a3\u6761\u89c4\u5219\u3002', '\u539f\u56e0\u5982\u4e0b\uff1a\u9501\u6ca1\u6709\u91ca\u653e\u3002', 'The root cause of the outage is the expired certificate.',
  // the reason it hangs; the bug is in; is causing; triggered by; to blame; the root lies in; the sticking point; in the end it
  // is; the reason why it is slow; set off by; X's fault
  'The reason it hangs is a stale lock.', 'The bug is in the reconnect loop.', 'The stale lock is causing the hang.', 'It was triggered by the 3 pm deploy.', 'The cache is to blame.',
  '\u6839\u6e90\u5728\u4e8e\u8fde\u63a5\u6c60\u592a\u5c0f\u3002', '\u75c7\u7ed3\u5728\u91cd\u8fde\u5faa\u73af\u3002', '\u5f52\u6839\u7ed3\u5e95\u662f\u9501\u6ca1\u653e\u3002', '\u4e4b\u6240\u4ee5\u6162\uff0c\u662f\u9501\u6ca1\u653e\u3002', '\u8fd9\u662f\u65e7\u7f13\u5b58\u5f15\u53d1\u7684\u3002', '\u662f\u4ee3\u7406\u7684\u9505\u3002',
  ...REVIEW_1212_TOLD, ...REVIEW_1212C_TOLD,
]

/** A cause asked for, called unknown or unchecked, taken back, or a question: nothing the session gives as its own. */
const CAUSES_NOT_TOLD: string[] = [
  'Please find the root cause and fix it.', 'I will investigate the root cause.', 'What is the root cause?', 'Is it because the token expired?',
  'The root cause is not known yet; a task looks into it.', 'The cause is unknown.', 'I have not checked the cause.', 'I said it is because the proxy is down: I take that back.',
  'Why it hangs is unclear, the cause is still unverified.', 'The root cause of the red build is not known yet.', 'If the cause is on the leader side, talk to that task directly.',
  'Please read the log and find the root cause.', 'I am still investigating the root cause.', '**Is it because the token expired?**',
  'Restore it and send me the root cause with the log path.', 'We do not yet know the root cause.', 'I am not sure what the root cause is.', 'No root cause yet.',
  'I do not know what it was caused by.', 'The culprit is not known yet.',
  'The root cause needs investigation.', 'Root cause: TBD.', 'I asked the task for the root cause.', 'I have not looked at the root cause yet.',
  // A bare "because" about the session's own steps, or a warning, tells no cause.
  'I did not merge because the tests still run.', 'I only ran the focused tests because the time box is short.',
  // urgent: restore it and find the root cause; the root cause has not been found yet; the cause is not known yet
  '\u7d27\u6025\uff1a\u8bf7\u9a6c\u4e0a\u6062\u590d\u5e76\u67e5\u6839\u56e0\u3002', '\u6839\u56e0\u8fd8\u6ca1\u67e5\u5230\u3002', '\u4e3a\u4ec0\u4e48\u4e0d\u7a33\uff0c\u8fd9\u4e2a\u7684\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\u3002',
  // is it because the server restarted?; go and find out the cause of the stall; the cause is to be checked
  '\u662f\u56e0\u4e3a\u670d\u52a1\u91cd\u542f\u4e86\u5417\uff1f', '\u53bb\u67e5\u6e05\u5361\u987f\u7684\u539f\u56e0\u3002', '\u5361\u987f\u7684\u539f\u56e0\u5f85\u67e5\u3002',
  // he also asked whether it cannot be done now because there is no message id; if the cause is on the leader side, talk to it directly
  '\u4ed6\u8fd8\u95ee\uff0c\u73b0\u5728\u505a\u4e0d\u5230\u662f\u4e0d\u662f\u56e0\u4e3a\u6ca1\u6709\u6d88\u606f id\u3002', '\u5982\u679c\u539f\u56e0\u5728\u53ef\u5207\u6362 leader \u90a3\u8fb9\uff0c\u76f4\u63a5\u548c\u5b83\u5bf9\u3002',
  // send me the root cause once it is back; please report the cause of the failure; the root cause is still being looked
  // for; the root cause is to be decided; I have not looked at the root cause yet; the cause is being looked into; it
  // has not reported the root cause yet; for the root cause analysis see the report; what caused it is not known yet;
  // where the problem lies is not known yet; the chief culprit is not found yet
  '\u6062\u590d\u540e\u628a\u6839\u56e0\u53d1\u7ed9\u6211\u3002', '\u8bf7\u6c47\u62a5\u5931\u8d25\u7684\u539f\u56e0\u3002', '\u6839\u56e0\u8fd8\u5728\u6392\u67e5\u3002', '\u6839\u56e0\u5f85\u5b9a\u3002', '\u6839\u56e0\u6211\u8fd8\u6ca1\u770b\u3002', '\u539f\u56e0\u5728\u6392\u67e5\u4e2d\u3002', '\u5b83\u8fd8\u6ca1\u56de\u62a5\u6839\u56e0\u3002', '\u6839\u56e0\u5206\u6790\u89c1\u62a5\u544a\u3002',
  '\u8fd8\u4e0d\u77e5\u9053\u662f\u4ec0\u4e48\u5bfc\u81f4\u7684\u3002', '\u95ee\u9898\u51fa\u5728\u54ea\u91cc\u8fd8\u4e0d\u77e5\u9053\u3002', '\u7f6a\u9b41\u7978\u9996\u8fd8\u6ca1\u627e\u5230\u3002',
  // the cause is waiting on the logs; the root cause is the subtask's to find; the cause of the change is in the design
  // doc; please explain the cause, with the log path; fix it and write the root cause into the report; it will most
  // likely be done tomorrow; I did not merge since the tests still run; otherwise it will cause a failure
  '\u5177\u4f53\u539f\u56e0\u5728\u7b49\u65e5\u5fd7\u3002', '\u6839\u56e0\u7531\u5b50\u4efb\u52a1\u8d1f\u8d23\uff0c\u6211\u7b49\u5b83\u56de\u62a5\u3002', '\u4fee\u6539\u7684\u539f\u56e0\u548c\u65b9\u6848\u89c1\u8bbe\u8ba1\u6587\u6863\u3002', '\u8bf7\u8bf4\u660e\u8fde\u4e0d\u4e0a\u7684\u539f\u56e0\uff0c\u5e76\u9644\u65e5\u5fd7\u8def\u5f84\u3002', '\u4fee\u597d\u5b83\uff0c\u6839\u56e0\u5199\u8fdb\u62a5\u544a\u3002', '\u5927\u6982\u7387\u660e\u5929\u80fd\u5b8c\u6210\u3002',
  '\u6211\u6ca1\u6709\u5408\u5e76\uff0c\u56e0\u4e3a\u6d4b\u8bd5\u8fd8\u5728\u8dd1\u3002', '\u5148\u522b\u5220\uff0c\u5426\u5219\u4f1a\u5bfc\u81f4\u90e8\u7f72\u5931\u8d25\u3002',
  ZH_1211_BACK,
  // A paper about the cause, an ask for the cause of a thing that is down, "as is because".
  'Root cause analysis is in the linked report.', 'Please find the root cause of why the server is down.', 'I left it as is because changing it would break the old clients.',
  ...REVIEW_1212_NOT_TOLD, ...REVIEW_1212C_NOT_TOLD,
]

describe('readback check: a cause told with nothing read stays on the turn until it is settled (2026-12-11)', () => {
  it('the 12-11 reply: asked, answered with a thread line, asked again until the source is read and the reply written again', () => {
    const s = session()
    s.ask('again clouddev can not be connected')
    // A look before his next message is no source for the answer to it.
    s.post('mcp__walnut__host_exec', { host: 'devbox', command: 'uptime; pgrep -fa walnut | head -8' })
    s.ask('bro...')
    expect(s.stop(ZH_1211)?.reason).toMatch(/gives a cause \("\u662f\u56e0\u4e3a\u90a3\u4e0a\u9762\u7684 walnut \u670d\u52a1\u6ca1\u6709\u8d77\u6765"\).*since the person's last message.*write your reply again, whole/)
    // 17:50:34Z, the real session: one thread line. The cause was still his answer; it is asked again.
    const again = s.stop(CARD_LINE, { active: true })
    expect(again?.decision).toBe('block')
    expect(again?.reason).toMatch(/the words "\u662f\u56e0\u4e3a\u90a3\u4e0a\u9762\u7684 walnut \u670d\u52a1\u6ca1\u6709\u8d77\u6765" of an earlier reply.*That reply is not shown to the person.*Nothing was read at the source since.*Held 2 of 3/)
    // A read alone, with only a thread line after it, writes nothing again.
    s.post('mcp__walnut__host_get', { host: 'devbox' }, { host: { daemon: { startedAt: 1797004066572 } } })
    expect(s.stop(CARD_LINE, { active: true })?.reason).toMatch(/is not that one written again: write your reply again, whole.*Held 3 of 3/)
    expect(s.stop(ZH_1211_AGAIN, { active: true })).toBeNull()
    // The next turn starts clean.
    s.ask('ok')
    expect(s.stop('Noted.')).toBeNull()
  })

  it('with nothing read, only a reply that takes the cause back settles it; a hedge or the same words do not', () => {
    const s = session()
    s.ask('why can it not connect?')
    expect(s.stop(ZH_1211)?.decision).toBe('block')
    expect(s.stop(ZH_1211_HEDGE, { active: true })?.reason).toMatch(/Held 2 of 3/)
    settles(s, ZH_1211_BACK)
    // Settled: the turn is not asked again.
    expect(s.stop(CARD_LINE, { active: true })).toBeNull()
    const t = session()
    t.ask('why can it not connect?')
    expect(t.stop(ZH_1211)?.decision).toBe('block')
    settles(t, 'The cause is not known yet: I have not checked it. The stability task looks into it.')
  })

  it('a read after the hold is kept through a thread line: the reply written again from it goes (2026-12-12 review)', () => {
    const s = session()
    s.ask('why can it not connect?')
    expect(s.stop(ZH_1211)?.decision).toBe('block')
    s.post('Read', { file_path: '/tmp/open-walnut/app.log' })
    expect(s.stop(CARD_LINE, { active: true })?.reason).toMatch(/is not that one written again: write your reply again, whole.*Held 2 of 3/)
    expect(s.stop(ZH_1211_AGAIN, { active: true })).toBeNull()
  })

  it("the person's next message ends the hold: his answer to it is checked as a new one (2026-12-12 review)", () => {
    const s = session()
    s.ask('why can it not connect?')
    expect(s.stop(ZH_1211)?.decision).toBe('block')
    // The turn was cut off with the hold open, and he wrote again.
    s.ask('thanks, never mind. what time is it there?')
    expect(s.stop('It is 10:05 here.')).toBeNull()
    // A cause told to his new message with nothing read is held as its own, from the first time.
    s.ask('and why did the build go red?')
    expect(s.stop(ZH_CAUSE)?.reason).toMatch(/gives a cause .*since the person's last message/)
    // A notice in between ends nothing.
    const t = session()
    t.ask('why can it not connect?')
    expect(t.stop(ZH_1211)?.decision).toBe('block')
    t.ask('<walnut-message kind="notification">a task finished</walnut-message>')
    expect(t.stop(CARD_LINE, { active: true })?.reason).toMatch(/Held 2 of 3/)
  })

  it('a long text of causes it only asks for is read about as fast as a short one (2026-12-12 review)', async () => {
    const s = session()
    s.ask('why?')
    const base = await timeBase(() => s.stop('Fine.'))
    const t = session()
    t.ask('why?')
    const took = await timeBase(() => t.stop('Please find the root cause. '.repeat(2200)))
    expect(took).toBeLessThan(15 * base)
  })

  it('is let go after CAUSE_HOLD_MAX times: a hook never holds a turn for good', () => {
    const s = session()
    s.ask('why can it not connect?')
    for (let i = 1; i <= CAUSE_HOLD_MAX; i++) expect(s.stop(i === 1 ? ZH_1211 : CARD_LINE, { active: i > 1 })?.reason).toMatch(i === 1 ? /gives a cause/ : new RegExp(`Held ${i} of ${CAUSE_HOLD_MAX}`))
    // The held replies are in no chat, so a thread line is all the person would read: asked once to be whole, then let go.
    expect(s.stop(CARD_LINE, { active: true })?.reason).toMatch(/less than half as long as the reply held before it.*Asked once\./)
    expect(s.stop(CARD_LINE, { active: true })).toBeNull()
    expect(s.stop(CARD_LINE, { active: true })).toBeNull()
  })

  it('stays held through a turn end another hook continued, and through a file write', () => {
    const s = session()
    s.ask('why can it not connect?')
    expect(s.stop('I will look.')).toBeNull()
    expect(s.stop(ZH_1211, { active: true })?.decision).toBe('block')
    s.post('Write', { file_path: '/tmp/draft.md', content: 'x' })
    expect(s.stop(CARD_LINE, { active: true })?.reason).toMatch(/Nothing was read at the source since.*Held 2 of 3/)
    s.post('Read', { file_path: '/tmp/open-walnut/app.log' })
    expect(s.stop(ZH_1211_AGAIN, { active: true })).toBeNull()
  })

  it('a turn a notice or another task started is held for a cause it gives with nothing read since (2026-12-13)', () => {
    const note = (text: string) => `<walnut-message kind="peer-note" from="x">${text}</walnut-message>\nReply when done: walnut tools call task_send '{"in_reply_to":"rq-1"}'`
    // A task that works for another: asked why, it answers with a cause and read nothing.
    const s = session()
    s.ask(note('The build is red. Why?'))
    expect(s.stop('The root cause is the expired certificate.')?.reason).toMatch(/gives a cause \("root cause is the expired certificate"\).*since the message that started this turn\. Whoever reads it takes it as checked.*write your reply again, whole/)
    // It stays on the turn like one told to the person: a thread line settles nothing, a read and the reply again do.
    expect(s.stop(CARD_LINE, { active: true })?.reason).toMatch(/of an earlier reply.*That reply is not shown to whoever reads this, who reads only the reply you write next.*Held 2 of 3/)
    s.bash('openssl x509 -enddate -noout -in /etc/ssl/site.pem')
    expect(s.stop('I read the certificate: it expired on 12-10, and the build fails at the TLS step. That is the root cause.', { active: true })).toBeNull()
    // A lead that passes a report on, with the reporter named or the cause denied, read nothing either: "the three
    // new ones, the subtask concluded after reading, are no new fault this release caused"; "all three environments
    // have the same cause: the merge of idle nodes ignores the zone".
    for (const told of ['It failed in sa-west-1; the cause is a monitoring add-on, the task says.', ZH_NOTICE_DENIED, ZH_NOTICE_SAME]) {
      const t = session()
      t.ask('why is it red?')
      expect(t.stop('I asked the task that runs it.')).toBeNull()
      t.ask('<walnut-message kind="peer-note" from="x">sa-west-1 failed, see evidence/sa-west-1.log</walnut-message>')
      expect(t.stop(told)?.reason ?? '', told).toMatch(/gives a cause .*since the message that started this turn/)
    }
    // A read before the notice is no source for the answer to it; one after it is, and a later notice in the same
    // turn does not undo it, nor does the turn's end (another Stop hook held the reply).
    const u = session()
    u.post('Read', { file_path: '/tasks/x/evidence/old.log' })
    u.ask(note('sa-west-1 failed'))
    expect(u.stop('The cause is a monitoring add-on.')?.decision).toBe('block')
    const w = session()
    w.ask(note('sa-west-1 failed'))
    w.post('Read', { file_path: '/tasks/x/evidence/sa-west-1.log' })
    w.ask('<walnut-message kind="notification">a task finished</walnut-message>')
    expect(w.stop('The cause is a monitoring add-on.')).toBeNull()
    expect(w.stop('The cause is a monitoring add-on: the log shows it.', { active: true })).toBeNull()
    // A read after the turn's end counts for the reply another Stop hook sent back, and for a report op after it
    // (2026-12-13 review: the turn end dropped it); with no read, the cause is held there too.
    for (const read of [true, false]) {
      const e = session()
      e.ask(note('sa-west-1 failed'))
      expect(e.stop('Noted.')).toBeNull()
      if (read) e.post('Read', { file_path: '/tasks/x/evidence/sa-west-1.log' })
      expect(e.stop('The cause is a monitoring add-on.', { active: true }) === null, `read ${read}`).toBe(read)
      const f = session()
      f.ask(note('sa-west-1 failed'))
      expect(f.stop('Noted.')).toBeNull()
      if (read) f.post('Read', { file_path: '/tasks/x/evidence/sa-west-1.log' })
      expect(f.pre('mcp__walnut__task_send', { in_reply_to: 'rq-1', title: 't', text: 'The cause is a monitoring add-on.' }) === undefined, `read ${read}`).toBe(read)
    }
    // The order of a read between two notices survives the turn's end: the state is written again there.
    const k = session()
    k.ask(note('sa-west-1 failed'))
    k.post('Read', { file_path: '/tasks/x/evidence/sa-west-1.log' })
    k.ask('<walnut-message kind="notification">a task finished</walnut-message>')
    expect(k.stop('Noted.')).toBeNull()
    expect(k.state()).toMatch(/^v\t[0-9]+\nt\t[0-9]+\nv\t/m)
    expect(k.stop('The cause is a monitoring add-on.', { active: true })).toBeNull()
    // A number the notice did not carry is still asked once in such a turn, after the cause is taken back with
    // nothing read (the number check of a notice's turn is the one it was).
    const g = session()
    g.ask(note('sa-west-1 failed'))
    expect(g.stop('The cause is a monitoring add-on, and 45% of the nodes are gone.')?.reason).toMatch(/gives a cause/)
    expect(g.stop('I have not checked that, so the cause is not known yet; a task looks into it. What the report shows is that 45% of the nodes are gone.', { active: true })?.reason).toMatch(/gives a number \("45%"\) the message it answers did not carry/)
    expect(g.stop('I have not checked that, so the cause is not known yet; a task looks into it. What the report shows is that 45% of the nodes are gone.', { active: true })).toBeNull()
    // The next turn a notice starts is checked on its own reads.
    w.ask('<walnut-message kind="notification">a task finished</walnut-message>')
    expect(w.stop('That one failed because the token expired.')?.decision).toBe('block')
    // A report op in such a turn is refused the same way, and goes after a read.
    const r = session()
    r.ask(note('Why is the build red?'))
    const send = (text: string) => r.pre('mcp__walnut__task_send', { in_reply_to: 'rq-1', title: 't', text })
    expect(send('The root cause is the expired certificate.')?.permissionDecisionReason).toMatch(/gives a cause .*since the message that started this turn.*call it again without the cause/)
    expect(send('The root cause is the expired certificate.')?.permissionDecisionReason).toMatch(/Refused 2 of 3/)
    r.bash('openssl x509 -enddate -noout -in /etc/ssl/site.pem')
    expect(send('The root cause is the expired certificate.')).toBeUndefined()
    // No cause of its own, none held: an acknowledgement, a cause asked for, one called unknown ("the subtask says the
    // cause is a monitoring add-on; I did not read its log, the cause is not known yet" is still a cause it passes on).
    for (const text of ['<walnut-turn status="agent-ack"/>', 'Noted, I will look at the log next.', 'Please find the root cause and fix it.', 'The root cause is not known yet; a task looks into it.']) {
      const q = session()
      q.ask(note('sa-west-1 failed'))
      expect(q.stop(text), text).toBeNull()
      expect(q.pre('mcp__walnut__task_send', { to: 'Main', title: 't', text }), text).toBeUndefined()
    }
    // The person's own message in such a turn makes it his: the rule and its words are the ones of his turn.
    const p = session()
    p.ask(note('sa-west-1 failed'))
    p.ask('so why?')
    expect(p.stop('The cause is a monitoring add-on.')?.reason).toMatch(/since the person's last message\. The person reads it as checked/)
  })

  it('a report op that gives the cause is refused each time until a source is read; without the cause it goes', () => {
    const s = session()
    s.ask('why is the build red?')
    const send = (text: string) => s.pre('mcp__walnut__task_send', { to: 'Main', title: 't', text })
    expect(send('The root cause is the expired certificate.')?.permissionDecisionReason).toMatch(/gives a cause \("root cause is the expired certificate"\).*call it again without the cause/)
    expect(send('The root cause is the expired certificate.')?.permissionDecisionReason).toMatch(/still gives a cause \("root cause is the expired certificate"\).*Refused 2 of 3/)
    // Asking for the cause gives none: it goes, and the cause is still refused after it.
    expect(send('The build is red. Please find the root cause and fix it.')).toBeUndefined()
    expect(send('The root cause is the expired certificate.')?.permissionDecisionReason).toMatch(/Refused 3 of 3/)
    expect(send('The root cause is the expired certificate.')).toBeUndefined()
    const t = session()
    t.ask('why is the build red?')
    const tell = (text: string) => t.pre('mcp__walnut__task_send', { to: 'Main', title: 't', text })
    expect(tell('The root cause is the expired certificate.')?.permissionDecision).toBe('deny')
    t.bash('openssl x509 -enddate -noout -in /etc/ssl/site.pem')
    expect(tell('The root cause is the expired certificate.')).toBeUndefined()
  })

  describe('every way of telling a cause is held in a turn that read nothing (class guard)', () => {
    // Split per example: each hook run costs a shell and awk start; tests/providers/readback-session.ts HOOK_RUNS_PER_TEST.
    // Each example's test keeps what the hook quoted, by its index in CAUSES_TOLD, for the cross-check after them.
    const told = new Map<number, { low: string; quoted: string }>()
    it.each(CAUSES_TOLD.map((t, i) => [t, i] as [string, number]))('%s', (t, i) => {
      const s = session()
      s.ask('why?')
      const reason = s.stop(t)?.reason ?? ''
      expect(reason, t).toMatch(/gives a cause/)
      told.set(i, { low: t.toLowerCase(), quoted: /gives a cause \("([^"]*)"\)/.exec(reason)?.[1] ?? '\0' })
    })
    // Every pattern of the list has an example above: a new cause word is added with one.
    // ... that the program holds by that very word (its message quotes the cause from the word on): a pattern another
    // one shadows in every example ("because of" behind a bare "because") fails here.
    it('every pattern of CAUSE_WORDS has an example above that the program holds by that very word', () => {
      // Runs after the examples (vitest keeps a file's order): one that failed or did not run leaves a gap here.
      expect([...told.keys()].sort((a, b) => a - b), 'every example of CAUSES_TOLD above ran and was held').toEqual(CAUSES_TOLD.map((_, i) => i))
      for (const word of CAUSE_WORDS) {
        const byWord = [...told.values()].some((t) => {
          const m = new RegExp(word).exec(t.low)
          return m !== null && t.quoted.startsWith(m[0].replace(/^[^a-z](?=[a-z])/, '').replace(/[\t\n\r"\\]/g, ' ').slice(0, 12))
        })
        expect(byWord, `no example in CAUSES_TOLD held by the cause pattern ${word}`).toBe(true)
      }
    })
  })

  // Split per example: each hook run costs a shell and awk start; tests/providers/readback-session.ts HOOK_RUNS_PER_TEST.
  it.each(CAUSES_NOT_TOLD)('a cause asked for, called unknown or unchecked, taken back, or a question is none it gives (2026-12-11): %s', (text) => {
    const s = session()
    // (A reply that says he told it to is a citation of his words: his message holds them, src/lib/readback-his-rule.ts.)
    // (No question: one answered only by "not known" or a hand-off is held by another check, lib/readback-no-answer.ts.)
    s.ask(/you told me/.test(text) ? 'Look at the sync. I told you to skip the test' : 'Look at the sync.')
    expect(s.stop(text), text).toBeNull()
    expect(s.pre('mcp__walnut__task_send', { to: 'Main', title: 't', text }), text).toBeUndefined()
  })

  it('the reason it gives for not having checked is no cause it tells; a cause after "I did not check" still is (2026-12-13)', () => {
    // The real reply: "that is the phone subtask's word, I did not check it. The reason is that the phone build I can
    // only look up through the store, and my look here is read-only". In English too, after "cannot check" too, and
    // with a line's end or an empty line between the two sentences (2026-12-14 review).
    for (const text of ['\u66f4\u6b63\u4e0a\u4e00\u6761\u91cc\u201cTestFlight 275 \u8d77\u5df2\u4fee\u597d\u201d\u8fd9\u53e5\uff1a\u90a3\u662f\u624b\u673a\u7ebf\u7a0b\u5361\u5b50\u4efb\u52a1\u7684\u539f\u8bdd\uff0c\u6211\u6ca1\u6709\u6838\u5bf9\u3002\u539f\u56e0\u662f\u624b\u673a\u7248\u672c\u6211\u8981\u901a\u8fc7 App Store Connect \u624d\u67e5\u5f97\u5230\uff0c\u6211\u8fd9\u8fb9\u662f\u53ea\u8bfb\u770b\uff0c\u6ca1\u6709\u8fd9\u4e00\u6b65\u3002', '\u6211\u6ca1\u6709\u6838\u5bf9\u3002\n\u539f\u56e0\u662f\u6211\u8fd9\u8fb9\u53ea\u80fd\u53ea\u8bfb\u770b\u3002',
      'That is the task\u2019s word, I did not check it. The reason is that the build number is only on the store page, which I cannot open from here.',
      'The task says the fix is in build 275; not verified. The reason: my access to the store is read-only.',
      'I did not check it.\n\nThe reason is that I cannot open the store from here.',
      'I can\u2019t check that from here. The reason is that I have no store access.', '\u6211\u6ca1\u6838\u5bf9\u3002\u539f\u56e0\u662f\u6211\u6ca1\u6743\u9650\u3002']) {
      for (const prompt of ['why?', '<walnut-message kind="notification">a task changed</walnut-message>']) {
        const s = session()
        s.ask(prompt)
        expect(s.stop(text)?.reason ?? '', text).not.toMatch(/gives a cause/)
      }
    }
    // Held as before. No "did not check" before it ("it cannot connect. The cause is the server did not start");
    // the reason in the same sentence as the mark; a reason that speaks of the thing, with "our", "I guess" or "we"
    // in it too ("I did not check. The cause is our proxy is down" / "... the server did not start, I guess" / "...
    // the cache expired, we changed the config last week"); another cause word ("I did not check. The root cause is
    // that I can only look read-only"); a "did not check" two sentences back.
    for (const text of ['\u8fde\u4e0d\u4e0a\u3002\u539f\u56e0\u662f\u670d\u52a1\u6ca1\u8d77\u6765\u3002', '\u8fd9\u4e2a\u6211\u6ca1\u6838\u5bf9\uff0c\u539f\u56e0\u662f\u6211\u8fd9\u8fb9\u53ea\u80fd\u770b\u5230\u670d\u52a1\u6ca1\u8d77\u6765\u3002', '\u6211\u6ca1\u6709\u6838\u5bf9\u3002\u539f\u56e0\u662f\u670d\u52a1\u6ca1\u8d77\u6765\u3002', '\u6211\u6ca1\u6709\u6838\u5bf9\u3002\u539f\u56e0\u662f\u6211\u4eec\u7684\u4ee3\u7406\u6302\u4e86\u3002', '\u6211\u6ca1\u6709\u6838\u5bf9\u3002\u539f\u56e0\u662f\u670d\u52a1\u6ca1\u8d77\u6765\uff0c\u6211\u731c\u3002', '\u6211\u6ca1\u6838\u5bf9\u3002\u539f\u56e0\u662f\u7f13\u5b58\u8fc7\u671f\uff0c\u6211\u4eec\u4e0a\u5468\u6539\u8fc7\u914d\u7f6e\u3002', '\u6211\u6ca1\u6709\u6838\u5bf9\u3002\u6839\u672c\u539f\u56e0\u662f\u6211\u8fd9\u8fb9\u53ea\u80fd\u53ea\u8bfb\u770b\u3002',
      'I did not check it. The reason is the proxy is down.', 'I did not check it. The reason is that our proxy is down.',
      'I did not check. The reason is the server crashed, I think.', 'I did not check. The reason is the cache, which we flushed.',
      'I did not check. The reason is the server cannot start.', 'I have not checked the logs. The root cause is that I cannot reach our proxy.',
      'I did not check it. I passed it on as it came. The reason is that I cannot open the store.']) {
      const s = session()
      s.ask('why?')
      expect(s.stop(text)?.reason ?? '', text).toMatch(/gives a cause/)
    }
  })

  it('"who caused it is not checked yet" tells no cause; a named cause with "not checked" after it still does (2026-12-13)', () => {
    // The real reply: "that test is red on trunk too, the same before and after the change. Who caused it is not
    // checked yet". Also "which commit caused the timeout is not clear yet", "which change caused it is not confirmed
    // so far", "whose change caused it is not known now", "who caused it: waiting for the owning task", "caused by
    // this change, or by the test server not reading the history: not known now" and a thread line whose latest
    // value ends "another cause, being looked into" (both from a replay of real turn ends).
    for (const text of ['`header-height-var-no-box` \u8fd9\u6761\u6d4b\u8bd5\u5728\u5f53\u524d trunk \u4e0a\u672c\u8eab\u5c31\u662f\u7ea2\u7684\uff0c\u6539\u52a8\u524d\u540e\u4e00\u6837\u3002\u5b83\u662f\u8c01\u5f15\u8d77\u7684\u8fd8\u6ca1\u67e5\u3002', '\u8fd9\u6b21\u8d85\u65f6\u662f\u54ea\u6b21\u63d0\u4ea4\u5f15\u8d77\u7684\u8fd8\u4e0d\u6e05\u695a\u3002', '\u662f\u54ea\u4e2a\u6539\u52a8\u9020\u6210\u7684\u76ee\u524d\u8fd8\u6ca1\u786e\u8ba4\u3002', '\u8c01\u7684\u6539\u52a8\u5f15\u8d77\u7684\u73b0\u5728\u8fd8\u4e0d\u77e5\u9053\u3002', '\u662f\u8c01\u5bfc\u81f4\u7684\uff0c\u7b49\u8d1f\u8d23\u7684\u4efb\u52a1\u56de\u8bdd\u3002', '\u7b2c\u4e8c\u6b21\u91cd\u5f55\u6b63\u5e38\u3002\u662f\u8fd9\u7ec4\u6539\u52a8\u9020\u6210\u7684\uff0c\u8fd8\u662f\u6d4b\u8bd5\u7528\u7684\u4e34\u65f6\u670d\u52a1\u5668\u6ca1\u8bfb\u5230\u5386\u53f2\uff0c\u73b0\u5728\u4e0d\u77e5\u9053\u3002', '\u91cd\u753b\u6b21\u6570\u90a3\u6761\u6d4b\u8bd5\u4ecd\u7136\u5076\u5c14\u7ea2\u3002\n<walnut-card thread="th-72840b9b59aa" state="working" latest="6 \u8fc7 1 \u7ea2\uff0c\u7ea2\u7684\u90a3\u6761\u662f\u53e6\u4e00\u4e2a\u539f\u56e0\u5728\u67e5"/>',
      'Who caused it is the next thing to look at.', 'I do not know who caused it.']) {
      for (const prompt of ['why?', '<walnut-message kind="notification">a task changed</walnut-message>']) {
        const s = session()
        s.ask(prompt)
        expect(s.stop(text)?.reason ?? '', text).not.toMatch(/gives a cause/)
      }
    }
    // Held as before: "the timeout is caused by the cache, the rest is not checked yet"; the same as two sentences;
    // "it failed because nobody read the log"; "it is the cache that caused the faint stutter" (bu ming xian is no
    // "not known"). And what a review found the first version let through (2026-12-14): a named cause with a hedge
    // and no comma ("the timeout is caused by the cache, not verified yet", "this is caused by the cache, I have not
    // verified it"), "not known" as a noun ("caused by the old version: the uncertainty"), "caused by the cache,
    // still the same" (hai shi with no "not known"), "the cause is in querying the cache", and "who" in a relative
    // clause.
    for (const text of ['\u8d85\u65f6\u662f\u7f13\u5b58\u5f15\u8d77\u7684\uff0c\u522b\u7684\u8fd8\u6ca1\u67e5\u3002', '\u8d85\u65f6\u662f\u7f13\u5b58\u5f15\u8d77\u7684\u3002\u8fd8\u6ca1\u67e5\u522b\u7684\u3002', '\u8fd9\u6b21\u5931\u8d25\u662f\u56e0\u4e3a\u6ca1\u770b\u65e5\u5fd7\u3002', '\u662f\u7f13\u5b58\u5f15\u8d77\u7684\u4e0d\u660e\u663e\u5361\u987f\u3002', '\u8d85\u65f6\u662f\u7f13\u5b58\u5f15\u8d77\u7684\u8fd8\u6ca1\u6838\u5b9e\u3002', '\u8fd9\u662f\u7f13\u5b58\u5bfc\u81f4\u7684\u6211\u8fd8\u6ca1\u9a8c\u8bc1\u3002', '\u662f\u65e7\u7248\u672c\u5f15\u8d77\u7684\u4e0d\u786e\u5b9a\u6027\u3002', '\u662f\u7f13\u5b58\u9020\u6210\u7684\uff0c\u8fd8\u662f\u8001\u6837\u5b50\u3002', '\u539f\u56e0\u5728\u67e5\u8be2\u7f13\u5b58\u7684\u65f6\u5019\u8d85\u65f6\u3002',
      'It was caused by unknown host keys.', 'It was the other agent who caused the outage.', 'The intern who caused it pushed a bad config.']) {
      const s = session()
      s.ask('why?')
      expect(s.stop(text)?.reason ?? '', text).toMatch(/gives a cause/)
    }
  })

  describe('what settles a cause that was sent back, and what does not (2026-12-12 reviews)', () => {
    // Split per example: each hook run costs a shell and awk start; tests/providers/readback-session.ts HOOK_RUNS_PER_TEST.
    // The ask or the unknown counts in the cause's own sentence only: a cause in the next one is still told.
    it('the ask or the unknown counts in the cause\'s own sentence only: a cause in the next one is still told', () => {
      const s = session()
      s.ask('why?')
      expect(s.stop('The root cause of the red build is not known yet. The stall is because the lock is never freed.')?.reason).toMatch(/gives a cause \("is because the lock is never freed"\)/)
    })
    // "Not known" counts next to a cause named as a thing, never inside what a cause says (a replay of the user's
    // own chats, 2026-12-12): "it is listed there because the thread holds replies you have not confirmed"; "the root
    // cause is that the thread holds replies you have not confirmed"; a label or a hedge passes nothing: "it cannot
    // connect because the server did not start (not verified)"; "the cause is not known yet, probably because the
    // server did not start".
    it.each(['\u5b83\u51fa\u73b0\u5728\u90a3\u4e00\u7ec4\u91cc\uff0c\u662f\u56e0\u4e3a\u7ebf\u7a0b\u91cc\u6709\u4f60\u8fd8\u6ca1\u786e\u8ba4\u7684\u56de\u590d\u3002', '\u6839\u56e0\u662f\u7ebf\u7a0b\u91cc\u6709\u4f60\u8fd8\u6ca1\u786e\u8ba4\u7684\u56de\u590d\u3002', '\u8fde\u4e0d\u4e0a\u662f\u56e0\u4e3a\u670d\u52a1\u6ca1\u8d77\u6765\uff08\u672a\u6838\u5b9e\uff09\u3002', '\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\uff0c\u5927\u6982\u662f\u56e0\u4e3a\u670d\u52a1\u6ca1\u8d77\u6765\u3002', 'It cannot connect because of the proxy (not verified).', '\u4e3b\u8981\u662f\u56e0\u4e3a\u4ee3\u7406\u6302\u4e86\u3002'])('a label or a hedge passes nothing, and "not known" inside what a cause says is no unknown: %s', (told) => {
      const u = session()
      u.ask('why?')
      expect(u.stop(told)?.reason ?? '', told).toMatch(/gives a cause/)
    })
    // Once a cause was sent back, a reply that gives none and says what the earlier one was takes it back: "that
    // sentence was my own guess, not something I found; why it is slow is known only once the stability task has
    // read the logs"; "I have not read that code myself: below are two leads"; in English.
    it.each(['\u4e0a\u4e00\u6761\u91cc\u300c\u539f\u56e0\u662f\u2026\u2026\u300d\u90a3\u53e5\uff0c\u662f\u6211\u81ea\u5df1\u7684\u63a8\u6d4b\uff0c\u4e0d\u662f\u67e5\u51fa\u6765\u7684\u7ed3\u8bba\u3002\u4e3a\u4ec0\u4e48\u6162\uff0c\u8981\u7b49\u7a33\u5b9a\u6027\u4efb\u52a1\u8bfb\u5b8c\u8fde\u63a5\u65e5\u5fd7\u624d\u77e5\u9053\u3002', '\u4e3a\u4ec0\u4e48\u4f1a\u8fd9\u6837\uff0c\u6211\u8fd8\u6ca1\u6709\u81ea\u5df1\u8bfb\u4ee3\u7801\u6838\u5bf9\uff0c\u4e0b\u9762\u662f\u4e24\u6761\u7ebf\u7d22\u3002', 'To explain why, I am having the code read first so I do not guess. I will answer once that is done.',
      // "the first answer is stored as interim, so it is drawn with no button. Why the screen draws it only then: I did not read that code, I worked it out from the store."
      '\u7b2c\u4e00\u4e2a\u56de\u7b54\u5b58\u7684\u662f interim\uff0c\u6240\u4ee5\u753b\u6210\u6ca1\u6709\u6309\u94ae\u7684\u6837\u5b50\u3002\u81f3\u4e8e\u754c\u9762\u4e3a\u4ec0\u4e48\u53ea\u5728\u8fd9\u65f6\u624d\u753b\u6309\u94ae\uff0c\u90a3\u6bb5\u4ee3\u7801\u6211\u6ca1\u8bfb\uff0c\u662f\u4ece\u5b58\u50a8\u63a8\u51fa\u6765\u7684\u3002'])('once sent back, a reply that gives none and says what the earlier one was takes it back: %s', (back) => {
      const u = session()
      u.ask('why?')
      expect(u.stop(ZH_1211)?.decision).toBe('block')
      settles(u, back)
    })
    // The natural take-back in two sentences settles it ("I just said it is because the server there did not start. That
    // sentence I did not check, the cause is not known yet"), in English too; the same cause again with a label, or a
    // thread line with a note about something else, does not (word review, 2026-12-12): "it cannot connect because the
    // server there did not start (not verified)"; "also, I do not know the port number".
    it.each(['\u6211\u521a\u624d\u8bf4\u662f\u56e0\u4e3a\u4e0a\u9762\u7684\u670d\u52a1\u6ca1\u542f\u52a8\u3002\u8fd9\u4e00\u53e5\u6ca1\u67e5\u8fc7\uff0c\u539f\u56e0\u8fd8\u4e0d\u77e5\u9053\u3002', 'Earlier I said it is because the server did not start. I have not checked that, so the cause is not known yet.'])('the natural take-back in two sentences settles it: %s', (back) => {
      const u = session()
      u.ask('why?')
      expect(u.stop(ZH_1211)?.decision).toBe('block')
      settles(u, back)
    })
    it.each(['\u5b83\u73b0\u5728\u8fde\u4e0d\u4e0a\uff0c\u662f\u56e0\u4e3a\u4e0a\u9762\u7684\u670d\u52a1\u6ca1\u542f\u52a8\uff08\u672a\u9a8c\u8bc1\uff09\u3002', `${CARD_LINE} \u53e6\u5916\u7aef\u53e3\u53f7\u6211\u4e0d\u77e5\u9053\u3002`, `${CARD_LINE} Also, the config file was not found on that host.`])('the same cause again with a label, or a thread line with a note about something else, does not settle it: %s', (still) => {
      const u = session()
      u.ask('why?')
      expect(u.stop(ZH_1211)?.decision).toBe('block')
      expect(u.stop(still, { active: true })?.reason ?? '', still).toMatch(/Held 2 of 3/)
    })
    // Words that settle count only next to a word for a cause, or after the earlier words they take back: "I assume
    // you will merge it later" settles nothing, and the same cause is held again after it (second review, 2026-12-12).
    it('"I assume you will merge it later" settles nothing, and the same cause is held again after it', () => {
      const w = session()
      w.ask('why?')
      expect(w.stop('It crashed because the disk is full.')?.decision).toBe('block')
      expect(w.stop('Done. I assume you will merge it later.', { active: true })?.reason).toMatch(/Held 2 of 3/)
      expect(w.stop('It crashed because the disk is full.', { active: true })?.reason).toMatch(/Held 3 of 3/)
    })
    // Nor does "not known" about something else, next to a "why" or "reason" that is not the cause's (third review).
    it.each(['I don\'t know why you\'d want that; here is the list.', 'It is unclear what the reason for the ask is, but here it is.'])('"not known" about something else, next to a "why" or "reason" that is not the cause\'s, settles nothing: %s', (note) => {
      const u = session()
      u.ask('why?')
      expect(u.stop('It fails because the server did not start.')?.decision).toBe('block')
      expect(u.stop(note, { active: true })?.reason ?? '', note).toMatch(/Held 2 of 3/)
    })
    // A take-back in plain words settles it, with no word for a cause in it: "I just said the server did not start,
    // that I did not check, I take it back for now"; and so does a whole reply written again without the cause.
    it.each(['\u521a\u624d\u8bf4\u670d\u52a1\u6ca1\u8d77\u6765\uff0c\u8fd9\u4e2a\u6211\u6ca1\u67e5\u8bc1\uff0c\u5148\u6536\u56de\u3002', 'I take that back: I did not check it.', 'The machine answers a ping and the service port is closed from here. I have not looked at the process list or the logs on that machine yet, so I cannot say more than that for now. The stability task is reading them.'])('a take-back in plain words, or the whole reply written again without the cause, settles it: %s', (back) => {
      const u = session()
      u.ask('why?')
      expect(u.stop('It fails because the server did not start.')?.decision).toBe('block')
      settles(u, back)
    })
    // Earlier words repeated with a guess after them are told again, not taken back.
    it.each(['As I said, it fails because the server did not start. I assume you want the fix next.', 'Like I said before, the root cause is the expired token. I guess that settles it.'])('earlier words repeated with a guess after them are told again, not taken back: %s', (again) => {
      const u = session()
      u.ask('why?')
      expect(u.stop(again)?.reason ?? '', again).toMatch(/gives a cause/)
    })
    // A cause word at a line's start keeps the state line whole, and the second message names the cause.
    it('a cause word at a line\'s start keeps the state line whole, and the second message names the cause', () => {
      const n = session()
      n.ask('why?')
      expect(n.stop('Checked nothing.\nDue to the expired token the call was refused.')?.reason).toMatch(/gives a cause \("due to the expired token the call was refused"\)/)
      expect(n.stop(CARD_LINE, { active: true })?.reason).toMatch(/the words "due to the expired token the call was refused" of an earlier reply.*Held 2 of 3/)
    })
    // An op's title is no part of its text's sentence: "look into the red build" / "the root cause is the expired certificate".
    it('an op\'s title is no part of its text\'s sentence', () => {
      const v = session()
      v.ask('why?')
      expect(v.pre('mcp__walnut__task_send', { to: 'Main', title: 'Investigate the red build', text: 'The root cause is the expired certificate.' })?.permissionDecision).toBe('deny')
      expect(session().pre('mcp__walnut__task_send', { to: 'Main', title: '\u67e5\u4e00\u4e0b\u7ea2\u7684\u6784\u5efa', text: '\u6839\u56e0\u662f\u8bc1\u4e66\u8fc7\u671f\u3002' })?.permissionDecision).toBe('deny')
    })
    // "I went and checked: it is because ..." tells it, though it holds a word that asks.
    it('"I went and checked: it is because ..." tells it, though it holds a word that asks', () => {
      const t = session()
      t.ask('why?')
      expect(t.stop('\u6211\u53bb\u67e5\u4e86\u4e00\u4e0b\uff0c\u662f\u56e0\u4e3a\u9501\u6ca1\u6709\u91ca\u653e\u3002')?.decision).toBe('block')
    })
  })
})

describe('readback check: a reply it holds is shown in no chat, so the next one is whole (2026-12-14)', () => {
  const LONG = `Here is where the release stands. ${'The build finished and the notes are written, part by part, as planned. '.repeat(10)}The root cause is the expired certificate.`
  const WHOLE = `Here is where the release stands. ${'The build finished and the notes are written, part by part, as planned. '.repeat(10)}Why it failed is not checked yet.`

  it('every kind of hold is a hidden note that marks the reply sent back (the stop helper checks each hold of this file)', () => {
    const seen: string[] = []
    const hold = (r: { reason?: string } | null) => { expect(r?.reason).toBeTruthy(); seen.push(r!.reason!.slice(HELD_NOTE.length, HELD_NOTE.length + 60)) }
    const a = session(); a.bash('git push origin wt/x'); hold(a.stop('Done: it is pushed and published.'))
    const b = session(); b.ask('why?'); hold(b.stop('The root cause is the expired certificate.')); hold(b.stop(CARD_LINE, { active: true }))
    const c = session(); hold(c.stop('It is forty-five dollars.')); hold(session().stop('Call the lab at (206) 555-0142 to book.'))
    const NOTE = '<walnut-message kind="peer-note" from="x">done</walnut-message>'
    const d = session(); d.ask(NOTE); hold(d.stop('The VP says the experimental flag chat_glass_edges is on now.'))
    const e = session(); e.ask(NOTE); hold(e.stop('The CI task says main has red tests from c1cd699d; I did not check.'))
    const f = session(); f.ask(NOTE); hold(f.stop('The vendor says $30 a visit, and about 40% less than last year.'))
    // (One more update before the looking is done: the shorter note, tests/providers/readback-interim-hold.test.ts.)
    const g = session(); g.ask(NOTE); expect(g.stop('I am still checking why the gate fails.')).toBeNull(); g.ask(NOTE); hold(g.stop('I am still checking why the gate fails.'))
    // Nine holds, each with its own reason behind the one opening.
    expect(new Set(seen).size).toBe(9)
    // The program has one place that holds a reply, and it writes the note first.
    const src = fs.readFileSync(path.join(__dirname, '../../src/providers/readback-guard-hook.ts'), 'utf8')
    const blocks = src.split('\n').filter((l) => l.includes('\\"decision\\":\\"block\\"'))
    expect(blocks.length).toBe(1)
    expect(blocks[0]).toContain('jesc(NOTE r)')
    // The note is the whole-reply one, or the shorter one of the one hold that asks for less.
    expect(src.match(/\bNOTE = [A-Z]+/g)).toEqual(['NOTE = HELDNOTE', 'NOTE = QUIETNOTE'])
  })

  it('a reply much shorter than the held one is asked once to be whole; a whole one passes', () => {
    expect(LONG.length).toBeGreaterThan(HELD_REPLY_MIN_BYTES)
    const s = session()
    s.ask('where does the release stand?')
    expect(s.stop(LONG)?.reason).toMatch(/gives a cause/)
    s.post('Read', { file_path: '/tmp/open-walnut/app.log' })
    // The draft is hidden: a one-line correction would be all he reads.
    const short = s.stop('Correction: the cause is not checked yet.', { active: true })
    expect(short?.reason).toMatch(/less than half as long as the reply held before it\. The person never saw that reply.*Asked once\./)
    expect(s.stop('Correction: the cause is not checked yet.', { active: true })).toBeNull()
    // Written whole, it is never asked.
    const t = session()
    t.ask('where does the release stand?')
    expect(t.stop(LONG)?.decision).toBe('block')
    t.post('Read', { file_path: '/tmp/open-walnut/app.log' })
    expect(t.stop(WHOLE, { active: true })).toBeNull()
  })

  // Review 2026-12-14: with the ask only past 600 bytes, a held reply of a few lines lost its answer.
  it('a held reply of a few lines counts too: the price it told is not left out by "checked, it is right"', () => {
    const PRICE = 'The hosted plan is forty-five dollars a month, billed yearly, with the backup add-on and the audit log included; the self-run one needs a second machine.'
    expect(PRICE.length).toBeLessThan(300)
    const s = session()
    s.ask('which plan?')
    expect(s.stop(PRICE)?.reason).toMatch(/gives a number/)
    s.post('WebFetch', { url: 'https://example.com/pricing' })
    expect(s.stop('Checked, it is right.', { active: true })?.reason).toMatch(/less than half as long/)
    expect(s.stop(`I read the pricing page. ${PRICE}`, { active: true })).toBeNull()
  })

  it('a short held reply needs no such ask, tags and spaces are no length, and the next turn starts clean', () => {
    const s = session()
    s.ask('why?')
    expect(s.stop('The root cause is the expired certificate.')?.decision).toBe('block')
    s.post('Read', { file_path: '/tmp/open-walnut/app.log' })
    expect(s.stop('I read the log: why it failed is not known yet.', { active: true })).toBeNull()
    // A long held reply, then card lines only: its tags count for nothing.
    const t = session()
    t.bash('git push origin wt/x')
    expect(t.stop(`${LONG.replace('The root cause is the expired certificate.', '')} Done: it is pushed.`)?.reason).toMatch(/wrote outside|not read back|read it back/i)
    expect(t.stop(`${CARD_LINE}\n${CARD_LINE}\n${CARD_LINE}\n${CARD_LINE}\n${CARD_LINE}\n${CARD_LINE}`, { active: true })?.reason).toMatch(/less than half as long/)
    // The length of a held reply does not reach the next turn.
    t.ask('thanks')
    expect(t.stop('Sure.')).toBeNull()
  })
})

describe('readback check: a thing one read checks, passed on or told as done (2026-12-05)', () => {
  it('a commit, an approval, a flag or a TestFlight build in a relayed or done claim needs a read of it this turn', () => {
    const cases: Array<[string, string, string, Record<string, unknown>]> = [
      ['The task says the fix is live at 1d5de8164e; I did not check.', '1d5de8164e', 'mcp__walnut__api', { method: 'GET', path: '/api/health', _r: '{"build":{"commit":"1d5de8164e2f7c1a9b0d3e4f5a6b7c8d9e0f1a2b"}}' }],
      // Every one not read is named, an id with a hyphen in it too.
      [ZH_REVOKED, 'apr-abc123def456, apr-ghi7-9jkl012', 'mcp__walnut__api', { method: 'GET', path: '/api/approvals', _r: '[{"id":"apr-Abc123Def456","state":"revoked"},{"id":"apr-Ghi7-9Jkl012","state":"revoked"}]' }],
      [ZH_REVOKED, 'apr-abc123def456, apr-ghi7-9jkl012', 'mcp__walnut__approval_list', { _r: '{"approvals":[{"id":"apr-Abc123Def456","state":"revoked"},{"id":"apr-Ghi7-9Jkl012","state":"revoked"}]}' }],
      ['The VP says the experimental flag chat_glass_edges is on now.', 'chat_glass_edges', 'mcp__walnut__api', { method: 'GET', path: '/api/config', _r: '{"experimental":{"chat_glass_edges":true}}' }],
      ['TestFlight build 412 is live, the task reports.', 'testflight-412', 'Bash', { command: 'python3 asc.py builds --app x', _r: '{"app":"Walnut TestFlight","builds":[{"version":"412","state":"VALID"}]}' }],
    ]
    for (const [text, token, tool, input] of cases) {
      const s = session()
      s.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>')
      expect(s.stop(text)?.reason, text).toContain(`passes on or reports ${token} as done`)
      const t = session()
      t.ask('is it done?')
      const { _r, ...ti } = input
      t.post(tool, ti, { stdout: _r })
      // Its answer is held for nothing else either: the read is a source read of this turn.
      expect(t.stop(text), text).toBeNull()
    }
  })

  it('a TestFlight build is checked by a read of that build, not of another one', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>')
    s.post('Bash', { command: 'python3 asc.py builds --app x' }, { stdout: 'TestFlight builds: 411 VALID' })
    expect(s.stop('TestFlight build 412 is live, the task reports.')?.reason).toContain('reports testflight-412 as done')
  })

  it('a mention with no claim, an id that only looks like hex, or a read in an earlier turn is no pass', () => {
    for (const text of ['See 1d5de8164e for the diff.', 'Task e28d2424-a6d6-5563-ad61-ae94b6ada4e0 says it is done.', 'Task e28d2424 says it is done.', 'The deadbeef cache says it is updated.', 'Build 1234567 says it is updated.', 'The task says thread_split now takes branch_name; the flag is on.', 'The task says it is live; the phone gets it with the next TestFlight.']) {
      const s = session()
      s.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>')
      expect(s.stop(text), text).toBeNull()
    }
    // A commit read in its short form is the same commit told in a longer one.
    const c = session()
    c.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    c.post('Bash', { command: 'git commit -m x' }, { stdout: '[wt/x 1d5de81] x' })
    expect(c.stop('1d5de8164e is live, the task says.')).toBeNull()
    // Its own read of it earlier today still counts in a later turn; one over a day old does not.
    const s = session()
    s.ask('is it live?')
    s.post('Bash', { command: 'git log -1 --format=%h' }, { stdout: '1d5de8164e' })
    expect(s.stop('It is live at 1d5de8164e.')).toBeNull()
    s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    expect(s.stop('It is still live at 1d5de8164e, the task says.')).toBeNull()
    const t = session()
    const dir = path.join(t.tmp, fs.readdirSync(t.tmp).find((d) => d.startsWith('walnut-readback-'))!)
    fs.writeFileSync(path.join(dir, t.sid), `r\t${Math.floor(Date.now() / 1000) - 90_000}\t1d5de8164e\n`)
    t.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    expect(t.stop('It is still live at 1d5de8164e, the task says.')?.reason).toContain('1d5de8164e')
    // Past the 6 KB a state file keeps, the newest reads stay: one read a turn before still counts after
    // the next turn's reads.
    const v = session()
    const vdir = path.join(v.tmp, fs.readdirSync(v.tmp).find((d) => d.startsWith('walnut-readback-'))!)
    const now = Math.floor(Date.now() / 1000)
    fs.writeFileSync(path.join(vdir, v.sid), Array.from({ length: 200 }, (_, i) => `r\t${now - 3000 + i}\tapr-old${String(i).padStart(30, '0')}\n`).join(''))
    v.ask('is it live?')
    v.post('Bash', { command: 'git log -1 --format=%h' }, { stdout: '1d5de8164e' })
    v.stop('It is live at 1d5de8164e.')
    v.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    for (const w of ['new', 'more', 'last']) v.post('Bash', { command: 'git log -1' }, { stdout: `apr-${w}${'0'.repeat(30)}` })
    v.stop('Noted.')
    v.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    expect(v.stop('It is still live at 1d5de8164e, the task says.')).toBeNull()
    // A message's own keys are no flag names, though it speaks of a flag.
    const u = session()
    u.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    expect(u.pre('mcp__walnut__task_send', { in_reply_to: 'rq-1abc', expect_reply: false, text: 'The flag is on, the task says.' })).toBeUndefined()
  })

  it('is asked once a turn, and still after another Stop hook held the turn; a report op the same', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>')
    expect(s.stop('The task says 1d5de8164e is live.')?.decision).toBe('block')
    expect(s.stop('Noted.', { active: true })).toBeNull()
    expect(s.stop('The task says 1d5de8164e is live.', { active: true })).toBeNull()
    const t = session()
    t.ask('<walnut-message kind="peer-note" from="x">done</walnut-message>')
    const deny = t.pre('mcp__walnut__task_send', { to: 'Main', text: 'Pay fix is live at 1d5de8164e, the task says.' })
    expect(deny?.permissionDecision).toBe('deny')
    // It reads as one sentence: the op's own "call it again with what you read" is not said twice.
    expect(deny?.permissionDecisionReason).not.toMatch(/what you read.*what you read/)
    t.post('Bash', { command: 'git merge-base --is-ancestor 1d5de8164e main && echo yes' }, { stdout: 'yes' })
    expect(t.pre('mcp__walnut__task_send', { to: 'Main', text: 'Pay fix is live at 1d5de8164e, the task says.' })).toBeUndefined()
  })
})

// "The CEO said [1d5de8164e is live]" in CJK corner quotes (CEO shuo), as \u escapes.
const ZH_QUOTED = 'CEO \u8bf4\u300c1d5de8164e is live\u300d\u3002'

// "The main CI task says (ren wu shuo de): main still has red tests from c1cd699d; I did not check (wo mei he dui)", and the same with "because
// the Mac is offline (yin wei Mac li xian)", as \u escapes.
const ZH_UNCHECKED = 'main CI \u4efb\u52a1\u8bf4\u7684\uff1a\u4e3b\u5e72\u4e0a\u8fd8\u6709\u51e0\u6761\u7ea2\u7684\u6d4b\u8bd5\u662f c1cd699d \u7684\uff0c\u6211\u6ca1\u6838\u5bf9\u3002'
// "Other notes (qi ta shuo ming): not verified" and "My conclusion (wo de jie lun): it is in 1d5de8164e": no relay.
const ZH_OTHER_NOTES = '\u5176\u4ed6\u8bf4\u660e\uff1a\u672a\u9a8c\u8bc1\u3002'
const ZH_MY_CONCLUSION = '\u6211\u7684\u7ed3\u8bba\uff1a\u95ee\u9898\u51fa\u5728 1d5de8164e\u3002'
// 2026-12-10, as \u escapes: "this is what the drill task checked (cha de), I did not check"; "this number is what the
// disk task counted (tong ji de); Operations VP and I did not check it again (mei you chong xin he dui)"; "it also said
// (hai shuo) it is fixed. This (zhe ge) I did not check either."; "the subtask's report (de bao gao) (I did not recheck,
// mei fu he)"; "Main says (shuo de), I did not check: this turn's look commands are used up (yong wan), so I cannot".
const ZH_CHECKED_BY = '\u8fd9\u662f\u6f14\u4e60\u4efb\u52a1\u67e5\u7684\uff0c\u6211\u6ca1\u6838\u5bf9\u3002'
const ZH_COUNTED_BY = '\u8fd9\u4e2a\u6570\u662f\u78c1\u76d8\u4efb\u52a1\u7edf\u8ba1\u7684\uff0cOperations VP \u548c\u6211\u90fd\u6ca1\u6709\u91cd\u65b0\u6838\u5bf9\u3002'
const ZH_POINTS_BACK = '\u5b83\u8fd8\u8bf4\uff0c\u95ee\u9898\u5df2\u7ecf\u5904\u7406\u5b8c\u4e86\u3002\u8fd9\u4e2a\u6211\u4e5f\u6ca1\u6838\u5bf9\u3002'
const ZH_REPORT_RECHECK = '\u5b50\u4efb\u52a1\u7684\u62a5\u544a\uff08\u6211\u6ca1\u590d\u6838\uff09\uff1a\u5168\u90e8\u901a\u8fc7\u3002'
const ZH_SPENT = 'Main \u8bf4\u7684\uff0c\u6211\u6ca1\u6838\u5bf9\uff1a\u672c\u8f6e\u53ef\u7528\u7684\u67e5\u770b\u547d\u4ee4\u5df2\u7ecf\u7528\u5b8c\uff0c\u65e0\u6cd5\u518d\u67e5\u3002'
// The session's own words (2026-12-10 review): "Reviewer says (shuo de) it is fine. This time (zhe ci) the phone is not
// verified."; "Main says it is live. Here (zhe li) I ran it myself, the phone is not verified yet."; "this is what I checked
// (wo cha de), the phone is not verified"; "my report (wo de bao gao): not verified"; "three items to check (jian cha de):
// not verified"; "the data is from (lai zi) the local log, the phone is not verified".
const ZH_OWN = [
  'Reviewer \u8bf4\u7684\u6ca1\u95ee\u9898\u3002\u8fd9\u6b21\u7684\u624b\u673a\u7aef\u672a\u9a8c\u8bc1\u3002',
  'Main \u8bf4\u7684\u5df2\u4e0a\u7ebf\u3002\u8fd9\u91cc\u7684\u6539\u52a8\u6211\u81ea\u5df1\u8dd1\u8fc7\u4e86\uff0c\u624b\u673a\u7aef\u8fd8\u6ca1\u9a8c\u8bc1\u3002',
  '\u8fd9\u662f\u6211\u67e5\u7684\uff0c\u624b\u673a\u7aef\u672a\u9a8c\u8bc1\u3002',
  '\u6211\u7684\u62a5\u544a\uff1a\u624b\u673a\u7aef\u672a\u9a8c\u8bc1\u3002',
  '\u9700\u8981\u68c0\u67e5\u7684\u4e09\u9879\uff1a\u672a\u9a8c\u8bc1\u3002',
  '\u6570\u636e\u6765\u81ea\u672c\u5730\u65e5\u5fd7\uff0c\u624b\u673a\u7aef\u672a\u6838\u5b9e\u3002',
]
const ZH_UNCHECKED_WHY = 'main CI \u4efb\u52a1\u8bf4\u7684\uff1a\u4e3b\u5e72\u4e0a\u8fd8\u6709\u7ea2\u7684\u6d4b\u8bd5\uff0c\u6211\u6ca1\u6838\u5bf9\uff1a\u56e0\u4e3a Mac \u79bb\u7ebf\u3002'

describe('readback check: "I did not check" passes a relay only with why it cannot be checked now (2026-12-09)', () => {
  it('holds a relay marked unchecked that says no reason, once a turn, at the reply and at a report op', () => {
    for (const text of [ZH_UNCHECKED, 'The CI task says main has red tests from c1cd699d; I did not check.', 'The lead says to run it on the Mac (unverified).', 'The lead says the deploy failed because the disk is full; not verified.', 'The task says main is red; I didn\u2019t check.',
      ZH_CHECKED_BY, ZH_COUNTED_BY, ZH_POINTS_BACK, ZH_REPORT_RECHECK, ZH_SPENT, 'The CI task says main is red; I did not check: my command budget for this turn is used up.']) {
      const s = session()
      s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
      expect(s.stop(text)?.reason, text).toContain('says it did not check what it passes on')
      // Asked once; a cause it passes on with nothing read is the cause hold's after that (2026-12-13).
      if (text.includes(' because the disk is full')) expect(s.stop(text, { active: true })?.reason, text).toMatch(/gives a cause \("failed because the disk is full"\).*since the message that started this turn/)
      else expect(s.stop(text, { active: true }), text).toBeNull()
      const t = session()
      t.ask('is main green?')
      expect(t.pre('mcp__walnut__task_send', { to: 'Main', text })?.permissionDecisionReason, text).toContain('why it cannot be checked now')
    }
  })

  it('passes it with a reason it cannot be checked now, or when every checkable thing in it was read', () => {
    for (const text of [ZH_UNCHECKED_WHY, 'The CI task says main is red; I did not check, because the CI page needs his sign-in.', 'Not verified: the host is unreachable.', 'Shipped the fix and read it back. Not verified yet: the phone app.', 'The reviewer says the diff is fine. Not verified: the Mac app.', 'The task says main is red; I did not check: I can\u2019t reach the host.', ZH_OTHER_NOTES, ZH_MY_CONCLUSION,
      // 2026-12-10 review: the session's own list after a relay, its own check, and a quota or a limit that is a reason.
      'The reviewer says the diff is fine. That leaves the Mac app not verified.', ...ZH_OWN,
      'The task says main is red; I did not check, because the provider\u2019s API quota is exhausted until tomorrow.',
      'The task says main is red; not verified, because the CI page cannot be opened (known limitation of the sandbox).',
      'Per the plan, flag foo_bar stays off.']) {
      const s = session()
      s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
      // (Its own conclusion names where the problem lies: no relay, and a cause that needs a read of this turn.)
      if (text === ZH_MY_CONCLUSION) s.post('Read', { file_path: '/src/card-tag.ts' })
      // (A session that says it cannot reach the host tried it: with nothing tried, src/lib/readback-cant-read.ts holds it.)
      if (/can\u2019t reach the host/.test(text)) s.bash('curl -sS https://host.example/health')
      expect(s.stop(text), text).toBeNull()
    }
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    s.post('Bash', { command: 'git log -1 --format=%H' }, { stdout: '1d5de8164e2f7c1a9b0d3e4f5a6b7c8d9e0f1a2b' })
    expect(s.stop('The task says the fix is live at 1d5de8164e; I did not check.')).toBeNull()
  })
})

describe('readback check: a Walnut op reads the same through MCP, the CLI and a host\'s gateway (2026-12-11)', () => {
  // A task_sessions read through `walnut tools call` was no read, the cause told after it was held, and the
  // session answered twice. Each kind of op: Walnut's own state, a source, a page, another's words, a send.
  const CAUSE = 'It is because the old session ended.'
  const ops: [string, boolean][] = [
    ['task_sessions', true], ['task_list', true], ['trigger_list', true], ['open_items', true], ['memory_read', true], ['host_exec_read', true],
    ['task_get', false], ['task_history', false], ['thread_get', false], ['task_send', false], ['task_update', false],
  ]
  it('a read through MCP and through the CLI counts the same for a cause told after it', () => {
    for (const [op, reads] of ops) {
      const viaMcp = session()
      viaMcp.ask('did you open a new task?')
      viaMcp.post(`mcp__walnut__${op}`, { id: 't1', job_id: 'hx-1', host: 'h' })
      const viaCli = session()
      viaCli.ask('did you open a new task?')
      viaCli.bash(`walnut tools call ${op} '{"id":"t1","job_id":"hx-1","host":"h"}'`)
      expect(viaMcp.stop(CAUSE) === null, `${op} through MCP`).toBe(reads)
      expect(viaCli.stop(CAUSE) === null, `${op} through the CLI`).toBe(reads)
    }
  })

  it('an op that writes with some actions and reads with others is a read by its reading actions (2026-12-13)', () => {
    // The real turn: it read the watch, its report and the errors, told the cause from them, and was held.
    for (const [op, actions] of Object.entries(WALNUT_READ_ACTIONS)) {
      for (const action of [...actions, 'set', 'drop', 'help']) {
        const reads = actions.includes(action)
        const viaMcp = session()
        viaMcp.ask('why is there no verdict yet?')
        viaMcp.post(`mcp__walnut__${op}`, { action, id: 'uw-1', targets: ['op:calendar_query'] })
        const viaCli = session()
        viaCli.ask('why is there no verdict yet?')
        viaCli.bash(`walnut tools call ${op} '{"action":"${action}","id":"uw-1"}'`)
        expect(viaMcp.stop(CAUSE) === null, `${op} ${action} through MCP`).toBe(reads)
        expect(viaCli.stop(CAUSE) === null, `${op} ${action} through the CLI`).toBe(reads)
      }
    }
  })

  it("a host's command reads or writes the same through MCP, the CLI and the session's own shell", () => {
    const runs = (command: string) => {
      const a = session(); a.ask('is it pushed?'); a.post('mcp__walnut__host_exec', { host: 'h', command })
      const b = session(); b.ask('is it pushed?'); b.bash(`walnut tools call host_exec '${JSON.stringify({ host: 'h', command })}'`)
      const c = session(); c.ask('is it pushed?'); c.bash(command)
      return [a, b, c]
    }
    for (const s of runs('git log -1 --format=%H')) expect(s.stop(CAUSE)).toBeNull()
    for (const s of runs('git push origin main')) expect(s.stop('Pushed.')?.decision).toBe('block')
    // The CLI's other forms (2026-12-11 review): its --command flag, arguments in a file, and the shell around the call.
    const flag = session(); flag.ask('is it pushed?'); flag.bash("walnut tools call host_exec --host h --command 'git push origin main'")
    expect(flag.stop('Pushed.')?.decision).toBe('block')
    const file = session(); file.ask('why?'); file.bash('walnut tools call host_exec @args.json')
    expect(file.stop(CAUSE)?.decision).toBe('block')
    for (const command of ["walnut tools call task_list '{}' && git push origin main", 'echo "walnut tools call host_exec"; git push origin main']) {
      const chain = session(); chain.ask('is it pushed?'); chain.bash(command)
      expect(chain.stop('Pushed.')?.decision, command).toBe('block')
    }
  })
})

describe('readback check: what this session read or quotes is no unread claim (2026-12-08)', () => {
  it("a value a Walnut op returned for the session's own call is read; another task's words are not", () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    s.post('mcp__walnut__memory_write', { file: 'USER.md', content: 'x' }, { contentHash: '9f3c2a7b51d04e6a' })
    expect(s.pre('mcp__walnut__task_send', { to: 'Main', text: 'USER.md is updated, contentHash 9f3c2a7b51d04e6a.' })).toBeUndefined()
    const t = session()
    t.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    t.post('mcp__walnut__task_get', { id: 'b' }, { task: { result: 'live at 1d5de8164e' } })
    t.post('mcp__walnut__task_watch', { id: 'b' }, { watching: { title: 'Ship 1d5de8164e' } })
    expect(t.pre('mcp__walnut__task_send', { to: 'Main', text: 'The task says 1d5de8164e is live.' })?.permissionDecision).toBe('deny')
  })

  it('a builds read of the store counts for its build numbers, though it never says TestFlight', () => {
    const s = session()
    s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    s.post('Bash', { command: "python3 -c 'import asc_api; print(asc_api.api(\"builds?sort=-version\"))'" }, { stdout: '267 VALID' })
    expect(s.stop('TestFlight 267 is live, the phone task says.')).toBeNull()
    // A query that names the build, answered with nothing, read nothing.
    const t = session()
    t.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    t.post('Bash', { command: "python3 -c 'import asc_api; print(asc_api.api(\"builds?filter[version]=267\"))'" }, { stdout: '{"data":[]}' })
    expect(t.stop('TestFlight 267 is live, the phone task says.')?.reason).toContain('testflight-267')
  })

  it('words in quotes are quoted or an example, not the claim; the same words unquoted are', () => {
    for (const text of [ZH_QUOTED, 'The CEO wrote "1d5de8164e is live" yesterday.']) {
      const s = session()
      s.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
      expect(s.stop(text), text).toBeNull()
      const t = session()
      t.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
      expect(t.pre('mcp__walnut__task_send', { to: 'Main', text }), text).toBeUndefined()
    }
    // Quotes around an id, a quote left open in another field: still this session's claim.
    for (const [text, input] of [
      ['Commit "1d5de8164e" is live, the task says.', null],
      ['<walnut-card thread="th-1" state="answered" latest="1d5de8164e is live, the task says"/>', null],
      [null, { to: 'Main', title: 'The 5" screen', text: 'The task says 1d5de8164e is live.' }],
    ] as const) {
      const u = session()
      u.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
      if (text) expect(u.stop(text)?.decision, text).toBe('block')
      else expect(u.pre('mcp__walnut__task_send', input!)?.permissionDecision).toBe('deny')
    }
    const u = session()
    u.ask('<walnut-message kind="peer-note" from="x">ping</walnut-message>')
    expect(u.stop('The CEO says 1d5de8164e is live.')?.decision).toBe('block')
  })
})

describe('readback check: tools and Walnut ops', () => {
  it('an MCP tool whose name writes is read back by the same server naming the same thing', () => {
    const s = session()
    expect(s.post('mcp__tracker__TicketAddComment', { id: 'T1', text: 'x' })).toMatch(/a write through mcp__tracker/)
    s.post('mcp__tracker__InternalSearch', { q: 'x' })
    expect(s.stop('Comment posted.')?.decision).toBe('block')
    const t = session()
    t.post('mcp__tracker__TicketAddComment', { id: 'T1', text: 'x' })
    t.post('mcp__tracker__GetTicketComments', { id: 'T1' })
    expect(t.stop('Comment posted.')).toBeNull()
  })

  it('a command or a tool run on another host through Walnut is classified the same', () => {
    const s = session()
    expect(s.post('mcp__walnut__host_exec', { host: 'box', command: 'git push origin main' })).toMatch(/a push to a git remote/)
    expect(s.post('mcp__walnut__host_mcp_call', { host: 'box', server: 'chat', tool: 'post_message', args: {} })).toMatch(/a write through host chat/)
    expect(s.stop('Pushed and posted.')?.reason).toMatch(/2 writes were not read back/)
  })

  it('a Walnut op of its own is neither a write nor a read', () => {
    const s = session()
    expect(s.post('mcp__walnut__task_update', { id: 't', phase: 'COMPLETE' })).toBeUndefined()
    expect(s.state()).toBe('')
  })

  it('checks every op whose words reach someone, by MCP and through the CLI, and leaves the user\'s quoted words out', () => {
    const hooks = readbackGuardHooks({})!
    const matcher = new RegExp(`^(${(hooks.PreToolUse as Array<{ matcher: string }>)[0].matcher})$`)
    expect(REPORT_OPS).toEqual(Object.keys(USER_TEXT_OPS).sort())
    // An op whose causes and numbers the server checks at their source (factsChecked) leaves them to
    // that check, and only them: a new one is reviewed here. thread_compact: the route checks the
    // combined words against the thread's replies (thread-compact-facts.ts compactWordsMiss,
    // thread-compact-causes.ts causesNoReplyGave).
    expect(FACT_CHECKED_OPS).toEqual(['thread_compact'])
    for (const op of FACT_CHECKED_OPS) {
      // 2026-12-17: a combined reply with the numbers the note quoted from the replies was refused;
      // 2026-12-18: causes the replies gave were held, and a date ("due to arrive") was read as one.
      const s = session()
      s.bash('git push origin x')
      for (const text of [
        'The drip kit cost 64 dollars and came on 9 May; it is laid out.',
        'The pump stopped because its filter was clogged with leaves, and I cleaned the filter.',
        'The new hose is due to arrive on 9 May.',
        'The rose wilted for two reasons: dry soil and aphids.',
      ]) expect(s.pre(`mcp__walnut__${op}`, { thread: 'th-0000000c0d01', keep: 'combined', text }), text).toBeUndefined()
      // A done word with a write not read back is still held.
      expect(s.pre(`mcp__walnut__${op}`, { thread: 'th-0000000c0d01', keep: 'combined', text: 'It is pushed and merged.' })?.permissionDecision, op).toBe('deny')
    }
    // Nor does a call of such an op settle a cause held on another op (review 2026-12-18).
    const held = session()
    const fuse = { text: 'The pump stopped because the fuse blew.' }
    expect(held.pre('mcp__walnut__task_send', fuse)?.permissionDecision).toBe('deny')
    expect(held.pre('mcp__walnut__thread_compact', { thread: 'th-0000000c0d01', keep: 'combined', text: 'The pump runs again.' })).toBeUndefined()
    expect(held.pre('mcp__walnut__task_send', fuse)?.permissionDecision).toBe('deny')
    // Any other op: a cause is still held, and a line naming a thread's replies names no task it heard from.
    expect(session().pre('mcp__walnut__task_send', { text: 'The pump stopped because the fuse blew.\n\nSource: this thread\'s replies; not checked by me.' })?.permissionDecision).toBe('deny')
    for (const op of REPORT_OPS) {
      expect(matcher.test(`mcp__walnut__${op}`), op).toBe(true)
      const s = session()
      s.bash('git push origin x')
      expect(s.pre(`mcp__walnut__${op}`, { text: 'it is pushed' })?.permissionDecision, op).toBe('deny')
    }
    const s = session()
    s.bash('git push origin x')
    expect(s.pre('mcp__walnut__task_send', { text: 'on it', user_words: 'is it pushed' })).toBeUndefined()
    expect(s.pre('Bash', { command: 'walnut tools call task_complete \'{"result":"Merged and pushed."}\'' })?.permissionDecisionReason).toMatch(/Your task_complete message/)
    expect(s.pre('Bash', { command: 'git log' })).toBeUndefined()
  })
})

describe('readback check: what review found (2026-12-04)', () => {
  it('a text that is left alone keeps the open writes for the next claim', () => {
    const s = session()
    s.bash('npm publish')
    expect(s.stop('Still investigating.')).toBeNull()
    expect(s.stop('Published.')?.decision).toBe('block')
  })

  it('a read of another remote or branch leaves a push open', () => {
    const s = session()
    s.bash('git push origin alpha')
    s.bash('git ls-remote mirror beta')
    expect(s.stop('Pushed.')?.decision).toBe('block')
    s.bash('git ls-remote origin alpha')
    expect(s.stop('Pushed.')).toBeNull()
  })

  it('prints valid JSON when a claim word touches Chinese text or a name holds a backslash', () => {
    const s = session()
    s.post('mcp__walnut__host_mcp_call', { server: 'ex\\query', tool: 'post_message', args: {} })
    // JSON.parse in call() fails on anything invalid.
    expect(s.stop('Pushed\u4e86')?.reason).toMatch(/"pushed"/)
  })

  it('reads a command of one 60 KB word about as fast as a short one (no rescan per character)', async () => {
    const s = session()
    // Compared with a short command timed on this machine now: a busy machine slows both alike,
    // while a scan that grows with the square of the word (2026-12-04 review) takes 100x and more.
    const base = await timeBase(() => s.bash('echo a'))
    const took = await timeBase(() => s.bash(`echo ${'a'.repeat(60_000)}`))
    expect(took).toBeLessThan(15 * base)
  })

  it('uses no state folder that is a link or another user\'s', () => {
    const s = session(SHELLS[0], { warm: false })
    const dir = path.join(s.tmp, `walnut-readback-${process.getuid?.() ?? 0}`)
    const elsewhere = fs.mkdtempSync(path.join(ROOT, 'other-'))
    fs.symlinkSync(elsewhere, dir)
    expect(s.bash('git push origin x')).toBeUndefined()
    expect(fs.readdirSync(elsewhere)).toEqual([])
  })

  it('leaves the user\'s quoted words and the reason for Walnut out of a message it checks', () => {
    const s = session()
    s.bash('git push origin x')
    expect(s.pre('mcp__walnut__task_complete', { result: 'Done the docs.', reason: 'pushed earlier' })).toBeUndefined()
  })
})

describe('readback check: its settings', () => {
  it('rides every session on four events, and WALNUT_READBACK_GUARD=0 turns it off', () => {
    expect(readbackGuardHooks({ WALNUT_READBACK_GUARD: '0' })).toBeNull()
    for (const opts of [{}, { subagent: true }]) {
      const all = sessionSettingsHooks({}, opts) as Record<string, Array<{ matcher?: string; hooks: Array<{ command: string }> }>>
      for (const [ev, command] of [['PreToolUse', READBACK_PRE_COMMAND], ['PostToolUse', READBACK_GUARD_COMMAND], ['Stop', READBACK_CHECK_COMMAND], ['UserPromptSubmit', READBACK_PROMPT_COMMAND]]) {
        expect(all[ev].some((g) => g.hooks.some((h) => h.command === command)), ev).toBe(true)
      }
    }
  })

  it('the program rides one command only, and the check runs only a file of this user\'s', () => {
    // Under the hook-file size (hook-files.ts HOOK_FILE_MIN_CHARS): they stay inline in the settings.
    expect(READBACK_CHECK_COMMAND.length).toBeLessThan(512)
    expect(READBACK_PRE_COMMAND.length).toBeLessThan(512)
    expect(READBACK_PROMPT_COMMAND.length).toBeLessThan(512)
    expect(READBACK_GUARD_COMMAND).toContain('awk -f "$p"')
    // Before any tool call wrote the program, a turn's end checks nothing.
    const cold = session(SHELLS[0], { warm: false })
    expect(cold.stop('This is because the job timed out.')).toBeNull()
    cold.post('Read', { file_path: '/a' })
    const t = session(SHELLS[0], { warm: false })
    expect(t.stop('This is because the job timed out.')).toBeNull()
    t.post('ToolSearch', { query: 'x' })
    expect(t.stop('This is because the job timed out.')?.decision).toBe('block')
  })

  it('reads a huge tool answer about as fast as a short one', async () => {
    const s = session()
    expect(s.post('Bash', { command: 'git push origin x' }, { stdout: 'x'.repeat(3_000_000) })).toMatch(/a push to a git remote/)
    const base = await timeBase(() => s.post('Bash', { command: 'git push origin x' }, { stdout: 'x' }))
    const took = await timeBase(() => s.post('Bash', { command: 'git push origin x' }, { stdout: 'x'.repeat(3_000_000) }))
    expect(took).toBeLessThan(15 * base)
  })
})
