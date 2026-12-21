<!-- DRAFT, not posted. Links are pinned to getwud/wud 30428047e. -->
**Title:** [Feature request] Different tag filters for notifications and updates (`wud.notify.tag.*` / `wud.update.tag.*`)

### Problem

I would like WUD to tell me about every new version, majors included, but to apply updates only within the running major. I can't get both today: as soon as a new major is published, the container stops receiving minor and patch updates.

With `postgres:17.2` running, `17.4` and `18.1` published, and a `docker` trigger with `THRESHOLD=minor`:

1. [`getTagCandidates`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/watchers/providers/docker/tagFilters.ts#L113) sorts the matching tags and [`findNewVersion`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/watchers/providers/docker/Docker.ts#L2548) keeps the newest one: [`result.tag`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/watchers/providers/docker/Docker.ts#L2670) is `18.1`.
2. [`updateKind`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/model/container.ts#L1421) is computed from that tag, so it is `major`.
3. [`isThresholdReached`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/triggers/providers/Trigger.ts#L118) refuses it, and nothing falls back to `17.4`. Without the threshold, [`getNewImageFullName`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/triggers/providers/docker/Docker.ts#L1321) would deploy `18.1`.

`wud.tag.include=^$${major}\.\d+$$` (#1156, #1353) fixes the updates, but then no trigger ever reports `18.1`. #759 and #815 show other users pinning a major this way. #1558 made the `17.4` candidate visible in the UI, for information only.

### Proposal

Keep `wud.tag.*` as the default for every trigger, and add optional overrides by kind of trigger:

| Labels | Triggers |
| :--- | :--- |
| `wud.update.tag.include` / `.exclude` / `.transform` | the ones that change the container: `docker`, `dockercompose`, `nomad` (today's [`isMutating()`](https://github.com/getwud/wud/blob/30428047e99e5ca61eb7571a351d991d85aab3ce/app/triggers/providers/Trigger.ts#L432)) |
| `wud.notify.tag.include` / `.exclude` / `.transform` | all the others |

```yaml
services:
  postgres:
    image: postgres:17.2
    labels:
      - wud.update.tag.include=^$${major}\.\d+$$
```

Notifications announce `18.1`, and the `docker` trigger updates to `17.4`.

`CONTAINERTAGS` gets the same split:

```json
{ "postgres": { "update": { "taginclude": "^${major}\\.\\d+$" } } }
```

Each filter is resolved on its own, in this order: `wud.update.tag.include` label, `update.taginclude` setting, `wud.tag.include` label, `taginclude` setting. A label still wins over the matching central setting, and an empty value still clears a filter.

### Fit with "one active update target per container"

In #1667 you explained that you don't want triggers to pick a secondary candidate, with independent timers per SemVer level. This request is close to that, so here is how it differs:

- It is opt-in. Without the new labels nothing changes: same `result`, `updateKind`, `updateAvailable`, UI and API.
- A trigger never chooses between candidates. It has one target: the newest tag matching its filters, as today.
- There are at most two extra results (`notify`, `update`), not one per SemVer level, and nothing is kept across container recreation.
- The cool-down needs no new option: `delay` and the per-SemVer delays from #1673 are evaluated on the version each trigger acts on.

If that is still further than you want to go, I understand. I'd be glad to hear whether another approach to this use case would suit you better.

### Implementation

I have a working version, with tests and docs, for the four watchers:

- the watcher runs its existing lookup once more for each kind that has an override (tags come from the registry tag cache), and stores the outcome in `result.roles.update` / `result.roles.notify` (one new JSON column);
- `Trigger` swaps that result in before the threshold, `ONCE`, preload and execution, so the trigger providers don't change;
- `mqtt` keeps publishing the default result, since its topic mirrors the container.

One consequence to confirm: a manual update from the UI also follows `wud.update.tag.*`, while the UI still shows the default version. A follow-up could show both.

`command` counts as a notification here, although the UI also offers it as an update trigger. I can change that if you prefer.

I'm happy to open a PR if you are interested.
