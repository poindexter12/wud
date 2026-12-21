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
