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

See also [Plugin development](plugin-development.md) for the sources Get more accepts, and
[the leader switch](leader-switch.md#setting-it-up) for what a plugin that sends to your accounts
needs before it may run on another machine.
