#!/usr/bin/env bash
set -euo pipefail

# Push the package and its symbols to nuget.org, or skip what an earlier attempt has pushed.
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=.github/scripts/nuget.sh
source "$scripts/nuget.sh"

number='(0|[1-9][0-9]*)'
if [[ ! $RELEASE_VERSION =~ ^$number\.$number\.$number(-rc\.[1-9][0-9]*)?$ ]]; then
  fail "Only a release or a release candidate can be published, not '$RELEASE_VERSION'."
fi
: "${NUGET_API_KEY:?NuGet did not return a temporary key.}"
printf '::add-mask::%s\n' "$NUGET_API_KEY"

package=$RUNNER_TEMP/nuget/$package_id.$RELEASE_VERSION.nupkg
symbols=$RUNNER_TEMP/nuget/$package_id.$RELEASE_VERSION.snupkg
answers=$(mktemp -d "$RUNNER_TEMP/answers.XXXXXXXX")

require_same_contents() {
  if ! same_contents "$1" "$2"; then
    fail "NuGet has $(basename "$1") with other contents. Release a new version."
  fi
  echo "NuGet has $(basename "$1") with the same contents."
}

# Usage: is_published fetch_package|fetch_symbols BUILT_FILE
is_published() {
  local fetch=$1 built=$2 result=0
  "$fetch" "$RELEASE_VERSION" "$answers/published" || result=$?
  case $result in
  0) require_same_contents "$built" "$answers/published" ;;
  1) return 1 ;;
  *) fail "NuGet gave no clear answer about $RELEASE_VERSION. Rerun this job later." ;;
  esac
}

# Sets `status`. nuget.org explains a refusal in the first line of an HTTP/1.1 answer.
push() {
  local file=$1 resource=$2
  status=$(printf 'X-NuGet-ApiKey: %s\n' "$NUGET_API_KEY" |
    curl --silent --show-error --http1.1 --proto '=https' --max-time 300 \
      --user-agent "$GITHUB_REPOSITORY" --header @- --header 'X-NuGet-Protocol-Version: 4.1.0' \
      --request PUT --form "package=@$file" --dump-header "$answers/headers" \
      --output /dev/null --write-out '%{http_code}' \
      "https://www.nuget.org/api/v2/$resource") || true
}

refused() {
  local reason=""
  if [[ -s $answers/headers ]]; then
    reason=$(grep '^HTTP/' "$answers/headers" | tail -n 1 | tr -cd '[:alnum:] .,()/_-')
  fi
  fail "NuGet answered $status to $1. $reason"
}

if ! is_published fetch_package "$package"; then
  push "$package" package
  case $status in
  201 | 202) echo "NuGet accepted the package." ;;
  409)
    # An earlier attempt was accepted, but the version is not in the list yet.
    echo "NuGet already has version $RELEASE_VERSION. Waiting until it can be compared."
    if ! wait_for fetch_package "$RELEASE_VERSION" "$answers/published"; then
      fail "NuGet has version $RELEASE_VERSION but did not list it within 30 minutes."
    fi
    require_same_contents "$package" "$answers/published"
    ;;
  *) refused "the package" ;;
  esac
fi

if ! is_published fetch_symbols "$symbols"; then
  push "$symbols" symbolpackage
  case $status in
  201 | 202) echo "NuGet accepted the symbols." ;;
  409) echo "NuGet still checks the symbols of an earlier attempt. The next job compares them." ;;
  *) refused "the symbols" ;;
  esac
fi
