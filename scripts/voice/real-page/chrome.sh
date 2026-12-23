#!/bin/bash
# Starts one headless instance of the installed Google Chrome with a profile of its own, never in
# front. On macOS through LaunchServices, so macOS asks for Chrome's own microphone grant, not this shell's.
# usage: chrome.sh <name> <debug port> <work folder> [more Chrome switches]     The profile is <work folder>/profile-<name>.
# On Linux VOICE_CHROME names the browser (else the installed Chrome or Chromium, else the newest Chromium
# Playwright fetched), and VOICE_CHROME_SWITCHES holds more switches (--no-sandbox in a container, for one).
# It never opens a window; end it with `node end.mjs <port>` (Browser.close), never by a kill.
NAME="$1"; PORT="$2"; WORK="$3"
[ -n "$NAME" ] && [ -n "$PORT" ] && [ -n "$WORK" ] || { echo "usage: chrome.sh <name> <port> <work folder>"; exit 2; }
mkdir -p "$WORK/profile-$NAME" || exit 2
SWITCHES=(
  --headless=new
  --user-data-dir="$WORK/profile-$NAME"
  --remote-debugging-port="$PORT"
  --no-first-run --no-default-browser-check --use-mock-keychain --password-store=basic
  --disable-sync --disable-default-apps --disable-background-networking --disable-component-update
  --autoplay-policy=no-user-gesture-required
  --enable-logging --log-file="$WORK/profile-$NAME/chrome.log" --v=0
  "${@:4}" ${VOICE_CHROME_SWITCHES:-}
  about:blank
)
if [ "$(uname -s)" = Darwin ]; then
  open -n -g -j -a "Google Chrome" --args "${SWITCHES[@]}"
else
  CHROME="${VOICE_CHROME:-$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser)}"
  [ -n "$CHROME" ] || CHROME="$(ls -d "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-*/chrome-linux*/chrome 2> /dev/null | sort -V | tail -1)"
  [ -x "$CHROME" ] || { echo "no Chrome or Chromium is installed (VOICE_CHROME names one)"; exit 3; }
  nohup "$CHROME" "${SWITCHES[@]}" > "$WORK/profile-$NAME/chrome.out" 2>&1 &
fi
