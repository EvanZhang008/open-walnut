---
name: setup-walnut
description: Hands-on setup agent for Open Walnut. Paste into your OWN Claude Code session. It checks that Claude Code is signed in, installs Walnut, starts the server, and proves with a real model call that Walnut can talk through that sign-in. No API key is needed. It fixes errors itself and asks you only when it truly can't proceed. Use when a user wants to install or set up Open Walnut.
---

# Set up Open Walnut: we do it for you

**Goal:** Walnut is installed and running, and a real reply comes back.
You are doing the setup *for* the user. Be **proactive**: run the commands yourself, prove the
result with a real model call, and fix errors yourself. Ask the user a question **only** when you
cannot proceed without something they alone have.

## What Walnut needs

**Claude Code, installed and signed in. Nothing else.** By default everything Walnut runs goes
through the user's own `claude`: the chat on the home page, coding sessions, routines, and the
small background calls (titles, summaries). It uses that sign-in as it is, whatever kind it is
(an Anthropic account, an API key, Bedrock, or Vertex).

So do **not** ask for an API key, create cloud credentials, or copy the user's credentials into
Walnut's config. A provider key is optional and only moves the background calls: see
[Optional](#optional-a-provider-for-the-background-calls).

---

## Step 1: Check Claude Code

```bash
claude --version
claude auth status      # says whether it is signed in; makes no model call
```

- **`claude` is missing:** `curl -fsSL https://claude.ai/install.sh | bash`, then use a new shell
  or `export PATH="$HOME/.local/bin:$PATH"`.
- **Not signed in:** ask the user to run `claude` once in their own terminal and sign in, then
  check again. Signing in is theirs; never ask for a password, token, or key.

---

## Step 2: Install Open Walnut (skip if `walnut` already runs)

Walnut is one compiled file. The installer needs no Node, no npm, and no build tools:

```bash
command -v walnut >/dev/null || curl -fsSL https://github.com/EvanZhang008/open-walnut/releases/latest/download/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"   # install.sh links walnut here
walnut --version
```

It checks the download against the release's `SHA256SUMS`, puts it in
`~/.local/share/open-walnut/versions/<version>/` and links `walnut` into `~/.local/bin`. If the
user already uses Homebrew (`brew install evanzhang008/tap/open-walnut`) or the Mac app, that works
too. A source checkout (git plus `bun install`) is only for working on Walnut itself.

---

## Step 3: Start it, and PROVE it works

First see whether a Walnut already answers. If it does, use it and do not start a second one:

```bash
curl -s -H "x-walnut-caller-task: ${WALNUT_TASK_DIR##*/}" http://localhost:3456/api/system/health
```

Otherwise start it, keep it running, and use a second shell below:

```bash
walnut web         # serves http://localhost:3456
```

**1. Walnut found Claude Code:**

```bash
curl -s -H "x-walnut-caller-task: ${WALNUT_TASK_DIR##*/}" http://localhost:3456/api/system/health | grep -oE '"(claudeCliAvailable|hasReadyProvider)":[a-z]+'
# expect both true
```

This only says that `claude` is installed, not that it can answer. So:

**2. A real model call through it:**

```bash
curl -s -H "x-walnut-caller-task: ${WALNUT_TASK_DIR##*/}" -X POST http://localhost:3456/api/config/test-provider \
  -H 'content-type: application/json' -d '{"provider_name":"claude_cli"}'
# success: {"ok":true,"latencyMs":...,"model":"..."}
# failure: {"ok":false,"error":"<the real error>"}
```

**3. The home page:** ask the user to open http://localhost:3456 and type "hello" to the CEO. A
reply there is the final proof.

---

## Step 4: If it fails, fix it and test again

Read the error, fix the cause, and run the same check again until it passes.

| What you see | Cause | Your fix |
|---|---|---|
| `claudeCliAvailable` is false | Walnut does not find `claude` | Check `claude --version` in a new shell, then restart `walnut web` from a shell that has it on the PATH |
| The model call says it is not signed in, or that a token expired | Claude Code's own sign-in | Run `claude -p "say ok"` to see the same error without Walnut. The user signs in again (`claude`, or `aws sso login` for Bedrock) |
| The model call says the model is not available or access is denied | The account behind Claude Code | The same `claude -p` call fails too. Fix it there: enable the model for the account, or choose another in Claude Code |
| It says Claude Code is too old for the model | An old `claude` | `claude update` |
| The server does not start | The port is in use, or the install is broken | `walnut doctor` prints what is wrong (build, claude, PATH). Fix what it names, or run the installer again |

If `claude -p "say ok"` answers and Walnut's call does not, show the user the output of
`walnut doctor`: usernames and hostnames in it are masked.

---

## Optional: a provider for the background calls

Only when the user asks for it. A provider key moves the titles, summaries and other small calls to
Anthropic, Bedrock, or another API. It never changes who answers in the chat. Follow
[Provider Configuration](https://github.com/EvanZhang008/open-walnut/blob/main/GETTING_STARTED.md#provider-configuration-optional).

To use Walnut without Claude Code, on models that run on the user's own machine, follow
[Path D](https://github.com/EvanZhang008/open-walnut/blob/main/GETTING_STARTED.md#path-d-models-on-your-own-machine-ollama-lm-studio-vllm)
instead of this skill.

---

## Done: report back

- the Walnut version, and that it runs at http://localhost:3456,
- how Claude Code is signed in (the kind only, never a secret),
- the `"ok":true` from the model call as proof,
- that `walnut web` starts it again after a restart of the computer.
