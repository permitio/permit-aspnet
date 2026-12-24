#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=.github/scripts/package.sh
source "$(dirname "${BASH_SOURCE[0]}")/package.sh"

fail() {
  echo "::error::$1"
  exit 1
}

number='(0|[1-9][0-9]*)'
numbers="$number\\.$number\\.$number"
declared=$(dotnet msbuild "$project" -nologo -getProperty:PackageVersion)
if [[ ! $declared =~ ^$numbers$ ]]; then
  fail "The SDK project must declare a version such as 1.2.3, not '$declared'."
fi

case $GITHUB_EVENT_NAME in
release)
  # The tag becomes the package version, so a candidate and its release can share a commit.
  version=$RELEASE_TAG
  if [[ ! $version =~ ^$numbers(-rc\.[1-9][0-9]*)?$ || $GITHUB_REF != "refs/tags/$version" ]]; then
    fail "Release tags must be a version, such as 1.2.3 or 1.2.3-rc.1."
  fi
  prerelease=false
  if [[ $version == *-* ]]; then prerelease=true; fi
  if [[ $RELEASE_PRERELEASE != "$prerelease" ]]; then
    fail "The prerelease flag of the GitHub release must agree with the tag $version."
  fi
  if [[ ${version%%-*} != "$declared" ]]; then
    fail "The tag says $version but the SDK project declares $declared."
  fi
  ;;
workflow_dispatch)
  # A version of its own, so nobody can mistake the package of a rehearsal for a release.
  version=$declared-rehearsal.$GITHUB_RUN_ID
  ;;
*) fail "Releases cannot start from a $GITHUB_EVENT_NAME event." ;;
esac

if [[ $(git rev-parse HEAD) != "$GITHUB_SHA" ]]; then
  fail "The checkout does not match the release commit."
fi
if ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main; then
  fail "The release commit must already be on main."
fi

if ! awk -v heading="## [$declared](" '
  /^## / {inside = (index($0, heading) == 1); next}
  inside && NF {found = 1}
  END {exit !found}' CHANGELOG.md; then
  fail "CHANGELOG.md needs notes under a heading that starts with '## [$declared]('."
fi

checks=$(gh api \
  "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/check-runs?check_name=CI&filter=latest")
if ! jq -e '[.check_runs[] | select(.app.slug == "github-actions")]
  | length > 0 and all(.[]; .conclusion == "success")' <<<"$checks" >/dev/null; then
  fail "The CI check has not passed on $GITHUB_SHA. Wait for it or fix it, then rerun."
fi

echo "version=$version" >>"$GITHUB_OUTPUT"
echo "Checked $package_id $version"
