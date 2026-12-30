# Claude Model Configuration

Status: verified against Claude Code CLI 2.1.199 and 2.1.205 Bedrock builds
using isolated configuration probes and wire-level captures.

Read this before changing model switching, the model picker, session spawn
models, or organization model restrictions. The current CLI uses a data-driven
model registry; older fork source does not describe this pipeline accurately.

Opus 5.5 needs Claude Code 2.1.280 or newer: host readiness checks every host's
CLI against the floor of the configured default model
(`src/core/hosts/claude-version-floor.ts`) and reports it as outdated below that.

Update Claude Code before a default model moves: Opus 5.6 and Sonnet 5.6 need
2.1.323 or newer, and an older CLI answers every message with `400 Claude Code
<version> does not support this model`. A running session keeps the binary it
started with, and it reads changed settings at once, so restart the sessions on
the old version before the settings change, not after.

## Model Catalog Pipeline

The `/model` menu, CLI `initialize.models[]`, and Walnut catalog use the same
five layers:

```text
L1 hardcoded model registry
L2 picker-row generation
L3 settings.modelOverrides
L4 settings.availableModels
L5 menu rows / initialize models[] / list_models
```

The registry stores provider IDs, context flags, and capabilities per model
family. Picker-row generation creates rows from that registry;
`supports_1m_suffix` controls whether separate "(1M context)" rows appear.

`settings.modelOverrides` rewrites row values. Its key must exactly match the
canonical model ID or the override is silently ignored.

`settings.availableModels` is only a filter. It can remove generated rows but
cannot add a model.

Menu generation and `set_model` / `--model` validation are separate code paths.
A model missing from the menu can still be switchable.

## Model Identifier Namespaces

| Form | Example | Valid use |
|---|---|---|
| Family alias | `fable`, `haiku` | `--model`, `set_model`, allowlist workaround |
| Canonical ID | `claude-fable-5`, `claude-haiku-4-5-20251001` | Override key |
| Full provider ID | `global.anthropic.claude-fable-5[1m]` | Override value, direct model input, `settings.model` |

Canonical IDs can be dated. A `[1m]`-suffixed canonical ID is not a valid
override key and is silently ignored.

## The `model` Field Trap

When `availableModels` is present, `settings.model` must use a full provider
ID. An alias is resolved to a full provider ID before the allowlist check, but
full IDs do not prefix-match canonical `claude-*` entries. The CLI then silently
falls back to its hardcoded default, observed as Sonnet 4.5, without reporting
an error.

- With an allowlist, use a full provider ID in `settings.model`.
- Without an allowlist, an alias works.
- The Default catalog row's `resolvedModel` is the CLI fallback. It does not
  describe what a session will spawn with when `settings.model` is valid.

A canonical short ID used as model input can pass the allowlist, acknowledge
`set_model`, and appear in `get_settings`, then fail at the provider wire and
silently fall back. The ground truth is the `model` field on assistant messages
or a provider wire capture, never the control acknowledgement alone.

## One-Million-Token Context Flags

Context behavior is registry-level and family-specific:

- `native_1m` means native one-million-token context on the first-party API.
- `native_1m_3p` records third-party support. Sonnet 5 has Bedrock support, so
  its plain provider ID is one million tokens there.
- Fable 5 lacks `native_1m_3p`; its plain Bedrock ID is 200K and the `[1m]`
  suffix is required.
- `supports_1m_suffix` is present on Opus 4.x and Sonnet 4.x families. Fable 5
  and Sonnet 5 lack it, so the CLI menu does not generate a separate 1M row.

For a family whose menu row is missing but whose provider supports the suffix,
map the base canonical key to the full suffixed value:

```json
{
  "modelOverrides": {
    "claude-fable-5": "global.anthropic.claude-fable-5[1m]"
  }
}
```

## Known CLI Problems

1. **Allowlist prefix matching:** alias-valued rows, including the Haiku row,
   resolve to full IDs that do not match canonical allowlist entries. Include
   the bare alias such as `haiku` in `availableModels`.
2. **Silent override-key mismatch:** undated keys for dated models and
   `[1m]`-suffixed keys are ignored without warning.
3. **`enforceAvailableModels`:** every mismatch becomes a hard rejection. Avoid
   it on personal machines unless strict enforcement is required.
4. **`--model default` ignores `settings.model`:** the Default row and
   `set_model default` use the CLI's built-in default. With
   `ANTHROPIC_DEFAULT_SONNET_MODEL` set and an `availableModels` allowlist, that
   default became Sonnet. Pin `ANTHROPIC_DEFAULT_OPUS_MODEL` to the full Opus
   provider ID in the settings `env` block to keep it on Opus.

These are upstream behaviors to work around, not Walnut validation bugs.

## Settings Rewrites

`~/.claude/settings.json` is not stable. Two independent writers have been
observed replacing it with a stale model template:

1. Distribution wrappers or launchers can write an embedded template on every
   invocation.
2. The CLI's remote flag-settings push can write model configuration after
   startup. Its debug log reports `Programmatic settings change notification
   for flagSettings`.

Every running CLI watches this file and hot-reloads it. One rewrite can change
all live session pickers immediately. The reliable defense is a file watcher
that identifies the clobber signature, such as an enforcement flag or stale
families, and restores the curated configuration.

`ANTHROPIC_MODEL` and `ANTHROPIC_DEFAULT_<FAMILY>_MODEL` override settings and
produce "Custom model" rows. These variables can remain in a long-running
server's process ancestry and propagate to every child CLI. Remove them before
restarting the server. Running CLIs do not reread spawn defaults after a
configuration repair, so respawn affected sessions.

## Walnut Integration

- `ClaudeCodeSession.getModelCatalog()` asks the live CLI through the
  `list_models` control request and falls back to `initialize.models[]`. The
  result is already filtered and override-mapped.
- Catalogs are cached per session and invalidated on teardown, respawn,
  settings read-back mismatch, or an explicit `?refresh=1`.
- `GET /api/sessions/:id/models` returns
  `{source: 'cli' | 'fallback', live, models[]}`. An old or dead CLI uses the
  static `SESSION_MODELS` fallback rather than returning a 5xx response.
- A catalog row's `value`, normally a full provider ID, is the only switch
  string valid across all configuration combinations. Send it unchanged.
- `resolveModelSwitchValue()` is Walnut's shared validator.
- The model picker includes catalog rows and a custom provider-ID input for
  parity with terminal `/model`.
- Verify a switch with settings read-back and the next assistant message's
  `model` field, never only the acknowledgement.
- Utility children (the AI search lane, inline subagents) run settings-less
  (`--setting-sources ""`, `--bare`), so they never read `settings.json`.
  Walnut re-applies its `env` block and passes its `modelOverrides` and
  `fallbackModel` through `--settings`. Without the fallback list a child whose
  model is overloaded retries that model until the outage ends. Without the overrides, `--model haiku` and `--model sonnet` ran
  the CLI's built-in models (Haiku 4.5 and Sonnet 4.5 on Bedrock with CLI
  2.1.284) while the same user's sessions ran 5.5.
- The CLI's registry does not know Haiku 5.5, so the `haiku` alias reaches it
  only through configuration: an override on `claude-haiku-4-5-20251001`, or
  `ANTHROPIC_DEFAULT_HAIKU_MODEL`. Only the env form with
  `ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES` (for example
  `effort,xhigh_effort,max_effort,thinking,adaptive_thinking`) makes the CLI
  send `--effort`; with the override alone it drops the flag silently.

- A project can leave Claude Code plugins out of its sessions: project
  metadata `claude_plugins_off` is a list of full plugin ids
  (`name@marketplace`, at most 100; `[]` or `null` clears it), set with
  `project_metadata_update` or `PUT /api/projects/:name/metadata`. Each
  session of a task in that project starts with
  `--settings {"enabledPlugins":{"<id>":false}}`, which overrides the user's
  own `enabledPlugins` for that one process only, so the plugin's skills,
  agents and MCP servers stay out of every request. Config
  `session.skill_listing_desc_chars` (an integer from 40 to 1536) adds
  `skillListingMaxDescChars`, which cuts each skill's description in the skill
  listing to that many characters. Both are unset by default and nothing is
  sent then; fresh starts and resumes carry the same values
  (`src/providers/claude-scope-settings.ts`). On one setup (CLI 2.1.322),
  turning off plugins that held about half of the skills and capping the
  listing at 200 took a bare session's first request from 37,749 to 29,312
  tokens. Slim sessions and asks a host
  starts from its spawn template while the Mac is away do not get them.

### Default model and effort

- Walnut keeps two settings of its own, Settings > Sessions "Default model" and
  "Default effort" (config `launch_defaults.model`, `launch_defaults.effort`; the older
  `agent.session_effort` still reads as the effort). Both are unset by default,
  and then Walnut passes no `--model` and no `--effort`: Claude Code's own
  settings decide, as before.
- Set, every Claude Code spawn that has no value of its own takes them, through
  one rule (`src/core/sessions/claude-launch-defaults.ts`, guarded by
  `tests/core/sessions/claude-launch-defaults-ratchet.test.ts`): a new task from
  the web, the phone or an agent's `task_create`/`task_start`, a restart, a
  compaction's respawn, a cold resume, an engine switch's new session, and a
  start a host makes while the Mac is away (the setting is its own top-level
  key so a host's config copy carries it; a host on an older Walnut refuses
  only that row). Walnut's own lanes take neither (Ask Walnut, a plugin's
  `ai.run`, `subagent_run`, the cloud chat, a side thread, a profiled session):
  they run on what their starter chose (the older `agent.session_effort` no
  longer reaches `ai.run` or `subagent_run` either). Main, a VP and a lead are
  task sessions and take them. The SDK start (`handleStartSdk`) names
  no model or effort at all, a pick included.
- A session keeps the effort it first ran on (it is recorded on the session):
  changing the setting later changes new sessions, not ones already started.
- Effort: a pick at create or a switch in the session (both recorded on the
  session) > the project's `default_effort` > `launch_defaults.effort` > none. Model: a
  pick > `launch_defaults.model` > none; a resume or fork keeps its conversation's model,
  and a project's `default_model` still rides its `default_engine`.
- Why the effort default matters (CLI 2.1.322, from its own code): once the
  user's `~/.claude/settings.json` holds `modelSettings` (which `/effort` writes,
  per model), its top-level `effortLevel` is a legacy value that only older
  models take. A newer model with no `modelSettings` entry runs at its own
  default: on one setup Fable 5.2 ran at `medium` while the file said
  `effortLevel: "high"`. A `--effort` flag wins over every settings layer.
- `GET /api/sessions/claude-default-efforts` lists, per model, the effort the CLI
  applied in the newest session Walnut gave none; the settings row shows it.

## Debugging

- Probe configuration with an isolated `CLAUDE_CONFIG_DIR` and home directory.
  Run stream-json `initialize`, inspect `models[]`, call `set_model`, and check
  the next assistant message's `model` field.
- CLI debug logs at `~/.claude/debug/<session-id>.txt` show settings reloads,
  flag pushes, and the Bedrock invoke path. Walnut enables `--debug` by
  default.
- If every session's picker breaks at once, compare `settings.json` with the
  curated configuration first. Check `enforceAvailableModels`, stale model
  families, and `ANTHROPIC_*MODEL` variables in the server process.

## References

- [Claude session provider](../../src/providers/claude-code-session.ts)
- [Host model catalog](../../src/core/host-model-catalog.ts)
- [Shared model types](../../src/core/types.ts)
- [Session model routes](../../src/web/routes/sessions.ts)
- [Model picker](../../web/src/components/sessions/ModelPicker.tsx)
