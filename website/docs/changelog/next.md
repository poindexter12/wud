---
title: Next (Unreleased)
description: Unreleased changes and upcoming features in WUD (What's Up Docker?).
---

# Next (Unreleased)

> Changes below are merged on `main` and will be included in the upcoming release.

---

- 🚀 [WATCHER] Add configurable per-SemVer-kind cool-down delays (`patch`, `minor`, `major`) across Docker, Swarm, Kubernetes, and Nomad watchers (#1667)
- 🚀 [WATCHER] Add `wud.version.source` to read the version from a chosen label or environment variable built into the image
- 🚀 [WATCHER] Add `wud.version.source=tag:semver` to identify versions by matching image digests to stable SemVer tags
- 🐛 [TRIGGER] Send rollback notifications only from the triggers whose `EVENTS` include `rollback` (the default for notification triggers) and that are enabled for the container, instead of from every notification trigger
- 🚀 [TRIGGER] Run the Command trigger on rollbacks when its `EVENTS` include `rollback`, with the rollback report as environment variables (`rollback_status`, `rollback_reason`, `rollback_old_image`, `rollback_new_image`, `rollback_json`...)
- 🐛 [CORE] Report `unknown` for digest updates that change only the fourth version component and prevent the UI from showing an explicit `unknown` as a rebuild
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [TRIGGER] Automatically remove the `wud-self-update` helper container after a successful self-update and prune the superseded WUD image when `prune` is enabled (fixes #1671)
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
