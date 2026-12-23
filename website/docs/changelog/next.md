---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [WATCHER] Add `wud.notify.tag.*` and `wud.update.tag.*` labels (and `notify` / `update` in `CONTAINERTAGS`) to follow different tags for notifications and updates, e.g. report new majors while updating within the current one
- 🚀 [WATCHER] Add configurable per-SemVer-kind cool-down delays (`patch`, `minor`, `major`) across Docker, Swarm, Kubernetes, and Nomad watchers (#1667)
- 🚀 [WATCHER] Add `wud.version.source` to read the version from a chosen label or environment variable built into the image
- 🚀 [WATCHER] Add `wud.version.source=tag:semver` to identify versions by matching image digests to stable SemVer tags
- 🐛 [API] Apply the trigger threshold and the container's trigger include/exclude/enabled labels when a trigger is run by hand on a container (single and batch), and refuse the run with 400 instead of bypassing them
- 🐛 [TRIGGER] Send rollback notifications only from the triggers whose `EVENTS` include `rollback` (the default for notification triggers) and that are enabled for the container, instead of from every notification trigger
- 🚀 [TRIGGER] Run the Command trigger on rollbacks when its `EVENTS` include `rollback`, with the rollback report as environment variables (`rollback_status`, `rollback_reason`, `rollback_old_image`, `rollback_new_image`, `rollback_json`...)
- 🐛 [API] Mask the ntfy topic, the http trigger URL and the password of any URL with credentials in the trigger configurations returned by the API
- 🐛 [CORE] Report `unknown` for digest updates that change only the fourth version component and prevent the UI from showing an explicit `unknown` as a rebuild
- 🐛 [REGISTRY] Abort tag pagination on HTTP 429 after retries instead of returning partial tag lists, and handle sub-second/duration `Retry-After` headers (ref #1552)
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [TRIGGER] Automatically remove the `wud-self-update` helper container after a successful self-update and prune the superseded WUD image when `prune` is enabled (fixes #1671)
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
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
