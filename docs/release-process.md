# Testing and promoting a release

See [Release channels](release-channels.md) for installation, switching a
server and recovery. A channel controls one server. Everyone on that server
uses its current build and writes to the same library.

## Configure GitHub once

Protect `master`, the `experimental` branch and `v*` tags. Limit publishing
to trusted maintainers. Set a required reviewer on the GitHub Actions
environment named `stable` and restrict deployments there to Stable version
tags. **The environment name alone does not require a review.** Publication
stops if the workflow cannot verify a required reviewer rule. Maintainers
still need the owner's explicit approval for the changes and release notes.

## Try a change

1. Keep work on a feature branch while under development. A pull request
   into either branch runs checks without publishing.
2. After approval to test on the shared server, integrate the changes on
   `experimental`. A push there runs checks and publishes the tested server
   image to `ghcr.io/athenaeum-app/athena:experimental` and
   `:experimental-<commit SHA>`. It creates no GitHub release, desktop
   installer or Stable image. A new preview version tells the embedded
   client to refresh. Record the commit and image digest being reviewed.
3. Verify the deployment on the subscribed server and collect feedback.
   Repeat for fixes. An Experimental subscription continues across releases.

## Check compatibility

Both publication workflows call the same CI workflow. It builds the Docker
image, runs the embedded server on a disposable library and checks an
upgrade from published Stable, a software rollback with additional edits,
a second upgrade and a backup restore. It checks SQLite integrity and
foreign keys between runs. The browser job runs each Playwright spec on a
fresh library, including desktop and touch flows. It excludes only the
screenshot and demo generators. Publication jobs load the tested image
from that workflow run. An expired image artifact requires a new run.

Extend `.github/scripts/check_upgrade.py` for new stored formats. Prefer
additive changes. Verify that Stable preserves unfamiliar content when
editing the surrounding entity. A backward-incompatible change requires
a new `org.athenaeum.rollback-format` label and a separately planned
Stable migration with verified recovery. CI blocks a format mismatch on
both channels. Never change the label to bypass that check.

For a local cross-version check, pass **two test executables** to
`python3 .github/scripts/check_upgrade.py PATH_TO_STABLE PATH_TO_CANDIDATE`.
The script creates and removes its own temporary library.

## Promote to Stable

1. Get the owner's approval for the tested revision. Promote only approved
   changes to `master`. Keep unrelated Experimental work separate.
2. Agree on the release notes. Bump all three package versions together
   and tag that exact master revision `vX.Y.Z`. The tag starts a fresh build
   and test run including the final version and release notes.
3. Review the checks and approve the Stable environment deployment.
   The workflow verifies that the tag points to the current master revision
   and all versions match. Only this workflow publishes `:latest` and the
   desktop release. The server image can become available before desktop
   packaging finishes.
4. Confirm green checks, the published image digest and the public GitHub
   release. Merge the approved Stable history back into Experimental when
   ready for its next deployment.

Promotion changes the distributed software. It never copies or replaces a
subscriber's library. Use full recovery only if restoring an older snapshot
and losing subsequent changes is acceptable.
