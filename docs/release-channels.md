# Release channels and recovery

The default Compose deployment continues to follow Stable. The optional Linux
host controller lets administrators change channels for everyone in the library.
It tracks `:latest` or `:experimental` hourly. Approving Experimental for
publication is a separate [release process](release-process.md).

Both channels use the same database, sessions, uploads and configuration.
Changes during Experimental stay in the library when Stable catches up.
New features may be inaccessible in an older client.

## Enable on one host

Use a trusted checkout and the standard Compose service with its existing
`./data` bind mount, default paths and project name. Use a local Linux Docker
Engine, Compose v2 with `up --wait`, and Python 3.10 or newer with SQLite FTS5.
Run as a host operator with Docker privileges and read/write access to the
library, including root-owned uploads. The controller and web container must
both be able to read each other's control files. The supplied image runs as
root. Only the host controller needs Docker access.

First make an independent backup. Reserve space for a complete data copy per
update, one Docker image archive per build and a staging copy during restore.
Keep `data` and `.athena-recovery` on the same filesystem. Do not use symlinks.
Schedule downtime while the controller copies the stopped library and verifies
the copy. On large libraries the copy can take several minutes.

From the checkout root, with the standard Stable server healthy, run

```sh
docker compose stop watchtower
python3 ops/channels.py init
python3 ops/channels.py status
python3 ops/channels.py run
```

Run `init` once. It records the existing image and creates the first recovery
point before adopting the pinned Compose configuration. Supervise `run` with a
host service manager using the absolute path to the script. Keep the checkout
and recovery directory private. Stop competing updaters for this server.
The standard Compose command bypasses these safeguards, so use the controller
for subsequent deployments. Existing pre-channel Stable installations can use
the host commands below until they have an image with the channel menu.
Restoring that older Stable image also returns to host-only control.

## Switch or roll back

When upgrading a controller installed before 2.40.0, update the host copy
of `ops/channels.py` and restart its service. Stable checks the Experimental
image on startup and hourly. The switch stays unavailable if the preview
is missing, incompatible, based on an older release, or built from the
same application. A new preview re-enables it. The host checks again
before stopping Stable. Rollback and full recovery remain separate.

In Settings under Server, choose a channel. Server and backup management
permissions are both required. Switching restarts Athena for everyone. Each
deployment verifies the image channel and rollback format, pins the image by
ID, and takes a snapshot. Compose waits for the health endpoint. The controller
then checks the running image, SQLite integrity, foreign keys and web root.
If startup fails it retries the previous compatible image with current data.
It never automatically rewinds the library. On failure, inspect the controller
log before resuming updates. Format changes require a planned manual upgrade.

Software rollback returns to the recorded Stable image with current data.
Full recovery restores the exact Stable image and copy of the library captured
before leaving Stable. **Everyone loses access to changes made after the
displayed time, including new uploads, permissions and session changes.**
The web client shows local time. Host commands use UTC.
Review access and sessions after restoring. The controller preserves the
displaced library in `.athena-recovery/emergency-*` for manual salvage.
Automatic updates pause after rollback or recovery. Choose a channel to resume.

## Recover when the server is unavailable

Stop the supervised controller first so that the operator command can acquire
its lock. A manual change cancels pending web requests. The host commands do
not require the web server to be operational.

```sh
python3 ops/channels.py status
python3 ops/channels.py rollback
```

If a software rollback cannot reopen the database, inspect the current
`stable.at` from `status`. After confirming that loss of subsequent changes is
acceptable, supply that exact timestamp including fractional seconds.

```sh
python3 ops/channels.py recover --confirm 'REPLACE_WITH_EXACT_stable.at'
```

The controller checks the staged copy against the file manifest and verifies
SQLite before replacing anything. If automatic restart was interrupted, the
next `run` attempts to reopen the prior image. Explicit full recovery remains
available if that fails. Restart the supervisor after manual recovery. To
resume from the host, use `python3 ops/channels.py stable` or
`python3 ops/channels.py experimental` before restarting the supervisor.

## Storage

Keep `.athena-recovery` outside the web container and back it up off-host.
It contains private configuration, user data, per-image tar files, the
deployment journal and timestamped snapshots. No points are pruned
automatically. Monitor disk usage and archive old, unreferenced snapshots
offline. Keep the current and last Stable images and the referenced point,
including its manifest. Treat emergency copies as private backups. The separate
`channel-control` directory contains status and short-lived commands only.
The in-app database backup schedule remains independent of this mechanism.
