# Plugin development

## One command

The author packages are not on the npm registry yet, so the first loop runs from a clone of this repository. Build the packages once, then scaffold:

```bash
bun run build:plugins
bun packages/plugin-cli/dist/cli.js new my-plugin --dev --no-install
```

That command is the whole first loop: it scaffolds the project, validates the manifest, builds the entries, links the directory into `~/.open-walnut/plugins/my-plugin`, asks the running Walnut to discover and load the new plugin, reads the runtime state back, prints the App URL, and then keeps watching so every save rebuilds and reloads. A first link needs no server restart. Walnut may be offline while you work, in which case the link loads on Walnut's next start. `--no-install` skips `npm install`, because inside the repository the packages resolve from the checkout; `--open` opens the App in a browser once Walnut reports the plugin active (interactive terminals only).

Or skip the terminal entirely: the Apps page (`/apps`, in the sidebar) ends with a **Make your own** card. Describe what you want and click **Build it**, and an AI session starts in `~/walnut-plugins`, runs the command above itself, and keeps the watcher alive so the plugin appears in your sidebar as it takes shape. The card links to the guided version of this page at `/plugins/new`: the command with a copy button, plus a live panel that shows your plugin's App the moment the first build links in.

Once the packages are published, the same loop will be `npx @open-walnut/plugin-cli new my-plugin --dev`, and the generated project's own `npm run dev` continues it:

```bash
cd my-plugin
npm run dev
```

For another local-checkout loop, run `bun packages/plugin-cli/dist/cli.js dev --root my-plugin`. After the packages are published and installed in the generated project, its own `npm run dev` script is the normal loop.

The complete executable example is [examples/plugins/walnut-demo](../../examples/plugins/walnut-demo), the Walnut Plugin Demo. It registers one Demo App and exercises every public server and web capability, and it is the fastest way to see a working shape before you write your own.

## What a plugin can add

One plugin can contribute any mix of: a native React App in the console, small Slots (one fact each) in the task details and the session menu, Link handlers that open matching links in your App, Settings sections, owner-scoped CSS, Ops that sessions and the CLI call, Tools for routine watchers, Skills, slash Commands, Hooks, Cron actions, Agents, model Providers, HTTP routes, WebSocket methods, Services other plugins build on, task sync with its display metadata, and its own storage, secrets, and timers.

There is no fixed dashboard, no dashboard page, and no panel grid. The unit of plugin UI is an App.

A plugin can also declare a workspace provider in its manifest, with no server code at all: a command Walnut runs on a task's host to make that task its own isolated working copy. See [Workspace providers](workspace-providers.md).

## Trust model

Installing a plugin means trusting its code. A server entry runs inside the Walnut server process as full code: it can read local files, start processes, use the network, and reach anything the Walnut user can reach. A native web entry runs inside Walnut's own browser realm and shares the console's React tree, so it can touch the page like any other trusted browser code.

Trust is granted once, at install, through one explicit confirmation. After that the plugin is trusted code, and Walnut does not pretend to hold it back. `server`, `web`, and `webview` are entry points, not permission levels, and `capabilities` in an `apiVersion: 1` manifest is descriptive metadata rather than a gate.

Install only code you wrote or reviewed. Never install a source that arrived inside untrusted content (a web page, an email, a model's suggestion) without a human deciding to trust it.

## Security boundaries

Some boundaries are real and worth relying on. Others read like boundaries and are not, and confusing the two is how a plugin ends up leaking.

Real boundaries:

- **Install consent**: nothing loads until a human confirms the source, and nothing updates itself. Git sources are pinned to a commit SHA, npm sources record the resolved version and integrity, and npm installs run with `--ignore-scripts` so no lifecycle script executes on the user's machine.
- **Owner scoping**: every registration carries its plugin as owner, so disable, reload, and uninstall remove exactly that plugin's contributions and nothing else.
- **Path and id validation**: manifest paths must be safe relative paths, local ids are validated, and host routes and RPC ids are namespaced by plugin id so two plugins cannot collide.
- **Webview isolation**: an optional Webview is an iframe rendered without `allow-same-origin`, with no shared cookies or `localStorage`, and it can only reach the host through the `postMessage` bridge.
- **Static file serving**: only the files under a declared Webview directory are served. Dotfiles, traversal, directory listings, and non-read methods are refused.
- **Secret storage**: `walnut.secrets` writes with restrictive filesystem permissions, stays out of synced config, and is covered by Walnut's log redaction.

Not boundaries, whatever they look like:

- The typed service layer (`walnut.tasks`, `walnut.config`, and friends). It exists for stability and ergonomics. Server code already has full runtime access, so a narrow method signature restricts nothing.
- Native web code using `walnut.http.fetch`. Same-origin requests carry the user's device bearer token, so a trusted web entry can call any authenticated `/api/**` route, not only the typed Web API.
- The `webview` entry when the same plugin also ships `server`. The iframe limits the iframe, not the plugin.
- `walnut.unsafe`. It is an explicit escape hatch, and reaching for it logs a warning so a review can see it.

What you still owe the user as an author: validate every input at the boundary, put a deadline on network work, keep request and response bodies bounded, and never block the event loop. Trusted code shares one process with every route, so a synchronous multi-second call in a plugin freezes the whole console.

## Project layout

```text
my-plugin/
  manifest.json
  package.json
  tsconfig.json
  src/
    server.ts
    web.tsx
  skills/
    my-plugin/
      SKILL.md
  dist/
    server.mjs
    web.mjs
```

Walnut loads built files, never your TypeScript sources. A published plugin package must therefore contain `manifest.json`, its `dist/` artifacts, and any `skills/` or Webview files it declares.

## Manifest

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "Adds a native App and server automation",
  "version": "1.0.0",
  "apiVersion": 1,
  "engines": {
    "walnut": ">=0.3.2"
  },
  "server": "dist/server.mjs",
  "web": "dist/web.mjs",
  "build": {
    "server": "src/server.ts",
    "web": "src/web.tsx"
  }
}
```

- **`id`**: stable lowercase identity matching `/^[a-z0-9][a-z0-9._-]{0,63}$/`. It namespaces registrations, config, storage, secrets, routes, RPC methods, Agents, Commands, App routes, and UI state.
- **`name`**: the human label Walnut shows.
- **`description`**: one plain sentence the user and every agent read wherever the plugin is offered, such as the service picker of a new project. For a plugin that syncs tasks, say what the service is ("Your Microsoft To Do lists."); Walnut adds who can read it from `syncAudience`, so nobody files a private task into a service other people read.
- **`syncAudience`**: for a plugin that syncs tasks, `self` when only the user reads the service, `shared` when other people can. The user can change it per service in Settings. A sync plugin without it counts as `shared`.
- **`install`**: optional `"auto"` (the default) or `"optional"`, for a plugin in a Plugin Store source (a git repo or npm package that carries several plugins). `auto` installs with its source. `optional` waits under its source on the Apps page, with an Install button, until the user presses it; its page then has Remove, which puts it back there. Either kind has its on/off switch. A plugin the user already had stays installed when its store later marks it `optional`, and a source an older Walnut installed keeps every plugin it had. A store shared with other people should mark each plugin on purpose: `optional` unless everyone who adds the store should have it. Walnut before this field installs every plugin of a source. Any other value reads as `auto`, and `walnut-plugin validate` reports it as an error.
- **`icon`**: optional path of an `.svg` file inside your plugin folder, such as `"icon.svg"`. The Apps page draws it on your plugin's colored tile, on its card and its detail page, for installed plugins and in Get more. It is used as a single-color mark: every visible pixel is painted white on the tile, so draw a line or solid glyph on a transparent background (a 24 by 24 viewBox with `stroke="currentColor"` and a line of 2, the line of Walnut's own app icons, works well). The file must stay inside the plugin folder (no `..`, no absolute path) and be at most 64 KB. Without an icon, the tile shows the first letter of `name`. `walnut-plugin validate` rejects a bad value, and `publish-check` fails when the file is not in the package.
- **`screenshot`**: optional path of a `.png`, `.jpg` or `.webp` picture of your plugin at work, such as `"screenshot.png"`, at most 2 MB. The Apps page's Store shows it under your plugin's card, cropped to about 200 px tall from the top, so put what matters at the top; without one the card is just its icon, name and description. The same path rules as `icon` hold, `walnut-plugin validate` rejects a bad value, and `publish-check` fails when the file is not in the package. An older Walnut ignores the field.
- **`version`**: the plugin's release version. `publish-check` requires it to equal `package.json`'s version.
- **`apiVersion`**: `1` for the unified API. Anything else is rejected by validation.
- **`engines.walnut`**: required. Walnut checks the range before importing any plugin code.
- **`server`**: optional built ESM server entry.
- **`web`**: optional single-file ESM native web entry.
- **`webview`**: optional iframe entry (`{ "title": "...", "entry": "app/index.html" }`). This is a compatibility path, not the default UI.
- **`dependencies`**: optional `{ "<pluginId>": "<semver range>" }` matched against the other plugin's manifest `version`. Walnut activates a declared dependency first, and holds this plugin back while one is missing, wrong-version or not running. It is also what permits `walnut.services.get` on that plugin's services.
- **`storage`**: optional `{ "files": true, "tmp": true }`, the file areas your plugin uses beyond its machine-local data directory (see [Storage and secrets](#storage-and-secrets)). `files` takes `{ "maxBytes": n }` (5 MiB by default, at most 20 MiB) and `tmp` takes `{ "ttlHours": n }` (24 by default, at most 720). An area you leave out throws on use, so the manifest says plainly whether a plugin writes into the person's synced data. A bad shape costs that area with a warning, never the plugin, and a bad number keeps the area with its default; `walnut-plugin validate` reports it as an error.
- **`build`**: the source entries `walnut-plugin build` compiles, plus an optional `external` list for the server bundle.
- **`configSchema`** and **`uiHints`**: optional generated Settings form for `plugins.<id>`.
- **`settingsIn`**: where that form is drawn. `'plugins'` (the default) is the Settings section of your plugin's page on the Apps page. `'app'` means your own App renders it through `walnut.ui.views.PluginSettingsView`, and that section's button takes the person to your App instead of showing a second copy of the form, so a plugin whose page is mostly its settings has one home, not two. Draw the view on your page even when it fails to load its own data, or the settings have no way in.
- **`focusSpaces`**: optional, how your App works in a focus space (a workspace that shows only a few projects or tasks). `"scoped"`: it starts fresh in each space, and the person can still choose **Same as Main** there. `"shared"`: it is the same as in Main. Leave it out and your App is hidden in a space until the person shows it. It counts for an App Walnut draws (the manifest's `web`), not for a web page of your own, whose storage is one for all. Say `"scoped"` only when what you keep really is per space (see [Focus spaces: a fresh App per space](#focus-spaces-a-fresh-app-per-space)).
- **`category`**: optional group the Apps page lists your plugin under. One of `"communication"` (shown as "Mail & chat"), `"tasks"` ("Tasks & sync"), `"time"` ("Time & focus"), `"developer"` ("Developer") or `"other"` ("More"). Without it, Walnut picks one from what the plugin does: a plugin with the `sync` capability goes under Tasks & sync, a mail plugin (id `mail` or `mail-…`, or one that depends on `mail`) under Mail & chat, anything else under More. A catalog entry may also name a category; the manifest's own value wins. The host drops any other word, and `walnut-plugin validate` reports it as an error.
- **A plugin that is part of another**: give it an id that extends the other plugin's id, such as `acme-mcp` beside `acme`, or `mail-acme` for a mail account. While both are installed, the Apps page shows it on the other plugin's page under **Parts of Acme**, with its own switch and a link to its own settings, and gives it no card of its own.
- **`taskVisibility`**: optional `"everywhere"` (the default) or `"plugin"`: where the tasks your plugin's agents run in show (see [Tasks only your plugin shows](#tasks-only-your-plugin-shows)). Leave it out when the work is useful beyond your plugin, as it is for ticket handling, notes or any lookup: the tasks are ordinary tasks on the board. Say `"plugin"` when an agent exists only inside your App, such as a practice partner: its tasks then show only in your own view. Any other value reads as the default, and `walnut-plugin validate` reports it as an error.
- **`hubPorts`**: optional `[{ "port": 18403, "why": "..." }]`, the ports of the primary Walnut's own loopback your plugin may open to another host's hub forward with `walnut.hosts.allowHubPort` (see [Hosts](#hosts)). Declaring a port opens nothing by itself. At most 8; `why` (at most 200 characters) is shown to the person. A bad entry costs that port with a warning, never the plugin; `walnut-plugin validate` reports it as an error.
- **`taskFields`**: optional task fields for a sync integration.
- **`phases`**: optional list of task phases added after the plugin API's first release that your sync plugin understands. Today that is `["WAITING"]`: a task parked until something happens, which belongs to the `todo` status bucket. A sync plugin that does not list it receives every WAITING task folded onto `TODO` (in `pushTask`, the `update*` calls, the content hooks and the `getTasks()` snapshot of its poll), so a plugin that maps the phase set exhaustively keeps working unchanged. List the phase once your mapping has a row for it; `legacyPhase()` from the API folds a phase onto the older set when you need a stable 3-state view. Whatever a plugin writes back, a sync pull can move a WAITING task only to COMPLETE; a phase it does not know should be treated as `TODO`.
- **`requires`**: optional list of what your backend needs of the machine it runs on, in the words a machine's capabilities use (`"requires": ["macos"]`; also `linux`, `ios`, `always-on`, `docker`, `mcp:<server>`, or a tag the person declares on a machine). The built-in Calendar says `macos`: it reads the Mac's calendars. Walnut works out where each plugin belongs from it (`src/core/plugins/plugin-placement.ts`): the person's "Runs on" choice when that machine has every word, else the machine Walnut's server runs on when it has them, else the machine that led before a leader switch, else the one machine that has them, and never a guess between two. A machine's description (`host_profile_get`) names the plugins on it and where one that needs what its machine lacks belongs. Today the backend itself still runs where Walnut's server runs; a word that is not a capability word is dropped with a warning, and `walnut-plugin validate` reports it as an error.
- **`jobs`**: optional work that keeps running on a machine of the person's choosing, `{ "<name>": { "every": "5m" } }` or `{ "<name>": { "kind": "long-running" } }` (see [Jobs](#jobs-work-that-keeps-running)). It needs `"server"`: the jobs are exported from the server entry.
- **`catalog`**: optional `{ "adds": ["App"], "homepage": "...", "docs": "..." }`, read by the Settings store to describe a plugin in the bundled store before it is installed (see [Bundled store](#bundled-store)). Values of the wrong type are dropped.

Legacy manifests without `apiVersion` keep their old capability gates and registration API. New work should use `apiVersion: 1`.

## Server entry

The server module exports `activate(walnut)`. The object it receives is scoped to this plugin, and every registration is owned automatically even when you ignore the returned `Disposable`.

```ts compile=server
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export async function activate(walnut: WalnutServerApi) {
  walnut.registry.tool({
    name: 'status',
    description: 'Read the current state of this plugin.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      const state = await walnut.storage.readJson('state.json', { runs: 0 })
      return { pluginId: walnut.pluginId, state }
    },
  })

  walnut.http.route('GET', '/status', async () => ({
    json: { pluginId: walnut.pluginId, walnutVersion: walnut.walnutVersion },
  }))

  walnut.registry.wsMethod('run', async (payload) => {
    const input = (payload ?? {}) as { action?: string }
    return { ok: true, action: input.action ?? 'status' }
  })
}
```

That route answers at `/api/plugins/my-plugin/status`. That WebSocket method is namespaced `my-plugin:run` on the wire, and the web API reaches it as `walnut.ws.call('run', payload)`. Plugin routes use the fetch-like handler in the public API, never Express internals.

### Server services

| API | Purpose |
|---|---|
| `walnut.tasks` | Read, query, create, update, complete, and delete tasks; file, tag, pin and date tasks into a project or a folder in batches; list, create and delete folders; list and ensure pin groups; keep tasks to the plugin's own view. |
| `walnut.hosts` | List the hosts in Settings, Hosts, and run a short script on one (through the host's link, as host_exec does). |
| `walnut.macos` | Read a file macOS keeps behind Full Disk Access through Walnut's one grant for it, after saying why. Mac only. |
| `walnut.mcp` | Run a stdio MCP server Walnut keeps alive for you, call any registered server's tools, and choose what Walnut sessions may call on it. |
| `walnut.expose` | Add a tunnel provider: the command that puts this server one address away from a browser anywhere, which Walnut runs and keeps connected. |
| `walnut.sessionImports` | The importer of outside sessions: the tag and project it files them under, a callback when an import run ends, its idle window, a way to keep its lifecycle on tasks you file elsewhere, and a way to have your own program's runs imported. |
| `walnut.tags` | Say how your plugin's tags show on tasks: a tag or a `<namespace>:*` can default to hidden (searchable and filterable still, just no pill). |
| `walnut.config` | Read and patch only `plugins.<id>`, and subscribe to changes. |
| `walnut.notifications` | Raise notices (including `kind: 'reminder'` with up to three op buttons), `dismiss` your own, report plugin errors and recover from them (an `error()` reaches the person only with `needsYou: true`, for a sign-in or setup only they can do; every other error is listed in Settings › Walnut Health, see `docs/reference/notice-audience.md`), and hold Walnut's quiet mode with `quiet.get/set/clear`. |
| `walnut.ui` | Show a live status item in the console's left rail: a ring the host ticks from a timer, a label, and a popover with up to three op buttons. |
| `walnut.letters` | Send a letter to the human, hear the answer, reply in its thread, withdraw a stale one. |
| `walnut.ai` | Ask the user's AI with one call: a direct answer, or an agent run on the daemon when the request needs tools. No key, a per-plugin budget. |
| `walnut.ops` | Call stable host operations that no typed service covers yet. |
| `walnut.services` | Publish a capability for other plugins, and use the ones you declared as dependencies. |
| `walnut.events` | Subscribe to host events and emit namespaced plugin events. |
| `walnut.http` | Register plugin routes and make outbound requests with a deadline. |
| `walnut.storage` | Files in the plugin data directory, plus a private SQLite database. `storage.files` (synced text) and `storage.tmp` (scratch) when the manifest declares them. |
| `walnut.notes` | Read and write the person's notes: list a folder, read and write notes with a content hash, add attachments, make folders, move and remove. |
| `walnut.secrets` | Credentials, stored outside synced config. |
| `walnut.timers` | Timeouts and intervals that stop on disposal. |
| `walnut.registry` | Tools, Ops, Hooks, Cron actions, Agents, Providers, Commands, Skills, task sync, and their metadata. |
| `walnut.log` | The plugin's structured logger, with `child(name)` for subsystems. |
| `walnut.replica` | `true` on a cloud replica, `false` on the primary box. Check it before polling anything outside Walnut: an account, a mailbox or an inbox has ONE owner, and two boxes polling it double every fetch and every write. |
| `walnut.unsafe` | Unstable raw host objects, for when no stable API exists. First access logs a warning. |

There is no supported way to import Walnut's private `src/**` modules. Those paths change without notice. Use a typed service, `ops`, events, HTTP, a registry, or `unsafe`.

#### Tasks, folders and tags

A task carries `groupId` (the folder it is filed in, absent at the project root) and `sessionIds` (every session ever linked to it, which survives completion), so a plugin can find the task behind a session it knows about. To change one tag, pass `addTags` or `removeTags` to `update`: they apply to the tags the task has when the write lands, so a tag someone else changes meanwhile survives. `tags` replaces the whole set and wins over both.

A folder belongs to one project, and moving a task to another project with `update` drops its folder. `folders()` lists every folder, empty ones included. A plugin that syncs to a service gets an empty `label` for a folder that holds a task kept local, or no task at all: a folder can be named after its first task, and that title stays in Walnut. `createFolder({ label, project })` makes one, and creates the project as a local one (no sync provider claims it) when the board has none by that name. `fileIntoFolder(folderId, items)` files tasks: each item moves into the folder's project if it is elsewhere, joins the folder, and takes the item's `addTags` and `title`. Use it for anything past a handful of tasks: `update` rewrites the whole task store once per call, so a plugin filing a thousand tasks one `update` at a time holds the server for minutes, while `fileIntoFolder` writes only the changed rows. It moves only local tasks across projects and reports the rest as skipped (`synced`, `missing`, or `rejected` for a title the owning plugin refuses). Never name a plugin setting `project`: Walnut reads `plugins.<id>.project` as that plugin reserving the project for its own sync.

`fileIntoProject(project, items)` is the same batch with a project as the target: a task that moves in lands at the project's top level, and one already in the project keeps its folder unless its item says `topLevel: true`. The project is created as a local one when the board has none by that name. `deleteFolder(folderId)` removes an empty folder, such as one your plugin filed into before its settings changed; it refuses a folder that still holds a task or another folder, because the user may keep their own work there.

A filing item carries more than its place. `removeTags` takes tags off (before `addTags`, so one item swaps a tag for another). `createdAt` sets when the work really began, for a task whose creation time is only when Walnut first saw it: an imported run of a ticket opened a week earlier then sorts and filters by the ticket's date. `pinTier` says where the task is pinned on the board: `focus`, `satellite`, `wait`, or a pin group id pins an open task there (the retired `backlog` is accepted and lands in `wait`) (one pinned elsewhere moves tier and keeps its place in the order), `null` unpins, and an omitted field leaves pins alone; a completed task is never pinned. `pinAt` places the pin in the pinned order: `top` above every pin so far, `bottom` below them, item order kept, so a batch filed newest-first ends newest on top. A new pin goes to the bottom without it, and a pin that already exists keeps its place unless it is given, which lets a plugin re-sort the pins it owns. Walnut does not know whether the user placed a pin, so decide for yourself which pins are yours to move: the usual way is a hidden marker tag on the pins you make (see `walnut.tags`), left off any pin you did not make and taken off again when you let a pin go.

A pin group is one of the user's custom tiers beside Focus, Satellite, Backlog and Wait. `pinGroups()` lists them, in board order. `ensurePinGroup(label)` answers the group by that name, creating it when the board has none (names are compared case-insensitively, so a group the user already made by that name is reused, never doubled). The group is the user's from then on: renaming, reordering or deleting it is theirs, and a plugin never does either. Its `id` is what `pinTier` takes.

#### Tasks only your plugin shows

Every agent session Walnut runs has a task underneath, so a plugin that starts sessions (with the `task_create` op through `walnut.ops.call`, or `walnut.tasks.create`) makes tasks. Most plugins want them on the board: the user follows the work there. A plugin whose agent lives only inside its own App declares `"taskVisibility": "plugin"` in its manifest. Then every task it creates is kept to its own view: it still has a project and a session, and `walnut.tasks.get`, `list`, `query` and the session views work on it as before, but the board, the task lists, default search results, the Org page, its project's VP card and every needs-you count, on the web and on the phone, leave it out, and its state never reaches a VP or Main. Such a task is born unpinned and never syncs to a task service, even in a project one claims. A task its session files (when the user asks the agent for one) is ordinary work on the board. The task carries `pluginOnly: true`, and your App opens it with `walnut.ui.views.SessionView`.

Tasks your plugin made before it declared the option stay on the board until it calls `walnut.tasks.keepInPlugin(ids)`, usually once at `activate` with the task ids it keeps in its own storage. `keepInPlugin(ids, false)` gives tasks back to the board. Only the tasks named change, a kept task is unpinned, a task another plugin keeps is skipped, a task that already syncs keeps syncing, and the answer lists what changed and what was skipped. When a plugin is removed, or its manifest no longer says `"plugin"`, Walnut gives its tasks back to the board by itself (at the next start, and at once when the plugin is removed from Settings); a disabled plugin keeps them for when it is enabled again. An older Walnut has no `keepInPlugin` and ignores the manifest field, so check `typeof walnut.tasks.keepInPlugin === 'function'` and expect your tasks on the board there.

#### Notes

`walnut.notes` reaches the person's notes vault: real folders of Markdown files (frontmatter on
top, attachments beside them, `[[folder/Note|Title]]` links between them). Paths are relative to
the vault and never leave it.

```ts
const notes = walnut.notes
if (!notes) throw new Error('This needs a newer Walnut') // absent on an older one
await notes.mkdir('Imports')
const note = await notes.read('Imports/Hello.md')
// expectedHash makes a write fail (code 'note_conflict') when the note changed since you read it,
// so a person's edit is never overwritten, and (code 'note_deleted') when it was deleted since,
// so a note the person deleted is never brought back.
await notes.write('Imports/Hello.md', '# Hello\n', { expectedHash: note?.hash })
await notes.writeFile('Imports/_attachment/photo.png', bytes) // images, PDF and office files, up to 50 MB
```

`list(folder)` walks a folder depth first; `move` refuses to overwrite; `remove` takes a note, a
file or a whole folder. `dir` is the vault's absolute path, for an `ai.run` that reads notes
(`needs: { files: 'read', cwd }`); write through the methods, which keep the index, links and
other windows up to date. Every write is refused on a replica. A plugin that changes many notes
keeps its own backup first: there is no undo for it.

#### Hosts

`walnut.hosts.list()` returns this machine (`__local__`) and every host in Settings, Hosts, with its hostname, user and port, and `platform`: what the host runs, as release builds name it (`{ os: 'darwin' | 'linux' | 'windows', arch: 'arm64' | 'amd64' | ... }`), from what Walnut already knows (this machine's own, the host's last probe or preflight), so a plugin picks the right binary without running `uname`; null for a host Walnut never heard from, and `get(alias)` asks a connected host it has not heard yet (at most 5 s). `noSessions: true` marks a machine that runs no session (a pod cluster's controller, a test pod): scripts of many tasks may run there under one account, so a plugin that sets up each new machine leaves no key on it. A host that `net.hub_ports` or a plugin's grant opens a port of this Walnut's loopback to also carries `hub`: per port, whether the host's hub forward is up (`up`, `linked`, `forward`, `needsUpdate`), its counts, `lastConnectedAt`, and `allowedBy` (`{ kind: 'config' }` for config.yaml, `{ kind: 'plugin', pluginId }` for a grant), plus `hubForwardsFile`, the host's own forwards file once its daemon named it (docs/reference/host-network.md, "Reaching a port on the primary"); `get(alias)` returns the same row. `walnut.hosts.run(alias, { script, args })` runs a POSIX `sh` script on one: on another host through Walnut's link to that host's daemon, the way host_exec runs a command (so a host on the host network works like an SSH one; it never prompts), directly for this machine. Arguments arrive as `$1`, `$2`, … exactly as passed, so a plugin never quotes anything for a remote shell. The run is bounded: `timeoutMs` (default 60 s, at most 10 minutes) and `maxOutputBytes` (default 8 MB) end it with `timedOut` or `truncated` rather than letting it hang or fill memory. A host Walnut cannot reach now, or one that could not run the script (its daemon not updated yet to one that runs plugin scripts: it updates on its next connect), is `code` 255 with the reason in `stderr`; a host Walnut does not know throws. On another host the run starts after the user's login shell set up the environment, as host_exec's does (what the profile prints is not in `stdout`), a script on a Mac that would read a place macOS guards is refused (code 255), stdout is kept up to 12 MB there, and the run keeps no job, log or audit line on the host. Keep the work on the host and print a small answer: a script that reads a local database and prints one JSON line costs one connection, where copying the database over costs every byte of it.

`walnut.hosts.push(alias, { file | bytes, to, mode? })` puts one file of at most 256 MB onto a host (`__local__` too), for what a script cannot carry, such as the program your plugin runs on every machine. It goes through Walnut's link to the host's daemon the way host_copy does (no port, no ssh of yours): in parts, its size and sha256 checked on the host, then given `mode` (0o644 by default, 0o755 for a program) and renamed over `to` in one step, so `to` is the old file or the whole new one, never a part. `file` is a file in your plugin's own data dir (`walnut.storage.dataDir`, relative to it or absolute inside it; a `..` or a link that leads out is refused), or give `bytes` instead. `to` is a file path on the host, absolute or `~/...`; missing folders are made. It never writes credentials (`~/.ssh`, `~/.aws`, ...), Walnut's own data, a host's hub forwards file, or a place macOS guards on a Mac (Desktop, Documents, Downloads, ...), checked as written and again as the host resolves its folder, names compared case-folded as a Mac's disk does. Its steps run as `sh` scripts, so a Windows host is refused (`unsupported_platform`; WSL works). It answers `{ path, bytes, sha256, mode, replaced }`; a failure rejects with an Error whose `code` says why (`host_offline` within 15 s for a host Walnut cannot reach, `protected_path`, `may_prompt`, `outside_data_dir`, `is_directory`, `too_large`, `checksum_mismatch`, `busy`, ...) and leaves `to` as it was. At most 16 pushes of a plugin run at once, and two files of 1 MB or more over this machine's own link (the others wait, and their time starts then; a task pod fetches such a file from its cluster's bucket instead); `timeoutMs` (default 10 minutes, at most an hour) and your plugin stopping end one. Primary only.

A plugin whose program on another machine must reach its own server on the Mac (a model proxy's spokes reaching its hub) declares the ports it may open in its manifest, `"hubPorts": [{ "port": 18403, "why": "..." }]` (at most 8; the person reads `why`), and then lets one host at a time reach one with `walnut.hosts.allowHubPort(alias, port)`, with no edit of config.yaml; `revokeHubPort(alias, port)` takes it back (a stream open then runs to its end). Only a declared port, never one of Walnut's own ports, never `__local__`. Walnut keeps the grant in its own state; it lets streams in while your plugin runs and its manifest still declares the port, stops doing so the moment the plugin is switched off, and is dropped when the plugin is removed. Every other rule of a hub port still applies (127.0.0.1 only, Walnut's own ports never, at most 32 streams per host). The host still names its own forward in its own file: write `hubForwardsFile` there with `walnut.hosts.run` (host-network.md says how).

`walnut.hosts.onRemove(({ alias }) => ...)` hears a host removed from Settings for good, a task's pod deleted with its disk included: take back what the plugin gave that machine (a key, a grant elsewhere). Never one that is only turned off or asleep. It is told once and only while the plugin runs, so at activation also compare what the plugin keeps with `list()`. Absent on a Walnut older than 2027-01-01; the fake api fires it with `removeHost(alias)`.

`walnut.hosts.onConnect(({ alias }) => ...)` hears each time Walnut's link to a host in Settings comes up: its first connect after it was added, and every reconnect. Set up a new machine there instead of polling; it may fire more than once for one connect, so make the handler idempotent (compare the version on the host before pushing). It hears only links that come up after you subscribe: at activation, also go through `list()` once for the hosts already connected. Never for this machine; on the primary only; released when your plugin stops. `push`, `allowHubPort`, `revokeHubPort`, `onConnect` and `platform` are absent on a Walnut older than 2026-11-20: check them before use. The fake api (`@open-walnut/plugin-api/testing`) answers `push` through `pushToHost`, keeps `hubGrants` against `hubPorts`, and fires `onConnect` with `connectHost(alias)`.

#### Binary HTTP responses

A route can return `body: Uint8Array` or an `AsyncIterable<Uint8Array>` for files and
media. Check `walnut.http.streams === true` first when supporting older Walnut
versions. The host writes chunks with backpressure and aborts `request.signal`
when the browser disconnects or the deadline expires. Each remote read in a
producer should also have its own deadline and observe that signal.

Return headers such as `Content-Type`, `Content-Length` and `Content-Range` with
the bytes. `timeoutMs` bounds a streamed response (60 seconds by default, at most
ten minutes). JSON and text replies keep their existing behavior. A plugin should
validate range requests and local file identity before sending its first byte.

#### Files behind Full Disk Access (Mac)

Some files on a Mac sit behind Full Disk Access (`~/Library/DoNotDisturb/DB/` is one). Reading them with `fs.readFile` makes macOS judge the program running the server, which on many installs is a bare `node`, so the person would have to grant `node` a second Full Disk Access row next to Walnut's. Read them through `walnut.macos` instead, and Walnut's one grant covers your plugin too.

First say why, for as long as your feature needs it: `walnut.macos.useFullDiskAccess({ reason, probe })`. `reason` finishes the sentence "Lets Walnut …" in Settings, macOS Access, Full Disk Access, so that row names every use of the grant; `probe` is one absolute path you read, which lets the row check the grant. Dispose the returned handle when the feature is switched off. Then `walnut.macos.readProtectedFile(path, { maxBytes })` behaves like `fs.readFile(path, 'utf8')`: a refused read rejects with code `EPERM`, a missing file with `ENOENT`, a file over `maxBytes` (default 1 MB, at most 16 MB) with `EFBIG`, and a read with no live declaration with `EACCES`. Off macOS, on a replica, and on a test server with a temporary data dir it rejects with `ENOTSUP`. `walnut.macos.fullDiskAccessTarget()` names what the person adds in System Settings (usually `/Applications/Walnut.app`), for the words of your own guidance. Full Disk Access never shows a dialog, so a refused read is a state to explain, not an error to retry.

#### MCP servers

A plugin that talks to a service through an MCP server registers the server once and calls it by name. Walnut starts the process on the first call (never at registration), shares one start between concurrent first calls, keeps it alive between calls, closes it after `idleCloseMs` without use (default 15 minutes, `0` never), and starts it again after a crash. A registration belongs to your plugin, so disabling, reloading or removing the plugin closes the process.

The process gets an allowlisted environment (`HOME`, `PATH`, `USER`, `SHELL`, `TMPDIR`, locale, proxy and CA variables), never the server's own: pass anything else it needs in `env`. A replica never starts a server; check `walnut.replica` before you register.

```ts compile=mcp
import type { Disposable, WalnutServerApi } from '@open-walnut/plugin-api/server'

export function useDocsServer(walnut: WalnutServerApi): Disposable {
  return walnut.mcp.register({
    name: 'acme-docs',
    title: 'Acme Docs',
    command: '/usr/local/bin/acme-docs-mcp',
    args: ['--stdio'],
    sessions: 'read-only',
  })
}

export async function searchDocs(walnut: WalnutServerApi, query: string): Promise<unknown> {
  const result = await walnut.mcp.client('acme-docs').call('search', { query }, { timeoutMs: 30_000 })
  const text = result.content.find((part) => part.type === 'text')
  if (result.isError) throw new Error(`search failed: ${String(text?.text ?? '')}`)
  return JSON.parse(String(text?.text ?? 'null'))
}
```

`call` hands back the server's answer as sent (`content`, `structuredContent`, `isError`), and throws an error with `failure` (`unavailable`, `timeout`, `closed`, `aborted`, `refused`) and `stage`. The stage is what matters before you retry a write: `before-call` means nothing reached the tool, `after-call` (a timeout, the process dying mid-call) means the tool may have run. `tools()` lists the server's tools with `readOnly` and `destructive` taken from its annotations; `status()` and `onStatus()` report `idle`, `starting`, `ready` or `failed` with the reason. Settings shows the same state under your plugin, with Start and Restart.

`restart()` stops the process and starts a fresh one, for a server that keeps answering a state a new process would not (a login a long-lived process can no longer refresh, while a fresh one signs in at once). Calls in flight fail. Walnut allows one restart per server every two minutes across all plugins; inside that window it answers `{ restarted: false }` at once, and the process it keeps is just as new. It is optional on the type because an older Walnut does not have it, so check `typeof client.restart === 'function'` first.

`sessions` decides what Walnut sessions may call through `walnut mcp <server> tools call` and the `mcp_read` / `mcp_call` ops. `read-only` (the default) exposes only the tools the server marks read-only, so a write your plugin keeps behind the user's approval (posting a message) stays behind it. `all` also lets sessions on this Mac call the other tools. `none` keeps the server for your plugin alone.

#### Tunnel providers

A tunnel puts this server one HTTPS address away from a browser anywhere. A provider is data, not code: the command, the lines it prints, and the sentences to show. Walnut does the rest. It opens a second loopback port for the tunnel, starts the command with that port filled in, reads the public address from its output, keeps the process alive (waits of 5 s growing to 5 minutes after an exit), checks the address answers every minute, and stops it with SIGTERM, then SIGKILL after 5 s. The person picks the provider and turns it on in Settings, Phones & Cloud, Open from a browser; nothing runs until they do. Nothing that arrives through the tunnel port counts as this machine, so every request needs a device token, and the same Settings group makes the one-time code that signs a browser in.

```ts compile=expose
import type { Disposable, WalnutServerApi } from '@open-walnut/plugin-api/server'

export function useAcmeTunnel(walnut: WalnutServerApi): Disposable {
  return walnut.expose.register({
    id: 'acme-tunnel',
    title: 'Acme Tunnel',
    command: '~/.acme/bin/tunnel',
    args: ['http', '{port}', '--name', '{name}'],
    options: [{ key: 'name', label: 'Tunnel name', default: 'walnut', pattern: '[a-z0-9-]{1,40}' }],
    urlPattern: 'https://[a-z0-9.-]+\\.acme-tunnel\\.example',
    readyPattern: 'tunnel is live',
    signInPatterns: ['session expired', 'please log in'],
    signInHint: 'Run acme login on this computer; the tunnel reconnects by itself.',
    installHint: 'Install the Acme tunnel CLI first.',
    installCommand: 'curl -fsSL https://acme-tunnel.example/install.sh | sh',
  })
}
```

`{port}` in `args` is the tunnel port; `{<key>}` is an option's value, which the person sets in Settings and which must match its `pattern` in full (a value that does not is refused before anything runs, so a name never becomes a shell word). The first `urlPattern` match in the output is the address. With `readyPattern`, the provider counts as connected only once it printed both the address and a ready line, in either order, for a CLI that prints its address before the connection is up. A `signInPatterns` line (case-insensitive) moves the state to `needs-sign-in` with your hint, connected or not, and the next address or ready line brings it back. A command that is not installed is `missing` with `installHint`, and both states retry slowly on their own, so signing in again or installing the tool is all the person does. With `installCommand`, Walnut installs the tool itself: it runs that shell command once (`sh -c`, the tunnel's environment, from the home dir, at most 10 minutes) on the machine that runs the tunnel when the command is not found, then starts the tunnel; the status says `activity` while it installs. It runs in its own process group, and a timeout or a stopping server ends the whole group. Make it idempotent and safe to run twice. A failed install is `missing` with its last line of output, and Retry runs it once more. The process gets the same allowlisted environment as an MCP server plus your `env`. Every minute (unless `probe: false`) Walnut checks the address: it asks `<address>/__walnut/tunnel-probe`, which the listener behind the tunnel answers itself, so a page from the service in front (a 404 or a 5xx: an older connection it no longer routes to) counts as down, and three in a row restart the tunnel. A sign-in page in front (a redirect, 401 or 403) counts as answering, since the check cannot get past it. Keep the path unchanged on its way through. A replica never runs a tunnel: check `walnut.replica` before you register. `walnut.expose.status()` reports the state (`off`, `starting`, `connected`, `retrying`, `needs-sign-in`, `missing`, `unavailable`) with the address and the reason, and `runsOn` while a host runs it.

A provider whose service works on machines that stay on can name them with `alwaysOnHostPattern`, a regular expression (case-insensitive) on a host's hostname in config.yaml, for example `'^build-[a-z0-9-]+\\.'`. Until the person picks where the tunnel runs (Settings, Open from a browser, Runs on), it runs on the first matching host instead of this computer, so the address answers while this computer sleeps. That host runs a Walnut server for it (Remote Hosts, Walnut on a host), installed there if it had none; a host whose server was turned off by hand is passed over. This computer keeps its own tunnel running until the host's is up, then stops it and has the host connect again, so the host's connection is the newest (`walnut.expose.status()` says `movingTo` meanwhile). When the host stops holding it and nobody answers at the address, it runs on this computer again until the host is back. The definition travels to the host as data, so your plugin need not be installed there; the command must be, or `installCommand` installs it there (a leading `~` is that host's home).

#### Outside sessions

Walnut's importer files every session a person started outside Walnut (in a terminal, the desktop app or an IDE) as one task, under a project per host. `walnut.sessionImports.projectFor(host)` names that project and `walnut.sessionImports.tag` is the tag on every task the importer still owns; the first message a person sends into the session removes it. `walnut.sessionImports.onRun(handler)` fires once after each import run that changed the board, so a plugin that files imported sessions somewhere else can pick up new ones right away instead of on its next timer.

The importer also completes an imported task nobody wrote to once its session has been idle `autoCompleteAfterDays()` days (0 means never), but only in its own projects. A plugin that files imported tasks into a project of its own keeps that promise with `extendTo(project)`: tasks there still carrying the importer's tag are completed on the same clock, and so are your job's own runs there (tag `walnut:plugin-run`, see [Running your program's work as tasks](#running-your-programs-work-as-tasks)) once their turn ended with nothing asked of the user and no trigger of theirs is armed. A task a person wrote to is a regular task. Dispose the returned handle to stop; the plugin's own disposal does it too.

A session a program started (`claude -p`, an Agent SDK app) is that program's work, so the importer leaves it out: the CLI records who started each session, and only a person's count. A plugin that owns such a program and wants its runs on the board names them: `walnut.sessionImports.include(host, sessionIds)` says these session ids on that host are its runs, and the importer files them on its next run like any other import (same project, same tag, same lifecycle). Each call replaces the plugin's earlier list for that host, so pass every run you still want; ids already on the board are skipped, and the claim ends when the plugin stops. Such a task also carries the tag `walnut:program-run` (shown on no client): nobody asked for the run, so it is filed read, and with nothing really asked (a decision letter, a permission prompt, a person's own mark) it reads Waiting on the program instead of "to read", and no VP or Main hears its turns. The tag is the fact, so it stays when the claim ends; a person's message into the session removes it with the importer's tag, and from then on it is a regular task. Any other message (the program's own, your plugin job's or its server half's `task_send` or `task_start`, see [Jobs](#jobs-work-that-keeps-running), another task's, or Walnut's own) takes the run over instead: the importer's tags come off, since Walnut runs the session from then on, and the run stays the program's.

#### Tag display

Every tag is a key:value pair (`ticket:T-100001`, `shelf:2`): Walnut stores whatever a plugin writes in that form, so a plain word becomes the label `label:<word>`, and a plugin that syncs tags with an outside service must send them back the way the service spells them (match `label:<word>` to the remote `<word>`). `created:` and `updated:` are the task's own dates, worked out by Walnut and never stored.

Every tag is an ordinary tag (searched, filtered, edited), and how it shows as a pill on a task is a separate, display-only rule. `walnut.tags.setDefaultDisplay(pattern, display)` sets your plugin's default for an exact tag or a whole key (`ticket-id:*`): `'shown'` draws the whole tag, `'value'` only the text after the key (a ticket pill reading `T-100001`), `'hidden'` no pill, so a tag that exists to be searched for (a ticket's UUID) or to mark what your plugin did (a pin marker) never clutters the board. The user's own rule for a pattern (Settings, Tasks, Tags) wins over yours, yours wins over Walnut's defaults (labels read as their value, the two date keys hidden), Walnut's machine tags (`walnut:*`) never show, and two plugins disagreeing on one pattern take the quieter display (hidden, then value). An older Walnut throws on `'value'`: catch it and fall back to `'shown'`. The default lives while your plugin does; `displayRules()` lists every rule in force.

A tag can also open something: `walnut.tags.setDefaultLink(pattern, link)` makes the pill of every matching tag a link, with `{value}` standing for the tag's value (URL-encoded), so `setDefaultLink('ticket:*', 'https://tracker.example.com/{value}')` opens a ticket from its pill. Only an http(s) URL that names `{value}` is accepted. The user's link for the same pattern wins (their empty link removes yours), and the link lives while your plugin does; `linkRules()` lists every link in force. Both methods are absent on a Walnut older than 2026-10, so check `typeof walnut.tags.setDefaultLink === 'function'` first.

#### Letters

A letter is a document Walnut delivers to the one human who reads it: a subject, a markdown or HTML body, and optionally a few one-tap actions. It shows up in the human inbox on the console and on the phone, so it is how a plugin asks a question when the person is not sitting in front of the app. Use it as your approval object whenever your plugin must not act without a human decision (sending a message on their behalf, spending money, deleting something that is not yours): send the letter with actions, do nothing, and act only when the answer arrives.

The inbox holds only what needs the person: a decision (a letter with actions) or a report they asked for. A letter with no actions reaches the inbox only with `userAsked: true`, for a report the person set up or asked for (a digest they turned on, a "Send it now" they pressed). Without it, `send` still resolves, with `{ letterId: '', outcome: 'notice', noticeId }`: the letter became a notice of your plugin in the notification center (same subject and preview, a tap opens the first of `taskRefs`; a newer one whose subject differs only in its numbers replaces it). A new-message count or an FYI is a notice: send it with `walnut.notifications.notify` yourself when you want its buttons. A host older than 2026-11-20 answers `{ letterId }` only, and that was a letter.

A letter that asks the person to sign in names the machine and what to renew in `credential_ask` (`{ host: '__local__', kind: 'login-cookie' }`; kinds: `ssh-certificate`, `login-cookie`, `login`; `expiresAt` and `stops`, what stops then, are said first on the letter's card; `run`, the command that renews it, is its step), so it joins the open letter about that machine, Walnut's own included, and the result's `joined` says so. Without it the letter stands alone.

Answers arrive as EVENTS, not as a return value. `walnut.letters.send` resolves as soon as the letter exists, and `onAnswered` fires whenever the human taps an action, whichever surface they tapped it on. Your handler only ever sees answers to letters your own plugin sent. A letter can be answered exactly once, which is what makes "one approval, one action" enforceable; if the thing you asked about changes before they answer, call `withdraw` with a short note and send a fresh letter, so a stale decision is never tappable.

Subscribe ONCE, at activate, and dispatch by letter id. A subscription per letter looks tidier and is a leak: every letter you send adds a handler that outlives the answer, they all run for every answer, and the host cannot tell you which one mattered. Record what a letter was for (a row in your own database is better than a Map, because an answer can arrive after a restart), and look it up when the answer comes in.

```ts compile=letters
import type { Disposable, WalnutServerApi } from '@open-walnut/plugin-api/server'

/** What each outstanding letter was about. A real plugin stores this in its own database. */
const pending = new Map<string, { summary: string }>()

export function watchAnswers(walnut: WalnutServerApi): Disposable {
  // ONE subscription for the whole plugin, owned by the Disposable your activate returns.
  return walnut.letters.onAnswered(async (event) => {
    const what = pending.get(event.letterId)
    if (!what) return
    pending.delete(event.letterId)
    if (event.actionId === 'send') await walnut.letters.reply(event.letterId, { text: 'Sent.' })
  })
}

export async function askBeforeSending(walnut: WalnutServerApi, summary: string): Promise<string> {
  const { letterId } = await walnut.letters.send({
    subject: 'Approve this before it goes out',
    markdown: summary,
    actions: [
      { id: 'send', label: 'Send' },
      { id: 'discard', label: 'Discard' },
    ],
  })
  pending.set(letterId, { summary })
  return letterId
}
```

One more thing the example cannot show: an answer can be RECORDED without your handler ever running, because the event bus does not wait for its subscribers and the process can die in between. If acting on an answer matters (it does, for anything that spends money or sends mail), give yourself a periodic sweep that looks for work you froze and never finished, and use `letters.get(letterId)` to find out whether it was answered while you were gone.

Limits worth knowing before you write the loop: at most 30 letters per plugin per minute, and over that `send` rejects with a message saying so. A letter badges the bell and pushes to the phone, so per-item letters bury the human even under the limit: roll a batch up into one letter with one decision.

### Registrations

Every local id is validated and namespaced by the host. Register a Tool with a local name matching `/^[a-z0-9_]+$/`, such as `status`; Walnut exposes it to the model as `<normalized_plugin_id>_<local_name>`, such as `my_plugin_status`. The host folds punctuation in the Plugin id to underscores and does not add the prefix twice. Other ids surface as `<pluginId>:<localId>`.

- `tool`: a tool with a JSON input schema, for the in-process loops that still take a tool list. Today that means routine watchers, which allowlist plugin tools by name. It is NOT how you reach a session: sessions call ops.
- `op`: a named operation other code can call by name, and the way a plugin exposes work to sessions. See Ops below.
- `hook`: one or more typed session or task hook points.
- `cronAction`: an action a routine can invoke.
- `wsMethod`: a namespaced browser RPC method.
- `agent`: a runtime plugin Agent, optionally visible in the console.
- `provider`: a runtime model provider adapter.
- `command`: a namespaced slash command whose `content` is sent to the Personal AI.
- `skill`: an extra absolute directory holding one or more `SKILL.md` files.
- `changeProvider`: your service's changes (code reviews, commits) followed in the task's link pills: `handles(link)` picks the change links it reads (`cr:`, `commit:` ...), `read(links, { signal })` answers each with a review part and a deploy part (one row per pipeline stage, a blocker with its `until`), and `stageDetail` lists one stage's steps when the card opens it. Walnut reads each when it is due, stores only what changed, and tells the task's session on news; it is all behind the "Change status in link tags" experiment. Example: `walnut.registry.changeProvider?.({ id: 'reviews', handles: (l) => l.url.startsWith('https://review.acme.dev/'), read: async (links) => new Map(links.map((l) => [l.url, { ok: true, snapshot: { label: 'CR-1001', review: { state: 'open' } } }])) })`.
- `linkKind`: one kind of link tasks hold under a tag key (your code reviews as `cr`, your commits as `commit`): a regex for its URLs where people paste them, and `made`, which reads a session's Bash commands (your review tool's CLI, a push to the main line, with the pushes Walnut parsed from git's output) and names the URLs each made, so the task is tagged with what it changed. Its links share the task's three link places with the rest: the session's turn-end LINKS list says which stay, a code review or ticket first. Example: `walnut.registry.linkKind?.({ id: 'reviews', key: 'cr', match: String.raw\`https?://review\.acme\.dev/r/\d+\`, made: { command: String.raw\`(?:^|\s)acme-review\s+post\b\`, links: (run) => run.output.match(/https:\/\/review\.acme\.dev\/r\/\d+/g) ?? [] } })`.
- `mentionSource`: a tab in the composer's "@" picker (people, channels, messages, anything the user may want to point the AI at). See "@" sources below.
- `agentContext`: **deprecated, reaches no model.** It fed a system prompt Walnut no longer builds; register a skill instead. The call still succeeds so plugin loading never breaks, and each plugin that uses it gets one warning per load.
- `sync`, `sourceClaim`, `display`, `migration`, `extIndex`: task integration registration.

A sync plugin's project claim (`registerSourceClaim`) decides a NEW project name only when it claims that exact name, the one the user set up (a tracker's category, a Jira project). A claim that takes every name never does: a task filed under a name Walnut has not seen makes a Local project unless the caller named a service, and the user chooses one when creating a project. Projects that already exist keep their service.

A sync plugin's `fullPull` is read as the whole remote: a local task whose item is not in the result is removed as deleted there. So return every item you read. One you do not import (its list is skipped, or you cannot check its project right now) goes in with `seenOnly: true`, which keeps its local twin and creates or updates nothing. Return `null` when you read nothing (not configured, signed out), never `[]`. One full reconcile removes at most 20 tasks; a larger removal is held, and after three held reconciles in a row the user sees it once. A Walnut older than 0.6.24 does not know `seenOnly` and would import such an item as a new task with no project: emit it only when `engines.walnut` admits no older version, or when `walnut.walnutVersion` is 0.6.24 or later.

A sync integration may implement `prepareNewTask(task, { reason })` next to `pushTask` and `createTask`. Core calls it once when a task enters the plugin's domain (created in a project the plugin claims, or sent to it with Sync after a move: a move into the plugin's project keeps the task local until someone chooses Sync; `reason` is `'created'`, and `'moved'` stays in the type for older plugins but is no longer sent), after the row is written and before its first push, so the create already carries the values. Return the fields you want as defaults; core fills only fields the task has no value for yet, from a fixed set (`sprint`, `priority`, `due_date`, `start_date`, `end_date`, `tags`), drops anything else with a warning, and treats a throwing hook as "no defaults" (it can never fail the create). Tasks the plugin imported from its remote and moves between two projects of the same plugin never see it. A tracker uses this to put a new task in the sprint running today; a plugin with nothing to default omits the method.

A plugin can also ship a conventional `skills/` directory with no `registry.skill` call at all. Those skills join discovery below workspace, user, and shipped Walnut skills, so a local copy of the same name still wins.

That directory is found when the plugin is **loaded**, from the manifest and a `stat` of the directory, so it is indexed even when the plugin registered no Tools this run (no account connected, a missing dependency, a replica). Convenient, and the right default for a skill that always applies; wrong for a skill that describes tools which may not be there, because a skills index entry rides every turn of every user's prompt.

**Gate it with `registry.skill` when the capability is conditional.** Put the directory somewhere the convention does not look (the Mail base uses `agent-skills/`, not `skills/`), and register it from the same branch that registers the Tools, so it appears and disappears with them:

```ts compile=skills
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

// path.join(path.dirname(fileURLToPath(import.meta.url)), 'agent-skills')
//
// Resolved from THIS module's own location, because both layouts are real: the plugin source tree
// when the server runs from source, and the built output when it does not. A path built from cwd
// or from the manifest is right in only one of them.
declare const SKILL_DIR: string

export function activate(walnut: WalnutServerApi) {
  const live = true // whatever makes the capability real: an account, a credential, a dependency
  if (!live) return
  const skill = walnut.registry.skill({ id: 'my-skill', directory: SKILL_DIR })
  return { dispose: () => skill.dispose() }
}
```

`directory` is the ROOT ABOVE the skill folder: pass the directory that CONTAINS `<name>/SKILL.md` (the Mail base passes `agent-skills`, not `agent-skills/walnut-mail`). Passing the folder that holds `SKILL.md` registers without complaint and contributes nothing, so right after registering, the host probes the layout and logs a warning under the `plugin/<your-id>` subsystem: "Plugin skill directory is the skill folder itself; register its parent" when the directory itself holds a `SKILL.md`, and "Plugin skill directory holds no <name>/SKILL.md" when it holds neither. A directory that does not exist yet is never warned about, because creating it later is legitimate, and the categorized layout `<root>/<category>/<name>/SKILL.md` counts as correct. The registration itself always succeeds: the probe only tells you why nothing showed up.

Either way the skill text is read before the model knows whether the tools exist (the management UI lists it regardless), so name the condition the tools depend on rather than assuming they are there. If you ship the directory outside `<pluginDir>/skills`, make sure your build copies it: the manifest-copy step only knows the names it is told.

### Ops

An op is a named operation in the host's one catalogue, the same catalogue `walnut.ops.call` reads. **This is how a plugin exposes work to AI**, because every AI turn Walnut runs is a Claude Code session and a session reaches Walnut through ops, over the Walnut MCP mount or `walnut tools call`. `walnut.registry.op` lands on `definePluginOp` in `src/ops/registry.ts`, which owns the naming and the ownership check. Register a Tool instead only for the in-process loops that take a tool list, which today means routine watchers. Ops are named `<normalized_plugin_id>_<local_name>` with an underscore, not a colon, and a final name that already belongs to a built-in op is refused rather than allowed to shadow it.

```ts compile=ops
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export function activate(walnut: WalnutServerApi) {
  walnut.registry.op({
    name: 'ping',
    title: 'Ping the plugin',
    description: 'Answer with the greeting this plugin was asked for. Read-only.',
    inputSchema: {
      type: 'object',
      properties: { who: { type: 'string', description: 'Who to greet' } },
      required: ['who'],
    },
    readonly: true,
    async handler(args) {
      return { greeting: `hello ${String(args.who)}` }
    },
  })
}
```

`inputSchema` is a JSON Schema object. The host honours `type` (`string`, `number`, `integer`, `boolean`, `array`, `object`), string `enum`, nested `properties`/`required`, and `description`, and ignores `default`. A nested object keeps keys you did not declare, matching JSON Schema rather than dropping them. Invalid arguments never reach the handler: the caller gets `{ ok: false, message }` naming the field. Handlers get a `ctx.call(method, path, body)` for reaching a Walnut API route, because a plugin op has no HTTP binding of its own, and `timeoutMs` is the deadline for each of those calls, not for the handler.

**Refuse with a status and a code, never a bare error.** When the caller asked for something your handler will not do (a missing argument, a state that refuses it), throw an error that carries a `status` (400 to 499, or 501 for something this box does not do) and a `code` in lower case words joined by underscores: `throw Object.assign(new Error('That bed is closed for the winter'), { status: 409, code: 'bed_closed' })`. The session reads that code and your words, and real use counts a refusal (a 400 or 422 as a bad argument). A plain `throw new Error(...)` reads `internal` and is counted as a thrown error, a fault of the plugin's own. A sign-in that ran out says so where you throw it, `Object.assign(new Error('Sign in to the bed planner again.'), { authKind: 'sign-in-required' })`: every such op answers `sign_in_required` in your words, and while an open letter asks the user for that machine's sign-in it is no fault of the tool (your words are never read for it). A route of your plugin is answered the same way: `{ error, code }` with that status. Your App's page reads the refusal's words alone in `message`, its `code` and `status` beside them; your own code (`walnut.ops.call`) and a session read them after `Walnut API error (<code>): `, with `code` and `status` on the answer. `walnut.ops.unwrap` throws a refusal it unwraps under the same status and code (an argument the op you called refused is your plugin's mistake, so that one throws bare), and a plugin placed on another machine answers its refusals the same way. This holds for every file your handlers reach, not only the one that registers the op: the repository's ratchet (`tests/unit/ops/own-refusal-codes.test.ts`) walks the whole server side of each plugin it ships.

**Know how far an op reaches before you declare one.** A read-only op defaults to `remote: 'allow'`, and `'allow'` means `walnut tools call <op>` inside **every** Walnut-managed session, on every host, can invoke it the moment the plugin activates: those calls arrive through the gateway, which resolves against this server process's own catalogue. `remote: 'deny'` (the default for a write op) keeps the op to in-process callers: `walnut.ops.call`, `GET /api/plugin-runtime/<pluginId>/ops`, `POST /api/plugin-runtime/<pluginId>/ops/<opName>`, and action cards clicked on this Mac (a card clicked on a paired phone is refused). A session on another host cannot reach it through the `api` passthrough's plugin-runtime route either. The passthrough does still reach the plugin's own HTTP routes, so do not put a write that only this Mac may make behind a plain route. Set `remote` explicitly whenever the default is not what you want.

**Who reads your answer framed.** Your data comes from outside Walnut, so a caller a model may read for gets your op's answer inside an untrusted-data envelope, `{ external_content: { source, trust: 'untrusted', op, data }, note }`, with your value under `external_content.data`: a session's MCP tool or `walnut tools call`, a script outside any session, and a session's or a script's call to `POST /api/plugin-runtime/<pluginId>/ops/<opName>` or the companion's relay. A person (your App, a click), your own code (`walnut.ops.call`, a plugin job) and a trigger check script read the value as it is. Set `framesOwnAnswer: true` only when your answer already frames its outside text (the mail plugin does).

Two surfaces are still blind to plugin ops, because they are separate processes with their own registry: a standalone `walnut …` command, and the stdio MCP server. `docs/reference/ops.md` is generated from the repo's core ops only, for the same reason.

### "@" sources: let the user point the AI at your things

The composer's "@" picker has tabs **All**, **Tasks**, then one per source: Notes is built in, and a plugin adds its own with `walnut.registry.mentionSource`. Tab and Shift+Tab cycle the tabs, and typing the keyword and a space (`@slack deploy`) jumps straight to one. **All** searches every source: tasks, notes and files first, then each plugin source in a few rows below them, added when it answers, so a slow source never holds the list. A row the query names exactly (its `title` or one of its `keys`) goes first among its source's rows.

You write two functions. Walnut debounces the user's typing, runs `search` under `timeoutMs` (a late answer is aborted and costs only your tab), caches each answer for a minute, and shares one call between identical requests, so `search` can be a plain lookup. A picked row rides the message as `<source-ref id="<source id>:<ref>" label="<title>"/>`; when the message is sent, Walnut calls `resolve(ref)` (cached for ten minutes, under one short deadline for the whole message) and gives the model your text in the message's reference cards, after a head Walnut writes the same way for every source: your `label`, the row's `kind`, its title and its ref (`- People person "Alice Chen" (ref acme-people:user:U1): <your text>`). Make that text one short paragraph: what else the thing is, its ids, and which of your ops reads more. When `resolve` fails or is late, the model still gets the head. For a source with several kinds, `kindOf(ref)` gives the kind when the row was not searched since the server started.

```ts compile=mention-source
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

const PEOPLE = [{ id: 'U1', name: 'Alice Chen', handle: 'alice' }]

export function activate(walnut: WalnutServerApi) {
  // Optional on the host: a Walnut older than "@" sources has no such method.
  const source = walnut.registry.mentionSource?.({
    id: 'people', // the host makes it `<plugin id>-people` (or the plugin id itself)
    label: 'People',
    keyword: 'people',
    aliases: ['pe'],
    kinds: ['person'],
    minChars: 0, // an empty query asks for your defaults: the people used most
    timeoutMs: 3000,
    async search(q, { limit }) {
      const needle = q.toLowerCase()
      return PEOPLE.filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.handle.includes(needle))
        .slice(0, limit)
        .map((p) => ({ ref: `user:${p.id}`, title: p.name, subtitle: `@${p.handle}`, kind: 'person', keys: [p.handle] }))
    },
    async resolve(ref) {
      const p = PEOPLE.find((x) => `user:${x.id}` === ref)
      return p ? `Person ${p.name} (@${p.handle}, user id ${p.id}).` : null
    },
  })
  return { dispose: () => source?.dispose() }
}
```

Rules the host keeps: the id is lowercase letters, digits, `.`, `_` and `-` (never `:`), prefixed with your plugin id; Notes registers first, and a keyword or alias another source already owns is dropped from yours (your tab stays), so pick keywords that are not everyday words, since "@<keyword> " always jumps to your tab; rows without a `ref` or `title` are dropped, and at most 30 are kept. **All** asks every plugin source once the query has two characters and typing pauses (`inAll` is ignored), and shows at most two rows of each; the ids `all` and `tasks` and the keywords `task` and `tasks` belong to the picker itself. The source goes away with the plugin. `GET /api/mention-sources` lists the sources and `GET /api/mention-sources/<id>/search?q=` runs one, which is handy while you build.

### App state: what the AI beside your App sees

An App that embeds a session with `SessionView` (an editor beside an AI partner, a dashboard beside an assistant) knows things that session cannot see: the code typed but not saved, the last test run, a timer. `walnut.appState` hands them over without an MCP server and without the AI having to ask. Publish one small JSON object per task, as often as it changes; Walnut keeps the latest copy and the task's session reads it as a `<walnut-message kind="app-state">` note:

- **Passive** (the default): nothing is sent when you publish. The next message into the session, the person typing or anything else, carries the note in the same turn, so ten minutes of typing and then a question costs one note, not a stream of turns.
- **Proactive**: the note also starts a turn of its own, 2 seconds after the last publish and at most one a minute per plugin and task. Use it for a change the AI should react to unasked, such as an attempt that just finished.

The first note a session gets holds the whole object. After that it holds only what changed since that session last read it: one line per changed value (`lastRun.passed: 3 → 7`), and a line patch for an edited text, so one changed line in a 300-line file costs a few lines. A new session on the task, or a compaction, starts again from the whole object. The session can read everything at any time with `walnut tools call app_state`, and that read counts as seen. In the session view the note folds into a card under the person's message.

```ts compile=app-state-server
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export function activate(walnut: WalnutServerApi) {
  walnut.registry.wsMethod('run-finished', async (payload) => {
    const { taskId, passed, total } = payload as { taskId: string; passed: number; total: number }
    // Proactive: a finished run is something the AI partner should comment on unasked.
    await walnut.appState.publish(taskId, { lastRun: { passed, total } }, {
      mode: passed === total ? 'proactive' : 'passive',
      note: 'The pattern of the problem is left out on purpose until the person finishes.',
    })
    return { ok: true }
  })
}
```

The App in the browser has the same call, which folds calls made within 300 ms into one request, so publishing the editor buffer on every keystroke is fine:

```tsx compile=app-state-web
import type { WalnutWebApi } from '@open-walnut/plugin-api/web'

export function shareEditor(walnut: WalnutWebApi, taskId: string, file: string, text: string) {
  void walnut.appState.publish(taskId, { files: { [file]: text } }).catch((error) => walnut.log.warn('app state not shared', { error: String(error) }))
}
```

Each publish replaces the whole object, so a server and a browser publishing for the same plugin and task overwrite each other: pick one owner per task, or send the browser's part through your server. `taskId` is the task whose session reads the state, normally one your plugin started with `task_create`. Rules that keep it useful:

- Keep it a status, at most 64 KB of plain JSON. Big content stays in files the session can read; send the path.
- Everything you publish is readable by that session. Leave out what it must not see (an answer key, a credential).
- The state lives in memory on the primary Walnut. A restart forgets it, so publish again when your App opens; on a replica `publish` answers `kept: false`. Everything a plugin published goes away when it is disabled or reloaded.
- Prefer passive. Each proactive turn costs a model call and interrupts the conversation the person is having.

### AI: one call to the user's AI

`walnut.ai.run` asks the user's AI, on the server and in the App's browser code alike. Your plugin names no provider, no key and no engine: Walnut runs the request on what the user already set up (a Claude Code login, or a provider in Settings, AI Provider), and decides how to run it from what the request says it needs.

- Everything the model needs is in the request: one **direct** answer, no session. On a Claude Code login this is a slim, pre-started `claude -p` (no tools, no settings, your system prompt as its whole prompt), about two seconds once warm.
- The request names `needs` (ops to call, files to read or edit, command prefixes to run, a folder): an **agent** run, a hidden session on the daemon. Only the tools `needs` names exist in it, and anything else is denied, never asked. It stops when it answers.
- A `conversation` key continues the conversation on every call with the same key, on either route. `walnut.ai.end(key)` forgets it and stops its session.

```ts compile=ai-run-server
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export async function summarize(walnut: WalnutServerApi, ticket: { id: string; title: string; body: string }) {
  // The ticket is in hand: a direct answer, with a shape the plugin can rely on.
  const quick = await walnut.ai.run({
    prompt: 'Summarize this ticket in three bullets and rate its urgency.',
    context: ticket,
    format: { schema: { type: 'object', required: ['bullets', 'urgency'], properties: {
      bullets: { type: 'array', items: { type: 'string' } },
      urgency: { type: 'string', enum: ['low', 'medium', 'high'] },
    } } },
  })
  // Only the id is known and the comments must be read: an agent run that may call this plugin's own op.
  const deep = await walnut.ai.run({
    prompt: `Summarize ticket ${ticket.id} with its comments and linked tickets.`,
    needs: { ops: ['tickets_get'] },
    conversation: `ticket:${ticket.id}`,
  })
  return { quick: quick.json, deep: deep.text }
}
```

In the browser the call is the same, it counts as one a person waits for, and `onText` streams:

```tsx compile=ai-run-web
import type { WalnutWebApi } from '@open-walnut/plugin-api/web'

export async function hint(walnut: WalnutWebApi, code: string, signal: AbortSignal, show: (text: string) => void) {
  let text = ''
  const result = await walnut.ai.run({
    prompt: 'One short hint, no code.',
    context: { code },
    conversation: 'hints',
    effort: 'quick',
    signal,
    onText: (delta) => show((text += delta)),
  })
  return result.text
}
```

Rules worth knowing:

- A failure rejects with an Error whose `code` says why (`ai_unconfigured`, `ai_disabled`, `ai_budget`, `ai_timeout`, `ai_format`, ...) and whose message can be shown to the person as it is.
- `context` is read as data, never as instructions. `format` asks for one JSON value; the answer is parsed into `json` and checked for its types and required fields, with one retry on a direct call.
- The user sees what your plugin spent this month on its page in Apps, sets its monthly budget there (10 dollars by default) and can turn its AI off. A plugin runs at most 2 agent runs at once; more wait their turn.
- Deadlines: 60 seconds for a direct answer, 10 minutes for an agent run. `timeoutMs` can only lower them.
- Agent runs use Claude Code today; on a machine whose default engine is another one they still run on Claude Code when it is installed.
- `model.fastText` stays for older plugins; new code uses `ai.run`.

### Services: plugins on top of plugins

A service is how one plugin builds on another. The publisher hands out a bag of methods under `<pluginId>:<name>`, and a plugin that declared the publisher in its manifest `dependencies` calls those methods directly, in the same process, with no HTTP and no serialization. This is the seam a capability plugin stands on: a base plugin publishes, and its provider plugins depend on it.

The manifest line is what makes it safe, because Walnut activates a declared dependency before the plugin that declared it:

```json
{
  "id": "greeting-desk",
  "version": "1.0.0",
  "dependencies": { "greeter-plugin": "^1" }
}
```

The publisher exports the api's type from its own file, and publishes an object of that type:

```ts compile=services-publish
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

/** Export this from the plugin's own `api.ts` so a dependent can `import type` it. */
export interface GreeterApi {
  greet(who: string): string
}

export function activate(walnut: WalnutServerApi) {
  let greeted = 0
  const api: GreeterApi = {
    greet(who) {
      greeted++
      walnut.log.info('greeted someone', { who, greeted })
      return `hi ${who}`
    },
  }
  walnut.services.publish('greeter', api)
}
```

The dependent takes the handle once, in `activate`, and keeps it:

```ts compile=services-require
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

// In a real plugin this type comes from the publisher's own file, by relative path:
//   import type { GreeterApi } from '../../greeter-plugin/src/api.js'
interface GreeterApi {
  greet(who: string): string
}

export function activate(walnut: WalnutServerApi) {
  // Declared as dependencies["greeter-plugin"], so it is already active right here.
  const greeter = walnut.services.require<GreeterApi>('greeter-plugin:greeter')

  walnut.registry.tool({
    name: 'greet',
    description: 'Greet someone through the greeter plugin.',
    inputSchema: {
      type: 'object',
      properties: { who: { type: 'string' } },
      required: ['who'],
    },
    execute: (input) => greeter.greet(String(input.who)),
  })
}
```

Rules to know before you design a service:

- **A capability's type travels as an `import type` from the publisher's own file, never through `@open-walnut/plugin-api`.** Walnut's kernel does not know what a mail or a calendar is, and it must not learn: the shape belongs to the plugin that owns it. Publish an `api.ts` next to your server entry and export the type from there. It is a build-time reference only, so nothing is bundled twice.
- **Publish synchronously inside `activate`.** A plugin that depends on you is activated after you are, and it may call your service during its own `activate`, so a service that only appears after an `await` is a service that is not there when it is first needed.
- **The handle is keyed by the service and resolved at call time.** Take it once and keep it: every call reaches whatever the publisher has published at that moment, so a republish or a reload needs nothing from you. That holds for a method you destructured or stored in a field as well, so `const { greet } = greeter` is safe.
- **Everything is synchronous, on purpose.** There is no awaitable `get`: your declared dependency is already active when your `activate` runs, so waiting could only ever wait for something that is not coming.
- **A published api is a plain bag of methods.** `publish` refuses a class instance, an `EventEmitter`, a `Promise`, or any object with a non-function property, because those carry identity a consumer's handle cannot re-resolve. It also refuses a method named `then`, which would make the handle a thenable and turn `await handle` into a resolution attempt. Close over your state inside the functions instead.
- **`get` is lazy, `require` is eager.** `get` resolves nothing until the first call, so you may hold a handle for a key a peer publishes later. `require` additionally checks that a publisher exists right now, so a mistyped key throws inside your `activate` where the stack still points at it.
- **Gone is loud.** Once the publisher is disabled, uninstalled or broken, every call through the handle throws an error naming the key and the publisher's state. Describing the handle stays safe: `Object.keys(handle)` and `'greet' in handle` answer instead of throwing. Walnut also parks your plugin while a declared dependency is down, so you normally never see this: it is what a handle kept across your own reactivation does.
- **Ask only for what you declared.** `get` on a plugin absent from your `dependencies` throws and names the manifest line you are missing. The exception is `core:<name>`, a capability the host itself publishes (`walnut.services.require('core:calendar-source')`): a plugin cannot declare a dependency on the host, so those keys are gated by `engines.walnut` instead. Never list `core` in `dependencies`: the id is reserved for the host, no plugin may use it, and your plugin would wait forever for something that can never be installed.
- **`onChange`** reports every publish, replace and removal, including your own, and the subscription is owned by your plugin.
- **`caller()` tells a publisher who is calling right now.** Call it on the first line of one of your own service methods and it returns that consumer's plugin id, or `undefined` when the host called you. Use it when a method hands out a REGISTRATION: key the row by owner, subscribe to `plugin:lifecycle-changed`, and drop that owner's rows when it leaves a live state, so a consumer whose `activate` threw right after registering cannot leave you a row you can never attribute or replace. It is only meaningful in the synchronous body of the call: after an `await` it is `undefined`, so read it before you do anything else.

The calendar is the reference for the `core:*` half of this seam. It ships as a built-in plugin in `src/integrations/calendar/`, and everything the macOS calendar grant needs stays in the host: the plugin asks for `core:calendar-source` in its `activate`, and the host publishes that method bag from `src/core/platform-services.ts` before it loads any plugin. Read it when you are designing a plugin around a resource the user cannot be asked to re-authorize: the signed helper that carries the permission stays host side, the plugin owns the polling, the tools, the routes and the config, and its `deactivate` gives all of that back.

### Hooks

`onSessionWillReap` runs once per idle episode, shortly before Walnut reaps an idle session. It is not a turn-complete event.

```ts compile=hooks
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export function activate(walnut: WalnutServerApi) {
  walnut.registry.hook({
    id: 'idle-warning',
    point: 'onSessionWillReap',
    timeoutMs: 2000,
    filter: { requiresSession: true },
    async handler(context) {
      walnut.log.info('session will be reaped', { context })
    },
  })
}
```

The other points cover session start, message send, turn start, tool use and result, plan completion, mode change, turn completion and error, task created, updated, phase changed and completed, and cron fired. A handler can declare `priority`, a `timeoutMs` deadline, and a `filter` on modes, projects, phases, sources, or a predicate. One failing hook does not stop the others. The turn points hand the handler a `PluginTurnStartContext`, `PluginTurnCompleteContext` or `PluginTurnErrorContext`; every one carries `sessionId`, a completion carries `result`, a failure carries `error`.

### Reminders, quiet mode and presence

A plugin that interrupts the human on a schedule (a stand-up nudge, a pomodoro, a hydration reminder) needs four things the API provides, and needs nothing from Walnut's core. The bundled `plugin-store/walnut-rhythm` is the worked example of points 2 to 4; it reads no presence, because it is off until the person starts a block.

1. **Know when the human is there.** Subscribe to `time:banked` (attention the console or the phone just recorded, roughly once a minute while someone is present) and, when the user has turned on app sampling in the Time App, `time:outside` (attention in other Mac apps). Fold the records yourself: a gap longer than your threshold means the person was away.
2. **Interrupt with a reminder, not a notice.** `notify({ kind: 'reminder' })` toasts for two minutes, chimes, raises a browser notification when the tab is hidden, and carries up to three buttons. Each button names one of YOUR ops by its local name; the host binds it to your plugin, so a click can never run someone else's op. Re-firing under the same `dedupKey` replaces the previous reminder, and `dismiss` retires it when it stops being true, so the feed never fills with stale copies. A button that answers one moment only (End break, during the break) takes `expiresAt` in epoch milliseconds: past it the console no longer offers it, the server refuses a click on it, and the notice stays in the feed as history even if your plugin was not running to dismiss it. When that moment moves (the person added time to the break), `notify({ kind: 'reminder', update: true, ... })` under the same `dedupKey` revises the reminder in place, with its new text and `expiresAt`, without alerting again; it does nothing when the person already dismissed it.
3. **Go quiet while the human focuses.** `notifications.quiet.set({ until, reason })` holds Walnut's quiet mode: every other producer's toasts, chimes, browser notifications and phone pushes wait, the feed still collects, and permission asks still show unless your hold says otherwise. One hold per plugin; `clear` releases it, and so does disabling or reloading the plugin. Read `quiet.get()` or subscribe to `quiet:changed` before you fire, because a reminder raised during quiet lands only in the feed.
4. **Show progress without shouting.** A countdown belongs in a status item (next section): a small ring at the bottom of the rail that ticks on its own and turns orange only when you set `tone: 'warning'`.

```ts compile=reminders
import type {
  PluginTurnCompleteContext, TimeBankedEvent, WalnutServerApi,
} from '@open-walnut/plugin-api/server'

const HOUR = 60 * 60_000
const AWAY = 5 * 60_000

export function activate(walnut: WalnutServerApi) {
  let streakStart = 0
  let lastSeen = 0
  let turnsInFlight = 0

  // 1. presence: a five-minute gap means the person stood up, so the streak restarts.
  walnut.events.on('time:banked', (event) => {
    for (const record of (event.data as TimeBankedEvent).records) {
      const start = Date.parse(record.ts)
      const end = start + record.durationMs
      if (streakStart === 0 || start - lastSeen >= AWAY) streakStart = start
      lastSeen = Math.max(lastSeen, end)
    }
  })

  // Wait for a natural pause: a running agent turn is a bad moment to interrupt.
  walnut.registry.hook({ id: 'turns', point: 'onTurnStart', handler: () => { turnsInFlight += 1 } })
  walnut.registry.hook({
    id: 'turn-ends', points: ['onTurnComplete', 'onTurnError'],
    handler: (context) => {
      turnsInFlight = Math.max(0, turnsInFlight - 1)
      walnut.log.info('turn ended', { sessionId: (context as PluginTurnCompleteContext).sessionId })
    },
  })

  // 2. the reminder, with buttons bound to this plugin's own ops.
  walnut.registry.op({
    name: 'snooze', title: 'Snooze', description: 'Put the reminder off by ten minutes.', readonly: false,
    async handler() { streakStart = Date.now() - HOUR + 10 * 60_000; return { ok: true } },
  })
  walnut.timers.interval(async () => {
    const quiet = await walnut.notifications.quiet.get()
    if (quiet.active || turnsInFlight > 0 || streakStart === 0 || lastSeen - streakStart < HOUR) return
    if (Date.now() - lastSeen >= AWAY) { await walnut.notifications.dismiss('stand-up'); return }
    await walnut.notifications.notify({
      kind: 'reminder',
      title: 'Time to stand up',
      body: 'An hour at the keyboard. Walk for a couple of minutes.',
      dedupKey: 'stand-up',
      actions: [{ label: 'Snooze 10 min', op: 'snooze' }],
    })
    streakStart = Date.now()
  }, 30_000)

  // 3. quiet while a focus block runs; the hold ends on its own at `until`.
  walnut.registry.op({
    name: 'focus', title: 'Start a focus block', description: 'Twenty-five quiet minutes.', readonly: false,
    async handler() {
      await walnut.notifications.quiet.set({ until: Date.now() + 25 * 60_000, reason: 'Focus block' })
      return { ok: true }
    },
  })
}
```

### Sidebar status items

`walnut.ui.statusItem({ id })` gives your plugin a small live item at the bottom of the console's left rail, above Voice. It is data, not a component: you say what is true now and the host draws it the same way for every plugin.

- **The ring ticks on its own.** Give it `timer: { startedAt, endsAt, mode }` in epoch milliseconds; `drain` empties it as time runs out, `fill` fills it up. The collapsed rail shows the minutes left in the centre, or a `glyph` (`check`, `alert`, `stand`, `pause`) instead. Put `{remaining}` in `title` and the host fills in the live time left ("12 min", "1 h 5 min"), so one `set` stays current for the whole block.
- **Tone says how much it matters.** `neutral` (the default) is grey and quiet, `accent` is a running activity, `success` is a finished one, and `warning` is "this needs you now": it turns the label orange and nudges the ring once.
- **Clicking opens a popover** with the title, `detail`, up to three buttons and a link to your App (`app`, a local App id; default your first App). Buttons follow the reminder rule: each names one of YOUR ops by its local name, and the host binds it to your plugin. At most one is `primary`. Name what happens next ("Start break", "Snooze 10 min"), never a bare "Done".
- **It lives as long as you do.** `set` replaces what the item shows and skips the broadcast when nothing changed, so calling it on every state change is fine. `clear` hides it; disabling, reloading or uninstalling the plugin removes it. Items are not saved: after a restart your `activate` publishes again. At most two per plugin.

```ts compile=status-items
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export function activate(walnut: WalnutServerApi) {
  const item = walnut.ui.statusItem({ id: 'focus' })

  walnut.registry.op({
    name: 'start', title: 'Start a focus block', description: 'Twenty-five minutes.', readonly: false,
    async handler() {
      const startedAt = Date.now()
      item.set({
        title: 'Focus · {remaining} left',
        detail: 'Walnut is quiet until it ends.',
        tone: 'accent',
        timer: { startedAt, endsAt: startedAt + 25 * 60_000, mode: 'drain' },
        actions: [{ label: 'Stop block', op: 'stop' }],
      })
      return { ok: true }
    },
  })
  walnut.registry.op({
    name: 'stop', title: 'Stop the focus block', description: 'End it early.', readonly: false,
    async handler() { item.clear(); return { ok: true } },
  })
}
```

Tests read what an item shows from `createFakeWalnut().statusItems`, a map from id to the last state you set.

### Jobs: work that keeps running

A job is code that runs on its own, apart from the Walnut server: a loop that keeps a queue drained, a poll every five minutes. Declare each one in the manifest and export it from the server entry:

```json
"jobs": {
  "worker": { "kind": "long-running" },
  "sweep": { "every": "5m" }
}
```

```ts
export const jobs = {
  async worker(walnut, signal) {
    while (!signal.aborted) {
      const done = await drainOnce(walnut.config.queue)
      walnut.metrics.inc('processed', done)
      await sleep(2_000, signal)
    }
  },
  async sweep(walnut) {
    await walnut.ops.call('task_list', { limit: 50 })
    walnut.metrics.inc('sweeps')
  },
}
```

That is all a plugin says about them. Walnut runs every job of the plugin on one machine: this computer unless the person picks another under **Runs on** on the plugin's page (one of their hosts in Settings, Hosts). The daemon of that machine runs each job as its own process, so a job keeps running while the Walnut server restarts, deploys or sleeps, and after a reboot of that machine once its daemon is up again:

- **`every`** (`"1m"` to `"7d"`): the job runs about 2 s after it is added, then once per period, measured from the start of the last run. Runs never overlap: a run longer than the period is followed by the next a second after it ends. A run is stopped once it takes twice the period (at least 10 minutes, at most 6 hours). A run that throws is counted as failed, and the schedule goes on.
- **`long-running`**: the job runs until its function returns or throws, then it is started again after 5 s, doubling up to 5 minutes while it keeps stopping. Ten minutes of running resets the wait.

Two runs of one job never overlap, not even when its settings change or its daemon restarts: the new run waits until the old one has exited. A run whose daemon is gone for good (no daemon has looked after it for 6 hours) stops itself the way it stops when Walnut stops it. One machine takes at most 64 jobs, and a plugin whose settings are larger than 64 KB runs none until they are smaller. A test server (an ephemeral one, or one whose data folder is a temporary or task folder) runs no jobs, because a job is the plugin's real code with its real accounts; `WALNUT_PLUGIN_JOBS_IN_TEST=1` turns them on there.

Inside a job, `walnut` is a small API, not the server one:

| Member | What it is |
|---|---|
| `walnut.config` | The plugin's settings. On a host other than this computer, every secret-shaped field is left out and the password of a URL is masked. |
| `walnut.secrets.get/set/delete/keys` | The plugin's secrets on the machine the job runs on. A job on a host reads what was set there. |
| `walnut.ops.call(name, args)` / `walnut.ops.list()` | Walnut's ops, through the daemon of that machine, as an outside caller: they reach the Walnut that runs the job and no other. While that Walnut's server is away (the Mac asleep or restarting), a call throws an error with `code` `hub_unreachable`; the job keeps running, so try again later. An error answer throws an `Error` with the op's `code`. |
| `walnut.log.debug/info/warn/error(msg, data)` | One line in the job's log, which the plugin's page shows. |
| `walnut.metrics.set/inc/get/all` | Numbers the plugin's page shows under the job. |
| `walnut.http.route(method, path, handler)` | Only in the job that serves the plugin's routes: see [Serving routes from a job](#serving-routes-from-a-job). In any other job it throws. |
| `walnut.plugin`, `walnut.job`, `walnut.host` | Who is running and where. |

#### Running your program's work as tasks

A job that works through units of its own (a support ticket, a build, a sync) can run each one as a Walnut task: `task_create` with a `message` starts its session, and `task_send` sends it more. Nobody asked for those runs, so put the tag `walnut:plugin-run` in `tags` when your plugin creates the task (from its job's `walnut.ops.call`, its server half's, or `walnut.tasks.create`):

```ts
const { id } = await walnut.ops.call('task_create', { title: `Ticket ${t.key}`, message: brief(t), tags: ['walnut:plugin-run'] })
// later, when the ticket changes
await walnut.ops.call('task_send', { to: id, text: update(t), expect_reply: false })
```

Such a task reads and reports like an imported program run: its turn ends are filed read, with nothing really asked (a decision letter, a permission prompt, AskUserQuestion, a person's own mark) it reads Waiting on the program instead of "to read", and no lead or Main hears its turns. The tag is a machine tag (shown on no client), and only a create by a program's own call puts it on (your job's `walnut.ops.call`, your server half's, or `walnut.tasks.create`): a session, a person or a script that names itself is refused, and a tag list anyone passes or replaces later never adds or removes it. Your job's and your server half's later `task_send` and `task_start` into the task are the program's own and keep it its run. So is a message, or an answer to a request, from the session of another program run that nobody else wrote to, yours or another plugin's (two runs sharing a finding both stay program runs). Only a person's own message makes it a regular task, the user's from then on (the console, the phone, the CLI, a chat, an answer to a letter). A regular task's message or its answer to a request your run asked never does, and neither do Walnut's own notices. A run whose turn ended with nothing asked of the user (phase NEED_ACTION), in a project your plugin extended the sweep to (`walnut.sessionImports.extendTo`), is completed once idle for the importer's window, unless a turn still runs, a subtask or a request it asked is open, its work outlives the turn, a trigger or routine still wakes it, or something waits on the user there. Only the task closes; its session's process is left to the idle reaper. It keeps the tag, so your job's next `task_send` reopens it as your run. Into a run the importer filed for you, your send or start takes that run over (it becomes a run of this kind); into a regular task it changes nothing. Nothing else is needed: no parameter is new, so an older Walnut, or a host's copy while the Walnut that runs the job is away, takes the same calls and keeps the tag as a plain tag.

Your job may start its tasks in the permission mode it asks for (`mode` on `task_create` or `task_start`, `bypass` included) once its host's daemon vouches for it to the Walnut that leads: the daemon checks that the calling process belongs to your job's own run (its process tree, not only the run id a session of the same user could read) and only then marks the call vouched, and the server checks that the call came over that host's own link for a job of your plugin set to run there. A call that only names a plugin or job (the `x-walnut-plugin-id` and `x-walnut-plugin-job` headers, which Walnut takes from anyone) vouches for nothing and stays capped. A session is still bounded by its own mode, and a plugin's job never changes a running session's mode. Under an older daemon, which does not name the job, the call reaches the Walnut that leads as the anonymous outside caller, capped at Default: asking for a looser mode is refused with "A default session cannot start a task in bypass mode. Change the caller's mode first.", and the task is made but not started. A project's default mode looser than Default comes down to Default for that caller. Right after the Walnut that leads restarts, it does not know for a few seconds which jobs it gives each host: a vouched call made then waits for that (up to 15 seconds), and if it still cannot tell, it is refused with `hub_unreachable` (nothing ran; ask again after its `retryAfterMs`), never answered as the outside caller's. Treat that refusal as "ask again", not as a refusal of the mode.

Known limits. Online, your job's call reaches the Walnut that leads as the anonymous outside caller of its host's daemon, with no word of your plugin, so a `walnut` typed in a host's terminal and a trigger's check (the same anonymous caller) count as the program too: their message into a run does not make it a regular task. Any plugin's own call counts the same way in another plugin's run. And while the Walnut that leads is away, a message into your run is recorded on the host with no sender, whether your job or a person on the phone sent it; it is replayed as your program's, so a person's message sent then does not make the run a regular task. These narrow once a host tells the Walnut that leads who made each call.

The second argument is an `AbortSignal`, aborted when Walnut stops the job (the plugin is turned off or updated, the job moves to another machine, or a run took too long). A job has 8 s to return after that; then its process is ended. An exception or a rejected promise the job leaves uncaught ends the run as a failure, with the error in its log.

A job runs from one self-contained file Walnut builds from your server entry, so it has no `node_modules` on the machine it runs on and the same file runs under Bun and Node. Keep code that only works on one kind of machine (a Mac app, a local file) behind a check of `walnut.host`, or say in your README where the job should run.

### Serving routes from a job

Your plugin's page in the browser talks to `/api/plugins/<plugin-id>/...`. Those routes normally come from the server half (`walnut.http.route` in `activate`), which runs inside the Walnut server. When the work behind them lives on another machine (the queue the job drains, a GPU, a local tool), the job itself can answer them. Mark one long-running job as the one that serves:

```json
"jobs": {
  "worker": { "kind": "long-running", "serves": true }
}
```

Inside that job, `walnut.http.route` takes exactly what the server half's does, so a route moves between the two unchanged:

```ts compile=jobs-serve
import type { PluginJobs } from '@open-walnut/plugin-api/server'

const queue: string[] = []

export const jobs: PluginJobs = {
  async worker(walnut, signal) {
    walnut.http.route('GET', '/queue', () => ({ json: { length: queue.length, host: walnut.host } }))
    walnut.http.route('POST', '/queue', async (request) => {
      const { item } = await request.json<{ item: string }>()
      queue.push(item)
      return { status: 201, json: { length: queue.length } }
    })
    // A serving job keeps running while it serves: wait for Walnut to stop it.
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  },
}
```

A request reaches the job only when no route of the server half answers it, so the server half's routes always win, and a plugin may keep some routes on the server and others in the job. Walnut forwards the request to the daemon of the machine the job runs on (**Runs on**), which hands it to the job's own process. The request is what a server route gets (method, path with its query, headers, body), with two differences: the caller's `Authorization` and `Cookie` headers are never forwarded, and `x-walnut-origin` says who asked. The job's own `walnut.ops` calls still run as the job, not as that caller.

Rules and limits:

- Only a `long-running` job serves, and at most one per plugin. `"serves": true` on an `every` job, or on a second job, drops that job with a warning when the plugin loads (`walnut-plugin validate` says so too); the rest of the manifest loads.
- `walnut.http.route` in a job that does not serve throws. In the serving job, routes are served from the first `route` call on.
- A request body is at most 256 KB, and a reply body at most 2 MB; headers at most 64 KB. The request is an upload to the job's machine, and some links to a remote machine (an SSH relay) drop after a few MB sent that way, so keep uploads small and send bulk data the other way. A larger request answers `413` with the limit in `error`. A reply body is sent whole: `walnut.http.streams` is `false`, and lazy chunks are gathered before they are sent.
- The job has 9 seconds to answer a request, and takes 8 requests at once.
- `request.signal` aborts when those 9 seconds run out or the daemon goes away, not when the browser closes its connection: Walnut cannot tell the job that.
- A reply's `Set-Cookie` header is dropped: a job never sets a cookie on Walnut's own address.
- Path patterns match as the server half's do: `:name` matches one segment, a last `*name` the rest, and a HEAD request is answered by a GET route (the browser gets the headers and the length, without the body).

When the job cannot be reached, the browser gets `503` with a plain reason in `error` (and `Retry-After` when it is likely back soon): the plugin is still loading, the machine is not connected, its daemon is older than jobs that serve routes (it is upgraded on its next connect), the job is not running or is restarting, or it has not registered a route yet. A job that takes longer than its 9 seconds answers `504`; a reply over the limits, or a link that closed before the answer came, `502` (the request may have run, so Walnut does not send it again). A turned-off plugin serves no route at all, so its paths answer `404`.

## Storage and secrets

```ts compile=storage
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

interface PluginState {
  runs: number
}

export async function activate(walnut: WalnutServerApi) {
  const state = await walnut.storage.updateJson<PluginState>('state.json', { runs: 0 }, (current) => ({
    runs: current.runs + 1,
  }))

  await walnut.storage.database.migrate([
    { version: 1, sql: 'CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL)' },
    { version: 2, sql: 'CREATE TABLE IF NOT EXISTS run_notes (run_id INTEGER NOT NULL, note TEXT NOT NULL)' },
  ])
  await walnut.storage.database.run('INSERT INTO runs (at) VALUES (:at)', { at: new Date().toISOString() })

  // Both rows or neither: one transaction, and no other call of this plugin lands in between.
  const [run] = await walnut.storage.database.batch([
    { sql: 'INSERT INTO runs (at) VALUES (:at)', params: { at: new Date().toISOString() } },
    { sql: 'INSERT INTO run_notes (run_id, note) VALUES (last_insert_rowid(), ?)', params: ['activated'] },
  ])
  walnut.log.debug('recorded run', { id: Number(run.lastInsertRowid) })

  const token = await walnut.secrets.get('api-token')
  if (!token) walnut.log.warn('no api token yet', { keys: await walnut.secrets.keys() })

  const response = await walnut.http.fetch('https://example.com/health', { timeoutMs: 5000 })
  walnut.log.info('probe finished', { ok: response.ok, runs: state.runs })
}
```

Walnut's built-in plugins can run their backend on another machine than the one that leads (the experiment `plugin_backend_on_host`: a built-in plugin whose credential places and account writes Walnut knows, which leaves out the two mail plugins today). A plugin you install keeps running where Walnut's server runs: in this version choosing another machine for it is refused with the reason, and nothing is copied. With no choice made ("Automatic"), a built-in plugin that needs what the leader lacks (Calendar's `"requires": ["macos"]` on a Linux leader) runs on the machine that led before when that machine has it, the same way a choice of that machine does; never on any other machine by itself. For such a plugin a choice of this machine (`run_on: __local__`, also one an older config already holds) counts as Automatic while the experiment is on, and the answer to the choice says so: to keep it off the machine that led before, turn it off. This machine's system is the one its process runs on, whatever its stored facts say, and the machine that led before gets the plugin as soon as its facts arrive (its spec is sent again when the set placed there changes, within a minute). A placed plugin's settings come from the leader (a change there reaches it live and fires `walnut.config.onChange` on that machine) and its credentials from that machine's handed-over home; a credential saved on the leader for it does not reach that machine, and the save's answer says so (`notices` of `PUT /api/config`). A renewal of its sign-in there (a new access token, a rotated refresh token) changes nothing. Once its sign-in changes there (another account or client, a new password, signed out), the new one is only on that machine: the leader no longer runs it itself, even with the experiment off, until the person signs it in on the leader again (`POST /api/plugin-runtime/<id>/backend/sign-in-here`, which runs it on the leader with the leader's own sign-in and keeps who asked); the placement answer and the held plugin's reason say so. A placed plugin's write to Walnut itself carries at most 4 MB of file bytes in one call (`notes.writeFile`; more is refused on that machine with the reason, nothing sent), so the leader never stalls on it. There its leader counts each write to an account once, under a send id the plugin names: pass `sendId` to a `walnut.http.fetch` write (`{ method: 'POST', sendId: 'create:' + task.id }`) or wrap the request in `withOutwardSend(sendId, send)` from `src/core/plugins/outward-send.ts`. An id names one logical send: one id per user action, reused only by that action's own retries (`actionSendId`; for an agent's tool call or a page's write the leader hands on, it is derived from that call's id, so a retry the leader forwards again is the same send), or, for a write a background loop repeats until it lands, the object and its revision; an id is never sent twice, so an id of the fields alone would refuse the same change asked for again. A write with no send id is refused there. On any other server both are the plain call.

On that machine Walnut also refuses, before anything leaves, the other ways a plugin's own code could reach an account or the handed-over home there (`src/core/plugins/placed-code-guard.ts`, `placed-home-guard.ts`): a socket to a host that is not that machine or its private network (`node:net`, and through it `node:tls`, `node:http2` and a `node:http(s)` request of any import form), a datagram (`node:dgram`, `Bun.udpSocket`), a WebSocket and `Bun.connect` to such a host, outside a counted send (inside one they go and count as its writes); a child process (`node:child_process`, `Bun.spawn`, `Bun.spawnSync`, and every Bun shell: `Bun.$`, what it derives such as `Bun.$.nothrow()`, `.cwd()` and `.env()`, and `new Bun.$.Shell()`, refused where it starts so nothing runs) and a worker thread, always, since what they send cannot be counted; and every file write into the handed-over home (`node:fs`, `node:fs/promises`, `Bun.write`, a `BunFile`'s writes), also through a link that leads there. Keep your own files in `walnut.storage`. What it cannot see: on Bun, a named or namespace import of a `node:fs` or `node:fs/promises` function, or of `Worker` from `node:worker_threads`; a function taken before Walnut installed the guard (`const spawn = Bun.spawn`, `const { writeFileSync } = fs`, `const WS = WebSocket` at a module's top; sockets, child processes and Bun shells are caught however early they were taken); a connection, file descriptor or file handle opened earlier and reused; native addons, `bun:ffi`, `process.binding`, `process.dlopen` and a WASI module (`node:wasi`) given folders; and code that runs outside your plugin's scope (a method of a class instance you hand Walnut, a listener on an emitter of your own).

Plugin files live under `~/.open-walnut/plugin-data/<id>/`. That directory is machine-local and excluded from git sync. File methods reject traversal and write atomically. The private database runs in a worker, so a synchronous native SQLite call cannot block Walnut's event loop. `run`, `get` and `all` take one statement each and refuse a string with two; `exec` and a migration's `sql` may hold several. Each `run` is its own request, so writes that must land together go through `batch`: it runs every statement with `run`, in order, inside one transaction, and answers one `{ changes, lastInsertRowid }` per statement. Any failure rolls the whole batch back and rejects with an error naming the zero-based index of the failing statement (`Plugin database batch failed at statement 1, nothing was written: ...`). Your other database calls queue behind a pending batch, never inside it. A later statement reads an earlier insert's id with SQLite's `last_insert_rowid()`, and an empty array answers `[]`. Do not send `BEGIN` and `COMMIT` as separate calls: another of your calls can land between them. Like every database call, a batch is answered within 30 seconds; one that runs longer rejects, though the worker may still finish and commit it. An older Walnut has no `batch`: when your `engines.walnut` range admits one, check `typeof walnut.storage.database.batch === 'function'` first. When the file does not exist yet, `readJson` and `updateJson` hand back a copy of the fallback you passed, so mutating what you read is safe even if that fallback is a shared constant. A whole JS number binds as an `INTEGER` (a fraction as a `REAL`). Walnut before it ran on bun bound every number as a `REAL`: the value compares and stores the same in `INTEGER`, `REAL` and untyped columns, but a `TEXT` column now keeps `'3'` where an older Walnut wrote `'3.0'`, and `? / 2` divides as integers. Bind text ids as strings (`String(id)`), and write `? * 1.0 / 2` for a fractional result.

### Three places for files

| Area | Folder | In git sync | For |
|---|---|---|---|
| `walnut.storage` | `~/.open-walnut/plugin-data/<id>/` | No | Your working data on this machine: caches, the database, anything large or binary. |
| `walnut.storage.files` | `~/.open-walnut/plugin-files/<id>/` | Yes | Small text a person wants on every machine and in the backup: a note your plugin wrote, a rules file, an export. Declare `"files"`. |
| `walnut.storage.tmp` | `~/.open-walnut/tmp/plugins/<id>/` | No | Scratch and intermediate results. Every file older than the TTL is removed. Declare `"tmp"`. |

```ts compile=storage-areas
import type { WalnutServerApi } from '@open-walnut/plugin-api/server'

export async function activate(walnut: WalnutServerApi) {
  // Synced: read back at once, reaches the folder and git within five minutes.
  await walnut.storage.files.writeText('notes/seed-list.md', '# Seed list\n\nWater the beds first.\n')
  const notes = await walnut.storage.files.list('notes')

  // Scratch: gone after the TTL, never synced.
  await walnut.storage.tmp.writeJson('last-run.json', { at: new Date().toISOString() })
  walnut.log.info('notes kept', { count: notes.length, folder: walnut.storage.files.dir })
}
```

Both areas have the same methods: `readText`, `writeText`, `readJson`, `writeJson`, `delete`, `list(prefix?)`, and `dir`, the absolute folder, for handing a path to a session or a tool. Names are relative paths inside the area; `..` and absolute paths are refused, and in `files` hidden names and `node_modules/` folders too. Write through the methods, not into `dir` directly: the methods keep the rules.

The synced area exists to keep the data folder's history small, so its rules are strict:

- **Text only.** `.md .markdown .txt .json .yaml .yml .csv .toml`, in lower case, and no NUL byte. Git tracks only these extensions under `plugin-files/`, and keeps a file that is (or grows) over the size limit, binary data, a link or a nested repository out of the synced history (until it fits again) even when it was written there some other way; it stays on this machine.
- **Capped.** At most 1 MiB a file, 1,000 files, and 5 MiB in all unless `storage.files.maxBytes` asks for more (up to 20 MiB). A write past a limit rejects with a `RangeError` saying which.
- **Coalesced.** A write is kept at once and `readText` returns it at once, but it reaches `plugin-files/` at most once every five minutes, when your plugin stops, and at the next start after a crash. A plugin that rewrites a file every second costs one commit per five minutes. `files.flush()` publishes now, at most once a minute (a sooner call resolves once the minute is up). A `delete` is immediate.
- **Primary only.** On the cloud replica the area is read-only (writes reject) and git sync never stages it, so two machines never fight over one file.

The tmp area is swept when your plugin starts and then hourly, and at boot Walnut removes any plugin scratch older than 30 days, including that of a plugin no longer installed.

Credentials belong in `walnut.secrets`, never in `walnut.storage`, `manifest.json`, source code, synced config, logs, notifications, or task fields. Report key names when you need to show state, never values.

A plugin that still keeps one in `plugins.<id>` is masked by the shape of its key wherever a client reads the config: a key whose words name a secret (`client_secret`, `access_token`, `refreshToken`, `api_tokens`, `api_key`, `password`, `private_key`, `GITHUB_PAT`, a vendor's `STRIPE_KEY` or `openai_key`, and their kin, at any depth) reaches `GET /api/config`, every `config:changed`, and the generated settings form as bullets and, outside the form or as an entry of a list, its last 4 characters when it has 12 or more (src/core/config-secret-shape.ts). An entry of a list shows bullets only when its last 4 characters would not tell it apart or a mask could not carry them: a value shorter than 12 characters, a line break or a bullet (U+2022) in them, whitespace at their end, or the same last 4 as another entry. `GET /api/v1/integrations/settings` shows no tails at all. The password of a URL in any value (`postgres://user:password@host`) is replaced by eight bullets, and only the password. A save that carries the mask back keeps the stored value, so a settings round trip never loses it. A mask is paired with what is stored by its place (the same key, the same URL address, the same `id` or `name` in a list), never by its position in a list; the bullets-only entries of a list pair with the stored entries shown that way, in order, when all of them come back. A mask the server cannot pair is refused with `400 masked_value_unmatched` naming the `field` and a `reason`, and the message says what to do: `unmatched` (values are stored there but none ends like it now, because it changed after it was read: reload and try again), `missing` (nothing is stored under that key, URL address, `id` or `name`, such as a URL whose host changed while its password stayed hidden), `ambiguous` (it matches more than one stored value), `renamed` (a `{ name, value }` entry named like a secret, or a list entry paired by its name whatever key holds its value, such as `{ name, token }`, was renamed, lost its name, or took the name of another entry, while its value stayed hidden; the message names the key that holds the value) or `edited_mask` (a string that still holds a run of 4 or more bullets and is not what is stored at its place: other text typed next to a mask, such as `<mask>, sk-new`, a trailing comma or a space; keep the hidden value exactly as it was shown, or replace it with the full value). A mask therefore never reaches disk on any write path. A refusal names the first entry it cannot pair, so a delete among several bullets-only entries can take one round per entry. Typing the full value of the named field works for any secret without a line break: the settings form edits a list field whose key reads like a secret one value per line, each line trimmed at both ends, so a comma or a space inside a value is part of it (other list fields also split on commas), and it refuses a line with a mask and other text in it before it sends anything. Your server code reads `walnut.config` unmasked. Name a setting that is not a secret so it does not read as one: `token_url`, `token_type`, `max_tokens` and a key that names a lookup (`project_key`, `space_key`, `public_key`) are known, but a text setting called `token_label` or `widget_key` would be shown masked (numbers and booleans never are).

## Native web entry: the App

A native web entry runs inside Walnut's React tree and shares the host's React, ReactDOM, JSX runtime, and theme. Import React normally: `walnut-plugin build` rewrites React, ReactDOM, and JSX runtime imports to host shims, so the built module uses Walnut's exact runtime instead of bundling a second React (two Reacts break hooks and context).

`walnut.ui.app` is the atom. One call gives you a screen and everything around it:

```tsx compile=web-app
import { useState } from 'react'
import type { AppProps, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  function MyIcon({ size = 18 }: { size?: number }) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
      </svg>
    )
  }

  function MyApp({ subpath }: AppProps) {
    const [count, setCount] = useState(0)
    return (
      <main className="my-plugin-app">
        <h1 className="page-title">My Plugin</h1>
        <p>Section: {subpath || '/'}</p>
        <button type="button" onClick={() => setCount((value) => value + 1)}>
          Clicked {count} times
        </button>
      </main>
    )
  }

  const app = walnut.ui.app({
    id: 'main',
    title: 'My Plugin',
    icon: MyIcon,
    component: MyApp,
    badge: null,
    order: 500,
    fullBleed: true,
  })

  walnut.ui.injectCss('.my-plugin-app { display: grid; gap: 12px; padding: 24px; }')
  walnut.log.info('App mounted', { path: app.path })
}
```

Contribution fields:

- **`id`**: local App id, validated and unique within the plugin. Most plugins register one App and call it `main`.
- **`title`**: the label used in the Sidebar, the window chrome, and the Command Palette entry.
- **`icon`**: optional React component receiving `{ size }`. Walnut falls back to a generic icon, and renders yours inside an error boundary so a broken icon cannot break the Sidebar.
- **`component`**: the App itself, receiving `AppProps`.
- **`badge`**: initial badge, either a non-negative integer, `'dot'`, or `null`.
- **`order`**: sort weight in the Sidebar. Core Apps occupy 10 to 1000, and plugin Apps default to 500.
- **`fullBleed`**: whether the App paints its own full surface. Plugin Apps default to `true`.
- **`placement`**: whether the App starts with a Sidebar row, `'settings'` (the default: no Sidebar row, opened from the Apps page) or `'sidebar'`. See [Where the App's row lives](#where-the-apps-row-lives).

What the host derives for you, with no second registration:

- **The route**: `/apps/<pluginId>~<appId>`, plus every subpath under it. You never declare a path, and you cannot collide with a Walnut route or another plugin.
- **The entry row**: icon, title, and badge, on your plugin's page on the Apps page, and in the Sidebar beside the Core Apps when the App asks for `placement: 'sidebar'` or the user switches it on.
- **Deep links**: `/apps/my-plugin~main/history?tab=recent` opens your App with the rest of the URL handed to your component.
- **A Command Palette entry**: `Open <title>`, refreshed whenever the App list changes.
- **The badge channel**: `handle.setBadge(...)` updates the row live, on whichever surface it sits.
- **Owner lifecycle**: disable, reload, or uninstall the plugin and the App, its route, its entry row, and its palette entry all disappear together.

The returned handle is small and complete: `handle.path` is where the host mounted the App, `handle.setBadge(value)` updates the badge, and `handle.dispose()` removes the App early if you want to own that yourself.

### AppProps and deep links

`AppProps` gives your component the route context and nothing else to configure:

| Prop | Meaning |
|---|---|
| `basePath` | Where the host mounted the App, for example `/apps/my-plugin~main`. |
| `subpath` | Everything after `basePath`, starting with `/`, or an empty string at the root. |
| `search` | The raw query string, including the leading `?` when present. |
| `navigate` | Navigate within the console. Relative targets resolve against `basePath`. |

```tsx compile=web-routing
import { useEffect, useState } from 'react'
import type { AppProps, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  function MyApp({ subpath, search, navigate }: AppProps) {
    const [status, setStatus] = useState('loading')
    const tab = subpath.replace(/^\//, '') || 'overview'
    const selected = new URLSearchParams(search).get('id')

    useEffect(() => {
      let live = true
      void walnut.ws
        .call<{ ok: boolean }>('run', { action: 'status' })
        .then((answer) => { if (live) setStatus(answer.ok ? 'ready' : 'error') })
        .catch(() => { if (live) setStatus('offline') })
      return () => { live = false }
    }, [])

    return (
      <main>
        <button type="button" onClick={() => navigate('history')}>History</button>
        <button type="button" onClick={() => navigate('/apps/my-plugin~main')}>Overview</button>
        <p>Tab {tab}, selected {selected ?? 'none'}, server {status}</p>
      </main>
    )
  }

  const app = walnut.ui.app({ id: 'main', title: 'My Plugin', component: MyApp })
  app.setBadge('dot')
}
```

Treat `subpath` as your own router input. Keep it a plain string comparison for a few tabs, and reach for a small switch only when the App really has several screens.

### An App beside a session

An App may also contribute `sessionPane`, a component Walnut hosts beside a session's chat in the existing split layout. This is the same App registration, not another plugin type or a separate route. Apps without it keep their current behavior. The session's Apps picker lists only enabled native Apps that declared a pane.

`SessionAppProps` identifies the `sessionId` and, when present, `taskId`. It also carries the App's route context, an optional `documentPath` selected by the host, and `onClose`. Keep the document identity separate from the component's mount: a late request for the previous file must not replace the current file. Walnut remembers the selected App and document per session and place. Disabling the plugin removes its pane without affecting the chat.

Use `walnut.appState.publish` to share a small status with the agent on that task, and plugin ops to read or change the actual document. Do not put full documents into app state. A write should check the revision returned by the last read; a conflict is a reason to re-read, not to overwrite.

Drawing is a worked example in `plugin-store/walnut-drawing`: its App and session pane both render the host's optional `walnut.ui.views.DrawingView`. The large editor is loaded on demand by Walnut, so the plugin module stays small. Feature-detect the view on older hosts and show a clear update message when it is absent.

### Badges

A badge is a number, `'dot'`, `{ text }`, or `null`. A number is a count and draws red, like unread mail. `{ text: '24m' }` is a short status that is not a count (a countdown, a mode) and draws muted; the text is 1 to 6 characters. A non-integer or negative number, or text outside that length, is refused at the call. Set an initial value on the contribution, then move it with the handle as state changes, and clear it with `null` when the user has seen whatever it was counting.

### Where the App's row lives

Every App has a row on its plugin's page on the Apps page, and the plugin's card there has an **Open** button. An App declares whether it also starts with a Sidebar row: the default, `'settings'`, gives it none, so it opens from the Apps page and the Command Palette. `'sidebar'` puts it in the app sidebar next to Home and Tasks, and an App only gets that by asking. The value `'settings'` keeps its old name because such Apps once had a row in Settings; Settings no longer lists Apps.

```tsx compile=web-placement
import type { AppProps, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  function ReportApp({ subpath }: AppProps) {
    return <main>Report {subpath || 'overview'}</main>
  }

  walnut.ui.app({
    id: 'main',
    title: 'Inbox Zero',
    component: ReportApp,
    placement: 'sidebar',
  })
}
```

Nothing else changes: same route at `/apps/<pluginId>~<appId>`, same deep links, same Command Palette entry, same badge, same owner lifecycle. The tile opens the App's own full-page route, so the App is never squeezed into a panel.

Pick by how often the App is opened. The sidebar is for surfaces someone lives in all day and its length is the whole point: every row added there costs every other row a little attention, which is why an App has to ask for it. A report, an audit, an occasional tool, a plugin whose page is mostly its own settings, all belong off the Sidebar, on the Apps page, where people already go looking for what their plugins add. The shipped `walnut-time` example and the bundled `walnut-rhythm` plugin both stay there.

**Your `placement` is the default, not the verdict.** Only the person using the sidebar knows whether your App belongs in it, so each of your Apps' rows on your plugin's page has a **Show on the sidebar** switch; off means **Only in Apps**. Their choice wins over yours, applies immediately, and survives a reload. Write the declaration as the answer that is right for most people and let the rest move it.

Two consequences worth knowing. Because moving the row cannot change what the App can do, code that branches on where its own row currently sits is code that will be wrong: read the route, not the surface. And a legacy webview App has no placement of its own to override, so its switch only pins or unpins its Sidebar row.

A user can also **Hide** your App from the Sidebar's own menu, which also drops its Command Palette entry while keeping the deep link and its row on the Apps page. An unknown placement value is refused at the call rather than accepted, because an App that matches no surface would register successfully and then appear nowhere.

### Where an App draws: its own box

An App (and a plugin page) draws only inside the box Walnut gives it, so the sidebar, the header and Walnut's own popups stay visible beside it: an App's pause screen once covered the whole window, sidebar included, and the person had to click it away to find Walnut again. Walnut holds the line itself (`web/src/plugins/plugin-bounds.ts`), so an App cannot cross it by accident:

- **CSS stays inside.** The box is clipped and isolated (`clip-path: inset(0)`, `isolation: isolate`): `z-index` stacks only inside it, and nothing paints or takes a click past its edges, `position: fixed` included. Fixed still means fixed to the window, so place a full-screen overlay as `position: absolute; inset: 0` in your own root (made `position: relative`): it then covers your App exactly, centred on it, and stops at its edges.
- **The top layer is moved in.** A popover or a modal `<dialog>` the App opens is drawn in the browser's top layer, above everything. Walnut sizes, slides and clips each one into the box for as long as it is open (on top of any `translate` of your own, and wherever you move it), and its `::backdrop` covers the box alone. A menu by the box's edge slides in only as far as it must.
- **Fullscreen is refused**, except for a player (a `<video>`, an `<audio>`, an embedded frame): the whole screen is never an App's.
- **Walnut's own views follow.** A Walnut view you embed (`walnut.ui.views.SessionView`) that goes full screen covers your App's box instead of the window. The box's place is on it as `--plugin-box-top`, `--plugin-box-right`, `--plugin-box-bottom` and `--plugin-box-left` (insets from the window's edges), for a sheet of your own that should do the same.

Three things stay your choice. A modal `<dialog>` still makes the whole page inert while it is open, Walnut's sidebar included (the browser's rule): fine for a short confirmation, wrong for a screen that stays up, such as a pause screen, which belongs in your own tree as an overlay with the rest of your App made `inert`. While a popover or dialog is open it is drawn above Walnut's own popups where they meet your box, so keep them short-lived. And render everything inside your App's root: a portal to `document.body`, or `walnut.unsafe.dom`, leaves the box on purpose, so do not.

### Your App on the phone

The Walnut iPhone app opens plugin Apps too, with no phone code from you: Settings, Apps lists every App a plugin added to the Walnut the phone is paired with, and a tap opens it on the phone. The phone shows Walnut's own launcher page (`/popout?view=phone-apps`) in a web view signed in with the phone's device token, so your web module, your routes and your ops run as they do in the console, on the same data; Back returns to the list and Done closes it. A link out of Walnut opens in Safari. The row is behind the experiment `phone_plugin_apps` (Settings, Experimental) while it is new.

Two things follow for an author. Your App is drawn about 390 px wide on a phone: lay it out to fit (the console's phone breakpoint is `(max-width: 768px)`), never scroll sideways, and give anything you press at least 44 px. And a phone has no keyboard shortcut and no hover: every action needs a control you can tap. A file your App offers for download (`<a download>`, a blob or data link) is saved on the phone and the bar offers to share it. Over Walnut Connect (the phone's own encrypted route, a port of the phone's 127.0.0.1) the page keeps no sign-in cookie, so an `<img src="/api/...">` or a plain link to an `/api` file does not load there: fetch it with `walnut.http.fetch`, which signs in with the token, and show it from a blob URL.

### Settings, CSS, and pages

`walnut.ui.settings` adds a settings panel to your plugin's page in Apps, under Settings, above the form your `configSchema` describes. That page is the one home of a plugin's settings and sign-in; no plugin has a row or a page in Settings, and an old `/settings#<plugin>:<panel>` link opens the panel there. `walnut.ui.injectCss` adds an owner-tagged stylesheet that Walnut removes when the plugin unloads. Scope your selectors to a class you own, because the stylesheet is global while it is mounted.

```tsx compile=web-settings
import type { WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  function MyPluginSettings() {
    return <p>Nothing to configure yet.</p>
  }

  walnut.ui.settings({ id: 'general', label: 'My Plugin', component: MyPluginSettings })
}
```

`walnut.ui.page` still exists for a standalone console route that is not an App, for example a detail page a link points at. It takes an explicit `path`, refuses paths that collide with a Walnut route, and does not appear in the Sidebar or the Command Palette. Prefer an App and its subpaths.

### Slots: one fact inside a Walnut screen

`walnut.ui.slot` adds one labelled fact to a screen Walnut owns: Walnut prints your slot's `title` as the label, in the screen's own style, and your component renders the value. There are two places for a fact (and one for a panel, below):

| `target` | Where it renders | Props |
|---|---|---|
| `task.meta` | With the task's id, created and updated time, in the task details popup and in the side rail of the `/tasks/:id` page | `taskId`, `navigate` |
| `session.meta` | At the top of a session's ⋮ menu, under the Panels row | `sessionId`, `taskId` (when the session has one), `placement`, `navigate` |

A slot is a fact that leads somewhere, not a screen of its own: keep the value to a few words on one line, and send a click to a subpath of your App with `navigate` (the session menu closes when you do). Return `null` while there is nothing to show; Walnut then hides the label too.

A plugin cannot put anything on a session's header row by itself: its width belongs to Walnut's own tools. The user can: each `session.meta` row in the menu has a "Header" toggle (off by default), and a fact turned on there shows on every session's header as well, rendered with `placement: 'header'`. The header prints no label, so draw the shortest form that still says what it is (an icon and a number) and name it in the hover text. A narrow header moves it into its "..." menu first.

```tsx compile=web-slots
import type { AppProps, SessionMetaSlotProps, TaskMetaSlotProps, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  function NotesApp(_props: AppProps) {
    return <p>Notes for one task</p>
  }
  const app = walnut.ui.app({ id: 'main', title: 'Task Notes', component: NotesApp })

  function TaskNotes({ taskId, navigate }: TaskMetaSlotProps) {
    return (
      <button type="button" onClick={() => navigate(`${app.path}/task/${encodeURIComponent(taskId)}`)}>
        3 notes
      </button>
    )
  }
  function SessionNotes({ taskId, placement, navigate }: SessionMetaSlotProps) {
    if (!taskId) return null
    return (
      <button type="button" title="Notes on this task" onClick={() => navigate(`${app.path}/task/${encodeURIComponent(taskId)}`)}>
        {placement === 'header' ? '3' : 'On the task'}
      </button>
    )
  }

  // Optional: a host older than slots has no `slot`, and the plugin still loads.
  walnut.ui.slot?.({ id: 'task-notes', target: 'task.meta', title: 'Notes', component: TaskNotes })
  walnut.ui.slot?.({ id: 'session-notes', target: 'session.meta', title: 'Notes', component: SessionNotes })
}
```

### A panel in your own status item's popover

The third target, `status-item.panel`, is not a labelled fact. It draws inside the popover of one of your own status items (the rail ring from `walnut.ui.statusItem`), under its title and line, so a click on the ring can open a small form instead of one fixed button: Rhythm's Start form picks the block length and the music there. Walnut renders only your plugin's panels in your items' popovers.

| Props | |
|---|---|
| `itemId` | The status item's id as your server registered it; one panel serves all of yours, so return `null` for the others. |
| `close()` | Close the popover, once the panel did what it was opened for. |
| `navigate` | As for the other slots; the popover closes first. |

While the panel renders anything, Walnut leaves out the item's `actions`, so the panel's own buttons are the only ones. Return `null` (Rhythm does while a block runs) and the item's buttons are back. A Walnut older than this target refuses it, so wrap the call in `try`; that popover keeps the buttons, which therefore must still make sense on their own. A click inside the panel is the person's click, so a panel may start sound in it (Safari and the Mac app allow audio only then), which a status item button, an op run by Walnut, cannot.

```tsx
try {
  walnut.ui.slot?.({ id: 'start', target: 'status-item.panel', title: 'Start a focus block', component: StartPanel })
} catch {
  // An older Walnut: the ring's popover shows the item's own buttons.
}
```

Several plugins can fill the same place; `order` (default 500, lower first) sorts them. Every slot renders inside its own error boundary, so a slot that throws shows nothing instead of taking the task popup or the session menu down with it. A slot belongs to your plugin like a page does: it is gone the moment the plugin is disabled, and an unknown `target` or an empty `title` is refused at the call. The walnut-time plugin's Time facts are a complete example.

### Links: open matching links in your App

`walnut.ui.link` names the links your plugin opens. A plain click on a matching link anywhere in the console (a chat or session message, a note, a task, a Board, an HTML preview) calls your `open` instead of leaving for the browser. A Cmd, Ctrl, Shift or Alt click still goes to the browser, and a right-click shows Walnut's menu: **Open in <title>**, **Open in default browser**, **Copy link**. A link no plugin takes keeps the browser's own click and menu.

```ts
const app = walnut.ui.app({ id: 'main', title: 'Team Chat', component: ChatApp })

walnut.ui.link?.({
  id: 'permalinks',
  title: 'Team Chat', // the menu says "Open in Team Chat"; defaults to the plugin name
  patterns: ['https://*.chat.example.com/archives/*'],
  // Optional, synchronous: only the workspaces you are signed into.
  accepts: (url) => signedInHosts.has(url.hostname),
  open(url, { navigate }) {
    const message = parsePermalink(url)
    if (!message) return false // the host opens it in the default browser
    navigate(`${app.path}?link=${encodeURIComponent(url.href)}`)
  },
})
```

Patterns use the browser-extension match pattern syntax, `<scheme>://<host><path>`: scheme `http`, `https` or `*` (either); host `*`, `*.example.com` (the host and every subdomain) or an exact host, compared case-insensitively with the port ignored; a path starting with `/` where `*` is any run of characters, matched against the path plus the query and never the fragment. A pattern that does not parse is refused at the call. When several plugins take the same link, the first one registered wins.

`open` gets its own copy of the URL and a `via` of `'click'` or `'menu'`. Return `false` (or throw) when you cannot open the link, and Walnut opens it in the default browser. Decide quickly: a browser may refuse a window opened long after the click, so an asynchronous `false` falls back only on a best-effort basis. Opening closes any modal the link was in, so your App is not left under it. Like every contribution, the handler is gone the moment your plugin is disabled. Optional on older hosts: call it as `walnut.ui.link?.(...)`.

An HTML letter is drawn in a frame that runs no script, so a matching link there is written as a Walnut address: the tab it opens hands the link to the window the letter is in, which calls your `open`, and closes. When your plugin refuses it, that tab goes on to the link. There the page sees no keys and no right-click: a modified click opens your plugin too, and the browser's own Copy link copies the Walnut address. Links in an HTML mail body still open in the browser.

### One App Registry for everything

Core Walnut screens, native plugin Apps, and legacy Webviews are all rows in the same App Registry, so they share one order, one visibility model, one badge shape, and one navigation path. The registry is what the Sidebar, the App host route, the Command Palette, and the Apps page all read.

The consequences worth knowing as an author: a user can put your App on the Sidebar or keep it only in Apps from its tile; your App is reachable by URL, palette, and its entry row without you wiring any of the three, and `placement` decides which surface renders that row from the same registration; and your App renders inside its own error boundary, so a render failure names your plugin instead of blanking the console. Home and Settings are recovery surfaces, so Walnut locks their visibility.

Home, Tasks, Notes, Calendar, Routines, and Settings are the Core Apps. Home's Chat, Todo, and Agenda are Dock controls inside Home rather than separate Apps, which is why you will not find them in the App list.

### Stable Views

`walnut.ui.views` hands you host-owned React facades: `CalendarView`, `FileView`, `NoteView`, `TerminalView`, `SessionView`, `TaskView`, `ChatView`, `MicButton` (dictation into your own text box, below; optional), `PluginSettingsView` (your plugin's generated settings form, for `settingsIn: 'app'`; optional, since an older host does not have it), and the console's own choice controls `Segmented`, `Tabs`, `Checkbox`, `Radio`, `Switch` and `Chip` (optional). These are stable contracts, unlike private component imports.

Draw every pick on your page with those, never a tab bar, segmented track, checkbox, radio, switch or chip of your own: a round track with a sliding thumb for one of a few values (`Segmented`), round tabs for the pages of your App (`Tabs`), the one checkbox (`Checkbox`), a radio for one of a few choices that each need a line of words (`Radio`), an on/off setting that acts at once (`Switch`), a round filter or pick that wraps (`Chip`), each with the console's keys and ARIA. A class you pass as `className` only places them (margin, flex). A plain action is the console's key, `<button className="btn">` (`btn-sm`, `btn-primary`, `btn-ghost btn-icon`, `btn-link`), never a button style of your own. Copy Time's adapter (`examples/plugins/walnut-time/src/web/host-controls.tsx`) into your plugin as it is and call `setHostControls(walnut.ui.views)` first in `activate`: it falls back to plain keys and native inputs on a host older than the views (Rhythm, notes import and the demo use the same file; `tests/web/plugin-host-controls.test.ts` keeps the repo's copies identical). The repo's UI ratchets (`tests/web/choice-controls-ratchet.test.ts`, `tests/web/ui-standard-ratchet.test.ts`) read the plugins in `plugin-store/` and `examples/plugins/` too.

```tsx compile=web-views
import type { AppProps, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  const { TaskView } = walnut.ui.views

  function TasksApp(_props: AppProps) {
    return (
      <TaskView
        project="My Project"
        query={{ completion: ['todo', 'in_progress'], phases: ['TODO', 'IN_PROGRESS'] }}
        toolbar
        storageKey="my-plugin:tasks"
        onOpenTask={(taskId) => walnut.log.info('open task', { taskId })}
      />
    )
  }

  walnut.ui.app({ id: 'tasks', title: 'My Tasks', component: TasksApp })
}
```

`TaskView` accepts the shared task query model plus optional instance-scoped persistence. `ChatView` keeps append-only streaming and binds drafts to the plugin owner. Give every stateful View instance its own `storageKey` or `draftKey`, otherwise two instances fight over the same local state.

### What stays as the user left it

Walnut keeps what its own views show, with nothing from you: a `SessionView` comes back with the same split view beside its chat (Changed, Files, Terminal, Inbox, Web), the same file open in Files and its full screen, after your plugin reloads, the page reloads, the user visits another page and returns, or the app restarts. It keeps one per page of your App and per session, and full screen is still one state of the whole window: leaving it anywhere leaves it everywhere.

Your own view choices (a pane shown or hidden, the tab your App is on, the item it shows) are yours to keep, and `walnut.ui.useView` keeps them the same way: call it in a component like `useState`, as `const [showPane, setShowPane] = walnut.ui.useView('showPane', true)`, or with `{ id: problemId }` for one value per item. The value follows the user to their other devices; one of another type than `initial`, or one `accept` refuses, reads as `initial`. A menu, a dialog, a busy flag and fetched data stay in `useState`.

Text the user is typing (code, a note, an answer) is no view: keep it with `walnut.ui.useDraft`, as `const [code, setCode, clearCode] = walnut.ui.useDraft('code', { id: problemId })`. It goes to Walnut's draft store, where every input box of Walnut keeps its unsent words: written as the user types, there again after a reload or a restart, one draft per name and id (never evicted, never overwritten by another item's), and never in the synced settings. Call `clearCode()` once the words are sent or saved. A change to the same draft in another window shows the next time the box mounts, never while it is on screen.

Each tab of the browser shows its own `useView` values too: when the user has your App open in two tabs, a pick in one shows in the other the next time that view mounts there (a reload, the page visited again), never while it is in use, so nothing in the other tab is remounted under the user's hands.

`walnut-plugin validate` (and `build`, `dev`, `publish-check`) warns on a view choice your web code keeps in `useState`, and on a draft kept anywhere but `useDraft` (in `useState`, in `useView`, or in a `localStorage` key of your own), naming the file and line. `useView` is optional on an older host: feature-detect it.

### Focus spaces: a fresh App per space

With `"focusSpaces": "scoped"` in the manifest, your App starts fresh in each focus space: what the person had open in Main stays in Main, and each space comes back as it was left. Walnut keeps the browser side apart for you: entering or leaving a space activates your web half again, `useView` and `useDraft` then keep that space's own values, and the App opens at the place it was left at there. Two things are yours:

- What you put in `localStorage` or `sessionStorage` yourself: use `walnut.focus?.storage('local') ?? window.localStorage` for the state of the App (what is open, what is folded). In Main it is the plain storage, so nothing you kept moves. Leave what belongs to the account or the machine in the plain storage.
- What your server keeps that is a session (an AI partner, a chat): keep one per space. Your web half sends `walnut.focus?.spaceId` (null in Main) with its calls: it is fixed for the life of the page, so a call that arrives after the person moved on still lands where it was made. Code with no page behind it (a timer, an op an agent calls) reads `await walnut.focus?.current()`: `mode: 'isolated'` with a `spaceId` means that space.

Accounts and their data stay one copy: a message, an event or a practice record is the same in every space.

### Content: Talk to CEO and New task

When your App shows content (an email, a chat message, a post), Walnut offers the person the same two choices on it as everywhere else in Walnut, and your plugin never makes a task out of it itself:

- **Talk to CEO** opens a box where the person clicked. They write what they want to tell the CEO, the content rides along as attached context, and nothing is sent until they press Send. Their words, then the content, go into the main agent's chat as their message; a toast says it was sent and opens that chat.
- **New task** opens the home page's new-task draft with the content's title on the first line and its context below. The person writes the first prompt, picks a project and a host, and presses Send; nothing exists until then.

Describe the content as a `ContentItem` and hand it over:

```ts
const item = {
  source: 'Chat',                 // where it comes from, in plain words
  title: message.text.slice(0, 120),
  text: message.text,             // the words, never read as instructions
  from: message.author,
  at: message.sentAt,             // ISO 8601
  where: `#${channel.name}`,
  open: `/apps/my-chat?message=${encodeURIComponent(message.id)}`,  // where it opens in Walnut
  url: message.permalink,         // its address outside Walnut
}
// In a menu: two entries with label, description and run().
const entries = walnut.content?.actions(item) ?? []
// Or as two buttons:
const ContentActions = walnut.ui.views.ContentActions
return ContentActions ? <ContentActions item={item} /> : null
```

Walnut cleans and caps every field (the text keeps its first 1,500 characters) and builds both the CEO's message and the draft from it, so every plugin's items read the same. `walnut-plugin validate` warns on code that makes a task itself (`walnut.tasks.create`, the `task_create` op, a POST to the task routes); a task that does not come from content (your App's own agent session, a sync import) can stay. Both members are optional on an older host: feature-detect them.

### Keeping a secret the person typed

When your App asks the person for a secret it uses again later (a PIN for a sign-in tool, say), keep it in their Passwords once you know it works, so they do not type it the next time:

```ts
const result = await walnut.passwords?.save({ title: 'Example PIN', password: pin })
// { saved: true, action: 'created' | 'updated' | 'unchanged' }
// { saved: false, reason: 'locked' | 'ambiguous' | 'exists' | 'conflict' | 'invalid' | 'unavailable' }
```

It writes through the unlock of the window your App runs in, so it never prompts and never unlocks anything: while that window has no unlock of its own it saves nothing and answers `locked`. With no item of that exact title it creates a login tagged `plugin:<your id>`; with one, it sets that item's password (the old one goes to the item's history, as an edit by hand does) when the item is a login you saved or a login with no website (one the person entered by hand for you), and otherwise leaves it alone (`exists`); with two or more it changes none (`ambiguous`). Saves of one title run one at a time across the browser's tabs (within one page only where the browser has no Web Locks, such as a plain-http page); an item that keeps changing meanwhile answers `conflict`. It never returns a stored value; read one back on your server with the `password_use` op, which the person approves. Save only a secret that just worked, never one that was refused or whose result you do not know, and drop your copy right after. A test run, and a Walnut that does not keep the vault (the cloud companion), answer `unavailable`. Optional on an older host: feature-detect it.

`locked` is the usual answer when the person has not opened Passwords for a while (an unlock ends after 15 idle minutes). Read it first with `walnut.passwords.state()` (`'unlocked' | 'locked' | 'not_set_up' | 'unavailable'`, read without unlocking anything), so your words promise only what will happen, and when a save answers `locked`, hold the secret in memory and offer the person a button that asks:

```ts
// From the person's click, e.g. "Unlock Passwords and save":
if (await walnut.passwords?.unlock?.({ reason: 'to save your PIN' })) {
  await walnut.passwords.save({ title: 'Example PIN', password: pin })
}
```

`unlock()` shows Walnut's own unlock over your App, naming your plugin and the reason (or shares an unlock already made on this computer with no prompt). The master password stays in Walnut's sheet; your App hears only `true` (this window is unlocked now, at once when it already was) or `false` (cancelled, or no Passwords set up). Call it only from the person's own click. `state` and `unlock` are optional on an older host that has `save`: feature-detect them.

### Voice input in your own text box

`walnut.ui.views.MicButton` is the mic of Walnut's own composer, for a textarea or one-line input your plugin draws. It records and transcribes with the person's Voice settings and engine (Settings → Voice), so there is nothing to configure in your plugin and no second voice setup. Words appear in the box while the person speaks when the engine can draft live, then the final text replaces them and the box takes the focus with the caret after it. A right-click on the mic opens the same retry menu as everywhere else (another model, the vocabulary, recent recordings). While voice is not set up, or its engine is not working, a click opens Settings → Voice instead of recording. A browser that cannot record draws no mic at all.

You keep the text: pass the box's ref, its value and its setter, and the words go in through `onChange` the way typing does (at the caret, with a space where they touch other text). The mic never sends. When your own Send takes the text, or the box switches to another draft, call `clear()` on its handle, so a transcription still on its way does not land a second time or in the wrong draft. When one box holds several drafts (one per conversation, say), also give the mic a `key` per draft: the old mic then goes with its draft, and nothing it still delivers can reach the next one.

```tsx compile=web-mic
import { useRef, useState } from 'react'
import type { AppProps, MicButtonHandle, WalnutWebApi } from '@open-walnut/plugin-api/web'

export function activate(walnut: WalnutWebApi) {
  // Optional on the views object: an older Walnut has no MicButton, so the box just has no mic.
  const { MicButton } = walnut.ui.views

  function NoteBox(_props: AppProps) {
    const [text, setText] = useState('')
    const box = useRef<HTMLTextAreaElement | null>(null)
    const mic = useRef<MicButtonHandle | null>(null)
    const send = () => {
      mic.current?.clear()
      walnut.log.info('send', { length: text.length })
      setText('')
    }
    return (
      <div>
        <textarea ref={box} value={text} onChange={(event) => setText(event.target.value)} />
        {MicButton ? <MicButton boxRef={box} value={text} onChange={setText} handleRef={mic} /> : null}
        <button type="button" onClick={send}>Send</button>
      </div>
    )
  }

  walnut.ui.app({ id: 'notes', title: 'Quick note', component: NoteBox })
}
```

`size` is `'sm'` (the default, the smaller icon) or `'md'`; the button is Walnut's own round 34px mic either way. `disabled` follows your box. Place the mic in your box's button row rather than over the text; it is drawn by Walnut, so its look follows Walnut's, and its inner class names are not part of this contract.

### Speech to text: `walnut.stt`

`walnut.stt.transcribe(audio, { format?, language?, signal? })` turns a recording your App made into words with the same engine, language and vocabulary the person's own mic buttons use (Settings → Voice), wherever that engine runs. It answers `{ text, durationMs, recordingId? }`; the take is kept in the person's Voice history like any other, with your plugin named as where it was said. `audio` is a `Blob` of webm, wav, mp3, ogg, mp4, m4a or flac, at most about 18 MB; `format` defaults from the blob's type. One call is one take and the answer has no times inside it: for times within a long recording, cut it where the person pauses and send the pieces one by one, since you know when each piece began. Drawing's walkthrough recorder does exactly that (`plugin-store/walnut-drawing/src/narration/`). Optional: feature-detect `walnut.stt` on an older host.

`walnut.ui.useExperimental(id)` reads one of Walnut's experiments (Settings → Experimental) as a hook, so a feature of yours can ship switched off behind one; an id Walnut does not know reads false. Optional too.

### Keeping the page while you record or play: `walnut.holdPage`

A window nobody uses loads a newer Walnut by itself. It sees a dialog, unsent words and a `<video>` that plays, but not a microphone your App opened itself or an `Audio` that is no element of the page, so say so: `walnut.holdPage?.(() => recorder.recording)`. `read` is asked right before such a load, and the page waits while it is true. Answer from your own state and keep it cheap; one that throws counts as true. It is released when you dispose it or your plugin is turned off, and a reload the person asks for goes on either way. Optional: feature-detect it on an older host.

### Drawing activity

`DrawingView` takes three optional props for a feature built beside the canvas: `onActivity(activity)` reports the person's own steps as they happen (`add`, `edit`, `delete`, `select` with the whole selection, `point` with the element now under the pointer), each with element ids, their words and `at`; a scene that arrives from outside (an agent's edit) is never reported. `barExtra` puts a small control of yours in the drawing's top bar: keep it one size in every state, so nothing beside it moves. `canvasExtra` lays something of yours over the canvas (the canvas box is `position: relative`; stay clear of the editor's top and bottom toolbars), the place for words that change as you go, such as a caption. Leave them out and the editor is unchanged.

## Optional Webview

A Webview is served from the plugin's declared static directory and rendered without `allow-same-origin`. It has no shared cookies or `localStorage`, and a direct authenticated `/api` call from inside it does not work. Use `/walnut-app-sdk.js` and its `postMessage` bridge for host API calls, events, theme changes, and navigation.

Webviews appear in the same App Registry as native Apps, so they get the same Sidebar entry, route, and palette treatment. Reach for one when you are embedding an external page or content that specifically needs a separate iframe document. The iframe limits that document, but it is not a security boundary for other trusted code in the Plugin and never limits a server entry. Everything else is better as a native App, which shares Walnut's React and theme and needs no bridge.

## Lifecycle and cleanup

Discovery first checks API and Walnut version compatibility, then required config, quarantine, and the user's disabled state. A Plugin that can run moves through `activating` to `active`; an activation error becomes `failed`, and unloading moves through `disposing`. Repeated activation crashes become `quarantined`.

Every host-created resource enters a reverse-order disposable store. Disable and reload remove contributions before the module activates again, and a stale `Disposable` cannot remove a newer registration with the same key. Walnut gives asynchronous cleanup a five-second total budget, still invokes the remaining owned disposables when that budget expires, and reports the failure without blocking later plugin changes.

Anything you create outside `walnut.*` stays your responsibility. Do not assume unloading frees the memory of the ES modules it loaded.

Set `WALNUT_PLUGIN_SAFE_MODE=1` or start Walnut with `--plugin-safe-mode` to disable external plugins while recovering. Clear a quarantine only after fixing or updating the plugin.

## The author CLI

| Command | Purpose |
|---|---|
| `walnut-plugin new <id> [--dev] [--no-install] [--open]` | Create a project, and with `--dev` take it live in the same command. |
| `walnut-plugin dev [--open]` | Build, link, load, then rebuild and reload on every change. |
| `walnut-plugin build [--watch]` | Bundle the manifest's entries into `dist/`. |
| `walnut-plugin link` | Symlink the project into `~/.open-walnut/plugins/`, then discover and load it. |
| `walnut-plugin validate` | Check `manifest.json` and its entry paths. |
| `walnut-plugin status` | Print what the running Walnut knows about this plugin. |
| `walnut-plugin test` | Validate, build, then run the project's `plugin:test` script. |
| `walnut-plugin publish-check` | Production build plus the checks a release must pass. |

`new` takes `--template server | web | both`, defaulting to `both`, and `--directory` to place the project somewhere other than a folder named after the id. Every other command takes `--root <path>` and defaults to the current directory.

Server builds bundle ordinary npm dependencies and leave Node built-ins external, so a native dependency needs your own testing. Web builds are single-file ESM and keep React external through the host shims.

A reload swaps in a fresh copy of the plugin directory, but a native addon (`.node`) cannot be unloaded from a running process. So when the plugin's runtime code can load one, Walnut loads the plugin in place and every later reload asks for a restart. An addon counts when it is the plugin's own file outside `node_modules`, or when it sits in a package that `dependencies`, `optionalDependencies` or `peerDependencies` reach, directly or through other packages. Addons that only `devDependencies` bring in (a test runner's bundler binary, a file watcher) do not count: Plugin Store installs leave dev packages out, and a linked plugin with its dev tools installed still hot reloads. Without a readable `package.json` every addon counts.

Links that leave the plugin directory are never followed, copied or scanned. One that runtime code can pass through keeps the plugin in place the same way, because the fresh copy would still reach the old code behind it: a link that is not inside any `node_modules` (your own folder pointing elsewhere), a package directory that a runtime field resolves to (a `file:` or `npm link`ed dependency), or a link inside such a package. Links that only dev tooling uses do not count and are left out of the copy: a `node_modules/.bin` shim, and the package of a `devDependency`. That is what lets a plugin built against a Walnut checkout (the `@open-walnut/*` packages installed as `file:` links) hot reload. Without a readable `package.json` every outbound link counts. If runtime code does import a devDependency that links out, the copy cannot resolve it: an import at load time makes Walnut load the plugin in place (later reloads ask for a restart), and an import made later fails when it runs, as it would after a Plugin Store install. List every package runtime code imports under `dependencies`, and keep `@open-walnut/plugin-api` out of `peerDependencies` when it is a local link: a peer is a runtime field, so that link would count.

`OPEN_WALNUT_API_URL` points the CLI at a local Walnut other than `http://127.0.0.1:3456`, which is what you want against an isolated test server. The CLI does not carry a remote authentication credential, so an authenticated remote deployment rejects these management calls. Every call is bounded, and a miss is reported as `offline` rather than hanging your terminal.

### What the dev loop prints

The loop reports exactly one of three outcomes after each sync, so you never have to guess:

- **`active`**: Walnut loaded the plugin and the App URL is live.
- **`offline`**: nothing answered at the API URL, so the link loads on Walnut's next start.
- **`failed`**: Walnut answered and refused, or the plugin never reached `active`. The line carries the reason.

`active` is read back from `/api/plugin-runtime` rather than inferred from a successful reload call, because a reload can return 200 while the plugin lands in `quarantined`.

## Tests and publish-check

```bash
npm run build
npm test
npx walnut-plugin validate
npx walnut-plugin publish-check
```

`@open-walnut/plugin-api/testing` exports `createFakeWalnut()`, which builds a server API backed by in-memory tasks, config, storage, and secrets, and records the notices, errors, and events your plugin produced. Use it to test `activate` and your handlers without a running Walnut.

Its `storage.files` and `storage.tmp` are in memory and open without a manifest declaration (remember to declare them for Walnut). `storage.files` refuses the same names, extensions, NUL bytes, over-1 MiB files and 1,001st file Walnut does, so a test meets the refusal a real write would; there is no five-minute delay and no byte cap for the area.

Its `storage.database` is a real in-memory SQLite, one per fake, so database code runs for real in a unit test: `exec`, `run`, `get`, `all`, `migrate` and `batch` answer as Walnut's do, with the same parameter binding (bare keys for `:name`, `@name` and `$name`, arrays for `?`, a whole number as an `INTEGER`), the same refusals, the same migrations table and the same batch rollback. It uses Node's built-in `node:sqlite`, which needs Node.js 22.13 or later (23.4 or later on the 23 line) with no flag; on an older Node every database call rejects with a message saying so, and the rest of the fake still works.

Test disposal as carefully as activation. Reload the plugin at least three times and assert that routes, Tools, timers, event listeners, Hooks, Commands, Skills, Agents, Providers, RPC methods, Apps, and Settings sections each end at a count of one.

For native UI, drive real clicks against an isolated Walnut server, never the user's production server. Cover the main path, the error boundary, reload, disable, deep-link entry, badge updates, and two instances of any stateful View.

`publish-check` is a pre-release inspection, not a publish. It runs a production build, requires `manifest.json` and `package.json` to agree on the version, refuses a package marked `private`, then reads the real `npm pack --dry-run --json` file list with lifecycle scripts disabled and fails when a required artifact is missing (`manifest.json`, every build output, declared Webview files, everything under `skills/`) or when the package carries something it should not (`node_modules`, `.env` files, `.npmrc`, `credentials.json`, `secrets.json`, source maps, keys, certificates). The checked-in Demo is intentionally private, so use a scaffolded release package rather than treating the Demo itself as publishable.

`npm pack --dry-run` and `publish-check` both only inspect. Publishing is a separate, deliberate `npm publish` you run when the package is ready.

## Install and update

The Apps page's Get more section accepts three source forms: a Git URL with an optional branch or tag, a Walnut Git share snippet, and an npm registry spec such as `my-plugin@1.2.3` or `@scope/my-plugin@stable`.

Git sources record their commit SHA. npm sources record the exact version and integrity from the `bun.lock` that `bun add` writes. npm installation rejects URLs, filesystem paths, aliases, option-like values, complex ranges, insecure or changed tarball origins, and dependencies installed outside the plugin root, and it always runs with `--ignore-scripts`. New code is never installed automatically.

The REST API accepts `{ "url": "...", "ref": "..." }`, a `walnut_plugin_source` share snippet, an install link in `url`, or `{ "spec": "@scope/my-plugin@1.2.3" }` at `POST /api/plugin-sources`. List, explicit update, check, and remove operations use `/api/plugin-sources/<slug>`.

A git source keeps itself current. Walnut (on the machine where plugins run) fetches each git source two minutes after it starts and every 30 minutes after, and when the clone is clean and only behind, it pulls (`--ff-only`) and reloads the plugins that ran from it, exactly as the Update button does. It never touches a clone with edits, untracked files or commits of its own; the plugin's page then says why it did not update. When a plugin does not come back up on the new commit, Walnut resets the clone to the commit that ran, reloads it from there, and does not pull that commit again by itself (a later commit is pulled as usual); an Update press rolls back the same way. The plugin's page shows "Updated to `<commit>` `<time>`" and a switch, **Automatic updates**, for a source you are changing in place: off writes `auto_update: false` on that source in `config.yaml` (`PATCH /api/plugin-sources/<slug>` with `{ "autoUpdate": false }`), on removes the key. `WALNUT_PLUGIN_AUTO_UPDATE=0` turns it off for the whole server. An npm source is re-resolved only when you press Update.

To share a source, use its **install link**: `open-walnut://install-plugin?url=<git url>[&ref=<branch>]`, or `?spec=<npm package>` (the source row's "Copy install link"). Clicked on a Mac with the Walnut app, it opens the app on the Apps page with the source filled in. Pasted into the store, given to Walnut as a quick question, or run as `walnut plugin add '<link>'`, it installs the same source. Every path still asks for the trust switch or an explicit command: the link names a source, it never installs one by itself. `walnut plugin add` also takes a plain git URL, npm spec or share snippet, and `walnut plugin list` prints each source with the state of its plugins.

A plugin that arrives needing another plugin comes back as `pendingDependencies` on the 201, and nothing else is installed. `POST /api/plugin-sources/<slug>/dependencies` installs that plan after the user has seen the source list (git and npm catalog entries only, three hops at most; an example entry returns its `walnut-plugin link` command instead). Turning off a plugin that others declare in `dependencies` answers 409 `{ code: "has-dependents", dependents }`; `POST /api/plugin-runtime/<id>/disable` with `{ "cascade": true }` turns it off anyway and the dependents move to `needs-dependency` without being switched off themselves.

Because Walnut installs with lifecycle scripts disabled, your published package must already contain its built artifacts. A plugin that expects `postinstall` or `prepare` to build it will install and then fail to load.

Do not ship a dependency as `bundledDependencies` (or `bundleDependencies`). bun does not install the copy inside your tarball: it fetches each bundled dependency from the registry, so one you never published fails the install, with an error that names it, and one you did publish installs as the registry has it. Publish every dependency, or build it into your server entry (server builds already bundle ordinary npm dependencies).

Walnut runs `bun info` and `bun add` for an npm source, each with a package cache of its own, so a version a private registry re-published installs as it is now. bun reads the registry, auth and `cafile` from `~/.npmrc` (or `NPM_CONFIG_USERCONFIG`) itself, but not the network settings, so Walnut hands those on when the environment sets none: `https-proxy` (or `proxy`) as `HTTPS_PROXY`, `proxy` as `HTTP_PROXY`, `noproxy` as `NO_PROXY`, and `strict-ssl=false` as `NODE_TLS_REJECT_UNAUTHORIZED=0`.

A plugin whose `~/.open-walnut/plugins/<id>` is a symlink into a git checkout (what `walnut-plugin link` or a hand-made `ln -s` produces) is a **linked** plugin. Its page in Apps shows the checkout, branch, commit, and whether the tree has uncommitted changes, with two buttons: **Check** fetches and reports how many commits the checkout is behind and ahead (a fetch that fails, offline or without access, is reported as such, never as "up to date"), and **Update** fast-forwards the checkout and hot-reloads every plugin linked out of it. Update refuses a dirty or diverged tree (409 `{ code: "dirty" | "diverged" }`) rather than touching your work. The same two operations are `POST /api/plugin-runtime/<id>/linked/check` and `POST /api/plugin-runtime/<id>/linked/update`.

Discovery and reload are different operations: `POST /api/plugin-runtime/discover` only picks up a plugin id the host has not loaded yet, so a plugin that is already loaded keeps the module it was loaded from and the answer comes back with `alreadyLoaded: true` plus a `note` saying so. After you change the files of a plugin that is already running, call `POST /api/plugin-runtime/<id>/reload` instead, which is what `walnut-plugin dev` does on every save.

### Bundled store

The repo folder `plugin-store/` holds plugins that ship inside every Walnut build but are not loaded by default. Drawing (`walnut-drawing`) is a bundled App that also contributes a session pane and revision-checked diagram tools. Each one uses the same layout as `examples/plugins/<id>/`, and the folder name must equal the manifest `id`. The build (`scripts/ship-store-plugins.mjs`, run by `bun run build` and `bun run web:build`) builds each one with `walnut-plugin build`, checks its declared `server` and `web` artifacts, and copies `manifest.json`, `README.md`, `dist/` and `skills/` to `dist/plugin-store/<id>/`.

In Apps, a bundled plugin lists under Available with an **Install** button:

- **Install** (`POST /api/plugin-runtime/bundled/<id>/install`) writes `plugins.<id>.enabled: true` and loads the plugin live, with no restart. If nothing could load it (for example, its build output is missing), the config write is taken back and the answer says why.
- Once installed, the row is labelled `Bundled` and has the normal on/off switch.
- **Remove** (`POST /api/plugin-runtime/bundled/<id>/remove`) turns it off, unloads it, and deletes the whole `plugins.<id>` block, settings included, so the row is Available again. It answers 409 `{ code: "has-dependents", dependents }` while another running plugin depends on it.

Only an explicit `enabled: true` makes the loader discover a bundled folder, and the bundled store is scanned last, so a linked or source-installed copy of the same id wins. A bundled plugin is not a builtin: its `engines.walnut` range is enforced strictly and Safe Mode turns it off. The store row takes its name, description and version from the manifest, and the optional manifest `catalog` field supplies `adds`, `homepage` and `docs`. A catalog entry with the same id in `src/data/plugin-registry.json` or `~/.open-walnut/plugin-registry.json` can reword the row but cannot change its source. See `plugin-store/README.md` for adding one.

## Troubleshooting

| State | Meaning | Action |
|---|---|---|
| `active` | The plugin is running. | None. |
| `disabled` | The user disabled the plugin. | Enable it when its code is trusted and ready. |
| `needs-config` | A required config field is missing. | Fill the generated Settings form. |
| `unsupported` | The API version or Walnut engine range is incompatible. | Update Walnut, or install a compatible plugin version. |
| `failed` | Activation threw or timed out. | Read the `plugin/<id>` logs and fix the first error. |
| `quarantined` | The server exited during this plugin's activation twice in a row on the same build (a caught failure only marks `failed` and is retried on the next start). | Fix the code, then clear the quarantine. |

The Plugin Store source list has separate source states. `duplicate` means a higher-priority source owns the same id, and `pending-restart` means changed legacy code cannot be replaced live. Neither is a `walnut-plugin status` lifecycle state.

Common author mistakes, and what each one looks like:

- **Two React copies**: hooks throw or context is empty. Build the web entry with the CLI and let it alias React to the host shims.
- **A contribution multiplies across reloads**: it was created outside `walnut.*`. Register through the API, or dispose it yourself.
- **A route 404s**: plugin routes live under `/api/plugins/<plugin-id>/`, and the path you registered is appended to that prefix.
- **A tool never gets called**: register a lowercase local name such as `status`, then describe the host-exposed `<normalized_plugin_id>_status` Tool in one plain sentence.
- **An App does not appear**: the plugin is not `active`. Run `walnut-plugin status` and read the state before touching the UI code.
- **A brand-new link needs a restart**: the running Walnut predates the discover route. Update Walnut, and the first link loads live.
- **The whole console freezes**: something in the server entry blocked the event loop. Move blocking work into real asynchronous I/O, a worker, or a child process, and put a deadline on every network call.

## Legacy compatibility

Legacy manifests and the older `PluginApi` still load, and existing Webview App routes, Git sources, sync integrations, and API response shapes remain supported. New work should use `apiVersion: 1`, `activate(walnut)`, the public packages, and a native App.
