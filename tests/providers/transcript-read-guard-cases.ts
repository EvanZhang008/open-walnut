/**
 * The Bash cases of the transcript read guard (transcript-read-guard-hook.test.ts), in a file of
 * their own so a script can replay them through another awk (BSD awk on a Mac, gawk, busybox).
 * Every path is made up.
 */
const HOME = '/home/u'
export const P = '~/.claude/projects'
const ONE = `${P}/-home-u-work-app/0b7e2c51-1111-4222-8333-944455556666.jsonl`

// [command, refused?, cwd]
export const BASH_CASES: Array<[string, boolean, string?]> = [
  // The incident's shape (2026-12-14): the newest 400 transcripts, every agent reply into one file.
  [`ls -t ${P}/*/*.jsonl | head -400 | xargs cat | jq -r '.message.content' > $WALNUT_TASK_DIR/corpus.json`, true],
  [`python3 - <<'EOF'\nimport glob, json, os\nfiles = sorted(glob.glob(os.path.expanduser('${P}/*/*.jsonl')), key=os.path.getmtime)[-400:]\nout = [json.loads(l) for f in files for l in open(f)]\njson.dump(out, open('corpus.json', 'w'))\nEOF`, true],
  [`python3 -c "import os; print(os.listdir(os.path.expanduser('${P}')))"`, true],
  [`node -e "const fs=require('fs');for(const d of fs.readdirSync(process.env.HOME+'/.claude/projects'))console.log(d)"`, true],
  // A reading command over a folder or a glob of one.
  [`cat ${P}/*/*.jsonl`, true],
  [`grep -rn "secret" ${P}/`, true],
  [`grep -c foo ${P}/-home-u-work-app/*.jsonl`, true],
  [`rg -l token ${P}`, true],
  [`jq -s . $HOME/.claude/projects/-home-u-work-app/*.jsonl`, true],
  [`tar czf /tmp/t.tgz ${P}`, true],
  [`cp -r ${P} /tmp/copy`, true],
  [`rsync -a /home/u/.claude/projects/ backup/`, true],
  [`sudo cat \${HOME}/.claude/projects/*/x.jsonl`, true],
  [`cat "$CLAUDE_CONFIG_DIR/projects/"*/*.jsonl`, true],
  [`tail -n 50 ~/.claude/history.jsonl`, true],
  [`find ${P} -name '*.jsonl' -exec cat {} +`, true],
  [`find ${P} -name '*.jsonl' -print0 | xargs -0 grep -l foo`, true],
  [`for f in ${P}/*/*.jsonl; do wc -l "$f"; done`, true],
  [`while read f; do head -1 "$f"; done < <(find ${P} -name '*.jsonl')`, true],
  [`D=${P}; for f in $D/*/*.jsonl; do echo $f; done`, true],
  [`export ROOT=${P}/-home-u-work-app\ncat $ROOT/*.jsonl`, true],
  [`cd ${P} && cat */*.jsonl`, true],
  [`cd ${P}/-home-u-work-app; grep -l foo *.jsonl`, true],
  [`cd ~/.claude && grep -rn foo projects`, true],
  [`cd ~/.claude && grep -rn foo .`, true],
  // Walnut's own stores.
  [`cat ~/.open-walnut/org/threads/*.json`, true],
  [`sqlite3 ~/.open-walnut/org/threads.sqlite 'select * from messages'`, true],
  [`grep -r foo /tmp/open-walnut/streams`, true],
  [`cat /tmp/open-walnut-eph-1234/streams/*.jsonl`, true],
  [`jq . ~/.open-walnut/conversations/general/*.json`, true],
  [`cat ~/.open-walnut/chat-history-*.json`, true],
  [`grep -rl x ~/.open-walnut/memory/sessions`, true],
  [`cat ~/.open-walnut/cache/transcripts/*`, true],
  [`cat "$OPEN_WALNUT_HOME/org/threads/"*.json`, true],
  [`cat ~/.codex/sessions/2026/12/*/*.jsonl`, true],
  [`cat ~/.codex/history.jsonl`, true],
  // A recursive read over a folder that holds a store.
  [`grep -rn "sk-" ~`, true],
  [`grep -rn foo ~/.claude`, true],
  [`grep -r foo /tmp`, true],
  [`rg --hidden password ~`, true],
  [`rg foo ~/.claude`, true],
  [`grep -R foo /`, true],
  [`tar czf home.tgz $HOME`, true],
  [`find ~ -name '*.jsonl' -exec grep -l foo {} \\;`, true],

  // Allowed: one named file.
  [`cat ${ONE}`, false],
  [`grep -c '"type":"assistant"' ${ONE}`, false],
  [`jq -r .type ${ONE} | sort | uniq -c`, false],
  [`head -c 2000 ~/.claude/projects/-home-u-work-app/0b7e2c51-1111-4222-8333-944455556666/subagents/agent-a1.jsonl`, false],
  [`cat ~/.claude/projects/-home-u-work-app/0b7e2c51-1111-4222-8333-944455556666/tool-results/bx1.txt`, false],
  [`cat "${HOME}/.claude/projects/$P/$SID.jsonl"`, false],
  [`cat ~/.open-walnut/org/threads/mxnf3qsb-cea0.json`, false],
  [`cat ~/.open-walnut/chat-history.json | jq '.messages | length'`, false],
  [`cd ${P}/-home-u-work-app && cat 0b7e2c51.jsonl`, false],
  // Allowed: names, sizes and counts only.
  [`ls -la ${P}/`, false],
  [`ls -t ${P}/-home-u-work-app/*.jsonl | head -3`, false],
  [`du -sh ${P}`, false],
  [`find ${P} -name '*.jsonl' -mmin -60 | wc -l`, false],
  [`stat ~/.open-walnut/org/threads.sqlite`, false],
  [`wc -l ${P}/-home-u-work-app/*.jsonl`, false],
  [`echo ${P}`, false],
  // Allowed: agent memory notes.
  [`cat ~/.claude/projects/-home-u-work-app/memory/*.md`, false],
  [`grep -rn walnut ~/.claude/projects/-home-u-work-app/memory/`, false],
  // Allowed: the paths only as text.
  [`grep -rn '\\.claude/projects' src/`, false],
  [`grep -rn "~/.claude/projects" docs/ src/`, false],
  [`rg -n 'open-walnut/streams' src tests`, false],
  [`git commit -m "Refuse bulk reads of ~/.claude/projects"`, false],
  [`git log --oneline -- src/providers/transcript-read-guard-hook.ts`, false],
  [`cat > notes.md <<'EOF'\nAgents never read ~/.claude/projects in bulk.\nEOF`, false],
  // Allowed: recursive reads elsewhere, or with the store left out.
  [`grep -rn foo ~/.claude/skills`, false],
  [`grep -rn --exclude-dir=projects foo ~/.claude`, false],
  [`rg -g '!projects' foo ~/.claude`, false],
  [`rg foo ~`, false],
  [`grep -rn foo /tmp/my-slug`, false],
  [`cd ~/.claude && cat settings.json`, false],
  [`cd ~/.claude && grep -rn hook skills/`, false],
  [`find ~ -maxdepth 2 -name '*.md'`, false],
  [`bun run test`, false],
  [`git status`, false],
  [`ls /home/u/.open-walnut-worktrees/open-walnut/agent-x/src/core/org`, false],
  [`grep -rn threads /home/u/.open-walnut-worktrees/open-walnut/agent-x/src/core/org`, false],
]
