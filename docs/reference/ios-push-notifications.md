# iOS Push Notifications (Human Inbox Letters)

Every letter an agent writes to the Human Inbox can notify your iPhone. The code
for this is complete and tested, but sending needs one credential that cannot be
created from inside this repo: an **APNs auth key** from your Apple developer
account. Until you add it, the server registers your phone, reports honestly that
it cannot deliver, and logs the reason. Nothing fails silently.

The key goes on the **primary** (your Mac). If your phone is paired with the
replica you deploy, its registration is relayed to the primary for you: see "Which
box owns tokens, and which box sends". The cloud companion may hold an APNs key of
its **own** (a second key, never a copy of the Mac's), used for two things only: to
ring your phone for the approvals it keeps while the Mac is away, and to send the
test push. See "The companion rings while the Mac is away".

Where this stands right now: registering a device, relaying that registration to the
primary, revoking it, and reporting every reason a letter did not notify all work
and are covered by tests. **No notification can be delivered until you add the key
below.** With none configured, `GET /api/push/status` on the primary answers
`apns.configured: false`, and every letter logs `letter push` with that reason.

## The one thing you have to do

You need an **APNs auth key**. If you already ship this app to TestFlight you have
an *App Store Connect API key*, and it is a different credential: both are `.p8`
files, both are named `AuthKey_<ID>.p8`, and they are not interchangeable. An App
Store Connect key presented to APNs is rejected with `403 InvalidProviderToken`,
which looks exactly like a broken server.

| | App Store Connect API key | APNs auth key |
|---|---|---|
| Created in | App Store Connect: Users and Access, Integrations | developer.apple.com: Certificates, Identifiers & Profiles, Keys |
| Used for | Uploading builds, the ASC REST API | Signing pushes to `api.push.apple.com` |
| Identified by | key id **and an issuer id** | key id **and your team id** (no issuer id) |

### 1. Create the key

1. Go to developer.apple.com, Certificates, Identifiers & Profiles, **Keys**, then `+`.
2. Name it something like "Walnut APNs" and check **Apple Push Notifications service (APNs)**.
3. Register, then **Download**. Apple serves the file exactly once, so keep it.
4. Note the **Key ID**. Your **Team ID** is on the same portal, top right.

A team can hold at most two APNs keys, and creating one needs Account Holder or
Admin access.

### 2. Enable Push Notifications on the App ID

Same portal, **Identifiers**, pick the app's bundle id (`dev.openwalnut.ios`),
check **Push Notifications**, Save. Automatic signing then mints a provisioning
profile carrying `aps-environment`, which is what lets a device build register.
Without this step the app cannot mint a token at all, and Xcode fails to
provision a device build.

### 3. Point Walnut at the key

This goes in the **primary's** config (your Mac). Never copy this key to another
machine. The cloud companion, if it should ring the phone while the Mac is away,
gets a key of its own: see "Giving the companion its own key".

The private key itself never goes in `config.yaml`: config gets copied between
machines, and this key can push to every paired device. Store only a path.

```yaml
# ~/.open-walnut/config.yaml   (on the PRIMARY)
push:
  apns:
    key_id: ABC1234567          # the APNs key id, not the ASC one
    team_id: YOURTEAMID
    key_path: /Users/you/.config/walnut-secrets/AuthKey_ABC1234567.p8
    # 'production' (default) serves TestFlight and App Store builds.
    # 'sandbox' serves builds you run from Xcode.
    environment: production
```

All four keys under `push.apns` are needed before anything can be sent:
`key_id`, `team_id`, `key_path`, and `environment` (which defaults to
`production`, so it is the one you can leave out unless you run Xcode debug
builds).

Environment variables override config, which is handy for a one-off test:
`WALNUT_APNS_KEY_ID`, `WALNUT_APNS_TEAM_ID`, `WALNUT_APNS_KEY_PATH`,
`WALNUT_APNS_TOPIC`, `WALNUT_APNS_ENV`.

Restart the server, then check:

```bash
curl -s -H "Authorization: Bearer $TOKEN" localhost:3456/api/push/status | jq .apns
```

`configured: true` means pushes can be sent. `configured: false` comes with a
`reason` that says what is missing.

## Which box owns tokens, and which box sends

The **primary** (your Mac) owns both halves, and it has to: letters live there (a
replica relays every `/api/v1/human-inbox` route to it), so the primary's letter
store is the only producer of letter events, and the APNs key sits there too. The
letter, thread and work card senders never run in cloud mode. The one exception,
the companion ringing for the approvals it keeps while the Mac is away, sends from
a copy of these rows and never writes them: see "The companion rings while the Mac
is away" below.

Device tokens therefore have to live on the primary as well, and that needs one
extra hop, because your phone is usually paired with the replica you deploy, not
with the Mac. So `POST /api/push/register` and its siblings (`DELETE /register`,
`/preferences`, `/active`, `/status`) are **relayed from the replica to the
primary** over the same bridge WebSocket the human-inbox routes use, as the
`server.push.*` control actions. Revoking a device relays too (see "Revoking a
device"). The replica stores nothing: one owner, one store (`push_tokens` in the
primary's `config.yaml`), one sender.

```
iPhone ──POST /api/push/register──▶ replica ──bridge: server.push.register──▶ primary
                                                                              │
                                            config.yaml push_tokens ◀─────────┘
letter written on the primary ──▶ letter event ──▶ APNs (key on the primary) ──▶ iPhone
```

Why it works this way: `config.yaml` is machine-local and permanently excluded
from data sync, on purpose (it holds provider credentials and per-machine
settings). A replica that answered the registration locally therefore wrote your
phone's token into a file that never travels, on the one box that never sends.
That was a real bug: letters arrived daily and no push was ever attempted. If you
are reading this while debugging exactly that, the two things worth checking are
below in "When nothing arrives" (items 1 and 2).

When the bridge to the primary is down, the replica answers `503` with
`retry: true` rather than a fake `200`. The iOS app records a token as uploaded
only on a success, and it re-checks that record on every launch, so a token the
primary never received is sent again the next time the app is opened.

A replica upgraded from a build that predates the relay may still carry orphan
`push_tokens` rows in its own `config.yaml`. They are inert (nothing on that box
reads or sends them) and the server logs one warning naming the count. Deleting
that block from the replica's config is optional cleanup.

### The companion rings while the Mac is away

While the Mac is away and the companion leads a host in its place, an approval a
session on that host asks for is kept by the companion (docs/reference/approvals.md,
"While the Mac is away: asks the cloud companion keeps"). The Mac cannot ring the
phone for it, so the companion does, when it holds an APNs key of its own. Three
things have to be true:

- The Mac's experiment **The cloud companion asks you while your Mac is away**
  (`companion_owns_asks`) is on, and the companion has the `lead-approvals`
  capability.
- The companion has the phone rows. While that experiment is on in the Mac's own
  settings, the Mac sends the companion a copy of its APNs rows of `push_tokens`
  as the copy kind `push-targets` (`src/core/replication/kinds/push-targets.ts`).
  Only the companion takes it: a host replica, which keeps every other kind, never
  does. Expo rows (the retired app) never go: Expo needs no key, so a companion
  without one would still hand the ask's title and summary to a third party. Each
  row carries only what a sender reads: the token and its APNs environment, and the
  device name and origin for the pairing check below (platform and registration
  time ride only because every sender's row type has them), never the claims, the
  work card, the device's mode or its letter types. The same copy carries the
  Mac's quiet holds (below). The companion keeps it in
  `cache/replica/push-targets.json` at `0600`, which git sync never carries. A
  registration, a preference change or a revoke on the Mac reaches the copy on the
  next round, a few seconds after the config write; a removal is never held for a
  confirm, so a revoked phone leaves the copy even when it was the last one.
  Turning the experiment off empties the copy on the next round.
- The companion has its own APNs key (below). Without one nothing is sent, and the
  log says why once (`apns: cannot send`).

The companion uses the copy only while it is the Mac's word now. It must keep a
copy of the Mac's settings (the `config` copy kind; on the Mac, "Settings and
speech vocabulary" under "What the cloud companion keeps"): with that copy turned
off it cannot read the switch, so it rings no phone, and the test push's report
says so. The Mac's switch must read on in that copy, so a Mac whose switch went
off without a round of `push-targets` (a build that never sends it) leaves rows
nobody rings. The Mac sends `push-targets` just before its settings in each round,
so a round cut short between the two never leaves the rows the older copy. And the copy must be fresh: when the
Mac's settings arrive more than 15 minutes after the last `push-targets` round (the
Mac sends every kind at least every 5 minutes while it runs), the Mac has stopped
sending this kind (rolled back, or a schema the companion refuses), and the copy
reads as no rows. While the Mac is away neither copy moves, so the rows stay usable
then. A Mac that unpaired the companion is not told apart from one that is away,
but its machine credentials go with its pairing, so no host reaches the companion
to ask anything.

The companion judges its own pairings at send time: rows the Mac marked `relay`
(the phones paired with the companion) are checked against the companion's
`auth.json`, so a phone revoked on the companion is not rung even before the Mac's
copy catches up. Rows of phones paired with the Mac are sent as they are; the Mac
prunes its own. So a revoke on the Mac of a phone paired with the Mac reaches the
companion with the next round, and a Mac that sleeps right after such a revoke
leaves that phone in the companion's copy until it is back. The companion never
writes a row: a dead token is logged once by its tag and left for the Mac.

The push is the same as the Mac's (category `WALNUT_APPROVAL`, time sensitive,
collapse id the ask's id). Quiet mode is the Mac's: you set it there (the console
toggle, a focus block), and the copy carries the Mac's live quiet holds (who holds
it, since, until, whether permission asks pass, which tasks a focus block lets
through; never its reason). The companion judges every push by those holds, each
ending by its own `until` on the companion's clock, and by any hold it keeps itself
(its own `quiet.json`): either one holds a push. Since the companion sends no
reminder after quiet, a push quiet held is simply not sent; the ask stays listed
on the phone. The companion's ring does not ask
whether you are at hand (presence): the one-at-a-time and retry fence of led asks
stays as it is (`src/core/approvals/single-use-fence.ts`). The Mac's mirror of a
led ask never rings, so one ask rings once.

Across a hand-back, one ask usually shows one banner. When the companion's answer
to the host was lost and the host asks the Mac again once it is back, the Mac makes
its own ask from the same asking write and withdraws the companion's. If the
companion's ask already reached the Mac, the Mac's push takes the companion's ask
id as its collapse id, so its banner replaces the first one instead of joining it;
a tap opens the Mac's ask. If the Mac's ask rang first, the phone keeps both
banners: the companion's ask is withdrawn when it arrives, with no push, and its
banner then opens a withdrawn ask. Nothing is sent to replace that banner.

### Giving the companion its own key

Create a **second** APNs key for the companion; never copy the Mac's. In
Certificates, Identifiers & Profiles, Keys, make a new key with Apple Push
Notifications service, and in its configuration set:

- **Key restriction: Topic Specific**, with the app's bundle id, so a leaked
  companion key can ring this app only. Revoking it in the same place stops the
  companion without touching the Mac's key.
- **Environment.** A Topic Specific key is made for Sandbox or for Production (a
  Team Scoped key also offers both together). Pick **Production** for TestFlight
  and App Store builds; Sandbox serves only builds you run from Xcode. Give the
  script the same word: it becomes `WALNUT_APNS_ENV`, which picks the Apple
  gateway the companion sends to, so it must match both the key and the build on
  the phone.

The topic is the app's bundle id: `dev.openwalnut.ios` unless you ship your own
build. For your own bundle id, add `WALNUT_APNS_TOPIC=<bundle id>` to
`/etc/walnut/walnut.env` (the script keeps that line): it is the companion's form
of the Mac's `push.apns.topic`.

Then, on the companion, as root, run the script **from root's own code tree**,
`/opt/walnut`, with the key on stdin:

```bash
sudo bash /opt/walnut/scripts/cloud/install-apns-key.sh <key id> <team id> production < AuthKey_<key id>.p8
```

Never run it from the service user's tree. A companion that takes the Mac's
builds runs its new code from the service user's own directory
(`/var/lib/walnut/.open-walnut-host/app/<build>`), which that user can change, so
root running a script from there would hand it root (docs/reference/cloud-sync.md,
"The code tree is root's"). If `/opt/walnut/scripts/cloud/install-apns-key.sh` is
missing, root's tree predates it: bring that tree up to date first, as
infra/README.md, "Updating the instance later", says (as root, `git pull` in
`/opt/walnut` and `setup.sh` again; for a tree the service user could once write,
a fresh clone or the deploy), and never copy the script out of the service user's
tree.

What the script does, in this order. Every refusal comes before the first change,
so a refused key or a refused tree leaves the box exactly as it was:

1. Checks the code it runs: the script, `etc-walnut.sh` beside it and every
   directory above them must be root's and writable by nobody else (a sticky
   directory such as `/tmp` above them is fine), and the box must have no record
   of a code tree the service user could change (`/root/.walnut-code-tree-exposed`,
   which `setup.sh` and the deploy keep). Otherwise it refuses, exit 3.
2. Reads the key from stdin into a temp directory only root can reach (under
   `/tmp`, `0700`) and checks it there: an unencrypted PEM EC P-256 private key,
   which is what Apple serves. Anything else (an RSA key, another curve, an
   encrypted key in either PEM form, nothing on stdin) is refused. An App Store
   Connect API key is also an EC P-256 `.p8` file, so the script cannot tell it from
   an APNs key: Apple refuses it at the first send, which the test push below shows.
3. Takes `/etc/walnut` back exactly as `setup.sh` does (`root:walnut`, `0750`),
   for a box set up before setup did that: a `walnut.env` that is a link or not a
   plain file is removed unread, never read into the service's environment.
4. Puts the key at `/etc/walnut/apns/AuthKey_<key id>.p8`, owned by the service
   user, mode `0600`, in a directory only root can write (`root:walnut`, `0750`),
   so the service user can read the key and cannot swap names in its directory. A
   link or a directory already at that name is removed unread first.
5. Rewrites only the `WALNUT_APNS_KEY_ID`, `_TEAM_ID`, `_KEY_PATH` and `_ENV` lines
   of `/etc/walnut/walnut.env` (root's, `0600`, read by systemd), keeping every
   other line.
6. Restarts the companion's service (`systemctl restart walnut`). That replaces
   the server process; the unit's `KillMode=process` leaves the session processes
   it started running, with the old environment (none of them sends a push). A
   restart that succeeded means systemd started the new server with the new
   `walnut.env`; it does not mean the server is up, which the test push below
   shows.
7. Only after the restart succeeded, removes an older key of another key id: the
   server, the one process that reads the key's path, now names the new one. A
   failed restart keeps it and says so.

A failure from step 3 on says what was already changed.

It prints the key's public key SHA-256 fingerprint (never the key).

**Then send a real test.** `configured: true` only says the companion found a
key; it cannot say Apple accepts it. From the Mac, `POST /api/push/test` with
`{ "box": "companion" }`, then read `GET /api/push/test?box=companion`: `last.sent`
of 1 or more with your phone showing "Walnut test notification" is the proof.
Anything else is in "When nothing arrives" (the entry for `configured: true`).

### Two boxes, two name spaces

A row is identified by the device's **pairing name**, and a name is only unique
within the box that issued it: pairing a phone with the Mac and pairing another
phone with the replica can produce two devices both called `iPhone`. Each row
therefore also records where its name came from, `origin: local` (paired with the
primary) or `origin: relay` (paired with a replica), and every scoped operation
matches on name **and** origin.

What that buys you: a rotated token from one phone still replaces that phone's own
row (which is the point of the sweep, since APNs mints a fresh token on
reinstall), while a same-name phone from the other box is left alone. Without the
origin, registering the second `iPhone` deleted the first one's row and that phone
silently stopped receiving letters. With it, both rows coexist and both stay in
the send set. `GET /api/push/status` prints `origin` per row, so two rows with the same
`key_name` are readable as two phones rather than a duplicate.

The remaining rough edge is cosmetic: the same PHYSICAL phone talking to both
boxes at different times gets one row per box, so it receives one notification per
row until the dead token is pruned. Give the two pairings different names if you
want to avoid that.

### Revoking a device

Every way a pairing ends drops that device's push rows: the console's
`DELETE /api/devices/:name`, `walnut device revoke <name>` in a terminal, a revoke
the other box asks for by hash, and re-pairing the name from another device (a new
pairing replaces the old one). They all go through one path in
`src/core/device-auth.ts` (`revokePairing` for this machine's operator,
`revokePairingAs` for a caller, one function under both; a re-pairing in
`rotateDevice` runs the same parts, from `src/core/devices/revoke-parts.ts`), so a
new revoke path cannot forget it.
`DELETE /api/auth/keys/:name` does the same for an API key. This is a privacy
operation, not housekeeping: a revoked or lost phone that keeps its row keeps
showing letter subjects and up to 300 characters of preview on its lock screen,
even though it can no longer log in.

A revoke also removes the pairing's copy on the other box (a phone paired with
the Mac can use the replica too, and the other way round). Otherwise the revoked
token keeps working there, and the phone could register for pushes again through
it.

Both parts can live on the other box: the rows on the primary, the copy on
whichever box did not run the revoke. So both are written to
`cache/revoke-queue/` before the pairing leaves `auth.json`, and each entry is
cleared when its part finishes. A process killed at any point leaves the server
a queue to finish, never a row or a copy nobody will remove; one killed before
its `auth.json` write leaves entries for a pairing that is still there, which
the drain drops unrun. The drain judges that under the `auth.json` lock, which a
revoke holds from its queue write to its `auth.json` write, so it never takes a
revoke in progress for one that will not land; when the lock is busy, it leaves
the entry to the next drain. When the other box cannot be reached (the bridge is down,
the replica is offline, or the revoke ran in `walnut device revoke`, which has no
bridge at all), or this box's own config write fails, the part stays queued and
the running server finishes it: at start, every minute, and when the primary
bridge reconnects. The console response then carries `pushRevokePending: true`,
the CLI says which part is left (this machine's rows, the primary's, or the other
box's copy) and that the server finishes it, and the revoke itself never fails
on it: the pairing is already gone here. A re-pair hands out the new token
without waiting for any of this (on the companion, the relay to the primary can
take up to 30 seconds).

A server keeps the copy's entry until its drain finds the copy gone, even when
its first try works, because its own retries live in memory and a restart ends
them. While that removal is queued, the box refuses to adopt the revoked token's hash
back: the other box still accepts the revoked token, and the phone asking it for
its routes would otherwise copy the pairing straight back. The refusal outlives
the queue: the same `auth.json` write that removes a pairing records its token
hash in `revokedHashes`, on each box that removes it. That token never
authenticates there again, and the hash is never adopted back, even when the
other box kept its copy (its removal was refused, or given up on after seven days).
A box asked to remove a copy it does not have records the hash the same way: the
copy may still be on its way, and is refused when it arrives after its own removal.
The sidecar `auth.json.bak` carries the list too, and a lost `auth.json` is
recovered from it even when no pairing is left on the box.

A queued push part removes only the rows registered before the revoke. The revoke
time is taken right after the `auth.json` write, not before it: a registration
the phone's token authenticated a moment earlier can still land, and it has to be
older than the cutoff. One that would land later still is caught by
`POST /api/push/register` itself, which answers 401 when the pairing is gone:

- On the Mac, it checks the pairing and writes the row under that same lock, so
  the row is older than the cutoff or is never written.
- A replica relays the write, so it checks again afterwards, also when the
  primary's answer was lost on the way (a timeout, a dropped link). It also
  checks before relaying, which matters only when the revoke lands after the
  auth middleware let the request in: a retry with a token revoked before it
  arrived is refused by the middleware and never reaches this route. Each
  relayed write carries a claim, a one-way marker of the pairing that made it,
  derived from the pairing's token hash (`claims` on the row). Undoing the write
  sends the claims of the name's pairings that still hold on the replica, read
  when the undo runs: the row stays only when one of them is on it and keeps
  only those, otherwise it goes. So when the same phone was paired again under
  its name and registered the same APNs token, its row stays, and the claim of
  a revoked pairing never keeps a row. The undo is queued when the primary
  cannot be reached; it names the row by the token's sha256, so no push token
  is stored on the replica.

The name
may be paired again before the part runs (the same name, re-paired during the
outage), and the rows the new pairing registers since then are its own. The
replica sends how long ago it revoked (`revokedMsAgo`), not a time, so the
primary judges `registered_at` on its own clock. A primary too old to read it
removes every relayed row of the name, the new phone's too; that phone registers
again at its next launch, when the status check no longer finds its row.

The sender checks again at send time. Right before a push, every row registered
on this box (`origin: local`) whose name is neither a paired device nor an API key
is skipped and removed, so a row that outlived its pairing (an `auth.json` edited
or restored by hand, a revoke that raced another config write) never reaches a
lock screen. If `auth.json` cannot be read (missing, unreadable, corrupt), its
sidecar `auth.json.bak` judges instead, and the rows it finds unpaired are held
back but not removed: the sidecar can lag the real file. If neither can be read,
or `config.yaml` cannot be (its API keys are unknown then), nothing is judged and
the server logs `push: device registry unreadable`. A row registered through the
replica (`origin: relay`) cannot be judged on the primary, which does not hold the
replica's pairings; its revoke relays to the primary as described above.

## The two modes

Set per device, in the iOS app under Settings, Notifications.

- **Always** (the default): every letter notifies, even while you are using
  Walnut. This is the default on purpose: a letter is a document an agent wrote
  for you, and missing one is worse than one extra banner.
- **When App Is Closed**: Slack's rule. While the app is on screen, the Inbox
  badge is the only signal; when it is not, letters notify.

The server cannot see whether an app is foregrounded, so the app tells it (`POST
/api/push/active`) and the report is treated as a **lease** that expires after 90
seconds. A phone that is force-quit or loses its connection decays back to
receiving notifications instead of muting itself forever. Every ambiguous case
resolves toward sending, because silence is the failure that matters here.

You can also mute letter types per device (`letterTypes` on `POST
/api/push/preferences`), so a chatty `info` letter need not buzz while
`action_required` does. The server never decides this for you; the only thing it
varies on its own is delivery priority (`action_required` is sent at priority 10,
the rest at 5, which affects timing and never whether a letter is sent).

## Which service each device gets

Every push leaves through one function, `deliverPush` in `src/core/push/deliver.ts`.
Letters use it, and so does the general subscriber in
`src/core/push-notification.ts` (scheduled-job notices, background agent replies,
session results and errors, triage chat updates). Those branches are unwired: no
producer on a running server sends those events to that subscriber, so today only
letters notify a phone. Connecting one is a product decision, because it makes the
phone buzz for that event. Forensic incidents never push: they are developer
diagnostics and stay in `/api/incidents`.
`deliverPush` routes each device token by the token's shape:

- a raw hex token, which the native app registers, goes to Apple over APNs;
- an `ExponentPushToken[...]` row, left by the retired Expo build of the app, goes
  to Expo. Such rows keep working, but nothing mints new ones.

Notification text never goes to Expo for any other token. The `kind` stored on a
row is only a label, so a label that disagrees with its token cannot change the
route. A token Expo or Apple reports as dead is removed. The general notifications
push only while no web client is connected, never while quiet mode holds, and
never from a cloud replica; letters follow the per-device modes above.

Server log lines name a device by `tokenTag`, a short hash of its token, never by
the token or a slice of it, and any text a push service sends back is scrubbed of
the token before it is logged. No HTTP response or WebSocket frame carries a token
either. `GET /api/config` and every `config:changed` broadcast that carries the
config give the same view of it (`configForClients`, src/core/config-broadcast.ts):
every `push_tokens[].token` masked in every mode (with the secret-shaped values and
URL passwords of the free-form maps, a plugin's settings and an engine's environment
among them), every secret masked on a replica.
The WebSocket exit applies that view to each `config:changed` frame again, whoever
emitted it. `PUT /api/config` ignores `push_tokens` (the push registry is their
only writer), and the status route names rows by `token_tag`. A relayed row's
`claims` (see "Revoking a device") are dropped from that view and from the bug
report, so no answer or broadcast of either box carries them. They live in the
primary's `config.yaml`, which no sync copies (it is excluded from data sync), and
travel only from the companion to the primary, inside its relayed registration and
take-back. iPhone
builds that predate token tags log a 12-character slice of their own token in the
diagnostic lines they upload; the server replaces it with the tag (or `[token]`) before the
upload reaches disk, and again in every bug report.

## The lock-screen work card (silent)

The phone can show one Live Activity, the work card, on the lock screen and in the
Dynamic Island: how many tasks are Working, how many Need you (To read included, as the
phone draws it) and how many were Completed since the card began. Each number opens its
list in the app. The counts are the Org's (`src/core/push/work-card.ts`).

- **Who starts it.** The app, while it is open and something works
  (`ios-native/Walnut/Core/WorkCardController.swift`). iOS lets an app start a Live
  Activity only in the foreground, and a push that starts one needs an alert, so the
  server never starts a card. The user turns it off in Settings, Lock Screen, Work card.
- **How it stays current.** The app hands the card's own push token to
  `POST /api/push/work-card` (`{activityId, token}`, `token: null` when it ended); it rides
  the device's push row (`work_card`) and goes with the device on revoke, which first sends
  that card an `end` dismissed at once, so the old pairing's numbers leave its lock screen. The server
  sends each change of the counts to that token with `apns-push-type: liveactivity` on the
  `<topic>.push-type.liveactivity` topic, at most one update per 10 s, a refresh every
  20 minutes so the card does not read as stale, and an `end` once nothing worked for 15
  minutes. Each push carries `apns-expiration` (an update until it would go stale, an end
  for 8 hours), so Apple holds it for a phone that is offline. A push not every card took
  is tried again, waiting twice as long each time, up to 10 minutes apart (an update some
  cards took goes again only to the ones that missed it, at priority 5); an `end` still
  owed survives a restart (`WALNUT_HOME/cache/work-card.json`, with the grace's start and the
  numbers the end carries). An ended card's last face carries `endedAt` and reads "Finished".
  A card that heard nothing
  for 45 minutes (the Mac asleep) says how old its numbers are.
- **What it needs.** An APNs key on the server, and notifications on for Walnut (the card's
  token rides the phone's notification row). Without either the card still starts and
  changes while the app is open, and Settings says why it does not change while Walnut is
  closed: `GET /api/push/work-card` reports `pushes: false` with no key, and the token
  write answers `device_not_registered` with no row. Leaving the app then leaves the card
  in a state that stays true: with nothing working it ends at once (and lingers 15 minutes
  as "Finished"); with work running it marks its numbers as old after 15 minutes. The title
  under the counts is saved with the stretch, so a restart does not swap it and ring the new
  one in at priority 10.
- **A card swiped away while the app is not running.** The phone learns of it only the next
  time Walnut opens (ActivityKit reports a card's state to a running app), and only then takes
  its token off the server. Until then the server keeps sending to that token, which Apple
  accepts and drops; nothing shows. A card token registered more than 8 hours ago belongs to a
  card iOS has ended already: the server stops sending to it and takes it off the rows.
- **A card gone without a swipe.** Updating or reinstalling Walnut, or restarting the phone,
  also ends the card while the app is not running. The app notes the install and the boot that
  started the card (`workCard.startedIn`: the app's folder, which iOS renews on every install
  and update, and `kern.bootsessionuuid`) and takes a gone card for a swipe only when both are
  the same now: after an update, a reinstall or a restart it starts the card again.
- **The title under the counts** carries its task's id (`needsTaskId`): a tap on it opens that
  task over the Needs you list (`walnut://work?list=needs&task=<id>`).
- **Silent.** A card payload carries `aps.event`, `aps.timestamp`, `aps.content-state`
  and a stale or dismissal date, and never `alert`, `sound` or `badge`: iOS redraws the card
  and does nothing else. `tests/core/work-card.test.ts` fails on a payload with any of them
  and on any other caller of the APNs sender.
- **The numbers on demand.** `GET /api/push/work-card` answers `{state, lists, active,
  stretch, pushes}`: the card's face, the task ids behind each number, whether a card
  should show, the stretch it belongs to (a card the user swiped away stays away until the
  next stretch), and whether the server can push. It never waits on Apple: pushes run on a
  queue of their own. A replica relays both routes to the primary.

## Payload contract

Renaming any of these keys breaks the tap-to-open deep link silently, so both
sides are pinned by tests (`tests/core/letter-push.test.ts` and
`ios-native/WalnutTests/PushNotificationTests.swift`).

```json
{
  "aps": {
    "alert": { "title": "New letter: <subject>", "body": "<textPreview>" },
    "sound": "default",
    "content-available": 1
  },
  "type": "human_inbox_letter",
  "letterId": "lt-m9x2k1-a4f7",
  "letterType": "review",
  "kind": "new",
  "data": { "type": "human_inbox_letter", "letterId": "lt-m9x2k1-a4f7", "letterType": "review", "kind": "new" }
}
```

The four letter fields appear twice, flat and nested, because
`LetterDeepLink.letterId(fromPush:)` accepts either shape and reading only one is
how a deep link stops working after a sender change. The title is `New letter: `
or `Reply: ` plus the subject, 100 characters in all. The body is the envelope
only: `textPreview` is capped at 300 characters (by the letter store, and again at
the push boundary in `letterPushContent`, both pinned by
`tests/core/letter-push-preview-cap.test.ts`), and the document itself never rides
a push, it stays behind `GET /api/v1/human-inbox/:id`.

## Testing without a real device

A simulator cannot receive real APNs pushes, but it can be handed a payload
directly, which exercises everything from delivery to the opened letter:

```bash
cat > /tmp/letter.apns <<'JSON'
{ "Simulator Target Bundle": "dev.openwalnut.ios",
  "aps": { "alert": { "title": "New letter: Test", "body": "Hello" }, "sound": "default" },
  "type": "human_inbox_letter", "letterId": "lt-m9x2k1-a4f7", "letterType": "review", "kind": "new" }
JSON
xcrun simctl push <udid> dev.openwalnut.ios /tmp/letter.apns
```

Tapping the banner should open that letter. What this does **not** prove is the
Apple-side delivery half (key, topic, entitlement, token minting), which only a
real device can confirm.

## Finding this phone's row

`GET /api/push/status` lists one row per registered device, and never the token.
Each row carries:

- `token_tag`: the first 8 hex characters of the SHA-256 of the token
  (`tokenTag` in `src/core/push/send.ts`, the same value server log lines use).
  A tag-matching build (one made from a tree whose `PushLaunchDecision.swift`
  has `tokenTag`: TestFlight build 110 and later) computes it for its own token
  and finds its row by comparing tags, and falls back to `token_prefix` only for
  a row with no `token_tag`, that is, against a server older than token tags.
  App Store build 107, TestFlight builds 108 and 109, and every build before
  them are not tag-matching and do not read it.
- `token_prefix`: legacy, the token's first 8 characters plus `"..."` (it was 12
  before token tags). Builds that are not tag-matching (109 and earlier) read it
  for every row, and tag-matching builds only for a row with no tag: it strips
  the trailing dots, lowercases it, refuses it under 8 characters, and matches it
  against the start of its own token (`comparablePrefix` and `minComparablePrefix`
  in `PushLaunchDecision.swift`), so 8 is the least that still works for those
  builds. `tests/core/push-status-old-app.test.ts` reads that rule from the Swift
  source and checks the server's rows against it.

**When `token_prefix` can go:** once every paired phone runs a tag-matching
build, which is build 110 or later: TestFlight build 110 is the first, and App
Store build 107 and TestFlight builds 108 and 109 predate token tags. Both
conditions have to hold:

1. TestFlight builds expire 90 days after upload, so 90 days after build 109 (the
   last one without tag matching) was uploaded, no TestFlight install can run one.
2. An App Store install never expires, so read what the phones report: every
   phone sends `appVersion` (for example `"1.0.0 (107)"`) at each launch, and the
   paired devices list (`GET /api/devices`) shows it. When every device there
   reports build 110 or later, delete `token_prefix` together with
   `legacyTokenPrefix` and `LEGACY_TOKEN_PREFIX_CHARS`.

## The test push

`POST /api/push/test` sends one notification from the box it runs on, never
relayed: on the Mac from the Mac, on the companion from the companion. Use it to
check that a box can ring your phone before you depend on it.

| Body | What it does |
|---|---|
| `{}` | One test push now, from this box. At most one every 30 seconds (`429` otherwise). |
| `{ "box": "companion" }` | On the Mac: the same call made on the companion (over the Mac's pairing with it), and its answer, with `via: "companion"` (only on an answer the companion gave; the Mac's own refusals below carry no `via`). |
| `{ "whenMacAway": true }` | On the companion: keep one request and send it the first time the companion stops hearing the Mac (no heartbeat for its takeover window, a minute by default) while nothing would hold a push. Checked every 30 seconds, sent at most once, and dropped unsent after 24 hours; a new request replaces the old one. While quiet holds (the Mac's or the companion's own) or the companion may not send, it keeps waiting, within its 24 hours, and the pending request says what holds it (`heldBy`). A request that runs out unsent leaves a `last` result whose `reason` says why it waited: what held it while the Mac was away, or that the companion never saw the Mac away. On a box that does not stand in for the Mac, `409 no_backup_leader`; while the companion has not heard the Mac since it started, `409 mac_never_heard`. From the Mac: `{ "box": "companion", "whenMacAway": true }`. |

The notification reads "Walnut test notification", with "Sent by this Mac at 22:41
UTC" or "Sent by the cloud companion at 22:41 UTC while the Mac was away". It never
plays a sound; the one sent while the Mac is away is `passive` (it lands in the
list without lighting the screen, since it may arrive at night). Its data is
`{ "type": "push_test" }`: tapping it opens the app where it was, nothing more.
Only phones with the iPhone app get it (APNs rows, never the retired Expo rows), and
only phones still paired count in `devices`. A test sent now while quiet holds is
not sent and never caught up later (`last.reason` says quiet); the when-away one
waits for quiet to end instead.

The companion stands in for the Mac only when the Mac allows it (its setting
`cloud_bridge.backup_leader`); `backupAllowed` in the answer below says what the
Mac's last heartbeat said of it (`null` before one). The when-away test goes
whatever it says, since it checks the push path only. When you quit the Mac
cleanly, it tells the companion it is restarting, which holds the companion back
for up to 5 more minutes before the Mac counts as away; a Mac that just goes to
sleep counts as away after the takeover window.

`GET /api/push/test` answers whether this box can send now (`configured`, `reason`,
`devices`, `canSendNow`, and `lastError`: Apple's last refusal here), its last result (`last`: when, sent, failed, the reason,
and for the when-away one when the Mac was last heard and `backupAllowed`) and the
pending request; on the companion also `macAway`, `primaryHeard`,
`primaryLastSeenAt` and `backupAllowed`. On the Mac, `?box=companion` reads the
companion's; any other `box` is `400 bad_box`, as for POST. The result is also one
log line, `push test: sent now` or `push test: sent while the Mac was away`. A
caller marked as a test run (`x-walnut-test-run`) is answered `409 test_run` and
nothing is sent. No answer ever carries a token.

When the Mac asks the companion and gets no usable answer, it says so in its own
words: `502 companion_refused` (the companion no longer accepts the Mac's pairing;
never passed on as a `401`), `502 companion_unreachable`, `504 companion_timeout`
(the request may have reached the companion and the test may have been sent: read
`GET /api/push/test?box=companion`), `503 pairing_unreadable` (the Mac could not
read its own pairing; nothing was asked), `409 companion_too_old`, `400
no_companion` when none is paired, and `409 test_server` on a test server. The companion's own `429` comes back with its
`Retry-After`. A host replica does not answer this route while the Mac is away
(`503 needs_leader`): it keeps no phone rows.

## When nothing arrives

1. `GET /api/push/status` **on the primary** (this is the store that counts).
   `count: 0` means no phone is registered here, so nothing can be sent no matter
   what the app shows. `apns.configured: false` means the key is missing or
   unreadable, and `reason` says which. `lastError` holds the most recent send
   failure. Asking the replica instead answers the primary's numbers with
   `via: "primary"`, or `503` when the bridge is down.
2. Server log on the primary, subsystem `notif`: there is exactly **one**
   `letter push` line per letter, whatever happened, and it is logged at `warn`
   whenever nothing reached a device. Fields: `letterId`, `devices`, `targeted`,
   `suppressed`, `sent`, `failed`, and a `reason` when no send was attempted.
   The three reasons worth knowing: `no device registered for push` (nothing is
   registered on this box; if the phone thinks it registered, the relay is the
   thing to look at), `all devices are foreground-active or muted this letter
   type` (a device's mode or type filter chose silence), and the APNs
   credential text. The remediation advice for a permanent gap is logged once per
   process, so grep the per-letter line, not the advice.
3. `push: token registered` on the primary is the line that proves a registration
   arrived, whether it came straight from the phone or over the relay. If it is
   missing, work out WHICH of the two causes you have, because they look identical
   from the phone:
   - **The phone never POSTed.** The app skips the upload when it matches what it
     last uploaded, so a phone that got a `200` from an older build (which stored
     the token on the replica) can believe it is already registered. Nothing on
     the replica logs anything, because no request was made. Confirm with
     `GET /api/push/status`: `registeredThisDevice: false` while the phone thinks
     it uploaded is exactly this case.
     **Remedy: launch the app once on a build that carries this fix.** What the
     app remembers is now the token AND the server that accepted it, so every
     install carrying an older memo re-uploads exactly once, on the next launch,
     with no user action (`QuickActionDelegate` re-checks the registration at
     every launch rather than only when the Inbox or Settings tab is opened).
     Note what does NOT work on an older build, so you do not waste the attempt:
     toggling the notification mode only logs the `404`, and unpairing and
     re-pairing never clears the memo either.

     On top of that one-time re-upload, a launch that finds the memo already
     matching now asks the sending box whether it agrees: one `GET
     /api/push/status`, and the memo is dropped only when no listed row holds this
     phone's token (see "Finding this phone's row" above). The memo alone could
     never catch any of this, because all it
     records is that some box returned a 2xx, and a replica on pre-relay code did
     exactly that while keeping the row in its own config. `registeredThisDevice`
     is only the fallback for a server too old to list rows: it is keyed on the
     caller's bearer-key name, and a phone on a trusted LAN with no verifiable
     bearer is filed under a shared placeholder name, so a second such phone would
     read `true` without ever having registered. A missing answer (an older
     server's absent field, a `503`, an offline phone) leaves the memo alone, and
     the one `launch reconcile` line per launch reports which rule decided in
     `decidedBy`.
   - **The POST happened and the relay hop failed.** Then the replica logs
     `push: relay to primary failed` (bridge down) or
     `push: relay to primary rejected` (the primary refused it), and the phone got
     a `503`/4xx rather than a success.
4. Common Apple-side reasons (each logged as `apns: send failed` with the status
   and Apple's `reason`): `BadDeviceToken` usually means a sandbox token was sent
   to the production gateway (check `environment` matches how the app was built),
   and `Unregistered`/410 means the app was uninstalled. Dead tokens are pruned
   automatically so they cannot fail forever, and the prune shows up as
   `deadTokensPruned` on that letter's line.
5. In the app, Settings, Notifications names the two client-side causes: iOS
   permission denied (recoverable only in iOS Settings, since iOS asks once per
   install), and registered-but-undeliverable (the server has no key).
6. Nothing arrived from the **companion** while the Mac was away: run
   `GET /api/push/test` on it (from the Mac, `?box=companion`). `configured: false`
   means it has no APNs key of its own (see "Giving the companion its own key").
   `devices: 0` means it holds no phone rows it may use, and `reason` says which
   of these it is: no copy of the rows yet (the Mac has not sent a round since its
   experiment `companion_owns_asks` was turned on), no copy of the Mac's settings
   (the "Settings and speech vocabulary" copy is off for the companion), the
   experiment off, or a copy the Mac stopped sending (one `push targets copy: not
   used` line in the companion's log says so too). With none of these, every row
   is of a phone no longer paired. A push quiet holds is not sent by the companion
   at all (`approval push: not sent, quiet held it` in its log): quiet set on the
   Mac reaches the companion with the next round of the copy.
7. The companion answers `configured: true` but nothing arrives. `configured` only
   says it found a key file and its ids, not that Apple accepts them, so send a
   real test from the Mac (`POST /api/push/test` with `{ "box": "companion" }`) and
   read `last` in `GET /api/push/test?box=companion`. `last.sent: 0` with a
   `last.reason` means nothing was sent (no rows, quiet, a device no longer
   paired). `last.failed` above 0 means Apple refused it: `lastError` in the same
   answer holds Apple's last status and reason, and the companion's own log has one
   `apns: send failed` line per phone with them.
   `InvalidProviderToken` is a wrong key id, team id or key (an App Store Connect
   key, or one revoked in the portal); `BadDeviceToken` is a `WALNUT_APNS_ENV` that
   does not match the phone's build (TestFlight and App Store builds need
   `production`); `DeviceTokenNotForTopic` or `TopicDisallowed` is a topic that is
   not the bundle id the key is restricted to (`WALNUT_APNS_TOPIC`). `last.sent` of
   1 or more with nothing on the phone points at the phone: Walnut's notification
   settings there, and a test sent while the Mac was away is `passive`, so it lands
   in the list without lighting the screen.
8. The app's own log, which it uploads to the primary
   (`~/.local/state/open-walnut/logs/ios-client/<device>-<date>.log`, subsystem `push`), says what
   the launch decided. One `registration refresh` line per launch carries
   `authorization`, `branch` (`registering` or `not-granted`), the paired `server`,
   and the `memoServer`/`memoTokenPrefix` it found. That is enough to separate the
   three states that otherwise look identical: permission was never granted, APNs
   was asked and stayed silent (`branch: registering` with no following
   `apns token minted`), or the token was already uploaded to this exact server
   (`token already uploaded to this server (no POST)`). A `memoServer` of
   `legacy-no-server`, or one naming a different server than `server`, is the state
   that heals itself on this launch.
