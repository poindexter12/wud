<!-- DRAFT, not posted. #1667 was closed on 2026-12-20 by #1673. Recommendation: do not post. -->
Thanks for #1673, the per-SemVer delays are very useful.

I opened #NEW for a related but narrower case: letting update triggers follow their own tag filters (e.g. `^${major}\.\d+$`), so that a pending major does not hold back minor and patch updates. The delays added here would apply to it as they are, on the version each trigger acts on: no timer per candidate, and nothing kept across container recreation.
