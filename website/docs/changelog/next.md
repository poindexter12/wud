---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [WATCHER] Add `wud.notify.tag.*` and `wud.update.tag.*` labels (and `notify` / `update` in `CONTAINERTAGS`) to follow different tags for notifications and updates, e.g. report new majors while updating within the current one

- 🐛 [API] Apply the trigger threshold and the container's trigger include/exclude/enabled labels when a trigger is run by hand on a container (single and batch), and refuse the run with 400 instead of bypassing them

- 🐛 [TRIGGER] Send rollback notifications only from the triggers whose `EVENTS` include `rollback` (the default for notification triggers) and that are enabled for the container, instead of from every notification trigger

- 🚀 [TRIGGER] Run the Command trigger on rollbacks when its `EVENTS` include `rollback`, with the rollback report as environment variables (`rollback_status`, `rollback_reason`, `rollback_old_image`, `rollback_new_image`, `rollback_json`...)

- 🐛 [API] Mask the ntfy topic, the http trigger URL and the password of any URL with credentials in the trigger configurations returned by the API
- 🐛 [WATCHER] Keep the stored containers of the other watchers of the same Docker host, so that their updates are not reported again after a restart
- 🐛 [TRIGGER] Do not update a container again to an image that was just rolled back (remembered by container name, so a recreate with a new id does not forget it), run one update of a container at a time, and keep the replacement when the archived container is gone instead of leaving the service with no container
- 🐛 [WATCHER] Compare a container recreated under the same name on the same image with its previous state, so that a rollback, a redeploy or a manual recreate does not report the same update again
- 🚀 [WATCHER] Add `TRIGGERATSTART` to record containers found at startup without reporting them to the triggers until the next watch
- 🐛 [WATCHER] Report an update held by a cool-down once when it is released, even when the delay was lowered (and WUD restarted) in the meantime, and not again when a delay raised afterwards ends
- 🐛 [TRIGGER] Install an update that is still available at a scheduled watch with the docker trigger, even when the store reports it unchanged (a container recreated by a deploy, a report deferred by `TRIGGERATSTART=false`, a restart), and keep its rolled-back updates in the store across restarts
- 🐛 [TRIGGER] Release an update held by a cool-down for the roles with their own tag filters too, so the docker trigger installs it at the first watch and a notify filter announces it once, and judge a pending install by the docker trigger's own role, not by the default result
- ✨ [TRIGGER] Rollback modes for the docker trigger: `ROLLBACKMODE=notify` (or the `wud.rollback.mode` label) keeps a replacement that fails its check and reports the failure instead of restoring the previous container, and `ROLLBACKMODENOHEALTH` sets the mode of containers without a `HEALTHCHECK`
- 🐛 [TRIGGER] Count a restart loop (`State.Restarting`, a rising restart count) as a crash in the health check and the grace-period smoke test
- 🐛 [TRIGGER] Choose the `ROLLBACKMODENOHEALTH` mode from the replacement's declared health check, so one that crashes at once is not rolled back
- 🐛 [TRIGGER] Accept `THRESHOLD=patch-only`, which the threshold check supported but the configuration refused
- ✨ [TRIGGER] Show the updates in progress in a marker file (`WUD_UPDATE_MARKER`, `updating` in the store folder by default), removed at startup, and on shutdown refuse new updates and wait up to `WUD_SHUTDOWN_DRAINTIMEOUT` for the running ones
- 🐛 [TRIGGER] Self-update: give the helper the host path of a Docker socket that WUD reaches through a mounted folder
- ✨ [TRIGGER] Self-update: send the success event from the new WUD, and after a failure a rollback event, holding that version like a rolled-back update
- 🐛 [WATCHER] Docker: watch at start a watcher whose containers are not in the store yet, even when other watchers' are
