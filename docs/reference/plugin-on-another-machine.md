# Running a plugin on another machine

A plugin can run on any machine Walnut knows (the experiment `plugin_backend_on_host`), picked under
**Runs on** on the plugin's page. This page holds the steps a machine needs first.

## Install it on that machine

A plugin you installed yourself is installed on each machine on its own: Walnut never copies its
code to another machine. If the Runs on row says its code is not on a machine, do this on that
machine, in Walnut there:

1. Open Walnut on that machine and go to **Apps**.
2. Open **Get more** and add the source you installed it from here (a Git URL, a Walnut Git share snippet,
   or an npm spec such as `my-plugin@1.2.3`).
3. Install the plugin and read the trust prompt, as on any machine: installing a plugin means
   trusting its code.
4. Come back to the plugin's page here. Under **Runs on**, choose that machine again. Walnut waits
   until that machine says it holds the code, then starts it there; nothing is asked of you while
   it stops here first.

The plugin signs in on that machine by itself: Walnut copies no password or key. The page names the
step for the plugin (for Mail: open Mail there and choose Add account).

A built-in plugin (Calendar, Mail) needs no install: it comes with Walnut. A machine whose Walnut is
too old to run a plugin says so on the row: update Walnut there first.

A plugin that sends to your accounts (Mail) may run on another machine only while Walnut can count
each of its sends once, so a retry or a handover never sends twice. A Walnut with no leader switch
counts them itself in a small file of its own data (`cache/solo-send-ledger.json`): nothing needs
setting up. One that was begun and never saw its end (a restart in between) is never sent again, and
Walnut Health says to check it by hand. Once a plugin ran on another machine, this Walnut counts its own
sends of that plugin in the same file, so a send the other machine made just before the link failed
(its "sent" never arrived) is not made again here when this Walnut takes the plugin back, also when an
agent asks for the same action again. Such a plugin's send that ended unclear here (a timeout, a server
error after it was sent) is never tried again under its id either: Walnut Health lists it to check by
hand, as it does for the other machine's. With [the leader switch](leader-switch.md#setting-it-up) set
up, its write permission counts them, and it takes over what that file holds. A built-in plugin is placed on a machine only when
that machine's Walnut stops it at the lease (an older Walnut there is refused: update it first).

## When the network between the machines fails

A plugin you installed, and every plugin on a Walnut with no leader switch, never runs on two machines
at once, also when the link fails. The machine that runs it stops it by itself after a minute without
word from this Walnut. This Walnut starts it here about 3 minutes after the link failed (about a minute
more when only the way to that machine is lost), and the row says it runs here instead, with **Try
again**. When the link comes back, the other machine asks this Walnut first and starts the plugin again
only if it is still placed there. It asks the same way every time Walnut starts on that machine and every
time the plugin is placed there anew, so a placement that machine kept from before a cut never starts it.
While the link stays up but that machine does not answer (an update of Walnut there, say), the plugin
stays there and is not run here. That machine hears this Walnut on any of its rows in Settings > Remote
Hosts (an SSH row and its host network row are one machine), so while one row's link is up, the plugin
stays there even if the row it is placed on is down. When this Walnut holds no link of its own to that
machine's daemon, it cannot tell that, and counts the 3 minutes from that machine's last report. A machine
whose Walnut is too old to ask is not given such a plugin: update Walnut there first. A machine this
Walnut has never heard ask (one that was cut off while this Walnut updated, so it still runs an older
build) is waited for instead of counted as stopped: the plugin runs nowhere until it answers, because an
older build starts the plugin again by itself when it comes back. The same holds for a plugin moved off
such a machine while it is cut off: it counts as stopped there only once that machine took a placement
without it (a reconcile that did not reach it does not count). Remove or turn off that machine in Settings >
Remote Hosts (every row of it) to run the plugin here after the 3 minutes.

With **Plugins on other machines** turned off (Settings > Experimental), every plugin runs on this
machine whatever its Runs on says; the pick is kept for when it is turned on again. A plugin whose sign-in
changed on another machine runs nowhere then, until you sign it in here again.

See also [Plugin development](plugin-development.md) for the sources Get more accepts.
