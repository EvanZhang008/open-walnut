# Sharing to Walnut from another iPhone app

"Walnut" appears in the iPhone's share sheet (Photos, Safari, a screenshot, any app that shares
pictures, a link or text). The Share extension (`ios-native/WalnutShare/`) opens its own sheet:

- the shared pictures (up to five, shrunk to 1568 px JPEG, as the chat composer does), a shared
  link or words put into the message box;
- **To**: the CEO by default; a tap lists every VP and the open tasks (`GET /api/v1/quick/people`),
  and the search field finds any other task (`GET /api/v1/quick/tasks?q=`);
- a message box with Walnut's mic: one take, turned into words by the user's own Walnut
  (`POST /api/v1/stt/transcribe`, the engine the app's mic uses), added to the box before Send.
  The keyboard's own dictation works in the box too, and the sheet points to it when the
  microphone cannot open in the extension.

Send is `POST /api/v1/quick/send {to, text, images, userUuid}`: the words and pictures go into that
chat as the person's own message, starting the chat when it has none (the quick bar's send). `to`
is `ceo` for the CEO, else the task id.

## How the extension reaches Walnut

iOS runs the extension in its own process, which cannot read the app's defaults or Keychain. The
app writes a copy of its pairing into the app group `group.dev.openwalnut.ios`
(`Shared/ExtensionPairing.swift`): its current address first, then its other stored routes, in the
group's defaults, and the device token in the group's Keychain under its own service (Passwords'
Remove from this iPhone never takes it). The app rewrites it on every pairing, route change and
return to the foreground, and removes it on Disconnect. The AutoFill extension reads the same copy.

Walnut Connect's route is the app's own local port, which nothing answers while the app is not
running, so the copy leaves it out. The extension tries each address in turn; one that does not
answer, or answers `501` (a cloud companion, which runs no CEO), passes the send to the next.

## Nothing shared is lost

The extension writes each share to the app group's outbox (`Shared/Share/ShareOutbox.swift`: one
folder per share, the pictures beside its `share.json`) before it sends. When Walnut takes it, the
share is removed. When no address answers, or the chat waits on the person's answer to a prompt
(`held`), the sheet says the share is kept on this iPhone, and the app sends it the next time it
becomes active, over its own current route (Walnut Connect included), with the same `userUuid`
and `resend: "auto"`: each send counts its attempt in the share's manifest before it goes, so a
send whose answer was lost (the sheet closed, the process was killed) goes again as a resend,
which the server matches to the first by its `userUuid`, even after a restart. A Walnut older
than `/quick/send` (a plain 404) and a `401` keep the share and say why. A share Walnut refused for
good (a task that is gone) is removed: the sheet shows why, the app's drain logs it. One Walnut
could not take for 7 days is dropped. Disconnect removes the outbox with the pairing.

The extension carries the app's App Transport Security exceptions (plain http on the local
network and to `*.ts.net`), so its Wi-Fi and Tailscale routes work as the app's do.

## Tests

- `ios-native/WalnutTests/ShareExtensionTests.swift`: the outbox, the send's request and its
  outcomes, address fallback, the drain, the pairing copy's addresses.
- `ios-native/WalnutUITests/ShareExtensionUITests.swift` with `ios-native/tests/ui/run-share-ui.sh`:
  Photos → Share → Walnut against a real Walnut in a throwaway home (`tests/ui/share-server.ts`):
  one picture to the CEO with typed and dictated words, two pictures to a picked task, and a share
  kept while Walnut is away that the app then sends. The take is the silent test take (`ShareDebug`):
  no microphone opens and nothing plays on the Mac.
