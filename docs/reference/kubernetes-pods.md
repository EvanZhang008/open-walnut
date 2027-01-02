# Task pods

A new coding task can run in a Kubernetes pod of its own instead of sharing one machine with every
other task: it has its own CPU, may install anything, and is gone when the work is done. Walnut
opens the pod, puts it to sleep when nothing runs in it, wakes it on the next message, and deletes
it with its disk two days after the task completed, once nothing on it would be lost.

Off until the experiment **Coding tasks run in your Kubernetes cluster** (`task_pods`) is on and a
backend is set up (`pods` in `config.yaml`). Machines in a cluster cost money.

A pod you keep as an ordinary machine is something else: [Kubernetes hosts](./kubernetes-hosts.md).
A task pod is such a host too, made and removed by Walnut, and left out of every list of machines.

## The parts

| Part | Where | What it does |
|---|---|---|
| The leader's side | `src/core/pods/` | Which start gets a pod (`start.ts`), open, wake and sleep (`manager.ts`), how long a step may take (`patience.ts`), an open that failed in one cluster and goes to the next (`another-cluster.ts`), the pod as a host and its copy of the repository (`host.ts`, `scripts.ts`), save and delete (`saved.ts`, `closing.ts`), reading what was kept once a pod is gone (`saved-link.ts`), where a pod's trigger checks run (`checks.ts`), a cluster taken out of the settings (`kept-backends.ts`), the clock (`watch.ts`) |
| The protocol | `src/pods/protocol.ts` | What the leader and a controller say: `open`, `sleep`, `wake`, `recover`, `close`, and the list |
| Test pods | `src/core/pods/test-pods.ts` | Pods lent to a queue of test runs, one borrower at a time |
| Is it idle | `src/providers/daemon-pod-quiet.ts`, `src/pods/quiet.ts` | The pod's own word on whether anything runs in it, and how the controller reads it |
| The controller | `src/pods/controller.ts`, `http.ts`, `main.ts` | The one program that may touch pods: the caps, the month's estimate, the token, the sleep of idle pods while the leader is away. It runs in the cluster and runs no agent |
| A backend | `src/pods/driver.ts`, `agent-sandbox.ts`, `substrate.ts` | What one kind of cluster does for the five verbs |
| The cluster | `infra/kubernetes/pods/`, for Agent Substrate `infra/kubernetes/substrate/` | The namespace, quota, machines, network policy, the controller and its permissions |
| The image | `infra/kubernetes/task-pod/` | The host image with a coding task's tools and your repositories checked out |

A cluster is one backend with one controller, its own caps and its own price; a task remembers
which backend its pod is in. A second kind of cluster is a new `PodDriver` and an entry in
`main.ts`: nothing on the leader's side changes.

A cluster taken out of `pods.backends` still holds its pods, and they cost money. Walnut keeps its row in
`local/pods/backends.json` and goes on with those pods as before: they sleep, wake, and are deleted when
their task is done; no new pod opens there, and its free test pods are deleted at once. Settings shows it as
"(removed)" until no task names a pod in it and it lists none; one that has not answered for 7 days (our
number, `GONE_MS`) and that no task names is forgotten. Give another cluster another id until then. Leave its host (`hosts.<name>`) and its token file in place until
then: without them Walnut cannot reach it. Code that looks after pods reads the clusters with `podsConfig()`.

## Which start gets one

`podStart` (`src/core/pods/start.ts`), asked once per first start, before a default workspace and
before placement by load. All of these hold: the experiment is on, the task never ran, it is an
ordinary task (no org node, routine or plugin task), its start names no host and no folder, it runs
Claude Code, it needs no Mac's tools, and the folder it would run in is a checkout of a repository
in `pods.repos`. Then the first backend with room takes it. With none (every place in use, or the
month's amount reached) the start goes where it would have gone before.

`host: "pod:<backend>"` in a start asks for that cluster first; when it has no room, the others are asked
like for any start. Any real host overrides the default.

The start waits in the start queue (`wait_for_pod`) while the pod opens, so a restart, **Cancel**
and **Start now** (which starts it on its usual machine) work as for any queued start. A pod that is
not ready 15 minutes after the cluster has it is given up. Many asked for together wait for each other before that, at most 45 minutes: eight are asked of
the cluster at once, and one the companion gives no invite yet waits for the next.

The leader is often a laptop, so each of these times counts only while it could look after the pod
(`src/core/pods/patience.ts`): not while it sleeps, no Walnut runs on it, or it has no link to any other
machine (that for at most 12 hours, or 1 when it was linked to fewer than two), and after the latest of these at least 3 minutes are left for the links
to come back. A step whose link went under it begins again; a pod its controller put to sleep meanwhile
(`leaderGoneMinutes`) is woken and the open goes on. One cluster or one machine away while others answer does
count, and is acted on. Setting the pod up has bounds of its own (`manager.ts`): 10 minutes for the newest
commits (then its copy starts from the remote's main, and its session is told), 2 for the files the task
names (those that did not come are named to it), 45 in all. The task says which of them it waits for. A new wait here uses `patience`, never
`Date.now()`: `tests/core/pods/patience.test.ts` fails otherwise, and `away.test.ts` puts the leader to sleep
under every step.

An open that fails, for whatever reason of that cluster's, goes to the next cluster with room, whichever
came first; a controller that cannot be reached is waited for 3 minutes when there is another, and so is the other one when it is asked. Only when
none opened it does the task start on its usual machine, and it says why of each. The start stays queued
all the while, so its message is sent once. What failed is deleted first. When that cannot be done then (its
controller is away), its invite is called back, so it can no longer join under the name the next pod gets,
and the minute's pass deletes it; if the invite cannot be called back either, no other cluster is tried.
`task.pod.tried` keeps where it failed and why. A pod opened again for a message (below) stays in its own
cluster, whose bucket may hold its copy: when that fails, the next message tries again.

The task's working copy is `<task folder>/<repository>` on the branch `walnut/<task id>`, at the
newest commit of `source` (or the folder's own HEAD, when that branch has commits of its own from the
last 14 days). Commits the image does not have travel from there as a pack; nothing is written to the
source checkout. Files the task names outside the repository are copied to `brought/` beside it.

## Sleep and wake

Once a minute the leader looks at each awake pod. It sleeps after `idle_sleep_minutes` with no
session open, no message waiting and no program of the task running (an idle session ends itself
first, `session.local_idle_exit_minutes`). Not knowing keeps it awake. In the pod of a done task, a program
that has run for over an hour with no terminal and under 5% of a core was left behind by it (a development
server nobody stopped) and holds neither the sleep nor the delete; on agent-sandbox, where a sleep ends it, only from 2 hours after the task was done. Asleep, there is no machine:
the home stays on its disk; `/tmp`, running programs and what was installed outside the home (apt
packages, `/etc`) do not.

A message to its session, from anyone, wakes it: the message stays in the session's queue and goes
once the pod is linked. At the cap a wake waits for a free place, and the task says so. Opening a chat, or
anything else a page reads, wakes none (next section).

Two things keep a wake from standing still. The home's claim is `ReadWriteOncePod` and each pod has an
SELinux level of its own (`agent-sandbox.ts`), so the disk is mounted with that level; otherwise a machine
with SELinux (Bottlerocket) writes a new one on every file of the home before the container starts, up to
half a minute. That takes Kubernetes 1.27 or later and a CSI driver with `seLinuxMount: true`; where the
driver takes no `ReadWriteOncePod` claim, name `ReadWriteOnce` in `config.json` and a wake is only slower,
as it stays for a pod opened on such a claim. And what cron keeps up every
minute inside the pod, such as a model proxy, starts with it (`entrypoint.sh`), not at the next full minute.
While a pod wakes, its cluster is read about every second (`WAKE_POLL_MS` in `status.ts`), so Walnut links to
it as soon as it is up; it is not dialled before, since a dial to a machine that is down hangs for half a minute.
Until the link is there the cluster is asked again every 15 seconds: a pod that slept again, crashed or went
meanwhile is woken or made again at once, never dialled to the end of the wait.

### Reading a pod that sleeps

Nothing on a pod that sleeps changes, so its conversations are read from the copy its sleep left outside the cluster
("The copy outside the cluster" below), at once and as the newest there is (`src/core/pods/asleep-copy.ts`).
`task.pod.rest` names that copy by its SHA-256. It is set only when the copy was packed after the last thing any
session of the pod did, and not when the pod:

- did work while the leader was away, and its controller put it to sleep (`unseen`);
- was up with no link since the copy (`bucket.behind`): a turn it began by itself was told to nobody.

It is taken off before the pod may be linked again, since a message may reach it from that moment on. The leader
fetches the copy once for each sleep into `cache/history-pods/` and checks its hash. With no such copy (a backend with no
bucket, one of the cases above) a page shows what was read last, says when that was and that newer messages may be on
the pod, and wakes nothing.

A pod that is gone with its disk, and whose files were not kept here, is read from its copy in the same way: nothing
newer is left anywhere.

| What a page asks of a pod that sleeps | Answer |
|---|---|
| The chat, its older pages, subagents, workflow runs, on the web and the phone | From the copy |
| Changes | From the copy, as the session recorded each edit. Comparing with git says that the pod is asleep |
| A file the task left in its directories, outside any repository | From the copy's other part, fetched when one is opened |
| Any other file, a folder in Files, a terminal | Says at once that the pod is asleep and that a message wakes it |
| Usage figures | None until it is awake |

### What a pod that goes does to the health alarms

Walnut stops pods all day, so a stop is never a fault. The calls that stop one (`sleep`, `setAside`,
`close` in `src/core/pods/client.ts`) say so first (`src/core/hosts/planned-link-end.ts`): the link that
drops with the pod is logged at info with `planned: "ending"` and stays out of "Host link keeps dropping".
A link that drops with no such call, on an awake pod, warns and counts as on any host. When a pod's host row
is gone, every alarm and gauge that names it goes within a minute
(`src/core/health-monitor/gone-hosts.ts`); a pod asleep keeps its row and its alarms.

### Shared memory

A container's own `/dev/shm` is 64 MB, and Chromium keeps the pictures of a page there: started without
`--disable-dev-shm-usage` (Playwright passes it by default), one page with four busy panes fills it within a
second and crashes. Playwright's WebKit keeps its own in anonymous memory and never uses `/dev/shm`.

- **agent-sandbox**: 2 GB of memory (`shm` in `config.json`'s `spec`). What is in it counts in the pod's
  memory limit, and is gone after a sleep, like `/tmp`. A pod opened before this gets it at its next wake.
- **Agent Substrate**: a `durableDir` in the template, the one plain volume Substrate has for this. It takes no
  size, so it has no limit of its own; what is in it is in the snapshot. A pod opened before this keeps its 64 MB, since
  an actor given another template starts without its files.

### Asleep without the leader

The leader's computer may be asleep or off. Then the controller does this part by itself, by the same
minutes: the leader names `idle_sleep_minutes` with every look, and the controller keeps the last number it
heard (told none, by a leader older than this, it puts nothing to sleep). The number is Walnut's own (30 where none is set), not the cluster's: change it in `config.yaml`,
under the backend, and the controller has it a minute later.

- **Who judges.** The pod itself (`src/providers/daemon-pod-quiet.ts`), every 5 seconds, since only it
  knows. At work are: a turn, a message not answered yet, a permission that waits, a background command or
  subagent, an agent team, a wakeup or /loop, a session of another engine, a command run there for another
  machine, and any program that is not Walnut's own. What cannot be told is at work. A session that rests
  between turns is idle: its process gets the usual stop and its conversation goes on after the wake.
- **How the controller reads it**, with no new permission and no way into the pod. On agent-sandbox the pod
  writes a file while it is idle, and a small second container (`walnut-quiet`) is ready only without it, so
  the pod list says it. A pod opened before this gets that container at its next wake. On Agent Substrate the
  controller asks the actor over the router, on a port only its own identity reaches.
- **When.** After 5 minutes with no word from the leader, a pod idle for its minutes sleeps. Idle 30 minutes
  longer than that, it sleeps though the leader was heard, if the leader fell silent for 3 minutes or more
  meanwhile: a laptop that wakes for moments asks, and never counts the minutes to the end. (`LEADER_AWAY_MS`, `LEADER_LATE_MS` in `src/pods/controller.ts`.)
- **What stays awake.** One at work, for as long as it works, and one that cannot say (its Walnut server is
  older than this): there is no time after which every pod is put to sleep. `monthUsd` stops new pods, not these.
- **What is kept.** The pod's own disk or snapshot holds all of it. The copy outside the cluster (below) is
  made by the leader, so work that ended while it was away has none until the leader is back: it then wakes
  each such pod once (`unseen`), reads how its sessions ended, makes the copy, and lets it sleep again.

The controller never wakes a pod: that is the leader's, for a message or a person.

### Triggers of a pod that sleeps

A trigger's check runs on the clock of the Walnut server of its host, and a pod that sleeps, was lost or is
deleted has no clock. So a check written in a pod runs on the **checks machine** (`pods.checks_host`): one
small host in a cluster that never sleeps and serves the pods of every cluster (`src/core/pods/checks.ts`).
It is so from the moment the check is armed, never moved at a sleep: the controller puts pods to sleep while
the leader is away, and a lost pod says nothing first.

- **What it has.** The task's `$WALNUT_TASK_DIR/triggers` folder at the same path, 5 MB at most (our number,
  `FOLDER_MAX_KB`), and the tools of the pods' image. It is copied when a check is tested, armed or changed,
  after each turn and before each sleep. No checkout, nothing the task installed, no other file of the pod.
  `trigger_test` from a pod runs there too, so its author sees at once what is missing.
- **As whom.** The same account name as in a pod, with the same network rules or narrower (`checks.yaml`:
  ports 443 and 80, no private network, no metadata address, no other pod), no cluster token, no cloud
  identity, no sudo, and none of the user's notes or memory. No plugin sees the machine, so none leaves a key there. A check's `walnut` calls act for the task that
  wrote it, as they do from its pod. So it reaches nothing there that it could not reach from its pod. Of the
  sessions on other machines only those on a task's pod may put a check there. All tasks' checks share the
  machine and its account: one can read another's script and make `walnut` calls in its name. So a script holds
  no secret, the prompt a fire delivers is never sent there, and a host the user refused to any task that may have a
  script there is refused to every check there (`hosts/host-exec-grant.ts`).
- **A check that must read the pod itself** (its checkout, a build's output): nothing in a sleeping pod changes,
  so such a check has nothing to find until the pod wakes. Its author names the pod as `host`, and the answer
  says that it stops while the pod sleeps and that a `wait_until` must stand beside it, which does wake the pod. Once
  the pod sleeps with a check due, the task above is told, once for the trigger (`routines/host-away.ts`).
- **With no checks machine**, or while it is not connected as the check is armed, the check runs in the pod in the same way, and is said and told the same.
- **What shows it.** `trigger_list` has `notChecking` in place of the next check, and so do the task's trigger
  card and Routines, for a pod that sleeps and for any host out of reach for 5 minutes. A host that stays
  on and is out of reach for an hour is told to the trigger's team; a laptop, after a day.

Nothing else that wakes a task runs in its pod. A routine's clock stays on the leader for a task on a pod
(`clock-placement.ts` leaves pods out). A `wait_until`, a reply, a message and a notice are the leader's, and
wait in the session's queue while the pod wakes. A session's own wakeup or `/loop` keeps its pod awake until it is over. With the
leader's computer asleep the checks go on, and a fire is delivered once it is back, as any message to a pod.

## Test pods

A build host with a queue of test runs may use pods of the same cluster instead of its own CPUs. They are
ordinary pods with no task: opened by the controller, counted in the same caps and month, asleep after the
same idle minutes with their checkouts and packages on the disk.

| Op | What it does |
|---|---|
| `test_pod_get {"for":"<this run>"}` | Never waits. `ready` with the pod's host name; `starting` (yours, ask again with the same words); or `none` with why: run the test elsewhere |
| `test_pod_return {"for":"<this run>"}` | Free for the next run |
| `test_pods` | Which there are, who has each, and what they cost this month |

They open in the cluster where an hour of one costs least (`rates` of its controller) and has room; one asleep
in a dearer cluster is deleted and opened again there under its name. Nothing on a test pod is anybody's, so it
is never brought back from a snapshot or a copy: one that crashed, failed or lost its disk, or that did not wake
twice in a row, is deleted (while fewer than 8 are on their way), and the pool (`pods.test_pods`) opens another under its name.

On agent-sandbox they have machines of their own (`tests` in the controller's `config.json`, the NodePool
`walnut-tests` in `tasks.yaml`): Spot, which the cloud sells for less than half and may take back with two
minutes' notice. While there is no Spot the same request takes an ordinary machine, so no test waits. The pod of
a task never runs there: its spec names the pool `walnut-tasks`, which has ordinary machines only, and does not
tolerate the other's taint. When a machine is taken back, what ran on it ends, and the cluster makes the pod
again on another machine with the same disk; `test_pods` says `waking` until it is linked again. A test pod does
not carry `karpenter.sh/do-not-disrupt`, as a task's does: with it the pod stays until the machine is cut off, and
its disk is bound to the dead machine for 6 minutes more. The NodePool's `budgets` keep a running one from being
moved for any other reason. A borrower
asks again with the same words and gets the same pod. An existing test pod moves to these machines with its
next wake. An AWS account that never used Spot needs the service-linked role `AWSServiceRoleForEC2Spot` first
(`aws iam create-service-linked-role --aws-service-name spot.amazonaws.com`).

At this month's line for tests (below) none opens, wakes or is lent, `test_pods` says why in `stopped`, and a test
that runs goes on to its end.

One borrower at a time. The run itself goes over Walnut's link to the pod like to any host (`host_exec`,
`host_copy`), so with the leader's computer away none can be asked for. One in which nothing ran for half
an hour is taken back. A test pod keeps nothing of anybody's: it may be deleted at any time it is free.

## The copy outside the cluster

A pod's disk is in one zone of one cluster. So that a pod can be made again when its disk is lost, after
each turn of its session (when it was quiet 45 seconds) and before each sleep the leader has the pod pack:

- `talk`: its conversations (`~/.claude/projects`, `~/.codex/sessions`);
- `work`: for each repository in the task directories, and each of the image's own in `~/repos` something
  was done in, the commits a new clone of it (or the image) would not bring, those only a tag names too (a
  bundle), where each of its branches and of the tags made in it points (`heads`, `tags`), its stashes, what is not committed (a patch, and which of it is staged), and the files git
  neither tracks nor ignores; and the task directories' files outside any repository. Never packages,
  caches, ignored files, or Walnut's own data (notes, memory).

A commit is left out only when it is on the main branch of the address the repository is cloned from, or
below where a task's own copy began. Any other branch there can be deleted before the copy is needed, and
no other remote is asked when a pod is made again; a checkout cloned from a folder of the pod is followed
to where that one came from. A repository whose clone here names no main branch has its remote asked, at each
save, which branches it has then. One whose commits come to more than 2 GB, or have no room on its disk, is
copied without them, and the task's record says so. One that cannot be read whole here is named there too. A tag is copied unless the image came with it or its
remote has it as it is here; while the remote does not answer, one that was fetched counts as made here. Put back, a repository
that lacks what its saved commits stand on gets it from that address (all of its history when it was cut), then
from the image's checkout. Every branch and tag in the copy then points where it did, also where the new
checkout had made one of that name at its own start (`main`, the task's branch); one that cannot be put back
is named on the task with the commit it was at. A checkout on a branch with no commit yet comes back on it, with
its files. Where a copy's own commits begin (`walnut.base`) comes back too, not where the new checkout begins: what
a session hands over starts there, and would else hold a lead's commits, or its own that landed before.

A restore cut off with its machine is run again from its start: each file is put in place whole, and what a
checkout was left with half done is written over. Nothing of the task runs before it has ended.

A file named `.env` that git does not ignore is among them, as it is in the leader's own copy before a
delete. A part whose file is the same as last time is not sent again; one that could not be packed whole
leaves the copy before as it is, and the task's record says what is missing. Each goes up with an address the
controller signs for that one file and fifteen minutes; the pod holds no credential, and the leader no
cloud account. A task whose pod is gone with nothing kept on the leader (its disk was lost, not deleted)
is opened again from this copy on the next message, over a new checkout of the newest main. The disk counts
as lost when the pod's Sandbox is gone, when its claim reads `Lost`, or when the cloud answered an attach with
`InvalidVolume.NotFound` twice, a minute or more apart, and nothing else since (AWS; the controller's role reads events for this): then what is
left of the pod is deleted first. A disk that is only slow, or in a zone that is down, is waited for. What came
while the leader's computer was away is copied once it is back (Asleep without the leader).

A trial that breaks a pod on purpose (deletes its disk, cuts a restore) runs in a task with the tag `trial:pods`
(`task_create` with `tags: ["trial:pods"]`): how long its messages wait stays in the log line "message delivered" and
does not ring the alarm `pods.slow_wake`. The trial reads its own waits there.

The controller's `config.json` takes `save: { bucket, region, prefix?, endpoint? }`; its identity needs
`s3:PutObject` and `s3:GetObject` on `<bucket>/<prefix>*` (prefix `pods/`), on EKS with Pod Identity for
the service account `pod-controller` of `walnut-pods`. `endpoint` is an S3-compatible store that is not
AWS (https), with `{bucket}` in its host or not; its keys then go in the controller's environment
(`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`). Keep the bucket private, encrypted, and expire what is
in it (for example 180 days after its last write), and keep older versions for a few days: only
the newest is ever read, so a bad one can be put back by hand. A controller without `save` keeps no copy.

### An earlier copy, taken back

Each save replaces `talk.tgz` and `work.tgz` under `<prefix><pod>/`, and the bucket keeps what it replaced
(7 days with `setup-aws.sh`: `NoncurrentDays`, ours to change). It needs an identity that may read the
bucket's versions; a pod has none, so this is done on a machine that has.

```
aws s3api list-object-versions --bucket <bucket> --prefix pods/<pod>/ \
  --query 'Versions[].[LastModified,Key,VersionId]' --output text | sort
aws s3api get-object --bucket <bucket> --key pods/<pod>/work.tgz --version-id <id> work.tgz
mkdir earlier && tar xzf work.tgz -C earlier
```

Take the newest version from before the moment it was lost. In `earlier/`, each `repos/<n>/` is one repository
(`path` says which): `commits.bundle` its commits, `changes.patch` and `staged.patch` what was not committed,
`new.tar` the files git did not track. `files.tar` has the task directory's other files. In a clone of that repository:

```
git bundle list-heads earlier/repos/1/commits.bundle
git fetch earlier/repos/1/commits.bundle '+refs/heads/<branch>:refs/heads/kept'
```

`talk.tgz` holds the conversations the same way. Then bring what is needed to the pod with `host_copy`.


`closing.ts` is the only code that deletes a pod. It goes on with the experiment turned off, since a pod
that is there costs money. `pods.delete_after_days` (default 2) after its task
completed, and only when all of these hold:

- no checkout on it has an uncommitted change, a stash or an unfinished operation;
- every commit on it is elsewhere: on its remote after a fetch, or at `source`, by hash or by content.
  By content means file by file: each file's change landed there exactly, in one commit or several; or the
  commit itself did (same title, written in the same second) with the same lines added and removed in the
  same order, and only the lines around them different, since others had changed those first (where in the file
  they stand is not compared). One line more, less or other keeps the pod, and its reason names the commit it
  landed as. So do two commits on the pod alike in all of this, and commits of one file that landed joined into
  one, or one file's change that landed in parts: none of these can be told from work that is lost;
- every transcript, and the files the task delivered, are copied to the leader
  (`pods-saved/` in its data folder) and match by SHA-256.

One that does not hold keeps the pod, says why on the task and in Settings, and is looked at again
every 6 hours; one whose cluster or link was away, or in which something runs at that moment, is looked at again after 10 minutes,
with no word to you until that lasted 6 hours. A pod woken for the look gets up to 5 minutes to fall quiet first, since a wake starts
updates of Walnut's own programs there.
Reopening the task cancels the deletion. Once a pod is gone, its conversation,
files and what the Changes page shows of it (`saved-changes.ts`) are read from the leader's copy (never while its row is in `hosts`, awake or asleep: the pod may
have gone on since), and a new message to the task opens a pod again: the kept
files are put back and the conversation goes on, in a new checkout of the newest main. Deleting a task never deletes its pod's disk:
the pod only goes to sleep.

A test run's task (`src/core/test-run.ts`) is Walnut's own to delete, conversation and all, so its pod waits
for no days and no check: it goes with its disk once the task is done, and always before the task does,
for nothing would delete it after.

## Files many pods need

A program a plugin installs on every machine, or the newest commits of the repository, is the same for
every pod. With a bucket (`save` above) such a file of 1 MB or more goes up once, under its SHA-256
(`<prefix>files/<sha256>`), from the machine that holds it; each pod fetches it with an address its
controller signs, and checks it (`src/core/pods/shared-file.ts`). What the leader itself uploads goes in
parts of 2 MB, each a file under its own SHA-256, which the pod joins: some networks cut a long encrypted
upload at random, and only the part that was cut is sent again. Without one, or when the bucket refuses,
the leader sends it over its own link, two at a time.

A pod's own Walnut server (about 90 MB packed, a new one with each release) comes from the bucket as well,
at an update and at the first look at a new pod. A connected machine of the cloud that runs that build, another pod first, packs its own copy
into the bucket once per build and cluster; the pod unpacks it and takes it only when its SHA-256 is that of
the leader's own copy (`src/core/pods/shared-build.ts`). While none runs it yet, the leader puts what
changed since the pod's build there, once for all pods on that build; with no bucket each pod is sent it
over the link. It is not in the image: a release comes several times a day, an image far less often.

Of the pods that come due together
three are updated at once and the rest wait on the build they run (`src/core/pods/update-turns.ts`).
A test pod is updated once a day at most (`TEST_POD_UPDATE_EVERY_MS`), counted from when its build was first
seen on it, and only while no test runs there: an older server runs tests as well, and a release comes
several times a day. One that lacks a capability this server needs is updated at once.
A pod too old to say that it is idle (Asleep without the leader) waits neither for that day nor for the usual
2 hours of running, once: it takes the next turn.

## A machine that dies or goes silent

Tried on real machines, in the middle of a turn (2026-12-31). While its machine does not answer, a task's pod reads
as `waking` with the reason, never as awake; that time does not count as idle. (An idle pod on agent-sandbox is the
exception: it is not ready by design, so Kubernetes has nothing more to say of it, and nothing runs in it.)

What the task shows meanwhile: the reason ("Its machine stopped answering", "Its machine was lost") and then the step
it is at, over the composer of its chat, on its status line and in Settings, until the pod is up again. The task's
record holds it as `pod.down` (`core/pods/types.ts`), so a step's own words never replace it. While it stands, the
chat draws neither the notice of a host out of reach nor the line that the agent is working. The controller says
`machine: silent | lost` only while its cluster does; what comes after that is the leader's to remember. A cluster
is read once a minute, so the first word comes up to a minute after its controller knows.

| | agent-sandbox | Substrate |
|---|---|---|
| Power cut | 17 minutes | 3 minutes |
| Network cut, and it stays away | 19 minutes | 12 minutes |
| Network back after 6 minutes | 10 minutes | 9 minutes |

- Kubernetes gives a silent machine 5 minutes, and the machine is ended about 2 minutes later. A shorter gap
  costs nothing: the same pod goes on.
- On agent-sandbox the new pod has the same disk, with all that was written to it. A machine that never said it let
  go of the disk makes the cluster hold it back for 6 minutes (Kubernetes' own limit), and then it is taken by
  force. So a disk is waited for, and never given up for the copy, which would be older. The copy is for a disk
  that is gone.
- The task never runs twice at once. A silent machine goes on working, so nothing new starts before it was ended,
  or was heard to have stopped the old pod: on agent-sandbox the new pod has the old one's name, and its
  disk is for one pod only; Substrate goes back to a snapshot only after the machine ended the old one, or is no longer listed.

## Permissions

The controller's service account may, in the namespace `walnut-tasks` only, create, list, change and
delete sandboxes, list pods and claims, delete claims, and write and delete join secrets (it cannot
read one). It has no cloud credentials. It listens on its own pod's loopback; the leader reaches that
through a second container, an ordinary Walnut host, which mounts neither the permission nor the
token. The token is made on the leader's machine (`local/pods/<backend>.token` in its data folder) and
the cluster holds only its SHA-256, so a shell anywhere in the cluster cannot open or close a pod. The
file views refuse it and the plaintext backup mirror leaves it out.

The checks machine is a namespace of its own (`walnut-checks`) with less than a task pod: see Triggers of a pod
that sleeps. It is not in the controller's pod, whose link the leader's token passes through.

A task pod has no cluster token (`automountServiceAccountToken: false`), nothing reaches it, and it
reaches the internet and DNS but not the machine's metadata address, other pods or private networks
(the network policy in `tasks.yaml`; the cluster must enforce network policies). Inside, the task is
root through `sudo`.

## Setting it up

1. Install [agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox) in the cluster
   (Kubernetes 1.25 or later).
2. Build and push the images: `infra/kubernetes/task-pod/build.sh <registry>/walnut-task-pod:<tag>
   <name>=<checkout>[@<ref>]`. It also builds the host image, `<tag>-host`, for the controller's link.
   Each repository goes in with all its history (what a cut checkout lacks comes from its origin), so
   git shares it with a task's copy at once and only newer commits travel. `DEPTH=<n>` keeps the last
   n commits instead, and then git copies them in full for every task.
3. Make the token on the leader's machine:

       umask 077; mkdir -p ~/.open-walnut/local/pods
       head -c 32 /dev/urandom | od -An -vtx1 | tr -d ' \n' > ~/.open-walnut/local/pods/<backend>.token
       shasum -a 256 ~/.open-walnut/local/pods/<backend>.token

4. First name `k8s-pods` as the `host` of the backend in `config.yaml` (step 5), so that no plugin takes it for a
   machine that runs sessions and leaves a key there; when it joins again after its disk was lost, remove its old row
   first, or it joins under another name. Then Settings > Remote Hosts > Add a machine, named `k8s-pods`, and within its 10 minutes
   `TASK_IMAGE=... LINK_IMAGE=... INVITE=... TOKEN_SHA256=... infra/kubernetes/pods/install.sh`.
   The caps and prices are in `infra/kubernetes/pods/config.json` (`CONFIG` names your own).
   Where machines reach the internet through a paid NAT gateway, let them reach the image registry
   without it first (on AWS a free S3 gateway endpoint: each new machine pulls about 2 GB).
5. In `config.yaml`:

       pods:
         backends:
           - { id: agent-sandbox, label: k8s cluster, host: k8s-pods, idle_sleep_minutes: 15 }
         repos:
           - name: marina
             url: https://github.com/acme/marina
             source: { host: devbox, path: /src/marina, ref: refs/heads/main }
             setup: npm ci   # goes on beside the session, which is told how to wait for it
             instructions: Hand your commits back with ...

   and turn the experiment on.
   Through `PUT /api/config` (an agent, the CLI) send only the entry you add or change: `backends` go
   by `id` and `repos` by `name`, the others stay, and `remove: true` with the name takes one out.
6. The checks machine (Triggers of a pod that sleeps): first `checks_host: checks-box` under `pods`, so that it is
   marked as it joins and none of the user's data goes there. Then Settings > Remote Hosts > Add a machine, named
   `checks-box`, and within its 10 minutes `TASK_IMAGE=... INVITE=... infra/kubernetes/pods/install-checks.sh`.
   It asks for a tenth of a CPU and 512 MB (1 GB at most), and runs on the controller's machine when there is room. A machine
   that was there before cannot be made the checks machine: remove it and let it join again.

`config.json` of the controller:

| Key | Meaning |
|---|---|
| `maxAwake`, `monthUsd` | At most this many awake (200); no new pod from this month's estimate on (5000, for tasks and for tests each). A pod that exists still wakes, and its disk is still paid for, so a month can end above it |
| `awakeUsdPerHour`, `keptUsdPerGbMonth`, `fixedUsdPerMonth` | What the estimate is made from: your prices |
| `tests`, `testsUsdPerHour` | The machines of test pods (a node selector and tolerations in place of `spec`'s) and their price; both or neither. Without them tests run where tasks do |
| `tailMinutes` | How long a machine is paid for after its pod left |
| `spec` | The Sandbox a new pod is made from: image, size, disk |

### How many at once, and what stops them

None of these is a limit of agent-sandbox or Kubernetes. All but the last are Walnut's own, to stop a
runaway, and each is changed where it stands:

| What | Now | Where |
|---|---|---|
| Pods awake at once, per cluster | 200 | `maxAwake` in the controller's `config.json`, then `install.sh` again |
| The same, held by the cluster | 230 pods, 920 vCPUs | the `ResourceQuota` and the `NodePool` in `tasks.yaml` |
| A month, per cluster | $5,000 for tasks, and as much for tests | `monthUsd` in the controller's `config.json` |
| A month, every cluster together | $5,000, and the user is told at $1,500 | `pods.month_stop_usd` and `pods.month_tell_usd` in `config.yaml` |
| Of it, coding tasks | $2,000: then no new pod opens for a task | `pods.tasks_month_stop_usd` in `config.yaml` |
| Of it, pods that run tests | $3,000: then none opens or wakes | `pods.tests_month_stop_usd` in `config.yaml` |
| Machines on the host network, pods asleep too | 1,024 | `MEMBERS_MAX` in `src/providers/net-config-core.ts` |
| Pods on their way in at once | 256 open invites | `MAX_OPEN_INVITES` in `src/core/net/net-store.ts`; the cloud companion keeps them, so it counts once the companion runs that build |
| Machines a plugin's hub port is open to | 2,048 | `MAX_HUB_GRANTS_PER_PLUGIN` in `src/core/hosts/hub-port-grants.ts` |
| The cloud account's vCPUs | your quota | ask the cloud (AWS: Service Quotas, `L-1216C47A`) |

The estimate is the controller's own count of time at these prices, kept in the cluster (the config map
`walnut-pods-estimate`). It is no bill: traffic and models are not in it. The prices in the repository's
`config.json` are those of us-east-1 on 2026-12-31: $0.22 for an ordinary `m6a.xlarge` with its EKS Auto Mode
fee, disk and threat detection, and $0.13 for the same on Spot, a little above what it cost that day. A test pod is always
counted at the Spot price: the controller may not read machines, so hours on an ordinary machine while there was
no Spot are counted too low, by about $0.09 each.

Tests and tasks are counted apart, so tests never keep a task from its pod: what tests that were already running
cost beyond their line is not held against tasks, and the month can end that much above the stop. Where neither
part is set they are two and three fifths of the stop, and tasks have all of it where no pods run tests. A
cluster's `fixedUsdPerMonth` counts as the tasks'.

## Agent Substrate as the backend

[Agent Substrate](https://github.com/agent-substrate/substrate) (v1.1.0) runs a task's pod as an
actor inside a warm worker pod. Asleep it is a snapshot in object storage, memory and files, so its programs go on after a wake. It is a cluster of its own beside an agent-sandbox one:
its own controller, caps and price, and `{ id: substrate, host: k8s-pods-substrate }` in `backends`.

| | agent-sandbox | Agent Substrate |
|---|---|---|
| Kubernetes | 1.25 or later | 1.37 on EKS, and a kernel of 6.7 or later |
| Asleep | a disk; programs ended | a snapshot; programs go on |
| Its machine goes away | a new pod on the same disk | back to the last snapshot; what came after is lost |
| Machines | one per awake pod, none when all sleep | one per awake pod and `workers.spare` more, `workers.idle` when all sleep; Substrate's own programs keep one machine |
| Network | anything the policy lets out | names on ports 443 and 80; no UDP, no SSH |

What `src/pods/substrate-driver.ts` adds to Substrate, which never saves an actor by itself:

- every awake task pod is saved each `saveEveryMinutes`, a new one after 10 (its setup is over by then);
  never a test pod, which is made anew when it is lost. A save is a suspend and a
  resume: the pod stands still while its snapshot is written to the machine's disk, and its
  connections drop, so its host reconnects after each one. The upload goes on behind it
  (`--snapshot-upload-delay` in `eks.patch`). A sleep is a save too, so `idle_sleep_minutes` is short.
  Measured with one checkout of this repository, its packages and 1.5 GB of memory in use, on the
  machines of `nodes.yaml`: 8 seconds still for a save, 3 to 7 to fall asleep, 7 to wake where a machine is ready
  and about 2 minutes where one has to start. On a disk of 125 MB/s a save took 72 seconds;
- a save that fails, or has not ended after 3 minutes, is said at once (`unsaved` in its view), while the pod still
  runs: the leader logs `pods: a pod is not being saved` and the alarm `pods.save_failed` rings;
- a pod on a worker that is shutting down is moved to another before that worker ends;
- a machine can die and stay listed (no power, or it answers nobody). Kubernetes then keeps its worker's pod
  for the whole grace hour, and Substrate calls what ran there running. The controller looks at each pass: a
  worker's pod that was told to end (5 minutes after its machine went silent) and has had `Ready` off for 3
  minutes, with `ContainersReady` still on (a worker that ends as it should has both off), is on a dead machine.
  What is still asked of that machine is ended, the pod is taken out of the pool (its label
  `ate.dev/worker-pool`), and Substrate says within seconds that the task's pod was lost;
- Substrate goes back to a snapshot, or deletes a pod, only after it told the pod's last machine, and a silent
  one lets that call hang. Each try ends after a minute and is made again until the cluster has dropped the
  machine, about 10 minutes after it went silent. So a silent machine costs its task about 11 minutes, and a
  machine that lost its power 2 to 6;
- a wake that has not ended after 4 minutes (`WAKE_STILL_MS` in `substrate-driver.ts`, our number; a good one takes
  under a minute) is given up: a sandbox that waits for itself never ends, and asking again goes to the same machine.
  Its worker is taken out of the pool, so Substrate calls the pod crashed, and is ended some minutes later, once
  another worker is ready. The pod wakes once more on another machine. When that stands still too, the snapshot
  is of no use (`unusable`): the pod is made again from its copy, and the snapshot is set aside. One cause is known and mended: see `gvisor.sh`, which gives new pods a gVisor without it. To look at such
  a wake while it stands still: `kubectl exec` of the worker's own `runsc debug -stacks`;
- a snapshot can also start without its programs, files kept: Substrate does that when no worker it may use
  has the gVisor the snapshot was taken with (`kubectl ate update actor --worker-selector`, and a pool whose
  `SandboxConfig` lists another version). Walnut never does it by itself;
- `recover` takes a crashed pod back to its last stored snapshot (the leader asks for it by itself),
  after up to 5 minutes for one still uploading.
  One lost before its first save is `lost`: its template's snapshot would bring back an empty pod. So is
  one whose snapshot is no longer in object storage, which Substrate finds out only when it reads it for a
  wake; the leader then clears it away and makes the pod again from the copy outside the cluster. A
  snapshot that only could not be read is tried again;
- a pod is `sleeping` until its snapshot is in object storage, and keeps its machine that long (seconds). A
  message then wakes it at once from what is on the machine. After 5 minutes it counts as asleep;
- the driver writes down when each snapshot was begun (`snapshots` in the config map), and says it of a pod
  that was lost (`savedAt`). When its machine went before the newest one was stored, only an older one is
  left. The leader then compares that time with when the copy outside the cluster last changed (`newerOf` in
  `bucket.ts`), both by the controller's clock, and writes what it chose on the task (`pod.back`) before it
  does anything, so a restart goes on with the same choice:
  - the copy is whole and surely newer: the older snapshot is set aside (a tag `old-<time>-<pod>`, deleted
    after `keepOldDays`; the driver finishes one that was cut short), and the pod is made again
    from the copy;
  - the snapshot is surely newer: the pod goes back to it;
  - it cannot be told, or the pod could not be made again (its repository or its cluster opens none, the
    snapshot could not be set aside): the pod goes back to its snapshot, and the copy is unpacked beside it in
    `walnut-copy-<time>` in the task's directory (so later copies hold it too), before a newer copy can take
    its place. A message waits for that, 10 minutes at most.

  Its sessions are told what is gone, with the message that waited or else in front of their next one. A
  pod asleep and whole always wakes from its snapshot. An older snapshot that
  was set aside cannot be opened from Walnut: the pod made after it joined with a new identity, and Walnut no
  longer knows the one in the snapshot (seen on a trial pod, 2026-12-31: it ran, and never linked). What only
  it has are files outside the repositories and the task directory, and running programs. For an earlier
  conversation or commit, see "An earlier copy, taken back" above;
- the number of workers follows the awake pods (`workers` in `config.json`): one each and `spare` more,
  and `idle` of them when all sleep. Karpenter makes a machine for a worker that has none and gives an empty one
  back (`nodes.yaml`). A pod that needs a machine first says so and waits up to 8 minutes for it.
  Those that wait are looked after together, every 2 seconds, first come first;
- a machine without a pod's image takes a minute to get it. A throwaway actor brings each free machine
  the image of the template in `config.json`, then of every other one a pod still uses, since a sleeping
  pod keeps the template it was made from. It gives its machine to a pod that waits, unless it is bringing that pod's
  own image;
- a pod that is being saved keeps its worker: between suspend and resume that worker is free to
  Substrate, so nothing else is started in those seconds;
- workers go only after `downAfterMinutes`, idle ones first, and never while a snapshot is still
  uploading from their machine;
- `workers.spare` and `workers.idle` are our own numbers, not Substrate's: change them in `config.json` and
  run `install-controller.sh` again. `idle` is 0 unless you set it, and then the first pod to wake after all
  slept waits for a machine and its image, a minute or so (63 to 67 seconds, measured). With 1 a machine with
  the images stays for it, day and night: at most the price of an hour (`awakeUsdPerHour`) times 730 more a
  month, about $250 at $0.35. The estimate does not see it, so add it to `fixedUsdPerMonth`.
  A machine that reaches its age (`expireAfter` in `nodes.yaml`, 20 days) leaves no gap: Karpenter makes no
  other one first, but a worker pod may not be disrupted (`pool.yaml`), so the machine stays until that pod
  goes. A kept one may so grow older than that. Then delete its worker pod while all sleep, for a new machine:
  Substrate's node program cannot start again on an expired one;
- a change cut short is finished on the next pass: Substrate leaves an actor half way when the
  program that asked for it ends.

A task's id must fit in its pod's name unchanged, since Substrate keeps nothing else about an actor.
An actor has no environment or secret of its own, so its main process (`walnut-actor.py`) waits for
the join invite on a port only the controller's identity reaches. It has the six Linux capabilities
the host image needs (`template.yaml`); no other container gets them. Its traffic leaves through
Substrate's gateway, which `pool.yaml` keeps off the cluster's API and private networks. The
controller may handle the actors of one atespace, list workers, set how many there are, and write one
config map.

**The limits are ours, not Substrate's**: `maxAwake` (pods awake at once) and `monthUsd` (no new pod
from this estimate) in `config.json`, set by running `install-controller.sh` again, and
`MAX_WORKER_CPUS`, set by running `install-nodes.sh` again. They only stop a runaway. The one limit from outside is the AWS account's
quota of on-demand CPUs, which AWS raises on request. A task gets 4 CPUs and 12 GB (`deploy.sh`,
`template.yaml`), enough for this repository's whole type check.

### A machine lost in the middle of a turn

The state a pod goes back to can be older than a message its session took since: the message has left the
queue on the leader, and the pod knows nothing of it. This holds for a snapshot, and for a pod made again
from its copy on any backend. So (`src/core/pods/sessions-back.ts`):

- each message a pod's session took is kept on the leader for a day (`local/pod-messages/`, at most 200 a
  session). A command such as `/compact` is not;
- once the pod is back, its Walnut server is asked for each one from after that state, and those it has not
  got are queued again under their own line id. Claude Code runs an id once;
- a pod can go down by itself on a machine that is fine, above all when it reaches its memory limit. Its sessions
  are told so in the cluster's own words, and that the programs in the snapshot run again: told only that the
  machine was lost, a session starts the same work again and the pod goes down again within minutes;
- the word of an earlier loss is not sent again with the next one;
- a session that was at work goes on without being asked. It is told first that how far it got is not
  certain, and to check what must not be done twice;
- its old CLI is started again on the conversation (`--resume`), and what the leader had read of its stream
  is forgotten, since that stream is shorter now;
- with nothing kept anywhere, the session reads as failed and its task goes back to its owner.

Until then the task stays at work, whichever path hears of the loss first and whether or not Walnut restarts
meanwhile. Every path that hands a task back for its session's end asks one gate (`applySessionPhase`), and the gate
reads who carries the session on from its record (`restartLoss`). Two recoveries do: restart recovery
(`session-auto-recover.ts`), and the pod's own, which marks the loss `by: 'pod'` in the same write that says the
session ended. One carries a loss at a time, so the session is started once:

- restart recovery leaves a loss marked `by: 'pod'` alone while the pod is on its way back, and takes it on if that
  ended without it;
- a pod that could not be opened again, or a session it could not bring back, hands the task back with the reason.
  So does the minute's pass for a loss whose pod is not on its way at all;
- restart recovery's limit (3 in 6 hours) counts only resumes that got nowhere. One that held for 10 minutes, or
  whose turn ended well, gives it back; 12 in 6 hours end it whatever came of them. A loss past a limit is handed back
  with the reason, never refused in silence.

A new way to hand a task back, or to mark a pod's session as ended, is checked by
`tests/core/lost-machine-ratchet.test.ts`; every path is run by `tests/e2e/lost-machine-every-path.test.ts`.

A machine cut off from the network works on for a while: the turn asks for its model, gives up after some
minutes and ends on an error that reaches nobody. That end is in what the machine kept, and the turn is still
cut, not finished (`src/core/sessions/unheard-failed-turn.ts`):

- its processes are gone: restart recovery resumes the session, told as above;
- its processes live, and only the network was away: the session waits for its model endpoint and continues
  once it answers (`endpoint-wait.ts`), as when the error is heard;
- a session that already waits for its endpoint as its pod is lost counts as at work, so its pod is made again;
- an error only the user can clear (a sign-in, a refusal), a turn someone stopped and one that finished stay as
  they are; one whose words cannot be read is tried once. Not covered: Codex and the other ACP engines, whose journal does not hold the error's words.

Walnut may learn that the process is gone from a write the machine refuses, before it has read anything else
of it. The refusal can carry exit code 0: the clean end of the older turn the machine went back to. So a
process found gone in a turn whose result was not read never ends it as finished
(`claude-code-session.ts` `_completeTurnOnIdle`, `processDied`), on any host:

- the delivery ledger says `turn_failed`. The turn's real end, should it be read after all, still makes it `turn_ok`;
- when the host was out of contact in the last ten minutes (Walnut's own number, `LOST_HOST_WINDOW_MS`),
  restart recovery takes the turn on before its end is said, so its task is not handed back, and it goes
  on whether a message waits or not. A stream shorter than what was already read is an earlier state, whose
  last turn says nothing of this one; one that shows this turn finished hands the task back;
- when the host was there all along, the process died by itself, and the task goes back to its owner.

Not covered: a session its own host runs (the experiment `host_runs_sessions`), whose queue is in the pod.

How a pod comes back after its machine is lost has four more numbers, all Walnut's own:

| What | Now | Where to change it |
|---|---|---|
| An older snapshot set aside stays | 7 days | `keepOldDays` in the controller's `config.json`, then `install-controller.sh` again |
| A snapshot on its way to object storage keeps its pod `sleeping`, and an upload is waited for | 5 minutes | `UPLOAD_WAIT_MS` in `src/pods/substrate-driver.ts` |
| A message waits for the copy to be put beside an older snapshot | 10 minutes | `BESIDE_MS` in `src/core/pods/manager.ts` |
| The sessions of a pod wait for one that cannot be brought back | 30 minutes | `BRING_BACK_MS` in the same file |

Setting it up needs the aws CLI, eksctl, kubectl, helm, go, git, docker, bun, jq and envsubst. All in
`infra/kubernetes/substrate/`: `cluster.yaml` (eksctl), `setup-aws.sh` (a
private bucket for snapshots, one for the copies outside the cluster, and a role for each program that
reads one; name the second in `config.json` as `save`), `install-substrate.sh`,
the images (`Dockerfile` on a task pod image, split by `split-layers.py` into even layers, which a new machine unpacks in half the time, `controller.Dockerfile`, and `worker.Dockerfile`: Substrate's worker with one later change, without which a save of a busy task hangs), `gvisor.sh` (that worker's sandbox with `gvisor.patch`), `install-nodes.sh` (Karpenter
and the workers' machines), `deploy.sh` (the workers and the template), then the token and the machine
as above with `install-controller.sh`. Its `config.json` adds `template`, `saveEveryMinutes`,
`egressRules`, `workers` and `snapshotGb` (for the estimate). An actor's size is in the template and a worker's in `pool.yaml`; Substrate places none that does not fit.
