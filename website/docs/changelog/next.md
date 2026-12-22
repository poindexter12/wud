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
- 🐛 [CORE] Report `unknown` for digest updates that change only the fourth version component and prevent the UI from showing an explicit `unknown` as a rebuild
- 🐛 [REGISTRY] Keep direct manifest digests and config metadata tied to the same response bytes.
- 🐛 [TRIGGER] Automatically remove the `wud-self-update` helper container after a successful self-update and prune the superseded WUD image when `prune` is enabled (fixes #1671)
- 🐛 [WATCHER] Prevent false digest updates after a temporary failure to resolve the local manifest in Docker, Swarm, Kubernetes, and Nomad.
- 🐛 [TRIGGER] Do not update a container again to an image that was just rolled back (remembered by container name, so a recreate with a new id does not forget it), run one update of a container at a time, and keep the replacement when the archived container is gone instead of leaving the service with no container
- 🐛 [WATCHER] Compare a container recreated under the same name on the same image with its previous state, so that a rollback, a redeploy or a manual recreate does not report the same update again
- 🚀 [WATCHER] Add `TRIGGERATSTART` to record containers found at startup without reporting them to the triggers until the next watch
