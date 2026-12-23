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
| `src/main.ts` | windows, links, permissions, a page process that dies, waiting for the server |
| `src/menus.ts` | the menu bar and the right-click menu |
| `src/notices.ts` | macOS notifications for approvals |
| `native/titlebar.mm` | the title bar takes the page's colour; Electron has no option for it |

## What it has not yet

| Part | Where it will come from |
|---|---|
| Dictation in any app, double-tap Fn, typing into another app | the Swift code of `desktop/`, kept as a helper |
| The quick bar's own panel and its system-wide key | Electron's `globalShortcut`; off while both apps may run, since they would take the same key |
| The app's own update, installing Walnut on a new Mac, starting the server | after the preview |
| Calendar and Full Disk Access requests, session hosts, the Safari extension | the Swift helper and the extension of `desktop/` |
| Shortcuts and Spotlight actions, `open-walnut://` links | to be checked: an App Intents extension inside the app |
| Unsent drafts kept by the installed app | moved over before it is ever replaced |

## Build

```bash
cd desktop/electron
bun install --frozen-lockfile
bun run package                 # Linux or macOS: dist/Walnut Preview-darwin-arm64/
# On the Mac, in that folder:
bash finish/finish-mac.sh "Walnut Preview.app"   # builds the title bar part, signs for this Mac only
```

`tests/e2e/browser/electron-shell.spec.ts` drives the real program on Linux, in no visible window
(first `bun x install-electron && bun run build` here).

Test knobs, as the installed app's: `WALNUT_DESKTOP_PORTS`, `WALNUT_DESKTOP_E2E_BACKGROUND=1` (under
every other window, never focused, silent), and `WALNUT_DESKTOP_USER_DATA` (its data folder). Its log
is `desktop.log` in that folder, with the memory of all its processes every ten minutes.
