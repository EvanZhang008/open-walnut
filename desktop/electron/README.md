# Walnut for Mac on Chromium (Walnut Preview)

The Mac app's window drawn by Electron instead of WebKit. It opens the same console the installed
app opens (`http://localhost:3456`); no page is rewritten for it. It is a version to try **beside**
the installed `Walnut.app` (`desktop/`): its own name, bundle id (`dev.openwalnut.walnut-preview`)
and data (`~/Library/Application Support/Walnut Preview`). It never starts, stops or updates a
Walnut server; with none running it waits and opens the console once one answers.

## How the page talks to it

The page already asks the Mac app through `window.webkit.messageHandlers.<name>`
(`web/src/utils/mac-app.ts`). `src/preload.ts` gives it the same names, so the page has one set of
calls for both apps. A name that is missing reads as an app without that part, and the page does what
it does in a browser. `walnutPreview` says this window is not the installed app, so a notice about
that app's own update is not shown here.

| File | What it holds |
|---|---|
| `src/policy.ts` | plain rules, tested in `tests/desktop/electron-policy.test.ts`: links, colours, zoom, window place |
| `src/quickbar.ts`, `src/quickbar-rules.ts`, `src/quickbar-preload.ts` | the quick bar's panel over any app, its system-wide key, its screenshots |
| `src/installed-app.ts` | whether the installed `Walnut.app` runs; a system-wide key is on only while it does not |
| `src/app-link.ts`, `src/flavor.json` | `open-walnut://` links; the one switch that makes this app macOS's own for them |
| `src/page-care.ts`, `src/page-rules.ts`, `src/notice-card.ts` | a page that stays open for days: a newer build, too much memory, the card that asks |
| `src/glass.ts`, `src/demo.ts` | View > Reduce Transparency; Open Demo and Reset Demo |
| `src/main.ts` | windows, links, permissions, a page process that dies, waiting for the server |
| `src/menus.ts` | the menu bar and the right-click menu |
| `src/notices.ts` | macOS notifications for approvals |
| `native/titlebar.mm` | what Electron has no option for: the title bar in the page's colour, no alert sound for an unused key, the panel's corners |

## What it has not yet

| Part | Where it will come from |
|---|---|
| Dictation in any app, double-tap Fn, typing into another app | the Swift code of `desktop/`, kept as a helper |
| The app's own update, installing Walnut on a new Mac, starting the server | after the preview |
| Calendar and Full Disk Access requests, session hosts, the Safari extension | the Swift helper and the extension of `desktop/` |
| Shortcuts and Spotlight actions | to be checked: an App Intents extension inside the app |
| Unsent drafts kept by the installed app | moved over before it is ever replaced |

## Build

```bash
cd desktop/electron
bun install --frozen-lockfile
bun run package                 # Linux or macOS: dist/Walnut Preview-darwin-arm64/
# On the Mac, in that folder:
bash finish/finish-mac.sh "Walnut Preview.app"   # builds the title bar part, signs for this Mac only
```

`tests/e2e/browser/electron-shell.spec.ts` and `electron-parts.spec.ts` drive the real program on Linux, in no visible window
(first `bun x install-electron && bun run build` here).

Test knobs, as the installed app's: `WALNUT_DESKTOP_PORTS`, `WALNUT_DESKTOP_E2E_BACKGROUND=1` (under
every other window, never focused, silent, no system-wide key; `WALNUT_DESKTOP_PAGE_RULES` and
`WALNUT_DESKTOP_QUICKBAR_RELEASE_MS` then shorten the waits of `page-rules.ts` and the quick bar), and `WALNUT_DESKTOP_USER_DATA` (its data folder). Its log
is `desktop.log` in that folder, with the memory of all its processes every ten minutes.
