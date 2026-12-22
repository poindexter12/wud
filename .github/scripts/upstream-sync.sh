#!/usr/bin/env bash
# Rebase the fork's patch series onto an upstream release tag.
# Used by .github/workflows/upstream-sync.yml; see that file for the design.
#
#   upstream-sync.sh prepare   pick the tag, rebase, push sync/<tag>, set outputs
#   upstream-sync.sh promote   tag the built commit, then move the target branch
#
# Every setting comes from the environment so the script can be run against a
# scratch upstream or a local clone. Defaults are the real ones.
# Backticks in single quotes are Markdown for the run summary, not expansions.
# shellcheck disable=SC2016,SC2001
set -euo pipefail

: "${UPSTREAM_URL:=https://github.com/getwud/wud.git}"
: "${UPSTREAM_MAIN_REF:=refs/heads/main}"  # upstream's development branch
: "${UPSTREAM_TAG_NS:=refs/tags/}"         # where upstream's release tags live
: "${TARGET_BRANCH:=main}"                 # our branch holding the patch series
: "${SYNC_PREFIX:=sync/}"                  # sync branches are <prefix><upstream tag>
: "${TAG_PREFIX:=}"                        # prefix for our git and image tags (tests only)
: "${INPUT_TAG:=}"                         # sync to this upstream tag instead of the newest
: "${FORCE:=false}"                        # redo a tag whose sync branch already exists
: "${USE_BRANCH:=false}"                   # build the existing sync branch as it is
: "${GITHUB_OUTPUT:=/dev/null}"
: "${GITHUB_STEP_SUMMARY:=/dev/null}"

export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-github-actions[bot]}"
export GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-41898282+github-actions[bot]@users.noreply.github.com}"

# Everything for the run summary is echoed to the job log as well.
summary() { printf '%s\n' "$@" | tee -a "$GITHUB_STEP_SUMMARY"; }
summary_in() { tee -a "$GITHUB_STEP_SUMMARY"; }
output() { printf '%s=%s\n' "$1" "$2" >>"$GITHUB_OUTPUT"; }
fail() {
  summary "" "**Failed:** $1"
  echo "::error::$1"
  exit 1
}
skip() {
  summary "Nothing to do: $1"
  output action skip
  exit 0
}
log_range() { git log --reverse --format='- `%h` %s' "$1"; }

# Push one ref, refusing to clobber anything we did not expect to be there.
# $1 = commit, $2 = full ref name, $3 = commit expected there now ("" = absent)
push_ref() {
  local err
  if ! err=$(git push --quiet --force-with-lease="$2:$3" origin "$1:$2" 2>&1); then
    if [[ $err == *"without \`workflows\` permission"* ]]; then
      fail "pushing $2 was refused because the commits change a file under .github/workflows/ and the workflow token cannot do that. Set the UPSTREAM_SYNC_TOKEN secret (see upstream-sync.yml) or push it by hand. Git said: ${err//$'\n'/ }"
    fi
    fail "pushing $2 failed: ${err//$'\n'/ }"
  fi
}

remote_sha() { git ls-remote origin "$1" | cut -f1; }

prepare() {
  # Our refs, fresh.
  git fetch --quiet --prune --no-tags origin "+refs/heads/*:refs/remotes/origin/*"

  # Upstream refs go in their own namespace so they never mix with our tags.
  git for-each-ref --format='delete %(refname)' refs/upstream/ | git update-ref --stdin
  git fetch --quiet --no-tags "$UPSTREAM_URL" \
    "+${UPSTREAM_MAIN_REF}:refs/upstream/main" \
    "+${UPSTREAM_TAG_NS}*:refs/upstream/tags/*"

  local tag
  if [[ -n $INPUT_TAG ]]; then
    tag=$INPUT_TAG
    git rev-parse --quiet --verify "refs/upstream/tags/$tag^{commit}" >/dev/null ||
      fail "upstream has no tag \`$tag\`."
  else
    # Newest release: plain X.Y.Z tags only, no pre-releases.
    tag=$(git for-each-ref --format='%(refname:lstrip=3)' refs/upstream/tags/ |
      { command grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' || true; } | sort -V | tail -n1)
    [[ -n $tag ]] || fail "found no X.Y.Z release tags upstream."
  fi

  local tag_sha target_sha branch
  tag_sha=$(git rev-parse "refs/upstream/tags/$tag^{commit}")
  target_sha=$(git rev-parse --verify "refs/remotes/origin/$TARGET_BRANCH^{commit}")
  branch="${SYNC_PREFIX}${tag}"
  output tag "$tag"
  output branch "$branch"
  output target_sha "$target_sha"
  summary "## Upstream sync: \`$tag\`" ""

  if git merge-base --is-ancestor "$tag_sha" "$target_sha"; then
    skip "\`$TARGET_BRANCH\` already contains upstream \`$tag\`."
  fi

  local branch_sha
  branch_sha=$(git rev-parse --quiet --verify "refs/remotes/origin/$branch" || true)
  if [[ -n $branch_sha && $FORCE != true && $USE_BRANCH != true ]]; then
    skip "\`$branch\` already exists, so \`$tag\` was tried before. Delete the branch, or run the workflow by hand with \`force\` (redo the rebase) or \`use_branch\` (build the branch as it is, e.g. after fixing a conflict on it)."
  fi

  # The patch series: commits on our branch that are in no upstream ref.
  local series base expected
  series=$({
    echo "$target_sha"
    git for-each-ref --format='^%(objectname)' refs/upstream/
  } | git rev-list --reverse --stdin)
  base=$(git merge-base "$target_sha" "$tag_sha")
  expected=$(git rev-list --reverse "$base..$target_sha")
  [[ -n $series ]] || fail "\`$TARGET_BRANCH\` has no commits that are not upstream; nothing to rebase."
  if [[ $series != "$expected" ]]; then
    fail "\`$TARGET_BRANCH\` sits on upstream commits that \`$tag\` does not contain (\`$tag\` is not a descendant of the upstream commit our patches are based on). Rebasing would drop or duplicate upstream work; sync this one by hand."
  fi
  local count
  count=$(wc -l <<<"$series")
  summary "Patch series: $count commits on \`$TARGET_BRANCH\` (\`$(git rev-parse --short "$target_sha")\`) above upstream \`$(git rev-parse --short "$base")\`." ""

  local new_sha
  if [[ $USE_BRANCH == true ]]; then
    [[ -n $branch_sha ]] || fail "\`use_branch\` was set but \`$branch\` does not exist."
    git merge-base --is-ancestor "$tag_sha" "$branch_sha" ||
      fail "\`$branch\` does not contain upstream \`$tag\`."
    new_sha=$branch_sha
    summary "Using \`$branch\` as it is (\`$(git rev-parse --short "$new_sha")\`), without rebasing:" ""
    log_range "$tag_sha..$new_sha" | summary_in
  else
    # Rebase in a worktree of its own, so the checkout this script runs from
    # is never rewritten under it.
    local rebase_log wt
    rebase_log=$(mktemp)
    wt=$(mktemp -d)/rebase
    git worktree add --quiet --detach "$wt" "$target_sha"
    if ! git -C "$wt" -c core.hooksPath=/dev/null -c rerere.enabled=false \
      rebase --quiet --empty=drop --no-autosquash --no-update-refs \
      --onto "$tag_sha" "$base" >"$rebase_log" 2>&1; then
      if ! git -C "$wt" rev-parse --quiet --verify REBASE_HEAD >/dev/null; then
        cat "$rebase_log" >&2
        fail "the rebase onto \`$tag\` stopped without a conflicting commit; see the job log."
      fi
      local stopped partial files
      stopped=$(git -C "$wt" rev-parse REBASE_HEAD)
      files=$(git -C "$wt" diff --name-only --diff-filter=U)
      partial=$(git -C "$wt" rev-parse HEAD)
      git -C "$wt" rebase --abort
      # Keep what applied cleanly: upstream tag plus the commits before the
      # conflict. Someone fixing it by hand starts here, and the branch marks
      # the tag as tried so the daily run does not retry it.
      push_ref "$partial" "refs/heads/$branch" "$branch_sha"
      summary "### Rebase conflict" "" \
        "Conflict applying \`$(git rev-parse --short "$stopped")\` $(git log -1 --format=%s "$stopped")" "" \
        "Conflicting files:" ""
      sed 's/^/- `/; s/$/`/' <<<"$files" | summary_in
      summary "" "\`$branch\` was pushed at \`$(git rev-parse --short "$partial")\`: \`$tag\` plus the commits that applied. Not applied yet:" ""
      log_range "$stopped^..$target_sha" | summary_in
      summary "" "To finish by hand: check out \`$branch\`, cherry-pick the commits above resolving the conflict, push the branch, then run this workflow with \`tag: $tag\` and \`use_branch\`." \
        "" "\`$TARGET_BRANCH\` and the published images are unchanged."
      fail "rebase onto $tag conflicted in $(git log -1 --format=%h "$stopped"): $(tr '\n' ' ' <<<"$files")"
    fi
    new_sha=$(git -C "$wt" rev-parse HEAD)
    summary "Rebased onto \`$tag\` cleanly: \`$(git rev-parse --short "$new_sha")\`." ""
    log_range "$tag_sha..$new_sha" | summary_in
    local dropped
    dropped=$(comm -23 <(git log --format=%s "$base..$target_sha" | sort) \
      <(git log --format=%s "$tag_sha..$new_sha" | sort))
    if [[ -n $dropped ]]; then
      summary "" "Dropped because upstream already has the change:" ""
      sed 's/^/- /' <<<"$dropped" | summary_in
    fi
    push_ref "$new_sha" "refs/heads/$branch" "$branch_sha"
  fi

  # Next role number: one more than the highest on any of our release tags.
  local n image_tag
  n=$(git ls-remote --tags --refs origin |
    sed -n -E 's#^[0-9a-f]+\trefs/tags/[0-9]+\.[0-9]+\.[0-9]+(-main\.[0-9a-f]+)?-role\.([0-9]+)$#\2#p' |
    sort -n | tail -n1)
  n=$((${n:-0} + 1))
  image_tag="${TAG_PREFIX}${tag}-role.${n}"
  [[ -z $(remote_sha "refs/tags/$image_tag") ]] || fail "tag \`$image_tag\` already exists."

  summary "" "Next: tests on \`$branch\`, then image \`$image_tag\`."
  output action build
  output sha "$new_sha"
  output image_tag "$image_tag"
}

promote() {
  : "${SYNC_SHA:?}" "${TARGET_SHA:?}" "${IMAGE_TAG:?}"
  git fetch --quiet --no-tags origin "+refs/heads/*:refs/remotes/origin/*"
  git cat-file -e "$SYNC_SHA^{commit}" || fail "commit $SYNC_SHA is not in the repository."
  # The tag records which commit the published image was built from, so it is
  # pushed even if the branch cannot be moved below.
  push_ref "$SYNC_SHA" "refs/tags/$IMAGE_TAG" ""
  summary "Tagged \`$(git rev-parse --short "$SYNC_SHA")\` as \`$IMAGE_TAG\`."
  local now
  now=$(remote_sha "refs/heads/$TARGET_BRANCH")
  if [[ $now != "$TARGET_SHA" ]]; then
    fail "\`$TARGET_BRANCH\` moved during the run (\`${TARGET_SHA:0:9}\` -> \`${now:0:9}\`), so it was left alone. The image and tag \`$IMAGE_TAG\` exist but nothing uses them; run the workflow with \`force\` to rebase the new commits too."
  fi
  # The old commits stay reachable through their own tags.
  push_ref "$SYNC_SHA" "refs/heads/$TARGET_BRANCH" "$TARGET_SHA"
  summary "Moved \`$TARGET_BRANCH\` from \`${TARGET_SHA:0:9}\` to \`$(git rev-parse --short "$SYNC_SHA")\`."
}

case "${1:-}" in
prepare) prepare ;;
promote) promote ;;
*)
  echo "usage: $0 prepare|promote" >&2
  exit 2
  ;;
esac
